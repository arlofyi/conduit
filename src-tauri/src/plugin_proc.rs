//! Programs for app plugins (stage 3). An approved app plugin may run a program
//! (`exec`, which waits and returns its output) or start one (`spawn`, which streams
//! its output as `plugin-proc` events). The program is run directly, never through a
//! shell, so an argument is never re-read as shell syntax.
//!
//! Every child is registered in `PluginProcs` for its whole life, with the label of the
//! window that started it, so it dies with the plugin (`plugin_kill_all` when the plugin
//! is turned off or removed app-wide, `plugin_kill_window` when one window stops its copy),
//! with that window (`kill_window` on `WindowEvent::Destroyed`) and with the app
//! (`kill_all_now`, beside `Jobs::kill_all` on every quit path). Each child is its own
//! process group on unix, so killing it ends whatever it started too.
//!
//! Pid reuse: a child is reaped ONLY under the registry lock, and its entry is removed
//! in the same critical section. Every signal is also sent under that lock, to an entry
//! that is still present, so a signal can never reach a pid that was already reaped and
//! handed to another process. (On Windows the `taskkill` itself runs after the lock is
//! released, so a kill of many processes does not stall every waiter; see `Deferred`.)
//!
//! Accepted limit: a child that a FINISHED program left running in the background
//! (`sh -c 'x &'` returning at once) is no longer tracked once its parent is reaped, and is
//! not killed when the plugin stops or the app quits. Only programs still running are.
//!
//! Nothing here logs a command line, an argument, an environment value or output.

use crate::store::Store;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
#[cfg(unix)]
use std::sync::atomic::AtomicBool;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::State;

/// Output kept per stream by `exec`; the rest is drained and dropped.
pub const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
pub const DEFAULT_TIMEOUT_MS: u64 = 60_000;
pub const MAX_TIMEOUT_MS: u64 = 600_000;
const MIN_TIMEOUT_MS: u64 = 100;
/// Processes one plugin may have running at once, exec and spawn together; either is
/// refused past it.
pub const MAX_RUNNING_PER_PLUGIN: usize = 8;
/// The event `spawn` output and exits arrive on.
pub const EVENT: &str = "plugin-proc";
/// Largest `stdout`/`stderr` chunk in one event.
const CHUNK_BYTES: usize = 64 * 1024;
/// How often a waiter looks at its child.
const POLL: Duration = Duration::from_millis(20);
/// How long to wait for the output readers once the child has been reaped. A grandchild
/// that left the process group can hold a pipe open for ever.
const READER_GRACE: Duration = Duration::from_secs(2);
/// TERM first; KILL after this if the child is still there.
#[cfg(unix)]
const KILL_GRACE: Duration = Duration::from_secs(3);

/// Process ids handed to plugins: `p1`, `p2`, ... for the whole run of the app.
static NEXT_PROC: AtomicU64 = AtomicU64::new(1);

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RunOpts {
    pub cwd: Option<String>,
    pub env: HashMap<String, String>,
    pub stdin: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExecResult {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub truncated: bool,
}

/// Where `spawn` events go. A plain function in tests, `AppHandle::emit` in the app.
pub type Emit = Arc<dyn Fn(Value) + Send + Sync>;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Exec,
    Spawn,
}

struct Entry {
    plugin: String,
    /// Label of the window that started it: each window runs its own copy of a plugin.
    window: String,
    kind: Kind,
    /// Reaped only under the registry lock (see the module note).
    child: Child,
    stdin: StdinState,
}

/// A process's stdin as `plugin_proc_write` sees it.
enum StdinState {
    /// An `exec` (its input is written by `exec` itself) or a spawn without a pipe.
    None,
    /// A `spawn`'s pipe. The `Arc` lets a write run outside the registry lock.
    Open(Arc<Mutex<ChildStdin>>),
    /// Closed by `plugin_proc_close_stdin`. The pipe itself closes when the last
    /// in-flight write lets go of it.
    Closed,
}

type Registry = Arc<Mutex<HashMap<String, Entry>>>;

/// Every running plugin process, by process id (`pN`).
pub struct PluginProcs {
    procs: Registry,
}

impl Default for PluginProcs {
    fn default() -> Self {
        Self::new()
    }
}

fn lock(reg: &Registry) -> MutexGuard<'_, HashMap<String, Entry>> {
    reg.lock().unwrap_or_else(|e| e.into_inner())
}

