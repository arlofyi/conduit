//! Read-only git queries for the right panel. Ports GitInfo.swift. Never mutates.

use std::process::Command;

use serde::Serialize;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub status: String,
    pub path: String,
    pub added: i64,
    pub removed: i64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub hash: String,
    pub subject: String,
}

/// A commit with enough topology to draw a branch graph.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GraphCommit {
    pub hash: String,
    pub parents: Vec<String>,
    pub subject: String,
    pub author: String,
    /// Decorations from %D, e.g. "HEAD -> main, origin/main, tag: v1" ("" if none).
    pub refs: String,
}

// ---- Running git in a folder Conduit did not make ----
//
// Conduit runs `git status` and `git diff` by itself, on a timer, in whatever folder the
// user opened. Git lets a repository's OWN config name programs to run during exactly
// those commands, so a folder that arrives with a prepared `.git/config` (an archive, a
// shared drive -- a clone does not carry one) would run its program the moment it was
// opened, before the user started anything in it. `command` and `hardened_args` close
// the three ways that happens on a read:
//   - `core.fsmonitor` set to a program: run on every index refresh (`status`, `diff`).
//   - `diff.external` / `diff.<driver>.command`: run by `diff`, `show`, `log -p`.
//   - `diff.<driver>.textconv`: the same commands.
// NOT closed: clean/smudge filters (`filter.<name>.*`). They are named per repository and
// cannot be switched off without knowing the names; they need the same prepared config.

/// How long a folder's `core.fsmonitor` answer is reused. Polls run every few seconds;
/// asking each time would double the processes they start.
const FSMONITOR_PROBE_TTL: std::time::Duration = std::time::Duration::from_secs(60);

/// Does this `core.fsmonitor` value name a PROGRAM? Unset and git's booleans do not: a
/// boolean selects git's built-in daemon, which runs nothing of the repository's, and is
/// left on because it is what makes `status` fast in a large repository.
fn fsmonitor_is_program(value: &str) -> bool {
    !matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "" | "true" | "false" | "yes" | "no" | "on" | "off" | "1" | "0"
    )
}

/// Whether `dir`'s effective config sets `core.fsmonitor` to a program, cached per folder.
/// Reading config runs nothing. A probe that fails answers "no": git itself is then
/// missing or `dir` is not a repository, and the command that follows fails the same way.
fn fsmonitor_program_in(dir: &str) -> bool {
    use crate::NoWindow;
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;
    static SEEN: OnceLock<Mutex<HashMap<String, (Instant, bool)>>> = OnceLock::new();
    let seen = SEEN.get_or_init(Default::default);
    if let Some((at, answer)) = seen
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(dir)
        .copied()
    {
        if at.elapsed() < FSMONITOR_PROBE_TTL {
            return answer;
        }
    }
    let answer = Command::new("git")
        .args(["config", "--get", "core.fsmonitor"])
        .current_dir(dir)
        .no_window()
        .output()
        .map(|o| fsmonitor_is_program(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or(false);
    let mut map = seen.lock().unwrap_or_else(|e| e.into_inner());
    // Folders come and go with worktrees; do not keep every one ever seen.
    if map.len() > 512 {
        map.retain(|_, (at, _)| at.elapsed() < FSMONITOR_PROBE_TTL);
    }
    map.insert(dir.to_string(), (Instant::now(), answer));
    answer
}

/// `git`, in `dir`, unable to run a file-monitor program the repository's config names.
/// Every git process Conduit starts in a user's folder goes through here.
pub(crate) fn command(dir: &str) -> Command {
    use crate::NoWindow;
    let mut cmd = Command::new("git");
    if fsmonitor_program_in(dir) {
        cmd.args(["-c", "core.fsmonitor=false"]);
    }
    cmd.current_dir(dir).no_window();
    cmd
}

/// `args` with the options that stop `diff`, `show` and `log` running a diff or textconv
/// program from the repository's config. Other subcommands are returned as they came.
pub(crate) fn hardened_args<'a>(args: &[&'a str]) -> Vec<&'a str> {
    let mut out: Vec<&'a str> = Vec::with_capacity(args.len() + 2);
    let mut rest = args.iter();
    if let Some(first) = rest.next() {
        out.push(first);
        if matches!(*first, "diff" | "show" | "log") {
            out.extend(["--no-ext-diff", "--no-textconv"]);
        }
    }
    out.extend(rest);
    out
}

