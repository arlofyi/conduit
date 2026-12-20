//! Views (memory spec 6.9): pages Conduit renders from a scope's ledger into `_conduit/`.
//!
//! - `pages` is pure: Home, Decisions (and one page per decision), Documents, Timeline (one
//!   page per UTC day) and Sessions. Every line that states something ends with a link to
//!   its record's evidence and its date. Counts are computed. Nothing is hidden: a closed
//!   decision is listed under "Replaced".
//! - `render_at` writes them through `vault_ops`, only over a file that still holds what
//!   Conduit last wrote (`render-state.json` in the scope's own folder, never in a vault).
//!   A file the person changed becomes one `correction` proposal and is left alone.
//! - Only project, profile and global scopes render.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
#[cfg(test)]
use std::sync::Arc;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::memory::Memory;
use crate::memory_scope::Scope;
use crate::memory_store::{
    sha256_hex, Class, Integrity, NewRecord, Origin, Privacy, Query, Record,
};
use crate::memory_vault::{safe_name, PAGES_DIR};

/// The most lines a Timeline day or a Sessions page lists.
pub const TIMELINE_MAX: usize = 200;
/// The most lines Home's "what changed in the last 7 days" lists.
pub const HOME_RECENT_MAX: usize = 50;
const DAY_MS: i64 = 86_400_000;

#[derive(Clone, Debug, PartialEq)]
pub struct Page {
    pub rel: String,
    pub text: String,
}

pub struct RenderInput<'a> {
    pub scope_label: &'a str,
    /// Oldest first.
    pub records: &'a [Record],
    pub closed: &'a HashSet<String>,
    pub session_names: &'a HashMap<String, String>,
    /// A document's text by its hash.
    pub documents: &'a HashMap<String, String>,
    pub open_proposals: usize,
    pub now_ms: i64,
}

pub fn date_of(ms: i64) -> String {
    let (y, m, d) = crate::diag::civil_from_days(ms.div_euclid(DAY_MS));
    format!("{y:04}-{m:02}-{d:02}")
}

fn iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000).rem_euclid(86_400);
    format!(
        "{}T{:02}:{:02}:{:02}Z",
        date_of(ms),
        secs / 3600,
        (secs % 3600) / 60,
        secs % 60
    )
}

fn hhmm(ms: i64) -> String {
    let secs = ms.div_euclid(1000).rem_euclid(86_400);
    format!("{:02}:{:02}", secs / 3600, (secs % 3600) / 60)
}

fn evidence(r: &Record) -> String {
    format!(
        " ([evidence](conduit:record/{}) {})",
        r.id,
        date_of(r.recorded_at)
    )
}

/// The most characters a decision's title keeps before `…`.
pub const TITLE_MAX: usize = 120;

/// `s` cut to `max` characters on a word boundary, with `…` when anything was cut.
fn cut_words(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let head: String = s.chars().take(max).collect();
    let cut = match head.rfind(' ') {
        Some(i) if i > 0 => &head[..i],
        _ => head.as_str(),
    };
    format!("{}…", cut.trim_end_matches([' ', ',', ';', ':', '.', '-']))
}

fn first_line(s: &str) -> String {
    let l = s
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    cut_words(&person_text(l).replace(['[', ']'], ""), TITLE_MAX)
}

