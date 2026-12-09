//! Real diagnostics for the IDE channel's `getDiagnostics`.
//!
//! claude 2.1.312 calls `getDiagnostics {uri}` just BEFORE every Edit/Write (a baseline,
//! 500 ms budget) and `getDiagnostics {}` at the next query step (2 s budget), and
//! injects whatever is new into the conversation -- the loop that lets it notice the
//! type error it just introduced. Monaco here has no language service, so before this
//! module every answer was `[]`.
//!
//! Hosting language servers would cost hundreds of MB per worktree, which the IDE spec's
//! memory constraint rules out. Instead each session directory gets a CACHE filled by the
//! project's own checker (`tsc --noEmit`, opt-in `cargo check`), run in the background
//! and answered from instantly. A run is scheduled when claude announces an edit (the
//! baseline call) and when a diff review settles, so the post-edit fetch usually finds
//! fresh results; when it does not, the next query step does. Missing a diagnostic is
//! acceptable; reporting a PRE-EXISTING one as new is not, hence `cold_baselines`.
//!
//! Wire shape (pinned from the binary): `[{uri: "file://…", diagnostics: [{message,
//! severity: "Error"|"Warning"|"Info"|"Hint", source, code, range: {start, end}}]}]`,
//! 0-based lines and characters.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

/// One diagnostic, already in claude's shape apart from the uri grouping.
#[derive(Clone, Debug, PartialEq)]
pub struct Diag {
    pub line: u32,
    pub character: u32,
    pub end_line: u32,
    pub end_character: u32,
    pub severity: &'static str,
    pub message: String,
    pub source: &'static str,
    pub code: Option<String>,
}

impl Diag {
    pub fn to_json(&self) -> Value {
        json!({
            "message": self.message,
            "severity": self.severity,
            "source": self.source,
            "code": self.code,
            "range": {
                "start": {"line": self.line, "character": self.character},
                "end": {"line": self.end_line, "character": self.end_character},
            },
        })
    }
}

/// Per-file results, keyed by absolute path.
pub type FileDiags = HashMap<String, Vec<Diag>>;

/// Caps keep one broken refactor from shipping megabytes over the socket (and into the
/// model's context): claude only needs to know the edit broke something.
const MAX_PER_FILE: usize = 50;
const MAX_FILES: usize = 200;

// ---------------------------------------------------------------------------
// Parsers (pure)
// ---------------------------------------------------------------------------

/// `tsc --pretty false` output: `path(line,col): error TS2322: message`, with
/// continuation lines (an elaborated message) indented beneath it. Paths are relative
/// to `cwd` unless tsc printed them absolute.
pub fn parse_tsc(out: &str, cwd: &Path) -> FileDiags {
    let mut files: FileDiags = HashMap::new();
    let mut last: Option<(String, usize)> = None;
    for raw in out.lines() {
        if raw.starts_with(' ') || raw.starts_with('\t') {
            if let Some((path, idx)) = &last {
                if let Some(d) = files.get_mut(path).and_then(|v| v.get_mut(*idx)) {
                    d.message.push('\n');
                    d.message.push_str(raw.trim());
                }
            }
            continue;
        }
        last = None;
        let Some(d) = parse_tsc_line(raw) else {
            continue;
        };
        let (rel, diag) = d;
        let abs = absolutize(cwd, rel);
        let list = files.entry(abs.clone()).or_default();
        list.push(diag);
        last = Some((abs, list.len() - 1));
    }
    files
}

fn parse_tsc_line(line: &str) -> Option<(&str, Diag)> {
    // Split at the LAST "(l,c): " before the severity, so a path containing parens
    // still parses.
    let marker = line.find("): ")?;
    let head = &line[..marker];
    let open = head.rfind('(')?;
    let path = &head[..open];
    let (l, c) = head[open + 1..].split_once(',')?;
    let line_no: u32 = l.trim().parse().ok()?;
    let col: u32 = c.trim().parse().ok()?;
    let rest = &line[marker + 3..];
    let (sev_word, rest) = rest.split_once(' ')?;
    let severity = match sev_word {
        "error" => "Error",
        "warning" => "Warning",
        "message" => "Info",
        _ => return None,
    };
    let (code, message) = match rest.split_once(": ") {
        Some((code, msg)) if code.starts_with("TS") => (Some(code.to_string()), msg),
        _ => (None, rest),
    };
    let (line0, col0) = (line_no.saturating_sub(1), col.saturating_sub(1));
    Some((
        path,
        Diag {
            line: line0,
            character: col0,
            end_line: line0,
            end_character: col0,
            severity,
            message: message.to_string(),
            source: "ts",
            code,
        },
    ))
}

