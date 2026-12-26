//! The attached vault, held for the whole app, and the thread that keeps its index current.
//!
//! No file-watching library: a stat pass every `POLL_VISIBLE` while the Docs view shows
//! and every `POLL_HIDDEN` while it does not. That is one program on macOS, Windows and
//! Linux, has no inotify limit to hit, and is how the rest of Conduit follows files.

use crate::vault::{
    create_vault, decide, documents_dir, read_obsidian_settings, registered_vaults, DocsConfig,
    DocsFile, ObsidianSettings, RegisteredVault, VaultStatus,
};
use crate::vault_index::{build, diff, walk, Diff, Stat, VaultIndex};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

/// How often the vault is re-statted while the Docs view is showing.
pub const POLL_VISIBLE: Duration = Duration::from_secs(2);
/// How often while it is not.
pub const POLL_HIDDEN: Duration = Duration::from_secs(30);

pub fn next_delay(visible: bool) -> Duration {
    if visible {
        POLL_VISIBLE
    } else {
        POLL_HIDDEN
    }
}

type Registry = Box<dyn Fn() -> Vec<RegisteredVault> + Send + Sync>;

struct Inner {
    docs: DocsFile,
    root: Option<PathBuf>,
    stats: Vec<Stat>,
    index: Arc<VaultIndex>,
    settings: ObsidianSettings,
    /// False until the first pass over the attached vault has been stored.
    indexed: bool,
    visible: bool,
    /// Moves on every attach, so a pass that started on the old vault is dropped.
    generation: u64,
    /// The last pass could not list the vault.
    unreadable: bool,
    /// `unreadable` flipped since the view was last told.
    status_dirty: bool,
    /// A folder Docs shows for this run instead of the saved vault (a memory scope's
    /// folder); never written to `docs.json`.
    shown: Option<PathBuf>,
}

/// One stat pass in flight: what it started from, and what it found.
pub struct Pass {
    generation: u64,
    root: PathBuf,
    stats: Vec<Stat>,
    folders: Vec<String>,
    settings: ObsidianSettings,
    diff: Diff,
    moved: bool,
    previous: Arc<VaultIndex>,
    was_indexed: bool,
}

pub struct VaultState {
    inner: Mutex<Inner>,
    /// One pass at a time: a command's refresh and the poller must not interleave.
    pass: Mutex<()>,
    kick: Mutex<bool>,
    kicked: Condvar,
    registry: Registry,
    documents: PathBuf,
}

impl VaultState {
    /// The app's state: Obsidian's real registry and the user's Documents folder.
    pub fn new(docs_path: PathBuf) -> Self {
        Self::with(docs_path, Box::new(registered_vaults), documents_dir())
    }

