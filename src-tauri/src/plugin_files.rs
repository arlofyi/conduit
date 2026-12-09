//! The files an app plugin's approval covers beyond main/styles/skills, and the rule that a
//! program run from the plugin folder must be one of them. Pure helpers plus one safe reader.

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
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
        })
}

/// A bare program name: `^[A-Za-z0-9._-]+$`, not `.` or `..`.
pub fn is_bare_command(s: &str) -> bool {
    !s.is_empty()
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
}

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
            "{PLUGIN_DIR_VAR} may only appear at the start of a value"
        ));
    };
    if rest.is_empty() {
        return Ok(PluginRef::Folder);
    }
    match rest.strip_prefix('/') {
        Some(p) if is_plugin_file_path(p) => Ok(PluginRef::File(p.to_string())),
        _ => Err(format!(
            "{PLUGIN_DIR_VAR} must be alone or followed by / and a file path"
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
    for v in std::iter::once(command)
        .chain(args.iter().map(String::as_str))
        .chain(env.values().map(String::as_str))
    {
        match plugin_ref(v) {
            Ok(PluginRef::File(p)) if !files.contains(&p) => out.push(format!(
                "{what} names {PLUGIN_DIR_VAR}/{p}, which is not listed in \"files\""
            )),
            Err(e) => out.push(format!("{what}: {e}")),
            _ => {}
        }
    }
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
        if !is_plugin_file_path(f) {
            problems.push(format!("invalid file path '{f}'"));
        } else if !seen.insert(f.as_str()) {
            problems.push(format!("duplicate file '{f}'"));
        }
    }
    if let Some(s) = &m.service {
        let cmd_ok = match plugin_ref(&s.command) {
            Ok(PluginRef::None) => is_bare_command(&s.command),
            Ok(PluginRef::File(_)) => true,
            _ => false,
        };
        if !cmd_ok {
            problems.push(format!(
                "service command '{}' must be a bare program name or {PLUGIN_DIR_VAR}/<listed file>",
                s.command
            ));
        }
        if s.env
            .keys()
            .any(|k| k.is_empty() || k.contains('=') || k.contains('\0'))
        {
            problems.push("service has an invalid env name".to_string());
        }
        problems.extend(uncovered("service", &s.command, &s.args, &s.env, &m.files));
    }
    for (name, srv) in &m.contributes.mcp_servers {
        if !srv.command.is_empty() {
            problems.extend(uncovered(
                &format!("MCP server {name}"),
                &srv.command,
                &srv.args,
                &srv.env,
                &m.files,
            ));
        }
    }
}