impl PluginProcs {
    pub fn new() -> Self {
        Self {
            procs: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Signals every registered entry `pick` chooses (TERM, then KILL after the grace on
    /// unix), under the lock; on Windows the `taskkill`s run once the lock is released.
    fn kill_where(&self, pick: impl Fn(&Entry) -> bool) {
        let mut later = Deferred::default();
        {
            let map = lock(&self.procs);
            for (key, entry) in map.iter().filter(|(_, e)| pick(e)) {
                signal(&self.procs, key, entry, &mut later);
            }
        }
        later.run();
    }

    /// Ends every exec and spawn of `plugin`, in every window, with everything they started.
    pub fn kill_all_for(&self, plugin: &str) {
        self.kill_where(|e| e.plugin == plugin);
    }

    /// Ends the processes of `plugin` that the window `label` started (its copy of the
    /// plugin stopped); other windows' copies keep theirs.
    pub fn kill_for_window(&self, plugin: &str, label: &str) {
        self.kill_where(|e| e.plugin == plugin && e.window == label);
    }

    /// Ends every plugin's processes that the window `label` started (the window is gone).
    pub fn kill_window(&self, label: &str) {
        self.kill_where(|e| e.window == label);
    }

    /// Ends every plugin's processes with the usual grace. Unix tests only (its one caller):
    /// the quit paths use `kill_all_now`, because the grace's KILL thread dies with the app.
    #[cfg(all(test, unix))]
    pub fn kill_all(&self) {
        self.kill_where(|_| true);
    }

    /// Ends every plugin's processes at once, for the quit paths (`ExitRequested`,
    /// `quit_app`, `prepare_for_update`, the menu's Quit). TERM with a grace is no use there:
    /// the thread that would send KILL after it dies with the app, so a program that ignores
    /// TERM would outlive Conduit. Unix sends KILL to each group under the lock; Windows
    /// `taskkill /T /F` is already forceful.
    pub fn kill_all_now(&self) {
        #[cfg(unix)]
        {
            let map = lock(&self.procs);
            for entry in map.values() {
                // SAFETY: kill(2) on our own unreaped child's process group, under the lock
                // (see the module note on pid reuse).
                unsafe {
                    libc::kill(-(entry.child.id() as libc::pid_t), libc::SIGKILL);
                }
            }
        }
        #[cfg(windows)]
        self.kill_where(|_| true);
    }

    /// How many processes `plugin` has running (exec and spawn). Read by the tests; part
    /// of the interface for whatever surface later shows it.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn running(&self, plugin: &str) -> usize {
        lock(&self.procs)
            .values()
            .filter(|e| e.plugin == plugin)
            .count()
    }
}

/// Kills that `signal` leaves for after the registry lock is released. Empty on unix,
/// where the signal is sent under the lock; on Windows it holds pids for `taskkill`,
/// which is a process spawn and must not run while every waiter waits on the lock.
#[derive(Default)]
struct Deferred {
    #[cfg(windows)]
    pids: Vec<u32>,
}

impl Deferred {
    /// Call with the registry lock RELEASED.
    fn run(self) {
        #[cfg(windows)]
        for pid in self.pids {
            crate::jobs::kill_tree(pid);
        }
    }
}

/// Ends one registered process and its tree. Called with the registry lock held, on an
/// entry that is present, so the child has not been reaped and its pid is still its own.
#[cfg(unix)]
fn signal(reg: &Registry, key: &str, entry: &Entry, _later: &mut Deferred) {
    let pid = entry.child.id() as libc::pid_t;
    // SAFETY: kill(2) on our own child's process group (`process_group(0)` at spawn made
    // the group id the child's pid); a group that is already empty answers ESRCH.
    unsafe {
        libc::kill(-pid, libc::SIGTERM);
    }
    let reg = reg.clone();
    let key = key.to_string();
    std::thread::spawn(move || {
        std::thread::sleep(KILL_GRACE);
        let map = lock(&reg);
        // Still registered means still not reaped: the pid is still this child's.
        if let Some(entry) = map.get(&key) {
            let pid = entry.child.id() as libc::pid_t;
            // SAFETY: as above.
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
    });
}

/// Windows: only records the pid; `Deferred::run` runs `taskkill /T /F` (already
/// forceful, so no second step) once the lock is released. Between the two the child may
/// be reaped and its handle closed, so the pid-reuse guarantee is weaker here than on
/// unix: a window of milliseconds, accepted to keep `taskkill` off the lock.
#[cfg(windows)]
fn signal(_reg: &Registry, _key: &str, entry: &Entry, later: &mut Deferred) {
    later.pids.push(entry.child.id());
}

/// Default 60 s, at most 10 minutes, at least 100 ms.
pub fn clamp_timeout(ms: Option<u64>) -> u64 {
    ms.unwrap_or(DEFAULT_TIMEOUT_MS)
        .clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
}

/// A name `Command::env` can set: non-empty, no '=' and no NUL.
pub fn valid_env_key(k: &str) -> bool {
    !k.is_empty() && !k.contains('=') && !k.contains('\0')
}

/// The PATH line out of a login shell's output: the last non-empty line, after the
/// job-control noise bash prints when `-i` runs without a terminal.
#[cfg(unix)]
fn path_from_shell_output(out: &str) -> Option<String> {
    crate::agent::strip_job_control_noise(out)
        .lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty())
        .map(str::to_string)
}

#[cfg(unix)]
const PATH_TTL: Duration = Duration::from_secs(5 * 60);
/// A failed resolve is retried sooner: one slow or odd shell start must not leave every
/// program without the user's PATH for five minutes.
#[cfg(unix)]
const PATH_FAILURE_TTL: Duration = Duration::from_secs(30);
#[cfg(unix)]
const PATH_SHELL_LIMIT: Duration = Duration::from_secs(10);

/// The user's login-shell PATH, resolved once and cached for 5 minutes. Unix only;
/// Windows uses `UserPath`. Falls back to Conduit's own PATH on any failure.
#[cfg(unix)]
pub fn user_path() -> Option<String> {
    // (time of the last attempt, last good PATH, whether that attempt succeeded)
    static CACHE: Mutex<Option<(Instant, Option<String>, bool)>> = Mutex::new(None);
    static REFRESHING: AtomicBool = AtomicBool::new(false);
    let or_env = |p: Option<String>| p.or_else(|| std::env::var("PATH").ok());
    // The lock is never held across the shell: only to read and to store.
    let cached = CACHE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some((at, path, ok)) = &cached {
        if path_cache_fresh(at.elapsed(), *ok) {
            return or_env(path.clone());
        }
    }
    let owner = !REFRESHING.swap(true, Ordering::SeqCst);
    if !owner {
        // Someone else is resolving: the stale value, if any, will do until they finish.
        if let Some((_, path, _)) = cached {
            return or_env(path);
        }
    }
    struct Release(bool);
    impl Drop for Release {
        fn drop(&mut self) {
            if self.0 {
                REFRESHING.store(false, Ordering::SeqCst);
            }
        }
    }
    let _release = Release(owner);
    let resolved = login_shell_path();
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    // Re-read under the lock: another caller may have stored a good value meanwhile.
    let prev = cache.as_ref().and_then(|(_, p, _)| p.clone());
    let (path, ok) = path_cache_store(prev, resolved);
    *cache = Some((Instant::now(), path.clone(), ok));
    drop(cache);
    or_env(path)
}

/// A successful resolve is good for 5 minutes; after a failed one the next attempt waits
/// 30 s.
#[cfg(unix)]
fn path_cache_fresh(age_since_attempt: Duration, last_attempt_ok: bool) -> bool {
    age_since_attempt
        < if last_attempt_ok {
            PATH_TTL
        } else {
            PATH_FAILURE_TTL
        }
}

/// What to cache after a resolve: the new PATH, or on failure the last good one (None
/// only when there never was one), and whether the attempt succeeded.
#[cfg(unix)]
fn path_cache_store(prev_good: Option<String>, resolved: Option<String>) -> (Option<String>, bool) {
    match resolved {
        Some(path) => (Some(path), true),
        None => (prev_good, false),
    }
}

#[cfg(unix)]
fn login_shell_path() -> Option<String> {
    use std::os::unix::process::CommandExt;
    let script = format!(
        "{}printf '%s\\n' \"$PATH\"",
        crate::agent::posix_path_fallback()
    );
    let mut cmd = Command::new(crate::pty::login_shell());
    cmd.args(["-i", "-l", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("npm_config_prefix")
        .process_group(0);
    // SAFETY: see `jobs::close_inherited_fds`; async-signal-safe calls only.
    unsafe {
        cmd.pre_exec(|| {
            crate::jobs::close_inherited_fds();
            Ok(())
        });
    }
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.read_to_end(&mut out);
        let _ = tx.send(out);
    });
    let deadline = Instant::now() + PATH_SHELL_LIMIT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) | Err(_) => return None,
            Ok(None) if Instant::now() >= deadline => {
                // SAFETY: our own unreaped child's group.
                unsafe {
                    libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
                }
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(POLL),
        }
    }
    let out = rx.recv_timeout(READER_GRACE).ok()?;
    path_from_shell_output(&String::from_utf8_lossy(&out))
}

/// The PATH to give a child the plugin did not give one: the login shell's on unix.
/// `None` on Windows, where `UserPath` sets it in `build_command`.
fn child_path(opts: &RunOpts) -> Option<String> {
    #[cfg(unix)]
    {
        if opts.env.contains_key("PATH") {
            None
        } else {
            user_path()
        }
    }
    #[cfg(windows)]
    {
        let _ = opts;
        None
    }
}

/// The child's command, before any pipe is chosen. `own` is the plugin's folder (the
/// default working directory); `path` is the PATH to use when the plugin set none.
pub(crate) fn build_command(
    command: &str,
    args: &[String],
    opts: &RunOpts,
    own: &Path,
    path: Option<String>,
) -> Result<Command, String> {
    if command.trim().is_empty() {
        return Err("no command given".into());
    }
    if let Some(bad) = opts.env.keys().find(|k| !valid_env_key(k)) {
        return Err(format!("bad environment variable name: {bad}"));
    }
    let cwd: PathBuf = match opts.cwd.as_deref() {
        Some(raw) => {
            let dir = crate::plugin_native::expand_path(raw, &home())?;
            if !dir.is_dir() {
                return Err(format!("no such folder: {raw}"));
            }
            dir
        }
        None => own.to_path_buf(),
    };
    let mut cmd = Command::new(command);
    cmd.args(args).current_dir(cwd);
    {
        use crate::NoWindow;
        cmd.no_window();
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Its own process group, so a kill ends whatever the program started too.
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
        if !opts.env.keys().any(|k| k.eq_ignore_ascii_case("PATH")) {
            cmd.user_path();
        }
    }
    if let Some(path) = path {
        cmd.env("PATH", path);
    }
    for (k, v) in &opts.env {
        cmd.env(k, v);
    }
    // Same reason every agent spawn scrubs it (it breaks nvm in a child shell), unless the
    // plugin asked for it.
    if !opts.env.contains_key("npm_config_prefix") {
        cmd.env_remove("npm_config_prefix");
    }
    Ok(cmd)
}

fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_default()
}

/// The pipes a started child hands its caller.
struct Pipes {
    stdin: Option<ChildStdin>,
    stdout: Option<std::process::ChildStdout>,
    stderr: Option<std::process::ChildStderr>,
}

/// Spawns `cmd` and registers it, both under the registry lock, so a `kill_all_for`
/// running at the same moment either sees the child or runs before it exists.
fn start(
    procs: &PluginProcs,
    plugin: &str,
    window: &str,
    kind: Kind,
    mut cmd: Command,
    command: &str,
) -> Result<(String, Pipes), String> {
    let mut map = lock(&procs.procs);
    // One limit for exec and spawn together: an exec holds a thread for its whole run.
    if map.values().filter(|e| e.plugin == plugin).count() >= MAX_RUNNING_PER_PLUGIN {
        return Err(format!(
            "too many running processes ({MAX_RUNNING_PER_PLUGIN})"
        ));
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("could not start {command}: {e}"))?;
    let key = format!("p{}", NEXT_PROC.fetch_add(1, Ordering::Relaxed));
    let stdin = match (kind, child.stdin.take()) {
        (Kind::Spawn, Some(pipe)) => StdinState::Open(Arc::new(Mutex::new(pipe))),
        (_, pipe) => {
            child.stdin = pipe; // exec's input goes to the caller below
            StdinState::None
        }
    };
    // The entry owns the `Child`; the caller gets the output pipes (and exec's stdin).
    let pipes = Pipes {
        stdin: child.stdin.take(),
        stdout: child.stdout.take(),
        stderr: child.stderr.take(),
    };
    map.insert(
        key.clone(),
        Entry {
            plugin: plugin.to_string(),
            window: window.to_string(),
            kind,
            child,
            stdin,
        },
    );
    Ok((key, pipes))
}

/// Polls the registered child until it is reaped (entry removed in the same critical
/// section). Past `deadline`, kills the tree once and reports `timed_out`.
fn wait_reaped(reg: &Registry, key: &str, deadline: Option<Instant>) -> (Option<ExitStatus>, bool) {
    let mut timed_out = false;
    loop {
        let mut later = Deferred::default();
        {
            let mut map = lock(reg);
            let Some(entry) = map.get_mut(key) else {
                return (None, timed_out);
            };
            match entry.child.try_wait() {
                Ok(Some(status)) => {
                    map.remove(key);
                    return (Some(status), timed_out);
                }
                Ok(None) => {
                    if !timed_out && deadline.is_some_and(|d| Instant::now() >= d) {
                        timed_out = true;
                        signal(reg, key, entry, &mut later);
                    }
                }
                Err(_) => {
                    map.remove(key);
                    return (None, timed_out);
                }
            }
        }
        later.run();
        std::thread::sleep(POLL);
    }
}

/// Kills, reaps and forgets a registered child whose waiter could not be started, so it
/// does not hold a slot for ever. The kill is sent under the lock while the entry is
/// present; the reap waits outside it on the `Child` it now owns.
fn abandon(reg: &Registry, key: &str) {
    let removed = {
        let mut map = lock(reg);
        #[allow(unused_mut)] // only Windows defers a kill
        let mut later = Deferred::default();
        if let Some(entry) = map.get(key) {
            #[cfg(unix)]
            // SAFETY: our own unreaped child's process group.
            unsafe {
                libc::kill(-(entry.child.id() as libc::pid_t), libc::SIGKILL);
            }
            #[cfg(windows)]
            signal(reg, key, entry, &mut later);
        }
        let removed = map.remove(key);
        drop(map);
        later.run();
        removed
    };
    if let Some(mut entry) = removed {
        let _ = entry.child.kill();
        let _ = entry.child.wait();
    }
}

#[derive(Default)]
struct Capture {
    bytes: Vec<u8>,
    truncated: bool,
}

/// Reads `pipe` to its end, keeping the first `MAX_OUTPUT_BYTES` and draining the rest,
/// so a chatty child never blocks on a full pipe.
fn capture(mut pipe: impl Read, out: &Mutex<Capture>) {
    let mut buf = vec![0u8; CHUNK_BYTES];
    loop {
        match pipe.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let mut cap = out.lock().unwrap_or_else(|e| e.into_inner());
                let room = MAX_OUTPUT_BYTES - cap.bytes.len();
                if n > room {
                    cap.truncated = true;
                }
                let take = n.min(room);
                cap.bytes.extend_from_slice(&buf[..take]);
            }
        }
    }
}

/// Runs a program to its end (or `timeout`), with its output. `window` is the label of the
/// window that asked.
#[allow(clippy::too_many_arguments)]
pub fn exec_with(
    procs: &PluginProcs,
    plugin: &str,
    window: &str,
    own: &Path,
    command: &str,
    args: &[String],
    opts: &RunOpts,
    path: Option<String>,
) -> Result<ExecResult, String> {
    let mut cmd = build_command(command, args, opts, own, path)?;
    cmd.stdin(if opts.stdin.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let timeout = Duration::from_millis(clamp_timeout(opts.timeout_ms));
    let (key, mut pipes) = start(procs, plugin, window, Kind::Exec, cmd, command)?;
    let deadline = Instant::now() + timeout;

    let (done_tx, done_rx) = mpsc::channel::<()>();
    let out = Arc::new(Mutex::new(Capture::default()));
    let err = Arc::new(Mutex::new(Capture::default()));
    let mut readers = 0;
    if let Some(pipe) = pipes.stdout.take() {
        let (out, tx) = (out.clone(), done_tx.clone());
        std::thread::spawn(move || {
            capture(pipe, &out);
            let _ = tx.send(());
        });
        readers += 1;
    }
    if let Some(pipe) = pipes.stderr.take() {
        let (err, tx) = (err.clone(), done_tx.clone());
        std::thread::spawn(move || {
            capture(pipe, &err);
            let _ = tx.send(());
        });
        readers += 1;
    }
    drop(done_tx);
    // Written on its own thread: a child that does not read its input must not stop the
    // readers or the timeout. Closed when written, so the child sees end of input.
    if let (Some(mut pipe), Some(text)) = (pipes.stdin.take(), opts.stdin.clone()) {
        std::thread::spawn(move || {
            let _ = pipe.write_all(text.as_bytes());
        });
    }

    let (status, timed_out) = wait_reaped(&procs.procs, &key, Some(deadline));
    let grace = Instant::now() + READER_GRACE;
    for _ in 0..readers {
        let left = grace.saturating_duration_since(Instant::now());
        if done_rx.recv_timeout(left).is_err() {
            break;
        }
    }
    let take = |c: &Mutex<Capture>| {
        let c = c.lock().unwrap_or_else(|e| e.into_inner());
        (String::from_utf8_lossy(&c.bytes).into_owned(), c.truncated)
    };
    let (stdout, t1) = take(&out);
    let (stderr, t2) = take(&err);
    Ok(ExecResult {
        code: status.and_then(|s| s.code()),
        stdout,
        stderr,
        timed_out,
        truncated: t1 || t2,
    })
}

/// Bytes at the end of `b` that start a UTF-8 character not yet complete. They are held
/// back for the next chunk so a character split by a read is not turned into U+FFFD.
fn incomplete_utf8_tail(b: &[u8]) -> usize {
    for back in 1..=b.len().min(3) {
        let byte = b[b.len() - back];
        if byte & 0xC0 == 0x80 {
            continue; // a continuation byte: keep looking for the lead
        }
        let need = match byte {
            0xF0..=0xFF => 4,
            0xE0..=0xEF => 3,
            0xC0..=0xDF => 2,
            _ => 1,
        };
        return if need > back { back } else { 0 };
    }
    0
}

/// Reads `pipe` and emits each chunk as a `stdout`/`stderr` event, unless the exit has
/// already been reported (`closed`).
fn pump(
    mut pipe: impl Read,
    stream: &str,
    plugin: &str,
    key: &str,
    emit: &Emit,
    closed: &Mutex<bool>,
) {
    // Room for up to 3 held-back bytes, so no event carries more than CHUNK_BYTES.
    let mut buf = vec![0u8; CHUNK_BYTES - 3];
    let mut carry: Vec<u8> = Vec::new();
    let send = |bytes: &[u8]| {
        if bytes.is_empty() {
            return;
        }
        let closed = closed.lock().unwrap_or_else(|e| e.into_inner());
        if !*closed {
            emit(json!({
                "plugin": plugin,
                "proc": key,
                "kind": stream,
                "data": String::from_utf8_lossy(bytes),
            }));
        }
    };
    loop {
        match pipe.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                carry.extend_from_slice(&buf[..n]);
                let keep = incomplete_utf8_tail(&carry);
                let ready = carry.len() - keep;
                send(&carry[..ready]);
                carry.drain(..ready);
            }
        }
    }
    send(&carry);
}

