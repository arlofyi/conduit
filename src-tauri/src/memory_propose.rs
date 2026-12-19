//! Proposals (memory spec D7, 6.6, 6.10): a record meant for a wider scope waits there as
//! a `promotion.proposed` (or `correction.proposed`) until a person accepts or rejects it.
//!
//! - A proposal holds copies of its items (`data.items`, each a `NewRecord` as JSON) and a
//!   `("carries", <source id>)` link per source record, which is how a session's next bundle
//!   knows what it already sent. Blobs the items name are copied into the target ledger when
//!   the proposal is made, so an accepted document's text is in its own scope.
//! - An answer is `promotion.accepted` or `promotion.rejected` with `("settles", <id>)`;
//!   corrections and notes are settled the same way (spec 6.4 lists no other event).
//! - Accepting appends each item with `integrity: reviewed` (a person's own stays `human`).
//! - A private session never bundles; only a person's hand promotion moves its records.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::memory::Memory;
use crate::memory_record::SessionFacts;
use crate::memory_scope::Scope;
use crate::memory_store::{Class, Integrity, Ledger, NewRecord, Origin, Privacy, Query, Record};

/// The answer for a proposal that was already accepted or rejected.
pub const ANSWERED: &str = "That has already been answered.";
/// The answer for a scope whose memory is off or cannot exist.
pub const SCOPE_OFF: &str = "That memory is switched off.";

const PROPOSAL_TYPES: [&str; 2] = ["promotion.proposed", "correction.proposed"];
const ANSWER_TYPES: [&str; 2] = ["promotion.accepted", "promotion.rejected"];

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Lowest first, as spec 6.5 orders them.
pub fn rank(i: Integrity) -> u8 {
    match i {
        Integrity::External => 0,
        Integrity::Agent => 1,
        Integrity::System => 2,
        Integrity::Reviewed => 3,
        Integrity::Human => 4,
    }
}

/// A stored record as a fresh one to copy elsewhere: record ids from another ledger
/// (`supersedes`, `retracts`, links to a record) do not resolve there and are dropped.
pub fn as_new(r: &Record) -> NewRecord {
    NewRecord {
        kind: r.kind.clone(),
        type_: r.type_.clone(),
        body: r.body.clone(),
        data: r.data.clone(),
        privacy: r.privacy,
        class: r.class,
        integrity: r.integrity,
        origin: r.origin.clone(),
        recorded_at: r.recorded_at,
        valid_from: r.valid_from,
        supersedes: None,
        retracts: None,
        cites: r.cites.clone(),
        links: r
            .links
            .iter()
            .filter(|(_, to)| to.contains(':'))
            .cloned()
            .collect(),
    }
}