/// `cargo check --message-format=json`: one JSON object per line; only
/// `compiler-message`s with a primary span become diagnostics. Span paths are relative
/// to the cargo WORKSPACE root, which is not always the manifest's directory -- the
/// first ancestor of `manifest_dir` under which the file exists wins.
pub fn parse_cargo(out: &str, manifest_dir: &Path) -> FileDiags {
    let mut files: FileDiags = HashMap::new();
    for line in out.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if v["reason"] != "compiler-message" {
            continue;
        }
        let msg = &v["message"];
        let severity = match msg["level"].as_str().unwrap_or_default() {
            "error" | "error: internal compiler error" => "Error",
            "warning" => "Warning",
            "note" => "Info",
            "help" => "Hint",
            _ => continue,
        };
        let Some(span) = msg["spans"]
            .as_array()
            .and_then(|s| s.iter().find(|s| s["is_primary"] == true))
        else {
            continue; // "aborting due to N errors" and friends carry no span
        };
        let Some(file) = span["file_name"].as_str() else {
            continue;
        };
        let n = |k: &str| span[k].as_u64().unwrap_or(1).max(1) as u32 - 1;
        let abs = resolve_cargo_path(manifest_dir, file);
        files.entry(abs).or_default().push(Diag {
            line: n("line_start"),
            character: n("column_start"),
            end_line: n("line_end"),
            end_character: n("column_end"),
            severity,
            message: msg["message"].as_str().unwrap_or_default().to_string(),
            source: "rustc",
            code: msg["code"]["code"].as_str().map(str::to_string),
        });
    }
    files
}

fn resolve_cargo_path(manifest_dir: &Path, file: &str) -> String {
    let p = Path::new(file);
    if p.is_absolute() {
        return file.to_string();
    }
    let mut dir = Some(manifest_dir);
    while let Some(d) = dir {
        let cand = d.join(p);
        if cand.exists() {
            return cand.to_string_lossy().into_owned();
        }
        dir = d.parent();
    }
    manifest_dir.join(p).to_string_lossy().into_owned()
}

fn absolutize(cwd: &Path, p: &str) -> String {
    let path = Path::new(p);
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        cwd.join(path)
    };
    normalize(&joined).to_string_lossy().into_owned()
}

/// Lexical `..`/`.` removal -- tsc prints `../shared/x.ts` for a referenced project,
/// and claude compares uris by string.
fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// `file://` uri for a path, the form claude sends and compares against. Windows drive
/// paths become `file:///C:/…` (claude strips the slash before the drive letter).
pub fn uri_for(path: &str) -> String {
    let p = path.replace('\\', "/");
    if p.starts_with('/') {
        format!("file://{p}")
    } else {
        format!("file:///{p}")
    }
}

/// The inverse, tolerant of both forms.
pub fn path_for_uri(uri: &str) -> String {
    let rest = uri.strip_prefix("file://").unwrap_or(uri);
    let rest = percent_decode(rest);
    // `/C:/x` -> `C:/x` on a Windows-shaped uri.
    let b = rest.as_bytes();
    if b.len() > 2 && b[0] == b'/' && b[2] == b':' && b[1].is_ascii_alphabetic() {
        return if cfg!(windows) {
            rest[1..].replace('/', "\\")
        } else {
            rest[1..].to_string()
        };
    }
    rest
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The `getDiagnostics` reply body. A per-file query always answers with its own uri
/// (claude checks `result[0].uri` against the file it asked about and logs a mismatch
/// otherwise); a workspace query lists only files that HAVE diagnostics.
pub fn reply_json(files: &FileDiags, only: Option<&str>) -> Value {
    let entry = |path: &str, list: &[Diag]| {
        json!({
            "uri": uri_for(path),
            "diagnostics": list.iter().take(MAX_PER_FILE).map(Diag::to_json).collect::<Vec<_>>(),
        })
    };
    match only {
        Some(path) => {
            let list = files.get(path).map(Vec::as_slice).unwrap_or(&[]);
            json!([entry(path, list)])
        }
        None => {
            let mut paths: Vec<&String> = files
                .iter()
                .filter(|(_, v)| !v.is_empty())
                .map(|(k, _)| k)
                .collect();
            paths.sort();
            Value::Array(
                paths
                    .into_iter()
                    .take(MAX_FILES)
                    .map(|p| entry(p, &files[p]))
                    .collect(),
            )
        }
    }
}

/// The frontend's shape (`ide-diagnostics` event): plain paths, everything else as sent
/// to claude. Every checked file is listed, empty ones too, so the editor can CLEAR
/// squiggles a fix removed.
pub fn event_files(files: &FileDiags) -> Value {
    Value::Array(
        files
            .iter()
            .map(|(p, list)| {
                json!({
                    "path": p,
                    "diagnostics": list.iter().take(MAX_PER_FILE).map(Diag::to_json).collect::<Vec<_>>(),
                })
            })
            .collect(),
    )
}

// ---------------------------------------------------------------------------
// Checker discovery (pure over the filesystem)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub enum Checker {
    /// A tsconfig to check, and the `tsc.js` that will check it.
    Ts {
        tsconfig: PathBuf,
        tsc: PathBuf,
    },
    Cargo {
        manifest: PathBuf,
    },
}

