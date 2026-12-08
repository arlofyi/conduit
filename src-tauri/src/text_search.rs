//! Search and replace across a project's files.
//!
//! ONE engine finds the matches, previews a replacement and performs it, so the three can
//! never disagree. (The older `search.rs` shells out to rg / git grep / grep, three tools
//! with three dialects; a replace computed by a fourth would not match what any of them
//! listed.) The pattern is a `regex` crate pattern; a plain-text query is escaped into one.
//!
//! - Files come from `git ls-files` (so `.gitignore` is honoured), else a bounded walk.
//! - A file that is not UTF-8, looks binary or is over `MAX_FILE_BYTES` is never searched
//!   and so never rewritten.
//! - A replace writes through `fsops::write_file_checked` with the stat the SEARCH read: a
//!   file that changed since is skipped and reported, never overwritten.
//! - An open, edited buffer is searched as the window holds it (`overrides`) and is
//!   replaced in the window through its model, never here.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

use crate::fsops;

/// Matches listed across the whole search; more than this is `truncated`.
pub const MAX_MATCHES: usize = 5000;
/// Matches listed for one file. The file's real count is still reported.
pub const MAX_PER_FILE: usize = 500;
/// A larger file is not searched (the editor will not open one for editing either).
pub const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
/// Characters of a line shown either side of a match.
pub const PREVIEW_BEFORE: usize = 60;
pub const PREVIEW_AFTER: usize = 200;
const WORKERS: usize = 4;

/// The newest search's id, per caller (`scope`: a window's label). A search that is no
/// longer its caller's newest stops between files. Per caller, because one id for the
/// whole app let a search in one window end another window's.
static CURRENT: std::sync::Mutex<Option<HashMap<String, u64>>> = std::sync::Mutex::new(None);

fn claim(scope: &str, id: u64) {
    let mut cur = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
    cur.get_or_insert_with(HashMap::new)
        .insert(scope.to_string(), id);
}

fn is_current(scope: &str, id: u64) -> bool {
    let cur = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
    cur.as_ref().and_then(|m| m.get(scope)).copied() == Some(id)
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    pub text: String,
    pub match_case: bool,
    pub whole_word: bool,
    pub regex: bool,
    /// Comma-separated globs; empty means every file.
    pub include: String,
    pub exclude: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    /// 1-based line and column (in characters) of the match's start.
    pub line: u32,
    pub col: u32,
    /// Byte offsets of the match in the file. `start` names the match for "replace this one".
    pub start: usize,
    pub end: usize,
    /// The match's line, cut around the match.
    pub before: String,
    pub matched: String,
    pub after: String,
    /// What the match becomes, when a replacement was given.
    pub replaced: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileHits {
    /// Relative to the searched directory, `/`-separated.
    pub path: String,
    /// The stat the file was read at; a replace sends it back. Zero for a buffer.
    pub mtime_ms: f64,
    pub size: u64,
    /// True when the text came from the window's unsaved buffer, not the disk.
    pub buffer: bool,
    pub hits: Vec<Hit>,
    /// Every match in the file, listed or not.
    pub total: usize,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub files: Vec<FileHits>,
    pub matches: usize,
    pub truncated: bool,
    pub searched: usize,
}

// ---- The pattern ----

pub fn build_regex(q: &Query) -> Result<Regex, String> {
    if q.text.is_empty() {
        return Err("empty query".into());
    }
    let core = if q.regex {
        q.text.clone()
    } else {
        regex::escape(&q.text)
    };
    let pattern = if q.whole_word {
        format!(r"\b(?:{core})\b")
    } else {
        core
    };
    RegexBuilder::new(&pattern)
        .case_insensitive(!q.match_case)
        .multi_line(true)
        .size_limit(4 * 1024 * 1024)
        .build()
        .map_err(|e| {
            // The first line of regex's message is the useful one.
            let text = e.to_string();
            let last = text
                .lines()
                .last()
                .unwrap_or("invalid pattern")
                .trim()
                .to_string();
            format!("Invalid pattern: {}", last.trim_start_matches("error: "))
        })
}

/// What one match becomes. A plain-text search replaces with the text as written; only a
/// regular expression search reads `$1` and `${name}`.
fn expand(caps: &regex::Captures, replacement: &str, is_regex: bool) -> String {
    if !is_regex {
        return replacement.to_string();
    }
    let mut out = String::new();
    caps.expand(replacement, &mut out);
    out
}

// ---- Globs ----

/// One glob as a regex. `**` crosses folders, `*` and `?` do not.
fn glob_regex(glob: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = glob.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '*' if chars.get(i + 1) == Some(&'*') => {
                i += 1;
                // `**/` also matches no folder at all.
                if chars.get(i + 1) == Some(&'/') {
                    i += 1;
                    out.push_str("(?:.*/)?");
                } else {
                    out.push_str(".*");
                }
            }
            '*' => out.push_str("[^/]*"),
            '?' => out.push_str("[^/]"),
            c => out.push_str(&regex::escape(&c.to_string())),
        }
        i += 1;
    }
    out
}