fn run(args: &[&str], dir: &str) -> String {
    command(dir)
        .args(hardened_args(args))
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default()
}

/// Like `run` but for user-invoked queries: nonzero exit / spawn failure surface as
/// Err(stderr) instead of silently becoming "". Polling keeps `run`'s contract.
fn run_checked(args: &[&str], dir: &str) -> Result<String, String> {
    let out = command(dir)
        .args(hardened_args(args))
        .output()
        .map_err(|e| format!("failed to run git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() {
            format!("git exited with {}", out.status)
        } else {
            err
        })
    }
}

/// The git toplevel of `dir`, trimmed of whitespace and nothing else.
///
/// Deliberately NOT canonicalized: continuity hashes exactly this string to build its
/// `cwd_hash`, and canonicalizing would break the match on macOS, where /tmp is a symlink
/// to /private/tmp. See `continuity_feed::cwd_hash_of`.
pub fn toplevel(dir: &str) -> Option<String> {
    run_checked(&["rev-parse", "--show-toplevel"], dir)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Absolute path -> repo-relative with forward slashes (what `git show HEAD:<p>`
/// wants). Canonicalizes both sides so macOS /tmp-symlinks and Windows verbatim
/// prefixes can't break the strip.
fn repo_relative(dir: &str, path: &str) -> Result<String, String> {
    let top = run_checked(&["rev-parse", "--show-toplevel"], dir)?
        .trim()
        .to_string();
    let top = std::fs::canonicalize(&top).map_err(|e| format!("repo root: {e}"))?;
    let abs = std::fs::canonicalize(path).map_err(|e| format!("path: {e}"))?;
    abs.strip_prefix(&top)
        .map_err(|_| "file is outside the repository".to_string())
        .map(|rel| rel.to_string_lossy().replace('\\', "/"))
}

/// Max diff text returned to a phone — a big diff is unreadable there anyway.
const DIFF_TEXT_CAP: usize = 48 * 1024;

/// Unified diff of one file against HEAD, for phone review. An untracked file (not
/// in HEAD) is shown as all-added via `--no-index` against /dev/null. Output is
/// capped with a truncation marker.
pub fn diff_text(dir: &str, path: &str) -> Result<String, String> {
    let rel = repo_relative(dir, path)?;
    let mut out = run_checked(&["diff", "HEAD", "--", &rel], dir)?;
    if out.trim().is_empty() {
        // `--no-index` exits 1 when the files differ, so use the unchecked `run`.
        let added = run(&["diff", "--no-index", "--", "/dev/null", &rel], dir);
        out = if added.trim().is_empty() {
            format!("(no changes to {rel} against HEAD)")
        } else {
            added
        };
    }
    if out.len() > DIFF_TEXT_CAP {
        out.truncate(DIFF_TEXT_CAP);
        out.push_str("\n… (diff truncated — review the rest on the desktop)");
    }
    Ok(out)
}

/// Same 24 MB bound as fsops::read_file — a diff original larger than the editor
/// would load anyway is refused rather than truncated (a truncated original would
/// render as a giant bogus deletion).
const SHOW_CAP: usize = 24 * 1024 * 1024;

/// Content of `HEAD:<path>` for the diff editor's original (left) side. A path that
/// exists on disk but not in HEAD (new/untracked file) resolves to Ok("") so the
/// diff renders as all-added instead of erroring.
pub fn show_head(dir: &str, path: &str) -> Result<String, String> {
    let rel = repo_relative(dir, path)?;
    let spec = format!("HEAD:{rel}");
    if run_checked(&["cat-file", "-e", &spec], dir).is_err() {
        return Ok(String::new());
    }
    let content = run_checked(&["show", &spec], dir)?;
    if content.len() > SHOW_CAP {
        return Err("file at HEAD is too large to diff".into());
    }
    Ok(content)
}

/// One contiguous change against HEAD, expressed in NEW-file line numbers, parsed
/// from a `git diff -U0` hunk header. `deleted` hunks have count 0 — they mark the
/// gap AFTER line `start` (start may be 0 for a deletion at the top of the file).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    /// "added" | "modified" | "deleted"
    pub kind: String,
    /// First affected line in the new file (1-based; see `deleted` caveat above).
    pub start: u32,
    /// Affected line count in the new file (0 for pure deletions).
    pub count: u32,
    /// The lines HEAD had here, without their line endings: what "revert this change"
    /// puts back, and what the editor shows as "before". Empty for an added hunk.
    pub removed: Vec<String>,
}

/// Parse `@@ -a[,b] +c[,d] @@` headers out of `git diff -U0` output. Pure so it's
/// unit-testable; everything that isn't a hunk header is ignored.
pub fn parse_hunks(diff: &str) -> Vec<Hunk> {
    let mut out: Vec<Hunk> = Vec::new();
    for line in diff.lines() {
        let Some(rest) = line.strip_prefix("@@ -") else {
            // Inside a hunk a `-` line is one HEAD had. Before the first hunk the same
            // prefix is the `--- a/file` header, which `out` being empty rules out.
            if let (Some(old), Some(hunk)) = (line.strip_prefix('-'), out.last_mut()) {
                hunk.removed.push(old.to_string());
            }
            continue;
        };
        let Some((ranges, _)) = rest.split_once(" @@") else {
            continue;
        };
        let Some((old, new)) = ranges.split_once(" +") else {
            continue;
        };
        let parse_range = |r: &str| -> Option<(u32, u32)> {
            match r.split_once(',') {
                Some((s, c)) => Some((s.parse().ok()?, c.parse().ok()?)),
                None => Some((r.parse().ok()?, 1)),
            }
        };
        let (Some((_, old_count)), Some((new_start, new_count))) =
            (parse_range(old), parse_range(new))
        else {
            continue;
        };
        let kind = if new_count == 0 {
            "deleted"
        } else if old_count == 0 {
            "added"
        } else {
            "modified"
        };
        out.push(Hunk {
            kind: kind.into(),
            start: new_start,
            count: new_count,
            removed: Vec::new(),
        });
    }
    out
}

/// Gutter change stripes: hunks of the working tree vs HEAD for one file.
/// A file not in HEAD yields no hunks — the frontend already knows it's all-new
/// from show_head() == "".
pub fn diff_hunks(dir: &str, path: &str) -> Result<Vec<Hunk>, String> {
    let rel = repo_relative(dir, path)?;
    let out = run_checked(&["diff", "-U0", "HEAD", "--", &rel], dir)?;
    Ok(parse_hunks(&out))
}

/// Who last changed one line, for the editor's "blame this line".
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Blame {
    /// Short commit id; empty when the line is not committed yet.
    pub sha: String,
    pub author: String,
    /// Seconds since the epoch.
    pub time: i64,
    pub summary: String,
    pub uncommitted: bool,
}

/// Parse `git blame --porcelain` for ONE line. Pure.
pub fn parse_blame(out: &str) -> Option<Blame> {
    let mut lines = out.lines();
    let sha = lines.next()?.split_whitespace().next()?.to_string();
    if sha.len() < 7 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let mut blame = Blame {
        uncommitted: sha.chars().all(|c| c == '0'),
        sha: sha[..7].to_string(),
        author: String::new(),
        time: 0,
        summary: String::new(),
    };
    for line in lines {
        if let Some(v) = line.strip_prefix("author ") {
            blame.author = v.to_string();
        } else if let Some(v) = line.strip_prefix("author-time ") {
            blame.time = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("summary ") {
            blame.summary = v.to_string();
        } else if line.starts_with('\t') {
            break; // the line's own text: the header is over
        }
    }
    if blame.uncommitted {
        blame.sha.clear();
    }
    Some(blame)
}

/// Blame one line of the file as it is on disk. Asked for by the person, never polled.
pub fn blame_line(dir: &str, path: &str, line: u32) -> Result<Blame, String> {
    let rel = repo_relative(dir, path)?;
    let range = format!("{line},{line}");
    let out = run_checked(&["blame", "--porcelain", "-L", &range, "--", &rel], dir)?;
    parse_blame(&out).ok_or_else(|| "no blame for this line".to_string())
}

/// Everything Quick Open can offer in a repo: tracked + untracked, gitignore-aware.
/// Paths come back repo-relative (forward slashes) exactly as git prints them.
pub const LS_FILES_CAP: usize = 20_000;

pub fn ls_files(dir: &str) -> Result<Vec<String>, String> {
    let out = run_checked(&["ls-files", "-co", "--exclude-standard"], dir)?;
    Ok(out
        .lines()
        .filter(|l| !l.is_empty())
        .take(LS_FILES_CAP)
        .map(String::from)
        .collect())
}

pub fn current_branch(dir: &str) -> Option<String> {
    let out = run(&["rev-parse", "--abbrev-ref", "HEAD"], dir)
        .trim()
        .to_string();
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

pub fn changes(dir: &str) -> Vec<Change> {
    // numstat: added/removed counts per path
    let mut counts: std::collections::HashMap<String, (i64, i64)> =
        std::collections::HashMap::new();
    for line in run(&["diff", "--numstat", "HEAD"], dir).lines() {
        let parts: Vec<&str> = line.splitn(3, '\t').collect();
        if parts.len() == 3 {
            counts.insert(
                parts[2].to_string(),
                (parts[0].parse().unwrap_or(0), parts[1].parse().unwrap_or(0)),
            );
        }
    }

    let mut out = Vec::new();
    // -uall expands untracked directories to individual files (otherwise an
    // untracked dir shows as a single "foo/" entry).
    for line in run(&["status", "--porcelain", "-uall"], dir).lines() {
        if line.len() <= 3 {
            continue;
        }
        let field = line[..2].trim();
        let path = line[3..].to_string();
        let letter = field
            .chars()
            .next()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "M".into());
        let (added, removed) = counts.get(&path).copied().unwrap_or((0, 0));
        out.push(Change {
            status: if letter == "?" { "A".into() } else { letter },
            path,
            added,
            removed,
        });
    }
    out
}

pub fn commits(dir: &str, limit: usize) -> Vec<Commit> {
    run(
        &["log", "--pretty=%h\u{1f}%s", "-n", &limit.to_string()],
        dir,
    )
    .lines()
    .filter_map(|line| {
        let parts: Vec<&str> = line.split('\u{1f}').collect();
        if parts.len() == 2 {
            Some(Commit {
                hash: parts[0].to_string(),
                subject: parts[1].to_string(),
            })
        } else {
            None
        }
    })
    .collect()
}

pub fn graph(dir: &str, limit: usize) -> Vec<GraphCommit> {
    // %h hash · %p parents (space-sep) · %s subject · %an author · %D decorations
    run(
        &[
            "log",
            "--pretty=tformat:%h\u{1f}%p\u{1f}%s\u{1f}%an\u{1f}%D",
            "-n",
            &limit.to_string(),
        ],
        dir,
    )
    .lines()
    .filter_map(|line| {
        let f: Vec<&str> = line.splitn(5, '\u{1f}').collect();
        if f.len() < 5 {
            return None;
        }
        Some(GraphCommit {
            hash: f[0].to_string(),
            parents: f[1].split_whitespace().map(String::from).collect(),
            subject: f[2].to_string(),
            author: f[3].to_string(),
            refs: f[4].to_string(),
        })
    })
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_program_counts_as_a_fsmonitor_program() {
        for builtin in [
            "", "\n", "true", "TRUE\n", "false", "yes", "no", "on", "off", "1", "0",
        ] {
            assert!(!fsmonitor_is_program(builtin), "{builtin:?}");
        }
        for program in [
            ".git/hooks/fsmonitor-watchman",
            "/tmp/x.sh\n",
            "sh -c 'id'",
            "2",
        ] {
            assert!(fsmonitor_is_program(program), "{program:?}");
        }
    }

    #[test]
    fn diff_show_and_log_lose_their_external_programs_and_nothing_else_changes() {
        assert_eq!(
            hardened_args(&["diff", "HEAD", "--", "a.rs"]),
            [
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "HEAD",
                "--",
                "a.rs"
            ]
        );
        assert_eq!(
            hardened_args(&["show", "HEAD:a.rs"]),
            ["show", "--no-ext-diff", "--no-textconv", "HEAD:a.rs"]
        );
        assert_eq!(
            hardened_args(&["log", "-n", "5"]),
            ["log", "--no-ext-diff", "--no-textconv", "-n", "5"]
        );
        assert_eq!(
            hardened_args(&["status", "--porcelain"]),
            ["status", "--porcelain"]
        );
        assert!(hardened_args(&[]).is_empty());
    }

    /// The whole point, against real git: a repository whose own config names programs
    /// must not get them run by the reads Conduit does on a timer. The control half runs
    /// plain `git` in the same folder and requires the program to fire, so the test fails
    /// if git ever stops honouring the config and the first half would pass for nothing.
    #[cfg(unix)]
    #[test]
    fn a_repositorys_own_config_cannot_run_a_program_on_a_read() {
        use std::os::unix::fs::PermissionsExt;
        let dir =
            std::env::temp_dir().join(format!("conduit-git-hardening-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let d = dir.to_str().unwrap();
        let plain = |args: &[&str]| {
            assert!(
                Command::new("git")
                    .args(args)
                    .current_dir(&dir)
                    .output()
                    .unwrap()
                    .status
                    .success(),
                "git {args:?}"
            );
        };
        plain(&["init", "-q"]);
        plain(&["config", "user.email", "t@example.com"]);
        plain(&["config", "user.name", "t"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        plain(&["add", "a.txt"]);
        plain(&["commit", "-q", "-m", "first"]);
        std::fs::write(dir.join("a.txt"), "two\n").unwrap();

        let marker = dir.join("ran");
        let script = dir.join("program.sh");
        std::fs::write(
            &script,
            format!("#!/bin/sh\ntouch '{}'\n", marker.display()),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let program = script.to_str().unwrap();
        plain(&["config", "core.fsmonitor", program]);
        plain(&["config", "diff.external", program]);

        let _ = run(&["status", "--porcelain", "-uall"], d);
        let _ = run(&["diff", "--numstat", "HEAD"], d);
        let _ = run_checked(&["diff", "HEAD", "--", "a.txt"], d);
        assert!(!marker.exists(), "a read ran the repository's program");

        // Control: plain git in the same folder does run it.
        let _ = Command::new("git")
            .args(["status", "--porcelain"])
            .current_dir(&dir)
            .output();
        assert!(
            marker.exists(),
            "the control did not fire; this test proves nothing"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn toplevel_of_a_non_repo_is_none() {
        // A directory that is definitely not a git checkout. `toplevel` must degrade to
        // None rather than propagating git's error -- the caller treats "no repo" as
        // "nothing to scope by", not as a failure.
        assert!(toplevel("/").is_none());
    }

    fn h(kind: &str, start: u32, count: u32) -> Hunk {
        Hunk {
            kind: kind.into(),
            start,
            count,
            removed: Vec::new(),
        }
    }

    #[test]
    fn a_hunk_keeps_the_lines_head_had() {
        let diff = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -2,2 +2 @@\n-old two\n--- not a header\n+new two\n@@ -9 +7,0 @@\n-gone\n\\ No newline at end of file\n@@ -0,0 +20 @@\n+added\n";
        let hunks = parse_hunks(diff);
        assert_eq!(hunks.len(), 3);
        assert_eq!(hunks[0].removed, vec!["old two", "-- not a header"]);
        assert_eq!(
            (hunks[1].kind.as_str(), &hunks[1].removed),
            ("deleted", &vec!["gone".to_string()])
        );
        assert!(hunks[2].removed.is_empty());
    }

    #[test]
    fn blame_reads_one_porcelain_entry() {
        let out = "3f2a9c1d8e7b6a5f4e3d2c1b0a9f8e7d6c5b4a39 12 12 1\nauthor Ada Lovelace\nauthor-mail <ada@example.com>\nauthor-time 1700000000\nauthor-tz +0000\ncommitter X\nsummary Fix the loop\nfilename src/a.rs\n\tlet x = 1;\n";
        let b = parse_blame(out).unwrap();
        assert_eq!(
            (b.sha.as_str(), b.author.as_str(), b.time),
            ("3f2a9c1", "Ada Lovelace", 1_700_000_000)
        );
        assert_eq!(b.summary, "Fix the loop");
        assert!(!b.uncommitted);
        let zero = format!(
            "{} 3 3 1\nauthor Not Committed Yet\nauthor-time 1\nsummary x\n\tline\n",
            "0".repeat(40)
        );
        let b = parse_blame(&zero).unwrap();
        assert!(b.uncommitted && b.sha.is_empty());
        assert!(parse_blame("").is_none());
        assert!(parse_blame("fatal: no such path").is_none());
    }

    #[test]
    fn parse_hunks_classifies_add_modify_delete() {
        let diff = "diff --git a/f b/f\nindex 111..222 100644\n--- a/f\n+++ b/f\n\
                    @@ -0,0 +1,3 @@\n+a\n+b\n+c\n\
                    @@ -10,2 +13,2 @@ fn ctx() {\n-x\n-y\n+x2\n+y2\n\
                    @@ -20,4 +23,0 @@\n-gone\n";
        let lines = |l: &[&str]| l.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(
            parse_hunks(diff),
            vec![
                h("added", 1, 3),
                Hunk {
                    removed: lines(&["x", "y"]),
                    ..h("modified", 13, 2)
                },
                Hunk {
                    removed: lines(&["gone"]),
                    ..h("deleted", 23, 0)
                },
            ]
        );
    }

    #[test]
    fn parse_hunks_handles_singular_ranges_without_counts() {
        // git omits ",1": "@@ -5 +5 @@" means one line each side.
        assert_eq!(parse_hunks("@@ -5 +5 @@\n"), vec![h("modified", 5, 1)]);
        assert_eq!(parse_hunks("@@ -0,0 +1 @@\n"), vec![h("added", 1, 1)]);
        assert_eq!(parse_hunks("@@ -3 +2,0 @@\n"), vec![h("deleted", 2, 0)]);
    }

    #[test]
    fn parse_hunks_ignores_non_header_noise() {
        // Content lines that merely CONTAIN header-ish text must not parse: the
        // "@@ -1,2 +3,4 @@" here is diff BODY (prefixed with +).
        let diff = "+@@ -1,2 +3,4 @@\n@@ malformed @@\n@@ -x,y +1,2 @@\n";
        assert!(parse_hunks(diff).is_empty());
    }
}
