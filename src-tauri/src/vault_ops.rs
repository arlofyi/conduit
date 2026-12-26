//! What the Docs view does to vault files: read, create, rename, trash, search.
//!
//! Every path here is vault-relative and goes through `vault_paths`. Nothing in this
//! stage changes a note's TEXT: reading returns the bytes as they are on disk, and the
//! editor (which writes) arrives with its own stat-checked save.

use crate::fsops::mtime_ms_of;
use crate::vault::ObsidianSettings;
use crate::vault_paths::{check_rel, name_of, parent_of, resolve_existing, resolve_new, PathError};
use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

/// A larger note is not opened as text.
pub const MAX_READ_BYTES: u64 = 5 * 1024 * 1024;
/// A larger image is not sent to the view.
pub const MAX_ASSET_BYTES: u64 = 25 * 1024 * 1024;
/// Notes a search returns.
pub const SEARCH_MAX_NOTES: usize = 200;
/// Matching lines kept per note.
pub const SEARCH_MAX_LINES: usize = 5;
/// Characters of a matching line shown.
const SEARCH_LINE_CHARS: usize = 200;

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NoteRead {
    /// The text exactly as on disk (line endings and a BOM included), with the stat it
    /// was read at.
    #[serde(rename_all = "camelCase")]
    Text {
        text: String,
        mtime_ms: f64,
        size: u64,
    },
    /// An iCloud placeholder: the note exists but is not on this computer.
    NotDownloaded,
    TooLarge {
        size: u64,
    },
    NotText,
}

fn exists_msg() -> PathError {
    PathError::Io("Something with that name is already there.".into())
}

/// Where iCloud leaves the placeholder for `rel` when the file is not downloaded.
fn placeholder_for(root: &Path, rel: &str) -> Result<PathBuf, PathError> {
    let parent = resolve_existing(root, parent_of(rel))?;
    Ok(parent.join(format!(".{}.icloud", name_of(rel))))
}

pub fn read_note(root: &Path, rel: &str) -> Result<NoteRead, PathError> {
    if check_rel(rel)?.is_empty() {
        return Err(PathError::Invalid);
    }
    let path = match resolve_existing(root, rel) {
        Ok(p) => p,
        Err(PathError::NotFound) => {
            return if placeholder_for(root, rel).is_ok_and(|p| p.is_file()) {
                Ok(NoteRead::NotDownloaded)
            } else {
                Err(PathError::NotFound)
            };
        }
        Err(e) => return Err(e),
    };
    let meta = fs::metadata(&path)?;
    if !meta.is_file() {
        return Err(PathError::Invalid);
    }
    if meta.len() > MAX_READ_BYTES {
        return Ok(NoteRead::TooLarge { size: meta.len() });
    }
    match String::from_utf8(fs::read(&path)?) {
        Ok(text) => Ok(NoteRead::Text {
            text,
            mtime_ms: mtime_ms_of(&meta),
            size: meta.len(),
        }),
        Err(_) => Ok(NoteRead::NotText),
    }
}

/// The folder a new note goes in when the caller names none: the vault's own setting,
/// falling back to the root when that folder is missing or not allowed.
fn default_note_folder(root: &Path, settings: &ObsidianSettings, active: Option<&str>) -> String {
    let wanted = match settings.new_file_location.as_deref() {
        Some("current") => active.map(|a| parent_of(a).to_string()),
        Some("folder") => settings
            .new_file_folder_path
            .as_deref()
            .map(|f| f.trim_matches('/').to_string()),
        _ => None,
    };
    match wanted {
        Some(folder) if resolve_existing(root, &folder).is_ok_and(|p| p.is_dir()) => folder,
        _ => String::new(),
    }
}

/// Create an empty note named `Untitled`, `Untitled 1`, … and return its vault path.
pub fn create_note(
    root: &Path,
    folder_rel: Option<&str>,
    settings: &ObsidianSettings,
    active_note: Option<&str>,
) -> Result<String, PathError> {
    create_untitled(root, folder_rel, settings, active_note, "md", "")
}

/// `create_note` for a JSON Canvas file, holding the empty canvas Obsidian writes.
pub fn create_canvas(
    root: &Path,
    folder_rel: Option<&str>,
    settings: &ObsidianSettings,
    active_note: Option<&str>,
) -> Result<String, PathError> {
    create_untitled(root, folder_rel, settings, active_note, "canvas", "{}")
}

