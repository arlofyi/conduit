//! The files an app plugin's approval covers beyond main/styles/skills, and the rule that a
//! program run from the plugin folder must be one of them. Pure helpers plus one safe reader.
//!
//! `${pluginDir}` alone (the folder) is refused in a program's command, args and env values:
//! `node ${pluginDir}` would run an unlisted `index.js`, and a search path such as `NODE_PATH`
//! or `PYTHONPATH` set to the folder would load unlisted files. A program that needs the
//! folder reads `CONDUIT_PLUGIN_DIR` from its environment (set for a service and for a
//! contributed stdio MCP server). For the same reason a program's env may not set `PATH`.
//!
//! What the rule does NOT cover: a literal absolute path typed into an argument or env value
//! (only `${pluginDir}` references are checked), and files a covered program reads or runs at
//! run time (the program is approved; what it opens afterwards is not).

use crate::plugins::PluginManifest;
use std::collections::BTreeMap;
use std::path::Path;

pub const MAX_FILES: usize = 64;
pub const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
pub const MAX_FILES_TOTAL_BYTES: u64 = 16 * 1024 * 1024;
pub const PLUGIN_DIR_VAR: &str = "${pluginDir}";

/// `/`-separated, each segment `^[A-Za-z0-9._-]+$`, no `.` or `..` segment, no leading `/`.
pub fn is_plugin_file_path(p: &str) -> bool {
    !p.is_empty()
        && p.split('/').all(|s| {
            !s.is_empty()
                && s != "."
                && s != ".."
                && !s.ends_with('.')
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
        })
}

/// A bare program name: `^[A-Za-z0-9._-]+$`, not `.` or `..`, not starting with `-`.
pub fn is_bare_command(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('-')
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
}

const HINT: &str = "write it as its own value, e.g. \"--config\", \"${pluginDir}/config.json\"";

/// Names `Conduit` itself writes or changes in the plugin folder: never covered by approval.
const RESERVED: [&str; 3] = ["data.json", ".conduit-source.json", "manifest.json"];

#[derive(Debug, PartialEq, Eq)]
pub enum PluginRef {
    None,
    Folder,
    File(String),
}

/// PURE. What a string that may name a plugin file refers to.
pub fn plugin_ref(s: &str) -> Result<PluginRef, String> {
    if !s.contains(PLUGIN_DIR_VAR) {
        return Ok(PluginRef::None);
    }
    let Some(rest) = s.strip_prefix(PLUGIN_DIR_VAR) else {
        return Err(format!(
            "{PLUGIN_DIR_VAR} may only appear at the start of a value; {HINT}"
        ));
    };
    if rest.is_empty() {
        return Ok(PluginRef::Folder);
    }
    match rest.strip_prefix('/') {
        Some(p) if is_plugin_file_path(p) => Ok(PluginRef::File(p.to_string())),
        _ => Err(format!(
            "{PLUGIN_DIR_VAR} must be alone or followed by / and a file path; {HINT}"
        )),
    }
}

/// PURE. Problems with a program: its command and every arg/env value that names a file
/// must name a listed one.
pub fn uncovered(
    what: &str,
    command: &str,
    args: &[String],
    env: &BTreeMap<String, String>,
    files: &[String],
) -> Vec<String> {
    let mut out = Vec::new();
    if env.keys().any(|k| k.eq_ignore_ascii_case("PATH")) {
        out.push(format!("{what} may not set PATH"));
    }
    for v in std::iter::once(command)
        .chain(args.iter().map(String::as_str))
        .chain(env.values().map(String::as_str))
    {
        match plugin_ref(v) {
            Ok(PluginRef::File(p)) if !files.contains(&p) => out.push(format!(
                "{what} names {PLUGIN_DIR_VAR}/{p}, which is not listed in \"files\""
            )),
            Ok(PluginRef::Folder) => out.push(format!(
                "{what} names {PLUGIN_DIR_VAR} itself; name a file listed in \"files\" \
                 (the folder is in the CONDUIT_PLUGIN_DIR environment variable)"
            )),
            Err(e) => out.push(format!("{what}: {e}")),
            _ => {}
        }
    }
    out
}

/// PURE. Problems with a program: `command` must be a bare name or `${pluginDir}/<file>`,
/// then `uncovered` for every value.
pub fn program_problems(
    what: &str,
    command: &str,
    args: &[String],
    env: &BTreeMap<String, String>,
    files: &[String],
) -> Vec<String> {
    let mut out = Vec::new();
    let command_ok = match plugin_ref(command) {
        Ok(PluginRef::None) => is_bare_command(command),
        Ok(PluginRef::File(_)) => true,
        Ok(PluginRef::Folder) => false,
        Err(_) => true, // `uncovered` reports it
    };
    if !command_ok {
        out.push(format!(
            "{what}: the command must be a program name or {PLUGIN_DIR_VAR}/<a file listed in \"files\">"
        ));
    }
    out.extend(uncovered(what, command, args, env, files));
    out
}

