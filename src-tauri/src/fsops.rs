//! Filesystem access for the Files tab + file viewer (reads, and the editor's atomic writes).

use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

/// List a directory's entries (dirs first, then files; alphabetical). Hidden
/// dotfiles are included (like the screenshot) but `.git` is skipped as noise.
pub fn list_dir(dir: &str) -> Vec<DirEntry> {
    let mut entries: Vec<DirEntry> = Vec::new();
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name == ".git" {
                continue;
            }
            let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            entries.push(DirEntry {
                name,
                path: e.path().to_string_lossy().into_owned(),
                is_dir,
            });
        }
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    entries
}

/// Quick Open's fallback when the project isn't a git repo: a bounded recursive
/// walk. Depth/entry caps keep a mistakenly-opened $HOME from hanging the palette;
/// the heavy well-known noise dirs are skipped outright.
const WALK_DEPTH: usize = 6;
const WALK_SKIP: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    ".venv",
    "__pycache__",
];

pub fn walk_files(dir: &str, cap: usize) -> Vec<String> {
    fn rec(base: &Path, dir: &Path, depth: usize, cap: usize, out: &mut Vec<String>) {
        if depth > WALK_DEPTH || out.len() >= cap {
            return;
        }
        let Ok(rd) = fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            if out.len() >= cap {
                return;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir {
                if !WALK_SKIP.contains(&name.as_str()) && !name.starts_with('.') {
                    rec(base, &e.path(), depth + 1, cap, out);
                }
            } else if let Ok(rel) = e.path().strip_prefix(base) {
                out.push(rel.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    let mut out = Vec::new();
    rec(Path::new(dir), Path::new(dir), 0, cap, &mut out);
    out
}

// ---- read contract --------------------------------------------------------

/// Fully editable up to 8 MB.
const EDIT_CAP: usize = 8 * 1024 * 1024;
/// Loaded (read-only) up to 24 MB; beyond this the first 24 MB is shown, truncated.
const HARD_CAP: usize = 24 * 1024 * 1024;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub content: String,
    pub truncated: bool,
    pub binary: bool,
    /// Buffer must never be written back (binary / oversized / truncated / non-UTF-8).
    pub read_only: bool,
    /// True on-disk size in bytes (metadata, not the possibly-truncated read length).
    pub size: u64,
    /// Modification time in fractional epoch-milliseconds (sub-ms nanos precision).
    pub mtime_ms: f64,
    /// Some(msg) on read failure — content stays empty so no message leaks into a buffer.
    pub error: Option<String>,
}

/// Modification time as fractional epoch-ms. Computed identically here, in `write_file`,
/// and (Phase 2) `stat_file`, so JS `{mtimeMs,size}` baselines compare equal.
pub(crate) fn mtime_ms_of(meta: &fs::Metadata) -> f64 {
    match meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
    {
        Some(d) => d.as_secs() as f64 * 1000.0 + d.subsec_nanos() as f64 / 1_000_000.0,
        None => 0.0,
    }
}

/// A number no other caller in this process gets. Test directories were named by the
/// clock alone; macOS reports it in microseconds, so two tests starting together shared a
/// directory and one removed it under the other (about one run in three failed).
#[cfg(test)]
pub(crate) fn test_serial() -> usize {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

pub(crate) struct Classified {
    pub(crate) content: String,
    pub(crate) truncated: bool,
    pub(crate) binary: bool,
    pub(crate) read_only: bool,
}

/// Pure classification of already-read bytes into the editor text payload — split out so
/// tiering / UTF-8 / binary rules are unit-testable without the filesystem. `size` is the
/// TRUE on-disk length (drives the 8/24 MB tiers); `data` is what was read (capped at
/// HARD_CAP by the caller).
pub(crate) fn classify(data: &[u8], size: u64) -> Classified {
    // Crude binary sniff: a NUL byte in the first 8 KB.
    let sniff = &data[..data.len().min(8192)];
    if sniff.contains(&0) {
        return Classified {
            content: "(binary file — not shown)".into(),
            truncated: false,
            binary: true,
            read_only: true,
        };
    }
    // Oversized: keep the first 24 MB, read-only + truncated (lossy: a cut can split a codepoint).
    if size as usize > HARD_CAP {
        let slice = &data[..data.len().min(HARD_CAP)];
        return Classified {
            content: String::from_utf8_lossy(slice).into_owned(),
            truncated: true,
            binary: false,
            read_only: true,
        };
    }
    // Strict UTF-8: invalid bytes get a lossy PREVIEW and are never editable, so a
    // Latin-1/CP-1252 file can't be re-saved with U+FFFD substitutions destroying the original.
    match std::str::from_utf8(data) {
        Ok(s) => Classified {
            content: s.to_owned(),
            truncated: false,
            binary: false,
            read_only: size as usize > EDIT_CAP, // 8..=24 MB: loaded but read-only
        },
        Err(_) => Classified {
            content: String::from_utf8_lossy(data).into_owned(),
            truncated: false,
            binary: false,
            read_only: true,
        },
    }
}

/// Read a file for the editor. Infallible at the IPC layer: on failure `error` is set and
/// `content` stays empty.
pub fn read_file(path: &str) -> FileContent {
    let meta = match fs::metadata(path) {
        Ok(m) => m,
        Err(e) => return err_content(format!("could not read file: {e}")),
    };
    let size = meta.len();
    let mtime_ms = mtime_ms_of(&meta);

    // Read at most HARD_CAP bytes so a giant file never exhausts memory.
    let mut data = Vec::new();
    match fs::File::open(path) {
        Ok(f) => {
            if let Err(e) = f.take(HARD_CAP as u64).read_to_end(&mut data) {
                return err_content(format!("could not read file: {e}"));
            }
        }
        Err(e) => return err_content(format!("could not read file: {e}")),
    }

    let c = classify(&data, size);
    FileContent {
        content: c.content,
        truncated: c.truncated,
        binary: c.binary,
        read_only: c.read_only,
        size,
        mtime_ms,
        error: None,
    }
}

fn err_content(msg: String) -> FileContent {
    FileContent {
        content: String::new(),
        truncated: false,
        binary: false,
        read_only: true,
        size: 0,
        mtime_ms: 0.0,
        error: Some(msg),
    }
}

// ---- raw-bytes read (image preview) ----------------------------------------

/// Cap for `read_file_base64`, well under the text HARD_CAP — a 16 MB file already
/// becomes a ~21 MB base64 string over IPC.
const IMAGE_CAP: u64 = 16 * 1024 * 1024;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileBase64 {
    pub base64: String,
    pub size: u64,
}

/// Read a file's raw bytes base64-encoded (STANDARD engine, same as pty.rs frames).
/// Fallible at the IPC layer: the caller shows the error string in the preview pane.
/// The cap is enforced on the BYTES ACTUALLY READ (`take`, like `read_file`'s
/// HARD_CAP) — a pre-read metadata check alone is a TOCTOU hole: a file that grows
/// (or a symlink to an unbounded stream) between stat and read would otherwise be
/// read to EOF without limit.
pub fn read_file_base64(path: &str) -> Result<FileBase64, String> {
    use base64::Engine;
    let f = fs::File::open(path).map_err(|e| format!("could not read file: {e}"))?;
    let mut data = Vec::new();
    f.take(IMAGE_CAP + 1)
        .read_to_end(&mut data)
        .map_err(|e| format!("could not read file: {e}"))?;
    if data.len() as u64 > IMAGE_CAP {
        return Err(format!(
            "file is too large to preview (limit {} MB)",
            IMAGE_CAP / (1024 * 1024)
        ));
    }
    let size = data.len() as u64;
    Ok(FileBase64 {
        base64: base64::engine::general_purpose::STANDARD.encode(&data),
        size,
    })
}

// ---- write contract (atomic, std-only) ------------------------------------

/// Size + mtime of a path. Shared by `write_file` (returns it, `exists:true`) and the
/// Phase 2 `stat_file`. `mtime_ms`/`size` are 0 and `exists:false` when the path is gone.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub mtime_ms: f64,
    pub size: u64,
    pub exists: bool,
}

/// What the editor believes is on disk: the stat it read the buffer at. Both zero means
/// "no file" (the person chose to keep the buffer of a deleted file; a save recreates it).
#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExpectedStat {
    pub mtime_ms: f64,
    pub size: u64,
}

/// The file is not the one the editor read. The frontend matches these exact strings.
pub const SAVE_CONFLICT: &str = "CONDUIT_SAVE_CONFLICT";
/// The file the editor read is gone.
pub const SAVE_MISSING: &str = "CONDUIT_SAVE_MISSING";

/// How far two readings of one modification time may differ and still be the same file,
/// in milliseconds. The expected stat makes a round trip through JSON, and `serde_json`
/// (without its `float_roundtrip` feature) may parse a float one unit in the last place
/// off: about 0.0002 ms at today's epoch. Compared exactly, EVERY save was refused as a
/// conflict. Ten microseconds is far above that error and far below any real rewrite.
pub(crate) const MTIME_SLACK_MS: f64 = 0.01;

fn same_mtime(a: f64, b: f64) -> bool {
    (a - b).abs() < MTIME_SLACK_MS
}

/// May a save that expects `expected` replace a file whose stat is `current`? Pure, so the
/// rule is tested without a filesystem. `None` is the person's explicit "write mine".
pub(crate) fn save_allowed(
    current: FileStat,
    expected: Option<ExpectedStat>,
) -> Result<(), &'static str> {
    let Some(e) = expected else { return Ok(()) };
    let expects_none = e.mtime_ms == 0.0 && e.size == 0;
    match (current.exists, expects_none) {
        (false, true) => Ok(()),
        (false, false) => Err(SAVE_MISSING),
        (true, true) => Err(SAVE_CONFLICT),
        (true, false) if same_mtime(current.mtime_ms, e.mtime_ms) && current.size == e.size => {
            Ok(())
        }
        (true, false) => Err(SAVE_CONFLICT),
    }
}

/// `write_file`, refused when the file is no longer the one the editor read. An agent, a
/// formatter or a `git checkout` can rewrite an open file between two polls of the
/// watcher; without this a save (and above all an autosave) silently replaced their work.
/// The check and the rename are not one atomic step: a write landing in between is still
/// lost. It closes the seconds-wide window, not the microseconds-wide one.
pub fn write_file_checked(
    path: &str,
    content: &str,
    expected: Option<ExpectedStat>,
) -> Result<FileStat, String> {
    save_allowed(stat_file(path), expected).map_err(str::to_string)?;
    write_file(path, content)
}

/// Atomically overwrite `path` with `content`. std::fs only. Rejects a missing parent dir
/// (a save must never conjure directories). Writes a sibling temp, fsyncs it, reapplies the
/// target's Unix mode, then `fs::rename`s it into place (atomic same-fs replace). Returns
/// the post-rename stat.
pub fn write_file(path: &str, content: &str) -> Result<FileStat, String> {
    write_bytes(path, content.as_bytes())
}

fn write_bytes(path: &str, content: &[u8]) -> Result<FileStat, String> {
    let target = std::path::Path::new(path);
    let parent = target
        .parent()
        .ok_or_else(|| "path has no parent directory".to_string())?;
    if !parent.is_dir() {
        return Err(format!(
            "parent directory does not exist: {}",
            parent.display()
        ));
    }
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "invalid file name".to_string())?;

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = parent.join(format!(
        ".{name}.conduit-tmp-{}-{nanos}",
        std::process::id()
    ));

    // Write + flush + fsync the temp so a crash can't leave a half-written target.
    {
        let mut f = fs::File::create(&tmp).map_err(|e| format!("create temp failed: {e}"))?;
        f.write_all(content)
            .map_err(|e| format!("write temp failed: {e}"))?;
        f.sync_all()
            .map_err(|e| format!("fsync temp failed: {e}"))?;
    }

    // Reapply the existing file's mode (a fresh temp is 0600 and would strip +x off scripts).
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(target) {
            let _ =
                fs::set_permissions(&tmp, fs::Permissions::from_mode(meta.permissions().mode()));
        }
    }

    // Atomic replace. Clean up the temp on failure so we don't litter.
    if let Err(e) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("atomic rename failed: {e}"));
    }

    let meta = fs::metadata(target).map_err(|e| format!("post-write stat failed: {e}"))?;
    Ok(FileStat {
        mtime_ms: mtime_ms_of(&meta),
        size: meta.len(),
        exists: true,
    })
}

