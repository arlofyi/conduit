//! Paths inside the Docs vault.
//!
//! Every vault command takes a path RELATIVE to the vault root with `/` separators. This
//! module is the one place such a path is checked and turned into a real one: validated
//! per segment and walked with `symlink_metadata`, never joined onto the root as a string.
//! A symlink is followed only when its target stays inside the vault.

use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathError {
    /// Malformed: empty segment, `.`/`..`, a separator or NUL inside a segment, a bad name.
    Invalid,
    /// Names a folder Conduit keeps out of the vault view (`.obsidian`, `.trash`, dot dirs).
    Hidden,
    NotFound,
    /// Resolves, through a link, to somewhere outside the vault.
    Outside,
    Io(String),
}

impl PathError {
    pub fn message(&self) -> String {
        match self {
            Self::Invalid => "That name or path isn't allowed.".into(),
            Self::Hidden => "That folder isn't part of the vault view.".into(),
            Self::NotFound => "Not found in the vault.".into(),
            Self::Outside => "That path leads outside the vault.".into(),
            Self::Io(e) => e.clone(),
        }
    }
}

impl From<std::io::Error> for PathError {
    fn from(e: std::io::Error) -> Self {
        if e.kind() == std::io::ErrorKind::NotFound {
            Self::NotFound
        } else {
            Self::Io(e.to_string())
        }
    }
}

/// Hidden from tree, index and search: anything whose name starts with a dot.
pub fn is_hidden_name(name: &str) -> bool {
    name.starts_with('.')
}

/// A Windows 8.3 short-name alias (`PROGRA~1`): it can name a hidden entry without
/// spelling it, so Windows refuses it.
fn is_short_name_alias(seg: &str) -> bool {
    seg.as_bytes()
        .windows(2)
        .any(|w| w[0] == b'~' && w[1].is_ascii_digit())
}

/// True if a name is one Windows reserves for a device (`CON`, `NUL`, `COM1`, `LPT9.txt`...).
fn reserved_windows_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != b'0')
}

/// Split a vault-relative path into checked segments. `""` is the vault root.
pub fn check_rel(rel: &str) -> Result<Vec<String>, PathError> {
    if rel.is_empty() {
        return Ok(Vec::new());
    }
    let segs: Vec<&str> = rel.split('/').collect();
    if segs.len() > 64 {
        return Err(PathError::Invalid);
    }
    for seg in &segs {
        if seg.is_empty() || *seg == "." || *seg == ".." || seg.contains(['\\', '\0']) {
            return Err(PathError::Invalid);
        }
        if cfg!(windows) && (seg.contains(':') || is_short_name_alias(seg)) {
            return Err(PathError::Invalid);
        }
    }
    if segs.iter().any(|s| is_hidden_name(s)) {
        return Err(PathError::Hidden);
    }
    Ok(segs.into_iter().map(str::to_string).collect())
}

/// A name Conduit will CREATE (a note, folder or rename target). Stricter than what it
/// will list: these characters break links (`# ^ | [ ]`) or a filesystem somewhere.
pub fn valid_note_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.starts_with('.')
        && !name.ends_with([' ', '.'])
        && !name.contains(['#', '^', '|', '[', ']', ':', '\\', '/', '\0'])
        && !name.chars().any(char::is_control)
        && !reserved_windows_name(name)
}

fn canonical_root(root: &Path) -> Result<PathBuf, PathError> {
    Ok(fs::canonicalize(root)?)
}

/// Resolve a relative path to something that exists inside the vault.
pub fn resolve_existing(root: &Path, rel: &str) -> Result<PathBuf, PathError> {
    let segs = check_rel(rel)?;
    let canon_root = canonical_root(root)?;
    let mut cur = root.to_path_buf();
    for seg in &segs {
        cur.push(seg);
        let meta = fs::symlink_metadata(&cur)?;
        if meta.file_type().is_symlink() {
            let target = fs::canonicalize(&cur)?;
            if !target.starts_with(&canon_root) {
                return Err(PathError::Outside);
            }
            cur = target;
        }
    }
    Ok(cur)
}

/// Resolve a relative path for something about to be created: the parent must exist
/// inside the vault and the last segment must be a name Conduit will create.
pub fn resolve_new(root: &Path, rel: &str) -> Result<PathBuf, PathError> {
    let segs = check_rel(rel)?;
    let Some((name, parents)) = segs.split_last() else {
        return Err(PathError::Invalid);
    };
    if !valid_note_name(name) {
        return Err(PathError::Invalid);
    }
    let parent = resolve_existing(root, &parents.join("/"))?;
    if !fs::metadata(&parent)?.is_dir() {
        return Err(PathError::Invalid);
    }
    Ok(parent.join(name))
}

