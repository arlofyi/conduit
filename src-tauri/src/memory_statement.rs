//! `memory_record` and `memory_document` (memory spec D3, 6.5, 6.8): an agent records a
//! statement or files a document. It lands in the caller's own session scope (sealed for a
//! private session) when `decide` allows it there; otherwise, for a caller nobody watches,
//! it becomes a proposal in the nearest scope it may propose to; otherwise `NO_VAULT`.
//! An agent's statement is always `class: model`, `integrity: agent`.

use std::sync::Arc;

use serde_json::json;

use crate::docs_mcp::NO_VAULT;
use crate::memory::Memory;
use crate::memory_access::{decide, readable, Caller, CallerKind, Op, Verdict};
use crate::memory_record::SessionFacts;
use crate::memory_scope::Scope;
use crate::memory_store::{Cite, Class, Integrity, NewRecord, Origin, Privacy};

pub const STATEMENT_TYPES: [&str; 5] = ["decision", "fact", "question", "log", "preference"];
pub const BODY_MAX_BYTES: usize = 8 * 1024;
pub const DOCUMENT_MAX_BYTES: usize = 512 * 1024;
pub const CITES_MAX: usize = 20;

/// One `cites` entry of `memory_record`.
#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize)]
#[serde(default)]
pub struct CiteArg {
    pub file: Option<String>,
    pub locator: Option<String>,
    pub commit: Option<String>,
}

/// A file named by an agent, as a path relative to the repository: an absolute path inside
/// the session's folder, or a plain relative path with no `.` or `..`.
fn file_arg(facts: Option<&SessionFacts>, raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let rel = if std::path::Path::new(raw).is_absolute() {
        facts.and_then(|f| crate::memory_record::rel_path(f, raw))
    } else {
        let r = raw.trim_start_matches("./");
        (!r.is_empty()
            && !r
                .split(['/', '\\'])
                .any(|s| s == ".." || s == "." || s.is_empty()))
        .then(|| r.replace('\\', "/"))
    };
    rel.ok_or_else(|| {
        format!(
            "{} is not a file of this project.",
            crate::app_control::one_line(raw)
        )
    })
}

fn origin(caller: &Caller, facts: Option<&SessionFacts>) -> Origin {
    Origin {
        kind: "agent".into(),
        id: caller.place.session_id.clone(),
        agent: facts.map(|f| f.agent.clone()),
        parent_session: facts.and_then(|f| f.parent_session.clone()),
    }
}

/// An agent's statement, checked.
pub fn statement(
    caller: &Caller,
    facts: Option<&SessionFacts>,
    type_: &str,
    body: &str,
    files: &[String],
    cites: &[CiteArg],
    now_ms: i64,
) -> Result<NewRecord, String> {
    if !STATEMENT_TYPES.contains(&type_) {
        return Err(format!(
            "The type is one of: {}.",
            STATEMENT_TYPES.join(", ")
        ));
    }
    let body = body.trim();
    if body.is_empty() {
        return Err("Give the text to record.".into());
    }
    if body.len() > BODY_MAX_BYTES {
        return Err(format!(
            "That is too long to record (at most {} KB). File a document instead.",
            BODY_MAX_BYTES / 1024
        ));
    }
    if files.len() + cites.len() > CITES_MAX {
        return Err(format!("At most {CITES_MAX} files and citations."));
    }
    let mut out_cites = Vec::new();
    for f in files {
        out_cites.push(Cite {
            file_path: Some(file_arg(facts, f)?),
            ..Default::default()
        });
    }
    for c in cites {
        let commit = match c.commit.as_deref().map(str::trim) {
            Some(h) if (7..=40).contains(&h.len()) && h.bytes().all(|b| b.is_ascii_hexdigit()) => {
                Some(h.to_ascii_lowercase())
            }
            Some(_) => return Err("A commit is 7 to 40 hex characters.".into()),
            None => None,
        };
        out_cites.push(Cite {
            file_path: c.file.as_deref().map(|f| file_arg(facts, f)).transpose()?,
            locator: c
                .locator
                .as_deref()
                .map(|l| crate::app_control::one_line(l).chars().take(200).collect()),
            commit_id: commit,
            source_id: None,
        });
    }
    Ok(NewRecord {
        kind: "statement".into(),
        type_: type_.into(),
        body: body.into(),
        data: json!({}),
        privacy: if caller.private {
            Privacy::Sealed
        } else {
            Privacy::Shared
        },
        class: Class::Model,
        integrity: Integrity::Agent,
        origin: origin(caller, facts),
        recorded_at: now_ms,
        valid_from: None,
        supersedes: None,
        retracts: None,
        cites: out_cites,
        links: caller
            .place
            .session_id
            .iter()
            .map(|s| ("session".to_string(), format!("session:{s}")))
            .collect(),
    })
}

