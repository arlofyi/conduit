//! What Conduit writes into the ledger by itself, from the hook stream (memory spec 6.7).
//! Pure: `memory.rs` routes the records and runs git.
//!
//! Every event is Conduit's own observation (`class: found`, `integrity: system`,
//! `origin.kind = "conduit"`), never an agent's text, so none needs review. A file edit
//! records only a path relative to the session's worktree or project folder; an edit
//! anywhere else records nothing, because the path itself says something.

use std::path::{Component, Path};

use serde_json::{json, Value};

pub use crate::memory_store::{Cite, Class, Integrity, NewRecord, Origin, Privacy};

/// What the work record needs to know about the session a hook post came from.
#[derive(Clone, Debug, PartialEq)]
pub struct SessionFacts {
    pub session_id: String,
    pub project_id: String,
    pub project_path: String,
    pub worktree: Option<String>,
    pub agent: String,
    pub private: bool,
    pub parent_session: Option<String>,
    /// A shared session whose folder a private session of the project also runs in. Its
    /// branch head then moves with the private session's commits, so it records none.
    pub private_shares_checkout: bool,
    /// An isolated session (memory addendum 1.4): its brief reads its own scope only.
    pub isolated: bool,
    /// Its Claude transcript, resolved from Conduit's own store (`pty::with_transcript`),
    /// never from a hook body. None for other agents or before the file exists.
    pub transcript: Option<String>,
    /// The conversation that transcript is (`store.claude_conversation_id`).
    pub conversation_id: Option<String>,
}

/// The most characters a string from a hook body keeps (a model name, a subagent id).
pub const HOOK_TEXT_MAX: usize = 64;

/// One short line: control characters become spaces, then cut to `max` characters.
pub fn one_line(s: &str, max: usize) -> String {
    s.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(max)
        .collect::<String>()
        .trim()
        .to_string()
}

/// `one_line` at `HOOK_TEXT_MAX`.
fn clamp(s: &str) -> String {
    one_line(s, HOOK_TEXT_MAX)
}

/// Tools whose call changes a file.
const EDIT_TOOLS: [&str; 4] = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