/// The listed files in manifest order. Every component a real directory, the file regular,
/// read through one handle with a cap.
pub fn read_files(dir: &Path, m: &PluginManifest) -> Result<Vec<(String, Vec<u8>)>, String> {
    if m.files.len() > MAX_FILES {
        return Err(format!("at most {MAX_FILES} files"));
    }
    let mut out = Vec::new();
    let mut total: u64 = 0;
    for rel in &m.files {
        if !is_plugin_file_path(rel) {
            return Err(format!("invalid file path '{rel}'"));
        }
        let mut cur = dir.to_path_buf();
        let parts: Vec<&str> = rel.split('/').collect();
        for (i, seg) in parts.iter().enumerate() {
            cur.push(seg);
            let meta =
                std::fs::symlink_metadata(&cur).map_err(|_| format!("file '{rel}' is missing"))?;
            let last = i + 1 == parts.len();
            let ok = if last {
                meta.file_type().is_file()
            } else {
                meta.file_type().is_dir()
            };
            if !ok {
                return Err(format!(
                    "file '{rel}' is not a regular file inside real folders"
                ));
            }
        }
        let file = std::fs::File::open(&cur).map_err(|_| format!("cannot read file '{rel}'"))?;
        let opened = file
            .metadata()
            .map_err(|_| format!("cannot read file '{rel}'"))?;
        if !opened.is_file() {
            return Err(format!("file '{rel}' is not a regular file"));
        }
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(
            &mut std::io::Read::take(file, MAX_FILE_BYTES + 1),
            &mut bytes,
        )
        .map_err(|_| format!("cannot read file '{rel}'"))?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err(format!("file '{rel}' is over {MAX_FILE_BYTES} bytes"));
        }
        total += bytes.len() as u64;
        if total > MAX_FILES_TOTAL_BYTES {
            return Err(format!(
                "the listed files are over {MAX_FILES_TOTAL_BYTES} bytes together (at '{rel}')"
            ));
        }
        out.push((rel.clone(), bytes));
    }
    Ok(out)
}

