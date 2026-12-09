//! Install and update a plugin from a git address.
//!
//! The system `git` downloads into `plugins/.staging-<uuid>/tree`; the tree is checked; it
//! is put in place as `plugins/<id>` by a move that never replaces. Install runs NOTHING of
//! the plugin's, and nothing the REPOSITORY can influence:
//!   - no hooks (`core.hooksPath` is an empty folder Conduit made),
//!   - no config but Conduit's own (`GIT_CONFIG_GLOBAL` is an empty file, `GIT_CONFIG_NOSYSTEM`;
//!     a clone never carries the remote's config),
//!   - no submodules, no filters (LFS switched off by name; no other driver is defined
//!     anywhere git reads), no file monitor, no symlinks written,
//!   - https only, no credential helper and no prompt: a repository that needs a sign-in
//!     fails with a plain sentence.
//!
//! The plugin arrives with no record, so it lists as off and unapproved; the person turns
//! it on through the same approval dialog as any other plugin. An update changes nothing
//! while it downloads and checks; once the files are about to be replaced it turns the
//! plugin OFF, clears developer mode and stops its service (`update_for_store`), so the new
//! files need the approval dialog again. A failure after that point puts the old files back
//! and leaves the plugin off.
//!
//! The address is never logged and never reaches a shell: it is one argv entry after `--`.

use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::plugins::{is_valid_id, parse_manifest, PluginManifest};

/// How long a clone may take before it is killed.
pub const CLONE_SECS: u64 = 120;
/// At most this many files and folders in the checked-out tree.
pub const MAX_TREE_FILES: usize = 5_000;
/// At most this many bytes in the checked-out tree.
pub const MAX_TREE_BYTES: u64 = 64 * 1024 * 1024;
/// Where an installed plugin remembers its address. Not part of the approval hash.
pub const SOURCE_FILE: &str = ".conduit-source.json";

/// Longest address accepted, in characters.
pub const MAX_URL_CHARS: usize = 2_048;
/// How long the small git reads after the clone (`rev-parse`, `ls-tree`) may take.
const READ_SECS: u64 = 20;
/// How often the staging folder's size is looked at while git downloads.
const SIZE_POLL: Duration = Duration::from_millis(500);
/// How often the child is polled for its exit.
const WAIT_POLL: Duration = Duration::from_millis(50);
/// How long the pipe readers get after the child is gone.
const READER_GRACE: Duration = Duration::from_secs(2);
/// A captured stream keeps at most this many bytes (stderr keeps its tail).
const MAX_CAPTURE: usize = 8 * 1024 * 1024;
/// Largest `.conduit-source.json` read.
const MAX_SOURCE_BYTES: u64 = 16 * 1024;

pub const NEEDS_SIGN_IN: &str =
    "The address needs a sign-in. Only public https repositories can be installed.";
pub const REF_NOT_FOUND: &str = "That branch or tag was not found.";
pub const NO_GIT: &str = "Git is not installed.";
pub const TOO_SLOW: &str = "The download took too long.";
pub const TOO_LARGE: &str = "The repository is too large.";
pub const GIT_FAILED: &str = "Git could not download that repository.";
pub const SAFE_MODE: &str = "Plugins are off for this launch.";
pub const NOT_FROM_GIT: &str = "This plugin was not installed from a git address.";
pub const THIS_COMPUTER: &str = "That address is this computer.";
/// Appended to an update's error once the plugin was switched off for it.
pub const TURNED_OFF: &str =
    "The plugin was turned off; turn it on again to keep using the old version.";
/// How much of an id or a path from the repository an error shows.
pub const MAX_SHOWN: usize = 80;

/// Where an installed plugin came from.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub url: String,
    /// The branch or tag asked for; empty = the repository's default branch.
    #[serde(default)]
    pub r#ref: String,
    #[serde(default)]
    pub commit: String,
    /// Seconds since the epoch.
    #[serde(default)]
    pub installed_at: u64,
}

// ---- Pure rules ----

/// PURE. https only, a host, no userinfo ("@" before the host), no whitespace or control
/// characters, at most 2,048 characters, and not this computer. `allow_file` (tests only)
/// admits `file:///abs`. Returns the address with its scheme in lower case.
pub fn check_url(url: &str, allow_file: bool) -> Result<String, String> {
    if url.is_empty() {
        return Err("Enter a git address.".into());
    }
    if url.chars().count() > MAX_URL_CHARS {
        return Err(format!(
            "The address is longer than {MAX_URL_CHARS} characters."
        ));
    }
    if url
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
    {
        return Err("The address contains spaces or other characters it cannot have.".into());
    }
    let (scheme, rest) = url.split_once("://").unwrap_or(("", url));
    let scheme = scheme.to_ascii_lowercase();
    if allow_file && scheme == "file" {
        return if rest.starts_with('/') && rest.len() > 1 {
            Ok(format!("file://{rest}"))
        } else {
            Err("A file address must name an absolute folder.".into())
        };
    }
    if scheme != "https" {
        return Err("Only https:// addresses can be installed.".into());
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') {
        return Err("The address must not contain a user name, password or token.".into());
    }
    let host = match authority.strip_prefix('[') {
        // An IPv6 literal: `[..]` with an optional `:port`.
        Some(v6) => v6.split(']').next().unwrap_or(""),
        None => authority.split(':').next().unwrap_or(""),
    };
    let host_ok = !host.is_empty()
        && !host.starts_with('-')
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'));
    if !host_ok {
        return Err("The address has no host.".into());
    }
    if is_this_computer(host) {
        return Err(THIS_COMPUTER.into());
    }
    if odd_number_host(host) {
        // `127.1`, `2130706433`, `0x7f.1`: forms a resolver may read as a loopback address.
        return Err("Write a numeric host as four numbers, like 192.0.2.1.".into());
    }
    Ok(format!("https://{rest}"))
}

/// PURE. `localhost`, a loopback or an unspecified address.
fn is_this_computer(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    if h == "localhost" || h.ends_with(".localhost") {
        return true;
    }
    if let Ok(v4) = h.parse::<std::net::Ipv4Addr>() {
        return v4.is_loopback() || v4.is_unspecified();
    }
    if let Ok(v6) = h.parse::<std::net::Ipv6Addr>() {
        return v6.is_loopback()
            || v6.is_unspecified()
            || v6
                .to_ipv4_mapped()
                .is_some_and(|v4| v4.is_loopback() || v4.is_unspecified());
    }
    false
}

/// PURE. A host made only of numbers (decimal or `0x` hex labels) that is not a plain
/// dotted quad. A trailing dot (`127.1.`) is ignored, as a resolver ignores it.
fn odd_number_host(host: &str) -> bool {
    let host = host.strip_suffix('.').unwrap_or(host);
    let numeric = host.split('.').all(|l| {
        !l.is_empty()
            && (l.bytes().all(|b| b.is_ascii_digit())
                || l.strip_prefix("0x")
                    .or_else(|| l.strip_prefix("0X"))
                    .is_some_and(|x| x.bytes().all(|b| b.is_ascii_hexdigit())))
    });
    numeric && host.parse::<std::net::Ipv4Addr>().is_err()
}

/// PURE. Text from the repository (an id, a path, a problem naming one) made safe to show or
/// log: control characters removed, at most `max` characters.
pub fn clean_text(s: &str, max: usize) -> String {
    let kept: String = s.chars().filter(|c| !c.is_control()).collect();
    if kept.chars().count() <= max {
        kept
    } else {
        let mut cut: String = kept.chars().take(max.saturating_sub(1)).collect();
        cut.push('…');
        cut
    }
}

/// PURE. A branch or tag: `^[A-Za-z0-9._/-]{1,128}$`, not starting with "-".
pub fn check_ref(r: &str) -> bool {
    (1..=128).contains(&r.len())
        && !r.starts_with('-')
        && r.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'/' | b'-'))
}

/// PURE. The `-c` options every git process here carries, each one closing a way the
/// repository or the user's setup could make git run a program or reach elsewhere.
fn hardened_config(hooks_dir: &Path, allow_file: bool) -> Vec<String> {
    let mut c = vec![
        // Hooks: an empty folder Conduit made. A clone runs post-checkout otherwise.
        format!("core.hooksPath={}", hooks_dir.display()),
        // Only https. This is git's own allow list, consulted for every transport git
        // starts, so it also holds on a REDIRECT: a server answering with a redirect to
        // ssh://, git:// or file:// gets a refused transport, not a connection.
        "protocol.allow=never".into(),
        "protocol.https.allow=always".into(),
    ];
    if allow_file {
        c.push("protocol.file.allow=always".into());
    }
    c.extend(
        [
            // No credential helper: nothing stored is offered, nothing is asked for.
            "credential.helper=",
            // No file-monitor program.
            "core.fsmonitor=false",
            // A symlink in the repository is written as a small text file, never a link.
            "core.symlinks=false",
            // Submodules are never fetched.
            "submodule.recurse=false",
            // Files arrive byte for byte; the approval hash is over these bytes.
            "core.autocrlf=false",
            // Git LFS's filter never runs (git-lfs registers it in the user's config).
            "filter.lfs.smudge=",
            "filter.lfs.process=",
            "filter.lfs.required=false",
        ]
        .map(String::from),
    );
    c.into_iter().flat_map(|o| ["-c".to_string(), o]).collect()
}

