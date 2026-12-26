//! Locates the bundled continuity plugin (vendored under `resources/continuity-plugin`)
//! so later work can pass `claude --plugin-dir <that dir>` when spawning sessions.

use std::path::PathBuf;
use tauri::Manager; // for app.path()

/// Absolute path to the bundled continuity plugin directory. Tries the packaged resource dir
/// first, then falls back to the in-repo source dir (dev / `pnpm tauri dev`, where the resource
/// may not be staged). Returns None if neither has the expected entrypoint.
pub fn continuity_asset_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    // Packaged: `bundle.resources` in tauri.conf.json is array-notation
    // (`"resources/continuity-plugin/**/*"`), which Tauri v2 stages by reconstructing the
    // *original relative path* under $RESOURCE (`$RESOURCE/resources/continuity-plugin/...`).
    // The flattened shape is a defensive fallback in case bundling behaviour differs.
    // https://v2.tauri.app/develop/resources/#source-path-syntax
    let ok = |p: &std::path::Path| p.join("mcp").join("launch.mjs").exists();
    let resolved = ["resources/continuity-plugin", "continuity-plugin"]
        .into_iter()
        .filter_map(|c| {
            app.path()
                .resolve(c, tauri::path::BaseDirectory::Resource)
                .ok()
        })
        .find(|p| ok(p))
        .map(strip_verbatim_prefix);
    // Dev: the source tree.
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("continuity-plugin");
    pick_plugin_dir(cfg!(debug_assertions), ok(&dev).then_some(dev), resolved)
}

/// Which copy of a bundled plugin a session gets. A debug build takes its own checkout's
/// (`dev`) first: unbundled, Tauri's resource folder can resolve to the INSTALLED app's
/// (`/usr/lib/Conduit/resources`), and a dev build's sessions then ran the installed
/// version's skills (memory acceptance finding 10). A release build takes its resource
/// folder first. Each falls back to the other. Pure.
fn pick_plugin_dir(
    debug: bool,
    dev: Option<PathBuf>,
    resolved: Option<PathBuf>,
) -> Option<PathBuf> {
    if debug {
        dev.or(resolved)
    } else {
        resolved.or(dev)
    }
}

/// One of Conduit's own bundled skill plugins (`conduit-plugin`, `conduit-machines-plugin`),
/// resolved exactly as the continuity plugin is and with the same `\\\\?\\` strip. `None` when
/// the directory is not there: a session then simply starts without the skill.
pub fn bundled_plugin_dir(app: &tauri::AppHandle, name: &str) -> Option<PathBuf> {
    let has_manifest = |p: &std::path::Path| p.join(".claude-plugin").join("plugin.json").exists();
    let resolved = [format!("resources/{name}"), name.to_string()]
        .into_iter()
        .filter_map(|c| {
            app.path()
                .resolve(&c, tauri::path::BaseDirectory::Resource)
                .ok()
        })
        .find(|p| has_manifest(p))
        .map(strip_verbatim_prefix);
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join(name);
    pick_plugin_dir(
        cfg!(debug_assertions),
        has_manifest(&dev).then_some(dev),
        resolved,
    )
}

/// Strip Windows' extended-length (`\\?\`) prefix from a resolved path.
///
/// Tauri's resource resolver canonicalizes, and on Windows canonicalization yields a VERBATIM
/// path -- `\\?\C:\Program Files\Conduit\resources\continuity-plugin`. That string is what
/// `--plugin-dir` receives, so it becomes `CLAUDE_PLUGIN_ROOT`, and every entry in the plugin's
/// own `hooks/hooks.json` and `.mcp.json` joins it as `${CLAUDE_PLUGIN_ROOT}/scripts/<x>.mjs`.
/// Node cannot resolve a main module under a verbatim root: `realpathSync` splits the root as
/// `C:` and lstats it, so the process dies with `EISDIR: illegal operation on a directory,
/// lstat 'C:'` before running a line. That killed EVERY continuity hook and the MCP server on
/// the installed Windows build -- only the `Stop` hook was loud, because it is the one Claude
/// Code surfaces inline; the rest failed silently. Dev builds never showed it: the
/// `CARGO_MANIFEST_DIR` fallback below is not canonicalized.
///
/// Deliberately NOT `#[cfg(windows)]`: the point of this seam is that both CI legs compile and
/// test it, and a `\\?\` prefix cannot occur in a unix path anyway.
fn strip_verbatim_prefix(p: PathBuf) -> PathBuf {
    let stripped = {
        let s = p.to_string_lossy();
        // `\\?\UNC\server\share` maps back to `\\server\share`; `\\?\C:\x` to `C:\x`.
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            Some(PathBuf::from(format!(r"\\{rest}")))
        } else {
            s.strip_prefix(r"\\?\").map(PathBuf::from)
        }
    };
    stripped.unwrap_or(p)
}

/// Parse `node --version` ("v22.5.0", "v24.1.0", "v20.11.1") into (major, minor).
pub fn parse_node_version(s: &str) -> Option<(u32, u32)> {
    let s = s.trim().trim_start_matches('v');
    let mut it = s.split('.');
    let major = it.next()?.parse().ok()?;
    let minor = it.next()?.parse().ok()?;
    Some((major, minor))
}