/// A line of a page as the person meant it: no list marker, a wikilink as the text it shows,
/// a markdown link as its text, without the ` (your ruling)` tag and the evidence link
/// Conduit adds, spaces collapsed. Pure.
pub fn person_text(line: &str) -> String {
    let mut t = line.trim();
    for m in ["- ", "* ", "+ "] {
        if let Some(r) = t.strip_prefix(m) {
            t = r;
            break;
        }
    }
    let digits = t.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits > 0 {
        if let Some(r) = t[digits..].strip_prefix(". ") {
            t = r;
        }
    }
    let mut t = t.to_string();
    // ` ([evidence](conduit:record/<id>) <date>)`: only that span goes; words after it stay.
    if let Some(i) = t.find(" ([evidence](") {
        let after = &t[i + " ([evidence](".len()..];
        let end = after
            .find(')')
            .and_then(|j| after[j + 1..].find(')').map(|k| j + 1 + k + 1));
        t = match end {
            Some(e) => format!("{}{}", &t[..i], &after[e..]),
            None => t[..i].to_string(),
        };
    }
    let t = t.replace(" (your ruling)", "");
    // [[target|shown]] and [[target]].
    let mut out = String::new();
    let mut rest = t.as_str();
    while let Some(i) = rest.find("[[") {
        out.push_str(&rest[..i]);
        let after = &rest[i + 2..];
        match after.find("]]") {
            Some(j) => {
                let inner = &after[..j];
                let shown = match inner.split_once('|') {
                    Some((_, shown)) => shown,
                    None => {
                        let target = inner.split('#').next().unwrap_or(inner);
                        target.rsplit('/').next().unwrap_or(target)
                    }
                };
                out.push_str(shown.trim_end_matches(".md"));
                rest = &after[j + 2..];
            }
            None => {
                out.push_str(&rest[i..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    // [text](address).
    let mut plain = String::new();
    let mut rest = out.as_str();
    while let Some(i) = rest.find('[') {
        let after = &rest[i + 1..];
        let link = after
            .find("](")
            .filter(|j| !after[..*j].contains('['))
            .and_then(|j| after[j + 2..].find(')').map(|k| (j, j + 2 + k + 1)));
        match link {
            Some((j, end)) => {
                plain.push_str(&rest[..i]);
                plain.push_str(&after[..j]);
                rest = &after[end..];
            }
            None => {
                plain.push_str(&rest[..=i]);
                rest = after;
            }
        }
    }
    plain.push_str(rest);
    plain.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The decision a line of `Decisions.md` links to, by its page name.
pub fn linked_decision(line: &str) -> Option<String> {
    let after = &line[line.find("[[Decisions/")? + "[[Decisions/".len()..];
    let end = after.find(['|', ']', '#'])?;
    Some(after[..end].to_string())
}

/// A ruling made from a page correction before rulings carried the person's words (its body
/// is "Correction to …" and the changed lines): titled by the first line the person added.
fn ruling_title(r: &Record) -> Option<String> {
    if r.type_ != "ruling" || !r.body.starts_with("Correction to ") {
        return None;
    }
    r.body
        .lines()
        .find_map(|l| l.strip_prefix("+ "))
        .map(first_line)
        .filter(|t| !t.is_empty())
}

/// What a decision or ruling is called on its pages and in the brief.
pub fn decision_title(r: &Record) -> String {
    ruling_title(r).unwrap_or_else(|| first_line(&r.body))
}

/// Each decision's page name by its id, given in record order (oldest first) so names never
/// swap between renders.
fn decision_names(records: &[Record]) -> HashMap<String, String> {
    let mut names = HashMap::new();
    let mut taken = HashSet::new();
    for r in records.iter().filter(|r| is_decision(r)) {
        names.insert(r.id.clone(), safe_name(&decision_title(r), &mut taken));
    }
    names
}

/// The other way round: a decision's id by its page name.
pub fn decision_ids_by_name(records: &[Record]) -> HashMap<String, String> {
    decision_names(records)
        .into_iter()
        .map(|(id, name)| (name, id))
        .collect()
}

fn front(view: &str, now: i64) -> String {
    format!(
        "---\ngenerated: true\nview: {view}\nrendered: {}\n---\n",
        iso(now)
    )
}

fn is_statement(r: &Record) -> bool {
    (r.kind == "statement" || r.kind == "document") && !is_source(r)
}

/// A document a person dropped in a vault (memory stage 6): it has its own Sources pages.
fn is_source(r: &Record) -> bool {
    r.kind == "document" && r.type_ == "source"
}

/// A document an agent filed (`memory_document`).
fn is_filed(r: &Record) -> bool {
    r.kind == "document" && !is_source(r)
}

fn strings(v: &serde_json::Value) -> Vec<String> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn is_decision(r: &Record) -> bool {
    r.kind == "statement" && (r.type_ == "decision" || r.type_ == "ruling")
}

/// Every page for a scope, in a stable order.
pub fn pages(input: &RenderInput) -> Vec<Page> {
    let now = input.now_ms;
    let mut out = Vec::new();
    // Names, given in record order so they never swap between renders.
    let decision_names = decision_names(input.records);
    let mut doc_names: HashMap<&str, String> = HashMap::new();
    let mut taken_docs = HashSet::new();
    for r in input.records.iter().filter(|r| is_filed(r)) {
        let name = r.data["name"].as_str().unwrap_or(&r.body).to_string();
        doc_names.insert(&r.id, safe_name(&name, &mut taken_docs));
    }
    let by_id: HashMap<&str, &Record> = input.records.iter().map(|r| (r.id.as_str(), r)).collect();
    let title = decision_title;

    // Decisions.
    let mut d = front("decisions", now);
    d.push_str(&format!(
        "# Decisions — {}\n\n## In force\n\n",
        input.scope_label
    ));
    let mut any = false;
    for r in input
        .records
        .iter()
        .filter(|r| is_decision(r) && !input.closed.contains(&r.id))
    {
        any = true;
        let kind = if r.type_ == "ruling" {
            " (your ruling)"
        } else {
            ""
        };
        d.push_str(&format!(
            "- [[Decisions/{}|{}]]{kind}{}\n",
            decision_names[r.id.as_str()],
            title(r),
            evidence(r)
        ));
    }
    if !any {
        d.push_str("Nothing yet.\n");
    }
    d.push_str("\n## Replaced\n\n");
    let mut any = false;
    for r in input
        .records
        .iter()
        .filter(|r| is_decision(r) && input.closed.contains(&r.id))
    {
        any = true;
        let by = input.records.iter().find(|c| {
            c.supersedes.as_deref() == Some(r.id.as_str())
                || c.retracts.as_deref() == Some(r.id.as_str())
        });
        match by {
            Some(c) if c.supersedes.is_some() => d.push_str(&format!(
                "- {} — replaced by {} on {}{}\n",
                title(r),
                title(c),
                date_of(c.recorded_at),
                evidence(c)
            )),
            Some(c) => d.push_str(&format!(
                "- {} — withdrawn on {}{}\n",
                title(r),
                date_of(c.recorded_at),
                evidence(c)
            )),
            None => d.push_str(&format!("- {}{}\n", title(r), evidence(r))),
        }
    }
    if !any {
        d.push_str("Nothing yet.\n");
    }
    out.push(Page {
        rel: format!("{PAGES_DIR}/Decisions.md"),
        text: d,
    });
    for r in input.records.iter().filter(|r| is_decision(r)) {
        let mut p = front("decision", now);
        let status = if input.closed.contains(&r.id) {
            "Replaced"
        } else {
            "In force"
        };
        p.push_str(&format!(
            "# {}\n\n{status}. Recorded{}\n\n{}\n",
            title(r),
            evidence(r),
            r.body.trim()
        ));
        let files: Vec<&str> = r
            .cites
            .iter()
            .filter_map(|c| c.file_path.as_deref())
            .collect();
        if !files.is_empty() {
            p.push_str(&format!("\nFiles: {}\n", files.join(", ")));
        }
        out.push(Page {
            rel: format!("{PAGES_DIR}/Decisions/{}.md", decision_names[r.id.as_str()]),
            text: p,
        });
    }

    // Sources: what a person dropped in the vault, where it is now, and its pages.
    let mut where_now: HashMap<&str, &Record> = HashMap::new();
    for r in input
        .records
        .iter()
        .filter(|r| r.type_ == "source.moved" || r.type_ == "source.gone")
    {
        for (rel, to) in &r.links {
            if rel == "source" {
                where_now.insert(to.as_str(), r);
            }
        }
    }
    let mut taken_sources = HashSet::new();
    let mut index = front("sources", now);
    index.push_str(&format!("# Sources — {}\n\n", input.scope_label));
    let mut any = false;
    for r in input.records.iter().filter(|r| is_source(r)) {
        let paths: Vec<String> = match where_now.get(r.id.as_str()) {
            Some(e) if e.type_ == "source.gone" => Vec::new(),
            Some(e) => strings(&e.data["paths"]),
            None => strings(&r.data["paths"]),
        };
        // Named by where it is now: a rename shows (stage 6 review I9).
        let first_path = paths
            .first()
            .map(|p| p.rsplit('/').next().unwrap_or(p).to_string());
        let name = first_path
            .as_deref()
            .unwrap_or_else(|| r.data["name"].as_str().unwrap_or(&r.body));
        let file = safe_name(name, &mut taken_sources);
        // A replaced version whose bytes came back is the current one again (I16).
        let came_back =
            matches!(where_now.get(r.id.as_str()), Some(e) if e.type_ == "source.moved");
        let replaced = input.closed.contains(&r.id) && !came_back;
        let place = if replaced {
            "Replaced by a newer version.".to_string()
        } else if paths.is_empty() {
            "No longer in the vault.".to_string()
        } else {
            format!("Where: {}", paths.join(", "))
        };
        let mut p = front("source", now);
        p.push_str(&format!(
            "# {}\n\nRead in{}\n\n{place}\n",
            first_line(name),
            evidence(r)
        ));
        if let Some(note) = r.data["note"].as_str() {
            p.push_str(&format!("\n{}\n", first_line(note)));
        }
        let pages_list = r.data["pages"].as_array().cloned().unwrap_or_default();
        if !pages_list.is_empty() {
            p.push_str("\n## Pages\n\n");
            for pg in &pages_list {
                p.push_str(&format!(
                    "- Page {}: {}\n",
                    pg["n"].as_u64().unwrap_or(0),
                    first_line(pg["excerpt"].as_str().unwrap_or_default())
                ));
            }
        }
        out.push(Page {
            rel: format!("{PAGES_DIR}/Sources/{file}.md"),
            text: p,
        });
        if !replaced {
            any = true;
            index.push_str(&format!(
                "- [[Sources/{file}|{}]] — {place}\n",
                first_line(name)
            ));
        }
    }
    if !any {
        index.push_str("Nothing yet.\n");
    }
    out.push(Page {
        rel: format!("{PAGES_DIR}/Sources.md"),
        text: index,
    });

    // Documents.
    for r in input.records.iter().filter(|r| is_filed(r)) {
        let name = r.data["name"].as_str().unwrap_or(&r.body);
        let text = r.data["hash"]
            .as_str()
            .and_then(|h| input.documents.get(h))
            .map(String::as_str)
            .unwrap_or("(The text of this document was not kept.)");
        let mut p = front("document", now);
        p.push_str(&format!(
            "# {}\n\nFiled{}\n\n{}\n",
            first_line(name),
            evidence(r),
            text.trim_end()
        ));
        out.push(Page {
            rel: format!("{PAGES_DIR}/Documents/{}.md", doc_names[r.id.as_str()]),
            text: p,
        });
    }

    // Timeline: one page per UTC day.
    let shown_in_timeline =
        |r: &Record| is_statement(r) || r.type_ == "commit.made" || r.type_ == "session.started";
    let mut days: Vec<(String, Vec<&Record>)> = Vec::new();
    for r in input.records.iter().filter(|r| shown_in_timeline(r)) {
        let day = date_of(r.recorded_at);
        match days.last_mut() {
            Some((d, list)) if *d == day => list.push(r),
            _ => days.push((day, vec![r])),
        }
    }
    days.sort_by(|a, b| a.0.cmp(&b.0));
    let line_of = |r: &Record, names: &HashMap<String, String>| -> String {
        let who = r.origin.id.as_deref().map(|id| {
            names
                .get(id)
                .cloned()
                .unwrap_or_else(|| format!("session {}", &id[..id.len().min(8)]))
        });
        match r.type_.as_str() {
            "commit.made" => format!("commit: {}", first_line(&r.body)),
            "session.started" => format!("{} started", who.unwrap_or_else(|| "a session".into())),
            "document" => format!(
                "document: {}",
                first_line(r.data["name"].as_str().unwrap_or(&r.body))
            ),
            t => format!("{t}: {}", first_line(&r.body)),
        }
    };
    for (day, list) in &days {
        let mut p = front("timeline", now);
        p.push_str(&format!("# {day} (UTC)\n\n"));
        for r in list.iter().take(TIMELINE_MAX) {
            p.push_str(&format!(
                "- {} {}{}\n",
                hhmm(r.recorded_at),
                line_of(r, input.session_names),
                evidence(r)
            ));
        }
        if list.len() > TIMELINE_MAX {
            p.push_str(&format!("\n… and {} more\n", list.len() - TIMELINE_MAX));
        }
        out.push(Page {
            rel: format!("{PAGES_DIR}/Timeline/{day}.md"),
            text: p,
        });
    }

    // Sessions.
    let mut sessions: Vec<(String, Vec<&Record>)> = Vec::new();
    for r in input
        .records
        .iter()
        .filter(|r| shown_in_timeline(r) || r.type_ == "session.ended")
    {
        let Some(id) = r.origin.id.as_deref() else {
            continue;
        };
        match sessions.iter_mut().find(|(s, _)| s == id) {
            Some((_, list)) => list.push(r),
            None => sessions.push((id.to_string(), vec![r])),
        }
    }
    let mut taken_sessions = HashSet::new();
    for (id, list) in &sessions {
        let label = input
            .session_names
            .get(id)
            .cloned()
            .unwrap_or_else(|| format!("session {}", &id[..id.len().min(8)]));
        let name = safe_name(&label, &mut taken_sessions);
        let mut p = front("session", now);
        p.push_str(&format!("# {label}\n\n"));
        for r in list.iter().rev().take(TIMELINE_MAX) {
            let what = if r.type_ == "session.ended" {
                "ended".to_string()
            } else {
                line_of(r, input.session_names)
            };
            p.push_str(&format!(
                "- {} {}{}\n",
                date_of(r.recorded_at),
                what,
                evidence(r)
            ));
        }
        if list.len() > TIMELINE_MAX {
            p.push_str(&format!("\n… and {} more\n", list.len() - TIMELINE_MAX));
        }
        out.push(Page {
            rel: format!("{PAGES_DIR}/Sessions/{name}.md"),
            text: p,
        });
    }

    // Home.
    let mut counts: std::collections::BTreeMap<String, usize> = Default::default();
    for r in input.records.iter().filter(|r| is_statement(r)) {
        *counts.entry(r.type_.clone()).or_default() += 1;
    }
    let mut h = front("home", now);
    h.push_str(&format!(
        "# {}\n\nWhat Conduit remembers here. Dates are UTC.\n\n## What is here\n\n",
        input.scope_label
    ));
    if counts.is_empty() {
        h.push_str("Nothing recorded yet.\n");
    }
    for (t, n) in &counts {
        h.push_str(&format!("- {n} {t}\n"));
    }
    h.push_str("\n## What changed in the last 7 days\n\n");
    let recent: Vec<&Record> = input
        .records
        .iter()
        .rev()
        .filter(|r| is_statement(r) && r.recorded_at >= now - 7 * DAY_MS)
        .take(HOME_RECENT_MAX)
        .collect();
    if recent.is_empty() {
        h.push_str("Nothing.\n");
    }
    for r in recent {
        h.push_str(&format!(
            "- {}{}\n",
            line_of(r, input.session_names),
            evidence(r)
        ));
    }
    h.push_str("\n## Needs a look\n\n");
    h.push_str(&match input.open_proposals {
        0 => "Nothing waits for you.\n".to_string(),
        1 => "1 proposal waits under What changed in Docs.\n".to_string(),
        n => format!("{n} proposals wait under What changed in Docs.\n"),
    });
    out.insert(
        0,
        Page {
            rel: format!("{PAGES_DIR}/Home.md"),
            text: h,
        },
    );
    let _ = by_id;
    out
}

/// What Conduit last wrote to each page of a scope.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Written {
    hash: String,
}

type State = HashMap<String, Written>;

fn state_path(state_dir: &Path) -> PathBuf {
    state_dir.join("render-state.json")
}

fn load_state(state_dir: &Path) -> State {
    std::fs::read(state_path(state_dir))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_state(state_dir: &Path, state: &State) {
    if let Ok(bytes) = serde_json::to_vec(state) {
        let _ = crate::memory_store::private_dir(state_dir);
        let _ = crate::machines::write_private(&state_path(state_dir), &bytes, 0o600);
    }
}

/// A page Conduit wrote inside its own data folder is private like the rest of that folder:
/// the file 0600, every folder from the vault's root down to it 0700 (memory acceptance
/// finding 7). A vault the person attached elsewhere keeps the modes they gave it.
#[cfg_attr(not(unix), allow(unused_variables))]
fn tighten(data_dir: &Path, root: &Path, rel: &str) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if !root.starts_with(data_dir) {
            return;
        }
        let file = root.join(rel);
        let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600));
        let mut dir = file.parent();
        while let Some(d) = dir.filter(|d| d.starts_with(root)) {
            let _ = std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700));
            if d == root {
                break;
            }
            dir = d.parent();
        }
    }
}