/// Stat a path for the file watcher. Infallible: any error (missing file,
/// permission denied, broken symlink) reports exists=false with zeroed fields.
/// std::fs only — polled ~1500ms (visibility-gated) by useFileWatch.
pub fn stat_file(path: &str) -> FileStat {
    match fs::metadata(path) {
        Ok(meta) => FileStat {
            mtime_ms: mtime_ms_of(&meta),
            size: meta.len(),
            exists: true,
        },
        Err(_) => FileStat {
            mtime_ms: 0.0,
            size: 0,
            exists: false,
        },
    }
}

// ---- Mutating ops (std::fs only; guarded, no clobber) -----------------------

/// Create an empty file. Errors if the target already exists (no clobber).
pub fn create_file(path: &str) -> Result<(), String> {
    if Path::new(path).exists() {
        return Err(format!("already exists: {path}"));
    }
    // create_new also closes the check-then-create race window.
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map(|_| ())
        .map_err(|e| format!("could not create file: {e}"))
}

/// Create a single directory level (parent must already exist). Errors if it exists.
pub fn create_dir(path: &str) -> Result<(), String> {
    if Path::new(path).exists() {
        return Err(format!("already exists: {path}"));
    }
    fs::create_dir(path).map_err(|e| format!("could not create folder: {e}"))
}