/// Starts a program and returns its process id; output and exit arrive through `emit`.
/// `window` is the label of the window that asked.
#[allow(clippy::too_many_arguments)]
pub fn spawn_with(
    procs: &PluginProcs,
    plugin: &str,
    window: &str,
    own: &Path,
    command: &str,
    args: &[String],
    opts: &RunOpts,
    path: Option<String>,
    emit: Emit,
) -> Result<String, String> {
    let mut cmd = build_command(command, args, opts, own, path)?;
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let (key, mut pipes) = start(procs, plugin, window, Kind::Spawn, cmd, command)?;
    let closed = Arc::new(Mutex::new(false));
    let (done_tx, done_rx) = mpsc::channel::<()>();
    let mut pumps = 0;
    for (pipe, stream) in [
        (
            pipes
                .stdout
                .take()
                .map(|p| Box::new(p) as Box<dyn Read + Send>),
            "stdout",
        ),
        (
            pipes
                .stderr
                .take()
                .map(|p| Box::new(p) as Box<dyn Read + Send>),
            "stderr",
        ),
    ] {
        let Some(pipe) = pipe else { continue };
        let (plugin, key, emit, closed, tx) = (
            plugin.to_string(),
            key.clone(),
            emit.clone(),
            closed.clone(),
            done_tx.clone(),
        );
        std::thread::spawn(move || {
            pump(pipe, stream, &plugin, &key, &emit, &closed);
            let _ = tx.send(());
        });
        pumps += 1;
    }
    drop(done_tx);

    let reg = procs.procs.clone();
    let (plugin, waited) = (plugin.to_string(), key.clone());
    let closed_if_unwatched = closed.clone();
    let watcher = std::thread::Builder::new()
        .name(format!("plugin-{waited}"))
        .spawn(move || {
            let (status, _) = wait_reaped(&reg, &waited, None);
            let grace = Instant::now() + READER_GRACE;
            for _ in 0..pumps {
                let left = grace.saturating_duration_since(Instant::now());
                if done_rx.recv_timeout(left).is_err() {
                    break;
                }
            }
            // Under the same lock the pumps emit under: nothing is sent after the exit.
            let mut closed = closed.lock().unwrap_or_else(|e| e.into_inner());
            *closed = true;
            emit(json!({
                "plugin": plugin,
                "proc": waited,
                "kind": "exit",
                "code": status.and_then(|s| s.code()),
            }));
        });
    if let Err(e) = watcher {
        // The caller never gets this id: the pumps must not emit for it.
        *closed_if_unwatched
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = true;
        abandon(&procs.procs, &key);
        return Err(format!("could not watch {command}: {e}"));
    }
    Ok(key)
}

/// The stdin of `proc`, if it is a running `spawn` of `plugin`. A process of another
/// plugin answers exactly as one that does not exist.
fn stdin_of(
    procs: &PluginProcs,
    plugin: &str,
    proc: &str,
) -> Result<Arc<Mutex<ChildStdin>>, String> {
    let map = lock(&procs.procs);
    match map.get(proc) {
        Some(e) if e.plugin == plugin && e.kind == Kind::Spawn => match &e.stdin {
            StdinState::Open(pipe) => Ok(pipe.clone()),
            StdinState::Closed => Err("stdin is closed".into()),
            StdinState::None => Err(format!("no such process: {proc}")),
        },
        _ => Err(format!("no such process: {proc}")),
    }
}

/// Closes a spawned process's stdin, so a filter (`cat`, `jq`) sees end of input and
/// finishes. Does not block: a write still in flight keeps the pipe until it returns.
pub fn close_stdin(procs: &PluginProcs, plugin: &str, proc: &str) -> Result<(), String> {
    let mut map = lock(&procs.procs);
    match map.get_mut(proc) {
        Some(e) if e.plugin == plugin && e.kind == Kind::Spawn => {
            if let StdinState::Open(_) = e.stdin {
                e.stdin = StdinState::Closed;
            }
            Ok(())
        }
        _ => Err(format!("no such process: {proc}")),
    }
}

/// Writes to a spawned process's stdin (outside the registry lock: a child that does not
/// read must not stall every other process).
pub fn write_proc(procs: &PluginProcs, plugin: &str, proc: &str, data: &str) -> Result<(), String> {
    let stdin = stdin_of(procs, plugin, proc)?;
    let mut pipe = stdin.lock().unwrap_or_else(|e| e.into_inner());
    pipe.write_all(data.as_bytes())
        .and_then(|_| pipe.flush())
        .map_err(|e| format!("could not write to {proc}: {e}"))
}

/// Ends one process of `plugin` and its tree.
pub fn kill_proc(procs: &PluginProcs, plugin: &str, proc: &str) -> Result<(), String> {
    let mut later = Deferred::default();
    let found = {
        let map = lock(&procs.procs);
        match map.get(proc) {
            Some(e) if e.plugin == plugin => {
                signal(&procs.procs, proc, e, &mut later);
                true
            }
            _ => false,
        }
    };
    later.run();
    if found {
        Ok(())
    } else {
        Err(format!("no such process: {proc}"))
    }
}

// ---- commands ----

