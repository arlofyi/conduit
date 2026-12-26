//! `<dataDir>/memory.json`: which scopes keep memory, where their vaults are, which projects
//! may read the global and profile scopes (memory spec 6.2, 6.3). Never `state.json`.
//!
//! The file follows the `mobile-devices.json` rules: an unparseable file is set aside as
//! `memory.json.bak.<secs>-<8 hex>` and defaults load; one that cannot be read (or set aside)
//! keeps defaults in memory and refuses every write, so the original survives.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::memory_scope::Scope;
use crate::vault::DocsConfig;

/// Which projects may read a global or profile scope.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Readers {
    pub all_projects: bool,
    pub project_ids: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ScopeSettings {
    /// None: the scope's default (session and project on, profile and global off).
    pub on: Option<bool>,
    pub vault_path: Option<String>,
    pub readers: Readers,
    /// Routine promotions into this scope are accepted without asking (stage 2).
    pub auto_accept: bool,
    /// "Write Conduit's pages into this vault", for a folder the person attached.
    pub write_pages: bool,
    /// The vault folder was made by Conduit (Docs' "create"), so its pages go in at once.
    pub created: bool,
    /// PDF, Word and spreadsheet files in this scope's vault are read into memory. None:
    /// yes for a folder Conduit made, no for one the person attached: their own files are
    /// read, and their text kept, only when they say so.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub documents: Option<bool>,
    /// A project's ended sessions are read into proposed statements (memory stage 4).
    /// None: off. Every session's end would otherwise spend the person's Claude plan
    /// without their asking (founder's ruling, 2026-12-26).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub consolidate: Option<bool>,
    /// Documents dropped in this scope's vault are read into proposed statements, from
    /// this time on (memory stage 6). None: off; the person's files go to a model only when
    /// they say so.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enrich_since: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MemorySettings {
    pub version: u32,
    /// Keyed by `Scope::key()`.
    pub scopes: BTreeMap<String, ScopeSettings>,
    /// Where hired agents' memory lives: "ledger" after the one import of Open Graph
    /// Memory, "ogm" when it missed its bar. None: not imported yet (memory addendum 2.3).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hired_agents: Option<String>,
    /// The Claude model that reads text into memory (`reader_model` below).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reader_model: Option<String>,
}

/// The model that reads when none is chosen, or the chosen one is not known here.
pub const DEFAULT_READER_MODEL: &str = "haiku";

/// The Claude models a person may choose to read with: (alias, name).
pub fn reader_models() -> Vec<(String, String)> {
    crate::session_options::claude_models(None)
}

impl MemorySettings {
    /// The model that reads ended sessions, new documents and hired agents' chats. Always
    /// one of `reader_models`: it goes on a command line, and the file can be edited.
    pub fn reader_model(&self) -> String {
        self.reader_model
            .clone()
            .filter(|m| reader_models().iter().any(|(id, _)| id == m))
            .unwrap_or_else(|| DEFAULT_READER_MODEL.to_string())
    }

    /// Whether a project's ended sessions are read into proposed statements.
    pub fn consolidates(&self, project_id: &str) -> bool {
        self.scopes
            .get(&Scope::Project(project_id.to_string()).key())
            .and_then(|s| s.consolidate)
            .unwrap_or(false)
    }

    /// Whether the documents in a scope's vault are read into memory (`documents` above).
    pub fn reads_documents(&self, scope: &Scope) -> bool {
        let Some(s) = self.scopes.get(&scope.key()) else {
            return true;
        };
        s.documents
            .unwrap_or_else(|| s.created || s.vault_path.as_deref().unwrap_or("").is_empty())
    }

    pub fn is_on(&self, scope: &Scope) -> bool {
        match self.scopes.get(&scope.key()).and_then(|s| s.on) {
            Some(on) => on,
            None => matches!(
                scope,
                Scope::Session(_) | Scope::Project(_) | Scope::Agent(_)
            ),
        }
    }