/// True only for an existing directory (a file at `path` returns false). Backs the
/// frontend session-dir resolver: a worktree only becomes a session's effective
/// directory once it actually exists on disk.
pub fn dir_exists(path: &str) -> bool {
    Path::new(path).is_dir()
}

/// Rename/move a file or directory. Errors if the destination already exists.
pub fn rename_path(from: &str, to: &str) -> Result<(), String> {
    if Path::new(to).exists() {
        return Err(format!("destination already exists: {to}"));
    }
    fs::rename(from, to).map_err(|e| format!("could not rename: {e}"))
}

/// Permanently delete a file (or a directory and its contents). No trash.
/// Uses symlink_metadata so a symlink is unlinked, never followed/recursed.
pub fn delete_path(path: &str) -> Result<(), String> {
    let md = fs::symlink_metadata(path).map_err(|e| format!("could not stat: {e}"))?;
    if md.is_dir() {
        fs::remove_dir_all(path).map_err(|e| format!("could not delete folder: {e}"))
    } else {
        fs::remove_file(path).map_err(|e| format!("could not delete: {e}"))
    }
}

// ---- terminal path resolution (clickable paths) ---------------------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedPath {
    pub abs_path: String,
    pub line: Option<u32>,
    pub col: Option<u32>,
}

/// Split a terminal token into its path part and optional 1-based line/col. A trailing
/// `:<line>` or `:<line>:<col>` (all-ASCII-digit groups) is stripped; a non-numeric colon
/// suffix (e.g. `foo:bar`) is left as part of the path. Pure — unit-tested without the fs.
pub(crate) fn parse_path_token(token: &str) -> (&str, Option<u32>, Option<u32>) {
    // GitHub-style `path#L12` / `path#L12-L20` / `path#L12C3` (what agents copy from links).
    if let Some(idx) = token.rfind("#L") {
        let tail = &token[idx + 2..];
        let digits: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() && idx > 0 {
            let rest = &tail[digits.len()..];
            let col = rest
                .strip_prefix('C')
                .map(|r| {
                    r.chars()
                        .take_while(|c| c.is_ascii_digit())
                        .collect::<String>()
                })
                .and_then(|d| d.parse::<u32>().ok());
            return (&token[..idx], digits.parse::<u32>().ok(), col);
        }
    }
    parse_colon_suffix(token)
}

