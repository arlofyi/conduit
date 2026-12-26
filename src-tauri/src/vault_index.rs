//! The vault index: every note's links, tags and headings, with links resolved.
//!
//! Built from a stat pass (`walk`) so a later pass can be compared with it (`diff`) and
//! only the files that moved are read again (`build` with `previous`). Resolution is
//! redone for every note on every build, because adding one file can resolve a link in
//! any other.

use crate::fsops::mtime_ms_of;
use crate::vault_paths::{is_hidden_name, name_of, parent_of};
use crate::vault_scan::{scan, Heading, Link};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

/// A larger `.md` is listed but not read: it is not a note anyone wrote by hand.
pub const MAX_NOTE_BYTES: u64 = 5 * 1024 * 1024;
/// How deep `walk` goes. A vault this deep is a link loop, not a vault.
const MAX_DEPTH: usize = 40;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedLink {
    #[serde(flatten)]
    pub link: Link,
    /// The vault path this link points at, or `None` for a note that does not exist yet.
    pub resolved: Option<String>,
    /// The frontmatter property that holds this link; absent for a link in the body.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    pub path: String,
    pub name: String,
    pub mtime_ms: f64,
    /// When the file was made, for the graph's replay. Where the filesystem does not
    /// keep one (some Linux mounts) this is the modified time.
    pub created_ms: f64,
    pub size: u64,
    /// False for an iCloud placeholder: the note exists but its text is not on this computer.
    pub downloaded: bool,
    /// False when the text was not read (not downloaded, too large, or not UTF-8).
    pub scanned: bool,
    pub aliases: Vec<String>,
    pub tags: Vec<String>,
    pub links: Vec<ResolvedLink>,
    pub headings: Vec<Heading>,
    /// Every frontmatter property (`vault_scan::MAX_PROPERTIES` at most).
    pub properties: std::collections::BTreeMap<String, serde_json::Value>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileMeta {
    pub path: String,
    pub mtime_ms: f64,
    pub size: u64,
    pub downloaded: bool,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VaultIndex {
    pub notes: Vec<NoteMeta>,
    pub files: Vec<FileMeta>,
    pub folders: Vec<String>,
}

/// One file as a stat pass saw it.
#[derive(Clone, Debug, PartialEq)]
pub struct Stat {
    pub path: String,
    pub mtime_ms: f64,
    pub created_ms: f64,
    pub size: u64,
    pub is_note: bool,
    pub downloaded: bool,
}

fn created_ms_of(meta: &fs::Metadata) -> f64 {
    match meta
        .created()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
    {
        Some(d) => d.as_secs() as f64 * 1000.0 + d.subsec_nanos() as f64 / 1_000_000.0,
        None => mtime_ms_of(meta),
    }
}

fn is_note_name(name: &str) -> bool {
    // `get`, not a slice: three bytes back may be inside a multi-byte character.
    name.len() > 3
        && name
            .get(name.len() - 3..)
            .is_some_and(|ext| ext.eq_ignore_ascii_case(".md"))
}

/// `.Name.md.icloud` is how iCloud leaves a file that is not downloaded.
fn icloud_real_name(name: &str) -> Option<&str> {
    name.strip_prefix('.')?
        .strip_suffix(".icloud")
        .filter(|n| !n.is_empty())
}

fn ignored(path: &str, is_dir: bool, ignore: &[String]) -> bool {
    ignore.iter().any(|rule| {
        if rule.ends_with('/') {
            if is_dir {
                format!("{path}/").starts_with(rule.as_str())
            } else {
                path.starts_with(rule.as_str())
            }
        } else {
            path.contains(rule.as_str())
        }
    })
}

fn walk_dir(
    canon_root: &Path,
    dir: &Path,
    rel: &str,
    depth: usize,
    ignore: &[String],
    stats: &mut Vec<Stat>,
    folders: &mut Vec<String>,
) {
    if depth > MAX_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let raw_name = entry.file_name().to_string_lossy().to_string();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        // An iCloud placeholder stands for a FILE with an ordinary name. A folder named
        // like one, or one whose real name would be hidden (`....icloud` is "..",
        // `..obsidian.icloud` is ".obsidian"), is just a dot name and is skipped: taken at
        // its word it would index paths outside the vault or inside a hidden folder.
        let placeholder = if file_type.is_dir() {
            None
        } else {
            icloud_real_name(&raw_name).filter(|real| !is_hidden_name(real))
        };
        if placeholder.is_none() && is_hidden_name(&raw_name) {
            continue;
        }
        let name = placeholder.unwrap_or(&raw_name);
        let path = if rel.is_empty() {
            name.to_string()
        } else {
            format!("{rel}/{name}")
        };
        if file_type.is_dir() {
            if ignored(&path, true, ignore) {
                continue;
            }
            folders.push(path.clone());
            walk_dir(
                canon_root,
                &entry.path(),
                &path,
                depth + 1,
                ignore,
                stats,
                folders,
            );
            continue;
        }
        // A linked FILE is listed when it stays inside the vault. A linked folder never
        // is: following one is how a walk leaves the vault or never ends.
        let meta = if file_type.is_symlink() {
            let Ok(target) = fs::canonicalize(entry.path()) else {
                continue;
            };
            if !target.starts_with(canon_root) {
                continue;
            }
            match fs::metadata(&target) {
                Ok(m) if m.is_file() => m,
                _ => continue,
            }
        } else {
            match entry.metadata() {
                Ok(m) if m.is_file() => m,
                _ => continue,
            }
        };
        if ignored(&path, false, ignore) {
            continue;
        }
        stats.push(Stat {
            is_note: is_note_name(name),
            downloaded: placeholder.is_none(),
            mtime_ms: mtime_ms_of(&meta),
            created_ms: created_ms_of(&meta),
            size: meta.len(),
            path,
        });
    }
}

/// Stat every file in the vault. Reads no file contents.
pub fn walk(root: &Path, ignore: &[String]) -> (Vec<Stat>, Vec<String>) {
    let mut stats = Vec::new();
    let mut folders = Vec::new();
    if let Ok(canon) = fs::canonicalize(root) {
        walk_dir(&canon, root, "", 0, ignore, &mut stats, &mut folders);
    }
    stats.sort_by(|a, b| a.path.cmp(&b.path));
    stats.dedup_by(|a, b| a.path == b.path);
    folders.sort();
    (stats, folders)
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Diff {
    pub added: Vec<String>,
    pub changed: Vec<String>,
    pub removed: Vec<String>,
}

impl Diff {
    pub fn is_empty(&self) -> bool {
        self.added.is_empty() && self.changed.is_empty() && self.removed.is_empty()
    }
}

/// Compare two stat passes. A moved mtime or size, or a note arriving from iCloud, is a change.
pub fn diff(old: &[Stat], new: &[Stat]) -> Diff {
    let before: HashMap<&str, &Stat> = old.iter().map(|s| (s.path.as_str(), s)).collect();
    let after: HashSet<&str> = new.iter().map(|s| s.path.as_str()).collect();
    let mut d = Diff::default();
    for s in new {
        match before.get(s.path.as_str()) {
            None => d.added.push(s.path.clone()),
            Some(o) if *o != s => d.changed.push(s.path.clone()),
            Some(_) => {}
        }
    }
    for s in old {
        if !after.contains(s.path.as_str()) {
            d.removed.push(s.path.clone());
        }
    }
    d
}

fn depth_of(path: &str) -> usize {
    path.matches('/').count()
}

/// Collapse `.` and `..` segments; `None` when the path climbs above the vault root.
fn normalize(path: &str) -> Option<String> {
    let mut out: Vec<&str> = Vec::new();
    for seg in path.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                out.pop()?;
            }
            s => out.push(s),
        }
    }
    Some(out.join("/"))
}

