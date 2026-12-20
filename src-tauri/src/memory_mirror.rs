//! Conduit's own copy of a session's transcript (memory stage 4): Claude deletes a
//! transcript after 30 days, and consolidation reads it later. One file per session in its
//! scope's folder (`transcript.jsonl`; a private session's in its sealed compartment), 0600,
//! appended to and never shrunk. A cursor per session (conversation id, bytes copied) says
//! what is new; a new conversation, or a shorter file under the same one, starts its copy
//! again after a separator line, so nothing is ever lost or copied twice.

use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};

/// The line written before a copy that starts again.
pub const SEPARATOR: &str = "{\"conduitMirror\":\"restarted\"}";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Cursor {
    pub conversation: String,
    pub copied: u64,
    /// The person deleted this session's copy: it is never made again (stage 4 review).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deleted: bool,
}

/// Append what `src` holds beyond `cursor` to `dst`. Answers the new cursor.
pub fn save(
    src: &Path,
    dst: &Path,
    conversation: &str,
    cursor: Option<&Cursor>,
) -> io::Result<Cursor> {
    let len = std::fs::metadata(src)?.len();
    let from = match cursor {
        Some(c) if c.conversation == conversation && len >= c.copied => c.copied,
        _ => 0,
    };
    let restart = from == 0 && cursor.is_some_and(|c| c.copied > 0);
    if from == len && !restart {
        return Ok(Cursor {
            conversation: conversation.to_string(),
            copied: len,
            deleted: false,
        });
    }
    if let Some(dir) = dst.parent() {
        crate::memory_store::private_dir(dir)?;
    }
    let mut o = std::fs::OpenOptions::new();
    o.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut out = o.open(dst)?;
    if restart && std::fs::metadata(dst)?.len() > 0 {
        out.write_all(SEPARATOR.as_bytes())?;
        out.write_all(b"\n")?;
    }
    let mut f = std::fs::File::open(src)?;
    f.seek(SeekFrom::Start(from))?;
    let mut rest = Vec::with_capacity((len - from) as usize);
    f.take(len - from).read_to_end(&mut rest)?;
    out.write_all(&rest)?;
    out.sync_all()?;
    Ok(Cursor {
        conversation: conversation.to_string(),
        copied: from + rest.len() as u64,
        deleted: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("mirror-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn it_copies_what_is_new_and_never_twice() {
        let d = tmp();
        let (src, dst) = (d.join("a.jsonl"), d.join("m/transcript.jsonl"));
        std::fs::write(&src, "one\n").unwrap();
        let c = save(&src, &dst, "c1", None).unwrap();
        std::fs::write(&src, "one\ntwo\n").unwrap();
        let c = save(&src, &dst, "c1", Some(&c)).unwrap();
        let c = save(&src, &dst, "c1", Some(&c)).unwrap();
        assert_eq!(std::fs::read_to_string(&dst).unwrap(), "one\ntwo\n");
        assert_eq!(c.copied, 8);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_new_conversation_or_a_shorter_file_starts_again_and_never_shrinks_it() {
        let d = tmp();
        let (src, dst) = (d.join("a.jsonl"), d.join("transcript.jsonl"));
        std::fs::write(&src, "old one\nold two\n").unwrap();
        let c = save(&src, &dst, "c1", None).unwrap();
        // /clear: a new conversation, a new and shorter file.
        let src2 = d.join("b.jsonl");
        std::fs::write(&src2, "new\n").unwrap();
        let c = save(&src2, &dst, "c2", Some(&c)).unwrap();
        // Every later turn of it copies only what is new.
        std::fs::write(&src2, "new\nmore\n").unwrap();
        let c = save(&src2, &dst, "c2", Some(&c)).unwrap();
        assert_eq!(
            std::fs::read_to_string(&dst).unwrap(),
            format!("old one\nold two\n{SEPARATOR}\nnew\nmore\n")
        );
        // The same conversation's file shrank: copied again, after a separator.
        std::fs::write(&src2, "x\n").unwrap();
        save(&src2, &dst, "c2", Some(&c)).unwrap();
        assert!(std::fs::read_to_string(&dst)
            .unwrap()
            .ends_with(&format!("more\n{SEPARATOR}\nx\n")));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn the_mirror_is_0600() {
        use std::os::unix::fs::PermissionsExt;
        let d = tmp();
        let (src, dst) = (d.join("a.jsonl"), d.join("transcript.jsonl"));
        std::fs::write(&src, "x\n").unwrap();
        save(&src, &dst, "c1", None).unwrap();
        assert_eq!(
            std::fs::metadata(&dst).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let _ = std::fs::remove_dir_all(&d);
    }
}