/// PURE. The whole git argv (after "git").
pub fn clone_args(
    url: &str,
    git_ref: Option<&str>,
    dest: &Path,
    hooks_dir: &Path,
    allow_file: bool,
) -> Vec<String> {
    let mut a = hardened_config(hooks_dir, allow_file);
    a.extend(
        [
            "clone",
            "--depth",
            "1",
            "--single-branch",
            "--no-tags",
            "--no-recurse-submodules",
        ]
        .map(String::from),
    );
    if let Some(r) = git_ref {
        a.push("--branch".into());
        a.push(r.into());
    }
    a.push("--".into());
    a.push(url.into());
    a.push(dest.to_string_lossy().into_owned());
    a
}

/// PURE. `text` with `url`, and every word that looks like an address, removed.
pub fn scrub_addresses(text: &str, url: &str) -> String {
    let words = text
        .split(' ')
        .map(|w| {
            let bare =
                w.trim_matches(|c: char| matches!(c, '\'' | '"' | '(' | ')' | ',' | ';' | ':'));
            let looks = bare.contains("://")
                || (bare.contains('@') && bare.contains(':'))
                || bare.starts_with("www.");
            if looks {
                "(address)"
            } else {
                w
            }
        })
        .collect::<Vec<_>>()
        .join(" ");
    // The address as given, then without its scheme (git names a local or ssh path bare).
    let bare = url.split_once("://").map_or("", |(_, rest)| rest);
    [url, bare]
        .iter()
        .filter(|a| a.len() > 1)
        .fold(words, |t, a| t.replace(a, "(address)"))
}

/// PURE. What the person reads when git exited with an error: a plain sentence for the
/// common failures, else `GIT_FAILED` and git's last line with any address removed.
pub fn explain_git_failure(stderr: &str, url: &str) -> String {
    let lower = stderr.to_ascii_lowercase();
    let sign_in = [
        "could not read username",
        "could not read password",
        "terminal prompts disabled",
        "authentication failed",
        "authentication required",
        "error: 401",
        "error: 403",
    ];
    if sign_in.iter().any(|p| lower.contains(p)) {
        return NEEDS_SIGN_IN.into();
    }
    if lower.contains("couldn't find remote ref")
        || lower.contains("could not find remote branch")
        || (lower.contains("remote branch") && lower.contains("not found"))
    {
        return REF_NOT_FOUND.into();
    }
    let last = stderr
        .lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty())
        .unwrap_or("");
    let last = ["fatal: ", "error: "]
        .iter()
        .fold(last, |l, p| l.strip_prefix(p).unwrap_or(l));
    let last = clean_text(&scrub_addresses(last, url), MAX_PROBLEM);
    if last.is_empty() {
        GIT_FAILED.into()
    } else {
        format!("{GIT_FAILED} {last}")
    }
}

// ---- The tree ----

/// Walks a tree: Err on a symlink, on more than MAX_TREE_FILES files or MAX_TREE_BYTES bytes.
pub fn check_tree(dir: &Path) -> Result<(), String> {
    check_tree_with(dir, MAX_TREE_FILES, MAX_TREE_BYTES)
}

/// `check_tree` with the limits given. Files and folders both count toward `max_files`.
/// Never follows a link: every entry is looked at with `symlink_metadata`.
fn check_tree_with(dir: &Path, max_files: usize, max_bytes: u64) -> Result<(), String> {
    let mut stack = vec![dir.to_path_buf()];
    let (mut count, mut bytes) = (0usize, 0u64);
    while let Some(d) = stack.pop() {
        let rd = std::fs::read_dir(&d).map_err(|_| "The downloaded files cannot be read.")?;
        for e in rd {
            let e = e.map_err(|_| "The downloaded files cannot be read.")?;
            let p = e.path();
            let meta = std::fs::symlink_metadata(&p)
                .map_err(|_| "The downloaded files cannot be read.")?;
            let rel = clean_text(
                &p.strip_prefix(dir).unwrap_or(&p).display().to_string(),
                MAX_SHOWN,
            );
            let ft = meta.file_type();
            if ft.is_symlink() {
                return Err(format!(
                    "The repository contains a symbolic link ({rel}), which a plugin may not have."
                ));
            }
            count += 1;
            if count > max_files {
                return Err(format!(
                    "The repository has more than {max_files} files and folders."
                ));
            }
            if ft.is_dir() {
                stack.push(p);
            } else if ft.is_file() {
                bytes += meta.len();
                if bytes > max_bytes {
                    return Err(format!(
                        "The repository is larger than {} MB.",
                        max_bytes / (1024 * 1024)
                    ));
                }
            } else {
                return Err(format!(
                    "The repository contains {rel}, which is not a file or a folder."
                ));
            }
        }
    }
    Ok(())
}

/// True once the files under `dir` pass `limit` bytes or `max_entries` files and folders.
/// Cheap and forgiving: it runs while git writes, so entries that vanish are skipped, and it
/// stops at the first answer.
fn size_over(dir: &Path, limit: u64, max_entries: usize) -> bool {
    let mut stack = vec![dir.to_path_buf()];
    let mut bytes = 0u64;
    let mut entries = 0usize;
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else {
            continue;
        };
        for e in rd.flatten() {
            entries += 1;
            if entries > max_entries {
                return true;
            }
            let Ok(meta) = std::fs::symlink_metadata(e.path()) else {
                continue;
            };
            if meta.is_dir() {
                stack.push(e.path());
            } else {
                bytes += meta.len();
                if bytes > limit {
                    return true;
                }
            }
        }
    }
    false
}

/// PURE. The paths `git ls-tree -r -z` reports as symbolic links (mode 120000).
fn symlinks_in_listing(listing: &[u8]) -> Vec<String> {
    listing
        .split(|b| *b == 0)
        .filter_map(|rec| {
            let rec = String::from_utf8_lossy(rec);
            let (meta, path) = rec.split_once('\t')?;
            meta.starts_with("120000 ").then(|| path.to_string())
        })
        .collect()
}

/// The plugin's source, read from its folder. `None` if absent, a link, too large, or not
/// the expected shape.
pub fn read_source(dir: &Path) -> Option<Source> {
    let path = dir.join(SOURCE_FILE);
    let meta = std::fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MAX_SOURCE_BYTES {
        return None;
    }
    serde_json::from_slice(&std::fs::read(&path).ok()?).ok()
}

// ---- Running git ----

/// How git failed, before it is put in words.
#[derive(Debug)]
enum GitFailure {
    NotInstalled,
    TimedOut,
    TooLarge,
    /// Exited with an error; its stderr.
    Exit(String),
    /// Could not be started for another reason.
    Spawn,
}

fn explain(f: GitFailure, url: &str) -> String {
    match f {
        GitFailure::NotInstalled => NO_GIT.into(),
        GitFailure::TimedOut => TOO_SLOW.into(),
        GitFailure::TooLarge => TOO_LARGE.into(),
        GitFailure::Exit(stderr) => explain_git_failure(&stderr, url),
        GitFailure::Spawn => GIT_FAILED.into(),
    }
}

/// The program to run as git, and the PATH to give it. On unix the user's login-shell PATH
/// (a GUI app's own PATH may not have Homebrew's git), and never Apple's stub, which would
/// raise the developer tools installer instead of running git.
#[cfg(unix)]
fn find_git() -> Result<(PathBuf, Option<String>), GitFailure> {
    let path = crate::plugin_proc::user_path();
    let git = crate::tmux::find_in_path("git", path.as_deref()).ok_or(GitFailure::NotInstalled)?;
    #[cfg(target_os = "macos")]
    {
        let mut probe = Command::new("/usr/bin/xcode-select");
        probe.arg("-p");
        let tools = crate::setup_facts::run_bounded(probe, Duration::from_secs(4)).is_some();
        if crate::setup_facts::apple_git_stub(Some(&git), tools) {
            return Err(GitFailure::NotInstalled);
        }
    }
    Ok((git, path))
}

/// Windows: `git` resolved by the spawn against the user's real PATH (`UserPath`).
#[cfg(windows)]
fn find_git() -> Result<(PathBuf, Option<String>), GitFailure> {
    Ok((PathBuf::from("git"), None))
}

/// Removed from git's environment besides every `GIT_*` variable: Conduit's own environment
/// (never the repository's), cleaned so the person's shell setup cannot widen what runs,
/// what is trusted or where git looks. Proxy variables (`HTTPS_PROXY` ...) pass through.
const SCRUBBED_ENV: &[&str] = &["SSH_ASKPASS", "npm_config_prefix", "CURL_HOME", "NETRC"];

/// PURE. Whether git's child must not inherit this variable.
fn scrubbed(name: &str) -> bool {
    // Windows variable names are case-insensitive.
    name.to_ascii_uppercase().starts_with("GIT_")
        || SCRUBBED_ENV.iter().any(|k| k.eq_ignore_ascii_case(name))
}