/// Directories the scan never descends into. `.claude` matters: a session rooted at the
/// project root CONTAINS every other session's worktree under `.claude/worktrees`.
fn skip_dir(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "node_modules" | "target" | "dist" | "build")
}

/// The checkers for one session directory: the dir itself and its immediate children
/// (Conduit's own layout -- `tsconfig.json` at the root, `src-tauri/Cargo.toml` one level
/// down -- is the common monorepo shape). A tsconfig whose project is only `references`
/// (Vite's template) is replaced by the projects it references.
pub fn detect(dir: &Path, typescript: bool, rust: bool) -> Vec<Checker> {
    let mut candidates = vec![dir.to_path_buf()];
    if let Ok(rd) = std::fs::read_dir(dir) {
        let mut kids: Vec<PathBuf> = rd
            .flatten()
            .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .filter(|e| !skip_dir(&e.file_name().to_string_lossy()))
            .map(|e| e.path())
            .collect();
        kids.sort();
        candidates.extend(kids);
    }
    let mut out = Vec::new();
    for c in &candidates {
        if typescript {
            let cfg = c.join("tsconfig.json");
            if cfg.is_file() {
                if let Some(tsc) = find_tsc(c, dir) {
                    for tsconfig in expand_references(&cfg) {
                        out.push(Checker::Ts {
                            tsconfig,
                            tsc: tsc.clone(),
                        });
                    }
                }
            }
        }
        if rust {
            let m = c.join("Cargo.toml");
            if m.is_file() {
                out.push(Checker::Cargo { manifest: m });
            }
        }
    }
    out.truncate(6);
    out
}

/// `node_modules/typescript/bin/tsc` from `from` up to (and including) `root` -- pnpm
/// and npm workspaces hoist it to the root. Never the global tsc: a different
/// TypeScript version reports errors the project's own build does not have.
fn find_tsc(from: &Path, root: &Path) -> Option<PathBuf> {
    let mut d = Some(from);
    while let Some(dir) = d {
        let t = dir.join("node_modules/typescript/bin/tsc");
        if t.is_file() {
            return Some(t);
        }
        if dir == root {
            break;
        }
        d = dir.parent();
    }
    None
}

fn expand_references(cfg: &Path) -> Vec<PathBuf> {
    let Ok(text) = std::fs::read_to_string(cfg) else {
        return vec![cfg.to_path_buf()];
    };
    let Some(v) = parse_jsonc(&text) else {
        return vec![cfg.to_path_buf()];
    };
    let empty_files = v["files"].as_array().is_some_and(|a| a.is_empty());
    let refs = v["references"].as_array();
    match refs {
        Some(refs) if empty_files && v.get("include").is_none() => {
            let base = cfg.parent().unwrap_or(Path::new("."));
            let out: Vec<PathBuf> = refs
                .iter()
                .filter_map(|r| r["path"].as_str())
                .map(|p| {
                    let p = base.join(p);
                    if p.is_dir() {
                        p.join("tsconfig.json")
                    } else {
                        p
                    }
                })
                .filter(|p| p.is_file())
                .collect();
            if out.is_empty() {
                vec![cfg.to_path_buf()]
            } else {
                out
            }
        }
        _ => vec![cfg.to_path_buf()],
    }
}

/// tsconfig is JSONC: strip `//` and `/* */` comments (outside strings) and trailing
/// commas, then parse. Good enough for reading two keys; tsc itself is the real reader.
pub fn parse_jsonc(s: &str) -> Option<Value> {
    let mut out = String::with_capacity(s.len());
    let b: Vec<char> = s.chars().collect();
    let mut i = 0;
    let mut in_str = false;
    while i < b.len() {
        let c = b[i];
        if in_str {
            out.push(c);
            if c == '\\' && i + 1 < b.len() {
                out.push(b[i + 1]);
                i += 2;
                continue;
            }
            if c == '"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == '"' {
            in_str = true;
            out.push(c);
            i += 1;
        } else if c == '/' && b.get(i + 1) == Some(&'/') {
            while i < b.len() && b[i] != '\n' {
                i += 1;
            }
        } else if c == '/' && b.get(i + 1) == Some(&'*') {
            i += 2;
            while i + 1 < b.len() && !(b[i] == '*' && b[i + 1] == '/') {
                i += 1;
            }
            i += 2;
        } else {
            out.push(c);
            i += 1;
        }
    }
    // Trailing commas: `,` followed only by whitespace before `}`/`]`.
    let chars: Vec<char> = out.chars().collect();
    let mut cleaned = String::with_capacity(chars.len());
    let mut in_str = false;
    for (idx, &c) in chars.iter().enumerate() {
        if c == '"' && (idx == 0 || chars[idx - 1] != '\\') {
            in_str = !in_str;
        }
        if !in_str && c == ',' {
            let next = chars[idx + 1..].iter().find(|c| !c.is_whitespace());
            if matches!(next, Some('}') | Some(']')) {
                continue;
            }
        }
        cleaned.push(c);
    }
    serde_json::from_str(&cleaned).ok()
}