/// Link resolution over one set of files. Built once per index, asked once per link.
pub(crate) struct Resolver<'a> {
    by_path: HashMap<String, &'a str>,
    by_name: HashMap<String, Vec<&'a str>>,
    by_alias: HashMap<String, Vec<&'a str>>,
}

impl<'a> Resolver<'a> {
    pub(crate) fn new(files: &'a [String], aliases: &'a HashMap<String, Vec<String>>) -> Self {
        let mut by_path = HashMap::new();
        let mut by_name: HashMap<String, Vec<&str>> = HashMap::new();
        let mut by_alias: HashMap<String, Vec<&str>> = HashMap::new();
        for f in files {
            let lower = f.to_lowercase();
            by_name
                .entry(name_of(&lower).to_string())
                .or_default()
                .push(f.as_str());
            by_path.entry(lower).or_insert(f.as_str());
        }
        for f in files {
            for alias in aliases.get(f).into_iter().flatten() {
                by_alias
                    .entry(alias.to_lowercase())
                    .or_default()
                    .push(f.as_str());
            }
        }
        // Shortest path first, then path order: the pick must not depend on walk order.
        let order = |a: &&str, b: &&str| depth_of(a).cmp(&depth_of(b)).then_with(|| a.cmp(b));
        by_name.values_mut().for_each(|v| v.sort_by(order));
        by_alias.values_mut().for_each(|v| v.sort_by(order));
        Self {
            by_path,
            by_name,
            by_alias,
        }
    }