/// The parent folder of a relative path (`""` for a top-level entry).
pub fn parent_of(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(p, _)| p).unwrap_or("")
}

/// The last segment of a relative path.
pub fn name_of(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(_, n)| n).unwrap_or(rel)
}

#[cfg(test)]
pub(crate) fn temp_vault(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "conduit-vault-{tag}-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_is_empty_rel() {
        assert_eq!(check_rel("").unwrap(), Vec::<String>::new());
    }

    #[test]
    fn refuses_traversal_and_absolute() {
        for bad in [
            "..", "a/../b", "/etc", "a//b", "a/./b", "a\0b", "a/", "a\\b",
        ] {
            assert!(matches!(check_rel(bad), Err(PathError::Invalid)), "{bad}");
        }
    }

    #[test]
    fn refuses_hidden_segments() {
        for bad in [".obsidian/app.json", "a/.trash/x.md", ".git"] {
            assert!(matches!(check_rel(bad), Err(PathError::Hidden)), "{bad}");
        }
    }

    #[test]
    fn accepts_ordinary_and_odd_existing_names() {
        for ok in [
            "a.md",
            "Folder/Sub/Note 1.md",
            "100% done 🙂.md",
            "a#b.md",
            "x [1].md",
        ] {
            assert!(check_rel(ok).is_ok(), "{ok}");
        }
    }

    #[test]
    fn note_names() {
        for ok in ["Roadmap.md", "Q1 plan.md", "日本語.md", "a🙂.md", "100%.md"] {
            assert!(valid_note_name(ok), "{ok}");
        }
        for bad in [
            "a#b.md",
            "a^b.md",
            "a|b.md",
            "a[b.md",
            "a]b.md",
            "a:b.md",
            ".hidden.md",
            "trail .",
            "trail ",
            "",
            "CON.md",
            "a/b.md",
            "a\nb.md",
        ] {
            assert!(!valid_note_name(bad), "{bad:?}");
        }
        assert!(!valid_note_name(&"x".repeat(256)));
    }

    #[cfg(unix)]
    #[test]
    fn symlink_inside_is_followed_outside_is_refused() {
        let root = temp_vault("links");
        let outside = temp_vault("links-out");
        fs::create_dir_all(root.join("real")).unwrap();
        fs::write(root.join("real/a.md"), "a").unwrap();
        fs::write(outside.join("x.md"), "x").unwrap();
        std::os::unix::fs::symlink(root.join("real"), root.join("link_in")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("link_out")).unwrap();

        assert!(resolve_existing(&root, "link_in/a.md").is_ok());
        assert_eq!(
            resolve_existing(&root, "link_out/x.md"),
            Err(PathError::Outside)
        );
        fs::remove_dir_all(&root).ok();
        fs::remove_dir_all(&outside).ok();
    }

    #[test]
    fn resolve_existing_finds_files_and_reports_missing() {
        let root = temp_vault("exist");
        fs::create_dir_all(root.join("a")).unwrap();
        fs::write(root.join("a/n.md"), "n").unwrap();
        assert_eq!(
            resolve_existing(&root, "a/n.md").unwrap(),
            root.join("a/n.md")
        );
        assert_eq!(resolve_existing(&root, "").unwrap(), root);
        assert_eq!(resolve_existing(&root, "a/zz.md"), Err(PathError::NotFound));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn resolve_new_refuses_missing_parent_and_bad_name() {
        let root = temp_vault("new");
        fs::create_dir_all(root.join("a")).unwrap();
        fs::write(root.join("file.md"), "f").unwrap();
        assert_eq!(
            resolve_new(&root, "a/new.md").unwrap(),
            root.join("a/new.md")
        );
        assert_eq!(resolve_new(&root, "nope/new.md"), Err(PathError::NotFound));
        assert_eq!(resolve_new(&root, "a/b#c.md"), Err(PathError::Invalid));
        assert_eq!(resolve_new(&root, "file.md/x.md"), Err(PathError::Invalid));
        assert_eq!(resolve_new(&root, ""), Err(PathError::Invalid));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn parent_and_name() {
        assert_eq!(parent_of("a/b/c.md"), "a/b");
        assert_eq!(parent_of("c.md"), "");
        assert_eq!(name_of("a/b/c.md"), "c.md");
        assert_eq!(name_of("c.md"), "c.md");
    }
}