// ---------------------------------------------------------------------------
// Running the checkers
// ---------------------------------------------------------------------------

const TSC_TIMEOUT: Duration = Duration::from_secs(180);
const CARGO_TIMEOUT: Duration = Duration::from_secs(600);

/// Resolve a toolchain binary once per run of the app. Unix asks the LOGIN shell (nvm,
/// rustup and Homebrew all live there, and a Finder-launched app inherits none of it);
/// `npm_config_prefix` is scrubbed for the same reason every claude spawn scrubs it.
fn resolve_bin(name: &'static str) -> Option<String> {
    static CACHE: OnceLock<Mutex<HashMap<&'static str, Option<String>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(hit) = cache.lock().ok().and_then(|c| c.get(name).cloned()) {
        return hit;
    }
    let found = resolve_bin_uncached(name);
    if let Ok(mut c) = cache.lock() {
        c.insert(name, found.clone());
    }
    found
}

#[cfg(not(windows))]
fn resolve_bin_uncached(name: &str) -> Option<String> {
    // `pty::login_shell`, never a zsh fallback: a GUI launch on Linux may have no `$SHELL`,
    // and a stock Ubuntu has no zsh, so the checker was never found there.
    let shell = crate::pty::login_shell();
    let out = Command::new(shell)
        .args(["-i", "-l", "-c", &format!("command -v {name}")])
        .env_remove("npm_config_prefix")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .rfind(|l| l.starts_with('/'))
        .map(str::to_string)
}

#[cfg(windows)]
fn resolve_bin_uncached(name: &str) -> Option<String> {
    let path = crate::agent::effective_path();
    for dir in std::env::split_paths(&path) {
        for ext in [".exe", ".cmd", ""] {
            let p = dir.join(format!("{name}{ext}"));
            if p.is_file() {
                return Some(p.to_string_lossy().into_owned());
            }
        }
    }
    None
}

/// Run `cmd`, killing it after `timeout`. stdout only; None on spawn failure or timeout
/// (a half-finished run is not a result -- it would CLEAR diagnostics it never reached).
fn run_capture(mut cmd: Command, timeout: Duration) -> Option<String> {
    use crate::NoWindow;
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .no_window();
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = std::io::Read::read_to_string(&mut stdout, &mut s);
        s
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => return None,
        }
    }
    reader.join().ok()
}

/// Lower the checker's CPU priority on unix: it runs beside agents that are doing the
/// real work, and nothing waits on it synchronously.
fn base_command(program: &str) -> Command {
    #[cfg(not(windows))]
    {
        if Path::new("/usr/bin/nice").is_file() {
            let mut c = Command::new("/usr/bin/nice");
            c.args(["-n", "10", program]);
            return c;
        }
    }
    Command::new(program)
}

fn buildinfo_path(tsconfig: &Path) -> PathBuf {
    use sha2::Digest;
    let h = sha2::Sha256::digest(tsconfig.to_string_lossy().as_bytes());
    let hex: String = h.iter().take(8).map(|b| format!("{b:02x}")).collect();
    crate::store::data_dir()
        .join("ide-diagnostics")
        .join(format!("{hex}.tsbuildinfo"))
}

fn run_checker(c: &Checker) -> Option<FileDiags> {
    match c {
        Checker::Ts { tsconfig, tsc } => {
            let node = resolve_bin("node")?;
            let cwd = tsconfig.parent()?.to_path_buf();
            let info = buildinfo_path(tsconfig);
            if let Some(p) = info.parent() {
                let _ = std::fs::create_dir_all(p);
            }
            let mut cmd = base_command(&node);
            cmd.arg(tsc)
                .args(["--noEmit", "--pretty", "false", "--incremental", "-p"])
                .arg(tsconfig)
                .arg("--tsBuildInfoFile")
                .arg(&info)
                .current_dir(&cwd)
                .env_remove("npm_config_prefix");
            let out = run_capture(cmd, TSC_TIMEOUT)?;
            Some(parse_tsc(&out, &cwd))
        }
        Checker::Cargo { manifest } => {
            let cargo = resolve_bin("cargo")?;
            let dir = manifest.parent()?.to_path_buf();
            let mut cmd = base_command(&cargo);
            cmd.args([
                "check",
                "--message-format=json",
                "--quiet",
                "--manifest-path",
            ])
            .arg(manifest)
            .current_dir(&dir);
            let out = run_capture(cmd, CARGO_TIMEOUT)?;
            Some(parse_cargo(&out, &dir))
        }
    }
}