/// A comma-separated list of globs, as one matcher over `/`-separated relative paths.
/// A pattern with no `/` matches a file or folder of that name anywhere (`*.ts`,
/// `node_modules`); one with a `/` is read from the searched folder (`src/**/*.rs`), and
/// naming a folder takes everything under it. Empty means "no filter".
pub struct Globs(Option<Regex>);

impl Globs {
    pub fn new(list: &str) -> Result<Globs, String> {
        let parts: Vec<String> = list
            .split(',')
            .map(|p| p.trim().trim_start_matches("./").trim_end_matches('/'))
            .filter(|p| !p.is_empty())
            .map(|p| {
                let g = glob_regex(p);
                if p.contains('/') {
                    format!("^{g}(?:/.*)?$")
                } else {
                    format!("(?:^|/){g}(?:/.*)?$")
                }
            })
            .collect();
        if parts.is_empty() {
            return Ok(Globs(None));
        }
        Regex::new(&parts.join("|"))
            .map(|r| Globs(Some(r)))
            .map_err(|_| "Invalid file pattern".to_string())
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_none()
    }
    pub fn matches(&self, rel: &str) -> bool {
        self.0.as_ref().is_some_and(|r| r.is_match(rel))
    }
}

// ---- One text ----

fn clip_before(s: &str, max: usize) -> String {
    let n = s.chars().count();
    if n <= max {
        return s.trim_start().to_string();
    }
    let tail: String = s.chars().skip(n - max).collect();
    format!("…{tail}")
}

fn clip_after(s: &str, max: usize) -> String {
    let s = s.trim_end_matches(['\r', '\n']);
    if s.chars().count() <= max {
        return s.to_string();
    }
    let head: String = s.chars().take(max).collect();
    format!("{head}…")
}

/// Every match in `text` (empty matches are not matches), the first `limit` of them listed.
pub fn search_text(
    text: &str,
    re: &Regex,
    replacement: Option<(&str, bool)>,
    limit: usize,
) -> (Vec<Hit>, usize) {
    let mut hits = Vec::new();
    let mut total = 0;
    // The line number is carried forward: counting from the top for each match is
    // quadratic in a file with many of them.
    let mut line = 1u32;
    let mut counted_to = 0usize;
    for caps in re.captures_iter(text) {
        let m = caps.get(0).expect("group 0");
        if m.start() == m.end() {
            continue;
        }
        total += 1;
        if hits.len() >= limit {
            continue;
        }
        line += text[counted_to..m.start()]
            .bytes()
            .filter(|b| *b == b'\n')
            .count() as u32;
        counted_to = m.start();
        let line_start = text[..m.start()].rfind('\n').map_or(0, |i| i + 1);
        let line_end = text[m.end()..]
            .find('\n')
            .map_or(text.len(), |i| m.end() + i);
        let matched = m.as_str();
        hits.push(Hit {
            line,
            col: text[line_start..m.start()].chars().count() as u32 + 1,
            start: m.start(),
            end: m.end(),
            before: clip_before(&text[line_start..m.start()], PREVIEW_BEFORE),
            // A match that runs over lines is shown by its first.
            matched: clip_after(matched.lines().next().unwrap_or(""), PREVIEW_AFTER),
            after: clip_after(&text[m.end()..line_end], PREVIEW_AFTER),
            replaced: replacement.map(|(r, is_regex)| {
                clip_after(
                    expand(&caps, r, is_regex).lines().next().unwrap_or(""),
                    PREVIEW_AFTER,
                )
            }),
        });
    }
    (hits, total)
}