/// `async fn` + `spawn_blocking`, not `#[tauri::command(async)]`: the latter runs a sync
/// body on a Tokio WORKER thread (one per core), and an exec may wait 10 minutes. A few
/// at once would stall every async command and event in the app.
///
/// The gate runs twice: first, and again once the PATH is resolved, right before the
/// child starts. Resolving the login-shell PATH can take up to 10 s, and a plugin turned
/// off in that window has already had `plugin_kill_all` run, so a child started after it
/// would never be killed.
#[tauri::command]
pub async fn plugin_exec(
    id: String,
    command: String,
    args: Option<Vec<String>>,
    opts: Option<RunOpts>,
    window: tauri::Window,
    store: State<'_, Arc<Store>>,
    procs: State<'_, Arc<PluginProcs>>,
) -> Result<ExecResult, String> {
    let store = store.inner().clone();
    let procs = procs.inner().clone();
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::gate(&id, &store)?;
        let opts = opts.unwrap_or_default();
        let path = child_path(&opts);
        let own = crate::plugin_native::gate(&id, &store)?;
        exec_with(
            &procs,
            &id,
            &label,
            &own,
            &command,
            &args.unwrap_or_default(),
            &opts,
            path,
        )
    })
    .await
    .map_err(|e| format!("exec task failed: {e}"))?
}

/// Off the async workers like `plugin_exec`: resolving the login-shell PATH (first call,
/// or after the cache expires) runs a shell for up to 10 s. Gated twice, as `plugin_exec`
/// is; the frontend also kills a process whose spawn resolves after its plugin stopped.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn plugin_spawn(
    id: String,
    command: String,
    args: Option<Vec<String>>,
    opts: Option<RunOpts>,
    app: tauri::AppHandle,
    window: tauri::Window,
    store: State<'_, Arc<Store>>,
    procs: State<'_, Arc<PluginProcs>>,
) -> Result<String, String> {
    let store = store.inner().clone();
    let procs = procs.inner().clone();
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::gate(&id, &store)?;
        let opts = opts.unwrap_or_default();
        let path = child_path(&opts);
        let own = crate::plugin_native::gate(&id, &store)?;
        let emit: Emit = Arc::new(move |payload| {
            let _ = tauri::Emitter::emit(&app, EVENT, payload);
        });
        spawn_with(
            &procs,
            &id,
            &label,
            &own,
            &command,
            &args.unwrap_or_default(),
            &opts,
            path,
            emit,
        )
    })
    .await
    .map_err(|e| format!("spawn task failed: {e}"))?
}

/// Off the async workers for the same reason as `plugin_exec`: a child that never reads
/// its input blocks the write for as long as it likes.
#[tauri::command]
pub async fn plugin_proc_write(
    id: String,
    proc: String,
    data: String,
    store: State<'_, Arc<Store>>,
    procs: State<'_, Arc<PluginProcs>>,
) -> Result<(), String> {
    let store = store.inner().clone();
    let procs = procs.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::gate(&id, &store)?;
        write_proc(&procs, &id, &proc, &data)
    })
    .await
    .map_err(|e| format!("write task failed: {e}"))?
}

#[tauri::command(async)]
pub fn plugin_proc_close_stdin(
    id: String,
    proc: String,
    store: State<'_, Arc<Store>>,
    procs: State<'_, Arc<PluginProcs>>,
) -> Result<(), String> {
    crate::plugin_native::gate(&id, &store)?;
    close_stdin(&procs, &id, &proc)
}

/// NOT gated, like `plugin_kill_all`: a window stops a plugin precisely when it stopped being
/// runnable (files moved, approval lost, disabled elsewhere), and the gate would refuse the
/// kill and leave the programs running. Ending a process is always safe; the process must
/// still belong to `id` (`kill_proc`). Off the async workers: on Windows a kill runs
/// `taskkill` and waits for it.
#[tauri::command]
pub async fn plugin_proc_kill(
    id: String,
    proc: String,
    procs: State<'_, Arc<PluginProcs>>,
) -> Result<(), String> {
    if !crate::plugins::is_valid_id(&id) {
        return Err("invalid plugin id".into());
    }
    let procs = procs.inner().clone();
    tauri::async_runtime::spawn_blocking(move || kill_proc(&procs, &id, &proc))
        .await
        .map_err(|e| format!("kill task failed: {e}"))?
}

/// Not gated: a plugin that was just turned off must still have its processes ended
/// (the frontend calls this when it stops a plugin). Off the async workers like
/// `plugin_proc_kill`.
#[tauri::command]
pub async fn plugin_kill_all(id: String, procs: State<'_, Arc<PluginProcs>>) -> Result<(), String> {
    if !crate::plugins::is_valid_id(&id) {
        return Err("invalid plugin id".into());
    }
    let procs = procs.inner().clone();
    tauri::async_runtime::spawn_blocking(move || procs.kill_all_for(&id))
        .await
        .map_err(|e| format!("kill task failed: {e}"))
}

