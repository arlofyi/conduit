//! A room's own copy of its conversation.
//!
//! A room (root chat) is listed by Conduit, but its words live in Claude's transcript
//! store, and Claude Code deletes a transcript after 30 days by default. A room older
//! than that opened as if it were new and its next message started a fresh conversation.
//! So Conduit keeps a copy of each Claude room's transcript, shows it when Claude's is
//! gone, and puts it back before a turn so `--resume` continues the same conversation.
//!
//! The copy lives in `<dataDir>/room-transcripts/`, NOT under `<dataDir>/rootchat/`:
//! that folder rides every room's `--add-dir`, and a room may have read a private
//! session. `send_turn` also denies this directory to every room's file tools.
//!
//! Every function takes the mirror directory, so the tests run in a temp dir. Every
//! failure degrades to "no mirror"; none may fail a turn.
//!
//! Design: `docs/superpowers/specs/2026-12-08-room-transcript-mirror-design.md`.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// `<dataDir>/room-transcripts`.
pub fn mirror_dir() -> PathBuf {
    crate::store::data_dir().join("room-transcripts")
}

/// Where a room's mirror is kept, or None for an id that is not safe to put in a path.
/// Room ids are uuids; this is checked here, once, rather than trusted.
pub fn mirror_path(dir: &Path, chat_id: &str) -> Option<PathBuf> {
    let plain = !chat_id.is_empty()
        && chat_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-');
    plain.then(|| dir.join(format!("{chat_id}.jsonl")))
}

/// Open a new file only this user can read. Created with the mode, never narrowed after.
fn create_private(path: &Path) -> io::Result<fs::File> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}

/// Copy `from` into the NEW file `to`, removing a half-written `to` if the copy fails.
fn copy_new(from: &Path, to: &Path) -> io::Result<()> {
    let mut src = fs::File::open(from)?;
    let mut dst = create_private(to)?;
    let done = io::copy(&mut src, &mut dst).and_then(|_| dst.sync_all());
    if done.is_err() {
        drop(dst);
        let _ = fs::remove_file(to);
    }
    done
}

/// Copy Claude's transcript into the mirror. `Ok(false)` when nothing was written: the
/// source is missing, or it is not longer than the mirror. A transcript only grows, so a
/// shorter source is a conversation that started over, and the mirror is then the only
/// copy of the old one.
pub fn save(dir: &Path, chat_id: &str, source: &Path) -> io::Result<bool> {
    let Some(mirror) = mirror_path(dir, chat_id) else {
        return Ok(false);
    };
    let Ok(source_len) = fs::metadata(source).map(|m| m.len()) else {
        return Ok(false);
    };
    let mirror_len = fs::metadata(&mirror).map(|m| m.len()).unwrap_or(0);
    if source_len <= mirror_len {
        return Ok(false);
    }
    fs::create_dir_all(dir)?;
    // A temp file renamed over the mirror: a reader never sees half a copy, and a crash
    // mid-copy leaves the old mirror whole. The name is unique so two saves cannot share it.
    let temp = dir.join(format!(".{chat_id}.{}.tmp", uuid::Uuid::new_v4()));
    copy_new(source, &temp)?;
    if let Err(e) = fs::rename(&temp, &mirror) {
        let _ = fs::remove_file(&temp);
        return Err(e);
    }
    Ok(true)
}

/// Put the mirror back where Claude looks for it, when Claude has no transcript for this
/// room anywhere under `projects_dir`. `cwd` is the directory the turn runs in: Claude
/// keeps a conversation under a folder named for it. Never writes over an existing file.
/// `Ok(true)` when a transcript was restored.
pub fn restore(dir: &Path, chat_id: &str, projects_dir: &Path, cwd: &Path) -> io::Result<bool> {
    let Some(mirror) = mirror_path(dir, chat_id) else {
        return Ok(false);
    };
    if !mirror.is_file() || crate::pty::transcript_exists(chat_id, projects_dir) {
        return Ok(false);
    }
    let folder = projects_dir.join(crate::app_control::claude_slug(&cwd.to_string_lossy()));
    fs::create_dir_all(&folder)?;
    // create-new: if a file appeared here since the check, it is Claude's and it stays.
    match copy_new(&mirror, &folder.join(format!("{chat_id}.jsonl"))) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e),
    }
}

