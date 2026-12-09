//! The approved skills of a full-access plugin, written as a generated Claude plugin
//! under `<dataDir>/plugin-agent/<id>/<bundle hash>/`. The folder is named for the hash of
//! the bundle whose bytes it holds (content-addressed), and a folder that exists is never
//! changed: a session is handed the folder for the hash `may_run` just accepted, so it can
//! only read the skills that hash covers. Only bytes that were hashed are written, never a
//! re-read of the plugin folder. Skill text is never logged.

use crate::plugins::{
    is_app_runtime, is_valid_id, parse_manifest, read_bundle, validate_manifest,
    McpServerContribution, PluginManifest, PluginRecord,
};
use crate::store::Store;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The longest delivered server name (`server_key`) a manifest may produce. Claude joins
/// it into `mcp__<server>__<tool>`, which must stay at most 64 characters.
pub const MAX_SERVER_KEY_CHARS: usize = 40;

fn base_dir() -> PathBuf {
    crate::store::data_dir().join("plugin-agent")
}

/// A bundle hash as a folder name: 1 to 128 lowercase hex digits, nothing else.
fn is_hash(h: &str) -> bool {
    !h.is_empty()
        && h.len() <= 128
        && h.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `<base>/<id>/<hash>`, for a valid id and a hex hash only.
fn snapshot_dir_in(base: &Path, id: &str, hash: &str) -> Result<PathBuf, String> {
    if !is_valid_id(id) {
        return Err("invalid plugin id".into());
    }
    if !is_hash(hash) {
        return Err("invalid bundle hash".into());
    }
    Ok(base.join(id).join(hash))
}

/// One approved, enabled app plugin as a session sees it.
#[derive(Debug, Clone, PartialEq)]
pub struct Contributor {
    pub id: String,
    /// The snapshot of THIS bundle's skills (`<id>/<its hash>`), when it has skills and
    /// the folder exists. Never the live plugin folder.
    pub snapshot: Option<PathBuf>,
    pub servers: BTreeMap<String, McpServerContribution>,
    /// The plugin's live folder, for `${pluginDir}` in a stdio server. Never logged.
    pub dir: PathBuf,
}

/// Every plugin that passes `may_run` right now (none in a no-plugins launch).
/// Reads the plugins folder; a plugin that cannot be read contributes nothing.
pub fn contributors(store: &Store) -> Vec<Contributor> {
    let records = store.list_plugins();
    if !records.iter().any(|r| r.enabled) {
        return Vec::new();
    }
    contributors_in(
        &base_dir(),
        &crate::plugins::plugins_dir(),
        &records,
        crate::plugin_app::safe_mode(),
    )
}

/// `contributors` over an explicit snapshot base, folder and records. Only enabled
/// records are looked at; a folder whose manifest is not an app plugin is not read
/// further. The servers come from the very manifest bytes whose hash `may_run` checks,
/// and the snapshot is the one for that hash, written from those bytes if it is missing.
fn contributors_in(
    base: &Path,
    plugins_dir: &Path,
    records: &[PluginRecord],
    safe_mode: bool,
) -> Vec<Contributor> {
    if safe_mode {
        return Vec::new();
    }
    let version = env!("CARGO_PKG_VERSION");
    records
        .iter()
        .filter(|r| r.enabled && is_valid_id(&r.id))
        .filter_map(|rec| {
            let dir = plugins_dir.join(&rec.id);
            // Cheap first look: a worker plugin's main is never read here.
            let quick = std::fs::read_to_string(dir.join("manifest.json")).ok()?;
            if !is_app_runtime(&parse_manifest(&quick).ok()?) {
                return None;
            }
            let bundle = read_bundle(&dir).ok()?;
            let m = parse_manifest(std::str::from_utf8(&bundle.manifest_raw).ok()?).ok()?;
            let problems = validate_manifest(&m, &rec.id, version);
            crate::plugin_app::may_run(&m, &problems, Some(rec), &bundle.hash).ok()?;
            let snapshot = if bundle.skills.is_empty() {
                None
            } else {
                let _g = lock();
                match ensure_snapshot_in(base, &rec.id, &bundle.hash, &m, &bundle.skills) {
                    Ok(d) => Some(d),
                    Err(e) => {
                        crate::diag::warn(
                            "plugins",
                            format!("could not write the skills snapshot of {}: {e}", rec.id),
                        );
                        None
                    }
                }
            };
            Some(Contributor {
                id: rec.id.clone(),
                snapshot,
                servers: m.contributes.mcp_servers,
                dir: std::path::absolute(&dir).unwrap_or(dir),
            })
        })
        .collect()
}

/// A value kept for a short time, dropped at once by `invalidate`. A value computed
/// while an invalidation happened is returned but not kept.
struct Memo<T: Clone> {
    slot: Mutex<MemoSlot<T>>,
}

struct MemoSlot<T> {
    generation: u64,
    value: Option<(Instant, T)>,
}

impl<T: Clone> Memo<T> {
    const fn new() -> Self {
        Memo {
            slot: Mutex::new(MemoSlot {
                generation: 0,
                value: None,
            }),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, MemoSlot<T>> {
        self.slot.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The kept value if it is younger than `ttl` at `now`, else `compute()` (run
    /// without the lock held, so a slow read never delays an `invalidate`).
    fn get_at(&self, now: Instant, ttl: Duration, compute: impl FnOnce() -> T) -> T {
        let generation = {
            let s = self.lock();
            if let Some((at, v)) = &s.value {
                if now.saturating_duration_since(*at) < ttl {
                    return v.clone();
                }
            }
            s.generation
        };
        let v = compute();
        let mut s = self.lock();
        if s.generation == generation {
            s.value = Some((now, v.clone()));
        }
        v
    }

    fn invalidate(&self) {
        let mut s = self.lock();
        s.generation += 1;
        s.value = None;
    }
}

/// How long `contributors_cached` keeps an answer.
const CONTRIBUTORS_TTL: Duration = Duration::from_secs(2);
static CONTRIBUTORS: Memo<Vec<Contributor>> = Memo::new();

/// `contributors`, kept for `CONTRIBUTORS_TTL`: the answer reads every enabled app
/// plugin's bundle, and both a session's spawn and every plugin-tools request ask.
/// Anything that changes which plugins may run calls `invalidate` first.
pub fn contributors_cached(store: &Store) -> Vec<Contributor> {
    CONTRIBUTORS.get_at(Instant::now(), CONTRIBUTORS_TTL, || contributors(store))
}

/// Drop the kept answer, so a plugin turned off, approved, removed or switched in or out
/// of developer mode counts at once, not after `CONTRIBUTORS_TTL`.
pub fn invalidate() {
    CONTRIBUTORS.invalidate();
}

/// PURE. `plugin-<id with '.' as '_'>_<name>`. `_` is in neither the id grammar nor
/// the server-name grammar, so the last `_` splits id from name and two plugins can
/// never share a key; the `plugin-` prefix keeps it off every Conduit server name.
pub fn server_key(plugin_id: &str, name: &str) -> String {
    format!("plugin-{}_{name}", plugin_id.replace('.', "_"))
}

/// PURE. Every `${pluginDir}` in `s` replaced by `dir`, verbatim.
pub fn expand_plugin_dir(s: &str, dir: &Path) -> String {
    s.replace("${pluginDir}", &dir.to_string_lossy())
}

/// PURE. The `{"mcpServers": {...}}` block for a session, or None when there is
/// nothing to add. A private session and one with its own MCP allowlist get none.
/// The environment variable holding a plugin's folder, for its stdio servers and its
/// service alike.
pub const PLUGIN_DIR_ENV: &str = "CONDUIT_PLUGIN_DIR";

pub fn mcp_block(contributors: &[Contributor], private: bool, strict: bool) -> Option<String> {
    if private || strict {
        return None;
    }
    let mut servers = serde_json::Map::new();
    for c in contributors {
        for (name, s) in &c.servers {
            let key = server_key(&c.id, name);
            // An id with `..` (valid) would give `__`, which Claude reads as the
            // separator in `mcp__<server>__<tool>`: such a plugin offers no servers.
            if key.contains("__") {
                crate::diag::warn_once(
                    &format!("plugin-server-key:{key}"),
                    "plugins",
                    format!(
                        "{}: MCP server {name} skipped, its name would contain \"__\"",
                        c.id
                    ),
                );
                continue;
            }
            let v = if s.command.is_empty() {
                serde_json::json!({ "type": "http", "url": s.url })
            } else {
                let x = |v: &str| expand_plugin_dir(v, &c.dir);
                let mut o = serde_json::Map::new();
                o.insert("command".into(), x(&s.command).into());
                if !s.args.is_empty() {
                    let args: Vec<String> = s.args.iter().map(|a| x(a)).collect();
                    o.insert("args".into(), serde_json::json!(args));
                }
                // The folder reaches a server through its environment (a value of
                // `${pluginDir}` alone is refused by validation), unless the manifest
                // set that name itself.
                let mut env: BTreeMap<String, String> =
                    s.env.iter().map(|(k, v)| (k.clone(), x(v))).collect();
                env.entry(PLUGIN_DIR_ENV.to_string())
                    .or_insert_with(|| c.dir.to_string_lossy().into_owned());
                o.insert("env".into(), serde_json::json!(env));
                serde_json::Value::Object(o)
            };
            let fresh = servers.insert(key, v).is_none();
            debug_assert!(fresh, "two plugin servers share a key");
        }
    }
    if servers.is_empty() {
        return None;
    }
    Some(serde_json::json!({ "mcpServers": servers }).to_string())
}

/// What `pty_spawn` knows about a session when it decides what the app plugins give it.
pub struct SpawnInput<'a> {
    /// Empty unless the session is a real Claude session or a Command Code one whose
    /// worktree `.mcp.json` is written (`pty_spawn` reads plugins only then).
    pub contributors: &'a [Contributor],
    /// `silo || local_only`.
    pub private: bool,
    /// The session has its own MCP server list.
    pub strict: bool,
    pub is_claude: bool,
    pub command_code_gets_block: bool,
    /// `app_control::caller_for` admits the session.
    pub is_caller: bool,
    /// `plugin_mcp::port()`: 0 while the tools server is not up.
    pub tools_port: u16,
    pub session_id: &'a str,
}

/// What a session gets from the app plugins.
#[derive(Debug, Default, PartialEq)]
pub struct SpawnPlugins {
    /// Extra `--plugin-dir`s: the skill snapshots (Claude only).
    pub plugin_dirs: Vec<String>,
    /// The MCP block to merge: the plugins' servers and, when allowed, the tools server.
    pub mcp_block: Option<String>,
}

/// PURE. The spawn's plugin decision. Claude gets skills, and servers plus the tools
/// server unless private or strict; Command Code gets the servers and the tools server
/// under the same rules, never skills. The tools server needs some plugin contributing,
/// a session `app_control` admits, and a running server.
pub fn spawn_plugins(i: &SpawnInput) -> SpawnPlugins {
    if !(i.is_claude || i.command_code_gets_block) {
        return SpawnPlugins::default();
    }
    let servers = mcp_block(i.contributors, i.private, i.strict);
    let tools =
        (!i.contributors.is_empty() && !i.private && !i.strict && i.is_caller && i.tools_port != 0)
            .then(|| crate::plugin_mcp::config_json(i.tools_port, i.session_id));
    let mcp_block = match (servers, tools) {
        (Some(servers), Some(tools)) => Some(crate::agent::add_mcp_block(Some(&servers), &tools)),
        (servers, tools) => servers.or(tools),
    };
    let plugin_dirs = if i.is_claude {
        i.contributors
            .iter()
            .filter_map(|c| c.snapshot.as_ref())
            .map(|d| d.to_string_lossy().into_owned())
            .collect()
    } else {
        Vec::new()
    };
    SpawnPlugins {
        plugin_dirs,
        mcp_block,
    }
}

/// Every write or removal of a snapshot in this process goes through this lock.
static SNAPSHOT_LOCK: Mutex<()> = Mutex::new(());

fn lock() -> std::sync::MutexGuard<'static, ()> {
    SNAPSHOT_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// Approval: the snapshot for the approved `hash`, then the plugin's older hash folders
/// past `KEEP_OLD_SNAPSHOTS` removed (best effort: a folder a session holds open on Windows
/// may stay). With no skills the plugin's whole snapshot folder goes.
pub fn approve_snapshot(
    id: &str,
    hash: &str,
    m: &PluginManifest,
    skills: &[(String, Vec<u8>)],
) -> Result<(), String> {
    let _g = lock();
    approve_snapshot_in(&base_dir(), id, hash, m, skills)
}

/// Developer mode: the snapshot for the live `hash`, if missing, then the same bound on
/// older hash folders as approval.
pub fn ensure_snapshot(
    id: &str,
    hash: &str,
    m: &PluginManifest,
    skills: &[(String, Vec<u8>)],
) -> Result<(), String> {
    if skills.is_empty() {
        return Ok(());
    }
    let _g = lock();
    let base = base_dir();
    ensure_snapshot_in(&base, id, hash, m, skills)?;
    remove_other_hashes(&base, id, hash);
    Ok(())
}

/// Uninstall: the plugin's whole `<id>/` folder, every hash in it.
pub fn remove_snapshot(id: &str) {
    let _g = lock();
    remove_snapshot_in(&base_dir(), id);
}

fn remove_snapshot_in(base: &Path, id: &str) {
    if is_valid_id(id) {
        let _ = std::fs::remove_dir_all(base.join(id));
    }
}

fn approve_snapshot_in(
    base: &Path,
    id: &str,
    hash: &str,
    m: &PluginManifest,
    skills: &[(String, Vec<u8>)],
) -> Result<(), String> {
    snapshot_dir_in(base, id, hash)?;
    if skills.is_empty() {
        remove_snapshot_in(base, id);
        return Ok(());
    }
    ensure_snapshot_in(base, id, hash, m, skills)?;
    remove_other_hashes(base, id, hash);
    Ok(())
}

/// How many hash folders besides the current one a plugin keeps. A session (which can
/// outlive an app restart in tmux) keeps the folder it was started with as its
/// `--plugin-dir` and may read a skill's body later, so recent ones stay; the bound keeps
/// developer mode, which writes one folder per edit, from growing without end.
pub const KEEP_OLD_SNAPSHOTS: usize = 8;

/// PURE. Which of a plugin's folders (`(name, modified)`) to remove: hash-named folders
/// other than `current`, past the `KEEP_OLD_SNAPSHOTS` most recently modified. `current`
/// is always kept; a name that is not a hash (a staging leftover) is not counted here.
fn snapshots_to_remove(entries: &[(String, std::time::SystemTime)], current: &str) -> Vec<String> {
    let mut others: Vec<&(String, std::time::SystemTime)> = entries
        .iter()
        .filter(|(n, _)| n != current && is_hash(n))
        .collect();
    others.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    others
        .into_iter()
        .skip(KEEP_OLD_SNAPSHOTS)
        .map(|(n, _)| n.clone())
        .collect()
}

/// The hash folders of `<base>/<id>/` that `snapshots_to_remove` picks, removed; failures
/// ignored (Windows may hold one open). Callers hold the lock.
fn remove_other_hashes(base: &Path, id: &str, current: &str) {
    let dir = base.join(id);
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return;
    };
    let entries: Vec<(String, std::time::SystemTime)> = rd
        .flatten()
        .filter_map(|e| {
            let modified = e.metadata().and_then(|m| m.modified()).ok()?;
            Some((e.file_name().to_string_lossy().into_owned(), modified))
        })
        .collect();
    for name in snapshots_to_remove(&entries, current) {
        let _ = std::fs::remove_dir_all(dir.join(name));
    }
}

/// Remove the `.new-*` staging folders a crash left in `parent`. Callers hold the lock,
/// so no staging folder of this process is in use.
fn sweep_staging(parent: &Path) {
    if let Ok(rd) = std::fs::read_dir(parent) {
        for e in rd.flatten() {
            if e.file_name().to_string_lossy().starts_with(".new-") {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
}

/// The snapshot folder for `hash`, written from `skills` if it does not exist. It is
/// built in a uniquely named staging sibling and renamed into place only while the
/// target does not exist; an existing target is never renamed over or modified (two
/// writers of one hash write the same bytes, and the loser drops its staging folder).
/// Callers hold the lock.
fn ensure_snapshot_in(
    base: &Path,
    id: &str,
    hash: &str,
    m: &PluginManifest,
    skills: &[(String, Vec<u8>)],
) -> Result<PathBuf, String> {
    let target = snapshot_dir_in(base, id, hash)?;
    if target.is_dir() {
        return Ok(target);
    }
    let parent = base.join(id);
    std::fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    sweep_staging(&parent);
    let staging = parent.join(format!(".new-{}", uuid::Uuid::new_v4()));
    let build = || -> Result<(), String> {
        std::fs::create_dir_all(staging.join(".claude-plugin")).map_err(|e| e.to_string())?;
        let meta = serde_json::json!({
            "name": format!("conduit-plugin-{}", id.replace('.', "-")),
            "version": m.version,
            "description": m.description,
        });
        std::fs::write(
            staging.join(".claude-plugin").join("plugin.json"),
            serde_json::to_vec_pretty(&meta).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        for (name, bytes) in skills {
            let d = staging.join("skills").join(name);
            std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
            std::fs::write(d.join("SKILL.md"), bytes).map_err(|e| e.to_string())?;
        }
        Ok(())
    };
    if let Err(e) = build() {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(e);
    }
    if target.exists() {
        let _ = std::fs::remove_dir_all(&staging);
        return Ok(target);
    }
    if let Err(e) = std::fs::rename(&staging, &target) {
        let _ = std::fs::remove_dir_all(&staging);
        // Another writer of the same hash got there first: its bytes are these bytes.
        if target.is_dir() {
            return Ok(target);
        }
        return Err(e.to_string());
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> PluginManifest {
        crate::plugins::parse_manifest(
            r#"{"id":"hello","name":"H","version":"1.2.3","description":"d","minAppVersion":"0.1.0","runtime":"app","apiVersion":1}"#,
        )
        .unwrap()
    }

    fn base() -> PathBuf {
        std::env::temp_dir().join(format!("conduit-plugin-agent-{}", uuid::Uuid::new_v4()))
    }

    const H1: &str = "aaaa1111";
    const H2: &str = "bbbb2222";

    fn files(dir: &Path) -> Vec<String> {
        fn walk(d: &Path, root: &Path, out: &mut Vec<String>) {
            for e in std::fs::read_dir(d).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, root, out);
                } else {
                    out.push(
                        p.strip_prefix(root)
                            .unwrap()
                            .to_string_lossy()
                            .replace('\\', "/"),
                    );
                }
            }
        }
        let mut v = Vec::new();
        walk(dir, dir, &mut v);
        v.sort();
        v
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    #[test]
    fn snapshot_holds_exactly_the_approved_skills() {
        let b = base();
        let skills = vec![
            ("a".to_string(), b"AA".to_vec()),
            ("b".to_string(), b"BB".to_vec()),
        ];
        approve_snapshot_in(&b, "hello", H1, &manifest(), &skills).unwrap();
        let d = snapshot_dir_in(&b, "hello", H1).unwrap();
        assert_eq!(d, b.join("hello").join(H1));
        let meta: serde_json::Value =
            serde_json::from_slice(&std::fs::read(d.join(".claude-plugin/plugin.json")).unwrap())
                .unwrap();
        assert_eq!(meta["name"], "conduit-plugin-hello");
        assert_eq!(meta["version"], "1.2.3");
        assert_eq!(std::fs::read(d.join("skills/a/SKILL.md")).unwrap(), b"AA");
        assert_eq!(std::fs::read(d.join("skills/b/SKILL.md")).unwrap(), b"BB");
        assert_eq!(
            files(&d),
            vec![
                ".claude-plugin/plugin.json",
                "skills/a/SKILL.md",
                "skills/b/SKILL.md"
            ]
        );
        // no leftover staging directory
        approve_snapshot_in(&b, "hello", H1, &manifest(), &skills).unwrap();
        assert_eq!(names_in(&b.join("hello")), vec![H1]);
        // staging leftovers of a crashed run are swept, other plugins' are not
        std::fs::create_dir_all(b.join("hello").join(".new-x")).unwrap();
        std::fs::create_dir_all(b.join("hellox").join(".new-z")).unwrap();
        ensure_snapshot_in(&b, "hello", H2, &manifest(), &skills).unwrap();
        assert!(!b.join("hello").join(".new-x").exists());
        assert!(b.join("hellox").join(".new-z").exists());
        let _ = std::fs::remove_dir_all(&b);
    }

    #[test]
    fn a_dotted_id_names_the_generated_plugin_with_dashes() {
        let b = base();
        let skills = vec![("a".to_string(), b"A".to_vec())];
        approve_snapshot_in(&b, "com.acme.tools", H1, &manifest(), &skills).unwrap();
        let d = snapshot_dir_in(&b, "com.acme.tools", H1).unwrap();
        let meta: serde_json::Value =
            serde_json::from_slice(&std::fs::read(d.join(".claude-plugin/plugin.json")).unwrap())
                .unwrap();
        assert_eq!(meta["name"], "conduit-plugin-com-acme-tools");
        let _ = std::fs::remove_dir_all(&b);
    }

    #[test]
    fn an_existing_snapshot_is_never_modified() {
        let b = base();
        let a = ("a".to_string(), b"A".to_vec());
        ensure_snapshot_in(&b, "hello", H1, &manifest(), &[a]).unwrap();
        // Same hash, other bytes (cannot happen for a real hash): the folder stays as it was.
        let other = ("a".to_string(), b"OTHER".to_vec());
        let d = ensure_snapshot_in(&b, "hello", H1, &manifest(), &[other]).unwrap();
        assert_eq!(std::fs::read(d.join("skills/a/SKILL.md")).unwrap(), b"A");
        assert_eq!(names_in(&b.join("hello")), vec![H1]);
        let _ = std::fs::remove_dir_all(&b);
    }

    #[test]
    fn a_non_hex_hash_is_refused() {
        let b = base();
        let s = vec![("a".to_string(), b"A".to_vec())];
        for bad in [
            "",
            "../x",
            "ABCDEF",
            "abc/def",
            "g00d",
            "ab cd",
            &"a".repeat(129),
        ] {
            assert!(snapshot_dir_in(&b, "hello", bad).is_err(), "{bad:?}");
            assert!(ensure_snapshot_in(&b, "hello", bad, &manifest(), &s).is_err());
            assert!(approve_snapshot_in(&b, "hello", bad, &manifest(), &s).is_err());
        }
        assert!(snapshot_dir_in(&b, "../x", H1).is_err());
        assert!(!b.exists(), "nothing was written");
    }

    #[test]
    fn approval_sweeps_the_plugins_old_hashes_and_leaves_other_plugins_alone() {
        let b = base();
        let s = vec![("a".to_string(), b"A".to_vec())];
        // Nine older folders of "hello", written oldest first, and one of "other".
        let old: Vec<String> = (1..=9).map(|i| format!("{i:08x}")).collect();
        for h in &old {
            ensure_snapshot_in(&b, "hello", h, &manifest(), &s).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        ensure_snapshot_in(&b, "other", H1, &manifest(), &s).unwrap();
        approve_snapshot_in(&b, "hello", H2, &manifest(), &s).unwrap();
        let mut want: Vec<String> = old[1..].to_vec();
        want.push(H2.to_string());
        want.sort();
        assert_eq!(names_in(&b.join("hello")), want, "the oldest one went");
        assert_eq!(names_in(&b.join("other")), vec![H1]);
        // Uninstall takes every hash.
        remove_snapshot_in(&b, "hello");
        assert!(!b.join("hello").exists());
        assert!(b.join("other").join(H1).exists());
        let _ = std::fs::remove_dir_all(&b);
    }

    #[test]
    fn the_current_and_eight_newest_other_snapshots_are_kept() {
        use std::time::{Duration, SystemTime};
        let t0 = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        let at = |s: u64| t0 + Duration::from_secs(s);
        // The current folder is the OLDEST; eleven others, "a1" newest .. "a11" oldest.
        let mut entries = vec![("c0".to_string(), at(0))];
        for i in 1..=11u64 {
            entries.push((format!("a{i}"), at(100 - i)));
        }
        entries.push((".new-x".to_string(), at(0)));
        entries.push(("Not-hex".to_string(), at(0)));
        let mut gone = snapshots_to_remove(&entries, "c0");
        gone.sort();
        assert_eq!(gone, vec!["a10", "a11", "a9"]);
        assert_eq!(KEEP_OLD_SNAPSHOTS, 8);
        // With ten others, the 9th and 10th newest go.
        let ten: Vec<_> = entries
            .iter()
            .filter(|(n, _)| n != "a11")
            .cloned()
            .collect();
        let mut gone = snapshots_to_remove(&ten, "c0");
        gone.sort();
        assert_eq!(gone, vec!["a10", "a9"]);
        // Eight or fewer others: nothing goes.
        assert!(snapshots_to_remove(&entries[..9], "c0").is_empty());
    }

    #[test]
    fn no_skills_removes_the_snapshot() {
        let b = base();
        approve_snapshot_in(&b, "hello", H1, &manifest(), &[("a".into(), b"A".to_vec())]).unwrap();
        approve_snapshot_in(&b, "hello", H2, &manifest(), &[]).unwrap();
        assert!(!b.join("hello").exists());
        let _ = std::fs::remove_dir_all(&b);
    }

    fn stdio(command: &str, args: &[&str], env: &[(&str, &str)]) -> McpServerContribution {
        McpServerContribution {
            command: command.into(),
            args: args.iter().map(|s| s.to_string()).collect(),
            env: env
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            url: String::new(),
        }
    }

    fn http(url: &str) -> McpServerContribution {
        McpServerContribution {
            url: url.into(),
            ..Default::default()
        }
    }

    fn contributor(
        id: &str,
        has_skills: bool,
        servers: &[(&str, McpServerContribution)],
    ) -> Contributor {
        Contributor {
            id: id.into(),
            snapshot: has_skills.then(|| PathBuf::from(format!("/data/plugin-agent/{id}/{H1}"))),
            servers: servers
                .iter()
                .map(|(n, s)| (n.to_string(), s.clone()))
                .collect(),
            dir: PathBuf::from(format!("/plugins/{id}")),
        }
    }

    #[test]
    fn server_keys_are_namespaced() {
        assert_eq!(server_key("linear", "api"), "plugin-linear_api");
        assert_eq!(server_key("com.acme", "api"), "plugin-com_acme_api");
    }

    const CONDUIT_SERVERS: &[&str] = &[
        "conduit-app",
        "conduit-fleet",
        "conduit-root",
        "conduit-machines",
        "conduit-docs",
        "conduit-plugins",
    ];

    #[test]
    fn keys_never_hit_a_conduit_server_and_are_distinct() {
        let pairs = [
            ("a.b", "c"),
            ("a", "b-c"),
            ("a-b", "c"),
            ("conduit", "app"),
            ("conduit-app", "x"),
            ("com.acme.tools", "api-2"),
            ("x9", "0"),
            ("app", "fleet"),
        ];
        let mut seen = std::collections::BTreeSet::new();
        for (id, name) in pairs {
            assert!(crate::plugins::is_valid_id(id) && crate::plugins::is_mcp_server_name(name));
            let k = server_key(id, name);
            assert!(!CONDUIT_SERVERS.contains(&k.as_str()), "{k}");
            assert!(!k.contains("__") && !k.contains('.'), "{k}");
            assert!(seen.insert(k.clone()), "duplicate key {k}");
        }
    }

    #[test]
    fn private_and_strict_sessions_get_no_servers() {
        let cs = vec![contributor(
            "linear",
            false,
            &[("api", stdio("x", &[], &[]))],
        )];
        assert!(mcp_block(&cs, false, false).is_some());
        assert!(mcp_block(&cs, true, false).is_none());
        assert!(mcp_block(&cs, false, true).is_none());
        assert!(mcp_block(&cs, true, true).is_none());
    }

    #[test]
    fn the_block_has_both_shapes_and_no_empty_fields() {
        let cs = vec![
            contributor(
                "linear",
                true,
                &[
                    ("api", stdio("node", &["srv.js", "--x"], &[("TOKEN", "t")])),
                    ("bare", stdio("bin", &[], &[])),
                ],
            ),
            contributor("web", false, &[("remote", http("https://e.com/mcp"))]),
        ];
        let block = mcp_block(&cs, false, false).unwrap();
        let got: serde_json::Value = serde_json::from_str(&block).unwrap();
        let want = serde_json::json!({
            "mcpServers": {
                "plugin-linear_api": {
                    "command": "node",
                    "args": ["srv.js", "--x"],
                    "env": {"TOKEN": "t", "CONDUIT_PLUGIN_DIR": "/plugins/linear"}
                },
                "plugin-linear_bare": {
                    "command": "bin",
                    "env": {"CONDUIT_PLUGIN_DIR": "/plugins/linear"}
                },
                "plugin-web_remote": {"type": "http", "url": "https://e.com/mcp"}
            }
        });
        assert_eq!(got, want);
        // It merges like every other block.
        let merged = crate::agent::add_mcp_block(
            Some(r#"{"mcpServers":{"conduit-app":{"type":"http","url":"u"}}}"#),
            &block,
        );
        let merged: serde_json::Value = serde_json::from_str(&merged).unwrap();
        assert_eq!(merged["mcpServers"].as_object().unwrap().len(), 4);
    }

    #[test]
    fn a_stdio_server_is_told_its_folder_unless_it_names_the_variable_itself() {
        let cs = vec![contributor(
            "acme",
            false,
            &[
                ("a", stdio("node", &[], &[])),
                ("b", stdio("node", &[], &[("CONDUIT_PLUGIN_DIR", "mine")])),
            ],
        )];
        let v: serde_json::Value =
            serde_json::from_str(&mcp_block(&cs, false, false).unwrap()).unwrap();
        assert_eq!(
            v["mcpServers"]["plugin-acme_a"]["env"]["CONDUIT_PLUGIN_DIR"],
            "/plugins/acme"
        );
        assert_eq!(
            v["mcpServers"]["plugin-acme_b"]["env"]["CONDUIT_PLUGIN_DIR"],
            "mine"
        );
    }

    #[test]
    fn plugins_whose_old_keys_collided_both_keep_their_server() {
        let cs = vec![
            contributor("foo", false, &[("bar-x", stdio("first", &[], &[]))]),
            contributor("foo-bar", false, &[("x", stdio("second", &[], &[]))]),
        ];
        let v: serde_json::Value =
            serde_json::from_str(&mcp_block(&cs, false, false).unwrap()).unwrap();
        assert_eq!(v["mcpServers"]["plugin-foo_bar-x"]["command"], "first");
        assert_eq!(v["mcpServers"]["plugin-foo-bar_x"]["command"], "second");
        assert_eq!(v["mcpServers"].as_object().unwrap().len(), 2);
    }

    #[test]
    fn an_id_with_a_double_dot_offers_no_servers() {
        let cs = vec![contributor("a..b", false, &[("s", stdio("x", &[], &[]))])];
        assert!(mcp_block(&cs, false, false).is_none());
    }

    #[test]
    fn plugin_dir_is_expanded() {
        let d = Path::new("/Users/me/My Plugins/acme");
        assert_eq!(expand_plugin_dir("node", d), "node");
        assert_eq!(
            expand_plugin_dir("${pluginDir}/srv.js", d),
            "/Users/me/My Plugins/acme/srv.js"
        );
        assert_eq!(
            expand_plugin_dir("${pluginDir}:${pluginDir}", d),
            "/Users/me/My Plugins/acme:/Users/me/My Plugins/acme"
        );
    }

    #[test]
    fn a_stdio_server_names_its_own_folder_but_a_url_is_left_alone() {
        let cs = vec![contributor(
            "acme",
            false,
            &[
                (
                    "local",
                    stdio(
                        "${pluginDir}/bin/srv",
                        &["--root", "${pluginDir}"],
                        &[("HOME_OF", "${pluginDir}/data")],
                    ),
                ),
                ("remote", http("https://e.com/${pluginDir}")),
            ],
        )];
        let v: serde_json::Value =
            serde_json::from_str(&mcp_block(&cs, false, false).unwrap()).unwrap();
        let l = &v["mcpServers"]["plugin-acme_local"];
        assert_eq!(l["command"], "/plugins/acme/bin/srv");
        assert_eq!(l["args"], serde_json::json!(["--root", "/plugins/acme"]));
        assert_eq!(l["env"]["HOME_OF"], "/plugins/acme/data");
        assert_eq!(
            v["mcpServers"]["plugin-acme_remote"]["url"],
            "https://e.com/${pluginDir}"
        );
    }

    #[test]
    fn no_servers_is_none() {
        let cs = vec![contributor("a", true, &[]), contributor("b", true, &[])];
        assert!(mcp_block(&cs, false, false).is_none());
        assert!(mcp_block(&[], false, false).is_none());
    }

    // ---- the spawn decision ----

    fn input<'a>(cs: &'a [Contributor]) -> SpawnInput<'a> {
        SpawnInput {
            contributors: cs,
            private: false,
            strict: false,
            is_claude: true,
            command_code_gets_block: false,
            is_caller: true,
            tools_port: 8580,
            session_id: "s1",
        }
    }

    fn server_names(block: &Option<String>) -> Vec<String> {
        let Some(b) = block else { return Vec::new() };
        let v: serde_json::Value = serde_json::from_str(b).unwrap();
        v["mcpServers"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect()
    }

    fn both() -> Vec<Contributor> {
        vec![contributor("acme", true, &[("api", stdio("x", &[], &[]))])]
    }

    #[test]
    fn spawn_with_no_plugins_adds_nothing() {
        assert_eq!(spawn_plugins(&input(&[])), SpawnPlugins::default());
    }

    #[test]
    fn spawn_gives_a_claude_session_skills_servers_and_tools() {
        let cs = both();
        let got = spawn_plugins(&input(&cs));
        assert_eq!(
            got.plugin_dirs,
            vec![format!("/data/plugin-agent/acme/{H1}")]
        );
        assert_eq!(
            server_names(&got.mcp_block),
            vec!["conduit-plugins", "plugin-acme_api"]
        );
    }

    #[test]
    fn spawn_private_or_strict_gets_skills_only() {
        let cs = both();
        for (private, strict) in [(true, false), (false, true), (true, true)] {
            let got = spawn_plugins(&SpawnInput {
                private,
                strict,
                ..input(&cs)
            });
            assert_eq!(got.plugin_dirs.len(), 1);
            assert_eq!(got.mcp_block, None);
        }
    }

    #[test]
    fn spawn_without_a_tools_server_gives_servers_only() {
        let cs = both();
        let got = spawn_plugins(&SpawnInput {
            tools_port: 0,
            ..input(&cs)
        });
        assert_eq!(server_names(&got.mcp_block), vec!["plugin-acme_api"]);
    }

    #[test]
    fn spawn_gives_command_code_servers_and_no_skills() {
        let cs = both();
        let got = spawn_plugins(&SpawnInput {
            is_claude: false,
            command_code_gets_block: true,
            ..input(&cs)
        });
        assert!(got.plugin_dirs.is_empty());
        assert_eq!(
            server_names(&got.mcp_block),
            vec!["conduit-plugins", "plugin-acme_api"]
        );
        // Neither Claude nor a Command Code session with a block: nothing.
        let got = spawn_plugins(&SpawnInput {
            is_claude: false,
            ..input(&cs)
        });
        assert_eq!(got, SpawnPlugins::default());
    }

    #[test]
    fn spawn_gives_a_non_caller_no_tools_server() {
        let cs = both();
        let got = spawn_plugins(&SpawnInput {
            is_caller: false,
            ..input(&cs)
        });
        assert_eq!(server_names(&got.mcp_block), vec!["plugin-acme_api"]);
        // A contributor with only skills: no servers, and the tools server only for a caller.
        let skills_only = vec![contributor("acme", true, &[])];
        let got = spawn_plugins(&SpawnInput {
            is_caller: false,
            ..input(&skills_only)
        });
        assert_eq!(got.mcp_block, None);
        let got = spawn_plugins(&input(&skills_only));
        assert_eq!(server_names(&got.mcp_block), vec!["conduit-plugins"]);
    }

    // ---- the memo ----

    #[test]
    fn the_memo_keeps_an_answer_until_its_time_or_an_invalidate() {
        let memo: Memo<u32> = Memo::new();
        let ttl = Duration::from_secs(2);
        let reads = std::cell::Cell::new(0u32);
        let read = || {
            reads.set(reads.get() + 1);
            reads.get()
        };
        let t0 = Instant::now();
        assert_eq!(memo.get_at(t0, ttl, read), 1);
        assert_eq!(memo.get_at(t0 + Duration::from_secs(1), ttl, read), 1);
        memo.invalidate();
        assert_eq!(memo.get_at(t0 + Duration::from_secs(1), ttl, read), 2);
        assert_eq!(memo.get_at(t0 + Duration::from_secs(4), ttl, read), 3);
        // An invalidate during a read: that read's answer is not kept.
        let v = memo.get_at(t0 + Duration::from_secs(9), ttl, || {
            memo.invalidate();
            read()
        });
        assert_eq!(v, 4);
        assert_eq!(memo.get_at(t0 + Duration::from_secs(9), ttl, read), 5);
        assert_eq!(reads.get(), 5);
    }

    // ---- contributors over real folders ----

    fn write_plugin(plugins: &Path, id: &str, runtime: &str, contributes: &str) {
        let dir = plugins.join(id);
        std::fs::create_dir_all(&dir).unwrap();
        let api = if runtime == "app" {
            r#","apiVersion":1"#
        } else {
            ""
        };
        std::fs::write(
            dir.join("manifest.json"),
            format!(
                r#"{{"id":"{id}","name":"N","version":"1.0.0","minAppVersion":"0.1.0","runtime":"{runtime}"{api},"contributes":{contributes}}}"#
            ),
        )
        .unwrap();
        std::fs::write(dir.join("main.js"), "module.exports = {}").unwrap();
    }

    fn approved(plugins: &Path, id: &str) -> crate::plugins::PluginRecord {
        crate::plugins::PluginRecord {
            id: id.into(),
            enabled: true,
            consented_hash: crate::plugins::read_bundle(&plugins.join(id)).unwrap().hash,
            ..Default::default()
        }
    }

    #[test]
    fn a_disabled_edited_or_worker_plugin_is_not_a_contributor() {
        let plugins = base();
        let snaps = base();
        let srv = r#"{"mcpServers":{"api":{"command":"x"}}}"#;
        write_plugin(&plugins, "good", "app", srv);
        write_plugin(&plugins, "off", "app", srv);
        write_plugin(&plugins, "edited", "app", srv);
        write_plugin(&plugins, "worker", "worker", "{}");
        let good = approved(&plugins, "good");
        let mut off = approved(&plugins, "off");
        off.enabled = false;
        let edited = approved(&plugins, "edited");
        std::fs::write(plugins.join("edited").join("main.js"), "changed").unwrap();
        let worker = approved(&plugins, "worker");
        let unknown = crate::plugins::PluginRecord {
            id: "../escape".into(),
            enabled: true,
            dev: true,
            ..Default::default()
        };
        let records = vec![good, off, edited, worker, unknown];

        let got = contributors_in(&snaps, &plugins, &records, false);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].id, "good");
        assert_eq!(got[0].snapshot, None);
        assert_eq!(got[0].dir, plugins.join("good"));
        assert_eq!(got[0].servers.keys().collect::<Vec<_>>(), vec!["api"]);
        assert!(!snaps.exists(), "no skills, no snapshot");

        assert!(contributors_in(&snaps, &plugins, &records, true).is_empty());
        let _ = std::fs::remove_dir_all(&plugins);
    }

    fn write_skill(plugins: &Path, id: &str, text: &str) {
        let d = plugins.join(id).join("skills").join("hello");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("SKILL.md"), text).unwrap();
    }

    fn snapshot_skill(c: &Contributor) -> String {
        std::fs::read_to_string(c.snapshot.as_ref().unwrap().join("skills/hello/SKILL.md")).unwrap()
    }

    #[test]
    fn an_unapproved_skill_a_developer_mode_reload_wrote_never_reaches_a_session() {
        let plugins = base();
        let snaps = base();
        write_plugin(&plugins, "acme", "app", r#"{"skills":["hello"]}"#);
        write_skill(&plugins, "acme", "A");
        // Approval with skill text A.
        let a = read_bundle(&plugins.join("acme")).unwrap();
        let m = parse_manifest(std::str::from_utf8(&a.manifest_raw).unwrap()).unwrap();
        approve_snapshot_in(&snaps, "acme", &a.hash, &m, &a.skills).unwrap();
        let mut rec = approved(&plugins, "acme");
        // Developer mode on; an agent edits the skill to B; the reload writes B's snapshot.
        rec.dev = true;
        write_skill(&plugins, "acme", "B");
        let dev = contributors_in(&snaps, &plugins, std::slice::from_ref(&rec), false);
        assert_eq!(snapshot_skill(&dev[0]), "B");
        let b = read_bundle(&plugins.join("acme")).unwrap();
        ensure_snapshot_in(&snaps, "acme", &b.hash, &m, &b.skills).unwrap();
        // The agent restores A, developer mode goes off: the approved hash matches again.
        write_skill(&plugins, "acme", "A");
        rec.dev = false;
        let got = contributors_in(&snaps, &plugins, &[rec], false);
        assert_eq!(got.len(), 1);
        assert_eq!(
            got[0].snapshot.as_deref(),
            Some(snaps.join("acme").join(&a.hash).as_path())
        );
        assert_eq!(snapshot_skill(&got[0]), "A");
        let _ = std::fs::remove_dir_all(&plugins);
        let _ = std::fs::remove_dir_all(&snaps);
    }

    #[test]
    fn a_missing_snapshot_is_written_again_from_the_bundle() {
        let plugins = base();
        let snaps = base();
        write_plugin(&plugins, "acme", "app", r#"{"skills":["hello"]}"#);
        write_skill(&plugins, "acme", "A");
        let rec = approved(&plugins, "acme");
        // Approved, but the data folder was cleaned: no snapshot at all.
        assert!(!snaps.exists());
        let got = contributors_in(&snaps, &plugins, std::slice::from_ref(&rec), false);
        let dir = got[0].snapshot.clone().unwrap();
        assert_eq!(dir, snaps.join("acme").join(&rec.consented_hash));
        assert_eq!(snapshot_skill(&got[0]), "A");
        assert!(dir.join(".claude-plugin/plugin.json").is_file());
        let _ = std::fs::remove_dir_all(&plugins);
        let _ = std::fs::remove_dir_all(&snaps);
    }
}
