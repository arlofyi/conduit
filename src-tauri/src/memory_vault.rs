//! A scope's vault folder, where its pages go, and file names made from records (memory
//! spec 6.3, 6.9). Pure apart from `Memory::vault`, which creates the folders it names.
//!
//! - A scope with no `vault_path` has a vault Conduit created in its data folder; one with a
//!   path the person attached is `Attached` unless Conduit created it (`created`).
//! - Pages (`_conduit/`) go into the vault when Conduit created it, or when the person
//!   switched on "Write Conduit's pages into this vault" (`write_pages`); otherwise into
//!   Conduit's own `pages/` folder for the scope, shown in Docs as a separate root.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::memory_scope::Scope;
use crate::memory_settings::MemorySettings;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VaultKind {
    Created,
    Attached,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ScopeVault {
    pub scope: Scope,
    pub root: PathBuf,
    pub kind: VaultKind,
    /// The folder that holds `_conduit/`.
    pub pages_root: PathBuf,
    /// Conduit's own folder for the scope (render state lives here, never in a vault).
    pub state_dir: PathBuf,
}

/// Where a scope's vault and pages are. None when the scope is off or its id names no
/// folder; `sealed` only for a session scope (a private session's compartment).
pub fn scope_vault(
    data_dir: &Path,
    settings: &MemorySettings,
    scope: &Scope,
    sealed: bool,
) -> Option<ScopeVault> {
    if !settings.is_on(scope) {
        return None;
    }
    let dir = scope.dir_name()?;
    let mem = data_dir.join("memory");
    let state_dir = match (sealed, scope) {
        (true, Scope::Session(_)) => mem.join("private").join(&dir),
        (true, _) => return None,
        (false, _) => mem.join("scopes").join(&dir),
    };
    let stored = settings.scopes.get(&scope.key());
    let path = if sealed {
        None
    } else {
        stored
            .and_then(|s| s.vault_path.clone())
            .filter(|p| !p.is_empty())
    };
    let (root, kind) = match path {
        Some(p) => (
            PathBuf::from(p),
            if stored.is_some_and(|s| s.created) {
                VaultKind::Created
            } else {
                VaultKind::Attached
            },
        ),
        None => (state_dir.join("vault"), VaultKind::Created),
    };
    let pages_root = if kind == VaultKind::Created || stored.is_some_and(|s| s.write_pages) {
        root.clone()
    } else {
        state_dir.join("pages")
    };
    Some(ScopeVault {
        scope: scope.clone(),
        root,
        kind,
        pages_root,
        state_dir,
    })
}

/// The folder, at a vault's root, that holds Conduit's generated pages.
pub const PAGES_DIR: &str = "_conduit";

/// The most characters a file name made from a record keeps (before a ` 2` suffix).
pub const NAME_MAX: usize = 80;

const RESERVED: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// A file name made from a record's text: its first line, at most `NAME_MAX` characters of
/// `[A-Za-z0-9 ._-]` (anything else becomes `-`), no leading dots, no trailing dots or
/// spaces, never empty (`untitled`), never a Windows reserved name, and unique among
/// `taken` ignoring case (` 2`, ` 3` …). Call it in a stable order so names do not swap.
pub fn safe_name(s: &str, taken: &mut HashSet<String>) -> String {
    let first = s.lines().next().unwrap_or("");
    let mapped: String = first
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '_' | '-') {
                c
            } else {
                '-'
            }
        })
        .take(NAME_MAX)
        .collect();
    // Leading dots and spaces in any mix, so no name is hidden or starts blank.
    let mut name = mapped
        .trim_start_matches(['.', ' '])
        .trim_end_matches(['.', ' '])
        .to_string();
    if name.is_empty() {
        name = "untitled".into();
    }
    let (stem, ext) = match name.find('.') {
        Some(i) => (name[..i].to_string(), name[i..].to_string()),
        None => (name.clone(), String::new()),
    };
    // Windows ignores trailing spaces and dots in a device name (`con .txt`).
    let bare = stem.trim_end_matches(['.', ' ']);
    if RESERVED.contains(&bare.to_ascii_lowercase().as_str()) {
        name = format!("{bare}-{ext}");
    }
    let mut candidate = name.clone();
    let mut n = 2;
    while taken.contains(&candidate.to_lowercase()) {
        candidate = format!("{name} {n}");
        n += 1;
    }
    taken.insert(candidate.to_lowercase());
    candidate
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory_settings::ScopeSettings;

    fn on(s: &mut MemorySettings, key: &str, f: impl FnOnce(&mut ScopeSettings)) {
        let mut v = ScopeSettings {
            on: Some(true),
            ..Default::default()
        };
        f(&mut v);
        s.scopes.insert(key.into(), v);
    }

    #[test]
    fn a_scope_with_no_folder_gets_one_in_the_data_dir() {
        let s = MemorySettings::default();
        let v = scope_vault(Path::new("/d"), &s, &Scope::Project("p1".into()), false).unwrap();
        assert_eq!(v.root, Path::new("/d/memory/scopes/project-p1/vault"));
        assert_eq!(v.kind, VaultKind::Created);
        assert_eq!(v.pages_root, v.root);
        assert_eq!(v.state_dir, Path::new("/d/memory/scopes/project-p1"));
    }

    #[test]
    fn an_attached_vault_gets_pages_only_when_switched_on() {
        let mut s = MemorySettings::default();
        on(&mut s, "global", |v| v.vault_path = Some("/notes".into()));
        let v = scope_vault(Path::new("/d"), &s, &Scope::Global, false).unwrap();
        assert_eq!(v.kind, VaultKind::Attached);
        assert_eq!(v.root, Path::new("/notes"));
        assert_eq!(v.pages_root, Path::new("/d/memory/scopes/global/pages"));
        on(&mut s, "global", |v| {
            v.vault_path = Some("/notes".into());
            v.write_pages = true;
        });
        let v = scope_vault(Path::new("/d"), &s, &Scope::Global, false).unwrap();
        assert_eq!(v.pages_root, Path::new("/notes"));
    }

    #[test]
    fn a_vault_conduit_created_gets_pages_at_once() {
        let mut s = MemorySettings::default();
        on(&mut s, "global", |v| {
            v.vault_path = Some("/notes".into());
            v.created = true;
        });
        let v = scope_vault(Path::new("/d"), &s, &Scope::Global, false).unwrap();
        assert_eq!(v.kind, VaultKind::Created);
        assert_eq!(v.pages_root, Path::new("/notes"));
    }

    #[test]
    fn a_sealed_scope_lives_in_the_private_compartment() {
        let s = MemorySettings::default();
        let v = scope_vault(Path::new("/d"), &s, &Scope::Session("s9".into()), true).unwrap();
        assert_eq!(v.root, Path::new("/d/memory/private/session-s9/vault"));
        assert_eq!(v.state_dir, Path::new("/d/memory/private/session-s9"));
        assert!(scope_vault(Path::new("/d"), &s, &Scope::Project("p".into()), true).is_none());
    }

    #[test]
    fn an_off_scope_or_bad_id_has_no_vault() {
        let s = MemorySettings::default();
        assert!(scope_vault(Path::new("/d"), &s, &Scope::Global, false).is_none());
        assert!(scope_vault(Path::new("/d"), &s, &Scope::Project("../x".into()), false).is_none());
    }

    #[test]
    fn safe_name_never_leaves_the_folder() {
        let mut taken = HashSet::new();
        let mut n = |s: &str| safe_name(s, &mut taken);
        assert_eq!(n("../x"), "-x");
        assert_eq!(n("a/b"), "a-b");
        assert_eq!(n("a\\b"), "a-b 2");
        assert_eq!(n("C:"), "C-");
        assert_eq!(n(""), "untitled");
        assert_eq!(n("..."), "untitled 2");
        assert_eq!(n("con"), "con-");
        assert_eq!(n("Nul.txt"), "Nul-.txt");
        assert_eq!(n("Plan"), "Plan");
        assert_eq!(n("plan"), "plan 2");
        assert_eq!(n("first line\nsecond"), "first line");
        let long = "x".repeat(200);
        assert_eq!(n(&long).chars().count(), 80);
        // Review: a dot after leading spaces survived the trims; a reserved stem with a space.
        let n2 = safe_name("[ ] .env stays local", &mut HashSet::new());
        assert!(!n2.starts_with('.') && !n2.starts_with(' '), "{n2:?}");
        assert_eq!(safe_name("con .txt", &mut HashSet::new()), "con-.txt");
        for s in [
            "../x", "a/b", "C:", "", "con", "Nul.txt", " .hidden", ". .x",
        ] {
            let name = safe_name(s, &mut HashSet::new());
            assert!(!name.contains('/') && !name.contains('\\') && !name.starts_with('.'));
        }
    }
}