/// A file's stat, then its bytes (in that order; see `render_at`).
fn stat_then_read(path: &Path) -> (Option<crate::vault_ops::Expect>, Option<Vec<u8>>) {
    let stat = std::fs::metadata(path)
        .ok()
        .map(|m| crate::vault_ops::Expect {
            mtime_ms: crate::fsops::mtime_ms_of(&m),
            size: m.len(),
        });
    (stat, std::fs::read(path).ok())
}

/// The last text Conduit wrote to a page, kept (0600) in the scope's own folder, one file
/// per page, overwritten: a correction needs it, and nothing else does.
fn written_path(state_dir: &Path, rel: &str) -> PathBuf {
    state_dir
        .join("rendered")
        .join(format!("{}.md", sha256_hex(rel.as_bytes())))
}

fn keep_written(state_dir: &Path, rel: &str, text: &str) {
    let p = written_path(state_dir, rel);
    if let Some(dir) = p.parent() {
        let _ = crate::memory_store::private_dir(dir);
    }
    let _ = crate::machines::write_private(&p, text.as_bytes(), 0o600);
}

fn written_text(state_dir: &Path, rel: &str) -> Option<String> {
    std::fs::read_to_string(written_path(state_dir, rel)).ok()
}

/// A page's text without its `rendered:` line, which changes on every render.
fn settled_text(text: &str) -> String {
    text.lines()
        .filter(|l| !l.starts_with("rendered: "))
        .collect::<Vec<_>>()
        .join("\n")
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct RenderReport {
    pub written: usize,
    pub corrections: usize,
    pub removed: usize,
}

/// Renders run one at a time, so two never read and write one state file at once.
static RENDERING: Mutex<()> = Mutex::new(());

/// Render a scope now.
pub fn render(memory: &Memory, scope: &Scope) -> RenderReport {
    render_at(
        memory,
        scope,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0),
    )
}

