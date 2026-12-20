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

/// Words that never make two decisions about the same thing on their own.
const STOP_WORDS: &[&str] = &[
    "the", "and", "for", "with", "use", "uses", "used", "using", "not", "all", "any", "are", "was",
    "were", "will", "should", "must", "can", "may", "our", "its", "this", "that", "these", "those",
    "from", "into", "onto", "than", "then", "when", "where", "which", "who", "what", "why", "how",
    "but", "nor", "yet", "also", "only", "just", "every", "each", "one", "two", "more", "most",
    "less", "now", "out", "off", "over", "under", "about", "after", "before", "keep", "make",
    "made", "have", "has", "had", "does", "did", "done", "get", "got", "set", "put", "per", "via",
    "too", "very", "instead", "other", "same", "new",
];

/// A text's content words: three or more letters, lower case, no stop word.
fn content_words(text: &str) -> std::collections::BTreeSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .map(str::to_lowercase)
        .filter(|w| w.chars().count() >= 3 && !STOP_WORDS.contains(&w.as_str()))
        .collect()
}

/// Whether two decisions are about the same thing: they share content words making up at
/// least half of the shorter one's (stage 4 builder check 10, ruled). Pure.
pub fn conflicts(a: &str, b: &str) -> bool {
    let (x, y) = (content_words(a), content_words(b));
    let smaller = x.len().min(y.len());
    let shared = x.intersection(&y).count();
    smaller > 0 && shared >= 1 && shared * 2 >= smaller
}

/// The decisions in force in `l` that a proposed decision may conflict with (memory spec
/// 6.10): found through the index, kept when `conflicts` says so. Each as `{id, title}`.
pub fn contradicts(l: &Ledger, item: &NewRecord) -> Vec<Value> {
    if item.kind != "statement" || !matches!(item.type_.as_str(), "decision" | "ruling") {
        return Vec::new();
    }
    l.search(&item.body, 20)
        .into_iter()
        .map(|(r, _)| r)
        .filter(|r| r.kind == "statement" && matches!(r.type_.as_str(), "decision" | "ruling"))
        .filter(|r| !l.is_closed(&r.id) && conflicts(&item.body, &r.body))
        // The id only: the title is read when the proposal is shown, so a purged decision's
        // words never live on inside the proposal (stage 4 review C2).
        .map(|r| json!({ "id": r.id }))
        .collect()
}

/// File a proposal into `target`. `kind`: `statements`, `note` or `correction`. `sources`:
/// the ledgers the items came from with each source record's id.
pub fn propose(
    memory: &Memory,
    target: &Scope,
    from: &str,
    kind: &str,
    mut items: Vec<NewRecord>,
    sources: &[(Arc<Ledger>, String)],
) -> Result<String, String> {
    if items.is_empty() {
        return Err("There is nothing to propose.".into());
    }
    let l = memory.ledger(target, false).ok_or(SCOPE_OFF)?;
    // A decision that may conflict with one in force says which (memory spec 6.10).
    if kind == "statements" {
        for item in items.iter_mut() {
            let found = contradicts(&l, item);
            if !found.is_empty() && item.data.is_object() {
                item.data["contradicts"] = json!(found);
            }
        }
    }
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
                items: with_conflict_titles(
                    &l,
                    r.data["items"].as_array().cloned().unwrap_or_default(),
                ),
                id: r.id,
            });
        }
    }
    out.sort_by(|a, b| b.at.cmp(&a.at).then(b.seq.cmp(&a.seq)));
    out
}

/// Each flagged item's conflicts named by the decision's title as it reads now; a decision
/// that is gone (purged) is left out.
fn with_conflict_titles(l: &Ledger, mut items: Vec<Value>) -> Vec<Value> {
    for item in items.iter_mut() {
        let Some(list) = item["data"]["contradicts"].as_array().cloned() else {
            continue;
        };
        let named: Vec<Value> = list
            .iter()
            .filter_map(|c| c["id"].as_str())
            .filter_map(|id| l.get(id))
            .map(|r| json!({ "id": r.id, "title": crate::memory_render::decision_title(&r) }))
            .collect();
        item["data"]["contradicts"] = json!(named);
    }
    items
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
    answer_as(l, id, accepted, false)
}

