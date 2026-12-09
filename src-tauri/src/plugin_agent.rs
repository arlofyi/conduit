//! The approved skills of a full-access plugin, written as a generated Claude plugin
//! under `<dataDir>/plugin-agent/<id>/`. Only the bytes that were hashed at approval
//! are written, never a re-read of the plugin folder. Skill text is never logged.

use crate::plugins::{
    is_app_runtime, is_valid_id, parse_manifest, read_bundle, validate_manifest,
    McpServerContribution, PluginManifest, PluginRecord,
};
use crate::store::Store;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

fn base_dir() -> PathBuf {
    crate::store::data_dir().join("plugin-agent")
}

fn snapshot_dir_in(base: &Path, id: &str) -> PathBuf {
    base.join(id)
}

/// One approved, enabled app plugin as a session sees it.
#[derive(Debug, Clone, PartialEq)]
pub struct Contributor {
    pub id: String,
    pub has_skills: bool,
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
        &crate::plugins::plugins_dir(),
        &records,
        crate::plugin_app::safe_mode(),
    )
}

/// `contributors` over an explicit folder and records. Only enabled records are
/// looked at; a folder whose manifest is not an app plugin is not read further.
/// The servers come from the very manifest bytes whose hash `may_run` checks.
fn contributors_in(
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
            Some(Contributor {
                id: rec.id.clone(),
                has_skills: !m.contributes.skills.is_empty(),
                servers: m.contributes.mcp_servers,
                dir: std::path::absolute(&dir).unwrap_or(dir),
            })
        })
        .collect()
}

/// PURE. The snapshot directories to pass as extra `--plugin-dir`s: one per
/// contributor with skills whose snapshot exists. Never the live plugin folder.
pub fn plugin_dirs(
    contributors: &[Contributor],
    exists: impl Fn(&Path) -> bool,
    base: &Path,
) -> Vec<PathBuf> {
    contributors
        .iter()
        .filter(|c| c.has_skills)
        .map(|c| snapshot_dir_in(base, &c.id))
        .filter(|d| exists(d))
        .collect()
}

/// `plugin_dirs` over the real snapshots (`<dataDir>/plugin-agent/<id>/`), as
/// strings for `--plugin-dir`. A snapshot being swapped at this very moment
/// (`write_snapshot_in` renames the old one aside first) can make one spawn miss
/// that plugin's skills; the next spawn has them.
pub fn session_plugin_dirs(contributors: &[Contributor]) -> Vec<String> {
    plugin_dirs(contributors, Path::is_dir, &base_dir())
        .into_iter()
        .map(|d| d.to_string_lossy().into_owned())
        .collect()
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
pub fn mcp_block(contributors: &[Contributor], private: bool, strict: bool) -> Option<String> {
    if private || strict {
        return None;
    }
    let mut servers = serde_json::Map::new();
    for c in contributors {
        for (name, s) in &c.servers {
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
                if !s.env.is_empty() {
                    let env: BTreeMap<&String, String> =
                        s.env.iter().map(|(k, v)| (k, x(v))).collect();
                    o.insert("env".into(), serde_json::json!(env));
                }
                serde_json::Value::Object(o)
            };
            let key = server_key(&c.id, name);
            // An id with `..` (valid) would give `__`, which Claude reads as the
            // separator in `mcp__<server>__<tool>`: such a plugin offers no servers.
            if key.contains("__") {
                continue;
            }
            let fresh = servers.insert(key, v).is_none();
            debug_assert!(fresh, "two plugin servers share a key");
        }
    }
    if servers.is_empty() {
        return None;
    }
    Some(serde_json::json!({ "mcpServers": servers }).to_string())
}

/// Write the snapshot of `skills` into a fresh sibling directory, then swap it in.
/// With no skills the snapshot directory is removed.
/// Every write or removal of a snapshot in this process goes through this lock.
static SNAPSHOT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn lock() -> std::sync::MutexGuard<'static, ()> {
    SNAPSHOT_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn write_snapshot(
    id: &str,
    m: &PluginManifest,
    skills: &[(String, Vec<u8>)],
) -> Result<(), String> {
    let _g = lock();
    write_snapshot_in(&base_dir(), id, m, skills)
}

pub fn remove_snapshot(id: &str) {
    let _g = lock();
    remove_snapshot_in(&base_dir(), id);
}

fn remove_snapshot_in(base: &Path, id: &str) {
    if is_valid_id(id) {
        let _ = std::fs::remove_dir_all(snapshot_dir_in(base, id));
    }
}