fn create_untitled(
    root: &Path,
    folder_rel: Option<&str>,
    settings: &ObsidianSettings,
    active_note: Option<&str>,
    ext: &str,
    content: &str,
) -> Result<String, PathError> {
    let folder = match folder_rel {
        Some(f) => f.to_string(),
        None => default_note_folder(root, settings, active_note),
    };
    let dir = resolve_existing(root, &folder)?;
    if !dir.is_dir() {
        return Err(PathError::Invalid);
    }
    // Compared without case: `untitled.md` and `Untitled.md` are one file on most disks.
    let taken: Vec<String> = fs::read_dir(&dir)?
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_lowercase())
        .collect();
    for n in 0..10_000 {
        let name = if n == 0 {
            format!("Untitled.{ext}")
        } else {
            format!("Untitled {n}.{ext}")
        };
        if taken.contains(&name.to_lowercase()) {
            continue;
        }
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dir.join(&name))
        {
            Ok(mut f) => {
                f.write_all(content.as_bytes())?;
                f.flush()?;
                return Ok(if folder.is_empty() {
                    name
                } else {
                    format!("{folder}/{name}")
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Err(PathError::Io("Too many untitled notes here.".into()))
}

/// What a save did.
#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WriteOutcome {
    #[serde(rename_all = "camelCase")]
    Saved { mtime_ms: f64, size: u64 },
    /// The file on disk is not the one that was read. Nothing was written.
    #[serde(rename_all = "camelCase")]
    Conflict { mtime_ms: f64, size: u64 },
    /// The note is gone (deleted or moved by another app). Nothing was written.
    Missing,
}

/// The stat a note was read at, which a save must still find on disk.
pub struct Expect {
    pub mtime_ms: f64,
    pub size: u64,
}

/// Save a note's text, exactly as given, over the file that is there.
///
/// With `expect`, the save happens only if the file is still the one that was read; a
/// change by Obsidian or anything else is a `Conflict` and is left alone. `None` is the
/// user's own "keep mine". A note that no longer exists is `Missing`, never re-created
/// here: bringing a deleted note back is a decision, not a side effect of autosave.
pub fn write_note(
    root: &Path,
    rel: &str,
    content: &str,
    expect: Option<&Expect>,
) -> Result<WriteOutcome, PathError> {
    if check_rel(rel)?.is_empty() {
        return Err(PathError::Invalid);
    }
    let path = match resolve_existing(root, rel) {
        Ok(p) => p,
        Err(PathError::NotFound) => return Ok(WriteOutcome::Missing),
        Err(e) => return Err(e),
    };
    let meta = fs::metadata(&path)?;
    if !meta.is_file() {
        return Err(PathError::Invalid);
    }
    if let Some(expect) = expect {
        let mtime_ms = mtime_ms_of(&meta);
        if meta.len() != expect.size || (mtime_ms - expect.mtime_ms).abs() >= 1.0 {
            return Ok(WriteOutcome::Conflict {
                mtime_ms,
                size: meta.len(),
            });
        }
    }
    let stat = crate::fsops::write_file(&path.to_string_lossy(), content).map_err(PathError::Io)?;
    Ok(WriteOutcome::Saved {
        mtime_ms: stat.mtime_ms,
        size: stat.size,
    })
}

/// Create the note a link names (`[[New idea]]`, `[[Inbox/Thing]]`) and return its path.
/// A note of that name already there, in any case, is returned untouched.
pub fn create_named_note(
    root: &Path,
    name: &str,
    settings: &ObsidianSettings,
    active_note: Option<&str>,
) -> Result<String, PathError> {
    let name = name.trim().trim_matches('/');
    let (folder, base) = match name.rsplit_once('/') {
        Some((folder, base)) => (folder.to_string(), base),
        None => (default_note_folder(root, settings, active_note), name),
    };
    let base = base.trim();
    let stem = if base.len() > 3 && base.to_ascii_lowercase().ends_with(".md") {
        &base[..base.len() - 3]
    } else {
        base
    };
    let file = format!("{stem}.md");
    if stem.trim().is_empty() || !crate::vault_paths::valid_note_name(&file) {
        return Err(PathError::Invalid);
    }
    let dir = resolve_existing(root, &folder)?;
    if !dir.is_dir() {
        return Err(PathError::Invalid);
    }
    let join = |n: &str| {
        if folder.is_empty() {
            n.to_string()
        } else {
            format!("{folder}/{n}")
        }
    };
    let wanted = file.to_lowercase();
    if let Some(existing) = fs::read_dir(&dir)?
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .find(|n| n.to_lowercase() == wanted)
    {
        return Ok(join(&existing));
    }
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dir.join(&file))
    {
        // Made by someone else between the listing and here: that is the note asked for.
        Ok(_) => Ok(join(&file)),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(join(&file)),
        Err(e) => Err(e.into()),
    }
}

/// What a note's text looks like on disk beyond its words: a byte-order mark, and which
/// line ending it uses. The Rust twin of `src/docs/editor/textCodec.ts`, for writers that
/// are not the editor (an agent sends plain text with `\n`).
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct TextShape {
    pub bom: bool,
    pub crlf: bool,
}

pub fn text_shape(file_text: &str) -> TextShape {
    let bom = file_text.starts_with('\u{feff}');
    let crlf = file_text.matches("\r\n").count();
    let lf = file_text.matches('\n').count() - crlf;
    // The dominant ending; a tie goes to CRLF, since something that writes CRLF made it.
    TextShape {
        bom,
        crlf: crlf > 0 && crlf >= lf,
    }
}

/// `text` (any endings, with or without a mark) written in `shape`.
pub fn in_shape(text: &str, shape: TextShape) -> String {
    let plain = text
        .strip_prefix('\u{feff}')
        .unwrap_or(text)
        .replace("\r\n", "\n");
    let body = if shape.crlf {
        plain.replace('\n', "\r\n")
    } else {
        plain
    };
    if shape.bom {
        format!("\u{feff}{body}")
    } else {
        body
    }
}

/// Create a note at `rel` holding `content`. Never replaces a file. Folders on the way
/// that do not exist are made, one checked segment at a time; every new name must be one
/// Conduit will create (`valid_note_name`). `.md` is added when missing.
pub fn create_note_with(root: &Path, rel: &str, content: &str) -> Result<String, PathError> {
    let rel = rel.trim().trim_matches('/');
    let rel = if rel.to_ascii_lowercase().ends_with(".md") {
        rel.to_string()
    } else {
        format!("{rel}.md")
    };
    let segments = check_rel(&rel)?;
    let Some((_, folders)) = segments.split_last() else {
        return Err(PathError::Invalid);
    };
    let mut at = String::new();
    for seg in folders {
        at = if at.is_empty() {
            seg.clone()
        } else {
            format!("{at}/{seg}")
        };
        match resolve_existing(root, &at) {
            Ok(p) if p.is_dir() => {}
            Ok(_) => return Err(PathError::Invalid),
            Err(PathError::NotFound) => fs::create_dir(resolve_new(root, &at)?)?,
            Err(e) => return Err(e),
        }
    }
    let path = resolve_new(root, &rel)?;
    use std::io::Write;
    let mut file = match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Err(exists_msg()),
        Err(e) => return Err(e.into()),
    };
    file.write_all(content.as_bytes())?;
    Ok(rel)
}

/// A larger pasted image is refused.
pub const ATTACHMENT_MAX_BYTES: usize = 25 * 1024 * 1024;
const ATTACHMENT_EXTS: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];