/// `content_hash_v2`'s parts (with whatever skills there are), then `files-v3`, then each
/// file's path and bytes, length-prefixed (8 bytes LE).
pub fn content_hash_v3(
    manifest: &[u8],
    main: &[u8],
    styles: &[u8],
    skills: &[(String, Vec<u8>)],
    files: &[(String, Vec<u8>)],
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
    h.update(b"files-v3");
    for (path, bytes) in files {
        for part in [path.as_bytes(), bytes.as_slice()] {
            h.update((part.len() as u64).to_le_bytes());
            h.update(part);
        }
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Manifest problems for `files` and `service` (app runtime only).
pub fn validate_files_and_service(m: &PluginManifest, problems: &mut Vec<String>) {
    if m.files.len() > MAX_FILES {
        problems.push(format!("at most {MAX_FILES} files"));
    }
    let mut seen = std::collections::HashSet::new();
    for f in &m.files {
        let lower = f.to_ascii_lowercase();
        if !is_plugin_file_path(f) {
            problems.push(format!("invalid file path '{f}'"));
        } else if RESERVED.contains(&lower.as_str()) {
            problems.push(format!("\"{f}\" cannot be listed in \"files\""));
        } else if !seen.insert(lower) {
            problems.push(format!("duplicate file '{f}'"));
        }
    }
    if let Some(s) = &m.service {
        if s.env
            .keys()
            .any(|k| k.is_empty() || k.contains('=') || k.contains('\0'))
        {
            problems.push("service has an invalid env name".to_string());
        }
        problems.extend(program_problems(
            "service", &s.command, &s.args, &s.env, &m.files,
        ));
    }
    for (name, srv) in &m.contributes.mcp_servers {
        if !srv.command.is_empty() {
            problems.extend(program_problems(
                &format!("MCP server {name}"),
                &srv.command,
                &srv.args,
                &srv.env,
                &m.files,
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strs(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn file_path_grammar() {
        for ok in ["a.js", "lib/a-b.js", ".hidden/x"] {
            assert!(is_plugin_file_path(ok), "{ok}");
        }
        for bad in [
            "", "/a", "a/", "a//b", "./a", "a/../b", "a b", "a\\b", "..", "a.", "dir./x",
        ] {
            assert!(!is_plugin_file_path(bad), "{bad}");
        }
    }

    #[test]
    fn plugin_ref_cases() {
        assert_eq!(plugin_ref("node"), Ok(PluginRef::None));
        assert_eq!(plugin_ref("${pluginDir}"), Ok(PluginRef::Folder));
        assert_eq!(
            plugin_ref("${pluginDir}/a/b.js"),
            Ok(PluginRef::File("a/b.js".into()))
        );
        for bad in [
            "x${pluginDir}/a",
            "--config=${pluginDir}/c.json",
            "${pluginDir}/../x",
            "${pluginDir}/a ${pluginDir}/b",
            "${pluginDir}x",
        ] {
            assert!(plugin_ref(bad).is_err(), "{bad}");
        }
        let e = plugin_ref("--config=${pluginDir}/c.json").unwrap_err();
        assert!(
            e.ends_with(
                "write it as its own value, e.g. \"--config\", \"${pluginDir}/config.json\""
            ),
            "{e}"
        );
    }

    #[test]
    fn a_service_must_run_a_listed_file() {
        let none = BTreeMap::new();
        let u = |c: &str, a: &[&str], e: &BTreeMap<String, String>, f: &[&str]| {
            program_problems("service", c, &strs(a), e, &strs(f))
        };
        let e = u("${pluginDir}/run.sh", &[], &none, &[]);
        assert_eq!(e.len(), 1);
        assert_eq!(
            e[0],
            "service names ${pluginDir}/run.sh, which is not listed in \"files\""
        );
        assert!(u("${pluginDir}/run.sh", &[], &none, &["run.sh"]).is_empty());
        assert_eq!(u("node", &["${pluginDir}/svc.js"], &none, &[]).len(), 1);
        assert!(u("node", &["${pluginDir}/svc.js"], &none, &["svc.js"]).is_empty());
        let env = BTreeMap::from([("P".to_string(), "${pluginDir}/c.json".to_string())]);
        assert_eq!(u("node", &[], &env, &[]).len(), 1);
        // The folder itself is never a covered value (it would run an unlisted index.js).
        assert_eq!(
            u("node", &["${pluginDir}"], &none, &[]),
            vec![
                "service names ${pluginDir} itself; name a file listed in \"files\" \
                  (the folder is in the CONDUIT_PLUGIN_DIR environment variable)"
            ]
        );
        assert!(!u("node", &["--c=${pluginDir}/x"], &none, &["x"]).is_empty());
        for cmd in [
            "/usr/bin/node",
            "./server.js",
            "-x",
            "..",
            ".",
            "",
            "a b",
            "${pluginDir}",
        ] {
            let p = u(cmd, &[], &none, &["server.js"]);
            assert!(
                p.iter().any(|m| m.starts_with(
                    "service: the command must be a program name or ${pluginDir}/<a file listed in \"files\">"
                )),
                "{cmd}: {p:?}"
            );
        }
    }

    #[test]
    fn an_mcp_server_must_run_a_listed_file() {
        let none = BTreeMap::new();
        let what = "MCP server srv";
        let args = strs(&["${pluginDir}/server.js"]);
        let p = program_problems(what, "node", &args, &none, &[]);
        assert_eq!(p.len(), 1);
        assert!(p[0].contains("MCP server srv") && p[0].contains("server.js"));
        assert!(program_problems(what, "node", &args, &none, &strs(&["server.js"])).is_empty());
        for cmd in ["/usr/bin/node", "./server.js", "-x", ".."] {
            assert!(
                !program_problems(what, cmd, &[], &none, &[]).is_empty(),
                "{cmd}"
            );
        }
    }

    #[test]
    fn the_bare_folder_is_refused_in_args_and_env() {
        let none = BTreeMap::new();
        let folder = |what: &str| {
            format!(
                "{what} names ${{pluginDir}} itself; name a file listed in \"files\" \
                 (the folder is in the CONDUIT_PLUGIN_DIR environment variable)"
            )
        };
        let env = BTreeMap::from([("NODE_PATH".to_string(), "${pluginDir}".to_string())]);
        for what in ["service", "MCP server srv"] {
            assert_eq!(
                program_problems(what, "node", &strs(&["${pluginDir}"]), &none, &[]),
                vec![folder(what)]
            );
            assert_eq!(
                program_problems(what, "node", &[], &env, &[]),
                vec![folder(what)]
            );
        }
    }

    #[test]
    fn a_program_may_not_set_path() {
        for key in ["PATH", "Path", "path"] {
            let env = BTreeMap::from([(key.to_string(), "/usr/bin".to_string())]);
            for what in ["service", "MCP server srv"] {
                assert_eq!(
                    program_problems(what, "node", &[], &env, &[]),
                    vec![format!("{what} may not set PATH")]
                );
            }
        }
        let env = BTreeMap::from([("PATHS".to_string(), "x".to_string())]);
        assert!(program_problems("service", "node", &[], &env, &[]).is_empty());
    }

    #[test]
    fn v3_is_not_confusable_with_v2() {
        assert_ne!(
            content_hash_v3(b"m", b"j", b"s", &[], &[]),
            crate::plugins::content_hash_v2(b"m", b"j", b"s", &[])
        );
    }
}