/// Removes from `cmd`'s environment every `inherited` name `scrubbed` matches (every
/// `GIT_*`), and every `SCRUBBED_ENV` name. The variables git gets from Conduit are set
/// after this.
fn scrub_env(cmd: &mut Command, inherited: impl IntoIterator<Item = std::ffi::OsString>) {
    for k in inherited {
        if scrubbed(&k.to_string_lossy()) {
            cmd.env_remove(&k);
        }
    }
    for k in SCRUBBED_ENV {
        cmd.env_remove(k);
    }
}

/// The empty config file and the empty home folder inside a staging root.
fn isolation(root: &Path) -> (PathBuf, PathBuf) {
    (root.join("gitconfig"), root.join("home"))
}

/// The git command, run in `root` (a staging folder holding `gitconfig` and `home/`, both
/// empty): its own process group, no inherited descriptors, no window, no prompt, no config
/// and no home but Conduit's empty ones (`HOME` too, for a git older than 2.32 that ignores
/// `GIT_CONFIG_GLOBAL`, and so curl reads no `~/.netrc`).
fn git_command(git: &Path, path: Option<&str>, args: &[String], root: &Path) -> Command {
    use crate::NoWindow;
    let (gitconfig, home) = isolation(root);
    let mut cmd = Command::new(git);
    cmd.args(args)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .no_window();
    scrub_env(&mut cmd, std::env::vars_os().map(|(k, _)| k));
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", &gitconfig)
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("HOME", &home)
        .env("XDG_CONFIG_HOME", &home)
        // English messages, so `explain_git_failure` can recognise them.
        .env("LC_ALL", "C");
    if let Some(path) = path {
        cmd.env("PATH", path);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
        // SAFETY: see `jobs::close_inherited_fds`; async-signal-safe calls only.
        unsafe {
            cmd.pre_exec(|| {
                crate::jobs::close_inherited_fds();
                Ok(())
            });
        }
    }
    #[cfg(windows)]
    {
        use crate::agent::UserPath;
        cmd.env("USERPROFILE", &home);
        cmd.user_path();
    }
    cmd
}

/// Reads a pipe on its own thread, keeping at most `MAX_CAPTURE` bytes (the tail) and a
/// flag for whether anything was dropped.
fn capture(pipe: Option<impl Read + Send + 'static>) -> std::sync::mpsc::Receiver<(Vec<u8>, bool)> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let mut cut = false;
        if let Some(mut pipe) = pipe {
            let mut buf = [0u8; 16 * 1024];
            while let Ok(n) = pipe.read(&mut buf) {
                if n == 0 {
                    break;
                }
                kept.extend_from_slice(&buf[..n]);
                if kept.len() > MAX_CAPTURE {
                    let extra = kept.len() - MAX_CAPTURE;
                    kept.drain(..extra);
                    cut = true;
                }
            }
        }
        let _ = tx.send((kept, cut));
    });
    rx
}

/// Kills the child and everything it started.
fn kill_group(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        // SAFETY: kill(2) on our own unreaped child's group (`process_group(0)`).
        unsafe {
            libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
        }
    }
    #[cfg(windows)]
    {
        crate::jobs::kill_tree(child.id());
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// What a finished git run printed.
#[derive(Debug)]
struct GitOutput {
    stdout: Vec<u8>,
    stdout_cut: bool,
}

/// What `run_git` watches while git writes: a folder, and the bytes and the files and folders
/// it may hold before git is killed as too large.
#[derive(Clone, Copy)]
struct Watch<'a> {
    dir: &'a Path,
    max_bytes: u64,
    max_entries: usize,
}

/// Runs git in `root` (see `git_command`) to completion within `limit`, killing it (and its
/// group) at the deadline or once `watch` holds more than it may.
fn run_git(
    git: &(PathBuf, Option<String>),
    args: &[String],
    root: &Path,
    limit: Duration,
    watch: Option<Watch>,
) -> Result<GitOutput, GitFailure> {
    let mut cmd = git_command(&git.0, git.1.as_deref(), args, root);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(GitFailure::NotInstalled),
        Err(_) => return Err(GitFailure::Spawn),
    };
    let out = capture(child.stdout.take());
    let err = capture(child.stderr.take());
    let deadline = Instant::now() + limit;
    let mut next_size = Instant::now() + SIZE_POLL;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(_) => {
                kill_group(&mut child);
                return Err(GitFailure::Spawn);
            }
        }
        let now = Instant::now();
        if now >= deadline {
            kill_group(&mut child);
            return Err(GitFailure::TimedOut);
        }
        if let Some(w) = watch {
            if now >= next_size {
                next_size = now + SIZE_POLL;
                if size_over(w.dir, w.max_bytes, w.max_entries) {
                    kill_group(&mut child);
                    return Err(GitFailure::TooLarge);
                }
            }
        }
        std::thread::sleep(WAIT_POLL);
    };
    let (stdout, stdout_cut) = out.recv_timeout(READER_GRACE).unwrap_or_default();
    let (stderr, _) = err.recv_timeout(READER_GRACE).unwrap_or_default();
    if !status.success() {
        return Err(GitFailure::Exit(
            String::from_utf8_lossy(&stderr).into_owned(),
        ));
    }
    Ok(GitOutput { stdout, stdout_cut })
}

/// `remove_dir_all`, and on Windows once more after clearing read-only flags: git marks its
/// pack files read-only, and a plugin's own files may be.
fn remove_tree(dir: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(dir) {
        Ok(()) => Ok(()),
        Err(e) => retry_after_readonly(dir, e),
    }
}

#[cfg(not(windows))]
fn retry_after_readonly(_dir: &Path, e: std::io::Error) -> std::io::Result<()> {
    Err(e)
}

#[cfg(windows)]
fn retry_after_readonly(dir: &Path, _e: std::io::Error) -> std::io::Result<()> {
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else {
            continue;
        };
        for e in rd.flatten() {
            let Ok(meta) = std::fs::symlink_metadata(e.path()) else {
                continue;
            };
            if meta.is_dir() {
                stack.push(e.path());
            } else {
                let mut perms = meta.permissions();
                if perms.readonly() {
                    // Windows: this clears the read-only attribute; there are no mode bits.
                    #[allow(clippy::permissions_set_readonly_false)]
                    perms.set_readonly(false);
                    let _ = std::fs::set_permissions(e.path(), perms);
                }
            }
        }
    }
    std::fs::remove_dir_all(dir)
}

// ---- Staging ----

/// `plugins/.staging-<uuid>/`: `hooks/`, `home/` and `gitconfig` (all empty), `tree/` (the
/// clone).
/// Removed when dropped, whatever happened.
struct Staging {
    root: PathBuf,
}

impl Staging {
    fn new(plugins_dir: &Path) -> Result<Self, String> {
        let root = plugins_dir.join(format!(".staging-{}", uuid::Uuid::new_v4()));
        let staging = Staging { root };
        let made = std::fs::create_dir_all(plugins_dir)
            .and_then(|_| std::fs::create_dir(&staging.root))
            .and_then(|_| std::fs::create_dir(staging.hooks()))
            .and_then(|_| std::fs::create_dir(isolation(&staging.root).1))
            .and_then(|_| std::fs::write(isolation(&staging.root).0, b""));
        made.map_err(|_| "Conduit could not make a folder to download into.".to_string())?;
        Ok(staging)
    }
    fn hooks(&self) -> PathBuf {
        self.root.join("hooks")
    }
    fn tree(&self) -> PathBuf {
        self.root.join("tree")
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = remove_tree(&self.root);
    }
}

/// A downloaded and checked plugin, still in its staging folder.
struct Fetched {
    staging: Staging,
    /// The address as checked (scheme in lower case).
    url: String,
    manifest: PluginManifest,
    manifest_raw: Vec<u8>,
    commit: String,
}

