//! Finding, attaching and creating the Docs vault.
//!
//! A vault is a folder of markdown files; Obsidian's registry (`obsidian.json`) names the
//! ones the user already has. Conduit only ever READS that registry and the vault's
//! `.obsidian/` settings. Its own choice of vault lives in `<dataDir>/docs.json`.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// One vault from Obsidian's registry whose folder still exists.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredVault {
    pub id: String,
    pub path: String,
    pub name: String,
    pub open: bool,
    pub last_opened: f64,
}

fn home() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// Where Obsidian keeps its registry on this OS, most likely first.
pub fn registry_candidates() -> Vec<PathBuf> {
    let tail = Path::new("obsidian").join("obsidian.json");
    let mut out = Vec::new();
    #[cfg(target_os = "macos")]
    if let Some(h) = home() {
        out.push(h.join("Library/Application Support").join(&tail));
    }
    #[cfg(windows)]
    if let Some(appdata) = std::env::var_os("APPDATA").filter(|v| !v.is_empty()) {
        out.push(PathBuf::from(appdata).join(&tail));
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
            out.push(PathBuf::from(xdg).join(&tail));
        }
        if let Some(h) = home() {
            out.push(h.join(".config").join(&tail));
            out.push(h.join(".var/app/md.obsidian.Obsidian/config").join(&tail));
            out.push(h.join("snap/obsidian/current/.config").join(&tail));
        }
    }
    if out.is_empty() {
        // No home at all: keep the list non-empty so callers have one path to miss on.
        out.push(tail);
    }
    out
}

pub(crate) fn folder_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

/// Read one registry file. Every field is optional and any failure means "no vaults":
/// this file belongs to Obsidian and its shape is not ours to rely on.
pub fn read_registry(file: &Path) -> Vec<RegisteredVault> {
    let Ok(bytes) = fs::read(file) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return Vec::new();
    };
    let Some(vaults) = value.get("vaults").and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    let mut out: Vec<RegisteredVault> = vaults
        .iter()
        .filter_map(|(id, entry)| {
            let path = entry.get("path")?.as_str()?;
            let p = Path::new(path);
            if !p.is_dir() {
                return None;
            }
            Some(RegisteredVault {
                id: id.clone(),
                path: path.to_string(),
                name: folder_name(p),
                open: entry.get("open").and_then(|v| v.as_bool()).unwrap_or(false),
                last_opened: entry.get("ts").and_then(|v| v.as_f64()).unwrap_or(0.0),
            })
        })
        .collect();
    out.sort_by(|a, b| {
        b.last_opened
            .partial_cmp(&a.last_opened)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.path.cmp(&b.path))
    });
    out
}

/// The vaults Obsidian knows about on this computer.
pub fn registered_vaults() -> Vec<RegisteredVault> {
    registry_candidates()
        .iter()
        .find(|p| p.is_file())
        .map(|p| read_registry(p))
        .unwrap_or_default()
}

/// The user's Documents folder, or their home when there is none.
pub fn documents_dir() -> PathBuf {
    match home() {
        Some(h) => {
            let d = h.join("Documents");
            if d.is_dir() {
                d
            } else {
                h
            }
        }
        None => PathBuf::from("."),
    }
}

/// What `<dataDir>/docs.json` holds.
#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct DocsConfig {
    pub vault_path: Option<String>,
    pub created: bool,
    /// Which agents may use the vault (`docs_access.rs`). Everything off until switched on.
    pub agents: crate::docs_access::AgentAccess,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// `docs.json`, under the `mobile-devices.json` rules: an unparseable file is set aside as
/// `.bak.<secs>-<8 hex>` and defaults load; one that cannot be read (or set aside) keeps
/// defaults in memory and refuses every write, so the original survives.
pub struct DocsFile {
    path: PathBuf,
    config: DocsConfig,
    read_failed: bool,
}

