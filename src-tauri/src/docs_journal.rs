//! What agents wrote in the vault, and the text they replaced.
//!
//! Two of the three kinds of agent that may write notes do so with nobody watching (a root
//! chat, a hired agent on a schedule), so every agent write can be undone: before a note's
//! text is replaced, the old text is copied to `<dataDir>/docs-history/`, and each write is
//! a line in `docs-agent-log.json`. Settings → Docs lists them and can put the old text back.
//!
//! Both are bounded, and both live in the data directory, never in the vault and never in
//! `state.json`. A log that will not parse is started again: it is a convenience, and the
//! copies it pointed at are swept with it. Nothing here goes to `diag`.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Writes remembered.
pub const LOG_MAX: usize = 500;
/// Copies of replaced text kept.
pub const COPIES_MAX: usize = 200;
/// And their total size.
pub const COPIES_MAX_BYTES: u64 = 50 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub at_ms: u64,
    /// Who wrote: "Fix login (Conduit)", "chat: Research", "agent: Planner", or "you" for
    /// a restore.
    pub who: String,
    /// `vault_create`, `vault_write`, `vault_append`, or `restore`.
    pub tool: String,
    /// Vault-relative.
    pub path: String,
    /// The vault this was written in, so a log is never applied to another vault.
    pub vault: String,
    /// Whether the text from before this write is still kept.
    pub has_copy: bool,
}

#[derive(Serialize, Deserialize, Default)]
struct LogFile {
    entries: Vec<Entry>,
}

pub struct Journal {
    dir: PathBuf,
    log: PathBuf,
    lock: Mutex<()>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl Journal {
    /// The app's journal, under the data directory.
    pub fn in_data_dir(data_dir: &Path) -> Self {
        Self {
            dir: data_dir.join("docs-history"),
            log: data_dir.join("docs-agent-log.json"),
            lock: Mutex::new(()),
        }
    }

    fn read(&self) -> Vec<Entry> {
        fs::read(&self.log)
            .ok()
            .and_then(|b| serde_json::from_slice::<LogFile>(&b).ok())
            .map(|f| f.entries)
            .unwrap_or_default()
    }

    fn copy_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.txt"))
    }

    fn save(&self, entries: &[Entry]) {
        if let Ok(bytes) = serde_json::to_vec(&LogFile {
            entries: entries.to_vec(),
        }) {
            let _ = crate::machines::write_private(&self.log, &bytes, 0o600);
        }
    }

    /// Record one write. `before` is the text it replaced (none for a new note).
    pub fn record(
        &self,
        who: &str,
        tool: &str,
        vault: &Path,
        path: &str,
        before: Option<&[u8]>,
    ) -> Entry {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let id = uuid::Uuid::new_v4().simple().to_string();
        let has_copy = before.is_some_and(|bytes| {
            fs::create_dir_all(&self.dir).is_ok()
                && crate::machines::write_private(&self.copy_path(&id), bytes, 0o600).is_ok()
        });
        let entry = Entry {
            id,
            at_ms: now_ms(),
            who: who.to_string(),
            tool: tool.to_string(),
            path: path.to_string(),
            vault: vault.to_string_lossy().to_string(),
            has_copy,
        };
        let mut entries = self.read();
        entries.push(entry.clone());
        self.trim(&mut entries);
        self.save(&entries);
        entry
    }

    /// Keep the log and the copies inside their bounds, oldest dropped first. A copy with
    /// no line in the log is removed too.
    fn trim(&self, entries: &mut Vec<Entry>) {
        if entries.len() > LOG_MAX {
            let cut = entries.len() - LOG_MAX;
            for gone in entries.drain(..cut) {
                let _ = fs::remove_file(self.copy_path(&gone.id));
            }
        }
        let size = |e: &Entry| {
            fs::metadata(self.copy_path(&e.id))
                .map(|m| m.len())
                .unwrap_or(0)
        };
        let mut count = entries.iter().filter(|e| e.has_copy).count();
        let mut bytes: u64 = entries.iter().filter(|e| e.has_copy).map(size).sum();
        for e in entries.iter_mut() {
            if count <= COPIES_MAX && bytes <= COPIES_MAX_BYTES {
                break;
            }
            if e.has_copy {
                bytes = bytes.saturating_sub(size(e));
                count -= 1;
                let _ = fs::remove_file(self.copy_path(&e.id));
                e.has_copy = false;
            }
        }
        let kept: std::collections::HashSet<String> = entries
            .iter()
            .filter(|e| e.has_copy)
            .map(|e| format!("{}.txt", e.id))
            .collect();
        if let Ok(dir) = fs::read_dir(&self.dir) {
            for file in dir.flatten() {
                let name = file.file_name().to_string_lossy().to_string();
                if name.ends_with(".txt") && !kept.contains(&name) {
                    let _ = fs::remove_file(file.path());
                }
            }
        }
    }

    /// The writes made in `vault`, newest first.
    pub fn list(&self, vault: &Path) -> Vec<Entry> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let vault = vault.to_string_lossy();
        let mut entries: Vec<Entry> = self
            .read()
            .into_iter()
            .filter(|e| e.vault == vault)
            .collect();
        entries.reverse();
        entries
    }

    /// One write and the text from before it, if that is still kept.
    pub fn copy(&self, id: &str) -> Option<(Entry, Vec<u8>)> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        // The id names a file: it is only ever one this journal made.
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let entry = self.read().into_iter().find(|e| e.id == id)?;
        let bytes = fs::read(self.copy_path(id)).ok()?;
        Some((entry, bytes))
    }
}