/// Remove `.<id>.new-*` and `.<id>.old-*` siblings a crash left behind.
fn sweep_leftovers(base: &Path, id: &str) {
    let (new, old) = (format!(".{id}.new-"), format!(".{id}.old-"));
    if let Ok(rd) = std::fs::read_dir(base) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            if n.starts_with(&new) || n.starts_with(&old) {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
}

fn write_snapshot_in(
    base: &Path,
    id: &str,
    m: &PluginManifest,
    skills: &[(String, Vec<u8>)],
) -> Result<(), String> {
    if !is_valid_id(id) {
        return Err("invalid plugin id".into());
    }
    sweep_leftovers(base, id);
    if skills.is_empty() {
        remove_snapshot_in(base, id);
        return Ok(());
    }
    std::fs::create_dir_all(base).map_err(|e| e.to_string())?;
    let target = snapshot_dir_in(base, id);
    let fresh = base.join(format!(".{id}.new-{}", uuid::Uuid::new_v4()));
    let build = || -> Result<(), String> {
        std::fs::create_dir_all(fresh.join(".claude-plugin")).map_err(|e| e.to_string())?;
        let meta = serde_json::json!({
            "name": format!("conduit-plugin-{id}"),
            "version": m.version,
            "description": m.description,
        });
        std::fs::write(
            fresh.join(".claude-plugin").join("plugin.json"),
            serde_json::to_vec_pretty(&meta).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        for (name, bytes) in skills {
            let d = fresh.join("skills").join(name);
            std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
            std::fs::write(d.join("SKILL.md"), bytes).map_err(|e| e.to_string())?;
        }
        Ok(())
    };
    if let Err(e) = build() {
        let _ = std::fs::remove_dir_all(&fresh);
        return Err(e);
    }
    let aside = base.join(format!(".{id}.old-{}", uuid::Uuid::new_v4()));
    let had_old = std::fs::rename(&target, &aside).is_ok();
    if let Err(e) = std::fs::rename(&fresh, &target) {
        if had_old {
            let _ = std::fs::rename(&aside, &target);
        }
        let _ = std::fs::remove_dir_all(&fresh);
        return Err(e.to_string());
    }
    if had_old {
        let _ = std::fs::remove_dir_all(&aside);
    }
    Ok(())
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

    #[test]
    fn snapshot_holds_exactly_the_approved_skills() {
        let b = base();
        let skills = vec![
            ("a".to_string(), b"AA".to_vec()),
            ("b".to_string(), b"BB".to_vec()),
        ];
        write_snapshot_in(&b, "hello", &manifest(), &skills).unwrap();
        let d = snapshot_dir_in(&b, "hello");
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
        // no leftover sibling staging directory
        write_snapshot_in(&b, "hello", &manifest(), &skills).unwrap();
        assert_eq!(std::fs::read_dir(&b).unwrap().count(), 1);
        // leftovers of a crashed run are swept, other plugins' are not
        std::fs::create_dir_all(b.join(".hello.old-x")).unwrap();
        std::fs::create_dir_all(b.join(".hello.new-y")).unwrap();
        std::fs::create_dir_all(b.join(".hellox.new-z")).unwrap();
        write_snapshot_in(&b, "hello", &manifest(), &skills).unwrap();
        assert!(!b.join(".hello.old-x").exists() && !b.join(".hello.new-y").exists());
        assert!(b.join(".hellox.new-z").exists());
        let _ = std::fs::remove_dir_all(&b);
    }

    #[test]
    fn a_new_snapshot_replaces_the_old_one_whole() {
        let b = base();
        let a = ("a".to_string(), b"A".to_vec());
        let bb = ("b".to_string(), b"B".to_vec());
        write_snapshot_in(&b, "hello", &manifest(), &[a.clone(), bb]).unwrap();
        write_snapshot_in(&b, "hello", &manifest(), &[a]).unwrap();
        let d = snapshot_dir_in(&b, "hello");
        assert!(d.join("skills/a").exists());
        assert!(!d.join("skills/b").exists());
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
            has_skills,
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
                    "env": {"TOKEN": "t"}
                },
                "plugin-linear_bare": {"command": "bin"},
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

    #[test]
    fn only_contributors_with_a_snapshot_give_a_dir() {
        let b = PathBuf::from("/data/plugin-agent");
        let cs = vec![
            contributor("one", true, &[]),
            contributor("two", true, &[]),
            contributor("three", false, &[("s", stdio("x", &[], &[]))]),
        ];
        let present = b.join("one");
        let dirs = plugin_dirs(&cs, |p| p == present, &b);
        assert_eq!(dirs, vec![b.join("one")]);
        // A contributor without skills never gives a dir, even if a folder exists.
        let dirs = plugin_dirs(&cs, |_| true, &b);
        assert_eq!(dirs, vec![b.join("one"), b.join("two")]);
    }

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

        let got = contributors_in(&plugins, &records, false);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].id, "good");
        assert!(!got[0].has_skills);
        assert_eq!(got[0].dir, plugins.join("good"));
        assert_eq!(got[0].servers.keys().collect::<Vec<_>>(), vec!["api"]);

        assert!(contributors_in(&plugins, &records, true).is_empty());
        let _ = std::fs::remove_dir_all(&plugins);
    }

    #[test]
    fn no_skills_removes_the_snapshot() {
        let b = base();
        write_snapshot_in(&b, "hello", &manifest(), &[("a".into(), b"A".to_vec())]).unwrap();
        write_snapshot_in(&b, "hello", &manifest(), &[]).unwrap();
        assert!(!snapshot_dir_in(&b, "hello").exists());
        let _ = std::fs::remove_dir_all(&b);
    }
}