pub fn render_at(memory: &Memory, scope: &Scope, now_ms: i64) -> RenderReport {
    let _one = RENDERING.lock().unwrap_or_else(|e| e.into_inner());
    let mut report = RenderReport::default();
    if matches!(scope, Scope::Session(_) | Scope::Agent(_)) {
        return report;
    }
    let (Some(v), Some(l)) = (memory.vault(scope, false), memory.ledger(scope, false)) else {
        return report;
    };
    let mut records = l.list(&Query {
        limit: usize::MAX,
        ..Default::default()
    });
    records.reverse();
    // Closed by a live record, or by one that was purged (its tombstone keeps `closes`), as
    // `Ledger::is_closed` says everywhere else.
    let mut closed: HashSet<String> = records
        .iter()
        .flat_map(|r| r.supersedes.iter().chain(r.retracts.iter()).cloned())
        .collect();
    closed.extend(l.closed_by_purged());
    let mut names = HashMap::new();
    let mut documents = HashMap::new();
    for r in &records {
        if let Some(id) = r.origin.id.as_deref() {
            if let Some(n) = memory.session_name(id) {
                names.insert(id.to_string(), n);
            }
        }
        // A source's text stays in its blob; only filed documents are drawn whole.
        if is_filed(r) {
            if let Some(h) = r.data["hash"].as_str() {
                if let Some(t) = l.blob(h).and_then(|b| String::from_utf8(b).ok()) {
                    documents.insert(h.to_string(), t);
                }
            }
        }
    }
    let open = crate::memory_propose::open_proposals(memory, &|s| s == scope);
    let corrected: HashSet<String> = open
        .iter()
        .filter(|p| p.kind == "correction")
        .filter_map(|p| {
            p.items.first()?["data"]["page"]
                .as_str()
                .map(str::to_string)
        })
        .collect();
    let label = match scope {
        Scope::Global => "Your notes".to_string(),
        Scope::Profile(id) => format!("Profile {id}"),
        Scope::Project(id) => memory
            .project_name(id)
            .unwrap_or_else(|| format!("Project {id}")),
        Scope::Session(_) | Scope::Agent(_) => String::new(),
    };
    let pages = pages(&RenderInput {
        scope_label: &label,
        records: &records,
        closed: &closed,
        session_names: &names,
        documents: &documents,
        open_proposals: open.len(),
        now_ms,
    });
    let mut state = load_state(&v.state_dir);
    let root = &v.pages_root;
    let produced: HashSet<&str> = pages.iter().map(|p| p.rel.as_str()).collect();
    for page in &pages {
        let path = root.join(&page.rel);
        // The stat is taken BEFORE the bytes: a save landing after the read changes the stat,
        // so `write_note` refuses rather than overwrite it (review I1).
        let (stat, current) = stat_then_read(&path);
        let mine = |bytes: &[u8]| {
            state
                .get(&page.rel)
                .is_some_and(|w| w.hash == sha256_hex(bytes))
        };
        match current {
            None => {
                if crate::vault_ops::create_note_with(root, &page.rel, &page.text).is_ok() {
                    tighten(memory.data_dir(), root, &page.rel);
                    keep_written(&v.state_dir, &page.rel, &page.text);
                    state.insert(
                        page.rel.clone(),
                        Written {
                            hash: sha256_hex(page.text.as_bytes()),
                        },
                    );
                    report.written += 1;
                }
            }
            Some(cur)
                if mine(&cur)
                    || (!state.contains_key(&page.rel)
                        && settled_text(&String::from_utf8_lossy(&cur))
                            == settled_text(&page.text)) =>
            {
                let cur_text = String::from_utf8_lossy(&cur).into_owned();
                if settled_text(&cur_text) == settled_text(&page.text) {
                    // Unchanged, but perhaps written by a build that left it 0644.
                    tighten(memory.data_dir(), root, &page.rel);
                    if !state.contains_key(&page.rel) {
                        keep_written(&v.state_dir, &page.rel, &cur_text);
                    }
                    state.insert(
                        page.rel.clone(),
                        Written {
                            hash: sha256_hex(&cur),
                        },
                    );
                    continue;
                }
                let Some(expect) = stat else {
                    continue;
                };
                if let Ok(crate::vault_ops::WriteOutcome::Saved { .. }) =
                    crate::vault_ops::write_note(root, &page.rel, &page.text, Some(&expect))
                {
                    tighten(memory.data_dir(), root, &page.rel);
                    keep_written(&v.state_dir, &page.rel, &page.text);
                    state.insert(
                        page.rel.clone(),
                        Written {
                            hash: sha256_hex(page.text.as_bytes()),
                        },
                    );
                    report.written += 1;
                }
            }
            Some(cur) => {
                if corrected.contains(&page.rel) {
                    continue;
                }
                // Only now do the texts become blobs: Conduit's last text, and the person's.
                let before = written_text(&v.state_dir, &page.rel)
                    .and_then(|t| l.put_blob(t.as_bytes()).ok());
                let Ok(after) = l.put_blob(&cur) else {
                    continue;
                };
                let item = NewRecord {
                    kind: "correction".into(),
                    type_: "correction".into(),
                    body: page.rel.clone(),
                    data: json!({ "page": page.rel, "before": before, "after": after }),
                    privacy: Privacy::Shared,
                    class: Class::Found,
                    integrity: Integrity::Human,
                    origin: Origin {
                        kind: "person".into(),
                        ..Default::default()
                    },
                    recorded_at: now_ms,
                    valid_from: None,
                    supersedes: None,
                    retracts: None,
                    cites: Vec::new(),
                    links: Vec::new(),
                };
                if crate::memory_propose::propose(
                    memory,
                    scope,
                    "you",
                    "correction",
                    vec![item],
                    &[],
                )
                .is_ok()
                {
                    report.corrections += 1;
                }
            }
        }
    }
    // Pages Conduit wrote that the record no longer produces: removed only if untouched.
    let gone: Vec<String> = state
        .keys()
        .filter(|k| !produced.contains(k.as_str()))
        .cloned()
        .collect();
    for rel in gone {
        let path = root.join(&rel);
        if let (Some(before), Some(cur)) = stat_then_read(&path) {
            let unchanged = std::fs::metadata(&path).is_ok_and(|m| {
                m.len() == before.size
                    && (crate::fsops::mtime_ms_of(&m) - before.mtime_ms).abs() < 1.0
            });
            if unchanged
                && state.get(&rel).is_some_and(|w| w.hash == sha256_hex(&cur))
                && std::fs::remove_file(&path).is_ok()
            {
                report.removed += 1;
            }
        }
        state.remove(&rel);
        // Its kept copy holds the page's last text: it goes with the page.
        let _ = std::fs::remove_file(written_path(&v.state_dir, &rel));
    }
    save_state(&v.state_dir, &state);
    report
}

