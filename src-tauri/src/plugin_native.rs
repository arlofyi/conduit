//! Native primitives for app plugins (stage 3). An approved app plugin is
//! trusted code with the user's own reach, so reads go anywhere; the one line
//! drawn is Conduit's own data folder, which a plugin may not WRITE (its
//! approval pin, `state.json` and every token live there), apart from the
//! plugin's own folder.
//!
//! Every command runs `gate` first. Each one is a thin wrapper (gate, expand,
//! check) over a plain function taking a path, which is what the tests drive.
//! Errors name the operation, the path and the OS's text, never contents.
//!
//! Every command is an `async fn` whose body runs under `spawn_blocking`: they wait
//! on the disk (16 MiB reads and writes, a recursive remove, `gate` re-hashing the
//! plugin's files), and `#[tauri::command(async)]` would run that on a Tokio worker.

use crate::store::Store;
use base64::Engine;
use serde::Serialize;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use tauri::State;

/// Largest file a plugin may read in one call.
pub const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;

const SAFE_MODE: &str = "plugins are off for this launch";
const DATA_DIR_REFUSAL: &str =
    "Conduit's own data folder is off limits to plugins, apart from the plugin's own folder";
const WRITE_TOO_LARGE: &str = "too large: a plugin can write at most 16 MiB at a time";
const HOLDS_DATA_DIR: &str =
    "that folder contains Conduit's own data folder; a plugin cannot remove it";
const HOME_REFUSAL: &str = "a plugin cannot remove your home folder";
const ROOT_REFUSAL: &str = "a plugin cannot remove a filesystem root";

/// Pure half of `gate`: safe mode refuses whatever else is true.
pub fn gate_decision(safe_mode: bool, runnable: Result<(), String>) -> Result<(), String> {
    if safe_mode {
        return Err(SAFE_MODE.into());
    }
    runnable
}

/// The one check every native command runs first. Err is a message for the plugin.
/// Ok is the plugin's own folder (`plugins_dir()/<id>`, built only after the id
/// passed `is_valid_id` inside `require_runnable`).
pub(crate) fn gate(id: &str, store: &Store) -> Result<PathBuf, String> {
    // Safe mode is decided before the plugin's files are even read.
    if crate::plugin_app::safe_mode() {
        gate_decision(true, Ok(()))?;
    }
    let dir = crate::plugin_app::require_runnable(id, store);
    gate_decision(false, dir.as_ref().map(|_| ()).map_err(String::clone))?;
    dir
}

/// "~" and "~/x" expand to the home directory; anything else must be absolute.
pub fn expand_path(raw: &str, home: &Path) -> Result<PathBuf, String> {
    let path = if raw == "~" {
        home.to_path_buf()
    } else if let Some(rest) = raw.strip_prefix('~') {
        // "~/x" (and "~\x" on Windows); "~user" is not supported.
        let mut chars = rest.chars();
        match chars.next() {
            Some(c) if std::path::is_separator(c) => home.join(chars.as_str()),
            _ => {
                return Err(format!(
                    "unsupported path {raw}: use ~/ or an absolute path"
                ))
            }
        }
    } else {
        PathBuf::from(raw)
    };
    if raw.is_empty() || !path.is_absolute() {
        return Err(format!(
            "path must be absolute or start with ~/ (got {raw:?})"
        ));
    }
    Ok(path)
}

/// `path` with its deepest existing ancestor canonicalized and the rest
/// re-appended. `None` when nothing along it resolves.
fn resolve(path: &Path) -> Option<PathBuf> {
    let mut cur = path.to_path_buf();
    let mut rest: Vec<std::ffi::OsString> = Vec::new();
    loop {
        if let Ok(real) = cur.canonicalize() {
            let mut out = real;
            for part in rest.iter().rev() {
                out.push(part);
            }
            return Some(out);
        }
        let name = cur.file_name()?.to_os_string();
        rest.push(name);
        cur = cur.parent()?.to_path_buf();
    }
}

/// `path` starts with `base`, comparing components without regard to case.
/// Used for the refusal only, so a case-insensitive disk (APFS, NTFS) cannot
/// be used to slip past it; on a case-sensitive one it refuses slightly more.
fn under_ignoring_case(path: &Path, base: &Path) -> bool {
    let key = |c: Component| c.as_os_str().to_string_lossy().to_lowercase();
    let mut p = path.components();
    base.components().all(|b| p.next().map(key) == Some(key(b)))
}

fn location_allowed(resolved: &Path, data: &Path, own: &Path) -> bool {
    !under_ignoring_case(resolved, data) || resolved.starts_with(own)
}