/// `text` with its matches replaced: all of them, or only the one starting at byte `only`.
/// Returns the new text and how many were replaced.
pub fn replace_text(
    text: &str,
    re: &Regex,
    replacement: &str,
    is_regex: bool,
    only: Option<usize>,
) -> (String, usize) {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    let mut count = 0;
    for caps in re.captures_iter(text) {
        let m = caps.get(0).expect("group 0");
        if m.start() == m.end() || only.is_some_and(|s| s != m.start()) {
            continue;
        }
        out.push_str(&text[last..m.start()]);
        out.push_str(&expand(&caps, replacement, is_regex));
        last = m.end();
        count += 1;
    }
    out.push_str(&text[last..]);
    (out, count)
}

// ---- Files ----

/// A file's text if it may be searched: UTF-8, not binary, not over the limit.
fn readable(path: &Path) -> Option<(String, fsops::FileStat)> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if bytes[..bytes.len().min(8192)].contains(&0) {
        return None;
    }
    let text = String::from_utf8(bytes).ok()?;
    // The stat AFTER the read: if the file was rewritten while it was being read, the
    // stat is the newer one and a replace of this (older) text would be... the same
    // risk either way; the checked write still refuses anything changed after this.
    let stat = fsops::stat_file(&path.to_string_lossy());
    Some((text, stat))
}

fn candidate_files(dir: &str, q: &Query) -> Result<Vec<String>, String> {
    let include = Globs::new(&q.include)?;
    let exclude = Globs::new(&q.exclude)?;
    let all = match crate::git::ls_files(dir) {
        Ok(files) if !files.is_empty() => files,
        _ => fsops::walk_files(dir, crate::git::LS_FILES_CAP / 2),
    };
    Ok(all
        .into_iter()
        .map(|f| f.replace('\\', "/"))
        .filter(|f| (include.is_empty() || include.matches(f)) && !exclude.matches(f))
        .collect())
}

fn join(dir: &str, rel: &str) -> std::path::PathBuf {
    Path::new(dir).join(rel)
}