impl DocsFile {
    pub fn load(path: PathBuf) -> Self {
        let mut read_failed = false;
        let config = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<DocsConfig>(&bytes) {
                Ok(c) => c,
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
                    DocsConfig::default()
                }
            },
            Err(e) => {
                if e.kind() != io::ErrorKind::NotFound {
                    read_failed = true;
                }
                DocsConfig::default()
            }
        };
        Self {
            path,
            config,
            read_failed,
        }
    }

    pub fn config(&self) -> &DocsConfig {
        &self.config
    }

    pub fn set(&mut self, cfg: DocsConfig) -> Result<(), String> {
        if self.read_failed {
            return Err("docs.json could not be read, so it was left untouched.".into());
        }
        let bytes = serde_json::to_vec_pretty(&cfg).map_err(|e| e.to_string())?;
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = PathBuf::from(format!(
            "{}.tmp-{}",
            self.path.display(),
            std::process::id()
        ));
        fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &self.path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            e.to_string()
        })?;
        self.config = cfg;
        Ok(())
    }
}

/// What the Docs view should show.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum VaultStatus {
    #[serde(rename_all = "camelCase")]
    Attached { path: String, name: String },
    #[serde(rename_all = "camelCase")]
    Choose { vaults: Vec<RegisteredVault> },
    #[serde(rename_all = "camelCase")]
    None { suggested_path: String },
    #[serde(rename_all = "camelCase")]
    Unreadable { path: String, reason: String },
}

fn attached(path: &str) -> VaultStatus {
    VaultStatus::Attached {
        path: path.to_string(),
        name: folder_name(Path::new(path)),
    }
}

/// Decide what to show, and which path (if any) to save as the user's vault.
///
/// A saved vault that cannot be used right now is `Unreadable` and is KEPT, whatever
/// Obsidian has registered: an unplugged drive or a refused permission is not a reason to
/// forget the choice, and never a reason to adopt a different vault on the user's behalf.
/// Only a user with NO saved vault is offered the registry.
pub fn decide(
    saved: Option<&str>,
    registered: &[RegisteredVault],
    documents: &Path,
) -> (VaultStatus, Option<String>) {
    if let Some(saved) = saved.filter(|s| !s.is_empty()) {
        let p = Path::new(saved);
        return match fs::read_dir(p) {
            Ok(_) => (attached(saved), None),
            Err(e) => (
                VaultStatus::Unreadable {
                    path: saved.to_string(),
                    reason: if p.exists() {
                        e.to_string()
                    } else {
                        "This folder is no longer there.".into()
                    },
                },
                None,
            ),
        };
    }
    match registered {
        [] => (
            VaultStatus::None {
                suggested_path: documents
                    .join("Conduit Vault")
                    .to_string_lossy()
                    .to_string(),
            },
            None,
        ),
        [one] => (attached(&one.path), Some(one.path.clone())),
        many => (
            VaultStatus::Choose {
                vaults: many.to_vec(),
            },
            None,
        ),
    }
}

pub const WELCOME_NOTE: &str = "# Welcome\n\nThis folder is your vault. Every note here is a plain markdown file you own.\n\n- Link notes with `[[Note name]]`.\n- Open this folder in Obsidian with \"Open folder as vault\" to use both apps on it.\n";

/// Make a new vault: the folder, an empty `.obsidian/` and a welcome note. Refuses a
/// folder that already has anything in it, so it can never scatter files into a folder
/// the user keeps something else in.
pub fn create_vault(path: &Path) -> Result<(), String> {
    if path.exists() {
        if !path.is_dir() {
            return Err("There is already a file with that name.".into());
        }
        let mut entries = fs::read_dir(path).map_err(|e| e.to_string())?;
        if entries.next().is_some() {
            return Err(
                "That folder already has files in it. Choose it as your vault instead, or pick an empty folder."
                    .into(),
            );
        }
    }
    fs::create_dir_all(path.join(".obsidian")).map_err(|e| e.to_string())?;
    fs::write(path.join("Welcome.md"), WELCOME_NOTE).map_err(|e| e.to_string())?;
    Ok(())
}

/// The parts of a vault's `.obsidian/` settings Conduit honours. Read-only.
#[derive(Serialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianSettings {
    pub new_file_location: Option<String>,
    pub new_file_folder_path: Option<String>,
    pub attachment_folder_path: Option<String>,
    pub use_markdown_links: Option<bool>,
    pub new_link_format: Option<String>,
    pub always_update_links: Option<bool>,
    pub user_ignore_filters: Vec<String>,
    pub graph: Option<serde_json::Value>,
}