/// True unless `target` is inside `data_dir` and outside `own_dir`. Compares after resolving
/// the deepest existing ancestor with `canonicalize`, so a symlink into the data dir is seen.
/// Both where the name lives (its folder, resolved) and what it leads to (the full path,
/// resolved) must be allowed: replacing or removing a link that sits in the data dir
/// changes the data dir whatever the link points at. A `.` or `..` component is refused.
pub fn write_allowed(target: &Path, data_dir: &Path, own_dir: &Path) -> bool {
    if target
        .components()
        .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return false;
    }
    let (Some(data), Some(own)) = (resolve(data_dir), resolve(own_dir)) else {
        return false;
    };
    let Some(full) = resolve(target) else {
        return false;
    };
    let entry = match (target.parent(), target.file_name()) {
        (Some(parent), Some(name)) => match resolve(parent) {
            Some(p) => p.join(name),
            None => return false,
        },
        // A root has no folder to live in; the full resolution is all there is.
        _ => full.clone(),
    };
    location_allowed(&full, &data, &own) && location_allowed(&entry, &data, &own)
}

/// A filesystem or drive root (no parent) gets the root floor.
fn root_floor(resolved: &Path) -> Option<&'static str> {
    resolved.parent().is_none().then_some(ROOT_REFUSAL)
}

/// `write_allowed`, plus the floors a REMOVE needs, because `recursive` takes
/// everything below: a folder that holds the data dir (an ancestor such as
/// `~/Library/Application Support`, or `/`), the home folder itself, and a
/// filesystem root. Comparisons are made after `resolve`, as in `write_allowed`.
pub fn remove_allowed(
    target: &Path,
    data_dir: &Path,
    own_dir: &Path,
    home: &Path,
) -> Result<(), &'static str> {
    if !write_allowed(target, data_dir, own_dir) {
        return Err(DATA_DIR_REFUSAL);
    }
    // `write_allowed` passing means both resolve; refuse if that ever changes.
    let (Some(t), Some(data)) = (resolve(target), resolve(data_dir)) else {
        return Err(DATA_DIR_REFUSAL);
    };
    // Most specific first: home and a root both hold the data dir as well.
    if let Some(h) = resolve(home) {
        if under_ignoring_case(&t, &h) && under_ignoring_case(&h, &t) {
            return Err(HOME_REFUSAL);
        }
    }
    if let Some(msg) = root_floor(&t) {
        return Err(msg);
    }
    if under_ignoring_case(&data, &t) {
        return Err(HOLDS_DATA_DIR);
    }
    Ok(())
}

/// The remove command's body: the floors, then the remove.
pub fn remove_checked(
    target: &Path,
    recursive: bool,
    data_dir: &Path,
    own_dir: &Path,
    home: &Path,
) -> Result<(), String> {
    remove_allowed(target, data_dir, own_dir, home).map_err(String::from)?;
    remove_path(target, recursive)
}

