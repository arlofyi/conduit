//! The gate for app plugins (`runtime: "app"`): code that runs inside the app
//! window with full access. Nothing here hands source to the window unless the
//! manifest is valid, the plugin is switched on, and the user's approval is
//! pinned to the SHA-256 of the very files being handed over (or the plugin is
//! in developer mode). The plugins folder is writable by any process, so the
//! hash is checked against the bytes returned, never against a second read.

use crate::plugins::{
    is_app_runtime, is_valid_id, parse_manifest, plugins_dir, read_bundle, validate_manifest,
    PluginManifest, PluginRecord,
};
use serde::Serialize;
use std::path::Path;
use std::sync::{Arc, OnceLock};
use tauri::State;

/// Largest `data.json` a plugin may save.
pub const MAX_DATA_BYTES: usize = 8 * 1024 * 1024;

/// Why a plugin's code may not be handed to the window.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Refusal {
    NotApp,
    Invalid,
    Disabled,
    NeedsApproval,
}

impl Refusal {
    pub fn message(&self) -> &'static str {
        match self {
            Refusal::NotApp => "this plugin is not an app plugin",
            Refusal::Invalid => "the plugin's manifest is invalid",
            Refusal::Disabled => "the plugin is not enabled",
            Refusal::NeedsApproval => "the plugin's files changed since you approved it",
        }
    }
}