fn hashes_in(item: &NewRecord) -> Vec<String> {
    ["hash", "before", "after"]
        .iter()
        .filter_map(|k| {
            item.data
                .get(*k)
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .collect()
}

fn event(type_: &str, data: Value, integrity: Integrity, origin_kind: &str) -> NewRecord {
    NewRecord {
        kind: "event".into(),
        type_: type_.into(),
        body: String::new(),
        data,
        privacy: Privacy::Shared,
        class: Class::Found,
        integrity,
        origin: Origin {
            kind: origin_kind.into(),
            ..Default::default()
        },
        recorded_at: now_ms(),
        valid_from: None,
        supersedes: None,
        retracts: None,
        cites: Vec::new(),
        links: Vec::new(),
    }
}

/// File a proposal into `target`. `kind`: `statements`, `note` or `correction`. `sources`:
/// the ledgers the items came from with each source record's id.
pub fn propose(
    memory: &Memory,
    target: &Scope,
    from: &str,
    kind: &str,
    items: Vec<NewRecord>,
    sources: &[(Arc<Ledger>, String)],
) -> Result<String, String> {
    if items.is_empty() {
        return Err("There is nothing to propose.".into());
    }
    let l = memory.ledger(target, false).ok_or(SCOPE_OFF)?;
    for item in &items {
        for h in hashes_in(item) {
            if l.blob(&h).is_none() {
                for (src, _) in sources {
                    if crate::memory_store::copy_blob(src, &l, &h) {
                        break;
                    }
                }
            }
        }
    }
    let lowest = items
        .iter()
        .map(|i| i.integrity)
        .min_by_key(|i| rank(*i))
        .unwrap_or(Integrity::Agent);
    let mut rec = event(
        if kind == "correction" {
            "correction.proposed"
        } else {
            "promotion.proposed"
        },
        json!({ "kind": kind, "from": from, "items": items }),
        lowest,
        "conduit",
    );
    rec.links = sources
        .iter()
        .map(|(_, id)| ("carries".to_string(), id.clone()))
        .collect();
    l.append(&rec)
}

/// An agent's change to a note, as a proposal in the global ledger (memory spec D3).
pub fn propose_note(
    memory: &Memory,
    who: &str,
    tool: &str,
    path: &str,
    before: Option<&[u8]>,
    after: &[u8],
) -> Result<String, String> {
    let l = memory
        .ledger(&Scope::Global, false)
        .ok_or(crate::docs_mcp::NO_VAULT)?;
    let before = before.map(|b| l.put_blob(b)).transpose()?;
    let after = l.put_blob(after)?;
    let item = NewRecord {
        kind: "note".into(),
        type_: tool.into(),
        body: path.into(),
        data: json!({ "tool": tool, "path": path, "who": who, "before": before, "after": after }),
        privacy: Privacy::Shared,
        class: Class::Model,
        integrity: Integrity::Agent,
        origin: Origin {
            kind: "agent".into(),
            ..Default::default()
        },
        recorded_at: now_ms(),
        valid_from: None,
        supersedes: None,
        retracts: None,
        cites: vec![crate::memory_store::Cite {
            file_path: Some(path.to_string()),
            ..Default::default()
        }],
        links: Vec::new(),
    };
    propose(memory, &Scope::Global, who, "note", vec![item], &[])
}

/// One proposal waiting for a person.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub scope: String,
    pub id: String,
    pub seq: i64,
    pub at: i64,
    pub from: String,
    pub kind: String,
    pub items: Vec<Value>,
}

fn settled_in(l: &Ledger) -> HashSet<String> {
    l.list(&Query {
        types: ANSWER_TYPES.iter().map(|s| s.to_string()).collect(),
        limit: usize::MAX,
        ..Default::default()
    })
    .into_iter()
    .flat_map(|r| r.links)
    .filter(|(rel, _)| rel == "settles")
    .map(|(_, to)| to)
    .collect()
}

/// The shared scopes that have a ledger on disk (never session or private ones).
pub fn shared_scopes(memory: &Memory) -> Vec<Scope> {
    let Ok(rd) = std::fs::read_dir(memory.data_dir().join("memory").join("scopes")) else {
        return Vec::new();
    };
    let mut out: Vec<Scope> = rd
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if name == "global" {
                return Some(Scope::Global);
            }
            let (kind, id) = name.split_once('-')?;
            match kind {
                "project" => Some(Scope::Project(id.into())),
                "profile" => Some(Scope::Profile(id.into())),
                _ => None,
            }
        })
        .collect();
    out.sort();
    out
}