/// Decode a write's base64, refusing an oversize payload by its length
/// before decoding it into memory.
pub fn decode_capped(b64: &str) -> Result<Vec<u8>, String> {
    let max = base64::encoded_len(MAX_FILE_BYTES as usize, true).unwrap_or(usize::MAX);
    if b64.len() > max {
        return Err(WRITE_TOO_LARGE.into());
    }
    base64::engine::general_purpose::STANDARD
        .decode(b64.as_bytes())
        .map_err(|_| "the data is not valid base64".to_string())
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
    pub name: String,
    pub is_dir: bool,
    pub is_file: bool,
    pub is_symlink: bool,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FsStat {
    pub is_dir: bool,
    pub is_file: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub modified_ms: Option<u64>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PluginPaths {
    pub plugin: String,
    pub home: String,
    pub temp: String,
}

fn os_err(op: &str, path: &Path, e: impl std::fmt::Display) -> String {
    format!("could not {op} {}: {e}", path.display())
}

fn too_large(path: &Path) -> String {
    format!(
        "could not read {}: the file is larger than {} MB",
        path.display(),
        MAX_FILE_BYTES / (1024 * 1024)
    )
}

/// Read at most `MAX_FILE_BYTES`, refusing a larger file before reading it
/// (and again if it grew after the size was taken).
pub fn read_bytes_file(path: &Path) -> Result<Vec<u8>, String> {
    // Before opening: a FIFO or a device would block the open or the read.
    let meta = std::fs::metadata(path).map_err(|e| os_err("read", path, e))?;
    if !meta.is_file() {
        return Err(format!("not a regular file: {}", path.display()));
    }
    let file = std::fs::File::open(path).map_err(|e| os_err("read", path, e))?;
    let len = file.metadata().map_err(|e| os_err("read", path, e))?.len();
    if len > MAX_FILE_BYTES {
        return Err(too_large(path));
    }
    let mut buf = Vec::with_capacity(len as usize);
    file.take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|e| os_err("read", path, e))?;
    if buf.len() as u64 > MAX_FILE_BYTES {
        return Err(too_large(path));
    }
    Ok(buf)
}

pub fn read_text_file(path: &Path) -> Result<String, String> {
    String::from_utf8(read_bytes_file(path)?)
        .map_err(|_| "not valid UTF-8 text; use readBytes".to_string())
}

/// Write through a uniquely named temp file beside the target, then rename
/// (the pattern of `plugin_app::write_data_file`). The folder must exist. An
/// existing file's permissions carry over to its replacement.
pub fn write_bytes_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(WRITE_TOO_LARGE.into());
    }
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(os_err("write", path, "not a file path"));
    };
    if !dir.is_dir() {
        return Err(os_err(
            "write",
            path,
            format!("the folder {} does not exist", dir.display()),
        ));
    }
    // Before any temp file exists: on Windows the rename onto a read-only
    // file fails, and the temp file must not be left behind.
    if std::fs::metadata(path).is_ok_and(|m| m.permissions().readonly()) {
        return Err(os_err("write", path, "the file is read-only"));
    }
    let tmp = dir.join(format!(
        ".{}.{}.tmp",
        name.to_string_lossy(),
        uuid::Uuid::new_v4()
    ));
    let keep = std::fs::metadata(path).ok().map(|m| m.permissions());
    let result = (|| -> std::io::Result<()> {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        if let Some(perms) = keep {
            std::fs::set_permissions(&tmp, perms)?;
        }
        std::fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(|e| os_err("write", path, e))
}

/// Tests only: the commands write through `write_checked`.
#[cfg(test)]
pub fn write_text_file(path: &Path, text: &str) -> Result<(), String> {
    write_bytes_file(path, text.as_bytes())
}

/// Where a write to `target` lands: `target` itself, or, when it is a symlink, the file the
/// link leads to, so the link survives (a dotfiles-managed `~/.zshrc` keeps pointing at its
/// repository). A link whose target does not exist yet leads to that path. `None` when the
/// link cannot be read.
fn write_destination(target: &Path) -> Option<PathBuf> {
    let is_link = std::fs::symlink_metadata(target).is_ok_and(|m| m.file_type().is_symlink());
    if !is_link {
        return Some(target.to_path_buf());
    }
    if let Ok(real) = target.canonicalize() {
        return Some(real);
    }
    // Dangling: follow the chain one link at a time (bounded, a loop is refused).
    let mut cur = target.to_path_buf();
    for _ in 0..40 {
        if !std::fs::symlink_metadata(&cur).is_ok_and(|m| m.file_type().is_symlink()) {
            return resolve(&cur);
        }
        let next = std::fs::read_link(&cur).ok()?;
        cur = if next.is_absolute() {
            next
        } else {
            cur.parent()?.join(next)
        };
    }
    None
}

/// The write commands' body: the data-folder check on the path given, then on where it
/// leads when it is a symlink (the atomic replace happens beside the link's target, so the
/// link itself is kept), then the write.
pub fn write_checked(
    target: &Path,
    bytes: &[u8],
    data_dir: &Path,
    own_dir: &Path,
) -> Result<(), String> {
    if !write_allowed(target, data_dir, own_dir) {
        return Err(DATA_DIR_REFUSAL.into());
    }
    let dest = write_destination(target)
        .ok_or_else(|| os_err("write", target, "the link cannot be followed"))?;
    if dest != target && !write_allowed(&dest, data_dir, own_dir) {
        return Err(DATA_DIR_REFUSAL.into());
    }
    write_bytes_file(&dest, bytes)
}

/// A folder's entries, sorted by name. Links are reported as links, not followed.
pub fn list_dir(path: &Path) -> Result<Vec<FsEntry>, String> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(path).map_err(|e| os_err("list", path, e))? {
        let entry = entry.map_err(|e| os_err("list", path, e))?;
        let ft = entry.file_type().map_err(|e| os_err("list", path, e))?;
        out.push(FsEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            is_dir: ft.is_dir(),
            is_file: ft.is_file(),
            is_symlink: ft.is_symlink(),
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

/// `None` when nothing is there. Does not follow a link.
pub fn stat_path(path: &Path) -> Result<Option<FsStat>, String> {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(os_err("stat", path, e)),
    };
    let ft = meta.file_type();
    Ok(Some(FsStat {
        is_dir: ft.is_dir(),
        is_file: ft.is_file(),
        is_symlink: ft.is_symlink(),
        size: meta.len(),
        modified_ms: meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .and_then(|d| u64::try_from(d.as_millis()).ok()),
    }))
}

/// Creates the folder and any missing parents.
pub fn make_dir(path: &Path) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(|e| os_err("create", path, e))
}

/// Removes a file, a link (never what it points at) or a folder. A non-empty
/// folder needs `recursive`; `recursive` through a link to a folder is refused.
pub fn remove_path(path: &Path, recursive: bool) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| os_err("remove", path, e))?;
    let ft = meta.file_type();
    let result = if ft.is_symlink() {
        if recursive && path.is_dir() {
            return Err(os_err(
                "remove",
                path,
                "it is a link to a folder; remove the link without recursive",
            ));
        }
        // A directory link on Windows is removed as a directory.
        std::fs::remove_file(path).or_else(|_| std::fs::remove_dir(path))
    } else if ft.is_dir() {
        if recursive {
            std::fs::remove_dir_all(path)
        } else {
            std::fs::remove_dir(path)
        }
    } else {
        std::fs::remove_file(path)
    };
    result.map_err(|e| os_err("remove", path, e))
}