    /// Whether `project_id` may read `scope`. Only global and profile scopes have readers;
    /// for a project or session scope this is true (the chain decides those).
    pub fn project_may_read(&self, scope: &Scope, project_id: &str) -> bool {
        match scope {
            Scope::Global | Scope::Profile(_) => self.scopes.get(&scope.key()).is_some_and(|s| {
                s.readers.all_projects || s.readers.project_ids.iter().any(|p| p == project_id)
            }),
            _ => true,
        }
    }

    /// Today's single vault becomes the global scope, switched on, and its per-project
    /// switches become the projects that may read it. Nobody gains or loses read access.
    pub fn from_docs(docs: &DocsConfig) -> MemorySettings {
        let mut out = MemorySettings::default();
        if let Some(path) = docs.vault_path.as_deref().filter(|p| !p.is_empty()) {
            out.scopes.insert(
                Scope::Global.key(),
                ScopeSettings {
                    on: Some(true),
                    vault_path: Some(path.to_string()),
                    readers: Readers {
                        all_projects: docs.agents.all_projects,
                        project_ids: docs.agents.project_ids.clone(),
                    },
                    auto_accept: false,
                    consolidate: None,
                    enrich_since: None,
                    documents: None,
                    write_pages: false,
                    created: docs.created,
                },
            );
        }
        out
    }
}

/// A change to one scope's settings from Settings → Memory: only the fields given change.
/// `clear_vault_path` goes back to Conduit's own folder (it cannot be said with an Option).
#[derive(Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ScopePatch {
    pub on: Option<bool>,
    pub vault_path: Option<String>,
    pub clear_vault_path: bool,
    pub write_pages: Option<bool>,
    pub auto_accept: Option<bool>,
    pub readers: Option<Readers>,
    pub consolidate: Option<bool>,
    pub enrich: Option<bool>,
    pub documents: Option<bool>,
}

impl ScopeSettings {
    /// Point the scope at another folder. What the person agreed to for the old folder's
    /// files (reading them, sending them to a model) says nothing about the new one's.
    pub fn set_folder(&mut self, path: Option<String>, created: bool) {
        if self.vault_path != path {
            self.documents = None;
            self.enrich_since = None;
        }
        self.vault_path = path;
        self.created = created;
    }
}