/// Where the vault wants attachments: Obsidian's `attachmentFolderPath`. Unset or `/` is
/// the vault root, `./` is beside the note, `./x` is a folder under the note's, and
/// anything else is a folder in the vault.
pub fn attachment_folder(settings: &ObsidianSettings, for_note: &str) -> String {
    let raw = settings
        .attachment_folder_path
        .as_deref()
        .unwrap_or("")
        .trim();
    if let Some(under) = raw.strip_prefix("./") {
        let note_dir = parent_of(for_note);
        let under = under.trim_matches('/');
        return match (note_dir.is_empty(), under.is_empty()) {
            (_, true) => note_dir.to_string(),
            (true, false) => under.to_string(),
            (false, false) => format!("{note_dir}/{under}"),
        };
    }
    raw.trim_matches('/').to_string()
}

/// Save a pasted image as `Pasted image <stamp>.<ext>` in the vault's attachment folder
/// and return its vault path. Never replaces a file; `stamp` is 14 digits from the clock.
pub fn save_attachment(
    root: &Path,
    settings: &ObsidianSettings,
    for_note: &str,
    ext: &str,
    bytes: &[u8],
    stamp: &str,
) -> Result<String, PathError> {
    let ext = ext.to_ascii_lowercase();
    if !ATTACHMENT_EXTS.contains(&ext.as_str())
        || stamp.len() != 14
        || !stamp.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(PathError::Invalid);
    }
    if bytes.len() > ATTACHMENT_MAX_BYTES {
        return Err(PathError::Io(
            "That image is too large to save here.".into(),
        ));
    }
    let folder = attachment_folder(settings, for_note);
    let segments = check_rel(&folder)?;
    let dir = match resolve_existing(root, &folder) {
        Ok(d) => d,
        Err(PathError::NotFound) => {
            // The vault names a folder that is not there yet. Make it, one checked
            // segment at a time, then resolve it like any other path.
            if !segments
                .iter()
                .all(|s| crate::vault_paths::valid_note_name(s))
            {
                return Err(PathError::Invalid);
            }
            let mut at = String::new();
            for seg in &segments {
                at = if at.is_empty() {
                    seg.clone()
                } else {
                    format!("{at}/{seg}")
                };
                if resolve_existing(root, &at).is_err() {
                    fs::create_dir(resolve_new(root, &at)?)?;
                }
            }
            resolve_existing(root, &folder)?
        }
        Err(e) => return Err(e),
    };
    if !dir.is_dir() {
        return Err(PathError::Invalid);
    }
    for n in 0..10_000 {
        let name = if n == 0 {
            format!("Pasted image {stamp}.{ext}")
        } else {
            format!("Pasted image {stamp} {n}.{ext}")
        };
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dir.join(&name))
        {
            Ok(mut f) => {
                f.write_all(bytes)?;
                f.sync_all()?;
                return Ok(if folder.is_empty() {
                    name
                } else {
                    format!("{folder}/{name}")
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Err(PathError::Io(
        "Too many pasted images with that name.".into(),
    ))
}

pub fn create_folder(root: &Path, rel: &str) -> Result<(), PathError> {
    let path = resolve_new(root, rel)?;
    if fs::symlink_metadata(&path).is_ok() {
        return Err(exists_msg());
    }
    fs::create_dir(&path)?;
    Ok(())
}

/// The entry itself, not what it links to: a rename or a trash moves the link.
fn entry_path(root: &Path, rel: &str) -> Result<PathBuf, PathError> {
    if check_rel(rel)?.is_empty() {
        return Err(PathError::Invalid);
    }
    let path = resolve_existing(root, parent_of(rel))?.join(name_of(rel));
    fs::symlink_metadata(&path)?;
    Ok(path)
}

/// Move `src` to `dst` without ever replacing what is at `dst`.
///
/// `fs::rename` replaces its destination, so "look, then rename" loses a file that
/// Obsidian or a sync client writes in between. For a file this links the new name first
/// (which fails if the name is taken) and only then removes the old one; if that last step
/// fails the note has two names, never none. A folder, a link, or a disk with no hard
/// links falls back to look-then-rename, where a folder cannot replace a non-empty one.
pub(crate) fn move_no_replace(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind};
    if fs::symlink_metadata(src)?.is_file() {
        match fs::hard_link(src, dst) {
            Ok(()) => return fs::remove_file(src),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => return Err(e),
            Err(_) => {}
        }
    }
    if fs::symlink_metadata(dst).is_ok() {
        return Err(Error::from(ErrorKind::AlreadyExists));
    }
    fs::rename(src, dst)
}

fn moved(result: std::io::Result<()>) -> Result<(), PathError> {
    match result {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(exists_msg()),
        Err(e) => Err(e.into()),
    }
}

/// Rename or move a note or folder. Links to it are NOT rewritten here.
pub fn rename(root: &Path, from: &str, to: &str) -> Result<(), PathError> {
    let src = entry_path(root, from)?;
    let dst = resolve_new(root, to)?;
    if to == from {
        return Ok(());
    }
    if to.starts_with(&format!("{from}/")) {
        return Err(PathError::Invalid);
    }
    if fs::symlink_metadata(&dst).is_ok() {
        // The destination may be the source itself under another case (a.md -> A.md on a
        // case-insensitive disk). Anything else there is someone's file. Both paths must
        // actually resolve: two broken links are not "the same file".
        let same = match (fs::canonicalize(&src), fs::canonicalize(&dst)) {
            (Ok(a), Ok(b)) => a == b,
            _ => false,
        };
        if !same {
            return Err(exists_msg());
        }
        fs::rename(&src, &dst)?;
        return Ok(());
    }
    moved(move_no_replace(&src, &dst))
}

/// Move a note or folder into the vault's `.trash/`, keeping its relative path.
pub fn trash(root: &Path, rel: &str) -> Result<String, PathError> {
    let src = entry_path(root, rel)?;
    let bin = root.join(".trash");
    if fs::symlink_metadata(&bin).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(PathError::Outside);
    }
    let name = name_of(rel);
    let parent_rel = parent_of(rel);
    let dest_dir = if parent_rel.is_empty() {
        bin.clone()
    } else {
        bin.join(parent_rel)
    };
    fs::create_dir_all(&dest_dir)?;
    let (stem, ext) = match name.rfind('.') {
        Some(dot) if dot > 0 && !src.is_dir() => (&name[..dot], &name[dot..]),
        _ => (name, ""),
    };
    for n in 0..10_000 {
        let candidate = if n == 0 {
            name.to_string()
        } else {
            format!("{stem} {n}{ext}")
        };
        let dest = dest_dir.join(&candidate);
        match move_no_replace(&src, &dest) {
            Ok(()) => {}
            // Taken, perhaps since we looked: try the next name rather than replace it.
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
        return Ok(if parent_rel.is_empty() {
            format!(".trash/{candidate}")
        } else {
            format!(".trash/{parent_rel}/{candidate}")
        });
    }
    Err(PathError::Io(
        "The vault's trash has too many copies of this.".into(),
    ))
}

pub fn mime_of(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "csv" => "text/csv",
        "tsv" => "text/tab-separated-values",
        _ => "application/octet-stream",
    }
}

/// The bytes of an attachment, for the view to draw.
pub fn asset(root: &Path, rel: &str) -> Result<(Vec<u8>, &'static str), PathError> {
    if check_rel(rel)?.is_empty() {
        return Err(PathError::Invalid);
    }
    let path = resolve_existing(root, rel)?;
    let meta = fs::metadata(&path)?;
    if !meta.is_file() {
        return Err(PathError::Invalid);
    }
    if meta.len() > MAX_ASSET_BYTES {
        return Err(PathError::Io("That file is too large to show here.".into()));
    }
    Ok((fs::read(&path)?, mime_of(name_of(rel))))
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SearchLine {
    pub line: u32,
    pub text: String,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    /// Every word of the query is in the note's name.
    pub name_match: bool,
    pub lines: Vec<SearchLine>,
}

/// At most `SEARCH_LINE_CHARS` characters of a line, around its first match.
fn excerpt(line: &str, lower: &str, words: &[String]) -> String {
    let line = line.trim();
    if line.chars().count() <= SEARCH_LINE_CHARS {
        return line.to_string();
    }
    let at = words
        .iter()
        .filter_map(|w| lower.trim().find(w.as_str()))
        .min()
        .map(|byte| lower.trim()[..byte].chars().count())
        .unwrap_or(0);
    let start = at.saturating_sub(60);
    line.chars().skip(start).take(SEARCH_LINE_CHARS).collect()
}

/// Case-insensitive search: every word must appear in the note's name or text.
/// `notes` are index paths, so they are read without re-validation.
pub fn search(root: &Path, notes: &[String], query: &str) -> Vec<SearchHit> {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        return Vec::new();
    }
    let mut hits = Vec::new();
    for path in notes {
        let name = name_of(path).to_lowercase();
        let name_match = words.iter().all(|w| name.contains(w.as_str()));
        let file = root.join(path);
        let text = fs::metadata(&file)
            .ok()
            .filter(|m| m.is_file() && m.len() <= MAX_READ_BYTES)
            .and_then(|_| fs::read(&file).ok())
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_default();
        let body = text.to_lowercase();
        if !words
            .iter()
            .all(|w| name.contains(w.as_str()) || body.contains(w.as_str()))
        {
            continue;
        }
        let mut lines = Vec::new();
        for (n, line) in text.lines().enumerate() {
            if lines.len() >= SEARCH_MAX_LINES {
                break;
            }
            let lower = line.to_lowercase();
            if words.iter().any(|w| lower.contains(w.as_str())) {
                lines.push(SearchLine {
                    line: n as u32,
                    text: excerpt(line, &lower, &words),
                });
            }
        }
        hits.push(SearchHit {
            path: path.clone(),
            name_match,
            lines,
        });
    }
    hits.sort_by(|a, b| {
        b.name_match
            .cmp(&a.name_match)
            .then_with(|| a.path.cmp(&b.path))
    });
    hits.truncate(SEARCH_MAX_NOTES);
    hits
}

/// Ask iCloud to bring a note onto this computer. macOS only; the path is one argument
/// to `brctl`, never a shell string.
pub fn request_download(root: &Path, rel: &str) -> Result<(), String> {
    if check_rel(rel).map_err(|e| e.message())?.is_empty() {
        return Err(PathError::Invalid.message());
    }
    let placeholder = placeholder_for(root, rel).map_err(|e| e.message())?;
    if !placeholder.is_file() {
        return Err("That note is already on this computer.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let real = placeholder.with_file_name(name_of(rel));
        let status = std::process::Command::new("/usr/bin/brctl")
            .arg("download")
            .arg(&real)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("iCloud did not accept the download request.".into())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Downloading from iCloud is only available on macOS.".into())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_new_canvas_is_an_empty_canvas_and_never_replaces_one() {
        let d = std::env::temp_dir().join(format!("canvas-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&d).unwrap();
        let s = ObsidianSettings::default();
        assert_eq!(
            create_canvas(&d, Some(""), &s, None).unwrap(),
            "Untitled.canvas"
        );
        fs::write(d.join("Untitled.canvas"), "mine").unwrap();
        assert_eq!(
            create_canvas(&d, Some(""), &s, None).unwrap(),
            "Untitled 1.canvas"
        );
        assert_eq!(
            fs::read_to_string(d.join("Untitled 1.canvas")).unwrap(),
            "{}"
        );
        assert_eq!(
            fs::read_to_string(d.join("Untitled.canvas")).unwrap(),
            "mine"
        );
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_notes_shape_is_read_and_put_back() {
        // The same cases as `textCodec.test.ts`.
        assert_eq!(
            text_shape("a\nb\n"),
            TextShape {
                bom: false,
                crlf: false
            }
        );
        assert_eq!(
            text_shape("a\r\nb\r\n"),
            TextShape {
                bom: false,
                crlf: true
            }
        );
        assert_eq!(
            text_shape("\u{feff}a\r\nb"),
            TextShape {
                bom: true,
                crlf: true
            }
        );
        assert_eq!(
            text_shape("a\r\nb\nc"),
            TextShape {
                bom: false,
                crlf: true
            },
            "a tie is CRLF"
        );
        assert_eq!(
            text_shape("a\r\nb\nc\n"),
            TextShape {
                bom: false,
                crlf: false
            }
        );
        assert_eq!(text_shape(""), TextShape::default());

        let windows = TextShape {
            bom: true,
            crlf: true,
        };
        assert_eq!(in_shape("one\ntwo\n", windows), "\u{feff}one\r\ntwo\r\n");
        // Text that already has endings or a mark is not doubled.
        assert_eq!(
            in_shape("\u{feff}one\r\ntwo", windows),
            "\u{feff}one\r\ntwo"
        );
        assert_eq!(in_shape("one\r\ntwo", TextShape::default()), "one\ntwo");
    }

    #[test]
    fn a_note_is_created_with_its_text_and_never_over_another() {
        let root = temp_vault("create-with");
        let made = create_note_with(&root, "Plans/2026/Roadmap", "# Roadmap\n").unwrap();
        assert_eq!(made, "Plans/2026/Roadmap.md");
        assert_eq!(
            fs::read_to_string(root.join("Plans/2026/Roadmap.md")).unwrap(),
            "# Roadmap\n"
        );
        // A second time it is refused and the first text stands.
        assert!(create_note_with(&root, "Plans/2026/Roadmap.md", "other").is_err());
        assert_eq!(
            fs::read_to_string(root.join("Plans/2026/Roadmap.md")).unwrap(),
            "# Roadmap\n"
        );
        for bad in [
            "../Out",
            ".obsidian/x",
            "Plans/a#b",
            "Plans/.hidden/x",
            "",
            "a:b/c",
        ] {
            assert!(create_note_with(&root, bad, "x").is_err(), "{bad} was made");
        }
        assert!(!root.join("Plans/a#b.md").exists());
        // A folder cannot be made through a file.
        assert!(create_note_with(&root, "Plans/2026/Roadmap.md/Sub", "x").is_err());
    }

    use super::*;
    use crate::vault_paths::temp_vault;

    fn put(root: &Path, rel: &str, body: &[u8]) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, body).unwrap();
    }

    fn settings(location: Option<&str>, folder: Option<&str>) -> ObsidianSettings {
        ObsidianSettings {
            new_file_location: location.map(str::to_string),
            new_file_folder_path: folder.map(str::to_string),
            ..Default::default()
        }
    }

    #[test]
    fn read_returns_text_exactly_including_crlf_and_bom() {
        let root = temp_vault("read");
        let body = "\u{feff}a\r\nb  \n\n";
        put(&root, "n.md", body.as_bytes());
        match read_note(&root, "n.md").unwrap() {
            NoteRead::Text {
                text,
                size,
                mtime_ms,
            } => {
                assert_eq!(text, body);
                assert_eq!(size, body.len() as u64);
                assert!(mtime_ms > 0.0);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn read_reports_not_text_too_large_and_not_downloaded() {
        let root = temp_vault("read-odd");
        put(&root, "bin.md", &[0xff, 0xfe, 0x00]);
        put(&root, "big.md", &vec![b'a'; (MAX_READ_BYTES + 1) as usize]);
        put(&root, "d/.cloud.md.icloud", b"plist");
        assert_eq!(read_note(&root, "bin.md").unwrap(), NoteRead::NotText);
        assert_eq!(
            read_note(&root, "big.md").unwrap(),
            NoteRead::TooLarge {
                size: MAX_READ_BYTES + 1
            }
        );
        assert_eq!(
            read_note(&root, "d/cloud.md").unwrap(),
            NoteRead::NotDownloaded
        );
        assert_eq!(read_note(&root, "d/none.md"), Err(PathError::NotFound));
        assert_eq!(read_note(&root, "d"), Err(PathError::Invalid));
    }

    #[test]
    fn read_wire_shape() {
        let v = serde_json::to_value(NoteRead::Text {
            text: "t".into(),
            mtime_ms: 1.0,
            size: 1,
        })
        .unwrap();
        assert_eq!(v["kind"], "text");
        assert_eq!(v["mtimeMs"], 1.0);
        assert_eq!(
            serde_json::to_value(NoteRead::NotDownloaded).unwrap()["kind"],
            "notDownloaded"
        );
    }

    #[test]
    fn create_note_numbers_untitled_and_ignores_case() {
        let root = temp_vault("create");
        put(&root, "untitled.md", b"mine");
        let s = ObsidianSettings::default();
        assert_eq!(create_note(&root, None, &s, None).unwrap(), "Untitled 1.md");
        assert_eq!(create_note(&root, None, &s, None).unwrap(), "Untitled 2.md");
        assert_eq!(fs::read(root.join("untitled.md")).unwrap(), b"mine");
        assert_eq!(fs::read(root.join("Untitled 1.md")).unwrap(), b"");
    }

    #[test]
    fn create_note_honours_new_file_location() {
        let root = temp_vault("create-loc");
        fs::create_dir_all(root.join("Inbox")).unwrap();
        fs::create_dir_all(root.join("a")).unwrap();
        let folder = settings(Some("folder"), Some("Inbox"));
        assert_eq!(
            create_note(&root, None, &folder, None).unwrap(),
            "Inbox/Untitled.md"
        );
        let current = settings(Some("current"), None);
        assert_eq!(
            create_note(&root, None, &current, Some("a/b.md")).unwrap(),
            "a/Untitled.md"
        );
        // No active note: the root.
        assert_eq!(
            create_note(&root, None, &current, None).unwrap(),
            "Untitled.md"
        );
        // An explicit folder beats the setting.
        assert_eq!(
            create_note(&root, Some("a"), &folder, None).unwrap(),
            "a/Untitled 1.md"
        );
        // A configured folder that is missing or not allowed falls back to the root.
        let missing = settings(Some("folder"), Some("Nope"));
        assert_eq!(
            create_note(&root, None, &missing, None).unwrap(),
            "Untitled 1.md"
        );
        let hidden = settings(Some("folder"), Some(".obsidian"));
        assert_eq!(
            create_note(&root, None, &hidden, None).unwrap(),
            "Untitled 2.md"
        );
        // An explicit folder that is bad is an error, not a silent move elsewhere.
        assert!(create_note(&root, Some("../x"), &folder, None).is_err());
    }

    #[test]
    fn create_folder_makes_one_and_refuses_existing_and_bad_names() {
        let root = temp_vault("mkdir");
        create_folder(&root, "New").unwrap();
        assert!(root.join("New").is_dir());
        assert!(create_folder(&root, "New").is_err());
        assert_eq!(create_folder(&root, "a#b"), Err(PathError::Invalid));
        assert_eq!(create_folder(&root, ".hidden"), Err(PathError::Hidden));
    }

    #[test]
    fn rename_refuses_existing_destination_and_bad_names() {
        let root = temp_vault("rename");
        put(&root, "a.md", b"A");
        put(&root, "b.md", b"B");
        assert!(rename(&root, "a.md", "b.md").is_err());
        assert_eq!(fs::read(root.join("b.md")).unwrap(), b"B");
        assert_eq!(rename(&root, "a.md", "a#b.md"), Err(PathError::Invalid));
        assert_eq!(rename(&root, "a.md", "CON.md"), Err(PathError::Invalid));
        assert_eq!(rename(&root, "a.md", "x/../c.md"), Err(PathError::Invalid));
        assert_eq!(rename(&root, "", "c.md"), Err(PathError::Invalid));
        assert_eq!(rename(&root, "nope.md", "c.md"), Err(PathError::NotFound));
        // Case-only rename of the same file is allowed on every filesystem.
        rename(&root, "a.md", "A.md").unwrap();
        let names: Vec<String> = fs::read_dir(&root)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert!(names.contains(&"A.md".to_string()), "{names:?}");
        assert_eq!(fs::read(root.join("A.md")).unwrap(), b"A");
    }

    #[test]
    fn move_no_replace_never_replaces_what_is_there() {
        let root = temp_vault("noreplace");
        put(&root, "a.md", b"A");
        put(&root, "b.md", b"B");
        // The check-then-rename race: `b.md` appears after the caller looked. The move
        // itself must refuse, not replace.
        assert!(move_no_replace(&root.join("a.md"), &root.join("b.md")).is_err());
        assert_eq!(fs::read(root.join("a.md")).unwrap(), b"A");
        assert_eq!(fs::read(root.join("b.md")).unwrap(), b"B");
        move_no_replace(&root.join("a.md"), &root.join("c.md")).unwrap();
        assert!(!root.join("a.md").exists());
        assert_eq!(fs::read(root.join("c.md")).unwrap(), b"A");
        // A folder moves too, and not onto an existing one.
        put(&root, "d1/n.md", b"n");
        put(&root, "d2/m.md", b"m");
        assert!(move_no_replace(&root.join("d1"), &root.join("d2")).is_err());
        move_no_replace(&root.join("d1"), &root.join("d3")).unwrap();
        assert!(root.join("d3/n.md").is_file() && root.join("d2/m.md").is_file());
    }

    #[cfg(unix)]
    #[test]
    fn two_broken_links_are_not_the_same_file() {
        let root = temp_vault("broken");
        std::os::unix::fs::symlink(root.join("nope1"), root.join("l1.md")).unwrap();
        std::os::unix::fs::symlink(root.join("nope2"), root.join("l2.md")).unwrap();
        assert!(rename(&root, "l1.md", "l2.md").is_err());
        assert!(fs::symlink_metadata(root.join("l1.md")).is_ok());
        assert!(fs::symlink_metadata(root.join("l2.md")).is_ok());
    }

    #[test]
    fn rename_moves_a_folder_with_its_contents() {
        let root = temp_vault("rename-dir");
        put(&root, "old/sub/n.md", b"n");
        fs::create_dir_all(root.join("dest")).unwrap();
        rename(&root, "old", "dest/new").unwrap();
        assert_eq!(fs::read(root.join("dest/new/sub/n.md")).unwrap(), b"n");
        assert!(!root.join("old").exists());
        // A folder cannot be moved into itself.
        assert_eq!(
            rename(&root, "dest", "dest/new/dest"),
            Err(PathError::Invalid)
        );
    }

    #[test]
    fn trash_keeps_relative_path_and_suffixes_on_clash() {
        let root = temp_vault("trash");
        put(&root, "a/x.md", b"1");
        assert_eq!(trash(&root, "a/x.md").unwrap(), ".trash/a/x.md");
        put(&root, "a/x.md", b"2");
        assert_eq!(trash(&root, "a/x.md").unwrap(), ".trash/a/x 1.md");
        assert_eq!(fs::read(root.join(".trash/a/x.md")).unwrap(), b"1");
        assert_eq!(fs::read(root.join(".trash/a/x 1.md")).unwrap(), b"2");
        assert!(!root.join("a/x.md").exists());
        // A folder goes whole.
        put(&root, "dir/n.md", b"n");
        assert_eq!(trash(&root, "dir").unwrap(), ".trash/dir");
        assert!(root.join(".trash/dir/n.md").is_file());
        assert_eq!(trash(&root, ""), Err(PathError::Invalid));
    }

    #[test]
    fn every_op_refuses_paths_outside_or_hidden() {
        let root = temp_vault("refuse");
        put(&root, "a.md", b"a");
        put(&root, ".obsidian/app.json", b"{}");
        for bad in ["../x", ".obsidian/app.json", "a/../../x", "/etc/passwd"] {
            assert!(read_note(&root, bad).is_err(), "read {bad}");
            assert!(rename(&root, bad, "ok.md").is_err(), "rename from {bad}");
            assert!(rename(&root, "a.md", bad).is_err(), "rename to {bad}");
            assert!(trash(&root, bad).is_err(), "trash {bad}");
            assert!(asset(&root, bad).is_err(), "asset {bad}");
            assert!(create_folder(&root, bad).is_err(), "mkdir {bad}");
            assert!(request_download(&root, bad).is_err(), "download {bad}");
        }
        assert!(root.join("a.md").is_file());
        assert!(root.join(".obsidian/app.json").is_file());
    }

    #[test]
    fn search_requires_every_word_and_sorts_name_matches_first() {
        let root = temp_vault("search");
        put(&root, "z/Roadmap plan.md", b"nothing here");
        put(
            &root,
            "a.md",
            b"The ROADMAP is a plan.\nsecond line\nplan again",
        );
        put(&root, "b.md", b"roadmap only");
        put(&root, "bin.md", &[0xff, 0xfe]);
        let notes: Vec<String> = ["a.md", "b.md", "bin.md", "z/Roadmap plan.md"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let hits = search(&root, &notes, "  roadmap   PLAN ");
        let paths: Vec<&str> = hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(paths, vec!["z/Roadmap plan.md", "a.md"]);
        assert!(hits[0].name_match && hits[0].lines.is_empty());
        assert!(!hits[1].name_match);
        assert_eq!(hits[1].lines.len(), 2);
        assert_eq!(hits[1].lines[0].line, 0);
        assert_eq!(hits[1].lines[0].text, "The ROADMAP is a plan.");
        assert_eq!(hits[1].lines[1].line, 2);
        assert!(search(&root, &notes, "   ").is_empty());
    }

    #[test]
    fn search_caps_notes_and_lines_and_trims_long_lines() {
        let root = temp_vault("search-cap");
        let mut notes = Vec::new();
        for i in 0..(SEARCH_MAX_NOTES + 100) {
            let rel = format!("n{i:04}.md");
            put(&root, &rel, b"needle");
            notes.push(rel);
        }
        assert_eq!(search(&root, &notes, "needle").len(), SEARCH_MAX_NOTES);

        let many = "needle here\n".repeat(20);
        put(&root, "many.md", many.as_bytes());
        let long = format!("{}needle{}", "x".repeat(500), "y".repeat(500));
        put(&root, "long.md", long.as_bytes());
        let hits = search(
            &root,
            &["many.md".to_string(), "long.md".to_string()],
            "needle",
        );
        let many_hit = hits.iter().find(|h| h.path == "many.md").unwrap();
        assert_eq!(many_hit.lines.len(), SEARCH_MAX_LINES);
        let long_hit = hits.iter().find(|h| h.path == "long.md").unwrap();
        assert!(long_hit.lines[0].text.chars().count() <= 200);
        assert!(long_hit.lines[0].text.contains("needle"));
    }

    #[test]
    fn mime_of_names_the_new_kinds() {
        assert_eq!(mime_of("a.PDF"), "application/pdf");
        assert_eq!(mime_of("v.mp4"), "video/mp4");
        assert_eq!(mime_of("v.webm"), "video/webm");
        assert_eq!(mime_of("v.mov"), "video/quicktime");
        assert_eq!(mime_of("s.mp3"), "audio/mpeg");
        assert_eq!(mime_of("s.m4a"), "audio/mp4");
        assert_eq!(mime_of("s.flac"), "audio/flac");
        assert_eq!(mime_of("s.wav"), "audio/wav");
        assert_eq!(mime_of("s.ogg"), "audio/ogg");
        assert_eq!(
            mime_of("w.docx"),
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        );
        assert_eq!(
            mime_of("x.xlsx"),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        );
        assert_eq!(mime_of("t.csv"), "text/csv");
    }

    #[test]
    fn asset_returns_bytes_and_mime_and_refuses_oversized() {
        let root = temp_vault("asset");
        put(&root, "img/p.PNG", b"png-bytes");
        put(&root, "doc.bin", b"bin");
        let (bytes, mime) = asset(&root, "img/p.PNG").unwrap();
        assert_eq!(bytes, b"png-bytes");
        assert_eq!(mime, "image/png");
        assert_eq!(
            asset(&root, "doc.bin").unwrap().1,
            "application/octet-stream"
        );
        assert_eq!(mime_of("a.jpeg"), "image/jpeg");
        assert_eq!(mime_of("a.svg"), "image/svg+xml");
        let f = fs::File::create(root.join("huge.png")).unwrap();
        f.set_len(MAX_ASSET_BYTES + 1).unwrap();
        assert!(asset(&root, "huge.png").is_err());
        assert_eq!(asset(&root, "img"), Err(PathError::Invalid));
    }

    fn stat_of(root: &Path, rel: &str) -> Expect {
        let m = fs::metadata(root.join(rel)).unwrap();
        Expect {
            mtime_ms: mtime_ms_of(&m),
            size: m.len(),
        }
    }

    #[test]
    fn write_saves_when_the_file_is_the_one_that_was_read() {
        let root = temp_vault("write");
        put(&root, "n.md", b"old");
        let expect = stat_of(&root, "n.md");
        // Bytes go out exactly as given: CRLF, a BOM, no trailing newline.
        let body = "\u{feff}one\r\ntwo";
        match write_note(&root, "n.md", body, Some(&expect)).unwrap() {
            WriteOutcome::Saved { size, mtime_ms } => {
                assert_eq!(size, body.len() as u64);
                assert!(mtime_ms > 0.0);
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(fs::read(root.join("n.md")).unwrap(), body.as_bytes());
    }

    #[test]
    fn write_refuses_a_file_that_changed_since_it_was_read() {
        let root = temp_vault("write-conflict");
        put(&root, "n.md", b"old");
        let stale = stat_of(&root, "n.md");
        // Another app saves: a different size is enough to tell, whatever the clock says.
        put(&root, "n.md", b"theirs, and longer");
        let out = write_note(&root, "n.md", "mine", Some(&stale)).unwrap();
        assert!(
            matches!(out, WriteOutcome::Conflict { size: 18, .. }),
            "{out:?}"
        );
        assert_eq!(fs::read(root.join("n.md")).unwrap(), b"theirs, and longer");
        // "Keep mine" is a write with no expectation.
        let out = write_note(&root, "n.md", "mine", None).unwrap();
        assert!(
            matches!(out, WriteOutcome::Saved { size: 4, .. }),
            "{out:?}"
        );
        assert_eq!(fs::read(root.join("n.md")).unwrap(), b"mine");
    }

    #[test]
    fn write_never_creates_and_never_leaves_the_vault() {
        let root = temp_vault("write-missing");
        put(&root, "a.md", b"a");
        fs::create_dir_all(root.join("dir")).unwrap();
        put(&root, ".obsidian/app.json", b"{}");
        assert_eq!(
            write_note(&root, "gone.md", "x", None).unwrap(),
            WriteOutcome::Missing
        );
        assert!(!root.join("gone.md").exists());
        assert!(write_note(&root, "dir", "x", None).is_err());
        assert!(write_note(&root, "../out.md", "x", None).is_err());
        assert!(write_note(&root, ".obsidian/app.json", "x", None).is_err());
        assert!(write_note(&root, "", "x", None).is_err());
        assert_eq!(fs::read(root.join(".obsidian/app.json")).unwrap(), b"{}");
    }

    #[test]
    fn write_outcome_wire_shape() {
        let v = serde_json::to_value(WriteOutcome::Saved {
            mtime_ms: 2.0,
            size: 3,
        })
        .unwrap();
        assert_eq!(v["kind"], "saved");
        assert_eq!(v["mtimeMs"], 2.0);
        assert_eq!(
            serde_json::to_value(WriteOutcome::Missing).unwrap()["kind"],
            "missing"
        );
        assert_eq!(
            serde_json::to_value(WriteOutcome::Conflict {
                mtime_ms: 1.0,
                size: 1
            })
            .unwrap()["kind"],
            "conflict"
        );
    }

    #[test]
    fn create_named_note_makes_it_once() {
        let root = temp_vault("named");
        fs::create_dir_all(root.join("Inbox")).unwrap();
        let s = ObsidianSettings::default();
        assert_eq!(
            create_named_note(&root, "New idea", &s, None).unwrap(),
            "New idea.md"
        );
        assert_eq!(fs::read(root.join("New idea.md")).unwrap(), b"");
        fs::write(root.join("New idea.md"), "kept").unwrap();
        // Asked again, in any case: the note that is there, untouched.
        assert_eq!(
            create_named_note(&root, "new IDEA", &s, None).unwrap(),
            "New idea.md"
        );
        assert_eq!(fs::read(root.join("New idea.md")).unwrap(), b"kept");
        // A link like [[Folder/Name]] names its folder; only the last part is the name.
        assert_eq!(
            create_named_note(&root, "Inbox/Thing", &s, None).unwrap(),
            "Inbox/Thing.md"
        );
        let folder = settings(Some("folder"), Some("Inbox"));
        assert_eq!(
            create_named_note(&root, "Filed", &folder, None).unwrap(),
            "Inbox/Filed.md"
        );
        assert!(create_named_note(&root, "a#b", &s, None).is_err());
        assert!(create_named_note(&root, "../up", &s, None).is_err());
        assert!(create_named_note(&root, "Nope/Thing", &s, None).is_err());
        assert!(create_named_note(&root, "  ", &s, None).is_err());
    }

    #[test]
    fn attachment_folder_follows_the_vaults_setting() {
        let at = |v: Option<&str>| {
            attachment_folder(
                &ObsidianSettings {
                    attachment_folder_path: v.map(str::to_string),
                    ..Default::default()
                },
                "notes/deep/n.md",
            )
        };
        assert_eq!(at(None), "");
        assert_eq!(at(Some("/")), "");
        assert_eq!(at(Some("./")), "notes/deep");
        assert_eq!(at(Some("./assets")), "notes/deep/assets");
        assert_eq!(at(Some("Attachments")), "Attachments");
        assert_eq!(at(Some("/Files/img/")), "Files/img");
    }

    #[test]
    fn save_attachment_writes_beside_the_setting_and_never_replaces() {
        let root = temp_vault("attach");
        put(&root, "n.md", b"");
        let s = ObsidianSettings {
            attachment_folder_path: Some("Attachments".into()),
            ..Default::default()
        };
        let stamp = "20261208173000";
        assert_eq!(
            save_attachment(&root, &s, "n.md", "png", b"one", stamp).unwrap(),
            "Attachments/Pasted image 20261208173000.png"
        );
        assert_eq!(
            save_attachment(&root, &s, "n.md", "PNG", b"two", stamp).unwrap(),
            "Attachments/Pasted image 20261208173000 1.png"
        );
        assert_eq!(
            fs::read(root.join("Attachments/Pasted image 20261208173000.png")).unwrap(),
            b"one"
        );
        assert!(save_attachment(&root, &s, "n.md", "exe", b"x", stamp).is_err());
        assert!(save_attachment(&root, &s, "n.md", "png", b"x", "2026/../x").is_err());
        let big = vec![0u8; ATTACHMENT_MAX_BYTES + 1];
        assert!(save_attachment(&root, &s, "n.md", "png", &big, stamp).is_err());
        let hidden = ObsidianSettings {
            attachment_folder_path: Some(".obsidian".into()),
            ..Default::default()
        };
        assert!(save_attachment(&root, &hidden, "n.md", "png", b"x", stamp).is_err());
    }

    #[test]
    fn download_is_refused_for_a_note_that_is_already_here() {
        let root = temp_vault("dl");
        put(&root, "a.md", b"a");
        assert!(request_download(&root, "a.md").is_err());
    }
}