// ---- commands ----

fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_default()
}

/// Gate, then expand the path the plugin gave.
fn open(id: &str, store: &Store, raw: &str) -> Result<(PathBuf, PathBuf), String> {
    let own = gate(id, store)?;
    let path = expand_path(raw, &home())?;
    Ok((own, path))
}

/// Gate, expand, and refuse a write into Conduit's data folder.
fn open_for_write(id: &str, store: &Store, raw: &str, op: &str) -> Result<PathBuf, String> {
    let (own, path) = open(id, store, raw)?;
    if !write_allowed(&path, &crate::store::data_dir(), &own) {
        crate::diag::warn("plugins", format!("{id}: {op} refused in the data folder"));
        return Err(DATA_DIR_REFUSAL.into());
    }
    Ok(path)
}

/// `write_checked` (which follows a symlink to its target) on a path `open` gave.
fn write_at(id: &str, own: &Path, path: &Path, bytes: &[u8]) -> Result<(), String> {
    write_checked(path, bytes, &crate::store::data_dir(), own).inspect_err(|e| {
        if e == DATA_DIR_REFUSAL {
            crate::diag::warn("plugins", format!("{id}: write refused in the data folder"));
        }
    })
}

/// Runs a command's body on the blocking pool (see the module note), never a Tokio worker.
async fn blocking<T: Send + 'static>(
    body: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(body)
        .await
        .map_err(|e| format!("file task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_paths(id: String, store: State<'_, Arc<Store>>) -> Result<PluginPaths, String> {
    let store = store.inner().clone();
    blocking(move || {
        let own = gate(&id, &store)?;
        Ok(PluginPaths {
            plugin: own.to_string_lossy().into_owned(),
            home: home().to_string_lossy().into_owned(),
            temp: std::env::temp_dir().to_string_lossy().into_owned(),
        })
    })
    .await
}

#[tauri::command]
pub async fn plugin_fs_read_text(
    id: String,
    path: String,
    store: State<'_, Arc<Store>>,
) -> Result<String, String> {
    let store = store.inner().clone();
    blocking(move || {
        let (_, path) = open(&id, &store, &path)?;
        read_text_file(&path)
    })
    .await
}

/// The file's bytes as base64.
#[tauri::command]
pub async fn plugin_fs_read_bytes(
    id: String,
    path: String,
    store: State<'_, Arc<Store>>,
) -> Result<String, String> {
    let store = store.inner().clone();
    blocking(move || {
        let (_, path) = open(&id, &store, &path)?;
        Ok(base64::engine::general_purpose::STANDARD.encode(read_bytes_file(&path)?))
    })
    .await
}

#[tauri::command]
pub async fn plugin_fs_write_text(
    id: String,
    path: String,
    text: String,
    store: State<'_, Arc<Store>>,
) -> Result<(), String> {
    let store = store.inner().clone();
    blocking(move || {
        let (own, path) = open(&id, &store, &path)?;
        write_at(&id, &own, &path, text.as_bytes())
    })
    .await
}

#[tauri::command]
pub async fn plugin_fs_write_bytes(
    id: String,
    path: String,
    base64: String,
    store: State<'_, Arc<Store>>,
) -> Result<(), String> {
    let store = store.inner().clone();
    blocking(move || {
        let (own, path) = open(&id, &store, &path)?;
        write_at(&id, &own, &path, &decode_capped(&base64)?)
    })
    .await
}

#[tauri::command]
pub async fn plugin_fs_list(
    id: String,
    path: String,
    store: State<'_, Arc<Store>>,
) -> Result<Vec<FsEntry>, String> {
    let store = store.inner().clone();
    blocking(move || {
        let (_, path) = open(&id, &store, &path)?;
        list_dir(&path)
    })
    .await
}

#[tauri::command]
pub async fn plugin_fs_stat(
    id: String,
    path: String,
    store: State<'_, Arc<Store>>,
) -> Result<Option<FsStat>, String> {
    let store = store.inner().clone();
    blocking(move || {
        let (_, path) = open(&id, &store, &path)?;
        stat_path(&path)
    })
    .await
}

#[tauri::command]
pub async fn plugin_fs_mkdir(
    id: String,
    path: String,
    store: State<'_, Arc<Store>>,
) -> Result<(), String> {
    let store = store.inner().clone();
    blocking(move || {
        let path = open_for_write(&id, &store, &path, "mkdir")?;
        make_dir(&path)
    })
    .await
}

#[tauri::command]
pub async fn plugin_fs_remove(
    id: String,
    path: String,
    recursive: bool,
    store: State<'_, Arc<Store>>,
) -> Result<(), String> {
    let store = store.inner().clone();
    blocking(move || {
        let (own, path) = open(&id, &store, &path)?;
        remove_checked(&path, recursive, &crate::store::data_dir(), &own, &home()).inspect_err(
            |e| {
                if [DATA_DIR_REFUSAL, HOLDS_DATA_DIR, HOME_REFUSAL, ROOT_REFUSAL]
                    .contains(&e.as_str())
                {
                    crate::diag::warn("plugins", format!("{id}: remove refused"));
                }
            },
        )
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("conduit-native-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // macOS: /tmp and /var are links into /private. Not on Windows, where
        // canonicalize gives a `\\?\` path in which "a/b" is one name, not two;
        // `write_allowed` resolves both sides itself, so it needs no help there.
        if cfg!(unix) {
            dir.canonicalize().unwrap()
        } else {
            dir
        }
    }

    struct Layout {
        root: PathBuf,
        data: PathBuf,
        own: PathBuf,
        outside: PathBuf,
    }

    fn layout() -> Layout {
        let root = temp_root();
        let data = root.join("data");
        let own = data.join("plugins/me");
        std::fs::create_dir_all(&own).unwrap();
        std::fs::create_dir_all(data.join("plugins/other")).unwrap();
        std::fs::write(data.join("state.json"), "{}").unwrap();
        let outside = root.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        Layout {
            root,
            data,
            own,
            outside,
        }
    }

    #[test]
    fn expands_home_and_refuses_relative() {
        // "/home/u" has no drive, so it is not absolute on Windows.
        let home = if cfg!(windows) {
            Path::new(r"C:\home\u")
        } else {
            Path::new("/home/u")
        };
        assert_eq!(expand_path("~", home).unwrap(), home.to_path_buf());
        assert_eq!(
            expand_path("~/notes/a.md", home).unwrap(),
            home.join("notes").join("a.md")
        );
        assert!(expand_path("notes/a.md", home).is_err());
        assert!(expand_path("", home).is_err());
        assert!(expand_path("~other/x", home).is_err());
        // No home known: "~" cannot become an absolute path.
        assert!(expand_path("~/x", Path::new("")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn absolute_paths_pass_through() {
        let home = Path::new("/home/u");
        assert_eq!(
            expand_path("/etc/hosts", home).unwrap(),
            PathBuf::from("/etc/hosts")
        );
    }

    #[cfg(windows)]
    #[test]
    fn drive_and_unc_paths_are_absolute() {
        let home = Path::new(r"C:\Users\u");
        assert_eq!(
            expand_path(r"C:\x\y.txt", home).unwrap(),
            PathBuf::from(r"C:\x\y.txt")
        );
        assert!(expand_path(r"\\server\share\x", home).is_ok());
        assert_eq!(expand_path(r"~\notes", home).unwrap(), home.join("notes"));
        assert!(expand_path(r"\x", home).is_err()); // no drive
    }

    #[test]
    fn writes_into_the_data_dir_are_refused_except_the_plugins_own_folder() {
        let Layout {
            root,
            data,
            own,
            outside,
        } = layout();
        assert!(write_allowed(&outside.join("a.txt"), &data, &own));
        assert!(write_allowed(&own.join("cache/a.txt"), &data, &own)); // parent does not exist yet
        assert!(!write_allowed(&data.join("state.json"), &data, &own));
        assert!(!write_allowed(
            &data.join("plugins/other/main.js"),
            &data,
            &own
        ));
        assert!(!write_allowed(&data.join("new/deeper/x"), &data, &own));
        assert!(!write_allowed(&data, &data, &own));
        // `..` is refused outright, wherever it would lead. (An interior `.` is
        // dropped by `Path::components`, so it names the same path anyway.)
        assert!(!write_allowed(&own.join("../other/main.js"), &data, &own));
        assert!(!write_allowed(
            &outside.join("../outside/a.txt"),
            &data,
            &own
        ));
        // A case-insensitive disk must not be a way round the refusal.
        let upper = PathBuf::from(data.to_string_lossy().to_uppercase());
        assert!(!write_allowed(&upper.join("STATE.JSON"), &data, &own));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_into_the_data_dir_is_seen() {
        let Layout {
            root,
            data,
            own,
            outside,
        } = layout();
        std::os::unix::fs::symlink(&data, outside.join("link")).unwrap();
        assert!(!write_allowed(
            &outside.join("link/state.json"),
            &data,
            &own
        ));
        assert!(!write_allowed(&outside.join("link/new/x"), &data, &own));
        // A link pointing at the data dir is itself refused (it resolves there).
        assert!(!write_allowed(&outside.join("link"), &data, &own));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_inside_the_data_dir_pointing_out_is_still_inside() {
        let Layout {
            root,
            data,
            own,
            outside,
        } = layout();
        std::fs::write(outside.join("x"), "").unwrap();
        std::os::unix::fs::symlink(outside.join("x"), data.join("away")).unwrap();
        // Replacing or removing the link changes the data dir, whatever it points at.
        assert!(!write_allowed(&data.join("away"), &data, &own));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn text_round_trip_and_size_cap() {
        let root = temp_root();
        let f = root.join("a.txt");
        write_text_file(&f, "hello\nworld").unwrap();
        assert_eq!(read_text_file(&f).unwrap(), "hello\nworld");
        write_bytes_file(&f, &[0, 1, 2, 255]).unwrap();
        assert_eq!(read_bytes_file(&f).unwrap(), vec![0, 1, 2, 255]);

        let big = root.join("big.bin");
        let file = std::fs::File::create(&big).unwrap();
        file.set_len(MAX_FILE_BYTES + 1).unwrap();
        drop(file);
        assert!(read_text_file(&big).is_err());
        assert!(read_bytes_file(&big).is_err());
        let exact = root.join("exact.bin");
        let file = std::fs::File::create(&exact).unwrap();
        file.set_len(MAX_FILE_BYTES).unwrap();
        drop(file);
        assert_eq!(
            read_bytes_file(&exact).unwrap().len() as u64,
            MAX_FILE_BYTES
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn read_text_rejects_invalid_utf8() {
        let root = temp_root();
        let f = root.join("bad.txt");
        std::fs::write(&f, [0xff, 0xfe]).unwrap();
        let err = read_text_file(&f).unwrap_err();
        assert!(err.contains("readBytes"), "{err}");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn errors_name_the_operation_and_path() {
        let root = temp_root();
        let missing = root.join("missing.txt");
        let err = read_text_file(&missing).unwrap_err();
        assert!(err.starts_with("could not read "), "{err}");
        assert!(err.contains("missing.txt"), "{err}");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn list_is_sorted_and_stat_of_nothing_is_none() {
        let root = temp_root();
        std::fs::write(root.join("b.txt"), "bb").unwrap();
        std::fs::create_dir(root.join("a")).unwrap();
        let entries = list_dir(&root).unwrap();
        let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["a", "b.txt"]);
        assert!(entries[0].is_dir && !entries[0].is_file && !entries[0].is_symlink);
        assert!(entries[1].is_file && !entries[1].is_dir);

        assert!(stat_path(&root.join("missing")).unwrap().is_none());
        let s = stat_path(&root.join("b.txt")).unwrap().unwrap();
        assert!(s.is_file && !s.is_dir && !s.is_symlink);
        assert_eq!(s.size, 2);
        assert!(s.modified_ms.unwrap() > 0);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn stat_and_list_do_not_follow_links() {
        let root = temp_root();
        std::fs::create_dir(root.join("d")).unwrap();
        std::os::unix::fs::symlink(root.join("d"), root.join("l")).unwrap();
        let s = stat_path(&root.join("l")).unwrap().unwrap();
        assert!(s.is_symlink && !s.is_dir);
        let entries = list_dir(&root).unwrap();
        let l = entries.iter().find(|e| e.name == "l").unwrap();
        assert!(l.is_symlink && !l.is_dir);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn mkdir_creates_parents() {
        let root = temp_root();
        make_dir(&root.join("a/b/c")).unwrap();
        assert!(root.join("a/b/c").is_dir());
        make_dir(&root.join("a/b/c")).unwrap(); // already there is fine
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn remove_needs_recursive_for_a_full_directory() {
        let root = temp_root();
        let d = root.join("d");
        std::fs::create_dir(&d).unwrap();
        std::fs::write(d.join("x"), "x").unwrap();
        assert!(remove_path(&d, false).is_err());
        assert!(d.join("x").exists());
        remove_path(&d, true).unwrap();
        assert!(!d.exists());

        let empty = root.join("e");
        std::fs::create_dir(&empty).unwrap();
        remove_path(&empty, false).unwrap();
        assert!(!empty.exists());

        let f = root.join("f");
        std::fs::write(&f, "").unwrap();
        remove_path(&f, false).unwrap();
        assert!(!f.exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn remove_takes_a_link_not_its_target() {
        let root = temp_root();
        let d = root.join("d");
        std::fs::create_dir(&d).unwrap();
        std::fs::write(d.join("keep"), "k").unwrap();
        let l = root.join("l");
        std::os::unix::fs::symlink(&d, &l).unwrap();
        // Recursive through a link to a folder is refused.
        assert!(remove_path(&l, true).is_err());
        assert!(d.join("keep").exists());
        remove_path(&l, false).unwrap();
        assert!(std::fs::symlink_metadata(&l).is_err());
        assert!(d.join("keep").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn write_needs_an_existing_parent_and_leaves_no_temp_file() {
        let root = temp_root();
        assert!(write_text_file(&root.join("nope/a.txt"), "x").is_err());
        assert!(!root.join("nope").exists());
        write_text_file(&root.join("a.txt"), "one").unwrap();
        write_text_file(&root.join("a.txt"), "two").unwrap();
        assert_eq!(std::fs::read_to_string(root.join("a.txt")).unwrap(), "two");
        let left: Vec<String> = std::fs::read_dir(&root)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(left, ["a.txt"]);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn overwriting_keeps_the_files_mode() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp_root();
        let f = root.join("run.sh");
        std::fs::write(&f, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o755)).unwrap();
        write_text_file(&f, "#!/bin/sh\necho hi\n").unwrap();
        let mode = std::fs::metadata(&f).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o755);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn gate_refuses_in_safe_mode_and_passes_refusals_through() {
        assert_eq!(
            gate_decision(true, Ok(())).unwrap_err(),
            "plugins are off for this launch"
        );
        assert_eq!(
            gate_decision(true, Err("the plugin is not enabled".into())).unwrap_err(),
            "plugins are off for this launch"
        );
        assert_eq!(
            gate_decision(false, Err("the plugin is not enabled".into())).unwrap_err(),
            "the plugin is not enabled"
        );
        assert!(gate_decision(false, Ok(())).is_ok());
    }

    /// root/home with root/home/conduit-data as the data dir (an ancestor chain
    /// like `~/Library/Application Support/ConduitTauri`).
    fn home_layout() -> (PathBuf, PathBuf, PathBuf, PathBuf) {
        let root = temp_root();
        let home = root.join("home");
        let data = home.join("support").join("data");
        let own = data.join("plugins").join("me");
        std::fs::create_dir_all(own.join("cache")).unwrap();
        std::fs::write(data.join("state.json"), "{}").unwrap();
        std::fs::create_dir_all(home.join("notes").join("old")).unwrap();
        (root, home, data, own)
    }

    #[test]
    fn remove_refuses_home_roots_and_ancestors_of_the_data_dir() {
        let (root, home, data, own) = home_layout();
        assert_eq!(
            remove_allowed(&home, &data, &own, &home).unwrap_err(),
            "a plugin cannot remove your home folder"
        );
        let ancestor_msg =
            "that folder contains Conduit's own data folder; a plugin cannot remove it";
        assert_eq!(
            remove_allowed(&home.join("support"), &data, &own, &home).unwrap_err(),
            ancestor_msg
        );
        assert_eq!(
            remove_allowed(&data, &data, &own, &home).unwrap_err(),
            DATA_DIR_REFUSAL
        );
        assert_eq!(
            remove_allowed(&data.join("state.json"), &data, &own, &home).unwrap_err(),
            DATA_DIR_REFUSAL
        );
        // The filesystem root, built from the temp path so it is a drive root on Windows.
        let fs_root = root.ancestors().last().unwrap().to_path_buf();
        assert!(fs_root.parent().is_none());
        assert_eq!(
            remove_allowed(&fs_root, &data, &own, &home).unwrap_err(),
            "a plugin cannot remove a filesystem root"
        );
        assert!(remove_allowed(&home.join("notes"), &data, &own, &home).is_ok());
        assert!(remove_allowed(&own.join("cache"), &data, &own, &home).is_ok());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_root_floor_is_only_for_roots() {
        let root = temp_root();
        let fs_root = root.ancestors().last().unwrap().to_path_buf();
        assert_eq!(
            root_floor(&resolve(&fs_root).unwrap()),
            Some("a plugin cannot remove a filesystem root")
        );
        assert_eq!(root_floor(&resolve(&root).unwrap()), None);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_refused_remove_deletes_nothing() {
        let (root, home, data, own) = home_layout();
        assert!(remove_checked(&home, true, &data, &own, &home).is_err());
        assert!(remove_checked(&home.join("support"), true, &data, &own, &home).is_err());
        assert!(data.join("state.json").exists());
        assert!(home.join("notes").join("old").is_dir());
        remove_checked(&home.join("notes"), true, &data, &own, &home).unwrap();
        assert!(!home.join("notes").exists());
        assert!(data.join("state.json").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn writes_are_capped_like_reads() {
        let root = temp_root();
        let f = root.join("big.bin");
        let too_big = vec![0u8; (MAX_FILE_BYTES + 1) as usize];
        assert_eq!(
            write_bytes_file(&f, &too_big).unwrap_err(),
            "too large: a plugin can write at most 16 MiB at a time"
        );
        assert!(!f.exists());
        write_bytes_file(&f, &too_big[..MAX_FILE_BYTES as usize]).unwrap();
        assert_eq!(std::fs::metadata(&f).unwrap().len(), MAX_FILE_BYTES);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn oversize_base64_is_refused_before_decoding() {
        let max = base64::encoded_len(MAX_FILE_BYTES as usize, true).unwrap();
        assert!(decode_capped(&"A".repeat(max + 4)).is_err());
        // Not valid base64 at all, but long: the length alone refuses it.
        assert_eq!(
            decode_capped(&"!".repeat(max + 1)).unwrap_err(),
            "too large: a plugin can write at most 16 MiB at a time"
        );
        assert_eq!(decode_capped("aGk=").unwrap(), b"hi");
        assert!(decode_capped("!!").is_err());
    }

    #[test]
    fn reads_refuse_a_directory() {
        let root = temp_root();
        let err = read_bytes_file(&root).unwrap_err();
        assert!(err.starts_with("not a regular file: "), "{err}");
        assert!(read_text_file(&root).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn reads_refuse_a_fifo_without_blocking() {
        let root = temp_root();
        let fifo = root.join("pipe");
        let c = std::ffi::CString::new(fifo.to_string_lossy().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
        let (tx, rx) = std::sync::mpsc::channel();
        let p = fifo.clone();
        std::thread::spawn(move || {
            let _ = tx.send(read_bytes_file(&p));
        });
        let got = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("reading a FIFO blocked");
        assert!(got.unwrap_err().starts_with("not a regular file: "));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_read_only_target_is_refused_and_leaves_no_temp_file() {
        let root = temp_root();
        let f = root.join("ro.txt");
        std::fs::write(&f, "keep").unwrap();
        let mut perms = std::fs::metadata(&f).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&f, perms.clone()).unwrap();
        let err = write_text_file(&f, "new").unwrap_err();
        assert!(err.ends_with(": the file is read-only"), "{err}");
        assert!(err.starts_with("could not write "), "{err}");
        let names: Vec<String> = std::fs::read_dir(&root)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["ro.txt"]);
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&f, perms).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "keep");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_write_to_a_symlink_writes_through_it_and_keeps_the_link() {
        let Layout {
            root,
            data,
            own,
            outside,
        } = layout();
        let real = outside.join("repo-zshrc");
        std::fs::write(&real, "old").unwrap();
        let link = outside.join(".zshrc");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        write_checked(&link, b"new", &data, &own).unwrap();
        assert!(std::fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(std::fs::read_link(&link).unwrap(), real);
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "new");
        // The atomic temp file lived beside the target and is gone.
        let names: Vec<String> = std::fs::read_dir(&outside)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names.len(), 2, "{names:?}");

        // A link that does not resolve yet: the write creates its target.
        let later = outside.join("later.txt");
        let dangling = outside.join("dangling");
        std::os::unix::fs::symlink(&later, &dangling).unwrap();
        write_checked(&dangling, b"made", &data, &own).unwrap();
        assert!(std::fs::symlink_metadata(&dangling)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(std::fs::read_to_string(&later).unwrap(), "made");

        // A link leading into the data folder is refused and changes nothing.
        let sneaky = outside.join("sneaky");
        std::os::unix::fs::symlink(data.join("state.json"), &sneaky).unwrap();
        assert_eq!(
            write_checked(&sneaky, b"x", &data, &own).unwrap_err(),
            DATA_DIR_REFUSAL
        );
        let dangling_in = outside.join("dangling-in");
        std::os::unix::fs::symlink(data.join("new.json"), &dangling_in).unwrap();
        assert_eq!(
            write_checked(&dangling_in, b"x", &data, &own).unwrap_err(),
            DATA_DIR_REFUSAL
        );
        assert!(!data.join("new.json").exists());
        assert_eq!(
            std::fs::read_to_string(data.join("state.json")).unwrap(),
            "{}"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