// ---------------------------------------------------------------------------
// The engine: one cache per session directory
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug)]
pub struct Prefs {
    pub typescript: bool,
    pub rust: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        // TypeScript is cheap and incremental. cargo check shares the target dir's lock
        // with the agent's own builds (it would make them wait), so it is opt-in.
        Prefs {
            typescript: true,
            rust: false,
        }
    }
}

#[derive(Default)]
struct DirInner {
    files: FileDiags,
    /// Completed runs. 0 = cold: nothing this cache says can be trusted as a baseline.
    completed: u64,
    running: bool,
    due: Option<Instant>,
    worker: bool,
    /// Files whose baseline claude took while the cache was cold. Their post-edit
    /// diagnostics are withheld from workspace replies: against an empty baseline every
    /// pre-existing error in the file would read as NEW, and a false "you broke this"
    /// is worse than a missed one. A later warm baseline for the file lifts it.
    cold_baselines: HashSet<String>,
}

struct DirState {
    inner: Mutex<DirInner>,
    cv: Condvar,
}

type Sink = Arc<dyn Fn(&str, &Value) + Send + Sync>;
/// What actually runs the checkers for a directory; injectable for tests.
pub type Runner = Box<dyn Fn(&Path, Prefs) -> Option<FileDiags> + Send + Sync>;

pub struct DiagEngine {
    dirs: Mutex<HashMap<PathBuf, Arc<DirState>>>,
    prefs: Mutex<Prefs>,
    sink: Mutex<Option<Sink>>,
    /// One checker at a time, app-wide: tsc on a large project peaks near 1 GB.
    slot: Mutex<()>,
    /// Test seam: replaces `run_checker` so the scheduling is testable without node.
    runner: Runner,
}

/// After an edit is announced, wait this long before checking. The Write lands within
/// milliseconds of the baseline call, and claude's post-edit fetch comes right after the
/// tool result with a 2 s budget -- so the run has to START almost at once to have any
/// chance of finishing inside it. Short enough for that, long enough that a MultiEdit's
/// burst of baselines collapses into one run.
pub const EDIT_SETTLE: Duration = Duration::from_millis(300);
/// A freshly connected session warms its cache, but not instantly: at app launch every
/// running session reconnects at once.
pub const WARM_DELAY: Duration = Duration::from_secs(15);
/// How long a workspace query may wait for an in-flight run. claude's budget is 2 s; the
/// margin is for the reply to cross the socket before claude gives up on it.
pub const WORKSPACE_WAIT: Duration = Duration::from_millis(1800);
/// A worker thread with nothing scheduled exits after this long.
const IDLE_EXIT: Duration = Duration::from_secs(600);

impl DiagEngine {
    pub fn new() -> Arc<DiagEngine> {
        Self::with_runner(Box::new(|dir: &Path, prefs: Prefs| {
            let checkers = detect(dir, prefs.typescript, prefs.rust);
            if checkers.is_empty() {
                return Some(HashMap::new());
            }
            let mut all: FileDiags = HashMap::new();
            let mut any = false;
            for c in &checkers {
                if let Some(files) = run_checker(c) {
                    any = true;
                    for (k, v) in files {
                        all.entry(k).or_default().extend(v);
                    }
                }
            }
            any.then_some(all)
        }))
    }

    pub fn with_runner(runner: Runner) -> Arc<DiagEngine> {
        Arc::new(DiagEngine {
            dirs: Mutex::new(HashMap::new()),
            prefs: Mutex::new(Prefs::default()),
            sink: Mutex::new(None),
            slot: Mutex::new(()),
            runner,
        })
    }

    pub fn set_sink(&self, sink: Sink) {
        if let Ok(mut s) = self.sink.lock() {
            *s = Some(sink);
        }
    }

    pub fn set_prefs(self: &Arc<Self>, prefs: Prefs) {
        if let Ok(mut p) = self.prefs.lock() {
            *p = prefs;
        }
        // Re-check every known dir under the new prefs; turning a checker off must also
        // drop what it reported.
        let dirs: Vec<PathBuf> = self
            .dirs
            .lock()
            .map(|d| d.keys().cloned().collect())
            .unwrap_or_default();
        for d in dirs {
            self.schedule(&d, Duration::from_millis(200));
        }
    }

    fn enabled(&self) -> bool {
        self.prefs
            .lock()
            .map(|p| p.typescript || p.rust)
            .unwrap_or(false)
    }

    fn state(&self, dir: &Path) -> Arc<DirState> {
        let mut map = self.dirs.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(dir.to_path_buf())
            .or_insert_with(|| {
                Arc::new(DirState {
                    inner: Mutex::new(DirInner::default()),
                    cv: Condvar::new(),
                })
            })
            .clone()
    }

    /// Run the checkers for `dir` after `delay` (debounced: a later call moves the
    /// deadline). A call while a run is in flight queues exactly one more.
    pub fn schedule(self: &Arc<Self>, dir: &Path, delay: Duration) {
        if !self.enabled() {
            return;
        }
        let st = self.state(dir);
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.due = Some(Instant::now() + delay);
        if !g.worker {
            g.worker = true;
            let engine = self.clone();
            let st2 = st.clone();
            let dir = dir.to_path_buf();
            std::thread::spawn(move || engine.worker(st2, dir));
        }
        st.cv.notify_all();
    }

