//! What a plugin is and how the OS sees it: the manifest model, validation,
//! persisted `PluginRecord`, and the Tauri command surface for discovery and
//! lifecycle. Pure parsing/validation stays free-function + unit-tested; the
//! commands are thin wrappers over the store and filesystem.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::State;

/// What the frontend sees for one discovered plugin folder.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PluginDescriptor {
    pub id: String,
    pub path: String,
    /// Present when the manifest parsed. `None` when parse failed (see `problems`).
    pub manifest: Option<PluginManifest>,
    /// Validation problems (empty when valid). Non-empty ⇒ cannot enable.
    pub problems: Vec<String>,
    pub record: Option<PluginRecord>,
    /// SHA-256 over the manifest, main and styles bytes (see `content_hash`).
    /// Empty when the bundle cannot be read.
    pub content_hash: String,
    /// Where the plugin was installed from, when Conduit installed it from a git address
    /// (`.conduit-source.json` in its folder). `null` for a folder placed by hand.
    pub source: Option<crate::plugin_git::Source>,
}

/// The plugins directory: `<data_dir>/plugins`. Created if missing.
pub fn plugins_dir() -> PathBuf {
    let dir = crate::store::data_dir().join("plugins");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Permission ids valid in increment #1. Unknown ids are rejected at validation.
pub const KNOWN_PERMISSIONS: &[&str] = &[
    "commands",
    "hooks:session",
    "hooks:fleet",
    "hooks:lifecycle",
    "notifications",
    "clipboard:write",
    "net",
];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CommandContribution {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hotkey: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Contributes {
    #[serde(default)]
    pub commands: Vec<CommandContribution>,
    #[serde(default)]
    pub hooks: Vec<String>,
    /// Folder names under `skills/`, each holding a `SKILL.md` (app plugins only).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
    /// MCP servers the plugin offers coding agents (app plugins only).
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub mcp_servers: std::collections::BTreeMap<String, McpServerContribution>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct McpServerContribution {
    /// A stdio server: the program.
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: std::collections::BTreeMap<String, String>,
    /// An http server: its url (then `command` is empty).
    #[serde(default)]
    pub url: String,
}

pub const MAX_SKILLS: usize = 32;
pub const MAX_SKILL_BYTES: u64 = 256 * 1024;
pub const MAX_MCP_SERVERS: usize = 8;

/// `^[a-z0-9][a-z0-9-]{0,63}$`
pub fn is_skill_name(s: &str) -> bool {
    name_ok(s, 64)
}

/// `^[a-z0-9][a-z0-9-]{0,31}$`
pub fn is_mcp_server_name(s: &str) -> bool {
    name_ok(s, 32)
}

fn name_ok(s: &str, max: usize) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= max
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub description: String,
    pub min_app_version: String,
    #[serde(default = "default_main")]
    pub main: String,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub contributes: Contributes,
    /// `"worker"` (sandboxed) or `"app"` (trusted, runs in the app).
    #[serde(default = "default_runtime")]
    pub runtime: String,
    /// The app API version an `"app"` plugin targets.
    #[serde(default)]
    pub api_version: Option<u32>,
    /// Extra files (relative paths) the approval covers (app plugins only).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
    /// One background program the plugin runs (app plugins only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service: Option<ServiceSpec>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServiceSpec {
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: std::collections::BTreeMap<String, String>,
}

use crate::plugin_files::{content_hash_v3, read_files};

fn default_runtime() -> String {
    "worker".to_string()
}

/// The app plugin API version this build serves.
pub const APP_API_VERSION: u32 = 1;

pub fn is_app_runtime(m: &PluginManifest) -> bool {
    m.runtime == "app"
}

fn default_main() -> String {
    "main.js".to_string()
}

/// True if a manifest `main` path stays inside the plugin folder (no `..` escape,
/// not absolute). Shared by `validate_manifest` and `read_plugin_source` so the
/// two checks can never drift.
fn main_path_is_safe(main: &str) -> bool {
    !main.contains("..") && !main.starts_with('/')
}

/// Parse manifest JSON. Returns the manifest or a human-readable error.
pub fn parse_manifest(json: &str) -> Result<PluginManifest, String> {
    serde_json::from_str::<PluginManifest>(json).map_err(|e| format!("invalid manifest.json: {e}"))
}

pub fn is_valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    let ok = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'.' || c == b'-';
    let edge = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    edge(bytes[0]) && edge(bytes[bytes.len() - 1]) && bytes.iter().all(|&c| ok(c))
}

/// Parse "a.b.c" into (u64,u64,u64); trailing junk / missing parts default to 0.
fn semver_triple(v: &str) -> Option<(u64, u64, u64)> {
    let mut it = v.split('.').map(|p| {
        p.chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse::<u64>()
            .ok()
    });
    let a = it.next()??;
    let b = it.next().flatten().unwrap_or(0);
    let c = it.next().flatten().unwrap_or(0);
    Some((a, b, c))
}

/// True if `have` (semver) >= `need` (semver). Non-semver `have` counts as satisfied
/// (dev builds); non-semver `need` is a validation error handled by the caller.
pub fn version_satisfies(have: &str, need: &str) -> bool {
    match (semver_triple(have), semver_triple(need)) {
        (Some(h), Some(n)) => h >= n,
        (None, _) => true, // non-semver dev build: treat as satisfied
        (_, None) => true, // caller separately flags a bad need
    }
}

/// Validate a parsed manifest against the folder name + the current app version.
/// Returns the list of problems (empty = valid).
pub fn validate_manifest(m: &PluginManifest, folder_name: &str, app_version: &str) -> Vec<String> {
    let mut problems = Vec::new();
    if !is_valid_id(&m.id) {
        problems.push(format!(
            "invalid plugin id '{}': must be lowercase [a-z0-9.-]",
            m.id
        ));
    }
    if m.id != folder_name {
        problems.push(format!(
            "plugin id '{}' must equal its folder name '{}'",
            m.id, folder_name
        ));
    }
    if semver_triple(&m.version).is_none() {
        problems.push(format!("invalid version '{}'", m.version));
    }
    if semver_triple(&m.min_app_version).is_none() {
        problems.push(format!("invalid minAppVersion '{}'", m.min_app_version));
    } else if !version_satisfies(app_version, &m.min_app_version) {
        problems.push(format!(
            "requires Conduit >= {} (this is {})",
            m.min_app_version, app_version
        ));
    }
    if !main_path_is_safe(&m.main) {
        problems.push(format!(
            "main '{}' must stay inside the plugin folder",
            m.main
        ));
    }
    match m.runtime.as_str() {
        "worker" => {}
        "app" => match m.api_version {
            None => problems.push("runtime 'app' requires apiVersion".to_string()),
            Some(n) if n > APP_API_VERSION => {
                problems.push(format!("apiVersion {n} needs a newer Conduit"))
            }
            Some(_) => {}
        },
        other => problems.push(format!("unknown runtime '{other}'")),
    }
    if !is_app_runtime(m)
        && (!m.contributes.skills.is_empty() || !m.contributes.mcp_servers.is_empty())
    {
        problems.push("only a full-access plugin can contribute skills or MCP servers".to_string());
    }
    if !is_app_runtime(m) && (!m.files.is_empty() || m.service.is_some()) {
        problems.push("only a full-access plugin can list files or run a service".to_string());
    }
    if is_app_runtime(m) {
        validate_agent_contributions(m, &mut problems);
        crate::plugin_files::validate_files_and_service(m, &mut problems);
        // App plugins are trusted as a whole: no per-permission or hook grants.
        return problems;
    }
    for perm in &m.permissions {
        if !KNOWN_PERMISSIONS.contains(&perm.as_str()) {
            problems.push(format!("unknown permission '{}'", perm));
        }
    }
    for hook in &m.contributes.hooks {
        let group = hook.split('.').next().unwrap_or("");
        let need = format!("hooks:{group}");
        if !m.permissions.iter().any(|p| p == &need) {
            problems.push(format!("hook '{}' requires permission '{}'", hook, need));
        }
    }
    problems
}

fn validate_agent_contributions(m: &PluginManifest, problems: &mut Vec<String>) {
    let c = &m.contributes;
    if c.skills.len() > MAX_SKILLS {
        problems.push(format!("at most {MAX_SKILLS} skills"));
    }
    let mut seen = std::collections::HashSet::new();
    for name in &c.skills {
        if !is_skill_name(name) {
            problems.push(format!("invalid skill name '{name}'"));
        } else if !seen.insert(name.as_str()) {
            problems.push(format!("duplicate skill '{name}'"));
        }
    }
    if c.mcp_servers.len() > MAX_MCP_SERVERS {
        problems.push(format!("at most {MAX_MCP_SERVERS} MCP servers"));
    }
    for (name, srv) in &c.mcp_servers {
        if !is_mcp_server_name(name) {
            problems.push(format!("invalid MCP server name '{name}'"));
        }
        let key = crate::plugin_agent::server_key(&m.id, name);
        let max = crate::plugin_agent::MAX_SERVER_KEY_CHARS;
        if key.len() > max {
            problems.push(format!(
                "MCP server '{name}' is delivered as '{key}', {} characters; the limit is {max}",
                key.len()
            ));
        }
        let has_cmd = !srv.command.is_empty();
        let has_url = !srv.url.is_empty();
        if has_cmd == has_url {
            problems.push(format!(
                "MCP server '{name}' needs exactly one of command or url"
            ));
        }
        if has_url && !(srv.url.starts_with("http://") || srv.url.starts_with("https://")) {
            problems.push(format!("MCP server '{name}' url must be http or https"));
        }
        if srv
            .env
            .keys()
            .any(|k| k.is_empty() || k.contains('=') || k.contains('\0'))
        {
            problems.push(format!("MCP server '{name}' has an invalid env name"));
        }
    }
}

/// Persisted per-plugin state. No secrets here.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PluginRecord {
    pub id: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub granted_permissions: Vec<String>,
    /// The manifest version the user last consented to (for escalation detection).
    #[serde(default)]
    pub consented_version: String,
    /// Content hash of the bundle the user approved (app plugins).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub consented_hash: String,
    /// Loaded from a dev folder rather than installed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dev: bool,
}