    pub(crate) fn resolve(&self, target: &str, from: &str) -> Option<String> {
        let target = target.trim().replace('\\', "/");
        if target.is_empty() {
            return Some(from.to_string());
        }
        let rooted = target.starts_with('/');
        let lower = target.trim_start_matches('/').to_lowercase();
        // A note may be named without `.md`; any other file needs its extension.
        let forms: Vec<String> = if lower.ends_with(".md") {
            vec![lower.clone()]
        } else {
            vec![lower.clone(), format!("{lower}.md")]
        };
        // 1. A path from the vault root.
        for f in &forms {
            if let Some(hit) = normalize(f).and_then(|n| self.by_path.get(&n)) {
                return Some(hit.to_string());
            }
        }
        // 2. A path from the linking note's folder.
        if !rooted {
            let base = parent_of(from).to_lowercase();
            for f in &forms {
                if let Some(hit) =
                    normalize(&format!("{base}/{f}")).and_then(|n| self.by_path.get(&n))
                {
                    return Some(hit.to_string());
                }
            }
        }
        // 3. A file name (or the tail of a path) anywhere in the vault.
        for f in &forms {
            let Some(candidates) = self.by_name.get(name_of(f)) else {
                continue;
            };
            let hit = if f.contains('/') {
                let suffix = format!("/{f}");
                candidates
                    .iter()
                    .find(|c| c.to_lowercase().ends_with(&suffix))
            } else {
                candidates.first()
            };
            if let Some(hit) = hit {
                return Some(hit.to_string());
            }
        }
        // 4. A note's alias.
        if !lower.contains('/') {
            if let Some(hit) = self.by_alias.get(&lower).and_then(|v| v.first()) {
                return Some(hit.to_string());
            }
        }
        None
    }
}

/// Resolve one link target, by Obsidian's rules. `aliases` maps a note path to its aliases.
/// `build` keeps one `Resolver` for a whole index; this one-shot form is what the shared
/// fixture is checked through.
#[cfg(test)]
pub fn resolve(
    target: &str,
    from: &str,
    files: &[String],
    aliases: &HashMap<String, Vec<String>>,
) -> Option<String> {
    Resolver::new(files, aliases).resolve(target, from)
}

fn note_name(path: &str) -> String {
    let name = name_of(path);
    name[..name.len().saturating_sub(3)].to_string()
}