/// Not gated, for the reason `plugin_kill_all` is not: ends the processes of `id` that the
/// CALLING window started, when that window stops its copy of the plugin. Other windows
/// run their own copies and keep theirs.
#[tauri::command]
pub async fn plugin_kill_window(
    id: String,
    window: tauri::Window,
    procs: State<'_, Arc<PluginProcs>>,
) -> Result<(), String> {
    if !crate::plugins::is_valid_id(&id) {
        return Err("invalid plugin id".into());
    }
    let procs = procs.inner().clone();
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || procs.kill_for_window(&id, &label))
        .await
        .map_err(|e| format!("kill task failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

    fn serial() -> MutexGuard<'static, ()> {
        ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn own() -> PathBuf {
        std::env::temp_dir()
    }

    #[cfg(unix)]
    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    fn opts_ms(ms: u64) -> RunOpts {
        RunOpts {
            timeout_ms: Some(ms),
            ..Default::default()
        }
    }

    #[cfg(unix)]
    fn eventually(secs: u64, mut ok: impl FnMut() -> bool) -> bool {
        let end = Instant::now() + Duration::from_secs(secs);
        while Instant::now() < end {
            if ok() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        ok()
    }

    #[cfg(unix)]
    type Events = Arc<Mutex<Vec<Value>>>;

    #[cfg(unix)]
    fn recorder() -> (Emit, Events) {
        let events: Events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let emit: Emit = Arc::new(move |v| sink.lock().unwrap().push(v));
        (emit, events)
    }

    #[cfg(unix)]
    fn stream_text(events: &Events, proc: &str, kind: &str) -> String {
        events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e["proc"] == proc && e["kind"] == kind)
            .map(|e| e["data"].as_str().unwrap().to_string())
            .collect()
    }

    #[cfg(unix)]
    fn spawn(
        procs: &PluginProcs,
        plugin: &str,
        cmd: &str,
        a: &[&str],
        emit: Emit,
    ) -> Result<String, String> {
        spawn_in(procs, plugin, "w", cmd, a, emit)
    }

    #[cfg(unix)]
    fn spawn_in(
        procs: &PluginProcs,
        plugin: &str,
        window: &str,
        cmd: &str,
        a: &[&str],
        emit: Emit,
    ) -> Result<String, String> {
        spawn_with(
            procs,
            plugin,
            window,
            &own(),
            cmd,
            &args(a),
            &RunOpts::default(),
            None,
            emit,
        )
    }

    #[test]
    fn clamp_timeout_cases() {
        assert_eq!(clamp_timeout(None), 60_000);
        assert_eq!(clamp_timeout(Some(1)), 100);
        assert_eq!(clamp_timeout(Some(10_000_000)), 600_000);
        assert_eq!(clamp_timeout(Some(5_000)), 5_000);
    }

    #[test]
    fn env_keys() {
        assert!(valid_env_key("FOO"));
        assert!(!valid_env_key(""));
        assert!(!valid_env_key("A=B"));
        assert!(!valid_env_key("A\0"));
    }

    #[cfg(unix)]
    #[test]
    fn path_is_the_last_line_without_job_control_noise() {
        let out = "bash: cannot set terminal process group (1): Inappropriate ioctl\n\
                   bash: no job control in this shell\n\
                   welcome to the box\n\
                   /usr/local/bin:/usr/bin:/bin\n\n";
        assert_eq!(
            path_from_shell_output(out).as_deref(),
            Some("/usr/local/bin:/usr/bin:/bin")
        );
        assert_eq!(path_from_shell_output(""), None);
        assert_eq!(
            path_from_shell_output("bash: no job control in this shell\n"),
            None
        );
    }

    #[test]
    fn a_split_utf8_character_is_held_back() {
        let e_acute = "é".as_bytes(); // 2 bytes
        let euro = "€".as_bytes(); // 3 bytes
        assert_eq!(incomplete_utf8_tail(b"abc"), 0);
        assert_eq!(incomplete_utf8_tail(&[b'a', e_acute[0]]), 1);
        assert_eq!(incomplete_utf8_tail(e_acute), 0);
        assert_eq!(incomplete_utf8_tail(&euro[..2]), 2);
        assert_eq!(incomplete_utf8_tail(euro), 0);
        assert_eq!(incomplete_utf8_tail(&"😀".as_bytes()[..3]), 3);
        assert_eq!(incomplete_utf8_tail(b""), 0);
    }

    #[test]
    fn bad_input_is_refused_before_anything_starts() {
        let procs = PluginProcs::new();
        let r = exec_with(
            &procs,
            "p",
            "w",
            &own(),
            "  ",
            &[],
            &RunOpts::default(),
            None,
        );
        assert_eq!(r.unwrap_err(), "no command given");
        let mut opts = RunOpts::default();
        opts.env.insert("A=B".into(), "x".into());
        let r = exec_with(&procs, "p", "w", &own(), "/bin/echo", &[], &opts, None);
        assert_eq!(r.unwrap_err(), "bad environment variable name: A=B");
        let missing = std::env::temp_dir()
            .join(format!("conduit-no-dir-{}", uuid::Uuid::new_v4()))
            .to_string_lossy()
            .into_owned();
        let opts = RunOpts {
            cwd: Some(missing.clone()),
            ..Default::default()
        };
        let r = exec_with(&procs, "p", "w", &own(), "/bin/echo", &[], &opts, None);
        assert_eq!(r.unwrap_err(), format!("no such folder: {missing}"));
        let opts = RunOpts {
            cwd: Some("relative".into()),
            ..Default::default()
        };
        assert!(exec_with(&procs, "p", "w", &own(), "/bin/echo", &[], &opts, None).is_err());
        assert_eq!(procs.running("p"), 0);
    }

    #[cfg(unix)]
    #[test]
    fn exec_returns_output_and_code() {
        let _one = serial();
        let procs = PluginProcs::new();
        let r = exec_with(
            &procs,
            "p",
            "w",
            &own(),
            "/bin/sh",
            &args(&["-c", "printf out; printf err >&2; exit 3"]),
            &opts_ms(10_000),
            None,
        )
        .unwrap();
        assert_eq!(r.code, Some(3));
        assert_eq!(r.stdout, "out");
        assert_eq!(r.stderr, "err");
        assert!(!r.timed_out);
        assert!(!r.truncated);
        assert_eq!(procs.running("p"), 0);
    }

    #[cfg(unix)]
    #[test]
    fn exec_runs_in_the_plugin_folder_or_the_given_one_with_the_given_env() {
        let _one = serial();
        let procs = PluginProcs::new();
        let dir = std::env::temp_dir().join(format!("conduit-proc-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let real = dir.canonicalize().unwrap();
        let r = exec_with(
            &procs,
            "p",
            "w",
            &dir,
            "/bin/pwd",
            &[],
            &opts_ms(10_000),
            None,
        )
        .unwrap();
        assert_eq!(PathBuf::from(r.stdout.trim()).canonicalize().unwrap(), real);
        let mut opts = opts_ms(10_000);
        opts.cwd = Some(dir.to_string_lossy().into_owned());
        opts.env.insert("CONDUIT_PLUGIN_TEST".into(), "v 1".into());
        opts.env.insert("PATH".into(), "/plugin/path".into());
        let r = exec_with(
            &procs,
            "p",
            "w",
            &own(),
            "/bin/sh",
            &args(&[
                "-c",
                "pwd; printf '%s|%s' \"$CONDUIT_PLUGIN_TEST\" \"$PATH\"",
            ]),
            &opts,
            Some("/resolved/path".into()),
        )
        .unwrap();
        let mut lines = r.stdout.lines();
        assert_eq!(
            PathBuf::from(lines.next().unwrap()).canonicalize().unwrap(),
            real
        );
        // The plugin's own PATH wins over the resolved one.
        assert_eq!(lines.next().unwrap(), "v 1|/plugin/path");
        let r = exec_with(
            &procs,
            "p",
            "w",
            &own(),
            "/bin/sh",
            &args(&["-c", "printf '%s' \"$PATH\""]),
            &opts_ms(10_000),
            Some("/resolved/path:/bin".into()),
        )
        .unwrap();
        assert_eq!(r.stdout, "/resolved/path:/bin");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn exec_passes_stdin_and_args_verbatim() {
        let _one = serial();
        let procs = PluginProcs::new();
        let mut opts = opts_ms(10_000);
        opts.stdin = Some("a b\n".into());
        let r = exec_with(&procs, "p", "w", &own(), "/bin/cat", &[], &opts, None).unwrap();
        assert_eq!(r.stdout, "a b\n");
        assert_eq!(r.code, Some(0));
        let r = exec_with(
            &procs,
            "p",
            "w",
            &own(),
            "/bin/echo",
            &args(&["$HOME", "; rm -rf /"]),
            &opts_ms(10_000),
            None,
        )
        .unwrap();
        assert_eq!(r.stdout, "$HOME ; rm -rf /\n");
    }

    #[cfg(unix)]
    #[test]
    fn exec_times_out_and_kills_the_tree() {
        let _one = serial();
        let procs = PluginProcs::new();
        let started = Instant::now();
        let r = exec_with(
            &procs,
            "p",
            "w",
            &own(),
            "/bin/sh",
            &args(&["-c", "sleep 30 & echo $!; sleep 30"]),
            &opts_ms(300),
            None,
        )
        .unwrap();
        assert!(r.timed_out);
        assert_eq!(r.code, None, "killed by a signal");
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "{:?}",
            started.elapsed()
        );
        assert_eq!(procs.running("p"), 0);
        let bg: libc::pid_t = r.stdout.trim().parse().expect("the background pid");
        // SAFETY: kill(pid, 0) only asks whether the pid exists.
        let gone = eventually(5, || unsafe { libc::kill(bg, 0) } != 0);
        assert!(gone, "the background sleep {bg} outlived the timeout");
    }

    #[cfg(unix)]
    #[test]
    fn exec_caps_output_without_blocking() {
        let _one = serial();
        let procs = PluginProcs::new();
        let r = exec_with(
            &procs,
            "p",
            "w",
            &own(),
            "/bin/sh",
            &args(&[
                "-c",
                "head -c 6000000 /dev/zero; head -c 6000000 /dev/zero >&2",
            ]),
            &opts_ms(20_000),
            None,
        )
        .unwrap();
        assert!(r.truncated);
        assert!(!r.timed_out);
        assert_eq!(r.code, Some(0));
        assert_eq!(r.stdout.len(), MAX_OUTPUT_BYTES);
        assert_eq!(r.stderr.len(), MAX_OUTPUT_BYTES);
    }

    #[test]
    fn exec_of_a_missing_program_is_an_error() {
        let _one = serial();
        let procs = PluginProcs::new();
        let missing =
            std::env::temp_dir().join(format!("conduit-no-such-{}", uuid::Uuid::new_v4()));
        let missing = missing.to_string_lossy().into_owned();
        let err = exec_with(
            &procs,
            "p",
            "w",
            &own(),
            &missing,
            &[],
            &opts_ms(1_000),
            None,
        )
        .unwrap_err();
        assert!(err.contains("could not start"), "{err}");
        assert!(err.contains(&missing), "{err}");
        assert_eq!(procs.running("p"), 0);
    }

    #[cfg(unix)]
    #[test]
    fn spawn_streams_then_reports_exit_and_frees_the_slot() {
        let _one = serial();
        let procs = PluginProcs::new();
        let (emit, events) = recorder();
        let id = spawn(
            &procs,
            "p",
            "/bin/sh",
            &["-c", "echo one; echo two >&2; echo three"],
            emit,
        )
        .unwrap();
        assert!(
            id.starts_with('p') && id[1..].parse::<u64>().is_ok(),
            "{id}"
        );
        assert!(eventually(5, || events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e["kind"] == "exit")));
        assert_eq!(stream_text(&events, &id, "stdout"), "one\nthree\n");
        assert_eq!(stream_text(&events, &id, "stderr"), "two\n");
        let all = events.lock().unwrap().clone();
        let last = all.last().unwrap();
        assert_eq!(last["kind"], "exit");
        assert_eq!(last["code"], 0);
        assert_eq!(last["plugin"], "p");
        assert_eq!(last["proc"], id.as_str());
        assert_eq!(all.iter().filter(|e| e["kind"] == "exit").count(), 1);
        assert_eq!(procs.running("p"), 0);
        // A second spawn gets a new id.
        let (emit, _) = recorder();
        let next = spawn(&procs, "p", "/bin/echo", &[], emit).unwrap();
        assert_ne!(next, id);
        assert!(eventually(5, || procs.running("p") == 0));
    }

    /// The kill path takes no `Store`, so it cannot consult the gate: a plugin that lost its
    /// approval can still have its process ended, and a foreign process is still refused.
    #[cfg(unix)]
    #[test]
    fn kill_proc_needs_no_gate_and_refuses_a_foreign_process() {
        let _one = serial();
        let procs = PluginProcs::new();
        let (emit, _events) = recorder();
        let id = spawn(&procs, "p", "/bin/sleep", &["30"], emit).unwrap();
        assert!(kill_proc(&procs, "q", &id).is_err());
        assert_eq!(procs.running("p"), 1);
        kill_proc(&procs, "p", &id).unwrap();
        assert!(eventually(5, || procs.running("p") == 0));
    }

    #[cfg(unix)]
    #[test]
    fn the_ninth_spawn_is_refused_and_kill_all_for_clears_them() {
        let _one = serial();
        let procs = PluginProcs::new();
        let (emit, events) = recorder();
        for _ in 0..MAX_RUNNING_PER_PLUGIN {
            spawn(&procs, "p", "/bin/sleep", &["30"], emit.clone()).unwrap();
        }
        assert_eq!(procs.running("p"), 8);
        let err = spawn(&procs, "p", "/bin/sleep", &["30"], emit.clone()).unwrap_err();
        assert!(err.contains("too many"), "{err}");
        assert_eq!(err, "too many running processes (8)");
        let other = spawn(&procs, "q", "/bin/sleep", &["30"], emit.clone()).unwrap();
        procs.kill_all_for("p");
        assert!(eventually(5, || procs.running("p") == 0));
        assert!(eventually(5, || events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e["kind"] == "exit" && e["plugin"] == "p")
            .count()
            == 8));
        assert_eq!(procs.running("q"), 1, "another plugin's process survives");
        // And a foreign kill is refused.
        assert!(kill_proc(&procs, "p", &other).is_err());
        assert_eq!(procs.running("q"), 1);
        kill_proc(&procs, "q", &other).unwrap();
        assert!(eventually(5, || procs.running("q") == 0));
    }

    #[cfg(unix)]
    #[test]
    fn kill_all_ends_every_plugin_and_a_spawned_tree() {
        let _one = serial();
        let procs = PluginProcs::new();
        let (emit, events) = recorder();
        let a = spawn(
            &procs,
            "p",
            "/bin/sh",
            &["-c", "sleep 30 & echo $!; wait"],
            emit.clone(),
        )
        .unwrap();
        spawn(&procs, "q", "/bin/sleep", &["30"], emit).unwrap();
        assert!(eventually(5, || !stream_text(&events, &a, "stdout").is_empty()));
        let bg: libc::pid_t = stream_text(&events, &a, "stdout").trim().parse().unwrap();
        procs.kill_all();
        assert!(eventually(5, || procs.running("p") + procs.running("q") == 0));
        // SAFETY: kill(pid, 0) only asks whether the pid exists.
        assert!(eventually(5, || unsafe { libc::kill(bg, 0) } != 0));
    }

    #[cfg(unix)]
    #[test]
    fn write_reaches_stdin_and_a_foreign_proc_is_refused() {
        let _one = serial();
        let procs = PluginProcs::new();
        let (emit, events) = recorder();
        let id = spawn(&procs, "p", "/bin/cat", &[], emit).unwrap();
        write_proc(&procs, "p", &id, "hi\n").unwrap();
        assert!(eventually(5, || stream_text(&events, &id, "stdout") == "hi\n"));
        let err = write_proc(&procs, "q", &id, "x\n").unwrap_err();
        assert_eq!(err, format!("no such process: {id}"));
        assert_eq!(
            write_proc(&procs, "p", "p999999", "x").unwrap_err(),
            "no such process: p999999"
        );
        kill_proc(&procs, "p", &id).unwrap();
        assert!(eventually(5, || procs.running("p") == 0));
        assert!(write_proc(&procs, "p", &id, "x").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_path_is_cached_briefly_and_a_good_one_for_five_minutes() {
        assert!(path_cache_fresh(Duration::from_secs(29), false));
        assert!(!path_cache_fresh(Duration::from_secs(31), false));
        assert!(path_cache_fresh(Duration::from_secs(299), true));
        assert!(!path_cache_fresh(Duration::from_secs(301), true));
        let good = || Some("/good".to_string());
        // A failed refresh keeps the last good PATH, marked as a failed attempt (30 s).
        assert_eq!(path_cache_store(good(), None), (good(), false));
        // None is cached only when there never was a good value.
        assert_eq!(path_cache_store(None, None), (None, false));
        assert_eq!(
            path_cache_store(good(), Some("/new".into())),
            (Some("/new".to_string()), true)
        );
    }

    #[cfg(unix)]
    #[test]
    fn exec_counts_against_the_same_limit_as_spawn() {
        let _one = serial();
        let procs = Arc::new(PluginProcs::new());
        let mut runs = Vec::new();
        for _ in 0..MAX_RUNNING_PER_PLUGIN {
            let procs = procs.clone();
            runs.push(std::thread::spawn(move || {
                exec_with(
                    &procs,
                    "p",
                    "w",
                    &own(),
                    "/bin/sleep",
                    &args(&["30"]),
                    &opts_ms(10_000),
                    None,
                )
            }));
        }
        assert!(eventually(5, || procs.running("p") == MAX_RUNNING_PER_PLUGIN));
        let err = exec_with(
            &procs,
            "p",
            "w",
            &own(),
            "/bin/sleep",
            &args(&["30"]),
            &opts_ms(10_000),
            None,
        )
        .unwrap_err();
        assert_eq!(err, "too many running processes (8)");
        let (emit, _) = recorder();
        let err = spawn(&procs, "p", "/bin/sleep", &["30"], emit).unwrap_err();
        assert_eq!(err, "too many running processes (8)");
        procs.kill_all_for("p");
        for run in runs {
            let r = run.join().unwrap().unwrap();
            assert_eq!(r.code, None, "ended by our signal, not by itself");
            assert!(!r.timed_out);
        }
        assert_eq!(procs.running("p"), 0);
        let r = exec_with(
            &procs,
            "p",
            "w",
            &own(),
            "/bin/echo",
            &args(&["again"]),
            &opts_ms(10_000),
            None,
        )
        .unwrap();
        assert_eq!(r.stdout, "again\n");
    }

    #[cfg(unix)]
    #[test]
    fn closing_stdin_lets_a_filter_finish() {
        let _one = serial();
        let procs = PluginProcs::new();
        let (emit, events) = recorder();
        let id = spawn(&procs, "p", "/bin/cat", &[], emit).unwrap();
        write_proc(&procs, "p", &id, "hi\n").unwrap();
        assert_eq!(
            close_stdin(&procs, "q", &id).unwrap_err(),
            format!("no such process: {id}")
        );
        close_stdin(&procs, "p", &id).unwrap();
        assert_eq!(
            write_proc(&procs, "p", &id, "x").unwrap_err(),
            "stdin is closed"
        );
        assert!(eventually(5, || events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e["kind"] == "exit")));
        assert_eq!(stream_text(&events, &id, "stdout"), "hi\n");
        let last = events.lock().unwrap().last().unwrap().clone();
        assert_eq!(last["kind"], "exit");
        assert_eq!(last["code"], 0);
        assert_eq!(procs.running("p"), 0);
    }

    #[cfg(unix)]
    #[test]
    fn an_abandoned_child_is_killed_reaped_and_frees_its_slot() {
        let _one = serial();
        let procs = PluginProcs::new();
        let mut cmd = build_command(
            "/bin/sleep",
            &args(&["30"]),
            &RunOpts::default(),
            &own(),
            None,
        )
        .unwrap();
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let (key, _pipes) = start(&procs, "p", "w", Kind::Spawn, cmd, "/bin/sleep").unwrap();
        let pid = lock(&procs.procs)[&key].child.id() as libc::pid_t;
        assert_eq!(procs.running("p"), 1);
        abandon(&procs.procs, &key);
        assert_eq!(procs.running("p"), 0);
        // Reaped by `abandon` itself, so the pid is gone at once (no zombie left).
        // SAFETY: kill(pid, 0) only asks whether the pid exists.
        assert_ne!(unsafe { libc::kill(pid, 0) }, 0);
    }

    /// How many processes `plugin` has running that `window` started.
    #[cfg(unix)]
    fn running_in(procs: &PluginProcs, plugin: &str, window: &str) -> usize {
        lock(&procs.procs)
            .values()
            .filter(|e| e.plugin == plugin && e.window == window)
            .count()
    }

    /// An exec of `/bin/sleep 30` for `plugin` in `window`, on its own thread.
    #[cfg(unix)]
    fn exec_sleep_in(
        procs: &Arc<PluginProcs>,
        plugin: &'static str,
        window: &'static str,
    ) -> std::thread::JoinHandle<Result<ExecResult, String>> {
        let procs = procs.clone();
        std::thread::spawn(move || {
            exec_with(
                &procs,
                plugin,
                window,
                &own(),
                "/bin/sleep",
                &args(&["30"]),
                &opts_ms(60_000),
                None,
            )
        })
    }

    #[cfg(unix)]
    #[test]
    fn processes_are_owned_per_window() {
        let _one = serial();
        let procs = Arc::new(PluginProcs::new());
        let (emit, _events) = recorder();
        // Plugin p in windows a and b, one exec and one spawn each; plugin q in b too.
        let exec_a = exec_sleep_in(&procs, "p", "a");
        let exec_b = exec_sleep_in(&procs, "p", "b");
        let exec_qb = exec_sleep_in(&procs, "q", "b");
        spawn_in(&procs, "p", "a", "/bin/sleep", &["30"], emit.clone()).unwrap();
        spawn_in(&procs, "p", "b", "/bin/sleep", &["30"], emit.clone()).unwrap();
        spawn_in(&procs, "q", "b", "/bin/sleep", &["30"], emit.clone()).unwrap();
        assert!(eventually(5, || procs.running("p") == 4 && procs.running("q") == 2));

        // One window stopping its copy of p ends only that window's p processes.
        procs.kill_for_window("p", "a");
        assert!(eventually(5, || running_in(&procs, "p", "a") == 0));
        assert_eq!(
            exec_a.join().unwrap().unwrap().code,
            None,
            "ended by our signal"
        );
        assert_eq!(running_in(&procs, "p", "b"), 2, "window b's p survives");
        assert_eq!(procs.running("q"), 2, "another plugin survives");

        // A window going away ends every plugin's processes it started.
        procs.kill_window("b");
        assert!(eventually(5, || procs.running("p") + procs.running("q") == 0));
        assert_eq!(exec_b.join().unwrap().unwrap().code, None);
        assert_eq!(exec_qb.join().unwrap().unwrap().code, None);

        // And the app-wide kill for a plugin still ends it in every window.
        let exec_a = exec_sleep_in(&procs, "p", "a");
        spawn_in(&procs, "p", "a", "/bin/sleep", &["30"], emit.clone()).unwrap();
        spawn_in(&procs, "p", "b", "/bin/sleep", &["30"], emit.clone()).unwrap();
        let exec_b = exec_sleep_in(&procs, "p", "b");
        assert!(eventually(5, || procs.running("p") == 4));
        procs.kill_all_for("p");
        assert!(eventually(5, || procs.running("p") == 0));
        assert_eq!(exec_a.join().unwrap().unwrap().code, None);
        assert_eq!(exec_b.join().unwrap().unwrap().code, None);
    }

    /// The quit paths' kill: a program that ignores TERM is still gone at once, without
    /// waiting for the grace thread (which would die with the app).
    #[cfg(unix)]
    #[test]
    fn kill_all_now_ends_a_program_that_ignores_term() {
        let _one = serial();
        let procs = PluginProcs::new();
        let (emit, events) = recorder();
        let id = spawn(
            &procs,
            "p",
            "/bin/sh",
            &["-c", "trap '' TERM; echo ready; sleep 30"],
            emit,
        )
        .unwrap();
        assert!(eventually(5, || stream_text(&events, &id, "stdout") == "ready\n"));
        let pid = lock(&procs.procs)[&id].child.id() as libc::pid_t;
        let started = Instant::now();
        procs.kill_all_now();
        assert!(eventually(5, || procs.running("p") == 0));
        // SAFETY: kill(pid, 0) only asks whether the pid exists.
        assert!(eventually(5, || unsafe { libc::kill(pid, 0) } != 0));
        assert!(
            started.elapsed() < KILL_GRACE,
            "gone at once, not after the grace: {:?}",
            started.elapsed()
        );
    }
}