/// SHA-256 (lowercase hex) over manifest, main and styles, each preceded by its
/// length as 8 little-endian bytes so bytes cannot move between files unnoticed.
pub fn content_hash(manifest: &[u8], main: &[u8], styles: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    for part in [manifest, main, styles] {
        h.update((part.len() as u64).to_le_bytes());
        h.update(part);
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Like `content_hash`, plus the skills: the three v1 parts, the bytes `skills-v2`,
/// then each skill's name and bytes, length-prefixed (8 bytes LE).
pub fn content_hash_v2(
    manifest: &[u8],
    main: &[u8],
    styles: &[u8],
    skills: &[(String, Vec<u8>)],
) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    for part in [manifest, main, styles] {
        h.update((part.len() as u64).to_le_bytes());
        h.update(part);
    }
    h.update(b"skills-v2");
    for (name, bytes) in skills {
        for part in [name.as_bytes(), bytes.as_slice()] {
            h.update((part.len() as u64).to_le_bytes());
            h.update(part);
        }
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// The skill files the manifest declares, in manifest order.
pub fn read_skills(dir: &Path, m: &PluginManifest) -> Result<Vec<(String, Vec<u8>)>, String> {
    let mut out = Vec::new();
    for name in &m.contributes.skills {
        if !is_skill_name(name) {
            return Err(format!("invalid skill name '{name}'"));
        }
        let skills_dir = dir.join("skills");
        let skill_dir = skills_dir.join(name);
        for d in [&skills_dir, &skill_dir] {
            let meta = std::fs::symlink_metadata(d)
                .map_err(|_| format!("skill '{name}': skills/{name}/SKILL.md is missing"))?;
            if !meta.file_type().is_dir() {
                return Err(format!(
                    "skill '{name}': its folder is not a real directory"
                ));
            }
        }
        let path = skill_dir.join("SKILL.md");
        let meta = std::fs::symlink_metadata(&path)
            .map_err(|_| format!("skill '{name}': skills/{name}/SKILL.md is missing"))?;
        if !meta.file_type().is_file() {
            return Err(format!("skill '{name}': SKILL.md is not a regular file"));
        }
        let file = std::fs::File::open(&path)
            .map_err(|_| format!("skill '{name}': cannot read SKILL.md"))?;
        let opened = file
            .metadata()
            .map_err(|_| format!("skill '{name}': cannot read SKILL.md"))?;
        if !opened.is_file() {
            return Err(format!("skill '{name}': SKILL.md is not a regular file"));
        }
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(
            &mut std::io::Read::take(file, MAX_SKILL_BYTES + 1),
            &mut bytes,
        )
        .map_err(|_| format!("skill '{name}': cannot read SKILL.md"))?;
        if bytes.len() as u64 > MAX_SKILL_BYTES {
            return Err(format!(
                "skill '{name}': SKILL.md is over {MAX_SKILL_BYTES} bytes"
            ));
        }
        out.push((name.clone(), bytes));
    }
    Ok(out)
}

/// The files of one plugin folder, as read, plus their hash.
pub struct Bundle {
    pub files: Vec<(String, Vec<u8>)>,
    pub skills: Vec<(String, Vec<u8>)>,
    pub manifest_raw: Vec<u8>,
    pub source: String,
    pub styles: String,
    pub hash: String,
}

/// Read `manifest.json`, the manifest's `main` and `styles.css` (absent = empty).
/// The hash covers exactly the bytes returned.
pub fn read_bundle(dir: &Path) -> Result<Bundle, String> {
    let manifest_raw = std::fs::read(dir.join("manifest.json")).map_err(|e| e.to_string())?;
    let text = std::str::from_utf8(&manifest_raw).map_err(|e| e.to_string())?;
    let m = parse_manifest(text)?;
    if !main_path_is_safe(&m.main) {
        return Err("main path escapes plugin folder".into());
    }
    let source = std::fs::read_to_string(dir.join(&m.main)).map_err(|e| e.to_string())?;
    let styles = match std::fs::read_to_string(dir.join("styles.css")) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.to_string()),
    };
    let skills = if is_app_runtime(&m) {
        read_skills(dir, &m)?
    } else {
        Vec::new()
    };
    let files = if is_app_runtime(&m) {
        read_files(dir, &m)?
    } else {
        Vec::new()
    };
    // v2 once the manifest gives agents anything, so a plugin approved before it declared
    // servers is asked again; a manifest with neither keeps v1 byte for byte.
    let gives_agents = !m.contributes.skills.is_empty() || !m.contributes.mcp_servers.is_empty();
    let hash = if !files.is_empty() {
        content_hash_v3(
            &manifest_raw,
            source.as_bytes(),
            styles.as_bytes(),
            &skills,
            &files,
        )
    } else if !gives_agents {
        content_hash(&manifest_raw, source.as_bytes(), styles.as_bytes())
    } else {
        content_hash_v2(&manifest_raw, source.as_bytes(), styles.as_bytes(), &skills)
    };
    Ok(Bundle {
        files,
        skills,
        manifest_raw,
        source,
        styles,
        hash,
    })
}

/// The problems a plugin folder has when it is named `folder_name`: the manifest's own
/// validation, then (app plugins) its skills and files. A listed plugin and a plugin about
/// to be installed from git (whose folder is still a staging folder) both get exactly this.
pub(crate) fn folder_problems(dir: &Path, m: &PluginManifest, folder_name: &str) -> Vec<String> {
    let mut problems = validate_manifest(m, folder_name, env!("CARGO_PKG_VERSION"));
    if is_app_runtime(m) && problems.is_empty() {
        if let Err(e) = read_skills(dir, m) {
            problems.push(e);
        }
        if let Err(e) = read_files(dir, m) {
            problems.push(e);
        }
    }
    problems
}

fn read_descriptor(dir: &Path, records: &[PluginRecord]) -> Option<PluginDescriptor> {
    descriptor_from(dir, records, read_bundle(dir))
}

/// The descriptor of `dir`, given its bundle as read. When the bundle reads, its manifest is
/// parsed from the very bytes it hashed (`manifest_raw`), so the approval dialog can never
/// show one manifest while approving another's hash; otherwise the manifest file is read on
/// its own and the hash is empty (nothing can be approved).
fn descriptor_from(
    dir: &Path,
    records: &[PluginRecord],
    bundle: Result<Bundle, String>,
) -> Option<PluginDescriptor> {
    let folder = dir.file_name()?.to_string_lossy().to_string();
    let (raw, content_hash) = match bundle {
        Ok(b) => (String::from_utf8(b.manifest_raw).ok()?, b.hash),
        Err(_) => (
            std::fs::read_to_string(dir.join("manifest.json")).ok()?,
            String::new(),
        ),
    };
    let path = dir.to_string_lossy().to_string();
    let source = crate::plugin_git::read_source(dir);
    match parse_manifest(&raw) {
        Ok(m) => {
            let problems = folder_problems(dir, &m, &folder);
            let record = records.iter().find(|r| r.id == m.id).cloned();
            Some(PluginDescriptor {
                id: m.id.clone(),
                path,
                manifest: Some(m),
                problems,
                record,
                content_hash,
                source,
            })
        }
        Err(e) => Some(PluginDescriptor {
            id: folder,
            path,
            manifest: None,
            problems: vec![e],
            record: None,
            content_hash: String::new(),
            source,
        }),
    }
}

/// Async: it reads and hashes every plugin's files, and a sync command runs on the UI
/// thread that also carries keystrokes.
#[tauri::command(async)]
pub fn list_plugins(store: State<'_, Arc<crate::store::Store>>) -> Vec<PluginDescriptor> {
    let records = store.list_plugins();
    let mut out = Vec::new();
    if let Ok(entries) = std::fs::read_dir(plugins_dir()) {
        for entry in entries.flatten() {
            // `.staging-*` and `.old-*` are an install or update in progress (or a crash's
            // leftovers): never a plugin.
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let p = entry.path();
            if p.is_dir() {
                if let Some(d) = read_descriptor(&p, &records) {
                    out.push(d);
                }
            }
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// Return the plugin's `main.js` source, guarding against path escape.
#[tauri::command(async)]
pub fn read_plugin_source(id: String) -> Result<String, String> {
    if !is_valid_id(&id) {
        return Err("invalid plugin id".into());
    }
    let dir = plugins_dir().join(&id);
    let manifest_raw =
        std::fs::read_to_string(dir.join("manifest.json")).map_err(|e| e.to_string())?;
    let m = parse_manifest(&manifest_raw)?;
    if !main_path_is_safe(&m.main) {
        return Err("main path escapes plugin folder".into());
    }
    std::fs::read_to_string(dir.join(&m.main)).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn set_plugin_enabled(
    id: String,
    enabled: bool,
    app: tauri::AppHandle,
    store: State<'_, Arc<crate::store::Store>>,
) -> Result<(), String> {
    if !is_valid_id(&id) {
        return Err("invalid plugin id".into());
    }
    store.update_plugin_record(&id, |r| r.enabled = enabled);
    crate::plugin_agent::invalidate();
    // Also the all-plugins switch, which calls this once per plugin. Enabling gives a
    // `failed` service a fresh start.
    if enabled {
        crate::plugin_service::reset_and_sync_soon(&app, &id);
    } else {
        crate::plugin_service::sync_soon(&app);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn set_plugin_grants(
    id: String,
    permissions: Vec<String>,
    consented_version: String,
    store: State<'_, Arc<crate::store::Store>>,
) -> Result<(), String> {
    if !is_valid_id(&id) {
        return Err("invalid plugin id".into());
    }
    // Defense in depth: only persist ids we recognize, so a bad caller can't
    // stash arbitrary permission strings that some future code path might trust.
    let permissions: Vec<String> = permissions
        .into_iter()
        .filter(|p| KNOWN_PERMISSIONS.contains(&p.as_str()))
        .collect();
    store.update_plugin_record(&id, |r| {
        r.granted_permissions = permissions;
        r.consented_version = consented_version;
    });
    crate::plugin_agent::invalidate();
    Ok(())
}

/// On the blocking pool: it waits for the plugin's service to stop (up to its grace).
/// Order: the record is switched off first (so no sync can start the service again), then
/// the service is stopped and waited for, then the folder goes. A folder that cannot be
/// deleted leaves the plugin listed, switched off.
#[tauri::command]
pub async fn remove_plugin(
    id: String,
    app: tauri::AppHandle,
    store: State<'_, Arc<crate::store::Store>>,
) -> Result<(), String> {
    if !is_valid_id(&id) {
        return Err("invalid plugin id".into());
    }
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Never while an install or update of the same plugin is moving its folder.
        let _lock = crate::plugin_git::lock_id(&id);
        store.update_plugin_record(&id, |r| r.enabled = false);
        crate::plugin_agent::invalidate();
        crate::plugin_service::stop_now(&app, &id);
        let dir = plugins_dir().join(&id);
        if dir.exists() {
            std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
        }
        crate::plugin_agent::remove_snapshot(&id);
        store.remove_plugin_record(&id);
        crate::plugin_agent::invalidate();
        crate::plugin_service::sync_soon(&app);
        Ok(())
    })
    .await
    .map_err(|e| format!("remove task failed: {e}"))?
}

#[tauri::command(async)]
pub fn open_plugins_dir() -> Result<String, String> {
    Ok(plugins_dir().to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn good() -> PluginManifest {
        parse_manifest(
            r#"{"id":"com.acme.logger","name":"Logger","version":"1.0.0",
                "minAppVersion":"0.14.0","permissions":["hooks:session"],
                "contributes":{"hooks":["session.start"]}}"#,
        )
        .unwrap()
    }

    fn app() -> PluginManifest {
        parse_manifest(
            r#"{"id":"hello","name":"Hello","version":"1.0.0",
            "minAppVersion":"0.14.0","runtime":"app","apiVersion":1}"#,
        )
        .unwrap()
    }

    #[test]
    fn runtime_defaults_to_worker() {
        assert_eq!(good().runtime, "worker");
        assert!(!is_app_runtime(&good()));
        assert!(is_app_runtime(&app()));
    }

    #[test]
    fn app_manifest_is_valid() {
        assert!(validate_manifest(&app(), "hello", "0.14.0").is_empty());
    }

    #[test]
    fn unknown_runtime_is_a_problem() {
        let mut m = app();
        m.runtime = "native".into();
        assert!(validate_manifest(&m, "hello", "0.14.0")
            .iter()
            .any(|s| s.contains("runtime")));
    }

    #[test]
    fn app_runtime_needs_api_version_one() {
        let mut m = app();
        m.api_version = None;
        assert!(validate_manifest(&m, "hello", "0.14.0")
            .iter()
            .any(|s| s.contains("apiVersion")));
        m.api_version = Some(2);
        assert!(validate_manifest(&m, "hello", "0.14.0")
            .iter()
            .any(|s| s.contains("needs a newer Conduit")));
    }

    #[test]
    fn app_runtime_ignores_permissions_and_hooks() {
        let mut m = app();
        m.permissions = vec!["read:everything".into()];
        m.contributes.hooks = vec!["session.start".into()];
        assert!(validate_manifest(&m, "hello", "0.14.0").is_empty());
    }

    #[test]
    fn hash_moves_with_each_file_and_with_the_split() {
        let h = content_hash(b"m", b"ab", b"c");
        assert_eq!(h.len(), 64);
        assert_ne!(h, content_hash(b"m", b"ab", b"d"));
        assert_ne!(h, content_hash(b"m", b"a", b"bc"));
        assert_eq!(
            content_hash(b"m", b"ab", b""),
            content_hash(b"m", b"ab", b"")
        );
    }

    #[test]
    fn record_without_app_fields_serializes_as_before() {
        let r = PluginRecord {
            id: "x".into(),
            enabled: true,
            ..Default::default()
        };
        let json = serde_json::to_string(&r).unwrap();
        assert!(!json.contains("consentedHash") && !json.contains("dev"));
        let old: PluginRecord = serde_json::from_str(r#"{"id":"x","enabled":true}"#).unwrap();
        assert_eq!(old.consented_hash, "");
        assert!(!old.dev);
    }

    #[test]
    fn read_bundle_treats_missing_styles_as_empty() {
        let dir =
            std::env::temp_dir().join(format!("conduit-plugin-bundle-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("manifest.json"),
            r#"{"id":"hello","name":"H","version":"1.0.0","minAppVersion":"0.1.0","runtime":"app","apiVersion":1}"#,
        )
        .unwrap();
        std::fs::write(dir.join("main.js"), "module.exports = {}").unwrap();
        let b = read_bundle(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        let b = b.unwrap();
        assert_eq!(b.styles, "");
        assert_eq!(
            b.hash,
            content_hash(&b.manifest_raw, b.source.as_bytes(), b"")
        );
    }

    fn skill_dir(skills: &[(&str, &str)]) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("conduit-plugin-skills-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let names: Vec<String> = skills.iter().map(|(n, _)| format!("\"{n}\"")).collect();
        std::fs::write(
            dir.join("manifest.json"),
            format!(
                r#"{{"id":"hello","name":"H","version":"1.0.0","minAppVersion":"0.1.0","runtime":"app","apiVersion":1,"contributes":{{"skills":[{}]}}}}"#,
                names.join(",")
            ),
        )
        .unwrap();
        std::fs::write(dir.join("main.js"), "module.exports = {}").unwrap();
        for (n, body) in skills {
            std::fs::create_dir_all(dir.join("skills").join(n)).unwrap();
            std::fs::write(dir.join("skills").join(n).join("SKILL.md"), body).unwrap();
        }
        dir
    }

    #[test]
    fn no_skills_keeps_the_v1_hash() {
        let dir = skill_dir(&[]);
        let b = read_bundle(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        let b = b.unwrap();
        assert!(b.skills.is_empty());
        assert_eq!(
            b.hash,
            content_hash(&b.manifest_raw, b.source.as_bytes(), b"")
        );
    }

    #[test]
    fn skills_change_the_hash_and_an_edit_moves_it() {
        let dir = skill_dir(&[("notes", "one")]);
        let a = read_bundle(&dir).unwrap();
        assert_ne!(
            a.hash,
            content_hash(&a.manifest_raw, a.source.as_bytes(), b"")
        );
        std::fs::write(dir.join("skills/notes/SKILL.md"), "two").unwrap();
        let b = read_bundle(&dir).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert_ne!(a.hash, b.hash);
    }

    #[test]
    fn v2_is_not_confusable_with_v1() {
        assert_ne!(
            content_hash_v2(b"m", b"a", b"s", &[]),
            content_hash(b"m", b"a", b"s")
        );
    }

    #[test]
    fn declaring_servers_alone_moves_to_the_v2_hash() {
        let dir =
            std::env::temp_dir().join(format!("conduit-plugin-servers-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("manifest.json"),
            r#"{"id":"hello","name":"H","version":"1.0.0","minAppVersion":"0.1.0","runtime":"app","apiVersion":1,"contributes":{"mcpServers":{"api":{"command":"x"}}}}"#,
        )
        .unwrap();
        std::fs::write(dir.join("main.js"), "module.exports = {}").unwrap();
        let b = read_bundle(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        let b = b.unwrap();
        assert!(b.skills.is_empty());
        assert_eq!(
            b.hash,
            content_hash_v2(&b.manifest_raw, b.source.as_bytes(), b"", &[])
        );
        assert_ne!(
            b.hash,
            content_hash(&b.manifest_raw, b.source.as_bytes(), b"")
        );
    }

    #[test]
    fn a_delivered_server_name_is_at_most_forty_characters() {
        assert_eq!(crate::plugin_agent::MAX_SERVER_KEY_CHARS, 40);
        // "plugin-" + "hello" + "_" + name: a 27-character name gives 40.
        let fits = "a".repeat(27);
        let over = "a".repeat(28);
        assert_eq!(crate::plugin_agent::server_key("hello", &fits).len(), 40);
        let ok = manifest_json(
            "app",
            &format!(r#"{{"mcpServers":{{"{fits}":{{"command":"x"}}}}}}"#),
        );
        assert!(problems_of(&ok).is_empty(), "{:?}", problems_of(&ok));
        let bad = manifest_json(
            "app",
            &format!(r#"{{"mcpServers":{{"{over}":{{"command":"x"}}}}}}"#),
        );
        let p = problems_of(&bad);
        assert_eq!(p.len(), 1, "{p:?}");
        assert!(
            p[0].contains(&format!("plugin-hello_{over}"))
                && p[0].contains("41")
                && p[0].contains("40"),
            "{}",
            p[0]
        );
    }

    #[test]
    fn skill_order_and_names_matter() {
        let x = b"x".to_vec();
        let y = b"y".to_vec();
        let h = |v: Vec<(String, Vec<u8>)>| content_hash_v2(b"m", b"a", b"s", &v);
        let ab = h(vec![("a".into(), x.clone()), ("b".into(), y.clone())]);
        let ba = h(vec![("b".into(), y.clone()), ("a".into(), x.clone())]);
        let swapped = h(vec![("a".into(), y), ("b".into(), x)]);
        assert_ne!(ab, ba);
        assert_ne!(ab, swapped);
        assert_ne!(ba, swapped);
    }

    fn manifest_json(runtime: &str, contributes: &str) -> PluginManifest {
        let api = if runtime == "app" {
            r#","apiVersion":1"#
        } else {
            ""
        };
        parse_manifest(&format!(
            r#"{{"id":"hello","name":"H","version":"1.0.0","minAppVersion":"0.1.0","runtime":"{runtime}"{api},"contributes":{contributes}}}"#
        ))
        .unwrap()
    }

    fn problems_of(m: &PluginManifest) -> Vec<String> {
        validate_manifest(m, "hello", "0.50.0")
    }

    #[test]
    fn validation_cases() {
        let many: Vec<String> = (0..33).map(|i| format!("\"s{i}\"")).collect();
        let bad = [
            format!(r#"{{"skills":[{}]}}"#, many.join(",")),
            r#"{"skills":["Notes"]}"#.to_string(),
            r#"{"skills":["a","a"]}"#.to_string(),
            r#"{"mcpServers":{"a":{"command":"x"},"b":{"command":"x"},"c":{"command":"x"},"d":{"command":"x"},"e":{"command":"x"},"f":{"command":"x"},"g":{"command":"x"},"h":{"command":"x"},"i":{"command":"x"}}}"#.to_string(),
            r#"{"mcpServers":{"a":{"command":"x","url":"https://e.com"}}}"#.to_string(),
            r#"{"mcpServers":{"a":{}}}"#.to_string(),
            r#"{"mcpServers":{"a":{"url":"file:///x"}}}"#.to_string(),
            r#"{"mcpServers":{"a":{"command":"x","env":{"A=B":"1"}}}}"#.to_string(),
        ];
        for c in &bad {
            assert!(!problems_of(&manifest_json("app", c)).is_empty(), "{c}");
        }
        let w = problems_of(&manifest_json("worker", r#"{"skills":["a"]}"#));
        assert!(w.iter().any(|p| p.contains("only a full-access plugin")));
        let w = problems_of(&manifest_json(
            "worker",
            r#"{"mcpServers":{"a":{"command":"x"}}}"#,
        ));
        assert!(w.iter().any(|p| p.contains("only a full-access plugin")));
        let ok = manifest_json(
            "app",
            r#"{"skills":["notes"],"mcpServers":{"srv":{"command":"x","args":["1"],"env":{"A":"b"}}}}"#,
        );
        assert!(problems_of(&ok).is_empty(), "{:?}", problems_of(&ok));
    }

    #[test]
    fn a_missing_oversized_or_symlinked_skill_is_refused() {
        // missing
        let dir = skill_dir(&[("notes", "x")]);
        std::fs::remove_file(dir.join("skills/notes/SKILL.md")).unwrap();
        let e = read_bundle(&dir).err().unwrap();
        assert!(e.contains("notes"), "{e}");
        // oversized
        std::fs::write(
            dir.join("skills/notes/SKILL.md"),
            vec![b'a'; MAX_SKILL_BYTES as usize + 1],
        )
        .unwrap();
        let e = read_bundle(&dir).err().unwrap();
        assert!(e.contains("notes"), "{e}");
        // symlink
        // exactly the limit is accepted
        std::fs::write(
            dir.join("skills/notes/SKILL.md"),
            vec![b'a'; MAX_SKILL_BYTES as usize],
        )
        .unwrap();
        assert!(read_bundle(&dir).is_ok());
        #[cfg(unix)]
        {
            std::fs::remove_file(dir.join("skills/notes/SKILL.md")).unwrap();
            std::fs::write(dir.join("real.md"), "x").unwrap();
            std::os::unix::fs::symlink(dir.join("real.md"), dir.join("skills/notes/SKILL.md"))
                .unwrap();
            let e = read_bundle(&dir).err().unwrap();
            assert!(e.contains("notes"), "{e}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_skills_folder_is_refused() {
        let dir = skill_dir(&[("notes", "x")]);
        let outside =
            std::env::temp_dir().join(format!("conduit-outside-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(outside.join("notes")).unwrap();
        std::fs::write(outside.join("notes/SKILL.md"), "secret").unwrap();
        // symlinked skills/<name>
        std::fs::remove_dir_all(dir.join("skills/notes")).unwrap();
        std::os::unix::fs::symlink(outside.join("notes"), dir.join("skills/notes")).unwrap();
        let e1 = read_bundle(&dir).err();
        // symlinked skills
        std::fs::remove_dir_all(dir.join("skills")).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("skills")).unwrap();
        let e2 = read_bundle(&dir).err();
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&outside);
        assert!(e1.is_some_and(|e| e.contains("notes")));
        assert!(e2.is_some_and(|e| e.contains("notes")));
    }

    fn files_dir(extra: &str, files: &[(&str, &[u8])]) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("conduit-plugin-files-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("manifest.json"),
            format!(
                r#"{{"id":"hello","name":"H","version":"1.0.0","minAppVersion":"0.1.0","runtime":"app","apiVersion":1{extra}}}"#
            ),
        )
        .unwrap();
        std::fs::write(dir.join("main.js"), "module.exports = {}").unwrap();
        for (p, body) in files {
            let f = dir.join(p);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, body).unwrap();
        }
        dir
    }

    fn hash_of(extra: &str, files: &[(&str, &[u8])]) -> String {
        let d = files_dir(extra, files);
        let b = read_bundle(&d);
        let _ = std::fs::remove_dir_all(&d);
        b.unwrap().hash
    }

    #[test]
    fn no_files_keeps_the_earlier_hash() {
        let dir = files_dir("", &[]);
        let b = read_bundle(&dir).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            b.hash,
            content_hash(&b.manifest_raw, b.source.as_bytes(), b"")
        );
        // with skills
        let dir = skill_dir(&[("notes", "x")]);
        let b = read_bundle(&dir).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            b.hash,
            content_hash_v2(&b.manifest_raw, b.source.as_bytes(), b"", &b.skills)
        );
        // a service alone, and `files: []`, change nothing about which hash is used
        for extra in [r#","service":{"command":"node"}"#, r#","files":[]"#] {
            let dir = files_dir(extra, &[]);
            let b = read_bundle(&dir).unwrap();
            let _ = std::fs::remove_dir_all(&dir);
            assert_eq!(
                b.hash,
                content_hash(&b.manifest_raw, b.source.as_bytes(), b""),
                "{extra}"
            );
        }
    }

    #[test]
    fn files_change_the_hash_and_an_edit_rename_or_reorder_moves_it() {
        let m = r#","files":["a.js","lib/b.js"]"#;
        let base = hash_of(m, &[("a.js", b"1"), ("lib/b.js", b"2")]);
        assert_eq!(base, hash_of(m, &[("a.js", b"1"), ("lib/b.js", b"2")]));
        assert_ne!(base, hash_of(m, &[("a.js", b"1"), ("lib/b.js", b"3")]));
        assert_ne!(base, hash_of("", &[]));
        let reordered = r#","files":["lib/b.js","a.js"]"#;
        assert_ne!(
            base,
            hash_of(reordered, &[("a.js", b"1"), ("lib/b.js", b"2")])
        );
        let renamed = r#","files":["a.js","lib/c.js"]"#;
        assert_ne!(
            base,
            hash_of(renamed, &[("a.js", b"1"), ("lib/c.js", b"2")])
        );
        let (x, y) = (b"x".to_vec(), b"y".to_vec());
        let h = |f: Vec<(String, Vec<u8>)>| content_hash_v3(b"m", b"j", b"", &[], &f);
        let ab = h(vec![("a".into(), x.clone()), ("b".into(), y.clone())]);
        assert_ne!(
            ab,
            h(vec![("b".into(), y.clone()), ("a".into(), x.clone())])
        );
        assert_ne!(
            ab,
            h(vec![("a".into(), x.clone()), ("c".into(), y.clone())])
        );
        assert_ne!(ab, h(vec![("a".into(), y), ("b".into(), x)]));
    }

    #[test]
    fn files_and_service_validation_cases() {
        let with = |extra: &str| {
            parse_manifest(&format!(
                r#"{{"id":"hello","name":"H","version":"1.0.0","minAppVersion":"0.1.0","runtime":"app","apiVersion":1{extra}}}"#
            ))
            .unwrap()
        };
        let many: Vec<String> = (0..65).map(|i| format!("\"f{i}\"")).collect();
        for bad in [
            format!(r#","files":[{}]"#, many.join(",")),
            r#","files":["a","a"]"#.to_string(),
            r#","files":["A.js","a.js"]"#.to_string(),
            r#","files":["../a"]"#.to_string(),
            r#","files":["a."]"#.to_string(),
            r#","files":["Data.JSON"]"#.to_string(),
            r#","files":[".conduit-source.json"]"#.to_string(),
            r#","files":["MANIFEST.json"]"#.to_string(),
            r#","service":{"command":"a b"}"#.to_string(),
            r#","service":{"command":"/usr/bin/node"}"#.to_string(),
            r#","service":{"command":"./run.js"}"#.to_string(),
            r#","service":{"command":"-x"}"#.to_string(),
            r#","service":{"command":""}"#.to_string(),
            r#","service":{"command":"${pluginDir}"}"#.to_string(),
            r#","service":{"command":"${pluginDir}/run.js"}"#.to_string(),
            r#","service":{"command":"node","env":{"A=B":"1"}}"#.to_string(),
        ] {
            assert!(!problems_of(&with(&bad)).is_empty(), "{bad}");
        }
        let p = problems_of(&with(r#","files":["data.json"]"#));
        assert!(
            p.contains(&"\"data.json\" cannot be listed in \"files\"".to_string()),
            "{p:?}"
        );
        // stage 4 servers: the command rule applies
        for c in ["/usr/bin/node", "./server.js", "-x", ".."] {
            let m = manifest_json(
                "app",
                &format!(r#"{{"mcpServers":{{"srv":{{"command":"{c}"}}}}}}"#),
            );
            assert!(!problems_of(&m).is_empty(), "{c}");
        }
        let mut m = manifest_json(
            "app",
            r#"{"mcpServers":{"srv":{"command":"node","args":["${pluginDir}/server.js"]}}}"#,
        );
        assert!(problems_of(&m).iter().any(|p| p.contains("MCP server srv")));
        m.files = vec!["server.js".into()];
        assert!(problems_of(&m).is_empty(), "{:?}", problems_of(&m));
        let w = parse_manifest(
            r#"{"id":"hello","name":"H","version":"1.0.0","minAppVersion":"0.1.0","files":["a"]}"#,
        )
        .unwrap();
        assert!(problems_of(&w)
            .iter()
            .any(|p| p.contains("only a full-access plugin can list files or run a service")));
        let ok = with(
            r#","files":["run.js"],"service":{"command":"node","args":["${pluginDir}/run.js"],"env":{"A":"b"}}"#,
        );
        assert!(problems_of(&ok).is_empty(), "{:?}", problems_of(&ok));
        let ok2 = with(r#","files":["run.sh"],"service":{"command":"${pluginDir}/run.sh"}"#);
        assert!(problems_of(&ok2).is_empty(), "{:?}", problems_of(&ok2));
    }

    #[test]
    fn a_missing_oversized_symlinked_or_over_total_file_is_refused() {
        use crate::plugin_files::{MAX_FILES_TOTAL_BYTES, MAX_FILE_BYTES};
        let dir = files_dir(r#","files":["a.js"]"#, &[]);
        let e = read_bundle(&dir).err().unwrap();
        assert!(e.contains("a.js"), "{e}");
        std::fs::write(dir.join("a.js"), vec![b'a'; MAX_FILE_BYTES as usize + 1]).unwrap();
        assert!(read_bundle(&dir).err().unwrap().contains("a.js"));
        std::fs::write(dir.join("a.js"), vec![b'a'; MAX_FILE_BYTES as usize]).unwrap();
        assert!(read_bundle(&dir).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
        // a file that is a directory
        let dir = files_dir(r#","files":["a.js"]"#, &[]);
        std::fs::create_dir_all(dir.join("a.js")).unwrap();
        assert!(read_bundle(&dir).err().unwrap().contains("a.js"));
        let _ = std::fs::remove_dir_all(&dir);
        // over the total: five files of about 3.5 MiB (each under the per-file cap)
        let names = ["a", "b", "c", "d", "e"];
        let list: Vec<String> = names.iter().map(|n| format!("\"{n}\"")).collect();
        let big = (7 * 1024 * 1024 / 2) as usize;
        assert!((big as u64) < MAX_FILE_BYTES && 5 * big as u64 > MAX_FILES_TOTAL_BYTES);
        let dir = files_dir(&format!(r#","files":[{}]"#, list.join(",")), &[]);
        for n in names {
            std::fs::write(dir.join(n), vec![b'a'; big]).unwrap();
        }
        let e = read_bundle(&dir).err().unwrap();
        assert!(e.contains("together"), "{e}");
        let _ = std::fs::remove_dir_all(&dir);
        #[cfg(unix)]
        {
            let dir = files_dir(r#","files":["lib/b.js"]"#, &[]);
            let outside =
                std::env::temp_dir().join(format!("conduit-outside-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&outside).unwrap();
            std::fs::write(outside.join("b.js"), "secret").unwrap();
            // a symlinked PARENT directory
            std::os::unix::fs::symlink(&outside, dir.join("lib")).unwrap();
            let e1 = read_bundle(&dir).err();
            // a symlinked file
            std::fs::remove_file(dir.join("lib")).unwrap();
            std::fs::create_dir_all(dir.join("lib")).unwrap();
            std::os::unix::fs::symlink(outside.join("b.js"), dir.join("lib/b.js")).unwrap();
            let e2 = read_bundle(&dir).err();
            let _ = std::fs::remove_dir_all(&dir);
            let _ = std::fs::remove_dir_all(&outside);
            assert!(e1.is_some_and(|e| e.contains("b.js")));
            assert!(e2.is_some_and(|e| e.contains("b.js")));
        }
    }

    #[test]
    fn parses_camelcase_min_app_version() {
        let m = good();
        assert_eq!(m.min_app_version, "0.14.0");
        assert_eq!(m.main, "main.js"); // default applied
    }

    #[test]
    fn valid_manifest_has_no_problems() {
        assert!(validate_manifest(&good(), "com.acme.logger", "0.14.0").is_empty());
    }

    #[test]
    fn id_must_match_folder() {
        let p = validate_manifest(&good(), "com.acme.OTHER", "0.14.0");
        assert!(p.iter().any(|s| s.contains("folder")));
    }

    #[test]
    fn rejects_bad_id() {
        assert!(!is_valid_id("Com.Acme")); // uppercase
        assert!(!is_valid_id("-lead"));
        assert!(is_valid_id("com..acme")); // still matches charset; ok to allow — only charset checked
        assert!(is_valid_id("com.acme.logger"));
    }

    #[test]
    fn rejects_unknown_permission() {
        let mut m = good();
        m.permissions = vec!["hooks:session".into(), "read:everything".into()];
        let p = validate_manifest(&m, "com.acme.logger", "0.14.0");
        assert!(p.iter().any(|s| s.contains("read:everything")));
    }

    #[test]
    fn rejects_hook_without_permission() {
        let mut m = good();
        m.permissions = vec![]; // declares a hook but not hooks:session
        m.contributes.hooks = vec!["session.start".into()];
        let p = validate_manifest(&m, "com.acme.logger", "0.14.0");
        assert!(p.iter().any(|s| s.contains("session.start")));
    }

    #[test]
    fn rejects_incompatible_app_version() {
        let p = validate_manifest(&good(), "com.acme.logger", "0.13.0");
        assert!(p
            .iter()
            .any(|s| s.contains("minAppVersion") || s.contains("0.14.0")));
    }

    #[test]
    fn version_satisfies_basic() {
        assert!(version_satisfies("0.14.0", "0.14.0"));
        assert!(version_satisfies("0.15.2", "0.14.0"));
        assert!(!version_satisfies("0.13.9", "0.14.0"));
        assert!(version_satisfies("dev", "0.14.0")); // non-semver dev build passes
    }

    #[test]
    fn descriptor_problems_block_enable_semantics() {
        let m =
            parse_manifest(r#"{"id":"x","name":"x","version":"1.0.0","minAppVersion":"9.9.9"}"#)
                .unwrap();
        let problems = validate_manifest(&m, "x", "0.14.0");
        assert!(!problems.is_empty()); // future-version requirement blocks it
    }

    #[test]
    fn the_descriptor_shows_the_manifest_whose_bytes_were_hashed() {
        let dir = std::env::temp_dir()
            .join(format!("conduit-plugins-desc-{}", uuid::Uuid::new_v4()))
            .join("hello");
        std::fs::create_dir_all(&dir).unwrap();
        let on_disk = r#"{"id":"hello","name":"A","version":"1.0.0","minAppVersion":"0.1.0","runtime":"app","apiVersion":1}"#;
        std::fs::write(dir.join("manifest.json"), on_disk).unwrap();
        std::fs::write(dir.join("main.js"), "x").unwrap();
        // The bundle hashed other manifest bytes (the file changed between two reads).
        let hashed = r#"{"id":"hello","name":"B","version":"2.0.0","minAppVersion":"0.1.0","runtime":"app","apiVersion":1}"#;
        let bundle = Bundle {
            files: Vec::new(),
            skills: Vec::new(),
            manifest_raw: hashed.as_bytes().to_vec(),
            source: "x".into(),
            styles: String::new(),
            hash: "abc123".into(),
        };
        let d = descriptor_from(&dir, &[], Ok(bundle)).unwrap();
        let m = d.manifest.unwrap();
        assert_eq!((m.name.as_str(), m.version.as_str()), ("B", "2.0.0"));
        assert_eq!(d.content_hash, "abc123");
        // A bundle that does not read: the file's manifest, and no hash to approve.
        let d = descriptor_from(&dir, &[], Err("no".into())).unwrap();
        assert_eq!(d.manifest.unwrap().name, "A");
        assert_eq!(d.content_hash, "");
        // The real reader agrees with the file when nothing moves.
        let d = read_descriptor(&dir, &[]).unwrap();
        assert_eq!(d.manifest.unwrap().name, "A");
        assert!(!d.content_hash.is_empty());
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }
}