fn read_json_object(path: &Path) -> Option<serde_json::Map<String, serde_json::Value>> {
    let bytes = fs::read(path).ok()?;
    match serde_json::from_slice::<serde_json::Value>(&bytes).ok()? {
        serde_json::Value::Object(m) => Some(m),
        _ => None,
    }
}

/// Every key is optional and read on its own, so one wrong-typed value costs that key only.
pub fn read_obsidian_settings(vault: &Path) -> ObsidianSettings {
    let dir = vault.join(".obsidian");
    let mut s = ObsidianSettings::default();
    if let Some(app) = read_json_object(&dir.join("app.json")) {
        let text = |k: &str| app.get(k).and_then(|v| v.as_str()).map(str::to_string);
        let flag = |k: &str| app.get(k).and_then(|v| v.as_bool());
        s.new_file_location = text("newFileLocation");
        s.new_file_folder_path = text("newFileFolderPath");
        s.attachment_folder_path = text("attachmentFolderPath");
        s.new_link_format = text("newLinkFormat");
        s.use_markdown_links = flag("useMarkdownLinks");
        s.always_update_links = flag("alwaysUpdateLinks");
        s.user_ignore_filters = app
            .get("userIgnoreFilters")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str())
                    .filter(|f| !f.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
    }
    s.graph = read_json_object(&dir.join("graph.json")).map(serde_json::Value::Object);
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault_paths::temp_vault;
    use std::fs;

    fn registry_file(body: &str) -> PathBuf {
        let dir = temp_vault("registry");
        let f = dir.join("obsidian.json");
        fs::write(&f, body).unwrap();
        f
    }

    fn json_path(p: &Path) -> String {
        serde_json::to_string(&p.to_string_lossy()).unwrap()
    }

    #[test]
    fn registry_reads_obsidians_shape() {
        let v1 = temp_vault("reg-a");
        let v2 = temp_vault("reg-b");
        let body = format!(
            r#"{{"vaults":{{"a":{{"path":{},"ts":2,"open":true}},"b":{{"path":{},"ts":5}},"gone":{{"path":"/nope/nowhere","ts":9}}}}}}"#,
            json_path(&v1),
            json_path(&v2)
        );
        let got = read_registry(&registry_file(&body));
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].id, "b");
        assert_eq!(got[0].path, v2.to_string_lossy());
        assert_eq!(
            got[0].name,
            v2.file_name().unwrap().to_string_lossy().to_string()
        );
        assert!(!got[0].open);
        assert_eq!(got[0].last_opened, 5.0);
        assert_eq!(got[1].id, "a");
        assert!(got[1].open);
    }

    #[test]
    fn registry_tolerates_garbage() {
        for body in [
            "",
            "not json",
            "[]",
            r#"{"vaults":[]}"#,
            r#"{"vaults":{"a":{}}}"#,
            r#"{"vaults":{"a":{"path":7}}}"#,
            r#"{"vaults":{"a":null}}"#,
        ] {
            assert!(read_registry(&registry_file(body)).is_empty(), "{body}");
        }
        assert!(read_registry(Path::new("/nope/obsidian.json")).is_empty());
    }

    #[test]
    fn registry_candidates_are_named_obsidian_json() {
        let c = registry_candidates();
        assert!(!c.is_empty());
        assert!(c.iter().all(
            |p| p.ends_with("obsidian/obsidian.json") || p.ends_with("obsidian\\obsidian.json")
        ));
    }

    fn reg(path: &Path, ts: f64) -> RegisteredVault {
        RegisteredVault {
            id: "x".into(),
            path: path.to_string_lossy().into(),
            name: "x".into(),
            open: false,
            last_opened: ts,
        }
    }

    #[test]
    fn decide_one_survivor_attaches_and_saves() {
        // read_registry already dropped the vault whose folder is gone; one is left.
        let v = temp_vault("one");
        let (status, save) = decide(None, &[reg(&v, 1.0)], Path::new("/docs"));
        assert!(
            matches!(status, VaultStatus::Attached { ref path, .. } if *path == v.to_string_lossy())
        );
        assert_eq!(save, Some(v.to_string_lossy().to_string()));
    }

    #[test]
    fn decide_several_asks() {
        let a = temp_vault("sev-a");
        let b = temp_vault("sev-b");
        let (status, save) = decide(None, &[reg(&a, 2.0), reg(&b, 1.0)], Path::new("/docs"));
        assert!(matches!(status, VaultStatus::Choose { ref vaults } if vaults.len() == 2));
        assert_eq!(save, None);
    }

    #[test]
    fn decide_none_suggests_documents_conduit_vault() {
        let (status, save) = decide(None, &[], Path::new("/home/u/Documents"));
        match status {
            VaultStatus::None { suggested_path } => {
                assert!(suggested_path.ends_with("Conduit Vault"));
                assert!(suggested_path.starts_with("/home/u/Documents"));
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(save, None);
    }

    #[test]
    fn decide_saved_path_wins_over_registry() {
        let saved = temp_vault("saved");
        let other = temp_vault("other");
        let (status, save) = decide(
            Some(&saved.to_string_lossy()),
            &[reg(&other, 9.0)],
            Path::new("/docs"),
        );
        assert!(
            matches!(status, VaultStatus::Attached { ref path, .. } if *path == saved.to_string_lossy())
        );
        assert_eq!(save, None);
    }

    #[test]
    fn decide_saved_path_gone_never_switches_to_another_vault() {
        // An unplugged drive must not make Conduit adopt (and save) a different vault,
        // whether Obsidian has one other vault or several.
        let other = temp_vault("fallback");
        let second = temp_vault("fallback-2");
        for registered in [
            vec![reg(&other, 9.0)],
            vec![reg(&other, 9.0), reg(&second, 1.0)],
        ] {
            let (status, save) = decide(Some("/nope/gone"), &registered, Path::new("/docs"));
            assert!(
                matches!(status, VaultStatus::Unreadable { ref path, .. } if path == "/nope/gone"),
                "{status:?}"
            );
            assert_eq!(save, None);
        }
    }

    #[test]
    fn decide_saved_path_gone_with_nothing_registered_is_unreadable_not_create() {
        // An unplugged drive must not look like "you have no vault, make one".
        let (status, save) = decide(Some("/nope/gone"), &[], Path::new("/docs"));
        assert!(
            matches!(status, VaultStatus::Unreadable { ref path, .. } if path == "/nope/gone"),
            "{status:?}"
        );
        assert_eq!(save, None);
    }

    #[cfg(unix)]
    #[test]
    fn decide_unlistable_saved_path_is_unreadable_and_kept() {
        use std::os::unix::fs::PermissionsExt;
        let v = temp_vault("locked");
        fs::set_permissions(&v, fs::Permissions::from_mode(0o000)).unwrap();
        // Root reads anything; the check below only means something as a normal user.
        let readable_anyway = fs::read_dir(&v).is_ok();
        let (status, save) = decide(Some(&v.to_string_lossy()), &[], Path::new("/docs"));
        fs::set_permissions(&v, fs::Permissions::from_mode(0o755)).unwrap();
        if !readable_anyway {
            assert!(
                matches!(status, VaultStatus::Unreadable { .. }),
                "{status:?}"
            );
            assert_eq!(save, None);
        }
    }

    #[test]
    fn create_vault_makes_folder_obsidian_dir_and_welcome() {
        let parent = temp_vault("create");
        let v = parent.join("Conduit Vault");
        create_vault(&v).unwrap();
        assert!(v.join(".obsidian").is_dir());
        let welcome = fs::read_to_string(v.join("Welcome.md")).unwrap();
        assert!(welcome.starts_with("# Welcome\n"));
        assert!(welcome.contains("Open folder as vault"));
        // An existing EMPTY folder is fine too.
        let empty = parent.join("empty");
        fs::create_dir(&empty).unwrap();
        create_vault(&empty).unwrap();
        assert!(empty.join("Welcome.md").is_file());
    }

    #[test]
    fn create_vault_refuses_non_empty_folder() {
        let v = temp_vault("nonempty");
        fs::write(v.join("mine.txt"), "keep").unwrap();
        assert!(create_vault(&v).is_err());
        assert!(!v.join(".obsidian").exists());
        assert!(!v.join("Welcome.md").exists());
    }

    #[test]
    fn docs_file_sets_aside_unparseable_and_loads_defaults() {
        let dir = temp_vault("docsfile-bad");
        let p = dir.join("docs.json");
        fs::write(&p, "{ not json").unwrap();
        let mut f = DocsFile::load(p.clone());
        assert_eq!(f.config().vault_path, None);
        let baks: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("docs.json.bak."))
            .collect();
        assert_eq!(baks.len(), 1);
        // Having set the bad file aside, writing is allowed again.
        f.set(DocsConfig {
            vault_path: Some("/v".into()),
            ..DocsConfig::default()
        })
        .unwrap();
    }

    #[test]
    fn docs_file_round_trips() {
        let dir = temp_vault("docsfile");
        let p = dir.join("docs.json");
        let mut f = DocsFile::load(p.clone());
        assert_eq!(f.config().vault_path, None);
        f.set(DocsConfig {
            vault_path: Some("/my/vault".into()),
            created: true,
            ..DocsConfig::default()
        })
        .unwrap();
        let again = DocsFile::load(p.clone());
        assert_eq!(again.config().vault_path.as_deref(), Some("/my/vault"));
        assert!(again.config().created);
        let raw = fs::read_to_string(&p).unwrap();
        assert!(raw.contains("\"vaultPath\""));
    }

    #[cfg(unix)]
    #[test]
    fn docs_file_that_cannot_be_read_refuses_writes() {
        // A directory where the file should be: read fails with something other than NotFound.
        let dir = temp_vault("docsfile-dir");
        let p = dir.join("docs.json");
        fs::create_dir(&p).unwrap();
        let mut f = DocsFile::load(p);
        assert!(f.set(DocsConfig::default()).is_err());
    }

    #[test]
    fn obsidian_settings_reads_known_keys_and_survives_bad_json() {
        let v = temp_vault("settings");
        fs::create_dir(v.join(".obsidian")).unwrap();
        assert_eq!(read_obsidian_settings(&v), ObsidianSettings::default());
        fs::write(
            v.join(".obsidian/app.json"),
            r#"{"alwaysUpdateLinks":true,"attachmentFolderPath":"Attachments","userIgnoreFilters":["Archive/"],"newFileLocation":"folder","newFileFolderPath":"Inbox","useMarkdownLinks":false,"newLinkFormat":"shortest","other":1}"#,
        )
        .unwrap();
        fs::write(v.join(".obsidian/graph.json"), r#"{"showTags":true}"#).unwrap();
        let s = read_obsidian_settings(&v);
        assert_eq!(s.always_update_links, Some(true));
        assert_eq!(s.attachment_folder_path.as_deref(), Some("Attachments"));
        assert_eq!(s.user_ignore_filters, vec!["Archive/".to_string()]);
        assert_eq!(s.new_file_location.as_deref(), Some("folder"));
        assert_eq!(s.new_file_folder_path.as_deref(), Some("Inbox"));
        assert_eq!(s.use_markdown_links, Some(false));
        assert_eq!(s.new_link_format.as_deref(), Some("shortest"));
        assert_eq!(s.graph.unwrap()["showTags"], true);

        fs::write(v.join(".obsidian/app.json"), "{ nope").unwrap();
        fs::write(v.join(".obsidian/graph.json"), "[1,2]").unwrap();
        let s = read_obsidian_settings(&v);
        assert_eq!(s.always_update_links, None);
        assert!(s.user_ignore_filters.is_empty());
        // A wrong-typed key costs that key only.
        fs::write(
            v.join(".obsidian/app.json"),
            r#"{"alwaysUpdateLinks":"yes","attachmentFolderPath":"A"}"#,
        )
        .unwrap();
        let s = read_obsidian_settings(&v);
        assert_eq!(s.always_update_links, None);
        assert_eq!(s.attachment_folder_path.as_deref(), Some("A"));
    }
}