fn read_note(root: &Path, stat: &Stat) -> NoteMeta {
    let mut meta = NoteMeta {
        path: stat.path.clone(),
        name: note_name(&stat.path),
        mtime_ms: stat.mtime_ms,
        created_ms: stat.created_ms,
        size: stat.size,
        downloaded: stat.downloaded,
        scanned: false,
        aliases: Vec::new(),
        tags: Vec::new(),
        links: Vec::new(),
        headings: Vec::new(),
        properties: Default::default(),
    };
    if !stat.downloaded || stat.size > MAX_NOTE_BYTES {
        return meta;
    }
    let Ok(bytes) = fs::read(root.join(&stat.path)) else {
        return meta;
    };
    // No lossy conversion: a file that is not text is not scanned as if it were.
    let Ok(text) = String::from_utf8(bytes) else {
        return meta;
    };
    let scanned = scan(&text);
    meta.scanned = true;
    meta.aliases = scanned.aliases;
    meta.tags = scanned.tags;
    meta.headings = scanned.headings;
    meta.properties = scanned.properties;
    // Property links first (frontmatter comes first in the note), then the body's.
    meta.links = scanned
        .property_links
        .into_iter()
        .map(|(via, link)| ResolvedLink {
            link,
            resolved: None,
            via: Some(via),
        })
        .chain(scanned.links.into_iter().map(|link| ResolvedLink {
            link,
            resolved: None,
            via: None,
        }))
        .collect();
    meta
}