/// Clone, read the commit, refuse symlinks the repository records, drop `.git`, check the
/// tree, read and validate the manifest. Nothing is placed.
fn fetch(
    plugins_dir: &Path,
    url: &str,
    git_ref: Option<&str>,
    allow_file: bool,
) -> Result<Fetched, String> {
    let url = check_url(url, allow_file)?;
    let url = url.as_str();
    if let Some(r) = git_ref {
        if !check_ref(r) {
            return Err("That branch or tag name is not valid.".into());
        }
    }
    let git = find_git().map_err(|f| explain(f, url))?;
    let staging = Staging::new(plugins_dir)?;
    let tree = staging.tree();
    let hooks = staging.hooks();
    let args = clone_args(url, git_ref, &tree, &hooks, allow_file);
    run_git(
        &git,
        &args,
        &staging.root,
        Duration::from_secs(CLONE_SECS),
        // Twice the tree limits: `.git` is still there while git writes.
        Some(Watch {
            dir: &tree,
            max_bytes: MAX_TREE_BYTES * 2,
            max_entries: MAX_TREE_FILES * 2,
        }),
    )
    .map_err(|f| explain(f, url))?;

    // The repository's own record of what it holds, read from the objects (no checkout,
    // no index, no filter): `core.symlinks=false` wrote any link as a text file, which the
    // walk below could not tell from a file.
    let in_tree = |rest: &[&str]| {
        let mut a = hardened_config(&hooks, false);
        a.push("-C".into());
        a.push(tree.to_string_lossy().into_owned());
        a.extend(rest.iter().map(|s| s.to_string()));
        run_git(
            &git,
            &a,
            &staging.root,
            Duration::from_secs(READ_SECS),
            None,
        )
        .map_err(|f| explain(f, url))
    };
    let head = in_tree(&["rev-parse", "HEAD"])?;
    let commit = String::from_utf8_lossy(&head.stdout).trim().to_string();
    if !(commit.len() == 40 || commit.len() == 64) || !commit.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(GIT_FAILED.into());
    }
    let listing = in_tree(&["ls-tree", "-r", "--full-tree", "-z", "HEAD"])?;
    if listing.stdout_cut {
        return Err(format!(
            "The repository has more than {MAX_TREE_FILES} files and folders."
        ));
    }
    if let Some(link) = symlinks_in_listing(&listing.stdout).first() {
        return Err(format!(
            "The repository contains a symbolic link ({}), which a plugin may not have.",
            clean_text(link, MAX_SHOWN)
        ));
    }

    remove_tree(&tree.join(".git"))
        .map_err(|_| "The downloaded files cannot be read.".to_string())?;
    check_tree(&tree)?;

    let manifest_path = tree.join("manifest.json");
    let is_file = std::fs::symlink_metadata(&manifest_path).is_ok_and(|m| m.is_file());
    if !is_file {
        return Err("The repository has no manifest.json at its root.".into());
    }
    let manifest_raw = std::fs::read(&manifest_path)
        .map_err(|_| "The repository's manifest.json cannot be read.".to_string())?;
    let text = std::str::from_utf8(&manifest_raw)
        .map_err(|_| "The repository's manifest.json is not text.".to_string())?;
    let manifest = parse_manifest(text).map_err(|e| clean_text(&e, MAX_PROBLEM))?;
    // Before the id names any path.
    if !is_valid_id(&manifest.id) || manifest.id.starts_with('.') {
        return Err(format!(
            "The plugin id '{}' is not valid: lowercase letters, digits, '.' and '-'.",
            clean_text(&manifest.id, MAX_SHOWN)
        ));
    }
    let problems = crate::plugins::folder_problems(&tree, &manifest, &manifest.id);
    if let Some(first) = problems.into_iter().next() {
        return Err(clean_text(&first, MAX_PROBLEM));
    }
    Ok(Fetched {
        staging,
        url: url.to_string(),
        manifest,
        manifest_raw,
        commit,
    })
}

/// How much of a validation problem (which may quote the manifest) an error shows.
const MAX_PROBLEM: usize = 200;

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn write_source(dir: &Path, source: &Source) -> Result<(), String> {
    let path = dir.join(SOURCE_FILE);
    // The tree was walked: nothing in it is a link, so this writes a plain file.
    let _ = std::fs::remove_file(&path);
    let json = serde_json::to_vec_pretty(source).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|_| "Conduit could not write the plugin's folder.".into())
}

/// Moves `from` to `to`, never replacing anything there. The check and the rename are two
/// steps, so the result is checked too: on unix a rename onto an EMPTY folder that appeared
/// in between succeeds, which is why `to` must then hold exactly the manifest staged. If it
/// does not, what the rename put there is removed.
fn place(from: &Path, to: &Path, manifest_raw: &[u8]) -> Result<(), String> {
    let taken = || "A folder with that plugin's id appeared while it was installing.".to_string();
    if std::fs::symlink_metadata(to).is_ok() {
        return Err(taken());
    }
    std::fs::rename(from, to).map_err(|_| taken())?;
    match std::fs::read(to.join("manifest.json")) {
        Ok(bytes) if bytes == manifest_raw => Ok(()),
        _ => {
            let _ = remove_tree(to);
            Err(taken())
        }
    }
}

fn copy_file(from: &Path, to: &Path) -> std::io::Result<u64> {
    std::fs::copy(from, to)
}

/// The two filesystem steps of a swap, replaceable in tests to make them fail.
pub(crate) struct Seams {
    pub place: fn(&Path, &Path, &[u8]) -> Result<(), String>,
    pub copy: fn(&Path, &Path) -> std::io::Result<u64>,
}

/// What production uses.
pub(crate) const REAL: Seams = Seams {
    place,
    copy: copy_file,
};

// ---- One operation per plugin id at a time ----

static BUSY: std::sync::Mutex<std::collections::BTreeSet<String>> =
    std::sync::Mutex::new(std::collections::BTreeSet::new());
static FREED: std::sync::Condvar = std::sync::Condvar::new();

/// Held while a plugin's folder is being installed, updated or removed.
pub(crate) struct IdLock(String);

/// Waits until no install, update or removal of `id` is running, then holds `id` until the
/// returned guard drops. Two plugins never wait on each other.
pub(crate) fn lock_id(id: &str) -> IdLock {
    let mut busy = BUSY.lock().unwrap_or_else(|e| e.into_inner());
    while busy.contains(id) {
        busy = FREED.wait(busy).unwrap_or_else(|e| e.into_inner());
    }
    busy.insert(id.to_string());
    IdLock(id.to_string())
}

impl Drop for IdLock {
    fn drop(&mut self) {
        BUSY.lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.0);
        FREED.notify_all();
    }
}

// ---- Install, update, sweep ----

/// Installs into `plugins_dir`. Returns the new plugin's id.
pub fn install_in(
    plugins_dir: &Path,
    url: &str,
    git_ref: Option<&str>,
    installed: &dyn Fn(&str) -> bool,
    allow_file: bool,
) -> Result<String, String> {
    let f = fetch(plugins_dir, url, git_ref, allow_file)?;
    let id = f.manifest.id.clone();
    let _lock = lock_id(&id);
    let dest = plugins_dir.join(&id);
    if installed(&id) || std::fs::symlink_metadata(&dest).is_ok() {
        return Err(format!(
            "A plugin with the id '{}' is already installed.",
            clean_text(&id, MAX_SHOWN)
        ));
    }
    let tree = f.staging.tree();
    write_source(
        &tree,
        &Source {
            url: f.url.clone(),
            r#ref: git_ref.unwrap_or("").to_string(),
            commit: f.commit.clone(),
            installed_at: now_secs(),
        },
    )?;
    place(&tree, &dest, &f.manifest_raw)?;
    Ok(id)
    // `f.staging` drops here: the rest of the staging folder goes.
}

/// Replaces an installed plugin's folder with a fresh clone of its recorded source; carries
/// data.json over; restores the old folder on any failure.
pub fn update_in(plugins_dir: &Path, id: &str, allow_file: bool) -> Result<(), String> {
    update_with(plugins_dir, id, allow_file, &|| {}, &REAL)
}

