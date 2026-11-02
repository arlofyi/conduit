//! "Review last turn": every file a Claude session changed since the user's last
//! prompt, as before/after pairs.
//!
//! The IDE diff review only exists in manual-approve mode -- under auto-accept claude
//! issues no `openDiff` and edits land unseen. This reconstructs the turn afterwards
//! from the transcript Claude already writes, so it costs nothing while the agent works
//! and needs no git (a non-git project and untracked files work the same).
//!
//! Each Edit/Write result in the transcript carries a `structuredPatch` and, usually,
//! the `originalFile` it was applied to. `originalFile` is null when the file's content
//! was never in the model's context (`contentNotInModelContext`), so the turn's starting
//! point is taken from the FIRST change's `originalFile` when present, else rebuilt by
//! reverse-applying every patch to what is on disk now. A reverse-apply that does not
//! line up (the file moved on since) gives up honestly: `original: null`,
//! `originalKnown: false`, and the view says so rather than drawing a wrong diff.
//!
//! Read-only by design: it never writes a file.

use std::collections::HashMap;

use serde_json::{json, Value};

/// One file's changes within the turn, in transcript order.
#[derive(Debug, Default)]
struct FileTurn {
    /// The first change's `originalFile`, when the transcript recorded one.
    first_original: Option<String>,
    /// The first change was a Write that CREATED the file.
    created: bool,
    patches: Vec<Vec<Hunk>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Hunk {
    pub new_start: usize,
    pub new_lines: usize,
    pub lines: Vec<String>,
}

fn hunks_of(v: &Value) -> Vec<Hunk> {
    v.as_array()
        .map(|a| {
            a.iter()
                .map(|h| Hunk {
                    new_start: h["newStart"].as_u64().unwrap_or(1) as usize,
                    new_lines: h["newLines"].as_u64().unwrap_or(0) as usize,
                    lines: h["lines"]
                        .as_array()
                        .map(|l| {
                            l.iter()
                                .filter_map(|x| x.as_str().map(str::to_string))
                                .collect()
                        })
                        .unwrap_or_default(),
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Undo one patch: for each hunk (last first, so earlier line numbers stay valid),
/// replace its NEW lines with its OLD lines. None when the file does not contain the
/// new lines where the hunk says -- it changed after this patch.
pub fn reverse_apply(content: &str, hunks: &[Hunk]) -> Option<String> {
    let trailing_newline = content.ends_with('\n');
    let mut lines: Vec<String> = content.split('\n').map(str::to_string).collect();
    if trailing_newline {
        lines.pop();
    }
    let mut order: Vec<&Hunk> = hunks.iter().collect();
    order.sort_by_key(|h| std::cmp::Reverse(h.new_start));
    for h in order {
        let (mut old, mut new) = (Vec::new(), Vec::new());
        for l in &h.lines {
            if l.starts_with('\\') {
                continue; // "\ No newline at end of file"
            }
            let (tag, body) = l.split_at(l.char_indices().nth(1).map_or(l.len(), |(i, _)| i));
            match tag {
                " " => {
                    old.push(body.to_string());
                    new.push(body.to_string());
                }
                "-" => old.push(body.to_string()),
                "+" => new.push(body.to_string()),
                "" => {
                    old.push(String::new());
                    new.push(String::new());
                }
                _ => return None,
            }
        }
        if new.len() != h.new_lines {
            return None;
        }
        // A zero-line hunk's newStart names the line BEFORE the insertion point.
        let start = if h.new_lines == 0 {
            h.new_start
        } else {
            h.new_start.checked_sub(1)?
        };
        if start + new.len() > lines.len() || lines[start..start + new.len()] != new[..] {
            return None;
        }
        lines.splice(start..start + new.len(), old);
    }
    let mut out = lines.join("\n");
    if trailing_newline {
        out.push('\n');
    }
    Some(out)
}

/// Is this transcript record the human's own prompt (the turn boundary)?
fn is_human_prompt(v: &Value) -> bool {
    if v["type"] != "user" {
        return false;
    }
    crate::transcript_user::parse_user(v)
        .iter()
        .any(|i| i["kind"] == "bubble" && i["role"] == "user")
}

/// The turn's per-file record from the transcript lines AFTER the last human prompt.
/// Returns the prompt text too, so the view can say which turn it is showing.
fn collect(lines: &[&str]) -> (Option<String>, Vec<(String, FileTurn)>) {
    // Scan backwards for the boundary: only the tail is ever parsed.
    let mut records: Vec<Value> = Vec::new();
    let mut prompt = None;
    for line in lines.iter().rev() {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if is_human_prompt(&v) {
            prompt = crate::transcript_user::parse_user(&v)
                .iter()
                .find(|i| i["kind"] == "bubble")
                .and_then(|i| i["text"].as_str().map(str::to_string));
            break;
        }
        records.push(v);
    }
    records.reverse();
    let mut order: Vec<String> = Vec::new();
    let mut files: HashMap<String, FileTurn> = HashMap::new();
    for v in &records {
        let r = &v["toolUseResult"];
        let Some(path) = r["filePath"].as_str() else {
            continue;
        };
        let has_patch = r.get("structuredPatch").is_some();
        let is_write = r["type"] == "create" || r["type"] == "update";
        if !has_patch && !is_write {
            continue;
        }
        let entry = files.entry(path.to_string()).or_insert_with(|| {
            order.push(path.to_string());
            FileTurn {
                first_original: r["originalFile"].as_str().map(str::to_string),
                created: r["type"] == "create",
                patches: Vec::new(),
            }
        });
        entry.patches.push(hunks_of(&r["structuredPatch"]));
    }
    let out = order
        .into_iter()
        .filter_map(|p| files.remove(&p).map(|f| (p, f)))
        .collect();
    (prompt, out)
}

/// The before-state of one file: what it held when the turn began.
fn original_of(turn: &FileTurn, current: Option<&str>) -> (Option<String>, bool) {
    if turn.created {
        return (Some(String::new()), true);
    }
    if let Some(o) = &turn.first_original {
        return (Some(o.clone()), true);
    }
    let Some(mut text) = current.map(str::to_string) else {
        return (None, false);
    };
    for p in turn.patches.iter().rev() {
        match reverse_apply(&text, p) {
            Some(t) => text = t,
            None => return (None, false),
        }
    }
    (Some(text), true)
}

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_FILES: usize = 100;

/// The whole review, from transcript text plus a reader for the files' current state.
pub fn review_from(transcript: &str, read: &dyn Fn(&str) -> Option<String>) -> Value {
    let lines: Vec<&str> = transcript
        .lines()
        .filter(|l| !l.trim().is_empty())
        .collect();
    let (prompt, turns) = collect(&lines);
    let files: Vec<Value> = turns
        .iter()
        .take(MAX_FILES)
        .map(|(path, t)| {
            let current = read(path);
            let (original, known) = original_of(t, current.as_deref());
            json!({
                "path": path,
                "status": if t.created { "created" } else if current.is_none() { "deleted" } else { "modified" },
                "edits": t.patches.len(),
                "original": original,
                "originalKnown": known,
                "current": current,
            })
        })
        .collect();
    json!({ "prompt": prompt, "files": files })
}

fn read_current(path: &str) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > MAX_FILE_BYTES {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

/// The last turn of a Claude session. Off the UI thread: transcripts run to tens of MB.
#[tauri::command(async)]
pub fn turn_changes(
    session_id: String,
    store: tauri::State<'_, std::sync::Arc<crate::store::Store>>,
) -> Value {
    let empty = json!({"prompt": null, "files": []});
    if store.session_agent(&session_id) != crate::agent::AgentId::Claude {
        return empty;
    }
    let Some(dir) = crate::pty::session_projects_dir(&store, &session_id) else {
        return empty;
    };
    let conversation = store.claude_conversation_id(&session_id);
    let Some(path) = crate::pty::transcript_path(&conversation, &dir) else {
        return empty;
    };
    let Ok(body) = std::fs::read_to_string(&path) else {
        return empty;
    };
    review_from(&body, &read_current)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prompt(text: &str) -> String {
        json!({"type":"user","origin":{"kind":"human"},"message":{"role":"user","content":text}})
            .to_string()
    }

    fn edit(path: &str, original: Option<&str>, patch: Value) -> String {
        json!({"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":"ok"}]},
               "toolUseResult":{"filePath":path,"oldString":"a","newString":"b","originalFile":original,"structuredPatch":patch}})
            .to_string()
    }

    fn write_create(path: &str, content: &str) -> String {
        json!({"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":"ok"}]},
               "toolUseResult":{"type":"create","filePath":path,"content":content,"structuredPatch":[],"originalFile":null}})
            .to_string()
    }

    fn hunk(new_start: u64, new_lines: u64, lines: &[&str]) -> Value {
        json!({"oldStart":new_start,"oldLines":0,"newStart":new_start,"newLines":new_lines,"lines":lines})
    }

    #[test]
    fn reverse_apply_undoes_a_replacement_and_an_insertion() {
        let now = "one\nTWO\nthree\nfour\ninserted\n";
        let hunks = vec![
            Hunk {
                new_start: 1,
                new_lines: 3,
                lines: vec![" one".into(), "-two".into(), "+TWO".into(), " three".into()],
            },
            Hunk {
                new_start: 4,
                new_lines: 2,
                lines: vec![" four".into(), "+inserted".into()],
            },
        ];
        assert_eq!(
            reverse_apply(now, &hunks).as_deref(),
            Some("one\ntwo\nthree\nfour\n")
        );
    }

    #[test]
    fn reverse_apply_refuses_a_file_that_moved_on() {
        let hunks = vec![Hunk {
            new_start: 1,
            new_lines: 1,
            lines: vec!["-a".into(), "+b".into()],
        }];
        assert_eq!(reverse_apply("something else\n", &hunks), None);
    }

    #[test]
    fn only_the_last_turn_counts_and_original_file_wins() {
        let t = [
            prompt("first"),
            edit("/w/old.ts", Some("x"), json!([])),
            prompt("fix the bug"),
            edit(
                "/w/a.ts",
                Some("before\n"),
                json!([hunk(1, 1, &["-before", "+after"])]),
            ),
            edit("/w/a.ts", None, json!([])),
            write_create("/w/new.ts", "hi"),
        ]
        .join("\n");
        let read = |p: &str| match p {
            "/w/a.ts" => Some("after\n".to_string()),
            "/w/new.ts" => Some("hi".to_string()),
            _ => None,
        };
        let r = review_from(&t, &read);
        assert_eq!(r["prompt"], "fix the bug");
        let files = r["files"].as_array().unwrap();
        assert_eq!(files.len(), 2, "old.ts belongs to the previous turn");
        assert_eq!(files[0]["path"], "/w/a.ts");
        assert_eq!(files[0]["original"], "before\n");
        assert_eq!(files[0]["edits"], 2);
        assert_eq!(files[0]["current"], "after\n");
        assert_eq!(files[1]["status"], "created");
        assert_eq!(files[1]["original"], "");
    }

    #[test]
    fn missing_original_is_rebuilt_from_disk_or_admitted_unknown() {
        let t = [
            prompt("go"),
            edit("/w/a.ts", None, json!([hunk(2, 1, &["-x", "+y"])])),
        ]
        .join("\n");
        let ok = review_from(&t, &|_| Some("1\ny\n3\n".to_string()));
        assert_eq!(ok["files"][0]["original"], "1\nx\n3\n");
        assert_eq!(ok["files"][0]["originalKnown"], true);
        let moved = review_from(&t, &|_| Some("rewritten\n".to_string()));
        assert_eq!(moved["files"][0]["original"], Value::Null);
        assert_eq!(moved["files"][0]["originalKnown"], false);
    }

    #[test]
    fn tool_results_are_not_mistaken_for_the_prompt() {
        // A turn with edits but no human prompt anywhere in the file (a resumed
        // conversation whose prompt predates the transcript): everything counts.
        let t = edit("/w/a.ts", Some("a"), json!([]));
        let r = review_from(&t, &|_| Some("b".to_string()));
        assert_eq!(r["prompt"], Value::Null);
        assert_eq!(r["files"][0]["path"], "/w/a.ts");
    }
}