/// After a correction is answered: the page's text on disk counts as Conduit's again if it
/// is still `hash` (the person's text the correction saw), so the next render writes over
/// it. A page changed since stays the person's and becomes a new correction.
pub fn adopt(memory: &Memory, scope: &Scope, rel: &str, hash: &str) {
    let _one = RENDERING.lock().unwrap_or_else(|e| e.into_inner());
    let Some(v) = memory.vault(scope, false) else {
        return;
    };
    let mut state = load_state(&v.state_dir);
    state.insert(
        rel.to_string(),
        Written {
            hash: hash.to_string(),
        },
    );
    save_state(&v.state_dir, &state);
}

/// Lines removed and added between two texts, frontmatter left out: a ruling's body.
pub fn changed_lines(before: &str, after: &str) -> String {
    let (removed, added) = changed_line_lists(before, after);
    let mut out = String::new();
    for l in removed {
        out.push_str(&format!("- {l}\n"));
    }
    for l in added {
        out.push_str(&format!("+ {l}\n"));
    }
    out
}

/// The lines removed and the lines added, in order, frontmatter and blank lines left out.
pub fn changed_line_lists(before: &str, after: &str) -> (Vec<String>, Vec<String>) {
    let strip = |t: &str| -> Vec<String> {
        let mut lines: Vec<&str> = t.lines().collect();
        if lines.first() == Some(&"---") {
            if let Some(end) = lines.iter().skip(1).position(|l| *l == "---") {
                lines.drain(..end + 2);
            }
        }
        lines.into_iter().map(str::to_string).collect()
    };
    let (b, a) = (strip(before), strip(after));
    let removed = b
        .iter()
        .filter(|l| !a.contains(l) && !l.trim().is_empty())
        .cloned()
        .collect();
    let added = a
        .iter()
        .filter(|l| !b.contains(l) && !l.trim().is_empty())
        .cloned()
        .collect();
    (removed, added)
}

/// A decision's own page read back: its heading's text and its body (the lines after the
/// "In force." or "Replaced." line, without the `Files:` line), frontmatter left out.
pub fn decision_page_text(text: &str) -> Option<(String, String)> {
    let mut lines: Vec<&str> = text.lines().collect();
    if lines.first() == Some(&"---") {
        let end = lines.iter().skip(1).position(|l| *l == "---")?;
        lines.drain(..end + 2);
    }
    let heading = lines
        .iter()
        .find_map(|l| l.strip_prefix("# "))?
        .trim()
        .to_string();
    let status = lines
        .iter()
        .position(|l| l.starts_with("In force.") || l.starts_with("Replaced."))?;
    let body = lines[status + 1..]
        .iter()
        .filter(|l| !l.starts_with("Files: "))
        .copied()
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string();
    Some((heading, body))
}