/// An answer: the person's, or Conduit's own when a project accepts routine proposals
/// without asking (`auto`: `integrity: system`, origin `conduit`, `data.auto`).
fn answer_as(l: &Ledger, id: &str, accepted: bool, auto: bool) -> Result<(), String> {
    let mut rec = event(
        if accepted {
            "promotion.accepted"
        } else {
            "promotion.rejected"
        },
        if auto {
            json!({ "auto": true })
        } else {
            json!({})
        },
        if auto {
            Integrity::System
        } else {
            Integrity::Human
        },
        if auto { "conduit" } else { "person" },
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
#[cfg_attr(not(test), allow(dead_code))]
pub fn accept(memory: &Arc<Memory>, scope: &Scope, id: &str) -> Result<(), String> {
    accept_by(memory, scope, id, false, &[])
}

/// Accept a proposal, letting each flagged item replace the decisions in force the person
/// named in `replaces` (the accepted copy `supersedes` it). Nothing named: keep both.
pub fn accept_replacing(
    memory: &Arc<Memory>,
    scope: &Scope,
    id: &str,
    replaces: &[String],
) -> Result<(), String> {
    accept_by(memory, scope, id, false, replaces)
}

/// Accept a proposal. `auto`: no person looked (a project's auto-accept), so the items keep
/// their own integrity and the answer is Conduit's, never a person's (spec 6.5).
fn accept_by(
    memory: &Arc<Memory>,
    scope: &Scope,
    id: &str,
    auto: bool,
    replaces: &[String],
) -> Result<(), String> {
    let (l, r) = open_proposal(memory, scope, id)?;
    match r.data["kind"].as_str().unwrap_or("statements") {
        "statements" => {
            for mut item in items_of(&r) {
                if !auto && item.integrity != Integrity::Human {
                    item.integrity = Integrity::Reviewed;
                }
                // `as_new` dropped `supersedes`; the person's choice sets it here, only for
                // a decision this item was flagged against that is still in force.
                item.supersedes = item.data["contradicts"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|c| c["id"].as_str())
                    .find(|old| replaces.iter().any(|r| r == old) && !l.is_closed(old))
                    .map(str::to_string);
                item.privacy = Privacy::Shared;
                item.recorded_at = now_ms();
                l.append(&item)?;
            }
        }
        other => accept_other(memory, scope, &l, &r, other)?,
    }
    answer_as(&l, id, true, auto)?;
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

/// The person's edit to a rendered page, in their own words (memory acceptance findings 3
/// and 4). On `Decisions.md`, each decision line they changed becomes a ruling that
/// `supersedes` it, so the old decision moves to Replaced and leaves the brief; a decision
/// line they removed with nothing in its place is withdrawn (a `retracts` record); a line
/// they added is a new ruling. On a decision's own page, what they added replaces that
/// decision. On any other page, what they added is a ruling. A ruling's body is the
/// person's text (`memory_render::person_text`); the raw diff is kept in `data.diff`. The
/// page then counts as Conduit's again, so the next render writes it.
fn accept_correction(
    memory: &Arc<Memory>,
    scope: &Scope,
    l: &Ledger,
    r: &Record,
) -> Result<(), String> {
    use crate::memory_render::{
        changed_line_lists, changed_lines, decision_ids_by_name, in_force_lines, linked_decision,
        person_text,
    };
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
    let (before, after) = (text("before"), text("after"));
    let after_hash = item.data["after"].as_str().unwrap_or("").to_string();
    let diff = changed_lines(&before, &after);
    let (removed, added) = changed_line_lists(&before, &after);
    let mut records = l.list(&Query {
        limit: usize::MAX,
        ..Default::default()
    });
    records.reverse();
    let by_name = decision_ids_by_name(&records);
    let open_id = |name: &str| by_name.get(name).filter(|id| !l.is_closed(id)).cloned();
    let words = |lines: &[String]| -> Vec<String> {
        lines
            .iter()
            .filter(|x| !x.trim_start().starts_with('#') && x.trim() != "Nothing yet.")
            .map(|x| person_text(x))
            .filter(|x| !x.is_empty())
            .collect()
    };
    // (what it replaces, the person's text); and what is withdrawn.
    let mut rulings: Vec<(Option<String>, String)> = Vec::new();
    let mut withdrawn: Vec<String> = Vec::new();
    let decisions_page = format!("{}/Decisions.md", crate::memory_vault::PAGES_DIR);
    let one_page = format!("{}/Decisions/", crate::memory_vault::PAGES_DIR);
    if page == decisions_page {
        let mut gone: Vec<String> = Vec::new();
        for id in removed
            .iter()
            .filter_map(|x| linked_decision(x))
            .filter_map(|n| open_id(&n))
        {
            if !gone.contains(&id) {
                gone.push(id);
            }
        }
        let in_force = in_force_lines(&after);
        let new_lines: Vec<String> = added
            .iter()
            .filter(|x| in_force.contains(x))
            .cloned()
            .collect();
        let mut new = words(&new_lines).into_iter();
        for id in gone {
            match new.next() {
                Some(t) => rulings.push((Some(id), t)),
                None => withdrawn.push(id),
            }
        }
        rulings.extend(new.map(|t| (None, t)));
    } else if let Some(id) = page
        .strip_prefix(&one_page)
        .and_then(|n| n.strip_suffix(".md"))
        .and_then(open_id)
    {
        // The decision as the person left it: a changed body is the new text; a changed
        // heading alone renames it and keeps the rest of its body.
        use crate::memory_render::decision_page_text;
        if let (Some((bh, bb)), Some((ah, ab))) =
            (decision_page_text(&before), decision_page_text(&after))
        {
            let ah = person_text(&ah);
            let text = if ab.trim() != bb.trim() {
                ab
            } else if ah != person_text(&bh) && !ah.is_empty() {
                let mut rest = bb.lines();
                let first = rest.clone().next().map(person_text);
                if first.as_deref() == Some(person_text(&bh).as_str()) {
                    rest.next();
                }
                let rest: Vec<&str> = rest.collect();
                if rest.is_empty() {
                    ah
                } else {
                    format!("{ah}\n{}", rest.join("\n"))
                }
            } else {
                String::new()
            };
            if !text.trim().is_empty() {
                rulings.push((Some(id), text));
            }
        }
    } else {
        let mine = words(&added);
        if !mine.is_empty() {
            rulings.push((None, mine.join(" ")));
        }
    }
    if rulings.is_empty() && withdrawn.is_empty() {
        // Nothing the person wrote reads as a decision: keep the change itself.
        rulings.push((None, format!("Correction to {page}:\n{diff}")));
    }
    for (supersedes, body) in rulings {
        let mut ruling = event(
            "ruling",
            json!({ "page": page, "diff": diff }),
            Integrity::Human,
            "person",
        );
        ruling.kind = "statement".into();
        ruling.body = body;
        ruling.supersedes = supersedes;
        l.append(&ruling)?;
    }
    for id in withdrawn {
        let mut w = event(
            "retraction",
            json!({ "page": page }),
            Integrity::Human,
            "person",
        );
        w.retracts = Some(id);
        l.append(&w)?;
    }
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

/// A private session's statements and documents, from its sealed ledger, newest first.
/// Only the window asks, for the person to promote by hand.
pub fn private_records(memory: &Memory, session_id: &str) -> Vec<Record> {
    let Some(l) = memory.ledger(&Scope::Session(session_id.to_string()), true) else {
        return Vec::new();
    };
    l.list(&Query {
        limit: usize::MAX,
        ..Default::default()
    })
    .into_iter()
    .filter(|r| r.kind == "statement" || r.kind == "document")
    .collect()
}

/// The person promotes a private session's record by hand (memory spec D8): the target gets
/// a statement with the person's `body` only, `integrity: human`, with nothing that names
/// the session (no origin id or agent, no cites, no links). `allowed`: the scopes this
/// session's project may reach (its project, its profile, global).
pub fn promote_by_hand(
    memory: &Arc<Memory>,
    session_id: &str,
    record_id: &str,
    body: &str,
    target: &Scope,
    allowed: &[Scope],
) -> Result<String, String> {
    if !allowed.contains(target) {
        return Err(
            "That record can go only to its own project, that project's profile, or your notes."
                .into(),
        );
    }
    let sealed = memory
        .ledger(&Scope::Session(session_id.to_string()), true)
        .ok_or("There is no such private session.")?;
    let original = sealed
        .get(record_id)
        .filter(|r| r.kind == "statement" || r.kind == "document")
        .ok_or("There is no such record.")?;
    let body = body.trim();
    if body.is_empty() || body.len() > crate::memory_statement::BODY_MAX_BYTES {
        return Err("Give the text to promote (at most 8 KB).".into());
    }
    let l = memory.ledger(target, false).ok_or(SCOPE_OFF)?;
    let type_ = if original.kind == "document" {
        "fact".to_string()
    } else {
        original.type_.clone()
    };
    let mut rec = event(&type_, json!({}), Integrity::Human, "person");
    rec.kind = "statement".into();
    rec.body = body.to_string();
    let id = l.append(&rec)?;
    answer(&sealed, record_id, true)?;
    memory.after_change(target.clone());
    Ok(id)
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
    // Never accepted by itself: a bundle with an item that may conflict with a decision in
    // force, or one a model read out of a transcript (stage 4).
    let needs_look = project.get(&id).is_some_and(|r| {
        items_of(&r)
            .iter()
            .any(|i| i.data.get("contradicts").is_some() || i.data.get("extractor").is_some())
    });
    let auto = !needs_look
        && memory
            .settings()
            .scopes
            .get(&target.key())
            .is_some_and(|s| s.auto_accept);
    if auto {
        let _ = accept_by(memory, &target, &id, true, &[]);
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
    use std::path::PathBuf;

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
            isolated: false,
            transcript: None,
            conversation_id: None,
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
        // Nobody looked: the record keeps the agent's label, and the answer is Conduit's.
        let l = project(&m);
        let landed = l.list(&Query {
            types: vec!["decision".into()],
            limit: 5,
            ..Default::default()
        });
        assert_eq!(landed[0].integrity, Integrity::Agent);
        let answer = l.list(&Query {
            types: vec!["promotion.accepted".into()],
            limit: 5,
            ..Default::default()
        });
        assert_eq!(answer[0].origin.kind, "conduit");
        assert_eq!(answer[0].integrity, Integrity::System);
        assert_eq!(answer[0].data["auto"], true);
        let _ = std::fs::remove_dir_all(&d);
    }

    fn in_force(m: &Memory, body: &str) -> String {
        let mut r = statement(body);
        r.integrity = Integrity::Reviewed;
        project(m).append(&r).unwrap()
    }

    fn auto_on(m: &Memory) {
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
    }

    #[test]
    fn a_decision_that_conflicts_with_one_in_force_is_flagged_and_waits() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let old = in_force(&m, "Use SQLite for the ledger");
        auto_on(&m);
        say(&m, "s1", "Use Postgres for the ledger");
        say(&m, "s1", "Rename the settings button");
        bundle_on_end(&m, &facts("s1", false));
        let open = open_proposals(&m, &everyone);
        assert_eq!(
            open.len(),
            1,
            "a flagged bundle is never accepted by itself"
        );
        let items = &open[0].items;
        // The stored proposal holds the id only: a purged decision's words never live on in it.
        let stored = project(&m).get(&open[0].id).unwrap();
        assert!(!stored
            .data
            .to_string()
            .contains("Use SQLite for the ledger"));
        assert_eq!(items[0]["data"]["contradicts"][0]["id"], old.as_str());
        assert_eq!(
            items[0]["data"]["contradicts"][0]["title"],
            "Use SQLite for the ledger"
        );
        assert!(items[1]["data"].get("contradicts").is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn accepting_with_replaces_closes_the_old_decision_which_then_ranks_last() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let old = in_force(&m, "Use SQLite for the ledger");
        say(&m, "s1", "Use Postgres for the ledger");
        bundle_on_end(&m, &facts("s1", false));
        let p = open_proposals(&m, &everyone).remove(0);
        accept_replacing(
            &m,
            &Scope::Project("p1".into()),
            &p.id,
            std::slice::from_ref(&old),
        )
        .unwrap();
        let l = project(&m);
        assert!(l.is_closed(&old));
        let caller = crate::memory_access::Caller {
            place: crate::memory_scope::Place {
                session_id: Some("s1".into()),
                project_id: Some("p1".into()),
                profile_id: None,
            },
            ..Default::default()
        };
        let hits = m.search(&caller, "ledger", None, 10);
        assert_eq!(
            hits.last().unwrap().record.id,
            old,
            "the stale decision ranks last"
        );
        assert!(hits.last().unwrap().closed);
        // Keep both: nothing closes.
        let old2 = in_force(&m, "Deploy on Fridays from the main branch");
        say(&m, "s2", "Deploy on Mondays from the main branch");
        bundle_on_end(&m, &facts("s2", false));
        let p = open_proposals(&m, &everyone).remove(0);
        accept_replacing(&m, &Scope::Project("p1".into()), &p.id, &[]).unwrap();
        assert!(!project(&m).is_closed(&old2));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn conflict_needs_shared_content_words() {
        assert!(conflicts(
            "Use Postgres for the ledger",
            "Use SQLite for the ledger"
        ));
        assert!(!conflicts(
            "Rename the settings button",
            "Use SQLite for the ledger"
        ));
        assert!(
            !conflicts("Use it", "Use the other"),
            "stop words alone never conflict"
        );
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

    fn sealed_say(m: &Memory, body: &str) -> String {
        let sealed = m.ledger(&Scope::Session("s9".into()), true).unwrap();
        let mut s = statement(body);
        s.privacy = Privacy::Sealed;
        s.origin.id = Some("s9".into());
        s.cites = vec![crate::memory_store::Cite {
            file_path: Some("src/secret-plan.rs".into()),
            ..Default::default()
        }];
        sealed.append(&s).unwrap()
    }

    #[test]
    fn hand_promotion_carries_only_the_persons_text() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let id = sealed_say(&m, "Client Acme pays 40k for the private API");
        assert_eq!(private_records(&m, "s9").len(), 1);
        let target = Scope::Project("p1".into());
        promote_by_hand(
            &m,
            "s9",
            &id,
            "We offer a private API",
            &target,
            std::slice::from_ref(&target),
        )
        .unwrap();
        let landed = decisions(&project(&m));
        assert_eq!(landed, vec!["We offer a private API"]);
        let all = serde_json::to_string(&project(&m).list(&Query {
            limit: 100,
            ..Default::default()
        }))
        .unwrap();
        for leak in ["Acme", "40k", "secret-plan", "s9"] {
            assert!(!all.contains(leak), "{leak} in {all}");
        }
        // The sealed ledger remembers it was promoted.
        let sealed = m.ledger(&Scope::Session("s9".into()), true).unwrap();
        assert_eq!(settled_in(&sealed).len(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_promoted_record_names_no_private_session() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let id = sealed_say(&m, "x");
        let target = Scope::Project("p1".into());
        let new_id =
            promote_by_hand(&m, "s9", &id, "x", &target, std::slice::from_ref(&target)).unwrap();
        let r = project(&m).get(&new_id).unwrap();
        assert_eq!(r.origin.kind, "person");
        assert_eq!(r.origin.id, None);
        assert_eq!(r.origin.agent, None);
        assert!(r.cites.is_empty() && r.links.is_empty());
        assert_eq!(r.integrity, Integrity::Human);
        assert_eq!(r.privacy, Privacy::Shared);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn promotion_is_refused_into_another_project_or_an_off_scope() {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        let id = sealed_say(&m, "x");
        let mine = Scope::Project("p1".into());
        assert!(promote_by_hand(
            &m,
            "s9",
            &id,
            "x",
            &Scope::Project("p2".into()),
            std::slice::from_ref(&mine)
        )
        .is_err());
        assert!(
            promote_by_hand(&m, "s9", &id, "x", &Scope::Global, &[mine, Scope::Global]).is_err()
        );
        assert!(promote_by_hand(
            &m,
            "s9",
            "no-such",
            "x",
            &Scope::Project("p1".into()),
            &[Scope::Project("p1".into())]
        )
        .is_err());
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