fn relative_to(abs: &Path, root: &str) -> Option<String> {
    if root.is_empty() {
        return None;
    }
    let rest = abs.strip_prefix(Path::new(root)).ok()?;
    let mut parts = Vec::new();
    for c in rest.components() {
        match c {
            Component::Normal(p) => parts.push(p.to_string_lossy().into_owned()),
            _ => return None,
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// `abs` relative to the session's worktree, else its project folder, with `/` separators.
/// None for a relative path, a path with `.` or `..` in it, or one under neither.
pub fn rel_path(facts: &SessionFacts, abs: &str) -> Option<String> {
    let p = Path::new(abs);
    if !p.is_absolute()
        || p.components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return None;
    }
    facts
        .worktree
        .as_deref()
        .and_then(|w| relative_to(p, w))
        .or_else(|| relative_to(p, &facts.project_path))
}

fn base(type_: &str, facts: &SessionFacts, now_ms: i64, data: Value) -> NewRecord {
    NewRecord {
        kind: "event".into(),
        type_: type_.into(),
        body: String::new(),
        data,
        privacy: if facts.private {
            Privacy::Sealed
        } else {
            Privacy::Shared
        },
        class: Class::Found,
        integrity: Integrity::System,
        origin: Origin {
            kind: "conduit".into(),
            id: Some(facts.session_id.clone()),
            agent: Some(facts.agent.clone()),
            parent_session: facts.parent_session.clone(),
        },
        recorded_at: now_ms,
        valid_from: None,
        supersedes: None,
        retracts: None,
        cites: Vec::new(),
        links: vec![("session".into(), format!("session:{}", facts.session_id))],
    }
}

/// The event a hook post stands for, or None for a verb the work record does not keep.
pub fn event_from_hook(
    verb: &str,
    body: &Value,
    facts: &SessionFacts,
    now_ms: i64,
) -> Option<NewRecord> {
    let mut data = json!({});
    if let Some(a) = body
        .get("agent_id")
        .and_then(Value::as_str)
        .filter(|a| !a.is_empty())
    {
        data["agentId"] = json!(clamp(a));
    }
    let mut rec = match verb {
        "sessionstart" => {
            data["worktree"] = json!(facts.worktree.is_some());
            if let Some(m) = body.get("model").and_then(Value::as_str) {
                data["model"] = json!(clamp(m));
            }
            base("session.started", facts, now_ms, data)
        }
        "sessionend" => base("session.ended", facts, now_ms, data),
        "stop" => base("turn.ended", facts, now_ms, data),
        "stopfailure" => {
            data["failure"] = json!(crate::fleet::failure_kind(body));
            base("turn.failed", facts, now_ms, data)
        }
        "tooluse" => {
            let tool = body.get("tool_name").and_then(Value::as_str)?;
            if !EDIT_TOOLS.contains(&tool) {
                return None;
            }
            let input = body.get("tool_input")?;
            let abs = input
                .get("file_path")
                .or_else(|| input.get("notebook_path"))
                .and_then(Value::as_str)?;
            let rel = rel_path(facts, abs)?;
            data["tool"] = json!(tool);
            let mut r = base("file.edited", facts, now_ms, data);
            r.cites.push(Cite {
                file_path: Some(rel),
                ..Default::default()
            });
            r
        }
        _ => return None,
    };
    rec.body.clear();
    Some(rec)
}

/// The most changed files one worktree scan looks at, and the most bytes it hashes of one.
pub const FILES_PER_SCAN: usize = 200;
pub const FILE_HASH_MAX_BYTES: u64 = 4 * 1024 * 1024;

/// Folders under which a changed file is never an agent's edit: Conduit's own files and
/// the agents' settings, and `.claude/worktrees`, which holds other sessions' worktrees
/// (private ones included). Also given to git as `:(exclude)` pathspecs.
pub const IGNORED_DIRS: &[&str] = &[
    ".claude",
    ".conduit",
    ".conduit-uploads",
    ".commandcode",
    ".codex",
    ".gemini",
    ".opencode",
];

/// Files Conduit writes into a worktree itself.
pub const IGNORED_FILES: &[&str] = &["AGENTS.md", ".mcp.json"];

fn ignored(path: &str) -> bool {
    IGNORED_FILES.contains(&path)
        || IGNORED_DIRS
            .iter()
            .any(|d| path == *d || path.starts_with(&format!("{d}/")))
}

/// Paths from `git status --porcelain=v1 -z --untracked-files=all`: for a rename or copy,
/// the new name (the old one follows it as its own field and is skipped). Conduit's own
/// files are left out (`IGNORED_DIRS`, `IGNORED_FILES`).
pub fn parse_porcelain_z(out: &str) -> Vec<String> {
    let mut paths = Vec::new();
    let mut fields = out.split('\0');
    while let Some(entry) = fields.next() {
        if entry.len() < 4 {
            continue;
        }
        let (status, path) = entry.split_at(3);
        if status.starts_with('R') || status.starts_with('C') {
            fields.next();
        }
        if !ignored(path) {
            paths.push(path.to_string());
        }
    }
    paths
}

/// Paths whose hash is new or differs from the last scan, sorted. A path that left the
/// changed set (committed, or put back) is not an edit by this rule.
pub fn changed_since(
    before: &std::collections::HashMap<String, String>,
    now: &std::collections::HashMap<String, String>,
) -> Vec<String> {
    let mut out: Vec<String> = now
        .iter()
        .filter(|(p, h)| before.get(*p) != Some(*h))
        .map(|(p, _)| p.clone())
        .collect();
    out.sort();
    out
}

/// A `file.edited` Conduit saw in the session's folder rather than in a tool hook. Marked
/// `sharedCheckout` when the session has no worktree: another session may have made it.
pub fn worktree_edit(facts: &SessionFacts, rel: &str, now_ms: i64) -> NewRecord {
    let mut data = json!({ "observed": "worktree" });
    if facts.worktree.is_none() {
        data["sharedCheckout"] = json!(true);
    }
    let mut r = base("file.edited", facts, now_ms, data);
    r.cites.push(Cite {
        file_path: Some(rel.to_string()),
        ..Default::default()
    });
    r
}

/// Whether an agent's edits are read from its folder. Claude and Command Code report them in
/// Claude-schema tool hooks (`EDIT_TOOLS`); every other agent is observed.
pub fn observes_worktree(agent: &str) -> bool {
    !matches!(agent, "claude" | "commandcode")
}

/// One commit, with the files it changed (relative to where git ran, `--relative`).
#[derive(Clone, Debug, PartialEq)]
pub struct Commit {
    pub id: String,
    pub subject: String,
    pub files: Vec<String>,
}

/// The most files one commit record cites.
pub const FILES_PER_COMMIT: usize = 200;

fn commit_line(l: &str) -> Option<(String, String)> {
    let (id, subject) = l.split_once('\t')?;
    (id.len() == 40 && id.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| (id.to_ascii_lowercase(), subject.to_string()))
}

/// The output of `git log --format=%H%x09%s --name-only`: each commit line, then the files
/// it changed, one per line.
pub fn parse_commits_with_files(out: &str) -> Vec<Commit> {
    let mut commits: Vec<Commit> = Vec::new();
    for l in out.lines() {
        if let Some((id, subject)) = commit_line(l) {
            commits.push(Commit {
                id,
                subject,
                files: Vec::new(),
            });
        } else if let Some(c) = commits.last_mut() {
            if !l.trim().is_empty() && c.files.len() < FILES_PER_COMMIT {
                c.files.push(l.to_string());
            }
        }
    }
    commits
}

/// Lines of `git log --format=%H%x09%s`: (commit id, subject). Other lines are skipped.
#[allow(dead_code)] // the work record reads `parse_commits_with_files`
pub fn parse_commits(git_log_output: &str) -> Vec<(String, String)> {
    git_log_output.lines().filter_map(commit_line).collect()
}

/// A Unix-style absolute path for a test, as an absolute path on this OS: on Windows
/// `/home/u/app` is not absolute, so it becomes `C:\home\u\app`.
#[cfg(test)]
pub(crate) fn test_abs(unix: &str) -> String {
    if cfg!(windows) {
        format!("C:{}", unix.replace('/', "\\"))
    } else {
        unix.to_string()
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn porcelain_z_lists_paths_and_the_new_name_of_a_rename() {
        let out = " M src/a.rs\0?? notes/new file.md\0R  src/new.rs\0src/old.rs\0 D gone.rs\0";
        assert_eq!(
            parse_porcelain_z(out),
            vec!["src/a.rs", "notes/new file.md", "src/new.rs", "gone.rs"]
        );
    }

    #[test]
    fn conduits_own_files_and_other_worktrees_are_not_edits() {
        let out = "?? .claude/worktrees/x/a.rs\0?? AGENTS.md\0 M .conduit/board/c.yaml\0?? .mcp.json\0 M src/keep.rs\0?? .conduit-uploads/p.png\0";
        assert_eq!(parse_porcelain_z(out), vec!["src/keep.rs"]);
    }

    #[test]
    fn changed_since_reports_new_and_changed_only() {
        let before: std::collections::HashMap<String, String> = [
            ("a".to_string(), "1".to_string()),
            ("b".to_string(), "2".to_string()),
        ]
        .into();
        let now: std::collections::HashMap<String, String> = [
            ("a".to_string(), "1".to_string()),
            ("b".to_string(), "3".to_string()),
            ("c".to_string(), "4".to_string()),
        ]
        .into();
        assert_eq!(changed_since(&before, &now), vec!["b", "c"]);
    }

    #[test]
    fn a_worktree_edit_in_a_shared_folder_is_marked() {
        let mut f = facts();
        f.worktree = None;
        let r = worktree_edit(&f, "src/a.rs", 5);
        assert_eq!(r.type_, "file.edited");
        assert_eq!(r.data["observed"], "worktree");
        assert_eq!(r.data["sharedCheckout"], true);
        assert_eq!(r.cites[0].file_path.as_deref(), Some("src/a.rs"));
        f.worktree = Some("/wt".into());
        assert!(worktree_edit(&f, "src/a.rs", 5)
            .data
            .get("sharedCheckout")
            .is_none());
    }

    #[test]
    fn claude_and_command_code_are_not_observed_from_the_worktree() {
        assert!(!observes_worktree("claude"));
        assert!(!observes_worktree("commandcode"));
        for a in [
            "codex",
            "gemini",
            "opencode",
            "antigravity",
            "hermes",
            "conduitcode",
        ] {
            assert!(observes_worktree(a), "{a}");
        }
    }
    use super::*;
    use serde_json::json;

    fn facts() -> SessionFacts {
        SessionFacts {
            session_id: "s1".into(),
            project_id: "p1".into(),
            project_path: test_abs("/home/u/app").into(),
            worktree: None,
            agent: "claude".into(),
            private: false,
            parent_session: None,
            private_shares_checkout: false,
            isolated: false,
            transcript: None,
            conversation_id: None,
        }
    }

    #[test]
    fn an_edit_inside_the_project_becomes_file_edited_with_a_relative_path() {
        let body = json!({"tool_name": "Edit", "tool_input": {"file_path": test_abs("/home/u/app/src/main.rs")}});
        let r = event_from_hook("tooluse", &body, &facts(), 7).unwrap();
        assert_eq!(r.type_, "file.edited");
        assert_eq!(r.cites.len(), 1);
        assert_eq!(r.cites[0].file_path.as_deref(), Some("src/main.rs"));
        assert_eq!(r.recorded_at, 7);
        assert_eq!(r.integrity, Integrity::System);
        assert_eq!(r.origin.kind, "conduit");
        assert_eq!(r.origin.id.as_deref(), Some("s1"));
        assert!(!r.body.contains("fn "), "never the text");
    }

    #[test]
    fn an_edit_in_a_worktree_is_relative_to_the_worktree() {
        let mut f = facts();
        f.worktree = Some(test_abs("/home/u/app/.claude/worktrees/w1").into());
        assert_eq!(
            rel_path(&f, &test_abs("/home/u/app/.claude/worktrees/w1/src/a.rs")).as_deref(),
            Some("src/a.rs")
        );
        assert_eq!(
            rel_path(&f, &test_abs("/home/u/app/src/b.rs")).as_deref(),
            Some("src/b.rs")
        );
    }

    #[test]
    fn an_edit_outside_the_project_records_nothing() {
        let body =
            json!({"tool_name": "Write", "tool_input": {"file_path": test_abs("/home/u/.zshrc")}});
        assert!(event_from_hook("tooluse", &body, &facts(), 1).is_none());
        assert_eq!(rel_path(&facts(), &test_abs("/home/u/app2/x.rs")), None);
        assert_eq!(rel_path(&facts(), &test_abs("/home/u/app/../x.rs")), None);
        assert_eq!(rel_path(&facts(), "src/relative.rs"), None);
        assert_eq!(rel_path(&facts(), &test_abs("/home/u/app")), None);
    }

    #[test]
    fn a_subagents_edit_keeps_its_agent_id() {
        let body = json!({"tool_name": "MultiEdit", "agent_id": "a7",
            "tool_input": {"file_path": test_abs("/home/u/app/x.rs")}});
        let r = event_from_hook("tooluse", &body, &facts(), 1).unwrap();
        assert_eq!(r.data["agentId"], "a7");
        let nb = json!({"tool_name": "NotebookEdit", "tool_input": {"notebook_path": test_abs("/home/u/app/n.ipynb")}});
        assert_eq!(
            event_from_hook("tooluse", &nb, &facts(), 1).unwrap().cites[0]
                .file_path
                .as_deref(),
            Some("n.ipynb")
        );
    }

    #[test]
    fn lifecycle_verbs_become_events() {
        let f = facts();
        let t = |v: &str, b: serde_json::Value| event_from_hook(v, &b, &f, 1).map(|r| r.type_);
        assert_eq!(
            t("sessionstart", json!({})).as_deref(),
            Some("session.started")
        );
        assert_eq!(t("sessionend", json!({})).as_deref(), Some("session.ended"));
        assert_eq!(t("stop", json!({})).as_deref(), Some("turn.ended"));
        let failed =
            event_from_hook("stopfailure", &json!({"error": "rate_limit"}), &f, 1).unwrap();
        assert_eq!(failed.type_, "turn.failed");
        assert_eq!(failed.data["failure"], "rate_limit");
        let free =
            event_from_hook("stopfailure", &json!({"error": "my secret text"}), &f, 1).unwrap();
        assert_eq!(free.data["failure"], "unknown");
    }

    #[test]
    fn unknown_verbs_record_nothing() {
        for v in [
            "prompt",
            "pretool",
            "notification",
            "todos",
            "result",
            "note",
            "nonsense",
        ] {
            assert!(event_from_hook(v, &json!({}), &facts(), 1).is_none(), "{v}");
        }
        let read =
            json!({"tool_name": "Read", "tool_input": {"file_path": test_abs("/home/u/app/x.rs")}});
        assert!(event_from_hook("tooluse", &read, &facts(), 1).is_none());
    }

    #[test]
    fn git_log_with_names_parses_each_commits_files() {
        let a = "a".repeat(40);
        let b = "b".repeat(40);
        let out = format!("{a}\tfirst\n\nsrc/x.rs\nREADME.md\n{b}\tsecond\n\nsrc/y.rs\n");
        assert_eq!(
            parse_commits_with_files(&out),
            vec![
                Commit {
                    id: a,
                    subject: "first".into(),
                    files: vec!["src/x.rs".into(), "README.md".into()]
                },
                Commit {
                    id: b,
                    subject: "second".into(),
                    files: vec!["src/y.rs".into()]
                },
            ]
        );
    }

    #[test]
    fn strings_a_hook_body_carries_are_clamped_to_one_short_line() {
        let long = format!("{}\nsecond line", "m".repeat(500));
        let body = json!({"model": long, "agent_id": long});
        let r = event_from_hook("sessionstart", &body, &facts(), 1).unwrap();
        let model = r.data["model"].as_str().unwrap();
        assert!(model.chars().count() <= HOOK_TEXT_MAX && !model.contains('\n'));
        let agent = r.data["agentId"].as_str().unwrap();
        assert!(agent.chars().count() <= HOOK_TEXT_MAX && !agent.contains('\n'));
    }

    #[test]
    fn git_log_lines_parse() {
        let a = "a".repeat(40);
        let b = "b".repeat(40);
        let out = format!(
            "{a}\tfirst one\n{b}\tsecond\twith tab\nnot a line\n{}\tshort\n",
            "c".repeat(39)
        );
        assert_eq!(
            parse_commits(&out),
            vec![
                (a, "first one".to_string()),
                (b, "second\twith tab".to_string())
            ]
        );
    }
}