/// node:sqlite requires Node >= 22.5.
pub fn node_supports_sqlite(v: (u32, u32)) -> bool {
    v.0 > 22 || (v.0 == 22 && v.1 >= 5)
}

/// Continuity is enabled for a spawn iff: a board-enabled project, a real (non-shell) Claude
/// session that is not private (`silo || local_only`), and Node supports node:sqlite. A
/// private session never gets it: Continuity's database is shared by every session that
/// loads it, so what a private session wrote there would be readable by the others. Pure so
/// it's unit-testable.
pub fn continuity_enabled(
    board_enabled: bool,
    is_claude: bool,
    shell_only: bool,
    private: bool,
    node: Option<(u32, u32)>,
) -> bool {
    board_enabled
        && is_claude
        && !shell_only
        && !private
        && node.map(node_supports_sqlite).unwrap_or(false)
}

/// Run `node --version` and parse it; None if node is missing/unparseable. Scrubs
/// npm_config_prefix like the other spawn sites (nvm-on-PATH robustness).
pub fn detect_node() -> Option<(u32, u32)> {
    use crate::NoWindow; // the CREATE_NO_WINDOW trait used elsewhere
    let out = std::process::Command::new("node")
        .arg("--version")
        .env_remove("npm_config_prefix")
        .no_window()
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    parse_node_version(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(test)]
mod probe_tests {
    use super::*;
    #[test]
    fn parses_and_gates() {
        assert_eq!(parse_node_version("v22.5.0"), Some((22, 5)));
        assert_eq!(parse_node_version("v24.1.0"), Some((24, 1)));
        assert!(node_supports_sqlite((22, 5)));
        assert!(!node_supports_sqlite((22, 4)));
        assert!(!node_supports_sqlite((20, 11)));
        assert_eq!(parse_node_version("garbage"), None);
    }
    #[test]
    fn continuity_gate() {
        assert!(continuity_enabled(true, true, false, false, Some((22, 5))));
        assert!(!continuity_enabled(
            false,
            true,
            false,
            false,
            Some((24, 0))
        )); // board off
        assert!(!continuity_enabled(
            true,
            false,
            false,
            false,
            Some((24, 0))
        )); // not claude
        assert!(!continuity_enabled(true, true, true, false, Some((24, 0)))); // shell
        assert!(!continuity_enabled(true, true, false, false, None)); // node absent
        assert!(!continuity_enabled(true, true, false, false, Some((22, 4)))); // node too old
    }
    #[test]
    fn continuity_is_off_for_a_private_session() {
        assert!(!continuity_enabled(true, true, false, true, Some((24, 0))));
        assert!(continuity_enabled(true, true, false, false, Some((24, 0))));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_debug_build_takes_its_own_checkouts_plugin_first() {
        let dev = || {
            Some(PathBuf::from(
                "/checkout/src-tauri/resources/conduit-plugin",
            ))
        };
        let installed = || Some(PathBuf::from("/usr/lib/Conduit/resources/conduit-plugin"));
        assert_eq!(pick_plugin_dir(true, dev(), installed()), dev());
        assert_eq!(pick_plugin_dir(false, dev(), installed()), installed());
        assert_eq!(pick_plugin_dir(true, None, installed()), installed());
        assert_eq!(pick_plugin_dir(false, dev(), None), dev());
        assert_eq!(pick_plugin_dir(true, None, None), None);
    }

    #[test]
    fn verbatim_prefix_is_stripped() {
        // The exact shape Tauri handed `--plugin-dir` on the installed Windows build.
        assert_eq!(
            strip_verbatim_prefix(PathBuf::from(
                r"\\?\C:\Program Files\Conduit\resources\continuity-plugin"
            )),
            PathBuf::from(r"C:\Program Files\Conduit\resources\continuity-plugin")
        );
        // A verbatim UNC path keeps its share, it does not become a local path.
        assert_eq!(
            strip_verbatim_prefix(PathBuf::from(r"\\?\UNC\server\share\continuity-plugin")),
            PathBuf::from(r"\\server\share\continuity-plugin")
        );
        // Anything already plain is returned untouched -- including the dev fallback shape.
        for plain in [
            r"C:\Program Files\Conduit\resources\continuity-plugin",
            "/Users/x/conduit/src-tauri/resources/continuity-plugin",
        ] {
            let p = PathBuf::from(plain);
            assert_eq!(strip_verbatim_prefix(p.clone()), p);
        }
    }

    #[test]
    fn vendored_plugin_is_present_in_source_tree() {
        // The dev fallback path must exist in the repo (the bundled asset).
        let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/continuity-plugin");
        assert!(
            dev.join("mcp/launch.mjs").exists(),
            "missing vendored continuity launch.mjs"
        );
        assert!(
            dev.join("hooks/hooks.json").exists(),
            "missing vendored continuity hooks"
        );
        assert!(
            dev.join(".claude-plugin/plugin.json").exists(),
            "missing vendored plugin manifest"
        );
    }
}