    fn worker(self: Arc<Self>, st: Arc<DirState>, dir: PathBuf) {
        loop {
            {
                let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
                loop {
                    match g.due {
                        None => {
                            let (g2, to) = st
                                .cv
                                .wait_timeout(g, IDLE_EXIT)
                                .unwrap_or_else(|e| e.into_inner());
                            g = g2;
                            if to.timed_out() && g.due.is_none() {
                                g.worker = false;
                                return;
                            }
                        }
                        Some(t) if t > Instant::now() => {
                            let wait = t - Instant::now();
                            g = st
                                .cv
                                .wait_timeout(g, wait)
                                .unwrap_or_else(|e| e.into_inner())
                                .0;
                        }
                        Some(_) => break,
                    }
                }
                g.due = None;
                g.running = true;
            }
            let prefs = self.prefs.lock().map(|p| *p).unwrap_or_default();
            let result = {
                let _slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
                if prefs.typescript || prefs.rust {
                    (self.runner)(&dir, prefs)
                } else {
                    Some(HashMap::new())
                }
            };
            let snapshot = {
                let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.running = false;
                if let Some(files) = result {
                    // Keep empty entries for files that HAD diagnostics, so the editor
                    // clears their squiggles; drop them on the run after.
                    let mut next = files;
                    for (k, v) in &g.files {
                        if !v.is_empty() && !next.contains_key(k) {
                            next.insert(k.clone(), Vec::new());
                        }
                    }
                    g.files = next;
                    g.completed += 1;
                }
                st.cv.notify_all();
                event_files(&g.files)
            };
            if let Some(sink) = self.sink.lock().ok().and_then(|s| s.clone()) {
                sink(&dir.to_string_lossy(), &snapshot);
            }
        }
    }

    /// Warm a cold cache (a session just connected).
    pub fn warm(self: &Arc<Self>, dir: &Path) {
        if !self.enabled() {
            return;
        }
        let st = self.state(dir);
        let cold = {
            let g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.completed == 0 && !g.running && g.due.is_none()
        };
        if cold {
            self.schedule(dir, WARM_DELAY);
        }
    }

    /// The per-file baseline claude takes right before editing `path`. Answered from the
    /// cache at once (500 ms budget), and schedules the post-edit run.
    pub fn baseline(self: &Arc<Self>, dir: &Path, path: &str) -> Value {
        if !self.enabled() {
            return reply_json(&HashMap::new(), Some(path));
        }
        let st = self.state(dir);
        let reply = {
            let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.completed == 0 {
                g.cold_baselines.insert(path.to_string());
            } else {
                g.cold_baselines.remove(path);
            }
            reply_json(&g.files, Some(path))
        };
        self.schedule(dir, EDIT_SETTLE);
        reply
    }

