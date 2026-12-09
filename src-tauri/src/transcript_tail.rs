//! The END of a Claude session's conversation, read without reading the whole file.
//!
//! `transcript::session_transcript` reads and parses the entire `.jsonl`, and a resumed
//! session's transcript is routinely tens of megabytes. The Now page asks "what did it
//! last say" for every waiting and finished session, and its peek panel shows the last
//! stretch of one conversation; neither needs more than the tail. So this reads the
//! trailing `TAIL_CAP` bytes (as `context_window.rs` does for the context meter) and
//! parses only those lines, with the same `transcript::parse_line` every other reader uses.
//!
//! Read-only and Claude only. Anything missing is an empty answer, never an error: the
//! page then says less.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use serde::Serialize;
use serde_json::{json, Value};

/// How much of the transcript's tail is read.
pub const TAIL_CAP: u64 = 512 * 1024;
/// The most items one answer carries, whatever the caller asks for.
pub const TAIL_ITEMS_MAX: usize = 200;
/// How much of the agent's last message is returned. The page shortens it further.
pub const SAID_MAX_CHARS: usize = 600;

/// The end of one conversation.
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionTail {
    /// The last items of the conversation, oldest first, in `session_transcript`'s shape.
    pub items: Vec<Value>,
    /// The last thing the agent wrote in words, when the tail holds one.
    pub said: Option<String>,
    /// The conversation has more before `items` than this answer carries.
    pub earlier: bool,
}

/// The trailing `TAIL_CAP` bytes as lossy UTF-8, and whether the file is longer than that.
fn read_tail(path: &Path) -> Option<(String, bool)> {
    let mut f = File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let from = len.saturating_sub(TAIL_CAP);
    if from > 0 {
        f.seek(SeekFrom::Start(from)).ok()?;
    }
    let mut buf = Vec::with_capacity((len - from) as usize);
    f.read_to_end(&mut buf).ok()?;
    Some((String::from_utf8_lossy(&buf).into_owned(), from > 0))
}

/// The text of an assistant bubble, or `None` for any other item.
fn assistant_text(item: &Value) -> Option<&str> {
    if item.get("kind").and_then(Value::as_str) != Some("bubble") {
        return None;
    }
    if item.get("role").and_then(Value::as_str) != Some("assistant") {
        return None;
    }
    item.get("text").and_then(Value::as_str)
}

/// Build the answer from the tail's text.
///
/// `cut` says the text starts mid-file. Its first line is then a torn fragment (or, when
/// the cut happened to land on a line break, one whole line) and is dropped either way.
pub fn tail_from_text(text: &str, cut: bool, limit: usize) -> SessionTail {
    let mut lines = text.lines();
    if cut {
        lines.next();
    }
    let items: Vec<Value> = lines
        .filter(|l| !l.trim().is_empty())
        .flat_map(crate::transcript::parse_line)
        .collect();
    let said = items
        .iter()
        .rev()
        .find_map(assistant_text)
        .map(|t| t.chars().take(SAID_MAX_CHARS).collect::<String>());
    let start = items.len().saturating_sub(limit.min(TAIL_ITEMS_MAX));
    let kept: Vec<Value> = items
        .into_iter()
        .enumerate()
        .skip(start)
        .map(|(i, mut item)| {
            // A row key for the view, as `session_transcript` stamps one. It is the index
            // inside the tail, so it is stable only while the file fits the cap.
            if let Some(obj) = item.as_object_mut() {
                obj.insert("seq".into(), json!(i));
            }
            item
        })
        .collect();
    SessionTail {
        items: kept,
        said,
        earlier: cut || start > 0,
    }
}