pub fn apply_patch(s: &mut ScopeSettings, p: &ScopePatch) {
    if let Some(on) = p.on {
        s.on = Some(on);
    }
    if p.clear_vault_path {
        s.set_folder(None, false);
        s.write_pages = false;
    }
    if let Some(path) = p.vault_path.as_ref().filter(|v| !v.trim().is_empty()) {
        s.set_folder(Some(path.clone()), false);
    }
    if let Some(w) = p.write_pages {
        s.write_pages = w;
    }
    if let Some(c) = p.consolidate {
        s.consolidate = Some(c);
    }
    if let Some(d) = p.documents {
        s.documents = Some(d);
    }
    match p.enrich {
        Some(true) if s.enrich_since.is_none() => {
            s.enrich_since = Some(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0),
            );
        }
        Some(false) => s.enrich_since = None,
        _ => {}
    }
    if let Some(a) = p.auto_accept {
        s.auto_accept = a;
    }
    if let Some(r) = &p.readers {
        s.readers = r.clone();
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

struct Inner {
    settings: MemorySettings,
    read_failed: bool,
}

pub struct SettingsFile {
    path: PathBuf,
    inner: Mutex<Inner>,
}

impl SettingsFile {
    /// Load `path`. With no file yet, build it from `docs.json` beside it and save it.
    pub fn at(path: PathBuf) -> SettingsFile {
        let mut read_failed = false;
        let mut migrate = false;
        let settings = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<MemorySettings>(&bytes) {
                Ok(s) => s,
                Err(_) => {
                    let bak = PathBuf::from(format!(
                        "{}.bak.{}-{}",
                        path.display(),
                        now_secs(),
                        &uuid::Uuid::new_v4().simple().to_string()[..8]
                    ));
                    if fs::rename(&path, &bak).is_err() {
                        read_failed = true;
                    }
                    MemorySettings::default()
                }
            },
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                migrate = true;
                let docs = path
                    .parent()
                    .map(|d| d.join("docs.json"))
                    .and_then(|p| fs::read(p).ok())
                    .and_then(|b| serde_json::from_slice::<DocsConfig>(&b).ok())
                    .unwrap_or_default();
                MemorySettings::from_docs(&docs)
            }
            Err(_) => {
                read_failed = true;
                MemorySettings::default()
            }
        };
        let file = SettingsFile {
            path,
            inner: Mutex::new(Inner {
                settings,
                read_failed,
            }),
        };
        if migrate {
            if let Err(e) = file.update(|_| {}) {
                crate::diag::warn("memory", format!("could not save memory.json: {e}"));
            }
        }
        file
    }

    pub fn get(&self) -> MemorySettings {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .settings
            .clone()
    }

    /// Change the settings and save them. Refused, with nothing changed, when the file could
    /// not be read at load.
    pub fn update(&self, f: impl FnOnce(&mut MemorySettings)) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner.read_failed {
            return Err("memory.json could not be read, so it was left untouched.".into());
        }
        let mut next = inner.settings.clone();
        f(&mut next);
        let bytes = serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?;
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        crate::machines::write_private(&self.path, &bytes, 0o600).map_err(|e| e.to_string())?;
        inner.settings = next;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reading_dropped_documents_is_off_until_switched_on_and_remembers_when() {
        let mut s = ScopeSettings::default();
        assert_eq!(s.enrich_since, None);
        apply_patch(
            &mut s,
            &ScopePatch {
                enrich: Some(true),
                ..Default::default()
            },
        );
        let since = s.enrich_since.expect("on");
        apply_patch(
            &mut s,
            &ScopePatch {
                enrich: Some(true),
                ..Default::default()
            },
        );
        assert_eq!(
            s.enrich_since,
            Some(since),
            "switching on again keeps the first time"
        );
        apply_patch(
            &mut s,
            &ScopePatch {
                enrich: Some(false),
                ..Default::default()
            },
        );
        assert_eq!(s.enrich_since, None);
        assert!(!serde_json::to_string(&s).unwrap().contains("enrich"));
    }

    #[test]
    fn ended_sessions_are_read_only_where_the_person_switched_it_on() {
        let mut s = MemorySettings::default();
        assert!(!s.consolidates("p"));
        s.scopes.insert(
            "project:p".into(),
            ScopeSettings {
                consolidate: Some(true),
                ..Default::default()
            },
        );
        assert!(s.consolidates("p") && !s.consolidates("q"));
    }

    #[test]
    fn the_reading_model_is_a_known_one_whatever_the_file_says() {
        let with = |m: Option<&str>| MemorySettings {
            reader_model: m.map(str::to_string),
            ..Default::default()
        };
        assert_eq!(with(None).reader_model(), "haiku");
        assert_eq!(with(Some("sonnet")).reader_model(), "sonnet");
        assert_eq!(with(Some("x; rm -rf ~")).reader_model(), "haiku");
        assert!(!serde_json::to_string(&with(None))
            .unwrap()
            .contains("reader"));
    }
    use crate::docs_access::AgentAccess;
    use crate::memory_scope::Scope;
    use crate::vault::DocsConfig;

    fn tmp() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("memset-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn set_scope_changes_only_the_fields_given() {
        let mut s = ScopeSettings {
            on: Some(true),
            vault_path: Some("/v".into()),
            auto_accept: true,
            ..Default::default()
        };
        apply_patch(
            &mut s,
            &ScopePatch {
                write_pages: Some(true),
                ..Default::default()
            },
        );
        assert_eq!(s.vault_path.as_deref(), Some("/v"));
        assert!(s.auto_accept && s.write_pages && s.on == Some(true));
        apply_patch(
            &mut s,
            &ScopePatch {
                on: Some(false),
                readers: Some(Readers {
                    all_projects: false,
                    project_ids: vec!["p".into()],
                }),
                ..Default::default()
            },
        );
        assert_eq!(s.on, Some(false));
        assert_eq!(s.readers.project_ids, vec!["p".to_string()]);
    }

    #[test]
    fn clearing_the_vault_path_clears_it() {
        let mut s = ScopeSettings {
            vault_path: Some("/v".into()),
            created: true,
            write_pages: true,
            ..Default::default()
        };
        apply_patch(
            &mut s,
            &ScopePatch {
                clear_vault_path: true,
                ..Default::default()
            },
        );
        assert_eq!(s.vault_path, None);
        assert!(!s.created && !s.write_pages);
        apply_patch(
            &mut s,
            &ScopePatch {
                vault_path: Some("/new".into()),
                ..Default::default()
            },
        );
        assert_eq!(s.vault_path.as_deref(), Some("/new"));
        assert!(
            !s.created,
            "a folder the person picks is attached, not created"
        );
    }

    #[test]
    fn defaults_turn_session_and_project_on_and_the_rest_off() {
        let s = MemorySettings::default();
        assert!(s.is_on(&Scope::Session("a".into())));
        assert!(s.is_on(&Scope::Project("a".into())));
        assert!(!s.is_on(&Scope::Profile("default".into())));
        assert!(!s.is_on(&Scope::Global));
    }

    #[test]
    fn an_explicit_switch_wins() {
        let mut s = MemorySettings::default();
        s.scopes.insert(
            "project:a".into(),
            ScopeSettings {
                on: Some(false),
                ..Default::default()
            },
        );
        s.scopes.insert(
            "global".into(),
            ScopeSettings {
                on: Some(true),
                ..Default::default()
            },
        );
        assert!(!s.is_on(&Scope::Project("a".into())));
        assert!(s.is_on(&Scope::Project("b".into())));
        assert!(s.is_on(&Scope::Global));
    }

    #[test]
    fn todays_vault_becomes_the_global_scope_with_its_project_switches() {
        let docs = DocsConfig {
            vault_path: Some("/v".into()),
            created: false,
            agents: AgentAccess {
                project_ids: vec!["a".into()],
                ..Default::default()
            },
        };
        let s = MemorySettings::from_docs(&docs);
        assert!(s.is_on(&Scope::Global));
        assert_eq!(s.scopes["global"].vault_path.as_deref(), Some("/v"));
        assert!(s.project_may_read(&Scope::Global, "a"));
        assert!(!s.project_may_read(&Scope::Global, "b"));
        assert!(!MemorySettings::from_docs(&DocsConfig::default()).is_on(&Scope::Global));
    }

    #[test]
    fn the_first_load_migrates_docs_json_and_saves() {
        let d = tmp();
        std::fs::write(
            d.join("docs.json"),
            r#"{"vaultPath":"/v","agents":{"allProjects":true}}"#,
        )
        .unwrap();
        let f = SettingsFile::at(d.join("memory.json"));
        assert!(f.get().project_may_read(&Scope::Global, "anything"));
        assert!(d.join("memory.json").exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn an_unparseable_file_is_set_aside_and_defaults_load() {
        let d = tmp();
        std::fs::write(d.join("memory.json"), b"{nope").unwrap();
        let f = SettingsFile::at(d.join("memory.json"));
        assert_eq!(f.get(), MemorySettings::default());
        let baks: Vec<_> = std::fs::read_dir(&d)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("memory.json.bak.")
            })
            .collect();
        assert_eq!(baks.len(), 1);
        assert!(f.update(|s| s.version = 1).is_ok());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn an_unreadable_file_refuses_every_write() {
        let d = tmp();
        std::fs::create_dir_all(d.join("memory.json")).unwrap();
        let f = SettingsFile::at(d.join("memory.json"));
        assert!(f.update(|s| s.version = 2).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }
}