    /// claude's post-edit workspace fetch. Waits (bounded) for a run that is in flight or
    /// about to start, so the edit just made is usually reflected.
    pub fn workspace(&self, dir: &Path, wait: Duration) -> Value {
        if !self.enabled() {
            return json!([]);
        }
        let st = self.state(dir);
        let deadline = Instant::now() + wait;
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        let start_gen = g.completed;
        while (g.running || g.due.is_some_and(|d| d < deadline))
            && g.completed == start_gen
            && Instant::now() < deadline
        {
            let left = deadline.saturating_duration_since(Instant::now());
            g = st
                .cv
                .wait_timeout(g, left)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        if g.completed == 0 {
            return json!([]);
        }
        let visible: FileDiags = g
            .files
            .iter()
            .filter(|(k, _)| !g.cold_baselines.contains(*k))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        reply_json(&visible, None)
    }

    /// The editor saved `path`: re-check every known directory that contains it.
    pub fn file_saved(self: &Arc<Self>, path: &Path) {
        let dirs: Vec<PathBuf> = self
            .dirs
            .lock()
            .map(|d| d.keys().filter(|k| path.starts_with(k)).cloned().collect())
            .unwrap_or_default();
        for d in dirs {
            self.schedule(&d, Duration::from_millis(500));
        }
    }

    /// Every cached dir's current results, for an editor that mounts after the runs.
    pub fn snapshot(&self) -> Vec<(String, Value)> {
        let dirs: Vec<(PathBuf, Arc<DirState>)> = self
            .dirs
            .lock()
            .map(|d| d.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default();
        dirs.into_iter()
            .map(|(k, st)| {
                let g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
                (k.to_string_lossy().into_owned(), event_files(&g.files))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The key `parse_tsc` produces for a path: the platform's own separators, so the
    /// same expectation holds on Windows (`\\w\\src\\a.ts`) and elsewhere.
    fn key(p: &str) -> String {
        normalize(Path::new(p)).to_string_lossy().into_owned()
    }

    #[test]
    fn tsc_lines_parse_with_codes_and_continuations() {
        let out =
            "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n\
                   src/b (copy).tsx(10,1): error TS2307: Cannot find module 'x'.\n\
                   \x20 The file is in the program because:\n\
                   garbage line\n";
        let f = parse_tsc(out, Path::new("/w"));
        let a = &f[&key("/w/src/a.ts")][0];
        assert_eq!((a.line, a.character), (2, 6), "1-based tsc -> 0-based wire");
        assert_eq!(a.severity, "Error");
        assert_eq!(a.code.as_deref(), Some("TS2322"));
        assert!(a.message.starts_with("Type 'string'"));
        let b = &f[&key("/w/src/b (copy).tsx")][0];
        assert!(b.message.contains("\nThe file is in the program because:"));
        assert_eq!(f.len(), 2);
    }

    #[test]
    fn tsc_relative_paths_normalize() {
        let f = parse_tsc("../shared/x.ts(1,1): error TS1: m\n", Path::new("/w/app"));
        assert!(f.contains_key(&key("/w/shared/x.ts")));
    }

    #[test]
    fn cargo_messages_parse_primary_spans_only() {
        let dir = std::env::temp_dir().join(format!("diag-cargo-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/lib.rs"), "").unwrap();
        let line = |level: &str, primary: bool| {
            json!({"reason":"compiler-message","message":{
                "message":"mismatched types","level":level,"code":{"code":"E0308"},
                "spans":[{"file_name":"src/lib.rs","line_start":4,"line_end":4,
                          "column_start":9,"column_end":12,"is_primary":primary}]}})
            .to_string()
        };
        let out = [
            line("error", true),
            line("warning", false), // no primary span -> skipped
            json!({"reason":"build-finished","success":false}).to_string(),
        ]
        .join("\n");
        let f = parse_cargo(&out, &dir);
        let key = dir.join("src/lib.rs").to_string_lossy().into_owned();
        assert_eq!(f[&key].len(), 1);
        let d = &f[&key][0];
        assert_eq!((d.line, d.character, d.end_character), (3, 8, 11));
        assert_eq!(d.code.as_deref(), Some("E0308"));
        assert_eq!(d.source, "rustc");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn uris_round_trip_both_platforms_shapes() {
        assert_eq!(uri_for("/w/a b.ts"), "file:///w/a b.ts");
        assert_eq!(uri_for("C:\\w\\a.ts"), "file:///C:/w/a.ts");
        assert_eq!(path_for_uri("file:///w/a%20b.ts"), "/w/a b.ts");
        if !cfg!(windows) {
            assert_eq!(path_for_uri("file:///C:/w/a.ts"), "C:/w/a.ts");
        }
    }

    #[test]
    fn per_file_reply_always_names_the_asked_file() {
        let r = reply_json(&HashMap::new(), Some("/w/a.ts"));
        assert_eq!(r[0]["uri"], "file:///w/a.ts");
        assert_eq!(r[0]["diagnostics"], json!([]));
        let mut f: FileDiags = HashMap::new();
        f.insert("/w/clean.ts".into(), vec![]);
        assert_eq!(
            reply_json(&f, None),
            json!([]),
            "workspace lists only files with diags"
        );
    }

    #[test]
    fn jsonc_with_comments_and_trailing_commas() {
        let v = parse_jsonc(
            "{\n // c\n \"files\": [], /* x */ \"references\": [{\"path\": \"./a\"},],\n \"s\": \"// not a comment\",\n}",
        )
        .unwrap();
        assert_eq!(v["files"], json!([]));
        assert_eq!(v["s"], "// not a comment");
        assert_eq!(v["references"][0]["path"], "./a");
    }

    #[test]
    fn detect_finds_root_ts_and_child_cargo_but_never_worktrees() {
        let dir = std::env::temp_dir().join(format!("diag-detect-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("node_modules/typescript/bin")).unwrap();
        std::fs::write(dir.join("node_modules/typescript/bin/tsc"), "").unwrap();
        std::fs::write(dir.join("tsconfig.json"), "{}").unwrap();
        std::fs::create_dir_all(dir.join("src-tauri")).unwrap();
        std::fs::write(dir.join("src-tauri/Cargo.toml"), "").unwrap();
        std::fs::create_dir_all(dir.join(".claude/worktrees/x")).unwrap();
        std::fs::write(dir.join(".claude/worktrees/x/Cargo.toml"), "").unwrap();
        let c = detect(&dir, true, true);
        assert_eq!(c.len(), 2, "{c:?}");
        assert!(matches!(&c[0], Checker::Ts { .. }));
        assert!(
            matches!(&c[1], Checker::Cargo { manifest } if manifest.ends_with("src-tauri/Cargo.toml"))
        );
        assert_eq!(detect(&dir, true, false).len(), 1, "rust off by pref");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn detect_expands_a_references_only_tsconfig() {
        let dir = std::env::temp_dir().join(format!("diag-refs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("node_modules/typescript/bin")).unwrap();
        std::fs::write(dir.join("node_modules/typescript/bin/tsc"), "").unwrap();
        std::fs::write(
            dir.join("tsconfig.json"),
            r#"{"files": [], "references": [{"path": "./tsconfig.app.json"}, {"path": "./missing.json"}]}"#,
        )
        .unwrap();
        std::fs::write(dir.join("tsconfig.app.json"), "{}").unwrap();
        let c = detect(&dir, true, false);
        assert_eq!(c.len(), 1);
        assert!(
            matches!(&c[0], Checker::Ts { tsconfig, .. } if tsconfig.ends_with("tsconfig.app.json"))
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn diag(msg: &str) -> Diag {
        Diag {
            line: 0,
            character: 0,
            end_line: 0,
            end_character: 0,
            severity: "Error",
            message: msg.into(),
            source: "ts",
            code: None,
        }
    }

    /// An engine whose "checker" returns whatever the test last put in `next`.
    fn fake_engine() -> (Arc<DiagEngine>, Arc<Mutex<FileDiags>>, Arc<Mutex<u32>>) {
        let next: Arc<Mutex<FileDiags>> = Arc::default();
        let runs: Arc<Mutex<u32>> = Arc::default();
        let (n2, r2) = (next.clone(), runs.clone());
        let e = DiagEngine::with_runner(Box::new(move |_, _| {
            *r2.lock().unwrap() += 1;
            Some(n2.lock().unwrap().clone())
        }));
        (e, next, runs)
    }

    #[test]
    fn cold_baseline_never_reports_preexisting_errors_as_new() {
        let (e, next, _) = fake_engine();
        let dir = Path::new("/w");
        next.lock()
            .unwrap()
            .insert("/w/a.ts".into(), vec![diag("pre-existing")]);
        // Cold: claude's baseline is empty for a.ts ...
        let b = e.baseline(dir, "/w/a.ts");
        assert_eq!(b[0]["diagnostics"], json!([]));
        // ... so once the run lands, a.ts is withheld from the workspace reply.
        let w = e.workspace(dir, Duration::from_secs(5));
        assert_eq!(w, json!([]), "withheld: the baseline was cold");
        // A warm baseline lifts it.
        let b2 = e.baseline(dir, "/w/a.ts");
        assert_eq!(b2[0]["diagnostics"][0]["message"], "pre-existing");
        let w2 = e.workspace(dir, Duration::from_secs(5));
        assert_eq!(w2[0]["uri"], "file:///w/a.ts");
    }

    #[test]
    fn workspace_waits_for_the_scheduled_run() {
        let (e, next, runs) = fake_engine();
        let dir = Path::new("/w2");
        e.schedule(dir, Duration::from_millis(50));
        let _ = e.workspace(dir, Duration::from_secs(5));
        assert_eq!(*runs.lock().unwrap(), 1);
        // Warm now: an edit's run is waited for and its result returned.
        e.baseline(dir, "/w2/b.ts");
        next.lock()
            .unwrap()
            .insert("/w2/b.ts".into(), vec![diag("new")]);
        let w = e.workspace(dir, Duration::from_secs(5));
        assert_eq!(w[0]["diagnostics"][0]["message"], "new");
    }

    #[test]
    fn fixed_files_are_listed_empty_once_so_the_editor_clears() {
        let (e, next, _) = fake_engine();
        let seen: Arc<Mutex<Vec<Value>>> = Arc::default();
        let s2 = seen.clone();
        e.set_sink(Arc::new(move |_, files| {
            s2.lock().unwrap().push(files.clone())
        }));
        let dir = Path::new("/w3");
        next.lock()
            .unwrap()
            .insert("/w3/c.ts".into(), vec![diag("x")]);
        e.schedule(dir, Duration::ZERO);
        e.workspace(dir, Duration::from_secs(5));
        next.lock().unwrap().clear();
        e.schedule(dir, Duration::ZERO);
        e.workspace(dir, Duration::from_secs(5));
        std::thread::sleep(Duration::from_millis(50));
        let last = seen.lock().unwrap().last().cloned().unwrap();
        assert_eq!(last, json!([{"path": "/w3/c.ts", "diagnostics": []}]));
    }

    #[test]
    fn disabled_prefs_answer_empty_and_never_run() {
        let (e, next, runs) = fake_engine();
        e.set_prefs(Prefs {
            typescript: false,
            rust: false,
        });
        next.lock()
            .unwrap()
            .insert("/w4/a.ts".into(), vec![diag("x")]);
        e.baseline(Path::new("/w4"), "/w4/a.ts");
        assert_eq!(
            e.workspace(Path::new("/w4"), Duration::from_millis(100)),
            json!([])
        );
        assert_eq!(*runs.lock().unwrap(), 0);
    }
}