/// Build the index from a stat pass. With `previous`, only paths in `changed` are read
/// again; every link is resolved again regardless.
pub fn build(
    root: &Path,
    stats: &[Stat],
    folders: Vec<String>,
    previous: Option<&VaultIndex>,
    changed: &HashSet<String>,
) -> VaultIndex {
    let old: HashMap<&str, &NoteMeta> = previous
        .map(|p| p.notes.iter().map(|n| (n.path.as_str(), n)).collect())
        .unwrap_or_default();
    let mut notes = Vec::new();
    let mut files = Vec::new();
    for stat in stats {
        if !stat.is_note {
            files.push(FileMeta {
                path: stat.path.clone(),
                mtime_ms: stat.mtime_ms,
                size: stat.size,
                downloaded: stat.downloaded,
            });
            continue;
        }
        match old.get(stat.path.as_str()) {
            Some(prev) if !changed.contains(&stat.path) => {
                let mut kept = (*prev).clone();
                kept.mtime_ms = stat.mtime_ms;
                kept.created_ms = stat.created_ms;
                kept.size = stat.size;
                kept.downloaded = stat.downloaded;
                notes.push(kept);
            }
            _ => notes.push(read_note(root, stat)),
        }
    }
    let all_paths: Vec<String> = stats.iter().map(|s| s.path.clone()).collect();
    let aliases: HashMap<String, Vec<String>> = notes
        .iter()
        .filter(|n| !n.aliases.is_empty())
        .map(|n| (n.path.clone(), n.aliases.clone()))
        .collect();
    let resolver = Resolver::new(&all_paths, &aliases);
    for note in &mut notes {
        for link in &mut note.links {
            link.resolved = resolver.resolve(&link.link.target, &note.path);
        }
    }
    VaultIndex {
        notes,
        files,
        folders,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault_paths::temp_vault;
    use std::fs;

    fn put(root: &Path, rel: &str, body: &[u8]) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, body).unwrap();
    }

    fn index(root: &Path) -> VaultIndex {
        let (stats, folders) = walk(root, &[]);
        build(root, &stats, folders, None, &HashSet::new())
    }

    fn note<'a>(i: &'a VaultIndex, path: &str) -> &'a NoteMeta {
        i.notes
            .iter()
            .find(|n| n.path == path)
            .unwrap_or_else(|| panic!("no note {path}"))
    }

    #[test]
    fn resolver_matches_the_shared_fixture() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("vault_syntax_cases.json")).unwrap();
        let list = cases["resolve"].as_array().unwrap();
        assert!(list.len() >= 15);
        for c in list {
            let files: Vec<String> = serde_json::from_value(c["files"].clone()).unwrap();
            let aliases: HashMap<String, Vec<String>> = c
                .get("aliases")
                .map(|a| serde_json::from_value(a.clone()).unwrap())
                .unwrap_or_default();
            let got = resolve(
                c["target"].as_str().unwrap(),
                c["from"].as_str().unwrap(),
                &files,
                &aliases,
            );
            assert_eq!(
                got.as_deref(),
                c["expect"].as_str(),
                "{}",
                c["name"].as_str().unwrap()
            );
        }
    }

    #[test]
    fn walk_skips_hidden_and_ignored() {
        let root = temp_vault("walk");
        for f in [
            "a.md",
            ".obsidian/app.json",
            ".trash/x.md",
            ".git/HEAD",
            "Archive/old.md",
            "sub/b.md",
            "sub/pic.png",
            "sub/.hidden.md",
        ] {
            put(&root, f, b"x");
        }
        fs::create_dir_all(root.join("empty")).unwrap();
        let (stats, folders) = walk(&root, &["Archive/".to_string()]);
        let paths: Vec<&str> = stats.iter().map(|s| s.path.as_str()).collect();
        assert_eq!(paths, vec!["a.md", "sub/b.md", "sub/pic.png"]);
        assert_eq!(folders, vec!["empty".to_string(), "sub".to_string()]);
        assert!(stats[0].is_note && stats[0].downloaded);
        assert!(!stats[2].is_note);
        assert_eq!(stats[0].size, 1);
    }

    #[test]
    fn walk_ignore_without_a_slash_is_a_substring() {
        let root = temp_vault("walk-sub");
        put(&root, "notes/draft-a.md", b"x");
        put(&root, "notes/final.md", b"x");
        let (stats, _) = walk(&root, &["draft".to_string()]);
        assert_eq!(stats.len(), 1);
        assert_eq!(stats[0].path, "notes/final.md");
    }

    #[test]
    fn walk_reports_icloud_placeholder_under_real_name() {
        let root = temp_vault("icloud");
        put(&root, "d/.Note.md.icloud", b"plist");
        put(&root, ".Pic.png.icloud", b"plist");
        let (stats, _) = walk(&root, &[]);
        let n = stats.iter().find(|s| s.path == "d/Note.md").unwrap();
        assert!(!n.downloaded && n.is_note);
        let p = stats.iter().find(|s| s.path == "Pic.png").unwrap();
        assert!(!p.downloaded && !p.is_note);
    }

    #[test]
    fn walk_survives_names_shorter_than_an_extension_in_odd_bytes() {
        let root = temp_vault("emoji");
        for f in ["🙂", "é", "ab", "🙂.md", "x.MD"] {
            put(&root, f, b"x");
        }
        let (stats, _) = walk(&root, &[]);
        assert_eq!(stats.len(), 5);
        let notes: Vec<&str> = stats
            .iter()
            .filter(|s| s.is_note)
            .map(|s| s.path.as_str())
            .collect();
        assert_eq!(notes, vec!["x.MD", "🙂.md"]);
    }

    #[test]
    fn a_crafted_placeholder_name_cannot_leave_the_vault_or_unhide_a_folder() {
        let root = temp_vault("icloud-evil");
        // A FOLDER named like a placeholder for "..": its notes must not index as "../x.md".
        put(&root, "sub/....icloud/x.md", b"x");
        // A folder named like a placeholder for a real name is still just a dot folder.
        put(&root, ".Folder.icloud/y.md", b"y");
        // Placeholders whose real name would be hidden, "." or "..".
        put(&root, "..obsidian.icloud", b"p");
        put(&root, "...icloud", b"p");
        put(&root, "....icloud", b"p");
        put(&root, "ok.md", b"ok");
        let (stats, folders) = walk(&root, &[]);
        let paths: Vec<&str> = stats.iter().map(|s| s.path.as_str()).collect();
        assert_eq!(paths, vec!["ok.md"]);
        assert_eq!(folders, vec!["sub".to_string()]);
        assert!(stats.iter().all(|s| !s.path.contains("..")));
    }

    #[test]
    fn walk_of_a_missing_root_is_empty() {
        let (stats, folders) = walk(Path::new("/nope/not/here"), &[]);
        assert!(stats.is_empty() && folders.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn walk_does_not_follow_a_directory_link() {
        let root = temp_vault("walk-link");
        let outside = temp_vault("walk-link-out");
        put(&outside, "secret.md", b"s");
        put(&root, "a.md", b"a");
        std::os::unix::fs::symlink(&outside, root.join("out")).unwrap();
        std::os::unix::fs::symlink(&root, root.join("loop")).unwrap();
        let (stats, _) = walk(&root, &[]);
        assert_eq!(stats.len(), 1);
    }

    #[test]
    fn a_property_link_is_a_link_with_its_property_name() {
        let root = temp_vault("props");
        put(&root, "Plan.md", b"# Plan");
        put(
            &root,
            "a.md",
            b"---\nrelated: \"[[Plan]]\"\nstatus: draft\n---\nSee [[Plan]].",
        );
        let i = index(&root);
        let a = note(&i, "a.md");
        assert_eq!(a.properties["status"], "draft");
        let via: Vec<_> = a.links.iter().filter(|l| l.via.is_some()).collect();
        assert_eq!(via.len(), 1);
        assert_eq!(via[0].via.as_deref(), Some("related"));
        assert_eq!(via[0].resolved.as_deref(), Some("Plan.md"));
        assert_eq!(a.links.iter().filter(|l| l.via.is_none()).count(), 1);
        let json = serde_json::to_value(&a.links[1]).unwrap();
        assert!(
            json.get("via").is_none(),
            "absent when not a property link: {json}"
        );
        // Its line is the frontmatter line that holds it, so a rename can rewrite it there.
        assert_eq!(via[0].link.line, 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn build_resolves_links_and_marks_unresolved() {
        let root = temp_vault("build");
        put(
            &root,
            "a.md",
            "---\naliases: [Alpha]\n---\n# A\n[[b]] [[nope]] #t".as_bytes(),
        );
        put(&root, "b.md", b"[[Alpha]]");
        put(&root, "pic.png", b"png");
        let i = index(&root);
        let a = note(&i, "a.md");
        assert_eq!(a.name, "a");
        assert!(a.scanned);
        assert_eq!(a.aliases, vec!["Alpha"]);
        assert_eq!(a.tags, vec!["t"]);
        assert_eq!(a.headings.len(), 1);
        assert_eq!(a.links[0].resolved.as_deref(), Some("b.md"));
        assert_eq!(a.links[1].resolved, None);
        assert_eq!(note(&i, "b.md").links[0].resolved.as_deref(), Some("a.md"));
        assert_eq!(i.files.len(), 1);
        assert_eq!(i.files[0].path, "pic.png");
    }

    #[test]
    fn index_serializes_links_flat_and_camel_case() {
        let root = temp_vault("wire");
        put(&root, "a.md", b"[[b|x]]");
        put(&root, "b.md", b"");
        let v = serde_json::to_value(index(&root)).unwrap();
        let link = &v["notes"][0]["links"][0];
        assert_eq!(link["target"], "b");
        assert_eq!(link["alias"], "x");
        assert_eq!(link["resolved"], "b.md");
        assert!(v["notes"][0]["mtimeMs"].is_number());
        assert_eq!(v["notes"][0]["downloaded"], true);
    }

    #[test]
    fn build_survives_non_utf8_and_oversized_notes() {
        let root = temp_vault("bad");
        put(&root, "bad.md", &[0xff, 0xfe, 0x00]);
        put(&root, "big.md", &vec![b'a'; (MAX_NOTE_BYTES + 1) as usize]);
        put(&root, "ok.md", b"[[bad]]");
        put(&root, ".gone.md.icloud", b"p");
        let i = index(&root);
        assert!(!note(&i, "bad.md").scanned);
        assert!(!note(&i, "big.md").scanned);
        assert!(!note(&i, "gone.md").scanned);
        assert!(!note(&i, "gone.md").downloaded);
        assert!(note(&i, "bad.md").links.is_empty());
        // An unscanned note is still a link target.
        assert_eq!(
            note(&i, "ok.md").links[0].resolved.as_deref(),
            Some("bad.md")
        );
    }

    #[test]
    fn build_keeps_same_named_notes_apart_and_resolves_shortest() {
        let root = temp_vault("same");
        put(&root, "x/Note.md", b"one");
        put(&root, "x/y/Note.md", b"two");
        put(&root, "z/note.md", b"three");
        put(&root, "from.md", b"[[Note]] [[x/y/Note]]");
        let i = index(&root);
        assert_eq!(i.notes.len(), 4);
        let from = note(&i, "from.md");
        assert_eq!(from.links[0].resolved.as_deref(), Some("x/Note.md"));
        assert_eq!(from.links[1].resolved.as_deref(), Some("x/y/Note.md"));
    }

    #[test]
    fn incremental_build_rereads_only_changed_but_reresolves_all() {
        let root = temp_vault("incr");
        put(&root, "a.md", b"[[c]]");
        put(&root, "b.md", b"#first");
        let (stats, folders) = walk(&root, &[]);
        let first = build(&root, &stats, folders, None, &HashSet::new());
        assert_eq!(note(&first, "a.md").links[0].resolved, None);

        put(&root, "c.md", b"hello");
        // b.md changes on disk but is NOT in `changed`: its old scan must be reused.
        fs::write(root.join("b.md"), b"#second").unwrap();
        let (stats, folders) = walk(&root, &[]);
        let changed: HashSet<String> = ["c.md".to_string()].into_iter().collect();
        let second = build(&root, &stats, folders, Some(&first), &changed);
        assert_eq!(
            note(&second, "a.md").links[0].resolved.as_deref(),
            Some("c.md")
        );
        assert_eq!(note(&second, "b.md").tags, vec!["first"]);

        let changed: HashSet<String> = ["b.md".to_string()].into_iter().collect();
        let third = build(&root, &stats, Vec::new(), Some(&second), &changed);
        assert_eq!(note(&third, "b.md").tags, vec!["second"]);
    }

    fn st(path: &str, mtime: f64, size: u64) -> Stat {
        Stat {
            path: path.into(),
            mtime_ms: mtime,
            created_ms: mtime,
            size,
            is_note: true,
            downloaded: true,
        }
    }

    #[test]
    fn diff_reports_added_changed_removed() {
        let old = vec![
            st("a.md", 1.0, 1),
            st("b.md", 1.0, 1),
            st("c.md", 1.0, 1),
            st("d.md", 1.0, 1),
        ];
        let new = vec![
            st("a.md", 1.0, 1),
            st("b.md", 2.0, 1),
            st("c.md", 1.0, 9),
            st("e.md", 1.0, 1),
        ];
        let d = diff(&old, &new);
        assert_eq!(d.added, vec!["e.md"]);
        assert_eq!(d.changed, vec!["b.md", "c.md"]);
        assert_eq!(d.removed, vec!["d.md"]);
        assert!(!d.is_empty());
        assert!(diff(&old, &old).is_empty());
    }

    #[test]
    fn diff_sees_a_note_arriving_from_icloud() {
        let mut gone = st("a.md", 1.0, 1);
        gone.downloaded = false;
        let d = diff(&[gone], &[st("a.md", 1.0, 1)]);
        assert_eq!(d.changed, vec!["a.md"]);
    }
}