fn parse_colon_suffix(token: &str) -> (&str, Option<u32>, Option<u32>) {
    // Peel a single trailing `:<digits>` group off `s`, if present.
    fn peel(s: &str) -> Option<(&str, u32)> {
        let idx = s.rfind(':')?;
        let (head, tail) = s.split_at(idx);
        let num = &tail[1..]; // drop the ':'
        if num.is_empty() || !num.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        num.parse::<u32>().ok().map(|n| (head, n))
    }
    if let Some((head1, n1)) = peel(token) {
        if let Some((head2, n2)) = peel(head1) {
            return (head2, Some(n2), Some(n1)); // head2:line:col
        }
        return (head1, Some(n1), None); // head1:line
    }
    (token, None, None)
}

/// Expand a leading `~` or `~/` to the user's home dir (not `~user`); otherwise unchanged.
fn expand_home(path: &str) -> String {
    if path == "~" {
        if let Some(h) = dirs::home_dir() {
            return h.to_string_lossy().into_owned();
        }
    } else if let Some(rest) = path.strip_prefix("~/") {
        if let Some(h) = dirs::home_dir() {
            return h.join(rest).to_string_lossy().into_owned();
        }
    }
    path.to_string()
}

/// Resolve a path token printed in a terminal into an existing regular file. `base` is the
/// session's working directory (used for relative tokens). Returns None when the token does
/// not resolve to an existing file (canonicalize confirms existence + resolves `..`/symlinks;
/// directories are rejected). Never opens or reads the file.
pub fn resolve_terminal_path(base: &str, token: &str) -> Option<ResolvedPath> {
    let (path_part, line, col) = parse_path_token(token.trim());
    if path_part.is_empty() {
        return None;
    }
    let expanded = expand_home(path_part);
    let joined = if Path::new(&expanded).is_absolute() {
        std::path::PathBuf::from(&expanded)
    } else {
        Path::new(base).join(&expanded)
    };
    // Verify it's an existing regular file. `metadata` follows symlinks for the check, but we
    // deliberately do NOT `canonicalize` the returned path: the rest of the app (FileTree,
    // add_project) keys tabs/models by the raw, non-symlink-resolved path, so canonicalizing
    // here would open a duplicate tab/model for a file under a symlinked ancestor (e.g. macOS
    // /tmp -> /private/tmp). Return the lexically-normalized join (drops `.`, keeps `..` and
    // symlinks) so the path stays in the same namespace the tree uses.
    let joined = if fs::metadata(&joined).is_ok_and(|m| m.is_file()) {
        joined
    } else if Path::new(&expanded).is_absolute() || !suffix_search_allowed(Path::new(base)) {
        return None;
    } else {
        // Agents name files loosely (`store.ts` for `src/store.ts`): look for the one they
        // meant under the session's folder.
        Path::new(base).join(find_by_suffix(Path::new(base), &expanded, |_| false)?)
    };
    let normalized: std::path::PathBuf = joined.components().collect();
    Some(ResolvedPath {
        abs_path: normalized.to_string_lossy().into_owned(),
        line,
        col,
    })
}

// ---- "the file the agent meant" ---------------------------------------------

/// Entries [`find_by_suffix`] may look at before it gives up.
pub const FIND_MAX_ENTRIES: usize = 50_000;
/// How deep [`find_by_suffix`] descends.
pub const FIND_MAX_DEPTH: usize = 16;
/// Folders that are never where a file an agent mentions lives, and are huge.
const FIND_SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "vendor",
    "Pods",
    "DerivedData",
    "__pycache__",
    "venv",
];

/// A walk from the home directory or a filesystem root is a walk of everything: refuse it.
fn suffix_search_allowed(base: &Path) -> bool {
    if base.parent().is_none() || !base.is_absolute() {
        return false;
    }
    match dirs::home_dir() {
        Some(h) => base != h,
        None => true,
    }
}

/// Normalize a loose reference to `/`-separated components, dropping `./`. `None` when it
/// climbs (`..`) or is empty.
fn suffix_parts(rel: &str) -> Option<Vec<String>> {
    let parts: Vec<String> = rel
        .split(['/', '\\'])
        .filter(|p| !p.is_empty() && *p != ".")
        .map(str::to_string)
        .collect();
    if parts.is_empty() || parts.iter().any(|p| p == "..") {
        return None;
    }
    Some(parts)
}

/// Find the regular file under `root` whose relative path ENDS with `rel`
/// (`store.ts` -> `src/store.ts`, `components/A.tsx` -> `src/components/A.tsx`). Breadth
/// first, so the shallowest match wins; ties go to the alphabetically first. Skips links,
/// dot-folders, [`FIND_SKIP_DIRS`] and whatever `skip(name)` names, and is bounded by
/// [`FIND_MAX_ENTRIES`] and [`FIND_MAX_DEPTH`]. Returns the path RELATIVE to `root`.
/// Names compare case-sensitively except on Windows and macOS, whose file systems do not.
pub fn find_by_suffix(
    root: &Path,
    rel: &str,
    skip: impl Fn(&str) -> bool,
) -> Option<std::path::PathBuf> {
    let want = suffix_parts(rel)?;
    let same = |a: &str, b: &str| {
        if cfg!(any(windows, target_os = "macos")) {
            a.eq_ignore_ascii_case(b)
        } else {
            a == b
        }
    };
    let last = want.last()?.clone();
    let mut queue: std::collections::VecDeque<(std::path::PathBuf, usize)> =
        std::collections::VecDeque::from([(std::path::PathBuf::new(), 0)]);
    let mut seen = 0usize;
    while let Some((dir, depth)) = queue.pop_front() {
        let Ok(rd) = fs::read_dir(root.join(&dir)) else {
            continue;
        };
        let mut entries: Vec<(String, fs::FileType)> = rd
            .flatten()
            .filter_map(|e| Some((e.file_name().to_str()?.to_string(), e.file_type().ok()?)))
            .collect();
        entries.sort_by(|a, b| a.0.cmp(&b.0));
        let mut hits = Vec::new();
        for (name, ft) in entries {
            seen += 1;
            if seen > FIND_MAX_ENTRIES {
                return None;
            }
            if ft.is_symlink() || skip(&name) {
                continue;
            }
            let child = dir.join(&name);
            if ft.is_dir() {
                if depth + 1 < FIND_MAX_DEPTH
                    && !name.starts_with('.')
                    && !FIND_SKIP_DIRS.iter().any(|s| same(s, &name))
                {
                    queue.push_back((child, depth + 1));
                }
            } else if ft.is_file() && same(&name, &last) {
                let have: Vec<String> = child
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy().into_owned())
                    .collect();
                if have.len() >= want.len()
                    && have[have.len() - want.len()..]
                        .iter()
                        .zip(&want)
                        .all(|(a, b)| same(a, b))
                {
                    hits.push(child);
                }
            }
        }
        if let Some(first) = hits.into_iter().next() {
            return Some(first);
        }
    }
    None
}