/// Put back the text a note had before the write `id`, in the vault at `root`. The text
/// there now is kept in turn, so a restore can itself be undone. Returns the note's path.
pub fn restore(root: &Path, journal: &Journal, id: &str) -> Result<String, String> {
    use crate::vault_ops::{self, NoteRead, WriteOutcome};
    let (entry, bytes) = journal
        .copy(id)
        .ok_or("The text from before that change is no longer kept.")?;
    if entry.vault != root.to_string_lossy() {
        return Err("That change was made in another vault.".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "That copy is not text.".to_string())?;
    let now = match vault_ops::read_note(root, &entry.path).map_err(|e| e.message())? {
        NoteRead::Text { text, .. } => text,
        _ => return Err("That note cannot be read right now.".into()),
    };
    match vault_ops::write_note(root, &entry.path, &text, None).map_err(|e| e.message())? {
        WriteOutcome::Saved { .. } => {}
        _ => return Err("That note is no longer there.".into()),
    }
    journal.record("you", "restore", root, &entry.path, Some(now.as_bytes()));
    Ok(entry.path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn journal() -> (PathBuf, Journal) {
        let dir =
            std::env::temp_dir().join(format!("conduit-docs-journal-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let j = Journal::in_data_dir(&dir);
        (dir, j)
    }

    #[test]
    fn a_write_is_listed_newest_first_with_the_text_it_replaced() {
        let (_dir, j) = journal();
        let vault = Path::new("/v");
        let made = j.record("agent: A", "vault_create", vault, "New.md", None);
        let wrote = j.record("chat: B", "vault_write", vault, "Old.md", Some(b"before"));
        assert!(!made.has_copy);
        assert!(wrote.has_copy);
        let list = j.list(vault);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].path, "Old.md");
        assert_eq!(list[0].who, "chat: B");
        assert_eq!(j.copy(&wrote.id).unwrap().1, b"before");
        assert!(j.copy(&made.id).is_none());
    }

    #[test]
    fn another_vaults_writes_are_not_listed() {
        let (_dir, j) = journal();
        j.record("a", "vault_write", Path::new("/one"), "n.md", Some(b"x"));
        assert_eq!(j.list(Path::new("/two")), Vec::new());
        assert_eq!(j.list(Path::new("/one")).len(), 1);
    }

    #[test]
    fn an_id_that_is_not_one_of_ours_reads_nothing() {
        let (dir, j) = journal();
        fs::write(dir.join("secret.txt"), "x").unwrap();
        for id in ["../secret", "", "..", "zz", "../docs-agent-log.json"] {
            assert!(j.copy(id).is_none(), "{id}");
        }
    }

    #[test]
    fn the_log_and_the_copies_stay_inside_their_bounds() {
        let (dir, j) = journal();
        let vault = Path::new("/v");
        let first = j.record("a", "vault_write", vault, "first.md", Some(b"oldest"));
        for i in 0..COPIES_MAX {
            j.record("a", "vault_write", vault, &format!("{i}.md"), Some(b"x"));
        }
        // The oldest copy went; its line stays, saying the text is no longer kept.
        assert!(j.copy(&first.id).is_none());
        let list = j.list(vault);
        assert_eq!(list.len(), COPIES_MAX + 1);
        assert!(!list.last().unwrap().has_copy);
        assert_eq!(list.iter().filter(|e| e.has_copy).count(), COPIES_MAX);
        let files = fs::read_dir(dir.join("docs-history")).unwrap().count();
        assert_eq!(files, COPIES_MAX);
    }

    #[test]
    fn a_restore_puts_the_old_text_back_and_can_be_undone() {
        let (dir, j) = journal();
        let root = dir.join("vault");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("n.md"), "what the agent wrote\r\n").unwrap();
        let wrote = j.record("agent: A", "vault_write", &root, "n.md", Some(b"mine\r\n"));
        assert_eq!(restore(&root, &j, &wrote.id).unwrap(), "n.md");
        // Byte for byte, line endings included.
        assert_eq!(fs::read(root.join("n.md")).unwrap(), b"mine\r\n");
        let list = j.list(&root);
        assert_eq!(list[0].tool, "restore");
        assert_eq!(list[0].who, "you");
        // Undo the restore.
        restore(&root, &j, &list[0].id).unwrap();
        assert_eq!(
            fs::read(root.join("n.md")).unwrap(),
            b"what the agent wrote\r\n"
        );

        // Another vault's change, a write with no copy, and a note that is gone.
        assert!(restore(&dir.join("other"), &j, &wrote.id).is_err());
        let made = j.record("agent: A", "vault_create", &root, "new.md", None);
        assert!(restore(&root, &j, &made.id).is_err());
        fs::remove_file(root.join("n.md")).unwrap();
        assert!(restore(&root, &j, &wrote.id).is_err());
        assert!(
            !root.join("n.md").exists(),
            "a restore never brings a deleted note back"
        );
    }

    #[test]
    fn a_log_that_will_not_parse_is_started_again() {
        let (dir, j) = journal();
        fs::write(dir.join("docs-agent-log.json"), "{ not json").unwrap();
        assert!(j.list(Path::new("/v")).is_empty());
        j.record("a", "vault_create", Path::new("/v"), "n.md", None);
        assert_eq!(j.list(Path::new("/v")).len(), 1);
    }
}