/// The room is gone; so is its copy.
pub fn remove(dir: &Path, chat_id: &str) {
    if let Some(mirror) = mirror_path(dir, chat_id) {
        let _ = fs::remove_file(mirror);
    }
}

/// The transcript to read a room's history from: Claude's when it exists, else the mirror.
pub fn readable(dir: &Path, chat_id: &str, projects_dir: &Path) -> Option<PathBuf> {
    crate::pty::transcript_path(chat_id, projects_dir)
        .or_else(|| mirror_path(dir, chat_id).filter(|m| m.is_file()))
}

/// Mirror every room that still has a transcript. Run once at startup, so rooms made
/// before the mirror existed are covered without waiting for their next message.
/// Each room is `(chat id, its projects dir)`. Returns how many were written.
pub fn backfill(dir: &Path, rooms: &[(String, PathBuf)]) -> usize {
    rooms
        .iter()
        .filter(|(chat_id, projects)| {
            crate::pty::transcript_path(chat_id, projects)
                .is_some_and(|source| save(dir, chat_id, &source).unwrap_or(false))
        })
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "292efe2a-0200-40ed-ad6e-7132241b98a9";

    struct Tmp(PathBuf);
    impl Tmp {
        fn new(tag: &str) -> Tmp {
            let p =
                std::env::temp_dir().join(format!("conduit-roomtx-{tag}-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&p).unwrap();
            Tmp(p)
        }
        fn mirror(&self) -> PathBuf {
            self.0.join("mirror")
        }
        fn projects(&self) -> PathBuf {
            let p = self.0.join("projects");
            fs::create_dir_all(&p).unwrap();
            p
        }
        /// A transcript Claude wrote for `ID` under the folder `slug`.
        fn claude_file(&self, slug: &str, text: &str) -> PathBuf {
            let d = self.projects().join(slug);
            fs::create_dir_all(&d).unwrap();
            let f = d.join(format!("{ID}.jsonl"));
            fs::write(&f, text).unwrap();
            f
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_mirror_path_is_only_given_for_a_plain_id() {
        let dir = Path::new("/m");
        assert_eq!(mirror_path(dir, ID), Some(dir.join(format!("{ID}.jsonl"))));
        for bad in ["", "..", "../x", "a/b", "a\\b", "a.b", "a b", "é"] {
            assert_eq!(mirror_path(dir, bad), None, "{bad:?}");
        }
    }

    #[test]
    fn save_copies_the_transcript() {
        let t = Tmp::new("save");
        let src = t.claude_file("-ws", "line one\n");
        assert!(save(&t.mirror(), ID, &src).unwrap());
        let m = mirror_path(&t.mirror(), ID).unwrap();
        assert_eq!(fs::read_to_string(m).unwrap(), "line one\n");
    }

    #[test]
    fn save_replaces_a_shorter_mirror_and_leaves_no_temp_file() {
        let t = Tmp::new("grow");
        let src = t.claude_file("-ws", "one\n");
        save(&t.mirror(), ID, &src).unwrap();
        fs::write(&src, "one\ntwo\n").unwrap();
        assert!(save(&t.mirror(), ID, &src).unwrap());
        let m = mirror_path(&t.mirror(), ID).unwrap();
        assert_eq!(fs::read_to_string(m).unwrap(), "one\ntwo\n");
        assert_eq!(fs::read_dir(t.mirror()).unwrap().count(), 1);
    }

    #[test]
    fn save_never_shrinks_a_mirror() {
        let t = Tmp::new("shrink");
        let src = t.claude_file("-ws", "a long conversation\n");
        save(&t.mirror(), ID, &src).unwrap();
        // The conversation started over under the same id: a short new file.
        fs::write(&src, "new\n").unwrap();
        assert!(!save(&t.mirror(), ID, &src).unwrap());
        let m = mirror_path(&t.mirror(), ID).unwrap();
        assert_eq!(fs::read_to_string(m).unwrap(), "a long conversation\n");
        // The same length is not written again either.
        fs::write(&src, "a long conversation\n").unwrap();
        assert!(!save(&t.mirror(), ID, &src).unwrap());
    }

    #[test]
    fn save_of_a_missing_source_or_a_bad_id_writes_nothing() {
        let t = Tmp::new("missing");
        assert!(!save(&t.mirror(), ID, &t.0.join("nope.jsonl")).unwrap());
        let src = t.claude_file("-ws", "x\n");
        assert!(!save(&t.mirror(), "../evil", &src).unwrap());
        assert!(!t.0.join("evil.jsonl").exists());
    }

    #[test]
    fn restore_puts_the_mirror_under_the_folder_named_for_the_cwd() {
        let t = Tmp::new("restore");
        let src = t.claude_file("-ws", "kept\n");
        save(&t.mirror(), ID, &src).unwrap();
        fs::remove_dir_all(t.projects()).unwrap(); // Claude's sweep
        let projects = t.projects();
        assert!(restore(&t.mirror(), ID, &projects, Path::new("/Users/me/my code")).unwrap());
        let back = projects
            .join("-Users-me-my-code")
            .join(format!("{ID}.jsonl"));
        assert_eq!(fs::read_to_string(back).unwrap(), "kept\n");
        assert!(crate::pty::transcript_exists(ID, &projects));
    }

    #[test]
    fn restore_does_nothing_while_claude_has_the_transcript_anywhere() {
        let t = Tmp::new("present");
        let src = t.claude_file("-elsewhere", "claude's own, newer\n");
        fs::create_dir_all(t.mirror()).unwrap();
        fs::write(mirror_path(&t.mirror(), ID).unwrap(), "old\n").unwrap();
        assert!(!restore(&t.mirror(), ID, &t.projects(), Path::new("/ws")).unwrap());
        assert_eq!(fs::read_to_string(src).unwrap(), "claude's own, newer\n");
        assert!(!t.projects().join("-ws").exists());
    }

    #[test]
    fn restore_with_no_mirror_is_false_and_creates_nothing() {
        let t = Tmp::new("nomirror");
        let projects = t.projects();
        assert!(!restore(&t.mirror(), ID, &projects, Path::new("/ws")).unwrap());
        assert_eq!(fs::read_dir(&projects).unwrap().count(), 0);
        assert!(!restore(&t.mirror(), "../evil", &projects, Path::new("/ws")).unwrap());
    }

    #[test]
    fn remove_deletes_the_mirror() {
        let t = Tmp::new("remove");
        let src = t.claude_file("-ws", "x\n");
        save(&t.mirror(), ID, &src).unwrap();
        remove(&t.mirror(), ID);
        assert!(!mirror_path(&t.mirror(), ID).unwrap().exists());
        remove(&t.mirror(), ID); // a second time is not an error
        remove(&t.mirror(), "../evil");
    }

    #[test]
    fn history_reads_claudes_transcript_and_falls_back_to_the_mirror() {
        let t = Tmp::new("readable");
        assert_eq!(readable(&t.mirror(), ID, &t.projects()), None);
        let src = t.claude_file("-ws", "x\n");
        save(&t.mirror(), ID, &src).unwrap();
        assert_eq!(readable(&t.mirror(), ID, &t.projects()), Some(src.clone()));
        fs::remove_file(&src).unwrap();
        assert_eq!(
            readable(&t.mirror(), ID, &t.projects()),
            mirror_path(&t.mirror(), ID)
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_mirror_is_private_to_the_user() {
        use std::os::unix::fs::PermissionsExt;
        let t = Tmp::new("mode");
        let src = t.claude_file("-ws", "x\n");
        save(&t.mirror(), ID, &src).unwrap();
        let mode = fs::metadata(mirror_path(&t.mirror(), ID).unwrap())
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn backfill_mirrors_rooms_that_have_a_transcript_and_skips_the_rest() {
        let t = Tmp::new("backfill");
        t.claude_file("-ws", "x\n");
        let rooms = vec![
            (ID.to_string(), t.projects()),
            (
                "11111111-2222-3333-4444-555555555555".to_string(),
                t.projects(),
            ),
            (ID.to_string(), t.0.join("no-such-projects-dir")),
        ];
        assert_eq!(backfill(&t.mirror(), &rooms), 1);
        assert!(mirror_path(&t.mirror(), ID).unwrap().is_file());
        // Nothing new to copy the second time.
        assert_eq!(backfill(&t.mirror(), &rooms), 0);
    }
}