/// Write `base64` bytes to a path the user chose in a save dialog (an image exported from a
/// viewer). Atomic like [`write_file`]; refuses a missing parent.
pub fn write_file_base64(path: &str, data: &str) -> Result<FileStat, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.trim())
        .map_err(|_| "not valid image data".to_string())?;
    write_bytes(path, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fresh unique dir under the OS temp dir (no external crate).
    fn unique_temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "conduit-fsops-{tag}-{}-{nanos}-{}",
            std::process::id(),
            crate::fsops::test_serial()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn classify_small_utf8_is_editable() {
        let c = classify(b"hello world\n", 12);
        assert_eq!(c.content, "hello world\n");
        assert!(!c.binary);
        assert!(!c.read_only);
        assert!(!c.truncated);
    }

    #[test]
    fn classify_nul_is_binary_readonly() {
        let c = classify(b"ab\0cd", 5);
        assert!(c.binary);
        assert!(c.read_only);
        assert!(!c.truncated);
    }

    #[test]
    fn classify_invalid_utf8_is_readonly_preview() {
        // 0xFF/0xFE are invalid UTF-8 with no NUL — the non-UTF-8 (read-only preview) path.
        let c = classify(&[0xff, 0xfe, b'A'], 3);
        assert!(!c.binary);
        assert!(c.read_only);
        assert!(c.content.contains('\u{FFFD}'));
    }

    #[test]
    fn classify_large_tier_is_readonly_not_truncated() {
        // 10 MB on-disk (8..=24 MB tier): loaded but read-only, not truncated.
        let c = classify(b"data", 10 * 1024 * 1024);
        assert!(!c.binary);
        assert!(c.read_only);
        assert!(!c.truncated);
        assert_eq!(c.content, "data");
    }

    #[test]
    fn classify_oversized_is_truncated_readonly() {
        let c = classify(b"data", 30 * 1024 * 1024);
        assert!(c.truncated);
        assert!(c.read_only);
        assert!(!c.binary);
    }

    #[test]
    fn read_file_small_utf8_editable() {
        let dir = unique_temp_dir("read-small");
        let p = dir.join("hello.txt");
        fs::write(&p, b"hi there\n").unwrap();
        let fc = read_file(p.to_str().unwrap());
        assert_eq!(fc.content, "hi there\n");
        assert!(!fc.read_only);
        assert!(!fc.binary);
        assert!(fc.error.is_none());
        assert_eq!(fc.size, 9);
        assert!(fc.mtime_ms > 0.0);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn read_file_missing_sets_error_not_content() {
        let fc = read_file("/no/such/conduit/path/file-xyz.txt");
        assert!(fc.error.is_some());
        assert_eq!(fc.content, "");
    }

    #[test]
    fn a_save_is_refused_when_the_file_is_not_the_one_that_was_read() {
        let on_disk = FileStat {
            mtime_ms: 5.5,
            size: 10,
            exists: true,
        };
        let gone = FileStat {
            mtime_ms: 0.0,
            size: 0,
            exists: false,
        };
        let read = |mtime_ms, size| Some(ExpectedStat { mtime_ms, size });
        assert_eq!(save_allowed(on_disk, read(5.5, 10)), Ok(()));
        assert_eq!(save_allowed(on_disk, read(5.4, 10)), Err(SAVE_CONFLICT));
        assert_eq!(save_allowed(on_disk, read(5.5, 11)), Err(SAVE_CONFLICT));
        assert_eq!(save_allowed(gone, read(5.5, 10)), Err(SAVE_MISSING));
        // One unit in the last place off, as a JSON round trip can leave it: the same file.
        let real = FileStat {
            mtime_ms: 1_765_232_000_123.456_7,
            size: 10,
            exists: true,
        };
        let nudged = f64::from_bits(real.mtime_ms.to_bits() + 1);
        assert_ne!(nudged, real.mtime_ms);
        assert_eq!(save_allowed(real, read(nudged, 10)), Ok(()));
        assert_eq!(
            save_allowed(real, read(real.mtime_ms + 1.0, 10)),
            Err(SAVE_CONFLICT)
        );
        // "Keep buffer" of a deleted file: a save recreates it, unless it came back.
        assert_eq!(save_allowed(gone, read(0.0, 0)), Ok(()));
        assert_eq!(save_allowed(on_disk, read(0.0, 0)), Err(SAVE_CONFLICT));
        // No expectation is the person's own "write mine".
        assert_eq!(save_allowed(on_disk, None), Ok(()));
        assert_eq!(save_allowed(gone, None), Ok(()));
    }

    /// The path the editor's stat really takes: Rust to JSON to the window and back. Counts
    /// how often it comes back as a different float, so the slack is a measured need.
    #[test]
    fn a_stat_survives_the_trip_through_json() {
        let mut inexact = 0;
        for i in 0..2000u64 {
            let mtime_ms = 1_765_232_000_000.0 + i as f64 * 7.123_456_789;
            let sent = serde_json::to_string(&FileStat {
                mtime_ms,
                size: 3,
                exists: true,
            })
            .unwrap();
            let back: ExpectedStat = serde_json::from_str(&sent).unwrap();
            if back.mtime_ms != mtime_ms {
                inexact += 1;
            }
            let current = FileStat {
                mtime_ms,
                size: 3,
                exists: true,
            };
            assert_eq!(save_allowed(current, Some(back)), Ok(()), "refused {sent}");
        }
        eprintln!("inexact round trips: {inexact} of 2000");
    }

    /// The editor's own loop on a real file: read, save with that stat, save again with the
    /// stat the save returned, each stat going through JSON as it does on its way to the
    /// window and back. No save of a file nobody else touched may be refused.
    #[test]
    fn saving_the_same_file_again_and_again_is_never_a_conflict() {
        fn through_json<T: Serialize>(v: &T) -> Option<ExpectedStat> {
            Some(serde_json::from_str(&serde_json::to_string(v).unwrap()).unwrap())
        }
        let dir = unique_temp_dir("write-loop");
        let p = dir.join("loop.php");
        fs::write(&p, b"<?php\n").unwrap();
        let path = p.to_str().unwrap();
        let fc = read_file(path);
        let mut expected =
            through_json(&serde_json::json!({ "mtimeMs": fc.mtime_ms, "size": fc.size }));
        for i in 0..200 {
            let stat = write_file_checked(path, &format!("<?php // {i}\n"), expected)
                .unwrap_or_else(|e| panic!("save {i} refused: {e}"));
            expected =
                through_json(&serde_json::json!({ "mtimeMs": stat.mtime_ms, "size": stat.size }));
        }
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_checked_write_leaves_a_changed_file_alone() {
        let dir = unique_temp_dir("write-checked");
        let p = dir.join("note.txt");
        fs::write(&p, b"theirs").unwrap();
        let path = p.to_str().unwrap();
        let read = stat_file(path);
        let stale = Some(ExpectedStat {
            mtime_ms: read.mtime_ms,
            size: read.size + 1,
        });
        assert_eq!(
            write_file_checked(path, "mine", stale),
            Err(SAVE_CONFLICT.to_string())
        );
        assert_eq!(fs::read_to_string(&p).unwrap(), "theirs");
        let fresh = Some(ExpectedStat {
            mtime_ms: read.mtime_ms,
            size: read.size,
        });
        assert!(write_file_checked(path, "mine", fresh).is_ok());
        assert_eq!(fs::read_to_string(&p).unwrap(), "mine");
        fs::remove_file(&p).unwrap();
        assert_eq!(
            write_file_checked(path, "x", fresh),
            Err(SAVE_MISSING.to_string())
        );
        assert!(!p.exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn write_file_atomic_replace() {
        let dir = unique_temp_dir("write-replace");
        let p = dir.join("note.txt");
        fs::write(&p, b"old contents").unwrap();
        let stat = write_file(p.to_str().unwrap(), "new contents").expect("write ok");
        assert!(stat.exists);
        assert_eq!(stat.size, "new contents".len() as u64);
        assert_eq!(fs::read_to_string(&p).unwrap(), "new contents");
        fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn write_file_preserves_unix_mode() {
        use std::os::unix::fs::PermissionsExt;
        let dir = unique_temp_dir("write-mode");
        let p = dir.join("script.sh");
        fs::write(&p, b"#!/bin/sh\necho hi\n").unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        write_file(p.to_str().unwrap(), "#!/bin/sh\necho bye\n").expect("write ok");
        let mode = fs::metadata(&p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o755);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn write_file_rejects_missing_parent() {
        let dir = unique_temp_dir("write-missing");
        let p = dir.join("ghost-dir").join("file.txt");
        let res = write_file(p.to_str().unwrap(), "data");
        assert!(res.is_err());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn stat_file_reports_existing_and_missing() {
        // Real file: exists=true, size == bytes written, mtime_ms populated.
        let p = std::env::temp_dir().join(format!("conduit-stat-{}.txt", std::process::id()));
        std::fs::write(&p, b"hello").unwrap();
        let s = stat_file(p.to_str().unwrap());
        assert!(s.exists);
        assert_eq!(s.size, 5);
        assert!(s.mtime_ms > 0.0);

        // Missing path: exists=false with zeroed fields.
        std::fs::remove_file(&p).unwrap();
        let gone = stat_file(p.to_str().unwrap());
        assert!(!gone.exists);
        assert_eq!(gone.size, 0);
        assert_eq!(gone.mtime_ms, 0.0);
    }

    #[test]
    fn dir_exists_true_for_directory() {
        let dir = unique_temp_dir("direxists");
        assert!(dir_exists(dir.to_str().unwrap()));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn dir_exists_false_for_missing_path() {
        let dir = unique_temp_dir("direxists-missing");
        let missing = dir.join("nope");
        assert!(!dir_exists(missing.to_str().unwrap()));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn dir_exists_false_for_file() {
        let dir = unique_temp_dir("direxists-file");
        let file = dir.join("f.txt");
        fs::write(&file, b"x").unwrap();
        assert!(!dir_exists(file.to_str().unwrap()));
        fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(test)]
mod crud_tests {
    use super::*;
    use std::path::PathBuf;

    /// Fresh unique scratch dir under the OS temp dir (mirrors `tests::unique_temp_dir`;
    /// no external crate needed).
    fn tmpdir() -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "conduit-fsops-crud-{}-{nanos}-{}",
            std::process::id(),
            crate::fsops::test_serial()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn create_file_makes_file_and_rejects_existing() {
        let d = tmpdir();
        let p = d.join("a.txt");
        assert!(create_file(&s(&p)).is_ok());
        assert!(p.is_file());
        // no clobber: a second create must fail and must not touch existing bytes
        fs::write(&p, b"keep").unwrap();
        assert!(create_file(&s(&p)).is_err());
        assert_eq!(fs::read(&p).unwrap(), b"keep");
        fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn create_dir_single_level_and_rejects_existing() {
        let d = tmpdir();
        let sub = d.join("nested");
        assert!(create_dir(&s(&sub)).is_ok());
        assert!(sub.is_dir());
        assert!(create_dir(&s(&sub)).is_err()); // already exists
                                                // single level only — a missing intermediate parent must fail (NOT create_dir_all)
        let deep = d.join("x").join("y");
        assert!(create_dir(&s(&deep)).is_err());
        fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn rename_moves_files_and_dirs_and_rejects_existing_dest() {
        let d = tmpdir();
        let a = d.join("a.txt");
        let b = d.join("b.txt");
        fs::write(&a, b"hi").unwrap();
        assert!(rename_path(&s(&a), &s(&b)).is_ok());
        assert!(!a.exists() && b.is_file());
        // dest exists -> refuse; source preserved, dest untouched
        let c = d.join("c.txt");
        fs::write(&c, b"c").unwrap();
        assert!(rename_path(&s(&c), &s(&b)).is_err());
        assert!(c.is_file());
        assert_eq!(fs::read(&b).unwrap(), b"hi");
        // also works for directories
        let dir1 = d.join("dir1");
        fs::create_dir(&dir1).unwrap();
        let dir2 = d.join("dir2");
        assert!(rename_path(&s(&dir1), &s(&dir2)).is_ok());
        assert!(dir2.is_dir() && !dir1.exists());
        fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn delete_removes_files_and_dirs_recursively() {
        let d = tmpdir();
        let f = d.join("f.txt");
        fs::write(&f, b"x").unwrap();
        assert!(delete_path(&s(&f)).is_ok());
        assert!(!f.exists());
        // directories are removed recursively
        let sub = d.join("sub");
        fs::create_dir(&sub).unwrap();
        fs::write(sub.join("inner.txt"), b"y").unwrap();
        assert!(delete_path(&s(&sub)).is_ok());
        assert!(!sub.exists());
        // a missing path is an error
        assert!(delete_path(&s(&d.join("nope"))).is_err());
        fs::remove_dir_all(&d).ok();
    }
}

#[cfg(test)]
mod resolve_tests {
    use super::*;

    /// Fresh unique scratch dir under the OS temp dir (mirrors the other test modules).
    fn tmpdir() -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "conduit-fsops-resolve-{}-{nanos}-{}",
            std::process::id(),
            crate::fsops::test_serial()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parse_token_variants() {
        assert_eq!(parse_path_token("src/a.ts"), ("src/a.ts", None, None));
        assert_eq!(
            parse_path_token("src/a.ts:45"),
            ("src/a.ts", Some(45), None)
        );
        assert_eq!(
            parse_path_token("src/a.ts:45:12"),
            ("src/a.ts", Some(45), Some(12))
        );
        assert_eq!(
            parse_path_token("/abs/a.ts:9"),
            ("/abs/a.ts", Some(9), None)
        );
        assert_eq!(parse_path_token("~/a.ts"), ("~/a.ts", None, None));
        // a non-numeric colon suffix stays part of the path (not a line number)
        assert_eq!(parse_path_token("weird:name"), ("weird:name", None, None));
        // an empty/trailing colon group is not a line number either
        assert_eq!(parse_path_token("a.ts:"), ("a.ts:", None, None));
    }

    #[test]
    fn expand_home_variants() {
        let home = dirs::home_dir().expect("home dir");
        // leading ~ and ~/ expand to the home dir
        assert_eq!(expand_home("~"), home.to_string_lossy().into_owned());
        assert_eq!(
            expand_home("~/a/b.ts"),
            home.join("a/b.ts").to_string_lossy().into_owned()
        );
        // absolute and relative paths pass through unchanged
        assert_eq!(expand_home("/abs/x.ts"), "/abs/x.ts");
        assert_eq!(expand_home("rel/x.ts"), "rel/x.ts");
        // ~user is NOT expanded (only a bare ~ or ~/ prefix)
        assert_eq!(expand_home("~bob/x.ts"), "~bob/x.ts");
    }

    #[test]
    fn resolves_relative_against_base_with_line_col() {
        let dir = tmpdir();
        let f = dir.join("hello.txt");
        fs::write(&f, b"hi").unwrap();
        let r = resolve_terminal_path(dir.to_str().unwrap(), "hello.txt:3:2").expect("resolves");
        // Non-canonicalizing: the returned path stays in the same (raw) namespace as `base`.
        assert_eq!(
            r.abs_path,
            dir.join("hello.txt").to_string_lossy().into_owned()
        );
        assert_eq!(r.line, Some(3));
        assert_eq!(r.col, Some(2));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolves_absolute_ignoring_base() {
        let dir = tmpdir();
        let f = dir.join("x.txt");
        fs::write(&f, b"hi").unwrap();
        let r = resolve_terminal_path("/no/such/base", f.to_str().unwrap()).expect("resolves");
        assert_eq!(r.abs_path, f.to_string_lossy().into_owned());
        assert_eq!(r.line, None);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn github_line_anchors() {
        assert_eq!(
            parse_path_token("src/a.ts#L12"),
            ("src/a.ts", Some(12), None)
        );
        assert_eq!(
            parse_path_token("src/a.ts#L12-L20"),
            ("src/a.ts", Some(12), None)
        );
        assert_eq!(
            parse_path_token("src/a.ts#L12C4"),
            ("src/a.ts", Some(12), Some(4))
        );
        assert_eq!(parse_path_token("#L12"), ("#L12", None, None));
        assert_eq!(parse_path_token("a#Lx"), ("a#Lx", None, None));
    }

    #[test]
    fn finds_a_loosely_named_file_shallowest_first() {
        let dir = tmpdir();
        fs::create_dir_all(dir.join("src/components")).unwrap();
        fs::create_dir_all(dir.join("lib/deep/components")).unwrap();
        fs::create_dir_all(dir.join("node_modules/x")).unwrap();
        fs::create_dir_all(dir.join(".hidden")).unwrap();
        fs::write(dir.join("src/store.ts"), b"").unwrap();
        fs::write(dir.join("src/components/A.tsx"), b"").unwrap();
        fs::write(dir.join("lib/deep/components/A.tsx"), b"").unwrap();
        fs::write(dir.join("node_modules/x/only.ts"), b"").unwrap();
        fs::write(dir.join(".hidden/secret.ts"), b"").unwrap();
        let find = |r: &str| find_by_suffix(&dir, r, |_| false);
        assert_eq!(
            find("store.ts"),
            Some(Path::new("src/store.ts").to_path_buf())
        );
        assert_eq!(
            find("components/A.tsx"),
            Some(Path::new("src/components/A.tsx").to_path_buf())
        );
        assert_eq!(
            find("deep/components/A.tsx"),
            Some(Path::new("lib/deep/components/A.tsx").to_path_buf())
        );
        assert_eq!(
            find("./src/store.ts"),
            Some(Path::new("src/store.ts").to_path_buf())
        );
        assert_eq!(find("only.ts"), None, "node_modules is skipped");
        assert_eq!(find("secret.ts"), None, "dot-folders are skipped");
        assert_eq!(find("../store.ts"), None, "never climbs");
        assert_eq!(find("tore.ts"), None, "whole names only");
        assert_eq!(find_by_suffix(&dir, "store.ts", |n| n == "src"), None);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn terminal_path_falls_back_to_the_file_the_agent_meant() {
        let dir = tmpdir();
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(dir.join("src/store.ts"), b"x").unwrap();
        let r = resolve_terminal_path(dir.to_str().unwrap(), "store.ts:7").expect("resolves");
        assert_eq!(
            r.abs_path,
            dir.join("src")
                .join("store.ts")
                .to_string_lossy()
                .into_owned()
        );
        assert_eq!(r.line, Some(7));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn no_suffix_search_from_home_or_root() {
        assert!(!suffix_search_allowed(Path::new("/")));
        if let Some(h) = dirs::home_dir() {
            assert!(!suffix_search_allowed(&h));
            assert!(suffix_search_allowed(&h.join("proj")));
        }
        assert!(!suffix_search_allowed(Path::new("rel/dir")));
    }

    #[test]
    fn writes_base64_bytes() {
        let dir = tmpdir();
        let f = dir.join("out.png");
        let st = write_file_base64(f.to_str().unwrap(), "iVBORw0K").unwrap();
        assert_eq!(st.size, 6);
        assert_eq!(fs::read(&f).unwrap(), b"\x89PNG\r\n");
        assert!(write_file_base64(f.to_str().unwrap(), "!!").is_err());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn missing_file_is_none() {
        let dir = tmpdir();
        assert!(resolve_terminal_path(dir.to_str().unwrap(), "nope.txt").is_none());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn directory_is_none() {
        let dir = tmpdir();
        let sub = dir.join("sub");
        fs::create_dir(&sub).unwrap();
        assert!(resolve_terminal_path(dir.to_str().unwrap(), "sub").is_none());
        fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn resolves_keep_symlink_namespace() {
        use std::os::unix::fs::symlink;
        let real = tmpdir();
        fs::write(real.join("f.txt"), b"hi").unwrap();
        // A sibling symlink pointing at the real dir.
        let link = real
            .parent()
            .unwrap()
            .join(format!("conduit-resolve-link-{}", std::process::id()));
        let _ = fs::remove_file(&link);
        symlink(&real, &link).unwrap();
        // Resolve a relative token against the SYMLINK dir as base.
        let r = resolve_terminal_path(link.to_str().unwrap(), "f.txt").expect("resolves");
        // The returned path stays under the symlink dir (not canonicalized to the real dir).
        assert_eq!(
            r.abs_path,
            link.join("f.txt").to_string_lossy().into_owned()
        );
        assert_ne!(
            r.abs_path,
            fs::canonicalize(link.join("f.txt"))
                .unwrap()
                .to_string_lossy()
                .into_owned()
        );
        fs::remove_file(&link).ok();
        fs::remove_dir_all(&real).ok();
    }
}