/// `update_in`, calling `before_swap` after the download is checked and before the old
/// folder is touched (the command switches the plugin off and stops its service there), so
/// the old version keeps running through the download.
pub(crate) fn update_with(
    plugins_dir: &Path,
    id: &str,
    allow_file: bool,
    before_swap: &dyn Fn(),
    seams: &Seams,
) -> Result<(), String> {
    if !is_valid_id(id) {
        return Err("invalid plugin id".into());
    }
    let dir = plugins_dir.join(id);
    let source = read_source(&dir).ok_or_else(|| NOT_FROM_GIT.to_string())?;
    let git_ref = (!source.r#ref.is_empty()).then_some(source.r#ref.as_str());
    let f = fetch(plugins_dir, &source.url, git_ref, allow_file)?;
    if f.manifest.id != id {
        return Err(format!(
            "The new version's id is '{}', not '{id}', so it is a different plugin.",
            clean_text(&f.manifest.id, MAX_SHOWN)
        ));
    }
    let tree = f.staging.tree();
    write_source(
        &tree,
        &Source {
            commit: f.commit.clone(),
            installed_at: now_secs(),
            ..source
        },
    )?;
    swap_in(
        plugins_dir,
        &dir,
        &tree,
        &f.manifest_raw,
        before_swap,
        seams,
    )
}

/// Puts the staged `tree` in place of `dir`: `before_swap`, then `dir` aside as `.old-*`,
/// `tree` in, `data.json` carried over, the old folder deleted. Any failure after `dir`
/// moved puts it back as it was.
fn swap_in(
    plugins_dir: &Path,
    dir: &Path,
    tree: &Path,
    manifest_raw: &[u8],
    before_swap: &dyn Fn(),
    seams: &Seams,
) -> Result<(), String> {
    before_swap();
    let old = plugins_dir.join(format!(".old-{}", uuid::Uuid::new_v4()));
    std::fs::rename(dir, &old)
        .map_err(|_| "Conduit could not move the installed version aside.".to_string())?;
    let put_back = |why: String| -> String {
        if std::fs::symlink_metadata(dir).is_ok() {
            let _ = remove_tree(dir);
        }
        let _ = std::fs::rename(&old, dir);
        why
    };
    if let Err(e) = (seams.place)(tree, dir, manifest_raw) {
        return Err(put_back(e));
    }
    let data = old.join("data.json");
    if std::fs::symlink_metadata(&data).is_ok_and(|m| m.is_file())
        && (seams.copy)(&data, &dir.join("data.json")).is_err()
    {
        return Err(put_back(
            "Conduit could not carry the plugin's saved data over.".into(),
        ));
    }
    // Left behind if this fails; the startup sweep takes it.
    let _ = remove_tree(&old);
    Ok(())
}

/// The command's update: before the old folder moves, the plugin's record (if it has one)
/// is switched off and out of developer mode, for every runtime, and its service stopped
/// (`stop`). Nothing of the new version can then run until the person turns it on, which
/// for an app plugin means approving its new files. Approval and grants are kept. A failure
/// after that point leaves the plugin off, and its error says so.
pub(crate) fn update_for_store(
    store: &crate::store::Store,
    plugins_dir: &Path,
    id: &str,
    allow_file: bool,
    stop: &dyn Fn(),
    seams: &Seams,
) -> Result<(), String> {
    let turned_off = std::cell::Cell::new(false);
    let before = || {
        if store.list_plugins().iter().any(|r| r.id == id) {
            store.update_plugin_record(id, |r| {
                r.enabled = false;
                r.dev = false;
            });
        }
        turned_off.set(true);
        crate::plugin_agent::invalidate();
        stop();
    };
    update_with(plugins_dir, id, allow_file, &before, seams).map_err(|e| {
        if turned_off.get() {
            format!("{e} {TURNED_OFF}")
        } else {
            e
        }
    })
}

/// The command's install. A record whose plugin folder is gone is stale (a removal that
/// crashed half way, a folder deleted by hand): it is dropped, never reused, so a new plugin
/// with that id arrives off and unapproved like any other, and an old approval can never
/// cover its files. A record whose folder exists means the plugin is installed.
pub(crate) fn install_for_store(
    store: &crate::store::Store,
    plugins_dir: &Path,
    url: &str,
    git_ref: Option<&str>,
    allow_file: bool,
) -> Result<String, String> {
    let installed = |id: &str| {
        if std::fs::symlink_metadata(plugins_dir.join(id)).is_ok() {
            return true;
        }
        if store.list_plugins().iter().any(|r| r.id == id) {
            store.remove_plugin_record(id);
            crate::plugin_agent::invalidate();
        }
        false
    };
    install_in(plugins_dir, url, git_ref, &installed, allow_file)
}

/// Removes leftover ".staging-*" and ".old-*" folders. An `.old-*` folder whose plugin is
/// missing (a crash between moving the installed version aside and putting the new one in)
/// is put back instead: it is then the only copy.
pub fn sweep(plugins_dir: &Path) {
    let Ok(rd) = std::fs::read_dir(plugins_dir) else {
        return;
    };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let path = e.path();
        if !std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir()) {
            continue;
        }
        if name.starts_with(".staging-") {
            let _ = remove_tree(&path);
        } else if name.starts_with(".old-") {
            let id = std::fs::read_to_string(path.join("manifest.json"))
                .ok()
                .and_then(|t| parse_manifest(&t).ok())
                .map(|m| m.id)
                .filter(|id| is_valid_id(id));
            if let Some(id) = id {
                let home = plugins_dir.join(&id);
                if std::fs::symlink_metadata(&home).is_err()
                    && std::fs::rename(&path, &home).is_ok()
                {
                    continue;
                }
            }
            let _ = remove_tree(&path);
        }
    }
}

// ---- Commands ----

/// PURE. What the log keeps of a failure: its sentence, without git's own last line (which
/// can name a host). The person still sees the whole message.
fn log_class(reason: &str) -> &str {
    if reason.starts_with(GIT_FAILED) {
        GIT_FAILED
    } else {
        reason
    }
}

fn log_failure(what: &str, reason: &str) {
    // Never the address: every text built here scrubs it, and git's line is dropped.
    crate::diag::warn(
        "plugins",
        format!("plugin {what} failed: {}", log_class(reason)),
    );
}

/// Installs a plugin from a public https git address. Returns its id. The plugin arrives
/// switched off and unapproved; nothing of it runs.
#[tauri::command]
pub async fn plugin_install_git(
    url: String,
    git_ref: Option<String>,
    store: tauri::State<'_, Arc<crate::store::Store>>,
) -> Result<String, String> {
    if crate::plugin_app::safe_mode() {
        return Err(SAFE_MODE.into());
    }
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let url = url.trim().to_string();
        let git_ref = git_ref
            .map(|r| r.trim().to_string())
            .filter(|r| !r.is_empty());
        let result = install_for_store(
            &store,
            &crate::plugins::plugins_dir(),
            &url,
            git_ref.as_deref(),
            false,
        );
        match &result {
            Ok(_) => crate::plugin_agent::invalidate(),
            Err(e) => log_failure("install", e),
        }
        result
    })
    .await
    .map_err(|e| format!("install task failed: {e}"))?
}