/// Open proposals in every shared scope `visible` accepts, newest first.
pub fn open_proposals(memory: &Memory, visible: &dyn Fn(&Scope) -> bool) -> Vec<Proposal> {
    let mut out = Vec::new();
    for scope in shared_scopes(memory).into_iter().filter(|s| visible(s)) {
        let Some(l) = memory.ledger(&scope, false) else {
            continue;
        };
        let settled = settled_in(&l);
        for r in l.list(&Query {
            types: PROPOSAL_TYPES.iter().map(|s| s.to_string()).collect(),
            limit: usize::MAX,
            ..Default::default()
        }) {
            if settled.contains(&r.id) {
                continue;
            }
            out.push(Proposal {
                scope: scope.key(),
                seq: r.seq,
                at: r.recorded_at,
                from: r.data["from"].as_str().unwrap_or("").to_string(),
                kind: r.data["kind"].as_str().unwrap_or("statements").to_string(),
                items: r.data["items"].as_array().cloned().unwrap_or_default(),
                id: r.id,
            });
        }
    }
    out.sort_by(|a, b| b.at.cmp(&a.at).then(b.seq.cmp(&a.seq)));
    out
}

/// A proposal still waiting, from its own scope's ledger.
pub fn open_proposal(
    memory: &Memory,
    scope: &Scope,
    id: &str,
) -> Result<(Arc<Ledger>, Record), String> {
    let l = memory.ledger(scope, false).ok_or(SCOPE_OFF)?;
    let r = l
        .get(id)
        .filter(|r| PROPOSAL_TYPES.contains(&r.type_.as_str()))
        .ok_or("There is no such proposal.")?;
    if settled_in(&l).contains(id) {
        return Err(ANSWERED.into());
    }
    Ok((l, r))
}

/// Record the person's answer to a proposal.
pub fn answer(l: &Ledger, id: &str, accepted: bool) -> Result<(), String> {
    let mut rec = event(
        if accepted {
            "promotion.accepted"
        } else {
            "promotion.rejected"
        },
        json!({}),
        Integrity::Human,
        "person",
    );
    rec.links.push(("settles".into(), id.to_string()));
    l.append(&rec).map(|_| ())
}

pub fn items_of(r: &Record) -> Vec<NewRecord> {
    r.data["items"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| serde_json::from_value(v.clone()).ok())
                .collect()
        })
        .unwrap_or_default()
}

/// The person accepts a proposal.
pub fn accept(memory: &Arc<Memory>, scope: &Scope, id: &str) -> Result<(), String> {
    let (l, r) = open_proposal(memory, scope, id)?;
    match r.data["kind"].as_str().unwrap_or("statements") {
        "statements" => {
            for mut item in items_of(&r) {
                if item.integrity != Integrity::Human {
                    item.integrity = Integrity::Reviewed;
                }
                item.privacy = Privacy::Shared;
                item.recorded_at = now_ms();
                l.append(&item)?;
            }
        }
        other => accept_other(memory, scope, &l, &r, other)?,
    }
    answer(&l, id, true)?;
    memory.after_change(scope.clone());
    Ok(())
}

/// Kinds other than statements: notes and corrections.
fn accept_other(
    memory: &Arc<Memory>,
    _scope: &Scope,
    l: &Ledger,
    r: &Record,
    kind: &str,
) -> Result<(), String> {
    match kind {
        "note" => accept_note(memory, l, r),
        "correction" => accept_correction(memory, _scope, l, r),
        _ => Err("This proposal cannot be answered here.".into()),
    }
}

/// The person's edit to a rendered page becomes a ruling (`integrity: human`) whose body is
/// the lines they removed and added; the page then counts as Conduit's again, so the next
/// render writes it, with the ruling listed among the decisions in force.
fn accept_correction(
    memory: &Arc<Memory>,
    scope: &Scope,
    l: &Ledger,
    r: &Record,
) -> Result<(), String> {
    let item = items_of(r)
        .into_iter()
        .next()
        .ok_or("That proposal is empty.")?;
    let page = item.data["page"]
        .as_str()
        .ok_or("That correction names no page.")?;
    let text = |k: &str| {
        item.data[k]
            .as_str()
            .and_then(|h| l.blob(h))
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_default()
    };
    let after_hash = item.data["after"].as_str().unwrap_or("").to_string();
    let body = format!(
        "Correction to {page}:\n{}",
        crate::memory_render::changed_lines(&text("before"), &text("after"))
    );
    let mut ruling = event(
        "ruling",
        json!({ "page": page }),
        Integrity::Human,
        "person",
    );
    ruling.kind = "statement".into();
    ruling.body = body;
    l.append(&ruling)?;
    crate::memory_render::adopt(memory, scope, page, &after_hash);
    Ok(())
}