/// An agent's document: a name and the text's hash (the text itself goes in as a blob).
pub fn document(
    caller: &Caller,
    name: &str,
    hash: &str,
    bytes: usize,
    now_ms: i64,
) -> Result<NewRecord, String> {
    let name = crate::app_control::one_line(name.trim());
    if name.is_empty() {
        return Err("Give the document a name.".into());
    }
    if bytes > DOCUMENT_MAX_BYTES {
        return Err(format!(
            "That document is too long (at most {} KB).",
            DOCUMENT_MAX_BYTES / 1024
        ));
    }
    let name: String = name.chars().take(120).collect();
    Ok(NewRecord {
        kind: "document".into(),
        type_: "document".into(),
        body: name.clone(),
        data: json!({ "name": name, "hash": hash, "bytes": bytes }),
        privacy: if caller.private {
            Privacy::Sealed
        } else {
            Privacy::Shared
        },
        class: Class::Model,
        integrity: Integrity::Agent,
        origin: origin(caller, None),
        recorded_at: now_ms,
        valid_from: None,
        supersedes: None,
        retracts: None,
        cites: Vec::new(),
        links: Vec::new(),
    })
}

#[derive(Debug, PartialEq)]
pub enum Filed {
    Recorded { scope: Scope, id: String },
    Proposed { scope: Scope, id: String },
}

/// Where `caller` may put a record: its own session scope, or the nearest scope it may
/// propose to. None: nowhere (a phone or peeked chat, or everything off).
fn target(memory: &Memory, caller: &Caller) -> Option<(Scope, bool)> {
    let settings = memory.settings();
    if caller.kind == CallerKind::Session {
        let own = Scope::Session(caller.place.session_id.clone()?);
        return (decide(&settings, caller, Op::Record, &own) == Verdict::Allow)
            .then_some((own, false));
    }
    readable(&settings, caller)
        .into_iter()
        .find(|s| decide(&settings, caller, Op::Record, s) == Verdict::Review)
        .map(|s| (s, true))
}

/// Whether `caller` is offered `memory_record` and `memory_document`.
pub fn may_record(memory: &Memory, caller: &Caller) -> bool {
    target(memory, caller).is_some()
}

/// Put an agent's record where it may go, with its blob.
pub fn file(
    memory: &Arc<Memory>,
    caller: &Caller,
    rec: NewRecord,
    blob: Option<&[u8]>,
) -> Result<Filed, String> {
    let (scope, propose) = target(memory, caller).ok_or(NO_VAULT)?;
    if propose {
        let l = memory.ledger(&scope, false).ok_or(NO_VAULT)?;
        if let Some(b) = blob {
            l.put_blob(b)?;
        }
        let id = crate::memory_propose::propose(
            memory,
            &scope,
            &caller_label(caller),
            "statements",
            vec![rec],
            &[],
        )?;
        memory.after_change(scope.clone());
        return Ok(Filed::Proposed { scope, id });
    }
    let l = memory.ledger(&scope, caller.private).ok_or(NO_VAULT)?;
    if let Some(b) = blob {
        l.put_blob(b)?;
    }
    let id = l.append(&rec)?;
    Ok(Filed::Recorded { scope, id })
}

fn caller_label(caller: &Caller) -> String {
    match caller.kind {
        CallerKind::RootChat => "a root chat".into(),
        CallerKind::Hired => "a hired agent".into(),
        CallerKind::Lead => "a project Lead".into(),
        CallerKind::Person => "you".into(),
        CallerKind::Session => caller
            .place
            .session_id
            .as_ref()
            .map(|s| format!("session:{s}"))
            .unwrap_or_default(),
    }
}