/// The lines of `Decisions.md`'s "In force" section.
pub fn in_force_lines(text: &str) -> Vec<String> {
    text.lines()
        .skip_while(|l| !l.starts_with("## In force"))
        .skip(1)
        .take_while(|l| !l.starts_with("## "))
        .map(str::to_string)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory_store::{Class, Integrity, NewRecord, Origin, Privacy};
    use serde_json::json;

    const NOW: i64 = 1_766_000_000_000; // 2025-12-17 UTC

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("render-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn rec(type_: &str, body: &str, at: i64) -> NewRecord {
        NewRecord {
            kind: "statement".into(),
            type_: type_.into(),
            body: body.into(),
            data: json!({}),
            privacy: Privacy::Shared,
            class: Class::Model,
            integrity: Integrity::Reviewed,
            origin: Origin {
                kind: "agent".into(),
                id: Some("s1".into()),
                agent: Some("claude".into()),
                parent_session: None,
            },
            recorded_at: at,
            valid_from: None,
            supersedes: None,
            retracts: None,
            cites: vec![],
            links: vec![],
        }
    }

    fn world() -> (PathBuf, Arc<Memory>, Scope) {
        let d = tmp();
        let m = Arc::new(Memory::new(d.clone()));
        (d, m, Scope::Project("p1".into()))
    }

    fn put(m: &Memory, scope: &Scope, r: NewRecord) -> String {
        m.ledger(scope, false).unwrap().append(&r).unwrap()
    }

    fn page(m: &Memory, scope: &Scope, rel: &str) -> String {
        let v = m.vault(scope, false).unwrap();
        std::fs::read_to_string(v.pages_root.join(rel)).unwrap_or_default()
    }

    fn input<'a>(
        records: &'a [Record],
        closed: &'a HashSet<String>,
        names: &'a HashMap<String, String>,
        docs: &'a HashMap<String, String>,
    ) -> RenderInput<'a> {
        RenderInput {
            scope_label: "Project p1",
            records,
            closed,
            session_names: names,
            documents: docs,
            open_proposals: 0,
            now_ms: NOW,
        }
    }

    fn stored(m: &Memory, scope: &Scope) -> Vec<Record> {
        let mut r = m
            .ledger(scope, false)
            .unwrap()
            .list(&crate::memory_store::Query {
                limit: usize::MAX,
                ..Default::default()
            });
        r.reverse();
        r
    }

    #[test]
    fn pages_lists_open_decisions_and_marks_replaced_ones() {
        let (d, m, s) = world();
        let old = put(&m, &s, rec("decision", "Use Postgres", NOW - 86_400_000));
        let mut new = rec("decision", "Use SQLite", NOW);
        new.supersedes = Some(old.clone());
        put(&m, &s, new);
        let records = stored(&m, &s);
        let closed: HashSet<String> = [old].into_iter().collect();
        let (names, docs) = (HashMap::new(), HashMap::new());
        let pages = pages(&input(&records, &closed, &names, &docs));
        let decisions = &pages
            .iter()
            .find(|p| p.rel == "_conduit/Decisions.md")
            .unwrap()
            .text;
        let in_force = decisions.split("## Replaced").next().unwrap();
        assert!(in_force.contains("Use SQLite"));
        assert!(!in_force.contains("Use Postgres"));
        assert!(
            decisions.contains("Use Postgres — replaced by Use SQLite on 2025-12-17"),
            "{decisions}"
        );
        assert!(pages
            .iter()
            .any(|p| p.rel == "_conduit/Decisions/Use SQLite.md"));
        assert!(decisions.starts_with("---\ngenerated: true\nview: decisions\nrendered: "));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_source_has_its_own_page_and_stays_out_of_documents_and_the_timeline() {
        let (d, m, s) = world();
        let mut src = rec("source", "Report.pdf", NOW);
        src.kind = "document".into();
        src.data = json!({ "name": "Report.pdf", "hash": "f".repeat(64), "paths": ["a/Report.pdf"],
            "pages": [{ "n": 1, "excerpt": "intro words" }, { "n": 2, "excerpt": "budget page" }] });
        let id = put(&m, &s, src);
        let mut moved = rec("source.moved", "Report.pdf", NOW);
        moved.kind = "event".into();
        moved.data = json!({ "paths": ["b/Report.pdf"] });
        moved.links = vec![("source".into(), id.clone())];
        put(&m, &s, moved);
        let records = stored(&m, &s);
        let (closed, names, docs) = (HashSet::new(), HashMap::new(), HashMap::new());
        let all = pages(&input(&records, &closed, &names, &docs));
        let find = |rel: &str| all.iter().find(|p| p.rel == rel).map(|p| p.text.clone());
        let page = find("_conduit/Sources/Report.pdf.md").expect("a source page");
        assert!(page.contains("# Report.pdf"), "{page}");
        assert!(page.contains("Where: b/Report.pdf"), "{page}");
        assert!(page.contains("- Page 2: budget page"), "{page}");
        let index = find("_conduit/Sources.md").expect("a sources index");
        assert!(
            index.contains("[[Sources/Report.pdf|Report.pdf]]"),
            "{index}"
        );
        assert!(!all.iter().any(|p| p.rel.starts_with("_conduit/Documents/")));
        for p in &all {
            if p.rel.starts_with("_conduit/Timeline") || p.rel == "_conduit/Home.md" {
                assert!(!p.text.contains("Report.pdf"), "{}: {}", p.rel, p.text);
            }
        }
        // Gone.
        let mut gone = rec("source.gone", "Report.pdf", NOW);
        gone.kind = "event".into();
        gone.links = vec![("source".into(), id)];
        put(&m, &s, gone);
        let records = stored(&m, &s);
        let all = pages(&input(&records, &closed, &names, &docs));
        let page = all
            .iter()
            .find(|p| p.rel == "_conduit/Sources/Report.pdf.md")
            .unwrap();
        assert!(
            page.text.contains("No longer in the vault."),
            "{}",
            page.text
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_source_is_named_by_where_it_is_and_an_earlier_version_back_is_current() {
        let (d, m, s) = world();
        let mut v1 = rec("source", "Scan_0001.pdf", NOW);
        v1.kind = "document".into();
        v1.data = json!({ "name": "Scan_0001.pdf", "paths": ["Scan_0001.pdf"] });
        let v1 = put(&m, &s, v1);
        let mut v2 = rec("source", "Scan_0001.pdf", NOW);
        v2.kind = "document".into();
        v2.data = json!({ "name": "Scan_0001.pdf", "paths": ["Scan_0001.pdf"] });
        v2.supersedes = Some(v1.clone());
        put(&m, &s, v2);
        // The earlier bytes came back, under a new name.
        let mut back = rec("source.moved", "Scan_0001.pdf", NOW);
        back.kind = "event".into();
        back.data = json!({ "paths": ["Lease agreement.pdf"] });
        back.links = vec![("source".into(), v1.clone())];
        put(&m, &s, back);
        let records = stored(&m, &s);
        let closed: HashSet<String> = [v1].into_iter().collect();
        let (names, docs) = (HashMap::new(), HashMap::new());
        let all = pages(&input(&records, &closed, &names, &docs));
        let page = all
            .iter()
            .find(|p| p.rel == "_conduit/Sources/Lease agreement.pdf.md")
            .expect("named by where it is");
        assert!(
            page.text.contains("Where: Lease agreement.pdf"),
            "{}",
            page.text
        );
        let index = &all
            .iter()
            .find(|p| p.rel == "_conduit/Sources.md")
            .unwrap()
            .text;
        assert!(
            index.contains("Lease agreement.pdf|Lease agreement.pdf"),
            "{index}"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn every_stated_line_links_its_evidence_and_date() {
        let (d, m, s) = world();
        let id = put(&m, &s, rec("fact", "Port is 8444", NOW));
        let records = stored(&m, &s);
        let (closed, names, docs) = (HashSet::new(), HashMap::new(), HashMap::new());
        for p in pages(&input(&records, &closed, &names, &docs)) {
            for line in p.text.lines().filter(|l| l.contains("Port is 8444")) {
                assert!(
                    line.ends_with(&format!("([evidence](conduit:record/{id}) 2025-12-17)")),
                    "{}: {line}",
                    p.rel
                );
            }
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn page_names_are_stable_across_renders() {
        let (d, m, s) = world();
        put(&m, &s, rec("decision", "Plan", NOW));
        put(&m, &s, rec("decision", "plan", NOW));
        let records = stored(&m, &s);
        let (closed, names, docs) = (HashSet::new(), HashMap::new(), HashMap::new());
        let a: Vec<String> = pages(&input(&records, &closed, &names, &docs))
            .into_iter()
            .map(|p| p.rel)
            .collect();
        let b: Vec<String> = pages(&input(&records, &closed, &names, &docs))
            .into_iter()
            .map(|p| p.rel)
            .collect();
        assert_eq!(a, b);
        assert!(a.contains(&"_conduit/Decisions/Plan.md".to_string()));
        assert!(a.contains(&"_conduit/Decisions/plan 2.md".to_string()));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn render_writes_pages_and_a_second_render_at_the_same_time_writes_nothing() {
        let (d, m, s) = world();
        put(&m, &s, rec("decision", "Ship Friday", NOW));
        let first = render_at(&m, &s, NOW);
        assert!(first.written >= 3, "{first:?}");
        assert!(page(&m, &s, "_conduit/Decisions.md").contains("Ship Friday"));
        let second = render_at(&m, &s, NOW + 1000);
        assert_eq!(second.written, 0, "{second:?}");
        assert_eq!(second.corrections, 0);
        let _ = std::fs::remove_dir_all(&d);
    }

    fn edit_page(m: &Memory, s: &Scope, rel: &str, text: &str) {
        let v = m.vault(s, false).unwrap();
        std::fs::write(v.pages_root.join(rel), text).unwrap();
    }

    #[test]
    fn an_edited_page_becomes_one_correction_and_is_not_overwritten() {
        let (d, m, s) = world();
        put(&m, &s, rec("decision", "Ship Friday", NOW));
        render_at(&m, &s, NOW);
        let mine = format!(
            "{}\n- Ship Monday instead\n",
            page(&m, &s, "_conduit/Decisions.md")
        );
        edit_page(&m, &s, "_conduit/Decisions.md", &mine);
        put(&m, &s, rec("fact", "More", NOW));
        let r = render_at(&m, &s, NOW);
        assert_eq!(r.corrections, 1);
        assert_eq!(page(&m, &s, "_conduit/Decisions.md"), mine);
        // Rendering again does not file a second correction for the same page.
        assert_eq!(render_at(&m, &s, NOW).corrections, 0);
        let open = crate::memory_propose::open_proposals(&m, &|_| true);
        assert_eq!(open.iter().filter(|p| p.kind == "correction").count(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn accepting_a_correction_records_a_ruling_shows_it_and_does_not_loop() {
        let (d, m, s) = world();
        put(&m, &s, rec("decision", "Ship Friday", NOW));
        render_at(&m, &s, NOW);
        let mine = format!(
            "{}\n- Ship Monday instead\n",
            page(&m, &s, "_conduit/Decisions.md")
        );
        edit_page(&m, &s, "_conduit/Decisions.md", &mine);
        render_at(&m, &s, NOW);
        let p = crate::memory_propose::open_proposals(&m, &|_| true).remove(0);
        crate::memory_propose::accept(&m, &s, &p.id).unwrap();
        render_at(&m, &s, NOW);
        let now = page(&m, &s, "_conduit/Decisions.md");
        assert!(now.contains("Ship Monday instead"), "{now}");
        assert_ne!(now, mine, "the page is Conduit's again");
        assert_eq!(render_at(&m, &s, NOW).corrections, 0);
        assert!(crate::memory_propose::open_proposals(&m, &|_| true).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Accept the one open correction.
    fn accept_open_correction(m: &Arc<Memory>, s: &Scope) {
        let p = crate::memory_propose::open_proposals(m, &|_| true)
            .into_iter()
            .find(|p| p.kind == "correction")
            .expect("a correction");
        crate::memory_propose::accept(m, s, &p.id).unwrap();
    }

    /// The page with the line holding `needle` replaced by `with` (None: removed).
    fn with_line(text: &str, needle: &str, with: Option<&str>) -> String {
        text.lines()
            .filter_map(|l| {
                if l.contains(needle) {
                    with.map(str::to_string)
                } else {
                    Some(l.to_string())
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
            + "\n"
    }

    #[test]
    fn accepting_a_correction_of_a_decision_replaces_it() {
        let (d, m, s) = world();
        let old = put(&m, &s, rec("decision", "Ship Friday", NOW));
        render_at(&m, &s, NOW);
        let ours = page(&m, &s, "_conduit/Decisions.md");
        edit_page(
            &m,
            &s,
            "_conduit/Decisions.md",
            &with_line(&ours, "Ship Friday", Some("- Ship Monday instead")),
        );
        render_at(&m, &s, NOW);
        accept_open_correction(&m, &s);
        let l = m.ledger(&s, false).unwrap();
        assert!(l.is_closed(&old), "the corrected decision is closed");
        let ruling = stored(&m, &s)
            .into_iter()
            .find(|r| r.type_ == "ruling")
            .unwrap();
        assert_eq!(ruling.supersedes.as_deref(), Some(old.as_str()));
        assert_eq!(ruling.body, "Ship Monday instead");
        assert!(!l.is_closed(&ruling.id));
        render_at(&m, &s, NOW);
        let now = page(&m, &s, "_conduit/Decisions.md");
        let in_force = now.split("## Replaced").next().unwrap();
        assert!(in_force.contains("Ship Monday instead"), "{now}");
        assert!(!in_force.contains("Ship Friday"), "{now}");
        assert!(
            now.contains("Ship Friday — replaced by Ship Monday instead"),
            "{now}"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_rulings_text_is_the_persons_words() {
        let (d, m, s) = world();
        put(&m, &s, rec("decision", "Use SQLite for the ledger", NOW));
        render_at(&m, &s, NOW);
        let ours = page(&m, &s, "_conduit/Decisions.md");
        let line = ours
            .lines()
            .find(|l| l.contains("Use SQLite"))
            .unwrap()
            .to_string();
        // The person edits the rendered line in place: the link and the evidence stay.
        let long = "Use SQLite for the ledger, with WAL and a checkpoint after every session so the log never grows past a few hundred kilobytes on any machine we ship to";
        let edited = line.replace("|Use SQLite for the ledger]]", &format!("|{long}]]"));
        assert_ne!(edited, line);
        edit_page(
            &m,
            &s,
            "_conduit/Decisions.md",
            &ours.replace(&line, &edited),
        );
        render_at(&m, &s, NOW);
        accept_open_correction(&m, &s);
        let ruling = stored(&m, &s)
            .into_iter()
            .find(|r| r.type_ == "ruling")
            .unwrap();
        assert_eq!(ruling.body, long);
        let t = decision_title(&ruling);
        for bad in ["[[", "]]", "evidence", "conduit:record", "- "] {
            assert!(!t.contains(bad), "{t}");
        }
        assert!(t.chars().count() <= TITLE_MAX + 1, "{t}");
        assert!(t.ends_with('…'), "{t}");
        let words: Vec<&str> = long.split(' ').collect();
        let kept = t.trim_end_matches('…');
        assert!(
            words.contains(&kept.split(' ').next_back().unwrap()),
            "cut on a word: {t}"
        );
        render_at(&m, &s, NOW);
        let v = m.vault(&s, false).unwrap();
        let mut taken = HashSet::new();
        let name = safe_name(&t, &mut taken);
        assert!(
            v.pages_root
                .join(format!("_conduit/Decisions/{name}.md"))
                .exists(),
            "{name}"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_correction_on_a_decisions_own_page_replaces_it() {
        let (d, m, s) = world();
        let old = put(
            &m,
            &s,
            rec(
                "decision",
                "Ship Friday\nBecause QA is done.\nAnd docs.",
                NOW,
            ),
        );
        render_at(&m, &s, NOW);
        let rel = "_conduit/Decisions/Ship Friday.md";
        let ours = page(&m, &s, rel);
        // Only the heading changes.
        edit_page(&m, &s, rel, &ours.replace("# Ship Friday", "# Ship Monday"));
        render_at(&m, &s, NOW);
        accept_open_correction(&m, &s);
        let l = m.ledger(&s, false).unwrap();
        assert!(l.is_closed(&old));
        let ruling = stored(&m, &s)
            .into_iter()
            .find(|r| r.type_ == "ruling")
            .unwrap();
        assert_eq!(ruling.supersedes.as_deref(), Some(old.as_str()));
        assert_eq!(decision_title(&ruling), "Ship Monday");
        // One line of a many-line body: the ruling is the whole new body.
        render_at(&m, &s, NOW);
        let rel2 = format!(
            "_conduit/Decisions/{}.md",
            safe_name("Ship Monday", &mut HashSet::new())
        );
        let ours = page(&m, &s, &rel2);
        assert!(!ours.is_empty(), "the ruling has its page");
        let (_, body) = decision_page_text(&ours).unwrap();
        let edited = ours.replace(&body, &format!("{body}\nUnless the build is red."));
        edit_page(&m, &s, &rel2, &edited);
        render_at(&m, &s, NOW);
        accept_open_correction(&m, &s);
        let newest = stored(&m, &s)
            .into_iter()
            .filter(|r| r.type_ == "ruling")
            .last()
            .unwrap();
        assert!(
            newest.body.ends_with("Unless the build is red."),
            "{}",
            newest.body
        );
        assert!(newest.body.contains("Ship Monday"), "{}", newest.body);
        assert_eq!(newest.supersedes.as_deref(), Some(ruling.id.as_str()));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn deleting_a_decision_line_withdraws_it() {
        let (d, m, s) = world();
        let keep = put(&m, &s, rec("decision", "Keep tabs", NOW));
        let gone = put(&m, &s, rec("decision", "Drop the cache", NOW));
        render_at(&m, &s, NOW);
        let ours = page(&m, &s, "_conduit/Decisions.md");
        edit_page(
            &m,
            &s,
            "_conduit/Decisions.md",
            &with_line(&ours, "Drop the cache", None),
        );
        render_at(&m, &s, NOW);
        accept_open_correction(&m, &s);
        let l = m.ledger(&s, false).unwrap();
        assert!(l.is_closed(&gone));
        assert!(!l.is_closed(&keep));
        assert!(stored(&m, &s).iter().all(|r| r.type_ != "ruling"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn person_text_strips_page_syntax() {
        assert_eq!(
            person_text("- [[Decisions/Use X|Use X, really]] (your ruling) ([evidence](conduit:record/abc) 2026-12-20)"),
            "Use X, really"
        );
        assert_eq!(
            person_text("* see [[Decisions/Plan B]] and [docs](http://x)"),
            "see Plan B and docs"
        );
        assert_eq!(person_text("  1. plain   words  "), "plain words");
        // Words typed after the evidence link are the person's too.
        assert_eq!(
            person_text("- [[Decisions/A|Ship Friday]] ([evidence](conduit:record/x) 2026-12-20) unless QA finds a blocker"),
            "Ship Friday unless QA finds a blocker"
        );
    }

    #[cfg(unix)]
    #[test]
    fn pages_in_the_data_folder_are_0600_in_0700_folders() {
        use std::os::unix::fs::PermissionsExt;
        let (d, m, s) = world();
        put(&m, &s, rec("decision", "Ship Friday", NOW));
        put(&m, &s, rec("fact", "A fact", NOW));
        let r = render_at(&m, &s, NOW);
        assert!(r.written > 0);
        let v = m.vault(&s, false).unwrap();
        assert!(v.pages_root.starts_with(&d));
        let mut stack = vec![v.pages_root.clone()];
        let mut seen = 0;
        while let Some(p) = stack.pop() {
            let mode = std::fs::metadata(&p).unwrap().permissions().mode() & 0o777;
            if p.is_dir() {
                assert_eq!(mode, 0o700, "{}", p.display());
                stack.extend(std::fs::read_dir(&p).unwrap().map(|e| e.unwrap().path()));
            } else {
                assert_eq!(mode, 0o600, "{}", p.display());
                seen += 1;
            }
        }
        assert!(seen > 2);
        // A page an older build wrote 0644, which this render leaves unchanged, is tightened too.
        let home = v.pages_root.join("_conduit/Home.md");
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o664)).unwrap();
        std::fs::set_permissions(
            v.pages_root.join("_conduit"),
            std::fs::Permissions::from_mode(0o775),
        )
        .unwrap();
        render_at(&m, &s, NOW);
        let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&home), 0o600);
        assert_eq!(mode(&v.pages_root.join("_conduit")), 0o700);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn rejecting_a_correction_renders_over_it_only_if_unchanged_since() {
        let (d, m, s) = world();
        put(&m, &s, rec("decision", "Ship Friday", NOW));
        render_at(&m, &s, NOW);
        let ours = page(&m, &s, "_conduit/Decisions.md");
        edit_page(&m, &s, "_conduit/Decisions.md", "scribble");
        render_at(&m, &s, NOW);
        let p = crate::memory_propose::open_proposals(&m, &|_| true).remove(0);
        crate::memory_propose::reject(&m, &s, &p.id).unwrap();
        render_at(&m, &s, NOW);
        assert_eq!(page(&m, &s, "_conduit/Decisions.md"), ours);
        // Edited again after the correction: a reject does not render over the new text.
        edit_page(&m, &s, "_conduit/Decisions.md", "first");
        render_at(&m, &s, NOW);
        let p = crate::memory_propose::open_proposals(&m, &|_| true).remove(0);
        edit_page(&m, &s, "_conduit/Decisions.md", "second");
        crate::memory_propose::reject(&m, &s, &p.id).unwrap();
        render_at(&m, &s, NOW);
        assert_eq!(page(&m, &s, "_conduit/Decisions.md"), "second");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_purged_closer_keeps_its_decision_replaced_and_old_page_copies_go() {
        let (d, m, s) = world();
        let old = put(&m, &s, rec("decision", "Ship Friday", NOW));
        let mut new = rec("decision", "Ship Monday", NOW);
        new.supersedes = Some(old.clone());
        let new_id = put(&m, &s, new);
        render_at(&m, &s, NOW);
        let v = m.vault(&s, false).unwrap();
        let kept = written_path(&v.state_dir, "_conduit/Decisions/Ship Monday.md");
        assert!(kept.exists());
        m.ledger(&s, false)
            .unwrap()
            .purge(&new_id, "person", "secret")
            .unwrap();
        render_at(&m, &s, NOW);
        let page = page(&m, &s, "_conduit/Decisions.md");
        let in_force = page.split("## Replaced").next().unwrap();
        assert!(!in_force.contains("Ship Friday"), "{page}");
        assert!(
            !kept.exists(),
            "the kept copy of a page that is gone goes too"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_page_no_longer_produced_is_removed_only_if_untouched() {
        let (d, m, s) = world();
        let a = put(&m, &s, rec("decision", "Alpha", NOW));
        let b = put(&m, &s, rec("decision", "Beta", NOW));
        render_at(&m, &s, NOW);
        edit_page(&m, &s, "_conduit/Decisions/Beta.md", "kept by the person");
        let l = m.ledger(&s, false).unwrap();
        l.purge(&a, "person", "test").unwrap();
        l.purge(&b, "person", "test").unwrap();
        render_at(&m, &s, NOW);
        let v = m.vault(&s, false).unwrap();
        assert!(!v.pages_root.join("_conduit/Decisions/Alpha.md").exists());
        assert!(v.pages_root.join("_conduit/Decisions/Beta.md").exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn rendering_keeps_no_page_text_in_the_ledger() {
        // Review I7: page texts are views, not records; keeping each render's text as a blob
        // grew the append-only store forever and survived a purge.
        let (d, m, s) = world();
        put(&m, &s, rec("decision", "Ship Friday", NOW));
        render_at(&m, &s, NOW);
        put(&m, &s, rec("decision", "Ship Monday", NOW));
        render_at(&m, &s, NOW + DAY_MS);
        let blobs = d.join("memory/scopes/project-p1/blobs");
        let n = std::fs::read_dir(&blobs).map(|r| r.count()).unwrap_or(0);
        assert_eq!(n, 0, "no blob folder entries from rendering");
        // A correction still carries both texts.
        let v = m.vault(&s, false).unwrap();
        std::fs::write(v.pages_root.join("_conduit/Decisions.md"), "mine").unwrap();
        render_at(&m, &s, NOW + DAY_MS);
        let p = crate::memory_propose::open_proposals(&m, &|_| true).remove(0);
        let l = m.ledger(&s, false).unwrap();
        let before = p.items[0]["data"]["before"].as_str().unwrap();
        assert!(String::from_utf8(l.blob(before).unwrap())
            .unwrap()
            .contains("Ship Monday"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn timeline_and_home_are_capped() {
        let (d, m, s) = world();
        for i in 0..300 {
            put(&m, &s, rec("log", &format!("step {i}"), NOW));
        }
        let records = stored(&m, &s);
        let (closed, names, docs) = (HashSet::new(), HashMap::new(), HashMap::new());
        let pages = pages(&input(&records, &closed, &names, &docs));
        let day = &pages
            .iter()
            .find(|p| p.rel == "_conduit/Timeline/2025-12-17.md")
            .unwrap()
            .text;
        assert_eq!(
            day.lines().filter(|l| l.starts_with("- ")).count(),
            TIMELINE_MAX
        );
        assert!(day.contains("… and 100 more"));
        let home = &pages
            .iter()
            .find(|p| p.rel == "_conduit/Home.md")
            .unwrap()
            .text;
        assert!(home.lines().filter(|l| l.contains("step ")).count() <= HOME_RECENT_MAX);
        assert!(home.contains("300 log"), "{home}");
        let _ = std::fs::remove_dir_all(&d);
    }
}