/// Write an agent's proposed note, only while the note still holds what the agent saw (or,
/// for a new note, while nothing is there), then record the write as kept.
fn accept_note(memory: &Arc<Memory>, l: &Ledger, r: &Record) -> Result<(), String> {
    use crate::memory::CHANGED_AGAIN;
    use crate::vault_ops::{
        create_note_with, read_note, write_note, Expect, NoteRead, WriteOutcome,
    };
    let item = items_of(r)
        .into_iter()
        .next()
        .ok_or("That proposal is empty.")?;
    let d = &item.data;
    let path = d["path"].as_str().ok_or("That proposal names no note.")?;
    let tool = d["tool"].as_str().unwrap_or("vault_write");
    let who = d["who"].as_str().unwrap_or("an agent");
    let after = d["after"]
        .as_str()
        .and_then(|h| l.blob(h))
        .ok_or("The proposed text was not kept.")?;
    let after_text =
        String::from_utf8(after.clone()).map_err(|_| "The proposed text is not text.")?;
    let root = memory
        .vault(&Scope::Global, false)
        .ok_or(crate::docs_mcp::NO_VAULT)?
        .root;
    let before = match d["before"].as_str() {
        None => {
            if crate::vault_paths::resolve_existing(&root, path).is_ok() {
                return Err(CHANGED_AGAIN.into());
            }
            create_note_with(&root, path, &after_text).map_err(|e| e.message())?;
            None
        }
        Some(hash) => {
            let (text, expect) = match read_note(&root, path) {
                Ok(NoteRead::Text {
                    text,
                    mtime_ms,
                    size,
                }) => (text, Expect { mtime_ms, size }),
                _ => return Err(CHANGED_AGAIN.into()),
            };
            if crate::memory_store::sha256_hex(text.as_bytes()) != hash {
                return Err(CHANGED_AGAIN.into());
            }
            match write_note(&root, path, &after_text, Some(&expect)).map_err(|e| e.message())? {
                WriteOutcome::Saved { .. } => {}
                _ => return Err(CHANGED_AGAIN.into()),
            }
            Some(text.into_bytes())
        }
    };
    if let Some(id) = memory.record_vault_write(who, tool, path, before.as_deref(), &after) {
        let _ = memory.keep_change(&id);
    }
    Ok(())
}

/// The person rejects a proposal.
pub fn reject(memory: &Arc<Memory>, scope: &Scope, id: &str) -> Result<(), String> {
    let (l, r) = open_proposal(memory, scope, id)?;
    if r.data["kind"] == "correction" {
        // Rendered over again, but only while the page still holds the text the correction
        // saw (`adopt`); a page changed since stays the person's.
        if let Some(item) = items_of(&r).first() {
            if let (Some(page), Some(after)) =
                (item.data["page"].as_str(), item.data["after"].as_str())
            {
                crate::memory_render::adopt(memory, scope, page, after);
            }
        }
    }
    answer(&l, id, false)?;
    memory.after_change(scope.clone());
    Ok(())
}