/// The person records a statement into a scope (the window checks the scope is theirs).
pub fn record_person(
    memory: &Arc<Memory>,
    scope: &Scope,
    type_: &str,
    body: &str,
) -> Result<String, String> {
    if !STATEMENT_TYPES.contains(&type_) && type_ != "ruling" {
        return Err(format!(
            "The type is one of: {}, ruling.",
            STATEMENT_TYPES.join(", ")
        ));
    }
    let body = body.trim();
    if body.is_empty() || body.len() > BODY_MAX_BYTES {
        return Err("Give the text to record (at most 8 KB).".into());
    }
    let l = memory
        .ledger(scope, false)
        .ok_or(crate::memory_propose::SCOPE_OFF)?;
    let id = l.append(&NewRecord {
        kind: "statement".into(),
        type_: type_.into(),
        body: body.into(),
        data: json!({}),
        privacy: Privacy::Shared,
        class: Class::Found,
        integrity: Integrity::Human,
        origin: Origin {
            kind: "person".into(),
            ..Default::default()
        },
        recorded_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0),
        valid_from: None,
        supersedes: None,
        retracts: None,
        cites: Vec::new(),
        links: Vec::new(),
    })?;
    memory.after_change(scope.clone());
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory_access::CallerKind;
    use crate::memory_record::test_abs;
    use crate::memory_scope::Place;
    use crate::memory_store::{Integrity, Query};

    fn tmp() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("stmt-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn facts(private: bool) -> SessionFacts {
        SessionFacts {
            session_id: "s1".into(),
            project_id: "p1".into(),
            project_path: test_abs("/home/u/app"),
            worktree: None,
            agent: "claude".into(),
            private,
            parent_session: None,
            private_shares_checkout: false,
            isolated: false,
            transcript: None,
            conversation_id: None,
        }
    }

    fn session(private: bool) -> Caller {
        Caller {
            kind: CallerKind::Session,
            place: Place {
                session_id: Some("s1".into()),
                project_id: Some("p1".into()),
                profile_id: None,
            },
            private,
            phone: false,
            peeked_private: false,
            ..Default::default()
        }
    }

    fn chat(phone: bool, peeked: bool) -> Caller {
        Caller {
            kind: CallerKind::RootChat,
            place: Place::default(),
            private: false,
            phone,
            peeked_private: peeked,
            ..Default::default()
        }
    }

    #[test]
    fn an_agent_statement_is_model_and_agent_integrity() {
        let f = facts(false);
        let r = statement(
            &session(false),
            Some(&f),
            "decision",
            "Use SQLite",
            &[],
            &[],
            5,
        )
        .unwrap();
        assert_eq!(r.kind, "statement");
        assert_eq!(r.type_, "decision");
        assert_eq!(r.class, Class::Model);
        assert_eq!(r.integrity, Integrity::Agent);
        assert_eq!(r.privacy, Privacy::Shared);
        let sealed =
            statement(&session(true), Some(&facts(true)), "fact", "x", &[], &[], 5).unwrap();
        assert_eq!(sealed.privacy, Privacy::Sealed);
    }

    #[test]
    fn an_unknown_type_empty_or_oversized_body_is_refused() {
        let f = facts(false);
        let c = session(false);
        assert!(statement(&c, Some(&f), "ruling", "x", &[], &[], 1).is_err());
        assert!(statement(&c, Some(&f), "fact", "   ", &[], &[], 1).is_err());
        let big = "x".repeat(BODY_MAX_BYTES + 1);
        assert!(statement(&c, Some(&f), "fact", &big, &[], &[], 1).is_err());
    }

    #[test]
    fn a_file_outside_the_project_is_refused() {
        let f = facts(false);
        let c = session(false);
        let ok = statement(
            &c,
            Some(&f),
            "fact",
            "x",
            &[test_abs("/home/u/app/src/a.rs"), "src/b.rs".into()],
            &[],
            1,
        )
        .unwrap();
        let paths: Vec<_> = ok
            .cites
            .iter()
            .filter_map(|c| c.file_path.clone())
            .collect();
        assert_eq!(paths, vec!["src/a.rs", "src/b.rs"]);
        for bad in [
            test_abs("/home/u/.zshrc"),
            "../x".into(),
            "./x/../../y".into(),
        ] {
            assert!(
                statement(
                    &c,
                    Some(&f),
                    "fact",
                    "x",
                    std::slice::from_ref(&bad),
                    &[],
                    1
                )
                .is_err(),
                "{bad}"
            );
        }
        let cite = CiteArg {
            file: Some("src/a.rs".into()),
            locator: Some("line 4".into()),
            commit: Some("abc1234".into()),
        };
        let r = statement(&c, Some(&f), "fact", "x", &[], &[cite], 1).unwrap();
        assert_eq!(r.cites[0].commit_id.as_deref(), Some("abc1234"));
        let bad_commit = CiteArg {
            commit: Some("not hex".into()),
            ..Default::default()
        };
        assert!(statement(&c, Some(&f), "fact", "x", &[], &[bad_commit], 1).is_err());
    }

    #[test]
    fn a_session_records_into_its_own_scope() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let rec = statement(
            &session(false),
            Some(&facts(false)),
            "fact",
            "Port is 8444",
            &[],
            &[],
            1,
        )
        .unwrap();
        let filed = file(&m, &session(false), rec, None).unwrap();
        assert!(matches!(
            filed,
            Filed::Recorded {
                scope: Scope::Session(_),
                ..
            }
        ));
        let l = m.ledger(&Scope::Session("s1".into()), false).unwrap();
        assert_eq!(
            l.list(&Query {
                limit: 5,
                ..Default::default()
            })[0]
                .body,
            "Port is 8444"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_private_session_records_only_into_its_sealed_ledger() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let rec = statement(
            &session(true),
            Some(&facts(true)),
            "fact",
            "secret",
            &[],
            &[],
            1,
        )
        .unwrap();
        file(&m, &session(true), rec, None).unwrap();
        let sealed = m.ledger(&Scope::Session("s1".into()), true).unwrap();
        assert_eq!(
            sealed
                .list(&Query {
                    limit: 5,
                    ..Default::default()
                })
                .len(),
            1
        );
        assert!(!d.join("memory/scopes/session-s1").exists());
        let project = m.ledger(&Scope::Project("p1".into()), false).unwrap();
        assert!(project
            .list(&Query {
                limit: 5,
                ..Default::default()
            })
            .is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_desktop_chat_files_a_proposal_into_global() {
        // The profile scope is off (the default), so global is the nearest it may propose to.
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        m.set_global_vault("/v", false);
        let rec = statement(
            &chat(false, false),
            None,
            "fact",
            "From a chat",
            &[],
            &[],
            1,
        )
        .unwrap();
        let filed = file(&m, &chat(false, false), rec, None).unwrap();
        assert!(matches!(
            filed,
            Filed::Proposed {
                scope: Scope::Global,
                ..
            }
        ));
        let open = crate::memory_propose::open_proposals(&m, &|_| true);
        assert_eq!(open.len(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_phone_or_peeked_chat_is_refused_with_the_no_vault_sentence() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        m.set_global_vault("/v", false);
        for (phone, peeked) in [(true, false), (false, true)] {
            let c = chat(phone, peeked);
            let rec = statement(&c, None, "fact", "x", &[], &[], 1).unwrap();
            assert_eq!(
                file(&m, &c, rec, None),
                Err(crate::docs_mcp::NO_VAULT.to_string())
            );
            assert!(!may_record(&m, &c));
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_document_keeps_its_text_as_a_blob() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let text = b"# Design\nNotes.";
        let rec = document(
            &session(false),
            "Design",
            &crate::memory_store::sha256_hex(text),
            text.len(),
            1,
        )
        .unwrap();
        file(&m, &session(false), rec, Some(text)).unwrap();
        let l = m.ledger(&Scope::Session("s1".into()), false).unwrap();
        let r = l
            .list(&Query {
                limit: 5,
                ..Default::default()
            })
            .remove(0);
        assert_eq!(r.kind, "document");
        assert_eq!(
            l.blob(r.data["hash"].as_str().unwrap()).as_deref(),
            Some(&text[..])
        );
        assert!(document(&session(false), "", "h", 1, 1).is_err());
        assert!(document(&session(false), "x", "h", DOCUMENT_MAX_BYTES + 1, 1).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_person_records_with_human_integrity() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let id = record_person(
            &m,
            &Scope::Project("p1".into()),
            "decision",
            "We ship Friday",
        )
        .unwrap();
        let l = m.ledger(&Scope::Project("p1".into()), false).unwrap();
        let r = l.get(&id).unwrap();
        assert_eq!(r.integrity, Integrity::Human);
        assert_eq!(r.origin.kind, "person");
        assert!(record_person(&m, &Scope::Global, "decision", "off scope").is_err());
        let _ = std::fs::remove_dir_all(&d);
    }
}