    /// With the registry and Documents folder supplied, so a test never reads the real ones.
    pub fn with(docs_path: PathBuf, registry: Registry, documents: PathBuf) -> Self {
        Self {
            inner: Mutex::new(Inner {
                docs: DocsFile::load(docs_path),
                root: None,
                stats: Vec::new(),
                index: Arc::new(VaultIndex::default()),
                settings: ObsidianSettings::default(),
                indexed: false,
                visible: false,
                generation: 0,
                unreadable: false,
                status_dirty: false,
                shown: None,
            }),
            pass: Mutex::new(()),
            kick: Mutex::new(false),
            kicked: Condvar::new(),
            registry,
            documents,
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn set_root(inner: &mut Inner, root: Option<PathBuf>) {
        if inner.root == root {
            return;
        }
        inner.root = root;
        inner.stats = Vec::new();
        inner.index = Arc::new(VaultIndex::default());
        inner.settings = ObsidianSettings::default();
        inner.indexed = false;
        inner.unreadable = false;
        inner.generation += 1;
    }

    /// Record whether the vault could be listed. A flip either way is remembered until
    /// `take_status_change` hands it to the view.
    fn note_readable(&self, generation: u64, readable: bool) {
        let mut inner = self.lock();
        if inner.generation == generation && inner.unreadable == readable {
            inner.unreadable = !readable;
            inner.status_dirty = true;
        }
    }

    /// True once after the vault stops being readable, and once after it comes back.
    /// The view answers by asking for the status again, so a person is never left with a
    /// stale tree whose every click fails.
    pub fn take_status_change(&self) -> bool {
        std::mem::take(&mut self.lock().status_dirty)
    }

    /// What the Docs view should show. Saves a vault that was chosen for the user (the
    /// only registered one). An unreadable vault keeps its root and its last good index.
    pub fn status(&self) -> VaultStatus {
        let registered = (self.registry)();
        let mut inner = self.lock();
        if let Some(shown) = inner.shown.clone() {
            if shown.is_dir() {
                Self::set_root(&mut inner, Some(shown.clone()));
                return VaultStatus::Attached {
                    path: shown.to_string_lossy().into_owned(),
                    name: crate::vault::folder_name(&shown),
                };
            }
            inner.shown = None;
        }
        let saved = inner.docs.config().vault_path.clone();
        let (status, save) = decide(saved.as_deref(), &registered, &self.documents);
        if let Some(path) = save {
            let next = DocsConfig {
                vault_path: Some(path),
                ..inner.docs.config().clone()
            };
            if let Err(e) = inner.docs.set(next) {
                crate::diag::warn_once("vault-docs-save", "vault", e);
            }
        }
        match &status {
            VaultStatus::Attached { path, .. } => {
                Self::set_root(&mut inner, Some(PathBuf::from(path)));
            }
            VaultStatus::Unreadable { .. } => {}
            _ => Self::set_root(&mut inner, None),
        }
        status
    }

    /// Show another folder in Docs for this run (None: the saved vault again). The saved
    /// vault in `docs.json` is untouched, and the agents' tools never read through this:
    /// they find each scope's folder themselves.
    pub fn show(&self, path: Option<&Path>) -> Result<VaultStatus, String> {
        if let Some(p) = path {
            if !p.is_dir() {
                return Err("That folder is not there.".into());
            }
        }
        self.lock().shown = path.map(Path::to_path_buf);
        self.wake();
        Ok(self.status())
    }

    /// Use this folder as the vault. Any folder can be one.
    pub fn attach(&self, path: &str) -> Result<VaultStatus, String> {
        self.lock().shown = None;
        if path.is_empty() {
            return Err("Choose a folder.".into());
        }
        let p = Path::new(path);
        if !p.is_dir() {
            return Err("That is not a folder.".into());
        }
        fs::read_dir(p).map_err(|e| format!("Conduit can't read that folder: {e}"))?;
        {
            let mut inner = self.lock();
            let created = inner.docs.config().created
                && inner.docs.config().vault_path.as_deref() == Some(path);
            let next = DocsConfig {
                vault_path: Some(path.to_string()),
                created,
                ..inner.docs.config().clone()
            };
            inner.docs.set(next)?;
            Self::set_root(&mut inner, Some(p.to_path_buf()));
        }
        self.wake();
        Ok(self.status())
    }

    /// Make a new vault at `path` and use it.
    pub fn create(&self, path: &str) -> Result<VaultStatus, String> {
        self.lock().shown = None;
        if path.is_empty() {
            return Err("Choose where to put the vault.".into());
        }
        create_vault(Path::new(path))?;
        {
            let mut inner = self.lock();
            let next = DocsConfig {
                vault_path: Some(path.to_string()),
                created: true,
                ..inner.docs.config().clone()
            };
            inner.docs.set(next)?;
            Self::set_root(&mut inner, Some(PathBuf::from(path)));
        }
        self.wake();
        Ok(self.status())
    }

    /// Which agents may use the vault.
    pub fn agent_access(&self) -> crate::docs_access::AgentAccess {
        self.lock().docs.config().agents.clone()
    }

    pub fn set_agent_access(&self, agents: crate::docs_access::AgentAccess) -> Result<(), String> {
        let mut inner = self.lock();
        let next = DocsConfig {
            agents,
            ..inner.docs.config().clone()
        };
        inner.docs.set(next)
    }

    /// The vault's folder, loading the saved vault first if nothing has asked for it in
    /// this run (an agent may use the vault before Docs is ever opened).
    pub fn root_or_load(&self) -> Result<PathBuf, String> {
        if let Ok(root) = self.root() {
            return Ok(root);
        }
        self.status();
        self.root()
    }

    /// The saved vault (`docs.json`), whatever folder Docs shows now. What a restore of the
    /// old journal writes into.
    pub fn saved_root(&self) -> Result<PathBuf, String> {
        self.lock()
            .docs
            .config()
            .vault_path
            .clone()
            .filter(|p| !p.is_empty())
            .map(PathBuf::from)
            .ok_or_else(|| "No vault is attached.".to_string())
    }

    pub fn root(&self) -> Result<PathBuf, String> {
        self.lock()
            .root
            .clone()
            .ok_or_else(|| "No vault is attached.".to_string())
    }

    pub fn settings(&self) -> ObsidianSettings {
        self.lock().settings.clone()
    }

    pub fn set_visible(&self, visible: bool) {
        self.lock().visible = visible;
        self.wake();
    }

    pub fn visible(&self) -> bool {
        self.lock().visible
    }

    /// The index, building it first if this vault has not been read yet.
    pub fn index(&self) -> Arc<VaultIndex> {
        let ready = {
            let inner = self.lock();
            inner.indexed || inner.root.is_none()
        };
        if !ready {
            self.refresh();
        }
        self.lock().index.clone()
    }

    /// Stat the vault and read what moved. Holds no state lock while it touches files.
    /// `None` when there is no vault or it cannot be listed right now.
    pub fn begin_pass(&self) -> Option<Pass> {
        let (generation, root, old_stats, previous, was_indexed, old_settings) = {
            let inner = self.lock();
            (
                inner.generation,
                inner.root.clone()?,
                inner.stats.clone(),
                inner.index.clone(),
                inner.indexed,
                inner.settings.clone(),
            )
        };
        if fs::read_dir(&root).is_err() {
            // Unplugged, signed out of iCloud, permission taken away. Keep what we have
            // and say so once, not every two seconds.
            crate::diag::warn_once(
                "vault-unreadable",
                "vault",
                "the vault folder cannot be listed; keeping the last index",
            );
            self.note_readable(generation, false);
            return None;
        }
        self.note_readable(generation, true);
        let settings = read_obsidian_settings(&root);
        let (stats, folders) = walk(&root, &settings.user_ignore_filters);
        let diff = diff(&old_stats, &stats);
        let moved = !was_indexed
            || !diff.is_empty()
            || folders != previous.folders
            || settings != old_settings;
        Some(Pass {
            generation,
            root,
            stats,
            folders,
            settings,
            diff,
            moved,
            previous,
            was_indexed,
        })
    }

    /// Store a pass, unless the vault changed underneath it. `Some` when something moved.
    pub fn finish_pass(&self, pass: Pass) -> Option<Diff> {
        if !pass.moved {
            return None;
        }
        let changed: HashSet<String> = pass
            .diff
            .added
            .iter()
            .chain(pass.diff.changed.iter())
            .cloned()
            .collect();
        let previous = pass.was_indexed.then_some(pass.previous.as_ref());
        let index = build(&pass.root, &pass.stats, pass.folders, previous, &changed);
        let mut inner = self.lock();
        if inner.generation != pass.generation {
            return None;
        }
        inner.stats = pass.stats;
        inner.index = Arc::new(index);
        inner.settings = pass.settings;
        inner.indexed = true;
        Some(pass.diff)
    }

    /// One whole pass. `Some(diff)` when the index changed (the diff may be empty when
    /// only a folder or a setting moved).
    pub fn refresh(&self) -> Option<Diff> {
        let _one = self.pass.lock().unwrap_or_else(|e| e.into_inner());
        let pass = self.begin_pass()?;
        self.finish_pass(pass)
    }

    /// End the poller's current sleep.
    pub fn wake(&self) {
        *self.kick.lock().unwrap_or_else(|e| e.into_inner()) = true;
        self.kicked.notify_all();
    }

    /// Sleep until `wake` or the timeout.
    pub fn wait(&self, timeout: Duration) {
        let guard = self.kick.lock().unwrap_or_else(|e| e.into_inner());
        let (mut guard, _) = self
            .kicked
            .wait_timeout_while(guard, timeout, |kicked| !*kicked)
            .unwrap_or_else(|e| e.into_inner());
        *guard = false;
    }
}

/// Start the poll thread. It emits `vault-changed` with the paths that moved.
pub fn start(app: tauri::AppHandle, state: Arc<VaultState>) {
    use tauri::Emitter;
    let spawned = std::thread::Builder::new()
        .name("vault-watch".into())
        .spawn(move || loop {
            state.wait(next_delay(state.visible()));
            if let Some(diff) = state.refresh() {
                let _ = app.emit("vault-changed", diff);
            }
            if state.take_status_change() {
                let _ = app.emit("vault-status", ());
            }
        });
    if let Err(e) = spawned {
        crate::diag::error("vault", format!("could not start the vault watcher: {e}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::RegisteredVault;
    use crate::vault_paths::temp_vault;
    use std::fs;

    fn state(registered: Vec<RegisteredVault>) -> (VaultState, PathBuf) {
        let dir = temp_vault("state");
        let docs = dir.join("docs.json");
        (
            VaultState::with(
                docs.clone(),
                Box::new(move || registered.clone()),
                dir.join("Documents"),
            ),
            docs,
        )
    }

    fn vault_with(files: &[(&str, &str)]) -> PathBuf {
        let root = temp_vault("watched");
        for (rel, body) in files {
            let p = root.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, body).unwrap();
        }
        root
    }

    fn saved_path(docs: &Path) -> Option<String> {
        let v: serde_json::Value = serde_json::from_slice(&fs::read(docs).ok()?).ok()?;
        v["vaultPath"].as_str().map(str::to_string)
    }

    #[test]
    fn showing_a_scope_vault_leaves_docs_json_alone() {
        let (state, docs) = state(Vec::new());
        let mine = vault_with(&[("Mine.md", "x")]);
        let other = vault_with(&[("Other.md", "y")]);
        state.attach(&mine.to_string_lossy()).unwrap();
        let before = fs::read(&docs).unwrap();
        state.show(Some(&other)).unwrap();
        assert_eq!(state.root().unwrap(), other);
        assert!(state.index().notes.iter().any(|n| n.path == "Other.md"));
        assert_eq!(fs::read(&docs).unwrap(), before);
        assert_eq!(
            state.saved_root().unwrap(),
            mine,
            "a restore still writes the saved vault"
        );
        // The saved vault comes back.
        state.show(None).unwrap();
        assert_eq!(state.root().unwrap(), mine);
        assert_eq!(saved_path(&docs).as_deref(), Some(&*mine.to_string_lossy()));
    }

    #[test]
    fn delays() {
        assert_eq!(next_delay(true), POLL_VISIBLE);
        assert_eq!(next_delay(false), POLL_HIDDEN);
        assert_eq!(POLL_VISIBLE, Duration::from_secs(2));
        assert_eq!(POLL_HIDDEN, Duration::from_secs(30));
    }

    #[test]
    fn status_with_nothing_is_none_and_saves_nothing() {
        let (s, docs) = state(Vec::new());
        assert!(matches!(s.status(), VaultStatus::None { .. }));
        assert!(!docs.exists());
        assert!(s.root().is_err());
    }

    #[test]
    fn status_attaches_the_only_registered_vault_and_saves_it() {
        let root = vault_with(&[("a.md", "[[b]]"), ("b.md", "")]);
        let (s, docs) = state(vec![RegisteredVault {
            id: "x".into(),
            path: root.to_string_lossy().into(),
            name: "v".into(),
            open: false,
            last_opened: 1.0,
        }]);
        assert!(matches!(s.status(), VaultStatus::Attached { .. }));
        assert_eq!(saved_path(&docs), Some(root.to_string_lossy().to_string()));
        assert_eq!(s.root().unwrap(), root);
        // The first read of the index builds it.
        assert_eq!(s.index().notes.len(), 2);
    }

    #[test]
    fn refresh_reports_an_outside_change() {
        let root = vault_with(&[("a.md", "[[c]]")]);
        let (s, _) = state(Vec::new());
        s.attach(&root.to_string_lossy()).unwrap();
        assert!(s.refresh().is_some(), "the first pass builds the index");
        assert!(s.refresh().is_none());

        fs::write(root.join("c.md"), "new").unwrap();
        let d = s.refresh().expect("a new file is a change");
        assert_eq!(d.added, vec!["c.md"]);
        assert!(s.refresh().is_none());
        let idx = s.index();
        let a = idx.notes.iter().find(|n| n.path == "a.md").unwrap();
        assert_eq!(a.links[0].resolved.as_deref(), Some("c.md"));

        fs::remove_file(root.join("c.md")).unwrap();
        assert_eq!(s.refresh().unwrap().removed, vec!["c.md"]);
    }

    #[test]
    fn refresh_sees_a_new_empty_folder() {
        let root = vault_with(&[("a.md", "")]);
        let (s, _) = state(Vec::new());
        s.attach(&root.to_string_lossy()).unwrap();
        s.refresh();
        fs::create_dir(root.join("Empty")).unwrap();
        assert!(s.refresh().is_some());
        assert_eq!(s.index().folders, vec!["Empty".to_string()]);
    }

    #[test]
    fn refresh_follows_the_vaults_ignore_setting() {
        let root = vault_with(&[("a.md", ""), ("Archive/old.md", "")]);
        let (s, _) = state(Vec::new());
        s.attach(&root.to_string_lossy()).unwrap();
        s.refresh();
        assert_eq!(s.index().notes.len(), 2);
        fs::create_dir(root.join(".obsidian")).unwrap();
        fs::write(
            root.join(".obsidian/app.json"),
            r#"{"userIgnoreFilters":["Archive/"]}"#,
        )
        .unwrap();
        assert!(s.refresh().is_some());
        assert_eq!(s.index().notes.len(), 1);
        assert_eq!(
            s.settings().user_ignore_filters,
            vec!["Archive/".to_string()]
        );
    }

    #[test]
    fn refresh_on_vanished_root_keeps_the_saved_path() {
        let root = vault_with(&[("a.md", "")]);
        let (s, docs) = state(Vec::new());
        s.attach(&root.to_string_lossy()).unwrap();
        s.refresh();
        fs::remove_dir_all(&root).unwrap();
        assert!(s.refresh().is_none());
        assert!(s.refresh().is_none());
        assert!(matches!(s.status(), VaultStatus::Unreadable { .. }));
        assert_eq!(saved_path(&docs), Some(root.to_string_lossy().to_string()));
        // The last good index is still there to show.
        assert_eq!(s.index().notes.len(), 1);
    }

    #[test]
    fn a_vault_that_goes_away_and_comes_back_is_announced_once_each_way() {
        let root = vault_with(&[("a.md", "")]);
        let (s, _) = state(Vec::new());
        s.attach(&root.to_string_lossy()).unwrap();
        s.refresh();
        assert!(!s.take_status_change(), "a healthy pass announces nothing");

        fs::remove_dir_all(&root).unwrap();
        s.refresh();
        assert!(s.take_status_change(), "the first failed pass is announced");
        s.refresh();
        assert!(!s.take_status_change(), "and only the first");

        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("b.md"), "").unwrap();
        s.refresh();
        assert!(s.take_status_change(), "so is the recovery");
        assert!(!s.take_status_change());
        assert_eq!(s.index().notes.len(), 1);
    }

    #[test]
    fn attach_during_a_pass_wins() {
        let first = vault_with(&[("one.md", "")]);
        let second = vault_with(&[("two.md", ""), ("three.md", "")]);
        let (s, _) = state(Vec::new());
        s.attach(&first.to_string_lossy()).unwrap();
        let pass = s.begin_pass().expect("a vault is attached");
        s.attach(&second.to_string_lossy()).unwrap();
        assert!(s.finish_pass(pass).is_none(), "a stale pass is dropped");
        let idx = s.index();
        let paths: Vec<&str> = idx.notes.iter().map(|n| n.path.as_str()).collect();
        assert_eq!(paths, vec!["three.md", "two.md"]);
    }

    #[test]
    fn attach_refuses_a_file_and_a_missing_path() {
        let root = vault_with(&[("a.md", "")]);
        let (s, docs) = state(Vec::new());
        assert!(s.attach(&root.join("a.md").to_string_lossy()).is_err());
        assert!(s.attach("/nope/not/here").is_err());
        assert!(s.attach("").is_err());
        assert!(!docs.exists());
    }

    #[test]
    fn create_makes_and_attaches_a_vault() {
        let (s, docs) = state(Vec::new());
        let target = temp_vault("create-parent").join("Conduit Vault");
        let status = s.create(&target.to_string_lossy()).unwrap();
        assert!(matches!(status, VaultStatus::Attached { .. }));
        assert!(target.join("Welcome.md").is_file());
        assert_eq!(
            saved_path(&docs),
            Some(target.to_string_lossy().to_string())
        );
        assert_eq!(s.index().notes.len(), 1);
    }

    #[test]
    fn wake_ends_a_wait_early() {
        let (s, _) = state(Vec::new());
        s.wake();
        let started = std::time::Instant::now();
        s.wait(Duration::from_secs(20));
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}