/// Updates a plugin installed from git to its source's latest commit. Before its folder is
/// touched the plugin is switched off and out of developer mode and its service stopped
/// (`update_for_store`): the person turns it on again, approving the new files.
#[tauri::command]
pub async fn plugin_update_git(
    id: String,
    app: tauri::AppHandle,
    store: tauri::State<'_, Arc<crate::store::Store>>,
) -> Result<(), String> {
    if crate::plugin_app::safe_mode() {
        return Err(SAFE_MODE.into());
    }
    if !is_valid_id(&id) {
        return Err("invalid plugin id".into());
    }
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = lock_id(&id);
        let stop = || crate::plugin_service::stop_now(&app, &id);
        let result = update_for_store(
            &store,
            &crate::plugins::plugins_dir(),
            &id,
            false,
            &stop,
            &REAL,
        );
        if let Err(e) = &result {
            log_failure("update", e);
        }
        crate::plugin_agent::invalidate();
        // Brings the registry in line with the record, which is now off.
        crate::plugin_service::sync_soon(&app);
        result
    })
    .await
    .map_err(|e| format!("update task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_url_takes_public_https_only() {
        assert!(check_url("https://github.com/a/b.git", false).is_ok());
        assert!(check_url("https://gitlab.example.com:8443/a/b", false).is_ok());
        for bad in [
            "http://github.com/a/b.git",
            "ssh://git@github.com/a/b.git",
            "git@github.com:a/b",
            "git://github.com/a/b",
            "file:///x",
            "/tmp/x",
            "https://user:pw@host/x",
            "https://token@host/x",
            "https://github.com/a b",
            "https://github.com/a\nb",
            "https://github.com/a\tb",
            "https://",
            "https:///a/b",
            "https://:443/a",
            "",
            "-https://x/y",
        ] {
            assert!(check_url(bad, false).is_err(), "{bad:?} was accepted");
        }
        let long = format!("https://h.io/{}", "a".repeat(MAX_URL_CHARS - 13 + 1));
        assert_eq!(long.chars().count(), 2_049);
        assert!(check_url(&long, false).is_err());
        assert!(check_url(&long[..long.len() - 1], false).is_ok());
    }

    #[test]
    fn check_url_normalises_the_scheme_and_refuses_this_computer() {
        assert_eq!(
            check_url("HTTPS://GitHub.com/A/b", false).unwrap(),
            "https://GitHub.com/A/b"
        );
        assert_eq!(
            check_url("HtTpS://h.io/x", false).unwrap(),
            "https://h.io/x"
        );
        assert!(check_url("HTTP://h.io/x", false).is_err());
        for here in [
            "https://localhost/a",
            "https://LOCALHOST:8443/a",
            "https://localhost./a",
            "https://x.localhost/a",
            "https://127.0.0.1/a",
            "https://127.9.8.7:443/a",
            "https://0.0.0.0/a",
            "https://[::1]/a",
            "https://[::]/a",
            "https://[::ffff:127.0.0.1]/a",
        ] {
            assert_eq!(check_url(here, false).unwrap_err(), THIS_COMPUTER, "{here}");
        }
        for odd in [
            "https://127.1/a",
            "https://2130706433/a",
            "https://0x7f.1/a",
            "https://0177.0.0.1/a",
        ] {
            assert!(check_url(odd, false).is_err(), "{odd}");
        }
        assert!(check_url("https://192.0.2.1/a", false).is_ok());
        assert!(check_url("https://[2001:db8::1]/a", false).is_ok());
        assert!(check_url("https://1password.example/a", false).is_ok());
    }

    #[test]
    fn clean_text_caps_and_strips() {
        assert_eq!(clean_text("a\u{1b}[31mb\nc", 80), "a[31mbc");
        let long = "x".repeat(200);
        let c = clean_text(&long, MAX_SHOWN);
        assert_eq!(c.chars().count(), MAX_SHOWN);
        assert!(c.ends_with('…'));
        assert_eq!(clean_text("short", 80), "short");
    }

    #[test]
    fn the_log_keeps_only_the_sentence() {
        let full = format!("{GIT_FAILED} unable to access (address) Could not resolve host: x.io");
        assert_eq!(log_class(&full), GIT_FAILED);
        assert_eq!(log_class(NEEDS_SIGN_IN), NEEDS_SIGN_IN);
    }

    #[test]
    fn every_git_variable_is_scrubbed() {
        for k in [
            "GIT_ALLOW_PROTOCOL",
            "GIT_SSL_NO_VERIFY",
            "GIT_SSL_CAINFO",
            "GIT_TRACE_CURL",
            "git_dir",
            "SSH_ASKPASS",
            "npm_config_prefix",
            "NETRC",
        ] {
            assert!(scrubbed(k), "{k}");
        }
        for k in [
            "HTTPS_PROXY",
            "https_proxy",
            "NO_PROXY",
            "PATH",
            "GITHUB_TOKEN_X",
        ] {
            assert!(!scrubbed(k), "{k}");
        }
    }

    #[test]
    fn scrub_env_removes_every_inherited_git_variable_and_keeps_a_proxy() {
        let mut cmd = Command::new("git");
        let planted = [
            "GIT_ALLOW_PROTOCOL",
            "GIT_SSL_NO_VERIFY",
            "GIT_TRACE",
            "git_dir",
            "HTTPS_PROXY",
            "PATH",
        ];
        scrub_env(&mut cmd, planted.iter().map(std::ffi::OsString::from));
        let envs: Vec<(String, Option<String>)> = cmd
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.map(|v| v.to_string_lossy().into_owned()),
                )
            })
            .collect();
        let removed = |k: &str| envs.iter().any(|(n, v)| n == k && v.is_none());
        for k in [
            "GIT_ALLOW_PROTOCOL",
            "GIT_SSL_NO_VERIFY",
            "GIT_TRACE",
            "git_dir",
        ] {
            assert!(removed(k), "{k} not removed: {envs:?}");
        }
        for k in SCRUBBED_ENV {
            assert!(removed(k), "{k} not removed");
        }
        for k in ["HTTPS_PROXY", "PATH"] {
            assert!(!envs.iter().any(|(n, _)| n == k), "{k} touched");
        }
    }

    #[test]
    fn a_trailing_dot_does_not_hide_an_odd_number() {
        assert!(odd_number_host("127.1."));
        assert!(odd_number_host("2130706433."));
        assert!(!odd_number_host("192.0.2.1."));
        assert!(!odd_number_host("example.com."));
        assert_eq!(
            check_url("https://127.1./x", false).unwrap_err(),
            "Write a numeric host as four numbers, like 192.0.2.1."
        );
    }

    #[test]
    fn gits_last_line_is_cleaned_before_it_is_shown() {
        let e = explain_git_failure("fatal: bad \u{1b}[31mthing\u{7}", "https://h.io/x");
        assert_eq!(e, format!("{GIT_FAILED} bad [31mthing"));
        let long = format!("fatal: {}", "x".repeat(500));
        let e = explain_git_failure(&long, "https://h.io/x");
        assert!(
            e.chars().count() <= GIT_FAILED.len() + 1 + MAX_PROBLEM,
            "{e}"
        );
    }

    #[test]
    fn file_addresses_only_through_the_test_seam() {
        assert!(check_url("file:///x", false).is_err());
        assert!(check_url("file:///x", true).is_ok());
        assert!(check_url("file://relative", true).is_err());
        // The seam does not loosen https.
        assert!(check_url("https://u@h/x", true).is_err());
    }

    #[test]
    fn check_ref_grammar() {
        for ok in ["main", "v1.2", "feat/x", "release_1-0"] {
            assert!(check_ref(ok), "{ok}");
        }
        for bad in ["-x", "a b", "`", "", "a;b", "$(x)", &"a".repeat(129)] {
            assert!(!check_ref(bad), "{bad:?}");
        }
        assert!(check_ref(&"a".repeat(128)));
    }

    fn expected(extra_file: bool, branch: Option<&str>) -> Vec<String> {
        let mut v: Vec<String> = vec![
            "-c",
            "core.hooksPath=/s/hooks",
            "-c",
            "protocol.allow=never",
            "-c",
            "protocol.https.allow=always",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        if extra_file {
            v.extend(["-c", "protocol.file.allow=always"].map(String::from));
        }
        v.extend(
            [
                "-c",
                "credential.helper=",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.symlinks=false",
                "-c",
                "submodule.recurse=false",
                "-c",
                "core.autocrlf=false",
                "-c",
                "filter.lfs.smudge=",
                "-c",
                "filter.lfs.process=",
                "-c",
                "filter.lfs.required=false",
                "clone",
                "--depth",
                "1",
                "--single-branch",
                "--no-tags",
                "--no-recurse-submodules",
            ]
            .map(String::from),
        );
        if let Some(b) = branch {
            v.extend(["--branch", b].map(String::from));
        }
        v.extend(["--", "https://h.io/a/b", "/s/tree"].map(String::from));
        v
    }

    #[test]
    fn clone_args_is_exactly_this() {
        let (dest, hooks) = (Path::new("/s/tree"), Path::new("/s/hooks"));
        assert_eq!(
            clone_args("https://h.io/a/b", None, dest, hooks, false),
            expected(false, None)
        );
        assert_eq!(
            clone_args("https://h.io/a/b", Some("v1.2"), dest, hooks, false),
            expected(false, Some("v1.2"))
        );
        assert_eq!(
            clone_args("https://h.io/a/b", None, dest, hooks, true),
            expected(true, None)
        );
        // The address is the one argument after `--`, never an option.
        let a = clone_args("https://h.io/a/b", None, dest, hooks, false);
        let dd = a.iter().position(|s| s == "--").unwrap();
        assert_eq!(&a[dd + 1..], ["https://h.io/a/b", "/s/tree"]);
    }

    fn temp(what: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("conduit-git-{what}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[cfg(unix)]
    #[test]
    fn check_tree_refuses_a_symlink() {
        let d = temp("link");
        std::fs::create_dir_all(d.join("sub")).unwrap();
        std::fs::write(d.join("sub/a.txt"), b"a").unwrap();
        assert!(check_tree(&d).is_ok());
        std::os::unix::fs::symlink("/etc/passwd", d.join("sub/l")).unwrap();
        let e = check_tree(&d).unwrap_err();
        assert!(e.contains("symbolic link"), "{e}");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn check_tree_counts_files() {
        let d = temp("count");
        for i in 0..3 {
            std::fs::write(d.join(format!("{i}")), b"x").unwrap();
        }
        assert!(check_tree_with(&d, 3, 1_000).is_ok());
        assert!(check_tree_with(&d, 2, 1_000)
            .unwrap_err()
            .contains("more than 2"));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn check_tree_counts_bytes() {
        let d = temp("bytes");
        std::fs::create_dir_all(d.join("a/b")).unwrap();
        std::fs::write(d.join("a/b/f"), vec![0u8; 600]).unwrap();
        std::fs::write(d.join("g"), vec![0u8; 500]).unwrap();
        assert!(check_tree_with(&d, 100, 1_100).is_ok());
        assert!(check_tree_with(&d, 100, 1_099).is_err());
        assert!(size_over(&d, 1_099, 100));
        assert!(!size_over(&d, 1_100, 100));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn ls_tree_symlinks_are_found() {
        let listing =
            b"100644 blob abc\ta.txt\x00120000 blob def\tdir/link\x00040000 tree 123\tdir\x00";
        assert_eq!(symlinks_in_listing(listing), vec!["dir/link".to_string()]);
        assert!(symlinks_in_listing(b"").is_empty());
    }

    #[test]
    fn git_failures_read_as_sentences() {
        let u = "https://github.com/a/private";
        assert_eq!(
            explain_git_failure(
                "Cloning into 'x'...\nfatal: could not read Username for 'https://github.com': terminal prompts disabled\n",
                u
            ),
            NEEDS_SIGN_IN
        );
        assert_eq!(
            explain_git_failure("fatal: Authentication failed for 'https://h/x/'", u),
            NEEDS_SIGN_IN
        );
        assert_eq!(
            explain_git_failure(
                "Cloning into 'x'...\nwarning: Could not find remote branch nope to clone.\nfatal: Remote branch nope not found in upstream origin\n",
                u
            ),
            REF_NOT_FOUND
        );
        let other = explain_git_failure(
            "Cloning into 'x'...\nfatal: repository 'https://github.com/a/private/' not found\n",
            u,
        );
        assert!(other.starts_with(GIT_FAILED), "{other}");
        assert!(!other.contains("github.com"), "{other}");
        assert!(!other.contains("fatal:"), "{other}");
        assert_eq!(
            explain_git_failure(
                "fatal: unable to access 'https://x.io/y/': Could not resolve host: x.io",
                "https://x.io/y"
            ),
            format!("{GIT_FAILED} unable to access (address) Could not resolve host: x.io")
        );
        assert_eq!(explain_git_failure("", u), GIT_FAILED);
        assert_eq!(explain(GitFailure::NotInstalled, u), NO_GIT);
        assert_eq!(explain(GitFailure::TimedOut, u), TOO_SLOW);
        assert_eq!(explain(GitFailure::TooLarge, u), TOO_LARGE);
    }

    #[test]
    fn scrub_removes_every_address_shape() {
        assert_eq!(
            scrub_addresses("see https://a.io/b and git@h:x/y and 'ssh://q/r'", ""),
            "see (address) and (address) and (address)"
        );
        assert_eq!(
            scrub_addresses("plain words", "https://a.io/b"),
            "plain words"
        );
    }

    #[test]
    fn source_round_trips_with_ref_and_camel_case() {
        let s = Source {
            url: "https://h.io/a".into(),
            r#ref: "main".into(),
            commit: "c".repeat(40),
            installed_at: 7,
        };
        let j = serde_json::to_value(&s).unwrap();
        assert_eq!(j["ref"], "main");
        assert_eq!(j["installedAt"], 7);
        let back: Source = serde_json::from_value(j).unwrap();
        assert_eq!(back, s);
        // Only the url is required.
        let min: Source = serde_json::from_str(r#"{"url":"https://h.io/a"}"#).unwrap();
        assert_eq!(min.r#ref, "");
    }

    #[test]
    fn sweep_removes_leftovers_and_keeps_what_is_installed() {
        let p = temp("sweep");
        std::fs::create_dir_all(p.join(".staging-1/tree")).unwrap();
        std::fs::create_dir_all(p.join(".old-2")).unwrap();
        std::fs::write(p.join(".old-2/manifest.json"), br#"{"id":"kept"}"#).unwrap();
        std::fs::create_dir_all(p.join(".old-3")).unwrap();
        std::fs::write(
            p.join(".old-3/manifest.json"),
            br#"{"id":"live","name":"L","version":"1.0.0","minAppVersion":"0.1.0"}"#,
        )
        .unwrap();
        std::fs::create_dir_all(p.join("live")).unwrap();
        std::fs::create_dir_all(p.join("other")).unwrap();
        std::fs::write(p.join(".safe-once"), b"").unwrap();
        sweep(&p);
        assert!(!p.join(".staging-1").exists());
        assert!(!p.join(".old-3").exists());
        // `.old-2` did not parse as a manifest: removed, not put back.
        assert!(!p.join(".old-2").exists() && !p.join("kept").exists());
        assert!(p.join("live").is_dir() && p.join("other").is_dir());
        assert!(p.join(".safe-once").is_file());
        std::fs::remove_dir_all(&p).unwrap();
    }

    #[test]
    fn sweep_restores_an_old_folder_whose_plugin_is_missing() {
        let p = temp("restore");
        std::fs::create_dir_all(p.join(".old-9")).unwrap();
        std::fs::write(
            p.join(".old-9/manifest.json"),
            br#"{"id":"gone","name":"G","version":"1.0.0","minAppVersion":"0.1.0"}"#,
        )
        .unwrap();
        sweep(&p);
        assert!(p.join("gone/manifest.json").is_file());
        assert!(!p.join(".old-9").exists());
        std::fs::remove_dir_all(&p).unwrap();
    }

    #[test]
    fn place_never_replaces() {
        let p = temp("place");
        std::fs::create_dir_all(p.join("a")).unwrap();
        std::fs::write(p.join("a/manifest.json"), b"M").unwrap();
        std::fs::create_dir_all(p.join("b")).unwrap();
        std::fs::write(p.join("b/keep"), b"K").unwrap();
        assert!(place(&p.join("a"), &p.join("b"), b"M").is_err());
        assert!(p.join("b/keep").is_file() && p.join("a/manifest.json").is_file());
        place(&p.join("a"), &p.join("c"), b"M").unwrap();
        assert!(p.join("c/manifest.json").is_file());
        std::fs::remove_dir_all(&p).unwrap();
    }

    /// The fork/fd race `tests/cli_jobs.rs` documents: tests that fork run one at a time.
    #[cfg(unix)]
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// `run_git` with `/bin/sh` standing in for git, so the deadline and size kills are
    /// seen without a network or a huge repository.
    #[cfg(unix)]
    #[test]
    fn a_download_is_killed_at_the_deadline_or_the_size_limit() {
        let _serial = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let d = temp("kill");
        let (cfg, home) = isolation(&d);
        std::fs::write(&cfg, b"").unwrap();
        std::fs::create_dir_all(&home).unwrap();
        let sh = (PathBuf::from("/bin/sh"), None);
        let args = |s: &str| vec!["-c".to_string(), s.to_string()];

        // The deadline: a background child keeps the group alive; both go.
        let pidfile = d.join("pid");
        let script = format!("/bin/sleep 30 & echo $! > '{}'; wait", pidfile.display());
        let started = Instant::now();
        let r = run_git(&sh, &args(&script), &d, Duration::from_millis(800), None);
        assert!(matches!(r, Err(GitFailure::TimedOut)), "{r:?}");
        assert!(started.elapsed() < Duration::from_secs(10));
        let pid: i32 = std::fs::read_to_string(&pidfile)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        std::thread::sleep(Duration::from_millis(200));
        // SAFETY: signal 0 only asks whether the pid exists.
        let alive = unsafe { libc::kill(pid, 0) } == 0;
        assert!(!alive, "the clone's own child outlived the kill");

        // The size: writing past the limit stops it long before the deadline.
        let tree = d.join("tree");
        std::fs::create_dir_all(&tree).unwrap();
        let fill = format!(
            "/bin/dd if=/dev/zero of='{}' bs=1024 count=4096 2>/dev/null; /bin/sleep 30",
            tree.join("big").display()
        );
        let started = Instant::now();
        let r = run_git(
            &sh,
            &args(&fill),
            &d,
            Duration::from_secs(20),
            Some(Watch {
                dir: &tree,
                max_bytes: 1024 * 1024,
                max_entries: 1_000,
            }),
        );
        assert!(matches!(r, Err(GitFailure::TooLarge)), "{r:?}");
        assert!(started.elapsed() < Duration::from_secs(10));

        // Too many files: stopped the same way, however small they are.
        let many = d.join("many");
        std::fs::create_dir_all(&many).unwrap();
        let fill = format!(
            "cd '{}' && i=0; while [ $i -lt 60 ]; do : > f$i; i=$((i+1)); done; /bin/sleep 30",
            many.display()
        );
        let started = Instant::now();
        let r = run_git(
            &sh,
            &args(&fill),
            &d,
            Duration::from_secs(20),
            Some(Watch {
                dir: &many,
                max_bytes: 1024 * 1024,
                max_entries: 50,
            }),
        );
        assert!(matches!(r, Err(GitFailure::TooLarge)), "{r:?}");
        assert_eq!(
            explain(GitFailure::TooLarge, ""),
            "The repository is too large."
        );
        assert!(started.elapsed() < Duration::from_secs(10));

        // An error exit hands back stderr; a clean one, stdout.
        let r = run_git(
            &sh,
            &args("echo 'fatal: nope' >&2; exit 3"),
            &d,
            Duration::from_secs(5),
            None,
        );
        assert!(
            matches!(&r, Err(GitFailure::Exit(e)) if e.contains("fatal: nope")),
            "{r:?}"
        );
        let ok = run_git(&sh, &args("echo hi"), &d, Duration::from_secs(5), None).unwrap();
        assert_eq!(ok.stdout, b"hi\n");
        // The child saw the values Conduit sets itself. (What is REMOVED from the inherited
        // environment is `scrub_env`'s test: planting variables here would change the
        // environment of every test in this binary.)
        let env = run_git(
            &sh,
            &args("echo \"$GIT_TERMINAL_PROMPT|$GIT_CONFIG_NOSYSTEM|$GIT_CONFIG_GLOBAL|${GIT_ASKPASS-unset}|${npm_config_prefix-unset}|$HOME|$XDG_CONFIG_HOME|$LC_ALL\""),
            &d,
            Duration::from_secs(5),
            None,
        );
        let env = String::from_utf8_lossy(&env.unwrap().stdout).into_owned();
        assert_eq!(
            env.lines().next().unwrap(),
            format!(
                "0|1|{}||unset|{}|{}|C",
                cfg.display(),
                home.display(),
                home.display()
            )
        );
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// A plugin folder and a staged tree for `swap_in`.
    fn swap_fixture(what: &str) -> (PathBuf, PathBuf, PathBuf) {
        let p = temp(what);
        let dir = p.join("plug");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("manifest.json"), b"OLD").unwrap();
        std::fs::write(dir.join("data.json"), b"{\"n\":1}").unwrap();
        let tree = p.join(".staging-t").join("tree");
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::write(tree.join("manifest.json"), b"NEW").unwrap();
        (p, dir, tree)
    }

    fn names(p: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(p)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    fn failing_place(_: &Path, _: &Path, _: &[u8]) -> Result<(), String> {
        Err("place failed".into())
    }

    fn failing_copy(_: &Path, _: &Path) -> std::io::Result<u64> {
        Err(std::io::Error::other("copy failed"))
    }

    #[test]
    fn swap_runs_before_swap_first_and_carries_data_over() {
        let (p, dir, tree) = swap_fixture("swap-ok");
        let saw_old = std::cell::Cell::new(false);
        let before = || saw_old.set(dir.join("manifest.json").is_file());
        swap_in(&p, &dir, &tree, b"NEW", &before, &REAL).unwrap();
        assert!(saw_old.get(), "before_swap ran after the old folder moved");
        assert_eq!(std::fs::read(dir.join("manifest.json")).unwrap(), b"NEW");
        assert_eq!(std::fs::read(dir.join("data.json")).unwrap(), b"{\"n\":1}");
        assert_eq!(
            names(&p),
            vec![".staging-t".to_string(), "plug".to_string()]
        );
        std::fs::remove_dir_all(&p).unwrap();
    }

    #[test]
    fn a_failed_place_puts_the_old_folder_back() {
        let (p, dir, tree) = swap_fixture("swap-place");
        let seams = Seams {
            place: failing_place,
            copy: copy_file,
        };
        assert_eq!(
            swap_in(&p, &dir, &tree, b"NEW", &|| {}, &seams).unwrap_err(),
            "place failed"
        );
        assert_eq!(std::fs::read(dir.join("manifest.json")).unwrap(), b"OLD");
        assert!(dir.join("data.json").is_file());
        assert!(
            !names(&p).iter().any(|n| n.starts_with(".old-")),
            "{:?}",
            names(&p)
        );
        std::fs::remove_dir_all(&p).unwrap();
    }

    #[test]
    fn a_failed_data_copy_puts_the_old_folder_back() {
        let (p, dir, tree) = swap_fixture("swap-copy");
        let seams = Seams {
            place,
            copy: failing_copy,
        };
        let e = swap_in(&p, &dir, &tree, b"NEW", &|| {}, &seams).unwrap_err();
        assert!(e.contains("saved data"), "{e}");
        assert_eq!(std::fs::read(dir.join("manifest.json")).unwrap(), b"OLD");
        assert_eq!(std::fs::read(dir.join("data.json")).unwrap(), b"{\"n\":1}");
        assert!(
            !names(&p).iter().any(|n| n.starts_with(".old-")),
            "{:?}",
            names(&p)
        );
        std::fs::remove_dir_all(&p).unwrap();
    }

    #[test]
    fn the_id_lock_serialises_one_id_only() {
        let a = lock_id("lock-test-a");
        // Another id is not held up.
        drop(lock_id("lock-test-b"));
        let (tx, rx) = std::sync::mpsc::channel();
        let h = std::thread::spawn(move || {
            let _b = lock_id("lock-test-a");
            tx.send(()).unwrap();
        });
        assert!(rx.recv_timeout(Duration::from_millis(200)).is_err());
        drop(a);
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        h.join().unwrap();
    }

    // ---- With the real git (skipped, saying so, where there is none) ----

    #[cfg(unix)]
    fn have_git() -> bool {
        let ok = Command::new("git")
            .arg("--version")
            .output()
            .is_ok_and(|o| o.status.success());
        if !ok {
            eprintln!("NOTICE: git is not on PATH; skipping a plugin_git test");
        }
        ok
    }

    #[cfg(unix)]
    fn test_git(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .args(["-c", "user.name=T", "-c", "user.email=t@example.invalid"])
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[cfg(unix)]
    fn plugin_repo(root: &Path, id: &str) -> PathBuf {
        let r = root.join("repo");
        std::fs::create_dir_all(&r).unwrap();
        test_git(&r, &["init", "-q", "-b", "main"]);
        std::fs::write(
            r.join("manifest.json"),
            format!(r#"{{"id":"{id}","name":"H","version":"1.0.0","minAppVersion":"0.1.0","runtime":"app","apiVersion":1}}"#),
        )
        .unwrap();
        std::fs::write(r.join("main.js"), "1").unwrap();
        test_git(&r, &["add", "-A"]);
        test_git(&r, &["commit", "-q", "-m", "one"]);
        r
    }

    #[cfg(unix)]
    #[test]
    fn git_itself_refuses_a_file_address_with_the_production_argv() {
        let _serial = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        if !have_git() {
            return;
        }
        let root = temp("file-refused");
        let repo = plugin_repo(&root, "f");
        let url = format!("file://{}", repo.display());
        assert!(check_url(&url, false).is_err());
        let st = root.join("st");
        let (cfg, home) = isolation(&st);
        std::fs::create_dir_all(st.join("hooks")).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(&cfg, b"").unwrap();
        let git = find_git().unwrap_or_else(|_| panic!("git"));
        let args = clone_args(&url, None, &st.join("tree"), &st.join("hooks"), false);
        let r = run_git(&git, &args, &st, Duration::from_secs(30), None);
        assert!(
            matches!(&r, Err(GitFailure::Exit(e)) if e.contains("transport 'file' not allowed")),
            "{r:?}"
        );
        assert!(!st.join("tree").join("manifest.json").exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn an_update_turns_the_plugin_off_and_out_of_developer_mode() {
        let _serial = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        if !have_git() {
            return;
        }
        let root = temp("turn-off");
        let repo = plugin_repo(&root, "offme");
        let plugins = root.join("plugins");
        let url = format!("file://{}", repo.display());
        install_in(&plugins, &url, None, &|_| false, true).unwrap();
        let store = crate::store::Store::for_test(&root.join("state"));
        let on = |s: &crate::store::Store| {
            s.update_plugin_record("offme", |r| {
                r.enabled = true;
                r.dev = true;
                r.consented_hash = "h".into();
            })
        };
        let rec = |s: &crate::store::Store| {
            s.list_plugins()
                .into_iter()
                .find(|r| r.id == "offme")
                .unwrap()
        };
        std::fs::write(repo.join("main.js"), "2").unwrap();
        test_git(&repo, &["commit", "-q", "-am", "two"]);

        // Success: off, out of developer mode, approval kept (it no longer matches).
        on(&store);
        let stopped = std::cell::Cell::new(false);
        update_for_store(
            &store,
            &plugins,
            "offme",
            true,
            &|| stopped.set(true),
            &REAL,
        )
        .unwrap();
        let r = rec(&store);
        assert!(!r.enabled && !r.dev, "{r:?}");
        assert_eq!(r.consented_hash, "h");
        assert!(stopped.get());
        assert_eq!(
            std::fs::read_to_string(plugins.join("offme/main.js")).unwrap(),
            "2"
        );

        // A failure after the swap began: rolled back, still off, and the error says so.
        on(&store);
        let seams = Seams {
            place: failing_place,
            copy: copy_file,
        };
        let e = update_for_store(&store, &plugins, "offme", true, &|| {}, &seams).unwrap_err();
        assert!(e.ends_with(TURNED_OFF), "{e}");
        let r = rec(&store);
        assert!(!r.enabled && !r.dev, "{r:?}");
        assert_eq!(
            std::fs::read_to_string(plugins.join("offme/main.js")).unwrap(),
            "2"
        );

        // A failure before the swap (no source) leaves the record alone.
        on(&store);
        std::fs::remove_file(plugins.join("offme").join(SOURCE_FILE)).unwrap();
        let e = update_for_store(&store, &plugins, "offme", true, &|| {}, &REAL).unwrap_err();
        assert_eq!(e, NOT_FROM_GIT);
        assert!(rec(&store).enabled);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn an_install_drops_a_stale_record_and_arrives_off() {
        let _serial = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        if !have_git() {
            return;
        }
        let root = temp("stale");
        let repo = plugin_repo(&root, "ghost");
        let plugins = root.join("plugins");
        std::fs::create_dir_all(&plugins).unwrap();
        let store = crate::store::Store::for_test(&root.join("state"));
        // A record left behind with its folder gone, approved and on.
        store.update_plugin_record("ghost", |r| {
            r.enabled = true;
            r.dev = true;
            r.consented_hash = "h".into();
        });
        let url = format!("file://{}", repo.display());
        let id = install_for_store(&store, &plugins, &url, None, true).unwrap();
        assert_eq!(id, "ghost");
        assert!(plugins.join("ghost/manifest.json").is_file());
        assert!(
            !store.list_plugins().iter().any(|r| r.id == "ghost"),
            "the stale record was reused"
        );
        // Installed now: a second install is refused, and the record question never arises.
        let e = install_for_store(&store, &plugins, &url, None, true).unwrap_err();
        assert!(e.contains("already installed"), "{e}");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn update_refuses_a_plugin_with_no_source() {
        let p = temp("nosource");
        std::fs::create_dir_all(p.join("x")).unwrap();
        assert_eq!(update_in(&p, "x", false).unwrap_err(), NOT_FROM_GIT);
        assert!(update_in(&p, "../x", false).is_err());
        std::fs::remove_dir_all(&p).unwrap();
    }

    #[test]
    fn update_refuses_a_source_that_is_not_https() {
        let p = temp("badsource");
        std::fs::create_dir_all(p.join("x")).unwrap();
        std::fs::write(p.join("x").join(SOURCE_FILE), br#"{"url":"ssh://h/x"}"#).unwrap();
        assert!(update_in(&p, "x", false).is_err());
        // Nothing was staged and the folder is untouched.
        let names: Vec<_> = std::fs::read_dir(&p)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["x".to_string()]);
        std::fs::remove_dir_all(&p).unwrap();
    }
}