/// Whether a bundle with `hash` may run. Pure.
pub fn may_run(
    m: &PluginManifest,
    problems: &[String],
    rec: Option<&PluginRecord>,
    hash: &str,
) -> Result<(), Refusal> {
    if !is_app_runtime(m) {
        return Err(Refusal::NotApp);
    }
    if !problems.is_empty() {
        return Err(Refusal::Invalid);
    }
    let rec = match rec {
        Some(r) if r.enabled => r,
        _ => return Err(Refusal::Disabled),
    };
    if rec.dev || (!hash.is_empty() && rec.consented_hash == hash) {
        Ok(())
    } else {
        Err(Refusal::NeedsApproval)
    }
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BootState {
    pub safe_mode: bool,
    pub crashed: Option<String>,
}

/// Pure boot decision. A marker naming an invalid id is ignored.
pub fn boot_decision(env_safe: bool, safe_once: bool, loading_marker: Option<&str>) -> BootState {
    BootState {
        safe_mode: env_safe || safe_once,
        crashed: loading_marker
            .map(str::trim)
            .filter(|id| is_valid_id(id))
            .map(str::to_string),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppBundle {
    pub source: String,
    pub styles: String,
    pub hash: String,
}

fn checked_dir(id: &str) -> Result<std::path::PathBuf, String> {
    if !is_valid_id(id) {
        return Err("invalid plugin id".into());
    }
    Ok(plugins_dir().join(id))
}

fn record_of(store: &crate::store::Store, id: &str) -> Option<PluginRecord> {
    store.list_plugins().into_iter().find(|r| r.id == id)
}

/// True when the hash computed from disk is the one the user was shown.
pub fn approval_matches(computed: &str, expected: &str) -> bool {
    !computed.is_empty() && computed == expected
}

/// Pin the user's approval to the files the user reviewed (`expected_hash`).
#[tauri::command(async)]
pub fn approve_app_plugin(
    id: String,
    expected_hash: String,
    app: tauri::AppHandle,
    store: State<'_, Arc<crate::store::Store>>,
) -> Result<(), String> {
    let dir = checked_dir(&id)?;
    let bundle = read_bundle(&dir)?;
    let text = std::str::from_utf8(&bundle.manifest_raw).map_err(|e| e.to_string())?;
    let m = parse_manifest(text)?;
    if !is_app_runtime(&m) {
        return Err(Refusal::NotApp.message().into());
    }
    if m.id != id || !validate_manifest(&m, &id, env!("CARGO_PKG_VERSION")).is_empty() {
        return Err(Refusal::Invalid.message().into());
    }
    if !approval_matches(&bundle.hash, &expected_hash) {
        return Err(
            "this plugin's files changed while you were reviewing it; review it again".into(),
        );
    }
    crate::plugin_agent::approve_snapshot(&id, &bundle.hash, &m, &bundle.skills, &bundle.files)
        .map_err(|e| format!("could not save the approved copy of the plugin's files: {e}"))?;
    let hash = bundle.hash;
    store.update_plugin_record(&id, |r| {
        r.consented_hash = hash;
        r.consented_version = m.version.clone();
        r.enabled = true;
    });
    crate::plugin_agent::invalidate();
    // A new approval may start, or (new hash) restart, the plugin's service; a `failed`
    // one starts afresh.
    crate::plugin_service::reset_and_sync_soon(&app, &id);
    Ok(())
}

/// Hand the window a plugin's code, only if `may_run` passes for the hash of
/// the very bundle returned.
#[tauri::command(async)]
pub fn read_app_plugin(
    id: String,
    store: State<'_, Arc<crate::store::Store>>,
) -> Result<AppBundle, String> {
    let dir = checked_dir(&id)?;
    let bundle = read_bundle(&dir)?;
    let text = std::str::from_utf8(&bundle.manifest_raw).map_err(|e| e.to_string())?;
    let m = parse_manifest(text)?;
    let problems = validate_manifest(&m, &id, env!("CARGO_PKG_VERSION"));
    let record = record_of(&store, &id);
    may_run(&m, &problems, record.as_ref(), &bundle.hash).map_err(|r| r.message().to_string())?;
    if record.as_ref().is_some_and(|r| r.dev) {
        // Developer mode runs unpinned files, so sessions and the service get the snapshot
        // of the live hash (`<id>/<live hash>`); the approved hash's snapshot is left as it is.
        if let Err(e) = crate::plugin_agent::ensure_snapshot(
            &id,
            &bundle.hash,
            &m,
            &bundle.skills,
            &bundle.files,
        ) {
            crate::diag::warn(
                "plugins",
                format!("could not refresh the skills snapshot of {id}: {e}"),
            );
        }
    }
    Ok(AppBundle {
        source: bundle.source,
        styles: bundle.styles,
        hash: bundle.hash,
    })
}

#[tauri::command(async)]
pub fn set_plugin_dev(
    id: String,
    dev: bool,
    app: tauri::AppHandle,
    store: State<'_, Arc<crate::store::Store>>,
) -> Result<(), String> {
    checked_dir(&id)?;
    store.update_plugin_record(&id, |r| r.dev = dev);
    crate::plugin_agent::invalidate();
    crate::plugin_service::sync_soon(&app);
    Ok(())
}

/// The hash of the files on disk right now (developer-mode poll).
#[tauri::command(async)]
pub fn app_plugin_hash(id: String) -> Result<String, String> {
    Ok(read_bundle(&checked_dir(&id)?)?.hash)
}

/// File half of `plugin_load_data`: a missing or unparseable file is `None`.
pub fn read_data_file(dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(dir.join("data.json")).ok()?;
    serde_json::from_str::<serde_json::Value>(&text).ok()?;
    Some(text)
}

/// File half of `plugin_save_data`.
pub fn write_data_file(dir: &Path, json: &str) -> Result<(), String> {
    if json.len() > MAX_DATA_BYTES {
        return Err("data is too large".into());
    }
    serde_json::from_str::<serde_json::Value>(json).map_err(|_| "data is not valid JSON")?;
    // Unique temp file beside data.json (never an existing name), then rename.
    use std::io::Write;
    let tmp = dir.join(format!("data.json.{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| -> std::io::Result<()> {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(json.as_bytes())?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, dir.join("data.json"))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(|e| e.to_string())
}

/// Data commands serve only a plugin that may run as it stands on disk.
pub(crate) fn require_runnable(
    id: &str,
    store: &crate::store::Store,
) -> Result<std::path::PathBuf, String> {
    let dir = checked_dir(id)?;
    let bundle = read_bundle(&dir)?;
    let text = std::str::from_utf8(&bundle.manifest_raw).map_err(|e| e.to_string())?;
    let m = parse_manifest(text)?;
    let problems = validate_manifest(&m, id, env!("CARGO_PKG_VERSION"));
    may_run(&m, &problems, record_of(store, id).as_ref(), &bundle.hash)
        .map_err(|r| r.message().to_string())?;
    Ok(dir)
}

#[tauri::command(async)]
pub fn plugin_load_data(
    id: String,
    store: State<'_, Arc<crate::store::Store>>,
) -> Result<Option<String>, String> {
    let dir = require_runnable(&id, &store)?;
    Ok(read_data_file(&dir))
}

#[tauri::command(async)]
pub fn plugin_save_data(
    id: String,
    json: String,
    store: State<'_, Arc<crate::store::Store>>,
) -> Result<(), String> {
    let dir = require_runnable(&id, &store)?;
    write_data_file(&dir, &json)
}

static BOOT: OnceLock<BootState> = OnceLock::new();
/// Set while `plugin_boot_state` consumes `.safe-once`, before `BOOT` is filled.
static SAFE_ONCE_TAKEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn env_safe_mode() -> bool {
    match std::env::var("CONDUIT_SAFE_MODE") {
        Ok(v) => !matches!(v.trim(), "" | "0" | "false"),
        Err(_) => false,
    }
}

/// Computed once per process: consumes `.safe-once`, and a leftover `.loading`
/// marker disables the plugin that never finished loading.
#[tauri::command(async)]
pub fn plugin_boot_state(
    app: tauri::AppHandle,
    store: State<'_, Arc<crate::store::Store>>,
) -> BootState {
    BOOT.get_or_init(|| {
        let dir = plugins_dir();
        let once = dir.join(".safe-once");
        let safe_once = once.exists();
        if safe_once {
            // Before the file goes, so `safe_mode` never sees neither.
            SAFE_ONCE_TAKEN.store(true, std::sync::atomic::Ordering::SeqCst);
            let _ = std::fs::remove_file(&once);
        }
        let marker = dir.join(".loading");
        let text = std::fs::read_to_string(&marker).ok();
        if marker.exists() {
            let _ = std::fs::remove_file(&marker);
        }
        let state = boot_decision(env_safe_mode(), safe_once, text.as_deref());
        if let Some(id) = &state.crashed {
            store.update_plugin_record(id, |r| r.enabled = false);
            crate::diag::warn("plugins", format!("{id} did not finish loading; disabled"));
            // Its service, started at launch, stops with it.
            crate::plugin_service::sync_soon(&app);
        }
        // What may run can have changed: a plugin disabled, safe mode decided.
        crate::plugin_agent::invalidate();
        state
    })
    .clone()
}

/// Whether this launch runs with plugins off. Once the window has asked
/// (`plugin_boot_state`), that answer; before then, the same two inputs read
/// without consuming `.safe-once`, so the window's own call still sees it and
/// the answer does not change when it does.
pub(crate) fn safe_mode() -> bool {
    match BOOT.get() {
        Some(state) => state.safe_mode,
        // The file is read before the flag: the flag is set before the file is removed.
        None => {
            env_safe_mode()
                || plugins_dir().join(".safe-once").exists()
                || SAFE_ONCE_TAKEN.load(std::sync::atomic::Ordering::SeqCst)
        }
    }
}

/// Note which plugin is about to load, so a crash can be blamed on it.
#[tauri::command(async)]
pub fn plugin_loading_mark(id: String) -> Result<(), String> {
    if !is_valid_id(&id) {
        return Err("invalid plugin id".into());
    }
    std::fs::write(plugins_dir().join(".loading"), id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn plugin_loading_clear() -> Result<(), String> {
    remove_loading_marker_in(&plugins_dir())
}

fn remove_loading_marker_in(dir: &Path) -> Result<(), String> {
    match std::fs::remove_file(dir.join(".loading")) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Remove the `.loading` marker on a NORMAL exit, so a quit while a plugin is still loading
/// does not get that plugin disabled and blamed at the next launch. A crash runs no exit
/// path and still leaves the marker, which is the point of it. A missing file is fine.
pub fn clear_loading_marker() {
    let _ = remove_loading_marker_in(&plugins_dir());
}

/// Ask for the next start to skip app plugins.
#[tauri::command(async)]
pub fn plugin_safe_restart() -> Result<(), String> {
    std::fs::write(plugins_dir().join(".safe-once"), b"").map_err(|e| e.to_string())?;
    // Before the window has asked for its boot state, `safe_mode` reads this file.
    crate::plugin_agent::invalidate();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app_manifest() -> PluginManifest {
        parse_manifest(
            r#"{"id":"hello","name":"Hello","version":"1.0.0","minAppVersion":"0.1.0","runtime":"app","apiVersion":1}"#,
        )
        .unwrap()
    }

    fn rec(enabled: bool, hash: &str, dev: bool) -> PluginRecord {
        PluginRecord {
            id: "hello".into(),
            enabled,
            consented_hash: hash.into(),
            dev,
            ..Default::default()
        }
    }

    fn temp_plugin_dir() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("conduit-plugin-app-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn approved_matching_hash_may_run() {
        assert!(may_run(&app_manifest(), &[], Some(&rec(true, "abc", false)), "abc").is_ok());
    }
    #[test]
    fn bundle_refused_when_hash_moved() {
        assert!(matches!(
            may_run(&app_manifest(), &[], Some(&rec(true, "abc", false)), "xyz"),
            Err(Refusal::NeedsApproval)
        ));
    }
    #[test]
    fn worker_consent_does_not_cover_app() {
        // enabled as a worker plugin earlier: consented_hash is empty
        assert!(matches!(
            may_run(&app_manifest(), &[], Some(&rec(true, "", false)), "abc"),
            Err(Refusal::NeedsApproval)
        ));
        // an empty hash on disk never matches an empty consent either
        assert!(matches!(
            may_run(&app_manifest(), &[], Some(&rec(true, "", false)), ""),
            Err(Refusal::NeedsApproval)
        ));
    }
    #[test]
    fn dev_mode_skips_the_hash_but_not_the_switch() {
        assert!(may_run(&app_manifest(), &[], Some(&rec(true, "abc", true)), "xyz").is_ok());
        assert!(matches!(
            may_run(&app_manifest(), &[], Some(&rec(false, "abc", true)), "xyz"),
            Err(Refusal::Disabled)
        ));
    }
    #[test]
    fn no_record_problems_or_worker_runtime_refuse() {
        assert!(matches!(
            may_run(&app_manifest(), &[], None, "abc"),
            Err(Refusal::Disabled)
        ));
        assert!(matches!(
            may_run(
                &app_manifest(),
                &["bad".into()],
                Some(&rec(true, "abc", false)),
                "abc"
            ),
            Err(Refusal::Invalid)
        ));
        let mut w = app_manifest();
        w.runtime = "worker".into();
        assert!(matches!(
            may_run(&w, &[], Some(&rec(true, "abc", false)), "abc"),
            Err(Refusal::NotApp)
        ));
    }
    #[test]
    fn boot_decision_cases() {
        assert_eq!(
            boot_decision(false, false, None),
            BootState {
                safe_mode: false,
                crashed: None
            }
        );
        assert!(boot_decision(true, false, None).safe_mode);
        assert!(boot_decision(false, true, None).safe_mode);
        assert_eq!(
            boot_decision(false, false, Some("hello"))
                .crashed
                .as_deref(),
            Some("hello")
        );
        assert_eq!(boot_decision(false, false, Some("../x")).crashed, None);
    }
    #[test]
    fn unreadable_data_reads_as_none() {
        let dir = temp_plugin_dir();
        assert_eq!(read_data_file(&dir), None);
        std::fs::write(dir.join("data.json"), "not json").unwrap();
        assert_eq!(read_data_file(&dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
    #[test]
    fn data_round_trips_and_refuses_bad_or_oversized_json() {
        let dir = temp_plugin_dir();
        assert!(write_data_file(&dir, r#"{"a":1}"#).is_ok());
        assert_eq!(read_data_file(&dir).as_deref(), Some(r#"{"a":1}"#));
        assert!(write_data_file(&dir, "{").is_err());
        assert!(write_data_file(&dir, &format!("\"{}\"", "x".repeat(MAX_DATA_BYTES))).is_err());
        // a refused write leaves the good file in place
        assert_eq!(read_data_file(&dir).as_deref(), Some(r#"{"a":1}"#));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_saves_leave_a_parseable_file() {
        let dir = temp_plugin_dir();
        // On Windows a rename over a file another thread is replacing can be refused
        // (access denied), so a single write may fail; the file must still be whole.
        let handles: Vec<_> = (0..8)
            .map(|t| {
                let d = dir.clone();
                std::thread::spawn(move || {
                    let mut ok = 0usize;
                    for i in 0..25 {
                        let json = format!(r#"{{"t":{t},"i":{i},"pad":"{}"}}"#, "x".repeat(4096));
                        if write_data_file(&d, &json).is_ok() {
                            ok += 1;
                        }
                    }
                    ok
                })
            })
            .collect();
        let succeeded: usize = handles.into_iter().map(|h| h.join().unwrap()).sum();
        assert!(succeeded > 0, "no write succeeded");
        let got = read_data_file(&dir).expect("data.json parses");
        assert!(serde_json::from_str::<serde_json::Value>(&got).is_ok());
        let tmps = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .count();
        assert_eq!(tmps, 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn loading_marker_removal_ignores_a_missing_file() {
        let dir = temp_plugin_dir();
        std::fs::write(dir.join(".loading"), "hello").unwrap();
        assert!(remove_loading_marker_in(&dir).is_ok());
        assert!(!dir.join(".loading").exists());
        assert!(remove_loading_marker_in(&dir).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn approval_matches_cases() {
        assert!(approval_matches("abc", "abc"));
        assert!(!approval_matches("abc", "xyz"));
        assert!(!approval_matches("", ""));
    }
}