/// Tauri command: the end of a session's conversation. `limit` is how many items to
/// return (at most `TAIL_ITEMS_MAX`); absent or 0 returns only `said`.
#[tauri::command(async)]
pub fn session_tail(
    session_id: String,
    limit: Option<usize>,
    store: tauri::State<'_, std::sync::Arc<crate::store::Store>>,
) -> SessionTail {
    if store.session_agent(&session_id) != crate::agent::AgentId::Claude {
        return SessionTail::default();
    }
    let Some(dir) = crate::pty::session_projects_dir(&store, &session_id) else {
        return SessionTail::default();
    };
    // The conversation the session is IN, not its own id: after a `/clear` those differ.
    let conversation = store.claude_conversation_id(&session_id);
    let Some(path) = crate::pty::transcript_path(&conversation, &dir) else {
        return SessionTail::default();
    };
    let Some((text, cut)) = read_tail(&path) else {
        return SessionTail::default();
    };
    tail_from_text(&text, cut, limit.unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(text: &str) -> String {
        json!({
            "type": "assistant",
            "message": { "content": [{ "type": "text", "text": text }] }
        })
        .to_string()
    }

    fn tool(name: &str) -> String {
        json!({
            "type": "assistant",
            "message": { "content": [{ "type": "tool_use", "id": "t1", "name": name, "input": {} }] }
        })
        .to_string()
    }

    #[test]
    fn the_last_words_are_the_last_assistant_text() {
        let text = [said("first"), tool("Bash"), said("second"), tool("Read")].join("\n");
        let tail = tail_from_text(&text, false, 0);
        assert_eq!(tail.said.as_deref(), Some("second"));
    }

    #[test]
    fn no_assistant_text_means_no_last_words() {
        let text = [tool("Bash"), String::new(), "not json".to_string()].join("\n");
        assert_eq!(tail_from_text(&text, false, 10).said, None);
        assert_eq!(tail_from_text("", false, 10), SessionTail::default());
    }

    #[test]
    fn a_limit_of_zero_returns_the_words_and_no_items() {
        let text = [said("a"), said("b")].join("\n");
        let tail = tail_from_text(&text, false, 0);
        assert!(tail.items.is_empty());
        assert_eq!(tail.said.as_deref(), Some("b"));
        // There is a conversation behind the empty list.
        assert!(tail.earlier);
    }

    #[test]
    fn the_newest_items_are_kept_and_numbered_by_their_place() {
        let text = (0..5)
            .map(|i| said(&format!("m{i}")))
            .collect::<Vec<_>>()
            .join("\n");
        let tail = tail_from_text(&text, false, 2);
        let texts: Vec<&str> = tail
            .items
            .iter()
            .filter_map(|i| i["text"].as_str())
            .collect();
        assert_eq!(texts, ["m3", "m4"]);
        assert_eq!(tail.items[0]["seq"], 3);
        assert_eq!(tail.items[1]["seq"], 4);
        assert!(tail.earlier);

        let all = tail_from_text(&text, false, 50);
        assert_eq!(all.items.len(), 5);
        assert!(!all.earlier);
    }

    #[test]
    fn a_cut_tail_drops_its_torn_first_line() {
        // The cut landed inside the first line: what is left of it still parses as JSON
        // here on purpose, to prove it is dropped by position and not by a parse failure.
        let text = [said("torn"), said("whole")].join("\n");
        let tail = tail_from_text(&text, true, 10);
        let texts: Vec<&str> = tail
            .items
            .iter()
            .filter_map(|i| i["text"].as_str())
            .collect();
        assert_eq!(texts, ["whole"]);
        assert!(tail.earlier);
    }

    #[test]
    fn the_item_count_and_the_words_are_bounded() {
        let text = (0..TAIL_ITEMS_MAX + 20)
            .map(|i| said(&format!("m{i}")))
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(
            tail_from_text(&text, false, usize::MAX).items.len(),
            TAIL_ITEMS_MAX
        );

        let long = "é".repeat(SAID_MAX_CHARS + 50);
        let tail = tail_from_text(&said(&long), false, 0);
        assert_eq!(tail.said.unwrap().chars().count(), SAID_MAX_CHARS);
    }

    #[test]
    fn only_the_tail_of_a_long_file_is_read() {
        let dir = std::env::temp_dir().join(format!("conduit-tail-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("c.jsonl");
        let filler = said(&"x".repeat(1024));
        let mut body = String::new();
        while (body.len() as u64) < TAIL_CAP + 64 * 1024 {
            body.push_str(&filler);
            body.push('\n');
        }
        body.push_str(&said("the end"));
        body.push('\n');
        std::fs::write(&path, &body).unwrap();

        let (text, cut) = read_tail(&path).unwrap();
        assert!(cut);
        assert_eq!(text.len() as u64, TAIL_CAP);
        assert_eq!(
            tail_from_text(&text, cut, 1).said.as_deref(),
            Some("the end")
        );

        std::fs::write(&path, said("short")).unwrap();
        let (text, cut) = read_tail(&path).unwrap();
        assert!(!cut);
        assert_eq!(tail_from_text(&text, cut, 1).said.as_deref(), Some("short"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