/// A shared session ended: its statements and documents not yet carried by a proposal go
/// to its project as one bundle (accepted at once when the project's `auto_accept` is on).
pub fn bundle_on_end(memory: &Arc<Memory>, facts: &SessionFacts) {
    if facts.private {
        return;
    }
    let Some(session) = memory.ledger(&Scope::Session(facts.session_id.clone()), false) else {
        return;
    };
    let target = Scope::Project(facts.project_id.clone());
    let Some(project) = memory.ledger(&target, false) else {
        return;
    };
    let carried: HashSet<String> = project
        .list(&Query {
            types: vec!["promotion.proposed".into()],
            limit: usize::MAX,
            ..Default::default()
        })
        .into_iter()
        .flat_map(|r| r.links)
        .filter(|(rel, _)| rel == "carries")
        .map(|(_, to)| to)
        .collect();
    let mut fresh: Vec<Record> = session
        .list(&Query {
            limit: usize::MAX,
            ..Default::default()
        })
        .into_iter()
        .filter(|r| (r.kind == "statement" || r.kind == "document") && !carried.contains(&r.id))
        .filter(|r| !session.is_closed(&r.id))
        .collect();
    if fresh.is_empty() {
        return;
    }
    fresh.sort_by_key(|r| r.seq);
    let items: Vec<NewRecord> = fresh.iter().map(as_new).collect();
    let sources: Vec<(Arc<Ledger>, String)> = fresh
        .iter()
        .map(|r| (session.clone(), r.id.clone()))
        .collect();
    let from = format!("session:{}", facts.session_id);
    let Ok(id) = propose(memory, &target, &from, "statements", items, &sources) else {
        return;
    };
    let auto = memory
        .settings()
        .scopes
        .get(&target.key())
        .is_some_and(|s| s.auto_accept);
    if auto {
        let _ = accept(memory, &target, &id);
    } else {
        memory.after_change(target);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory_record::{test_abs, SessionFacts};
    use crate::memory_store::{Class, Integrity, Origin, Privacy, Query};
    use serde_json::json;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("propose-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn facts(id: &str, private: bool) -> SessionFacts {
        SessionFacts {
            session_id: id.into(),
            project_id: "p1".into(),
            project_path: test_abs("/home/u/app"),
            worktree: None,
            agent: "claude".into(),
            private,
            parent_session: None,
            private_shares_checkout: false,
        }
    }

    fn statement(body: &str) -> NewRecord {
        NewRecord {
            kind: "statement".into(),
            type_: "decision".into(),
            body: body.into(),
            data: json!({}),
            privacy: Privacy::Shared,
            class: Class::Model,
            integrity: Integrity::Agent,
            origin: Origin {
                kind: "agent".into(),
                id: Some("s1".into()),
                agent: Some("claude".into()),
                parent_session: None,
            },
            recorded_at: 1,
            valid_from: None,
            supersedes: None,
            retracts: None,
            cites: vec![],
            links: vec![],
        }
    }

    fn say(m: &Memory, session: &str, body: &str) -> String {
        let l = m.ledger(&Scope::Session(session.into()), false).unwrap();
        l.append(&statement(body)).unwrap()
    }

    fn project(m: &Memory) -> Arc<Ledger> {
        m.ledger(&Scope::Project("p1".into()), false).unwrap()
    }

    fn decisions(l: &Ledger) -> Vec<String> {
        l.list(&Query {
            types: vec!["decision".into()],
            limit: 100,
            ..Default::default()
        })
        .into_iter()
        .map(|r| r.body)
        .collect()
    }

    fn everyone(_: &Scope) -> bool {
        true
    }

    #[test]
    fn a_session_end_bundles_its_statements_into_one_proposal() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        say(&m, "s1", "Use SQLite");
        say(&m, "s1", "Keep it local");
        bundle_on_end(&m, &facts("s1", false));
        let open = open_proposals(&m, &everyone);
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].kind, "statements");
        assert_eq!(open[0].scope, "project:p1");
        assert_eq!(open[0].items.len(), 2);
        assert!(
            decisions(&project(&m)).is_empty(),
            "nothing lands before a person accepts"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_second_end_bundles_only_what_is_new() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        say(&m, "s1", "one");
        bundle_on_end(&m, &facts("s1", false));
        bundle_on_end(&m, &facts("s1", false));
        assert_eq!(open_proposals(&m, &everyone).len(), 1);
        say(&m, "s1", "two");
        bundle_on_end(&m, &facts("s1", false));
        let open = open_proposals(&m, &everyone);
        assert_eq!(open.len(), 2);
        assert_eq!(open[0].items.len(), 1);
        assert_eq!(open[0].items[0]["body"], "two");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn auto_accept_accepts_the_bundle_at_once() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        m.settings_file()
            .update(|s| {
                s.scopes.insert(
                    "project:p1".into(),
                    crate::memory_settings::ScopeSettings {
                        auto_accept: true,
                        ..Default::default()
                    },
                );
            })
            .unwrap();
        say(&m, "s1", "auto");
        bundle_on_end(&m, &facts("s1", false));
        assert!(open_proposals(&m, &everyone).is_empty());
        assert_eq!(decisions(&project(&m)), vec!["auto"]);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn accepting_appends_reviewed_records_and_copies_their_blobs() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let session = m.ledger(&Scope::Session("s1".into()), false).unwrap();
        let hash = session.put_blob(b"a document").unwrap();
        let mut doc = statement("Design notes");
        doc.kind = "document".into();
        doc.type_ = "document".into();
        doc.data = json!({"name": "Design notes", "hash": hash});
        session.append(&doc).unwrap();
        say(&m, "s1", "Ship it");
        bundle_on_end(&m, &facts("s1", false));
        let p = open_proposals(&m, &everyone).remove(0);
        accept(&m, &Scope::Project("p1".into()), &p.id).unwrap();
        let l = project(&m);
        let landed = l.list(&Query {
            types: vec!["decision".into(), "document".into()],
            limit: 10,
            ..Default::default()
        });
        assert_eq!(landed.len(), 2);
        assert!(landed.iter().all(|r| r.integrity == Integrity::Reviewed));
        assert_eq!(l.blob(&hash).as_deref(), Some(&b"a document"[..]));
        assert!(open_proposals(&m, &everyone).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn rejecting_appends_nothing_but_the_answer() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        say(&m, "s1", "no");
        bundle_on_end(&m, &facts("s1", false));
        let p = open_proposals(&m, &everyone).remove(0);
        reject(&m, &Scope::Project("p1".into()), &p.id).unwrap();
        assert!(decisions(&project(&m)).is_empty());
        assert!(open_proposals(&m, &everyone).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn an_answered_proposal_cannot_be_answered_again() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        say(&m, "s1", "once");
        bundle_on_end(&m, &facts("s1", false));
        let p = open_proposals(&m, &everyone).remove(0);
        let scope = Scope::Project("p1".into());
        accept(&m, &scope, &p.id).unwrap();
        assert_eq!(accept(&m, &scope, &p.id), Err(ANSWERED.to_string()));
        assert_eq!(reject(&m, &scope, &p.id), Err(ANSWERED.to_string()));
        assert_eq!(decisions(&project(&m)).len(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_private_session_end_bundles_nothing() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let sealed = m.ledger(&Scope::Session("s9".into()), true).unwrap();
        let mut s = statement("secret");
        s.privacy = Privacy::Sealed;
        sealed.append(&s).unwrap();
        bundle_on_end(&m, &facts("s9", true));
        assert!(open_proposals(&m, &everyone).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn stopping_a_session_in_the_app_bundles_too() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        say(&m, "s1", "stopped");
        m.session_stopped(facts("s1", false));
        assert_eq!(open_proposals(&m, &everyone).len(), 1);
        let ended = project(&m).list(&Query {
            types: vec!["session.ended".into()],
            limit: 5,
            ..Default::default()
        });
        assert_eq!(ended.len(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn another_profiles_proposals_are_not_listed() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        say(&m, "s1", "mine");
        bundle_on_end(&m, &facts("s1", false));
        assert!(open_proposals(&m, &|s: &Scope| *s != Scope::Project("p1".into())).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }
}