/// Search every candidate file under `dir`. `overrides` maps an ABSOLUTE path to the text
/// the window holds for it (an edited buffer), which is searched in place of the file.
/// `id` makes the search cancellable: a newer call from the same `scope` ends this one.
pub fn search(
    dir: &str,
    q: &Query,
    replacement: Option<&str>,
    overrides: &HashMap<String, String>,
    scope: &str,
    id: u64,
) -> Result<Outcome, String> {
    let re = build_regex(q)?;
    let files = candidate_files(dir, q)?;
    claim(scope, id);
    let found = AtomicUsize::new(0);
    let rep = replacement.map(|r| (r, q.regex));

    let one = |rel: &String| -> Option<FileHits> {
        let abs = join(dir, rel);
        let (text, stat, buffer) = match overrides.get(&*abs.to_string_lossy()) {
            Some(text) => (
                text.clone(),
                fsops::FileStat {
                    mtime_ms: 0.0,
                    size: 0,
                    exists: true,
                },
                true,
            ),
            None => {
                let (text, stat) = readable(&abs)?;
                (text, stat, false)
            }
        };
        let (hits, total) = search_text(&text, &re, rep, MAX_PER_FILE);
        if total == 0 {
            return None;
        }
        found.fetch_add(hits.len(), Ordering::Relaxed);
        Some(FileHits {
            path: rel.clone(),
            mtime_ms: stat.mtime_ms,
            size: stat.size,
            buffer,
            hits,
            total,
        })
    };

    let chunk = files.len().div_ceil(WORKERS).max(1);
    let mut per_chunk: Vec<Vec<FileHits>> = Vec::new();
    let mut cancelled = false;
    std::thread::scope(|threads| {
        let handles: Vec<_> = files
            .chunks(chunk)
            .map(|part| {
                let one = &one;
                let found = &found;
                threads.spawn(move || {
                    let mut out = Vec::new();
                    for rel in part {
                        if !is_current(scope, id) {
                            return (out, true);
                        }
                        // Far past the limit there is nothing more worth reading.
                        if found.load(Ordering::Relaxed) > MAX_MATCHES * 2 {
                            break;
                        }
                        if let Some(f) = one(rel) {
                            out.push(f);
                        }
                    }
                    (out, false)
                })
            })
            .collect();
        for h in handles {
            let (out, stopped) = h.join().unwrap_or_default();
            cancelled |= stopped;
            per_chunk.push(out);
        }
    });
    if cancelled {
        return Err("cancelled".into());
    }

    // Chunks are in file order; cut the list at the limit, whole files first.
    let mut outcome = Outcome {
        searched: files.len(),
        ..Default::default()
    };
    for mut f in per_chunk.into_iter().flatten() {
        let room = MAX_MATCHES.saturating_sub(outcome.matches);
        if room == 0 {
            outcome.truncated = true;
            break;
        }
        if f.hits.len() > room {
            f.hits.truncate(room);
            outcome.truncated = true;
        }
        if f.hits.len() < f.total {
            outcome.truncated = true;
        }
        outcome.matches += f.hits.len();
        outcome.files.push(f);
    }
    Ok(outcome)
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub path: String,
    pub mtime_ms: f64,
    pub size: u64,
    /// Replace only the match starting at this byte; absent means every match.
    pub only: Option<usize>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Replaced {
    pub path: String,
    pub replaced: usize,
    /// Why nothing was written, in words for the person.
    pub skipped: Option<String>,
    pub mtime_ms: f64,
    pub size: u64,
}

pub const SKIP_CHANGED: &str = "changed since the search";
pub const SKIP_UNREADABLE: &str = "could not be read";
pub const SKIP_NO_MATCH: &str = "no longer matches";

/// Replace in files on disk. Each file is written against the stat the search read; one
/// that changed since (or vanished) is skipped, never overwritten.
pub fn replace_in_files(
    dir: &str,
    q: &Query,
    replacement: &str,
    targets: &[Target],
) -> Result<Vec<Replaced>, String> {
    let re = build_regex(q)?;
    Ok(targets
        .iter()
        .map(|t| {
            let skip = |why: &str| Replaced {
                path: t.path.clone(),
                replaced: 0,
                skipped: Some(why.to_string()),
                mtime_ms: t.mtime_ms,
                size: t.size,
            };
            // The path came from this module's own search, relative to `dir`; refuse one
            // that would leave it.
            if t.path.split('/').any(|s| s == "..") || Path::new(&t.path).is_absolute() {
                return skip(SKIP_UNREADABLE);
            }
            let abs = join(dir, &t.path);
            let Some((text, _)) = readable(&abs) else {
                return skip(SKIP_UNREADABLE);
            };
            let (next, count) = replace_text(&text, &re, replacement, q.regex, t.only);
            if count == 0 {
                return skip(SKIP_NO_MATCH);
            }
            let expected = fsops::ExpectedStat {
                mtime_ms: t.mtime_ms,
                size: t.size,
            };
            match fsops::write_file_checked(&abs.to_string_lossy(), &next, Some(expected)) {
                Ok(stat) => Replaced {
                    path: t.path.clone(),
                    replaced: count,
                    skipped: None,
                    mtime_ms: stat.mtime_ms,
                    size: stat.size,
                },
                Err(e) if e == fsops::SAVE_CONFLICT || e == fsops::SAVE_MISSING => {
                    skip(SKIP_CHANGED)
                }
                Err(_) => skip("could not be written"),
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(text: &str) -> Query {
        Query {
            text: text.into(),
            ..Default::default()
        }
    }
    fn re(query: &Query) -> Regex {
        build_regex(query).unwrap()
    }
    /// Each test that searches is its own caller, so parallel tests do not end each other.
    const SCOPE: &str = "test-search";
    fn tmp(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!(
            "conduit-text-search-{tag}-{}-{}",
            std::process::id(),
            fsops::test_serial()
        ));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn plain_text_is_literal_and_ignores_case_unless_asked() {
        let (hits, total) = search_text("a.b A.B axb", &re(&q("a.b")), None, 10);
        assert_eq!(total, 2);
        assert_eq!(hits.iter().map(|h| h.start).collect::<Vec<_>>(), vec![0, 4]);
        let case = Query {
            match_case: true,
            ..q("a.b")
        };
        assert_eq!(search_text("a.b A.B", &re(&case), None, 10).1, 1);
    }

    #[test]
    fn whole_word_and_regex() {
        let word = Query {
            whole_word: true,
            ..q("cat")
        };
        assert_eq!(
            search_text("cat concat cat_ (cat)", &re(&word), None, 10).1,
            2
        );
        let rx = Query {
            regex: true,
            ..q(r"f(o+)")
        };
        let (hits, _) = search_text("fo fooo", &re(&rx), Some(("<$1>", true)), 10);
        assert_eq!(hits[1].replaced.as_deref(), Some("<ooo>"));
        assert!(build_regex(&Query {
            regex: true,
            ..q("(")
        })
        .unwrap_err()
        .starts_with("Invalid pattern"));
        assert!(build_regex(&q("")).is_err());
    }

    #[test]
    fn a_hit_knows_its_line_column_and_surroundings() {
        let text = "first\n  let naïve = thing;\nlast thing";
        let (hits, total) = search_text(text, &re(&q("thing")), None, 10);
        assert_eq!(total, 2);
        assert_eq!((hits[0].line, hits[0].col), (2, 15));
        assert_eq!(hits[0].before, "let naïve = ");
        assert_eq!(hits[0].matched, "thing");
        assert_eq!(hits[0].after, ";");
        assert_eq!((hits[1].line, hits[1].col), (3, 6));
        assert_eq!(&text[hits[1].start..hits[1].end], "thing");
    }

    #[test]
    fn the_listed_hits_stop_at_the_limit_but_the_count_does_not() {
        let text = "x ".repeat(50);
        let (hits, total) = search_text(&text, &re(&q("x")), None, 7);
        assert_eq!((hits.len(), total), (7, 50));
    }

    #[test]
    fn empty_matches_are_not_matches() {
        let rx = Query {
            regex: true,
            ..q("a*")
        };
        assert_eq!(search_text("bab", &re(&rx), None, 10).1, 1);
        assert_eq!(
            replace_text("bab", &re(&rx), "-", true, None),
            ("b-b".into(), 1)
        );
    }

    #[test]
    fn replace_all_or_only_one() {
        let query = q("cat");
        assert_eq!(
            replace_text("cat cat cat", &re(&query), "dog", false, None),
            ("dog dog dog".into(), 3)
        );
        assert_eq!(
            replace_text("cat cat cat", &re(&query), "dog", false, Some(4)),
            ("cat dog cat".into(), 1)
        );
        assert_eq!(
            replace_text("cat", &re(&query), "dog", false, Some(9)),
            ("cat".into(), 0)
        );
    }

    #[test]
    fn a_plain_replacement_is_never_read_as_a_group_reference() {
        assert_eq!(
            replace_text("price", &re(&q("price")), "$1.00", false, None).0,
            "$1.00"
        );
        let rx = Query {
            regex: true,
            ..q(r"(\w+)@(\w+)")
        };
        assert_eq!(
            replace_text("me@here", &re(&rx), "${2}:$1", true, None).0,
            "here:me"
        );
    }

    #[test]
    fn what_search_lists_is_what_replace_changes() {
        // The preview and the edit come from one engine: each hit's `replaced`, put at its
        // offsets, gives exactly the replaced text.
        let rx = Query {
            regex: true,
            ..q(r"(\d+)px")
        };
        let text = "a 12px b 7px\nc 100px";
        let (hits, _) = search_text(text, &re(&rx), Some(("${1}rem", true)), 10);
        let mut by_hand = String::new();
        let mut last = 0;
        for h in &hits {
            by_hand.push_str(&text[last..h.start]);
            by_hand.push_str(h.replaced.as_deref().unwrap());
            last = h.end;
        }
        by_hand.push_str(&text[last..]);
        assert_eq!(
            by_hand,
            replace_text(text, &re(&rx), "${1}rem", true, None).0
        );
    }

    #[test]
    fn globs() {
        let g = Globs::new("*.ts, src/**/*.rs ,docs").unwrap();
        for yes in [
            "a.ts",
            "deep/er/a.ts",
            "src/x.rs",
            "src/a/b/x.rs",
            "docs/a.md",
            "x/docs/y.md",
        ] {
            assert!(g.matches(yes), "{yes}");
        }
        for no in ["a.tsx", "lib/x.rs", "mydocs/a.md", "a.ts.bak"] {
            assert!(!g.matches(no), "{no}");
        }
        assert!(Globs::new(" , ").unwrap().is_empty());
        assert!(!Globs::new("").unwrap().matches("anything"));
        assert!(Globs::new("node_modules")
            .unwrap()
            .matches("a/node_modules/x/y.js"));
        assert!(Globs::new("./src/").unwrap().matches("src/a.ts"));
    }

    #[test]
    fn search_reads_files_skips_binary_and_honours_globs_and_buffers() {
        let d = tmp("search");
        std::fs::create_dir_all(d.join("src")).unwrap();
        std::fs::write(d.join("src/a.ts"), "needle one\nneedle two\n").unwrap();
        std::fs::write(d.join("b.md"), "a needle\n").unwrap();
        std::fs::write(d.join("bin.dat"), b"needle\0\0").unwrap();
        std::fs::write(d.join("latin.txt"), [b'n', 0xE9, b'e', b'd', b'l', b'e']).unwrap();
        let dir = d.to_string_lossy().to_string();
        let none = HashMap::new();

        let all = search(&dir, &q("needle"), None, &none, SCOPE, 1).unwrap();
        let paths: Vec<&str> = all.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths.len(), 2);
        assert!(paths.contains(&"src/a.ts") && paths.contains(&"b.md"));
        assert_eq!(all.matches, 3);
        assert!(!all.truncated);

        let only_ts = Query {
            include: "*.ts".into(),
            ..q("needle")
        };
        assert_eq!(
            search(&dir, &only_ts, None, &none, SCOPE, 2)
                .unwrap()
                .files
                .len(),
            1
        );
        let no_src = Query {
            exclude: "src".into(),
            ..q("needle")
        };
        assert_eq!(
            search(&dir, &no_src, None, &none, SCOPE, 3).unwrap().files[0].path,
            "b.md"
        );

        // An edited buffer is searched as the window holds it.
        let mut buffers = HashMap::new();
        buffers.insert(
            d.join("b.md").to_string_lossy().to_string(),
            "nothing here".to_string(),
        );
        let with = search(&dir, &q("needle"), None, &buffers, SCOPE, 4).unwrap();
        assert_eq!(with.files.len(), 1);
        buffers.insert(
            d.join("b.md").to_string_lossy().to_string(),
            "needle needle".to_string(),
        );
        let with = search(&dir, &q("needle"), None, &buffers, SCOPE, 5).unwrap();
        let b = with.files.iter().find(|f| f.path == "b.md").unwrap();
        assert!(b.buffer && b.total == 2);
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn replace_writes_what_was_searched_and_skips_what_changed() {
        let d = tmp("replace");
        std::fs::write(d.join("a.txt"), "cat cat\n").unwrap();
        std::fs::write(d.join("b.txt"), "cat\n").unwrap();
        let dir = d.to_string_lossy().to_string();
        let found = search(
            &dir,
            &q("cat"),
            Some("dog"),
            &HashMap::new(),
            "test-replace",
            10,
        )
        .unwrap();
        let target = |name: &str, only| {
            let f = found.files.iter().find(|f| f.path == name).unwrap();
            Target {
                path: f.path.clone(),
                mtime_ms: f.mtime_ms,
                size: f.size,
                only,
            }
        };
        // Someone rewrites b.txt after the search.
        std::fs::write(d.join("b.txt"), "cat, edited by someone else\n").unwrap();

        let done = replace_in_files(
            &dir,
            &q("cat"),
            "dog",
            &[target("a.txt", None), target("b.txt", None)],
        )
        .unwrap();
        assert_eq!((done[0].replaced, done[0].skipped.clone()), (2, None));
        assert_eq!(
            std::fs::read_to_string(d.join("a.txt")).unwrap(),
            "dog dog\n"
        );
        assert_eq!(done[1].skipped.as_deref(), Some(SKIP_CHANGED));
        assert_eq!(
            std::fs::read_to_string(d.join("b.txt")).unwrap(),
            "cat, edited by someone else\n"
        );

        // The stat a replace returns is good for the next one.
        let again = Target {
            path: "a.txt".into(),
            mtime_ms: done[0].mtime_ms,
            size: done[0].size,
            only: Some(4),
        };
        let done = replace_in_files(&dir, &q("dog"), "cow", &[again]).unwrap();
        assert_eq!(done[0].replaced, 1);
        assert_eq!(
            std::fs::read_to_string(d.join("a.txt")).unwrap(),
            "dog cow\n"
        );
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn replace_refuses_a_path_outside_the_folder() {
        let d = tmp("escape");
        let outside = d.join("outside.txt");
        std::fs::write(&outside, "cat\n").unwrap();
        let inner = d.join("inner");
        std::fs::create_dir_all(&inner).unwrap();
        let dir = inner.to_string_lossy().to_string();
        let stat = fsops::stat_file(&outside.to_string_lossy());
        for path in [
            "../outside.txt".to_string(),
            outside.to_string_lossy().to_string(),
        ] {
            let t = Target {
                path,
                mtime_ms: stat.mtime_ms,
                size: stat.size,
                only: None,
            };
            let done = replace_in_files(&dir, &q("cat"), "dog", &[t]).unwrap();
            assert!(done[0].skipped.is_some());
        }
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "cat\n");
        std::fs::remove_dir_all(&d).ok();
    }

    /// Not a check: a measurement, run by hand against a real folder.
    /// `CONDUIT_SEARCH_DIR=<repo> cargo test --lib time_a_real_search -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn time_a_real_search() {
        let Ok(dir) = std::env::var("CONDUIT_SEARCH_DIR") else {
            return;
        };
        for text in ["useStore", "fn ", "zzzz-not-there"] {
            let t = std::time::Instant::now();
            let o = search(&dir, &q(text), None, &HashMap::new(), "test-time", 1).unwrap();
            eprintln!(
                "{text:?}: {} files searched, {} with matches, {} listed, truncated {}, {:?}",
                o.searched,
                o.files.len(),
                o.matches,
                o.truncated,
                t.elapsed()
            );
        }
    }

    #[test]
    fn a_newer_search_ends_an_older_one_of_the_same_caller_only() {
        claim("win-a", 1);
        claim("win-b", 1);
        assert!(is_current("win-a", 1));
        claim("win-a", 2);
        assert!(!is_current("win-a", 1));
        assert!(is_current("win-a", 2));
        // Another window's search is untouched.
        assert!(is_current("win-b", 1));
        assert!(!is_current("win-never", 1));
    }
}
