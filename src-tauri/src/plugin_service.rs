//! A plugin's background program (stage 5, part B). An approved app plugin may name ONE
//! `service` in its manifest; Conduit (Rust, not a window) keeps it running for exactly as
//! long as the plugin passes `plugin_app::may_run` and the launch is not a no-plugins one.
//!
//! Shape: a registry `id -> Service` (`Services`), one supervisor thread per service. The
//! supervisor owns the run loop: start, read stdout into lines (to the sink and the
//! `Recent` ring), keep stderr's tail, wait for the exit, back off, start again. Per run it
//! also has a stdout reader, a stderr reader and a stdin writer thread; all three are
//! joined (or, past a short grace, detached) before the next start, so a service that
//! restarts every second for a day grows no threads and no descriptors.
//!
//! Locks. `Services::sync_lock` serializes `sync`/`restart`/`stop`, so two of them (the
//! 30 s timer, a command, startup) can never both start one service. `Services::entries`
//! is only ever held to read or change the map. Each service has ONE mutex (`Shared::ctl`)
//! holding its stop flag, its child, its stdin queue and what it shows (status, recent
//! lines, stderr tail); it is held only for short reads and writes, never while spawning,
//! waiting on a child, reading a pipe, writing stdin, sleeping a backoff or emitting.
//! Order, when both are taken: `entries`, then `ctl`.
//!
//! Pid reuse: the child is reaped ONLY under `ctl`, in the same critical section that takes
//! it out of the slot, and every signal is sent under `ctl` to a child still in the slot.
//! On unix the exit is first PEEKED (`waitid(WNOWAIT)`) and the rest of the process group
//! killed while the dead leader still holds its pid, then reaped; so a service's own
//! children never outlive it, and a signal never reaches a recycled pid. On Windows the
//! process tree is ended with `taskkill /T /F` after `ctl` is released (`jobs::kill_tree`,
//! as `plugin_proc` does), which leaves the same millisecond window `plugin_proc` accepts.
//!
//! Conduit's death: the service's stdin is a pipe whose write end only Conduit holds (std
//! pipes are close-on-exec, and `close_inherited_fds` runs before every exec), so a
//! well-behaved service exits on end of input. Nothing relies on that: every quit path calls
//! `stop_all_now`, which SIGKILLs each group.
//!
//! Nothing here logs a line, stderr, an argument or an environment value: `diag` lines carry
//! the plugin id and a state.

use crate::plugins::{is_app_runtime, is_valid_id, parse_manifest, read_bundle, PluginRecord};
use crate::store::Store;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};

pub use crate::plugins::ServiceSpec;

pub const EVENT: &str = "plugin-service";
pub const MAX_LINE_BYTES: usize = 1024 * 1024;
pub const RECENT_LINES: usize = 200;
pub const RECENT_BYTES: usize = 256 * 1024;
pub const STDERR_TAIL_BYTES: usize = 64 * 1024;
pub const BACKOFF_START_MS: u64 = 1_000;
pub const BACKOFF_MAX_MS: u64 = 60_000;
pub const STABLE_RUN_MS: u64 = 60_000;
pub const FAIL_EXITS: usize = 5;
pub const FAIL_WINDOW_MS: u64 = 300_000;
pub const STOP_GRACE_MS: u64 = 3_000;
pub const RECHECK_SECS: u64 = 30;
/// Lines `send` may have waiting for a service that has not read them yet. Over either
/// bound `send` fails with `NOT_READING`, so a service that never reads its stdin cannot
/// hang the caller or grow Conduit's memory (256 lines of at most 1 MiB would be 256 MiB;
/// the byte bound keeps it at 8 MiB).
pub const MAX_QUEUED_LINES: usize = 256;
pub const MAX_QUEUED_BYTES: usize = 8 * 1024 * 1024;

const NOT_RUNNING: &str = "The service is not running.";
const NOT_READING: &str = "The service is not reading.";
const NO_SERVICE: &str = "This plugin has no service.";
/// How often the supervisor looks at its child.
const POLL: Duration = Duration::from_millis(50);
/// How long a run's reader and writer threads get to finish once the child is gone. A
/// grandchild that left the process group can hold a pipe open for ever; past this the
/// thread is detached (it ends when that pipe closes).
const READER_GRACE: Duration = Duration::from_secs(2);
const CHUNK_BYTES: usize = 64 * 1024;

/// The supervisor's timings. `Default` is the constants above; tests pass short ones.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Timings {
    pub backoff_start_ms: u64,
    pub backoff_max_ms: u64,
    pub stable_run_ms: u64,
    pub fail_exits: usize,
    pub fail_window_ms: u64,
    pub stop_grace_ms: u64,
}

impl Default for Timings {
    fn default() -> Self {
        Timings {
            backoff_start_ms: BACKOFF_START_MS,
            backoff_max_ms: BACKOFF_MAX_MS,
            stable_run_ms: STABLE_RUN_MS,
            fail_exits: FAIL_EXITS,
            fail_window_ms: FAIL_WINDOW_MS,
            stop_grace_ms: STOP_GRACE_MS,
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// off | starting | running | backoff | failed
    pub state: String,
    pub pid: Option<u32>,
    pub restarts: u32,
    /// When `state` last changed, ms since the Unix epoch.
    pub since_ms: u64,
    pub last_exit: Option<String>,
    pub dropped_lines: u64,
}

impl Status {
    fn off() -> Self {
        Status {
            state: "off".into(),
            pid: None,
            restarts: 0,
            since_ms: epoch_ms(),
            last_exit: None,
            dropped_lines: 0,
        }
    }
}

fn epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ---- pure parts ----

fn backoff_with(n: u32, start: u64, max: u64) -> u64 {
    let shift = n.max(1) - 1;
    let factor = if shift >= 63 { u64::MAX } else { 1u64 << shift };
    start.saturating_mul(factor).min(max)
}

/// PURE. The delay before restart number `n` (1-based) of a run of quick exits.
pub fn backoff_ms(n: u32) -> u64 {
    backoff_with(n, BACKOFF_START_MS, BACKOFF_MAX_MS)
}

fn is_failed_with(exits: &[u64], now: u64, fail_exits: usize, window: u64) -> bool {
    exits
        .iter()
        .filter(|&&t| t <= now && now - t <= window)
        .count()
        >= fail_exits
}

/// PURE. Whether these exit times (ms, ascending) mean "failed" at `now`.
pub fn is_failed(exits: &[u64], now: u64) -> bool {
    is_failed_with(exits, now, FAIL_EXITS, FAIL_WINDOW_MS)
}

/// PURE. Splits a byte stream into lines; holds a partial line; a line over the limit is
/// dropped whole and counted; invalid UTF-8 is replaced lossily; a trailing `\r` is
/// trimmed. Never holds more than `max + 1` bytes.
pub struct LineSplitter {
    max: usize,
    buf: Vec<u8>,
    /// Inside a line already over the limit: skip to its newline.
    skipping: bool,
    dropped: u64,
}

impl LineSplitter {
    pub fn new(max: usize) -> Self {
        LineSplitter {
            max,
            buf: Vec::new(),
            skipping: false,
            dropped: 0,
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        let mut out = Vec::new();
        let mut rest = bytes;
        while !rest.is_empty() {
            let (part, ended) = match rest.iter().position(|&b| b == b'\n') {
                Some(i) => (&rest[..i], Some(i + 1)),
                None => (rest, None),
            };
            if !self.skipping {
                // Room for the limit plus a `\r` that the end of the line will trim.
                if self.buf.len() + part.len() > self.max + 1 {
                    self.buf.clear();
                    self.skipping = true;
                    self.dropped += 1;
                } else {
                    self.buf.extend_from_slice(part);
                }
            }
            match ended {
                Some(next) => {
                    if !self.skipping {
                        if self.buf.last() == Some(&b'\r') {
                            self.buf.pop();
                        }
                        if self.buf.len() > self.max {
                            self.dropped += 1;
                        } else {
                            out.push(String::from_utf8_lossy(&self.buf).into_owned());
                        }
                    }
                    self.buf.clear();
                    self.skipping = false;
                    rest = &rest[next..];
                }
                None => rest = &[],
            }
        }
        out
    }

    pub fn dropped(&self) -> u64 {
        self.dropped
    }
}

/// PURE. Keeps the newest lines within both limits (a contiguous suffix of the stream: a
/// line larger than the byte limit leaves the ring empty rather than leaving a gap).
pub struct Recent {
    max_lines: usize,
    max_bytes: usize,
    lines: VecDeque<String>,
    bytes: usize,
}

impl Recent {
    pub fn new(lines: usize, bytes: usize) -> Self {
        Recent {
            max_lines: lines,
            max_bytes: bytes,
            lines: VecDeque::new(),
            bytes: 0,
        }
    }

    pub fn push(&mut self, line: String) {
        if line.len() > self.max_bytes || self.max_lines == 0 {
            self.lines.clear();
            self.bytes = 0;
            return;
        }
        self.bytes += line.len();
        self.lines.push_back(line);
        while self.lines.len() > self.max_lines || self.bytes > self.max_bytes {
            if let Some(old) = self.lines.pop_front() {
                self.bytes -= old.len();
            }
        }
    }

    pub fn all(&self) -> Vec<String> {
        self.lines.iter().cloned().collect()
    }
}

/// PURE. Keeps the last `max` bytes, cut on a UTF-8 boundary.
pub struct Tail {
    max: usize,
    bytes: Vec<u8>,
}

impl Tail {
    pub fn new(max: usize) -> Self {
        Tail {
            max,
            bytes: Vec::new(),
        }
    }

    pub fn push(&mut self, more: &[u8]) {
        let more = if more.len() > self.max {
            &more[more.len() - self.max..]
        } else {
            more
        };
        self.bytes.extend_from_slice(more);
        if self.bytes.len() > self.max {
            let cut = self.bytes.len() - self.max;
            self.bytes.drain(..cut);
        }
        // Never start inside a character.
        let lead = self
            .bytes
            .iter()
            .take(3)
            .take_while(|&&b| b & 0xC0 == 0x80)
            .count();
        self.bytes.drain(..lead);
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }
}

/// What should run: one entry per plugin that passes may_run and declares a service.
#[derive(Clone, Debug, PartialEq)]
pub struct Wanted {
    pub id: String,
    pub hash: String,
    pub dir: PathBuf,
    pub spec: ServiceSpec,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Plan {
    pub start: Vec<String>,
    pub stop: Vec<String>,
    pub restart: Vec<String>,
}

/// PURE. start / stop / restart decisions from what runs (id -> hash) and what is wanted.
pub fn plan(running: &BTreeMap<String, String>, wanted: &[Wanted]) -> Plan {
    let mut p = Plan::default();
    for w in wanted {
        match running.get(&w.id) {
            None => p.start.push(w.id.clone()),
            Some(h) if *h != w.hash => p.restart.push(w.id.clone()),
            Some(_) => {}
        }
    }
    for id in running.keys() {
        if !wanted.iter().any(|w| &w.id == id) {
            p.stop.push(id.clone());
        }
    }
    p
}

// ---- the registry ----

pub type Emit = Arc<dyn Fn(Value) + Send + Sync>;
/// Asked before every (re)start with the plugin id and the hash the service was started
/// for; `false` means "do not run it" (files edited since, approval gone).
pub type StillWanted = Arc<dyn Fn(&str, &str) -> bool + Send + Sync>;
type PathFn = Arc<dyn Fn() -> Option<String> + Send + Sync>;

/// Everything one service's threads share. One mutex: see the module note.
struct Shared {
    id: String,
    ctl: Mutex<Ctl>,
    cv: Condvar,
}

struct Ctl {
    stop: bool,
    /// Reaped only under this lock (module note).
    child: Option<Child>,
    /// Bumped when a run ends; a writer from an older run exits.
    run: u64,
    queue: VecDeque<String>,
    queued_bytes: usize,
    status: Status,
    recent: Recent,
    tail: Tail,
    exits: Vec<u64>,
    /// The supervisor thread has returned (or is about to).
    finished: bool,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Ctl> {
        self.ctl.lock().unwrap_or_else(|e| e.into_inner())
    }
}

struct Service {
    wanted: Wanted,
    shared: Arc<Shared>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

pub struct Services {
    emit: Emit,
    timings: Timings,
    still_wanted: StillWanted,
    path: PathFn,
    entries: Mutex<HashMap<String, Arc<Service>>>,
    sync_lock: Mutex<()>,
    /// Set by `stop_all_now`: nothing starts again in this run.
    closed: AtomicBool,
    base: Instant,
}

fn default_path() -> PathFn {
    #[cfg(unix)]
    {
        Arc::new(crate::plugin_proc::user_path)
    }
    #[cfg(windows)]
    {
        Arc::new(|| -> Option<String> { None })
    }
}

impl Services {
    pub fn new(emit: Emit) -> Self {
        Self::with_timings(emit, Timings::default())
    }

    pub fn with_timings(emit: Emit, timings: Timings) -> Self {
        Services {
            emit,
            timings,
            still_wanted: Arc::new(|_, _| true),
            path: default_path(),
            entries: Mutex::new(HashMap::new()),
            sync_lock: Mutex::new(()),
            closed: AtomicBool::new(false),
            base: Instant::now(),
        }
    }

    /// The re-check asked before every (re)start (in the app: `still_runnable`).
    pub fn with_still_wanted(mut self, f: StillWanted) -> Self {
        self.still_wanted = f;
        self
    }

    fn entries(&self) -> MutexGuard<'_, HashMap<String, Arc<Service>>> {
        self.entries.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn get(&self, id: &str) -> Option<Arc<Service>> {
        self.entries().get(id).cloned()
    }

    /// Whether any service is registered (running, backing off or failed).
    pub fn has_any(&self) -> bool {
        !self.entries().is_empty()
    }

    pub fn sync(&self, wanted: Vec<Wanted>) {
        self.sync_from(|| wanted)
    }

    /// `sync`, with the wanted list computed under the sync lock, so the last sync to run
    /// applies the newest state of the store and the disk.
    pub fn sync_from(&self, wanted: impl FnOnce() -> Vec<Wanted>) {
        let _g = self.sync_lock.lock().unwrap_or_else(|e| e.into_inner());
        if self.closed.load(Ordering::SeqCst) {
            return;
        }
        let wanted = wanted();
        let running: BTreeMap<String, String> = self
            .entries()
            .iter()
            .map(|(id, s)| (id.clone(), s.wanted.hash.clone()))
            .collect();
        let p = plan(&running, &wanted);
        for id in p.stop.iter().chain(p.restart.iter()) {
            let removed = self.entries().remove(id);
            if let Some(svc) = removed {
                self.stop_service(&svc);
            }
        }
        for id in p.start.iter().chain(p.restart.iter()) {
            if let Some(w) = wanted.iter().find(|w| &w.id == id) {
                self.start_service(w.clone());
            }
        }
    }

    /// Stops one plugin's service and forgets it (before its folder is removed).
    pub fn stop(&self, id: &str) {
        let _g = self.sync_lock.lock().unwrap_or_else(|e| e.into_inner());
        let removed = self.entries().remove(id);
        if let Some(svc) = removed {
            self.stop_service(&svc);
        }
    }

    pub fn status(&self, id: &str) -> Status {
        match self.get(id) {
            Some(svc) => svc.shared.lock().status.clone(),
            None => Status::off(),
        }
    }

    pub fn recent(&self, id: &str) -> Vec<String> {
        self.get(id)
            .map(|s| s.shared.lock().recent.all())
            .unwrap_or_default()
    }

    pub fn log(&self, id: &str) -> String {
        self.get(id)
            .map(|s| s.shared.lock().tail.text())
            .unwrap_or_default()
    }

    /// Queues `line` for the service's stdin; the supervisor's writer sends it with `\n`.
    pub fn send(&self, id: &str, line: &str) -> Result<(), String> {
        if line.contains('\n') || line.contains('\r') {
            return Err("a line sent to a service cannot contain a newline".into());
        }
        if line.len() > MAX_LINE_BYTES {
            return Err(format!(
                "a line sent to a service is at most {MAX_LINE_BYTES} bytes"
            ));
        }
        let svc = self.get(id).ok_or(NOT_RUNNING)?;
        let mut c = svc.shared.lock();
        if c.stop || c.child.is_none() {
            return Err(NOT_RUNNING.into());
        }
        if c.queue.len() >= MAX_QUEUED_LINES || c.queued_bytes + line.len() > MAX_QUEUED_BYTES {
            return Err(NOT_READING.into());
        }
        c.queued_bytes += line.len();
        c.queue.push_back(line.to_string());
        drop(c);
        svc.shared.cv.notify_all();
        Ok(())
    }

    /// Stops the service and starts it again at once, from a clean slate (clears
    /// `failed`, the restart count and the backoff).
    pub fn restart(&self, id: &str) -> Result<(), String> {
        let _g = self.sync_lock.lock().unwrap_or_else(|e| e.into_inner());
        if self.closed.load(Ordering::SeqCst) {
            return Err(NOT_RUNNING.into());
        }
        let removed = self.entries().remove(id);
        let svc = removed.ok_or(NO_SERVICE)?;
        self.stop_service(&svc);
        self.start_service(svc.wanted.clone());
        Ok(())
    }

    /// SIGKILLs every service's group at once, for the quit paths and before an update.
    /// Returns without waiting; nothing is started again in this run.
    pub fn stop_all_now(&self) {
        self.closed.store(true, Ordering::SeqCst);
        let all: Vec<Arc<Service>> = self.entries().values().cloned().collect();
        #[cfg(windows)]
        let mut pids = Vec::new();
        for svc in &all {
            let mut c = svc.shared.lock();
            c.stop = true;
            if let Some(child) = &c.child {
                #[cfg(unix)]
                kill_group(child, libc::SIGKILL);
                #[cfg(windows)]
                pids.push(child.id());
            }
            drop(c);
            svc.shared.cv.notify_all();
        }
        #[cfg(windows)]
        for pid in pids {
            crate::jobs::kill_tree(pid);
        }
    }

    fn start_service(&self, wanted: Wanted) {
        let shared = Arc::new(Shared {
            id: wanted.id.clone(),
            ctl: Mutex::new(Ctl {
                stop: false,
                child: None,
                run: 0,
                queue: VecDeque::new(),
                queued_bytes: 0,
                status: Status::off(),
                recent: Recent::new(RECENT_LINES, RECENT_BYTES),
                tail: Tail::new(STDERR_TAIL_BYTES),
                exits: Vec::new(),
                finished: false,
            }),
            cv: Condvar::new(),
        });
        let sup = Supervisor {
            shared: shared.clone(),
            wanted: wanted.clone(),
            emit: self.emit.clone(),
            timings: self.timings,
            still_wanted: self.still_wanted.clone(),
            path: self.path.clone(),
            base: self.base,
        };
        let handle = std::thread::Builder::new()
            .name(format!("plugin-service-{}", wanted.id))
            .spawn(move || sup.run());
        let handle = match handle {
            Ok(h) => Some(h),
            Err(_) => {
                crate::diag::warn(
                    "plugins",
                    format!("service {}: could not start its supervisor", wanted.id),
                );
                shared.lock().finished = true;
                None
            }
        };
        self.entries().insert(
            wanted.id.clone(),
            Arc::new(Service {
                wanted,
                shared,
                thread: Mutex::new(handle),
            }),
        );
    }

    /// TERM the group, KILL after the grace, then wait (bounded) for the supervisor.
    fn stop_service(&self, svc: &Service) {
        let shared = &svc.shared;
        #[cfg(windows)]
        let mut pid = None;
        {
            let mut c = shared.lock();
            c.stop = true;
            if let Some(child) = &c.child {
                #[cfg(unix)]
                kill_group(child, libc::SIGTERM);
                #[cfg(windows)]
                {
                    pid = Some(child.id());
                }
            }
        }
        shared.cv.notify_all();
        // Windows has no signal to ask with: the tree is ended outright.
        #[cfg(windows)]
        if let Some(pid) = pid {
            crate::jobs::kill_tree(pid);
        }
        let grace = Duration::from_millis(self.timings.stop_grace_ms);
        if !wait_finished(shared, grace) {
            {
                let c = shared.lock();
                #[cfg(unix)]
                if let Some(child) = &c.child {
                    kill_group(child, libc::SIGKILL);
                }
                drop(c);
            }
            wait_finished(shared, READER_GRACE + Duration::from_secs(1));
        }
        let handle = svc.thread.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(h) = handle {
            join_within(h, Duration::from_millis(200));
        }
    }
}

/// Waits (the lock released while waiting) until the supervisor has finished.
fn wait_finished(shared: &Shared, limit: Duration) -> bool {
    let c = shared.lock();
    let (c, _) = shared
        .cv
        .wait_timeout_while(c, limit, |c| !c.finished)
        .unwrap_or_else(|e| e.into_inner());
    c.finished
}

/// Joins `h` if it ends within `limit`; otherwise leaves it detached.
fn join_within(h: JoinHandle<()>, limit: Duration) {
    let end = Instant::now() + limit;
    while !h.is_finished() && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(5));
    }
    if h.is_finished() {
        let _ = h.join();
    }
}

/// Signals the child's process group. Call with `ctl` held and the child still in the
/// slot (unreaped), so its pid, and the group id it leads, are still its own.
#[cfg(unix)]
fn kill_group(child: &Child, sig: libc::c_int) {
    // SAFETY: kill(2) on our own unreaped child's process group (`process_group(0)` made
    // the group id the child's pid); an empty group answers ESRCH.
    unsafe {
        libc::kill(-(child.id() as libc::pid_t), sig);
    }
}

/// Whether the child has exited, reaping it if so. Call with `ctl` held. On unix the exit
/// is peeked first and the rest of the group killed while the dead leader still holds the
/// pid (module note).
fn poll_exit(child: &mut Child) -> Option<String> {
    #[cfg(unix)]
    {
        let pid = child.id() as libc::pid_t;
        // SAFETY: a zeroed siginfo_t is a valid value; waitid writes into the one we own.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        // SAFETY: waitid on our own child, WNOWAIT so it stays unreaped.
        let r = unsafe {
            libc::waitid(
                libc::P_PID,
                pid as libc::id_t,
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        // SAFETY: si_pid reads the field waitid filled (0 when nothing exited).
        if r == 0 && unsafe { info.si_pid() } == 0 {
            return None;
        }
        if r == 0 {
            kill_group(child, libc::SIGKILL);
        }
    }
    match child.try_wait() {
        Ok(Some(status)) => Some(format!("{status}")),
        Ok(None) => None,
        Err(e) => Some(format!("could not wait for it: {e}")),
    }
}

struct Supervisor {
    shared: Arc<Shared>,
    wanted: Wanted,
    emit: Emit,
    timings: Timings,
    still_wanted: StillWanted,
    path: PathFn,
    base: Instant,
}

impl Supervisor {
    fn now(&self) -> u64 {
        self.base.elapsed().as_millis() as u64
    }

    /// Sets the state (and `since`) and emits the status, the lock released first.
    fn set_state(&self, c: &mut Ctl, state: &str) -> Value {
        c.status.state = state.into();
        c.status.since_ms = epoch_ms();
        json!({ "id": self.shared.id, "kind": "status", "status": c.status.clone() })
    }

    fn announce(&self, mut change: impl FnMut(&mut Ctl) -> Value) {
        let event = {
            let mut c = self.shared.lock();
            change(&mut c)
        };
        (self.emit)(event);
    }

    fn run(self) {
        let mut quick: u32 = 0;
        let mut first = true;
        loop {
            if self.shared.lock().stop {
                break;
            }
            // Re-checked before EVERY start: a file edited while the service backed off is
            // never executed.
            if !(self.still_wanted)(&self.wanted.id, &self.wanted.hash) {
                break;
            }
            self.announce(|c| {
                if !first {
                    c.status.restarts += 1;
                }
                c.status.pid = None;
                self.set_state(c, "starting")
            });
            first = false;
            let started = self.now();
            let exit = self.run_once();
            let Some(exit) = exit else { break }; // stopped
            let now = self.now();
            let failed = {
                let mut c = self.shared.lock();
                if c.stop {
                    break;
                }
                c.exits.push(now);
                let window = self.timings.fail_window_ms;
                c.exits.retain(|&t| now - t <= window);
                c.status.last_exit = Some(exit);
                c.status.pid = None;
                is_failed_with(&c.exits, now, self.timings.fail_exits, window)
            };
            if failed {
                self.announce(|c| self.set_state(c, "failed"));
                crate::diag::warn("plugins", format!("service {}: failed", self.shared.id));
                self.finish(None);
                return;
            }
            if now.saturating_sub(started) >= self.timings.stable_run_ms {
                quick = 0;
            }
            quick += 1;
            let delay = backoff_with(
                quick,
                self.timings.backoff_start_ms,
                self.timings.backoff_max_ms,
            );
            self.announce(|c| self.set_state(c, "backoff"));
            let stopped = {
                let c = self.shared.lock();
                let (c, _) = self
                    .shared
                    .cv
                    .wait_timeout_while(c, Duration::from_millis(delay), |c| !c.stop)
                    .unwrap_or_else(|e| e.into_inner());
                c.stop
            };
            if stopped {
                break;
            }
        }
        self.finish(Some("off"));
    }

    fn finish(&self, state: Option<&str>) {
        let event = {
            let mut c = self.shared.lock();
            c.status.pid = None;
            let ev = state.map(|s| self.set_state(&mut c, s));
            c.finished = true;
            ev
        };
        self.shared.cv.notify_all();
        if let Some(ev) = event {
            (self.emit)(ev);
        }
    }

    /// One run: spawn, pump, wait. `None` when stopped before or during it; otherwise the
    /// exit (or the start error) as text.
    fn run_once(&self) -> Option<String> {
        let w = &self.wanted;
        let mut cmd = match build(w, &self.path) {
            Ok(cmd) => cmd,
            Err(e) => return Some(e),
        };
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return Some(format!("could not start {}: {e}", w.spec.command)),
        };
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let pid = child.id();
        let run = {
            let mut c = self.shared.lock();
            if c.stop {
                // Stopped while it was being spawned: it never becomes visible.
                #[cfg(unix)]
                kill_group(&child, libc::SIGKILL);
                drop(c);
                #[cfg(windows)]
                crate::jobs::kill_tree(pid);
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            c.child = Some(child);
            c.run += 1;
            c.run
        };
        self.announce(|c| {
            c.status.pid = Some(pid);
            self.set_state(c, "running")
        });

        let mut threads = Vec::new();
        if let Some(out) = stdout {
            let (shared, emit) = (self.shared.clone(), self.emit.clone());
            threads.push(std::thread::spawn(move || read_lines(out, &shared, &emit)));
        }
        if let Some(err) = stderr {
            let shared = self.shared.clone();
            threads.push(std::thread::spawn(move || read_tail(err, &shared)));
        }
        if let Some(pipe) = stdin {
            let shared = self.shared.clone();
            threads.push(std::thread::spawn(move || write_lines(pipe, &shared, run)));
        }

        let exit = loop {
            {
                let mut c = self.shared.lock();
                let done = c.child.as_mut().and_then(poll_exit);
                if let Some(exit) = done {
                    c.child = None;
                    break exit;
                }
            }
            std::thread::sleep(POLL);
        };
        // The run is over: the writer leaves, queued lines are dropped.
        {
            let mut c = self.shared.lock();
            c.run += 1;
            c.queue.clear();
            c.queued_bytes = 0;
        }
        self.shared.cv.notify_all();
        let end = Instant::now() + READER_GRACE;
        for t in threads {
            join_within(t, end.saturating_duration_since(Instant::now()));
        }
        if self.shared.lock().stop {
            None
        } else {
            Some(exit)
        }
    }
}

/// The service's command: no shell, the user's home as working directory (so a plugin
/// file can only be named as `${pluginDir}/<listed file>`, which validation checks), the
/// manifest's env after expansion, then Conduit's three variables (which win).
fn build(w: &Wanted, path: &PathFn) -> Result<std::process::Command, String> {
    let expand = |s: &str| crate::plugin_agent::expand_plugin_dir(s, &w.dir);
    let mut env: HashMap<String, String> = w
        .spec
        .env
        .iter()
        .map(|(k, v)| (k.clone(), expand(v)))
        .collect();
    let child_path = if env.contains_key("PATH") {
        None
    } else {
        path()
    };
    env.insert("CONDUIT_PLUGIN_ID".into(), w.id.clone());
    env.insert(
        "CONDUIT_PLUGIN_DIR".into(),
        w.dir.to_string_lossy().into_owned(),
    );
    env.insert(
        "CONDUIT_PLUGIN_DATA".into(),
        w.dir.join("data.json").to_string_lossy().into_owned(),
    );
    let opts = crate::plugin_proc::RunOpts {
        env,
        ..Default::default()
    };
    let args: Vec<String> = w.spec.args.iter().map(|a| expand(a)).collect();
    let cwd = dirs::home_dir()
        .filter(|h| h.is_dir())
        .unwrap_or_else(|| w.dir.clone());
    crate::plugin_proc::build_command(&expand(&w.spec.command), &args, &opts, &cwd, child_path)
}

/// stdout: one chunk at a time, each line to the ring and the sink before the next read,
/// so a flood is held back by the pipe, not buffered here.
fn read_lines(mut pipe: impl Read, shared: &Shared, emit: &Emit) {
    let mut split = LineSplitter::new(MAX_LINE_BYTES);
    let mut buf = vec![0u8; CHUNK_BYTES];
    let mut seen_dropped = 0;
    loop {
        let n = match pipe.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let lines = split.push(&buf[..n]);
        let dropped = split.dropped() - seen_dropped;
        seen_dropped = split.dropped();
        if dropped > 0 {
            shared.lock().status.dropped_lines += dropped;
        }
        for line in lines {
            shared.lock().recent.push(line.clone());
            emit(json!({ "id": shared.id, "kind": "line", "line": line }));
        }
    }
}

fn read_tail(mut pipe: impl Read, shared: &Shared) {
    let mut buf = vec![0u8; CHUNK_BYTES];
    loop {
        match pipe.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => shared.lock().tail.push(&buf[..n]),
        }
    }
}

/// stdin: takes queued lines while run `run` lasts; the write itself is outside the lock.
fn write_lines(mut pipe: ChildStdin, shared: &Shared, run: u64) {
    loop {
        let line = {
            let c = shared.lock();
            let mut c = shared
                .cv
                .wait_while(c, |c| c.run == run && !c.stop && c.queue.is_empty())
                .unwrap_or_else(|e| e.into_inner());
            if c.run != run || c.stop {
                return;
            }
            let Some(line) = c.queue.pop_front() else {
                continue;
            };
            c.queued_bytes -= line.len();
            line
        };
        let mut bytes = line.into_bytes();
        bytes.push(b'\n');
        if pipe.write_all(&bytes).and_then(|_| pipe.flush()).is_err() {
            return;
        }
    }
}

// ---- what should run ----

/// One enabled record's service, read from the very bundle whose hash `may_run` checks.
fn wanted_one(plugins_dir: &Path, rec: &PluginRecord) -> Option<Wanted> {
    if !rec.enabled || !is_valid_id(&rec.id) {
        return None;
    }
    let dir = plugins_dir.join(&rec.id);
    // Cheap first look: only an app plugin that names a service is read further.
    let quick = parse_manifest(&std::fs::read_to_string(dir.join("manifest.json")).ok()?).ok()?;
    if !is_app_runtime(&quick) || quick.service.is_none() {
        return None;
    }
    let bundle = read_bundle(&dir).ok()?;
    let m = parse_manifest(std::str::from_utf8(&bundle.manifest_raw).ok()?).ok()?;
    let problems = crate::plugins::validate_manifest(&m, &rec.id, env!("CARGO_PKG_VERSION"));
    crate::plugin_app::may_run(&m, &problems, Some(rec), &bundle.hash).ok()?;
    Some(Wanted {
        id: rec.id.clone(),
        hash: bundle.hash,
        dir: std::path::absolute(&dir).unwrap_or(dir),
        spec: m.service?,
    })
}

/// What should run now: empty in safe mode; reads the bundles of enabled plugins.
pub fn wanted(store: &Store) -> Vec<Wanted> {
    if crate::plugin_app::safe_mode() {
        return Vec::new();
    }
    let records = store.list_plugins();
    if !records.iter().any(|r| r.enabled) {
        return Vec::new();
    }
    let dir = crate::plugins::plugins_dir();
    records.iter().filter_map(|r| wanted_one(&dir, r)).collect()
}

/// The production `still_wanted`: the plugin still passes `may_run` and its files still
/// hash to what the service was started for.
fn still_runnable(store: &Store, id: &str, hash: &str) -> bool {
    if crate::plugin_app::safe_mode() {
        return false;
    }
    let rec = store.list_plugins().into_iter().find(|r| r.id == id);
    rec.and_then(|r| wanted_one(&crate::plugins::plugins_dir(), &r))
        .is_some_and(|w| w.hash == hash)
}

/// Makes the registry match the store and the disk now.
pub fn sync_now(app: &AppHandle) {
    let Some(services) = app.try_state::<Arc<Services>>() else {
        return;
    };
    let store = app.state::<Arc<Store>>().inner().clone();
    services.sync_from(|| wanted(&store));
}

/// `sync_now` on its own thread, for commands that must not wait on a stop.
pub fn sync_soon(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || sync_now(&app));
}

/// Stops one plugin's service and waits for it (before its folder is deleted).
pub fn stop_now(app: &AppHandle, id: &str) {
    if let Some(services) = app.try_state::<Arc<Services>>() {
        services.stop(id);
    }
}

/// The quit paths: every group SIGKILLed at once.
pub fn stop_all_for_quit<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(services) = app.try_state::<Arc<Services>>() {
        services.stop_all_now();
    }
}

/// Builds the registry, manages it, and starts the startup sync plus the `RECHECK_SECS`
/// re-check. Called from setup, after the store has loaded.
pub fn start(app: &AppHandle) {
    let emitter = app.clone();
    let emit: Emit = Arc::new(move |payload| {
        let _ = tauri::Emitter::emit(&emitter, EVENT, payload);
    });
    let store = app.state::<Arc<Store>>().inner().clone();
    let check = store.clone();
    let services = Arc::new(
        Services::new(emit)
            .with_still_wanted(Arc::new(move |id, hash| still_runnable(&check, id, hash))),
    );
    app.manage(services.clone());
    let app = app.clone();
    std::thread::Builder::new()
        .name("plugin-service-recheck".into())
        .spawn(move || {
            sync_now(&app);
            loop {
                std::thread::sleep(Duration::from_secs(RECHECK_SECS));
                if services.closed.load(Ordering::SeqCst) {
                    return;
                }
                // No disk read at all while no plugin is on and nothing runs.
                if services.has_any() || store.list_plugins().iter().any(|r| r.enabled) {
                    sync_now(&app);
                }
            }
        })
        .ok();
}

// ---- commands ----

fn valid(id: &str) -> Result<(), String> {
    if is_valid_id(id) {
        Ok(())
    } else {
        Err("invalid plugin id".into())
    }
}

/// Not gated: the Plugins page shows the state of a plugin that stopped qualifying.
#[tauri::command(async)]
pub fn plugin_service_status(
    id: String,
    services: State<'_, Arc<Services>>,
) -> Result<Status, String> {
    valid(&id)?;
    Ok(services.status(&id))
}

#[tauri::command(async)]
pub fn plugin_service_recent(
    id: String,
    store: State<'_, Arc<Store>>,
    services: State<'_, Arc<Services>>,
) -> Result<Vec<String>, String> {
    crate::plugin_native::gate(&id, &store)?;
    Ok(services.recent(&id))
}

/// Not gated, for the reason `plugin_service_status` is not.
#[tauri::command(async)]
pub fn plugin_service_log(
    id: String,
    services: State<'_, Arc<Services>>,
) -> Result<String, String> {
    valid(&id)?;
    Ok(services.log(&id))
}

/// On the blocking pool: it takes the service's lock, which a reader may hold briefly.
#[tauri::command]
pub async fn plugin_service_send(
    id: String,
    line: String,
    store: State<'_, Arc<Store>>,
    services: State<'_, Arc<Services>>,
) -> Result<(), String> {
    let (store, services) = (store.inner().clone(), services.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::gate(&id, &store)?;
        services.send(&id, &line)
    })
    .await
    .map_err(|e| format!("send task failed: {e}"))?
}

/// On the blocking pool: a restart waits for the old process to stop.
#[tauri::command]
pub async fn plugin_service_restart(
    id: String,
    store: State<'_, Arc<Store>>,
    services: State<'_, Arc<Services>>,
) -> Result<(), String> {
    let (store, services) = (store.inner().clone(), services.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::gate(&id, &store)?;
        services.restart(&id)
    })
    .await
    .map_err(|e| format!("restart task failed: {e}"))?
}

/// The Plugins page's Rescan: files may have changed on disk.
#[tauri::command]
pub async fn plugin_service_sync(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || sync_now(&app))
        .await
        .map_err(|e| format!("sync task failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timings_default_is_the_constants() {
        assert_eq!(
            Timings::default(),
            Timings {
                backoff_start_ms: 1_000,
                backoff_max_ms: 60_000,
                stable_run_ms: 60_000,
                fail_exits: 5,
                fail_window_ms: 300_000,
                stop_grace_ms: 3_000,
            }
        );
        assert_eq!(RECHECK_SECS, 30);
        assert_eq!(MAX_LINE_BYTES, 1024 * 1024);
        assert_eq!(RECENT_LINES, 200);
        assert_eq!(RECENT_BYTES, 256 * 1024);
        assert_eq!(STDERR_TAIL_BYTES, 64 * 1024);
    }

    #[test]
    fn backoff_doubles_and_caps() {
        assert_eq!(backoff_ms(1), 1000);
        assert_eq!(backoff_ms(2), 2000);
        assert_eq!(backoff_ms(3), 4000);
        assert_eq!(backoff_ms(7), 60000);
        assert_eq!(backoff_ms(30), 60000);
        assert_eq!(backoff_ms(200), 60000);
    }

    #[test]
    fn failed_needs_five_exits_inside_five_minutes() {
        let now = 1_000_000;
        assert!(is_failed(
            &[now - 50, now - 40, now - 30, now - 20, now],
            now
        ));
        let spread: Vec<u64> = (0..5).map(|i| now - 360_000 + i * 90_000).collect();
        assert!(!is_failed(&spread, now));
        assert!(!is_failed(&[now - 30, now - 20, now - 10, now], now));
    }

    #[test]
    fn splitter_two_lines_in_one_push() {
        let mut s = LineSplitter::new(MAX_LINE_BYTES);
        assert_eq!(s.push(b"a\nb\n"), vec!["a", "b"]);
    }

    #[test]
    fn splitter_line_split_across_pushes() {
        let mut s = LineSplitter::new(MAX_LINE_BYTES);
        assert!(s.push(b"hel").is_empty());
        assert_eq!(s.push(b"lo\nwo"), vec!["hello"]);
        assert_eq!(s.push(b"rld\n"), vec!["world"]);
    }

    #[test]
    fn splitter_holds_a_line_with_no_newline() {
        let mut s = LineSplitter::new(MAX_LINE_BYTES);
        assert!(s.push(b"no newline yet").is_empty());
        assert_eq!(s.dropped(), 0);
    }

    #[test]
    fn splitter_drops_an_over_long_line_whole() {
        let mut s = LineSplitter::new(MAX_LINE_BYTES);
        let long = vec![b'x'; MAX_LINE_BYTES + 1];
        // In pieces, as a pipe would deliver it.
        for chunk in long.chunks(64 * 1024) {
            assert!(s.push(chunk).is_empty());
        }
        assert_eq!(s.push(b"\nnext\n"), vec!["next"]);
        assert_eq!(s.dropped(), 1);
        // Exactly at the limit is kept.
        let mut s = LineSplitter::new(MAX_LINE_BYTES);
        let mut at = vec![b'y'; MAX_LINE_BYTES];
        at.push(b'\n');
        assert_eq!(s.push(&at)[0].len(), MAX_LINE_BYTES);
        assert_eq!(s.dropped(), 0);
    }

    #[test]
    fn splitter_replaces_invalid_utf8_and_trims_crlf() {
        let mut s = LineSplitter::new(MAX_LINE_BYTES);
        assert_eq!(s.push(b"a\xffb\n"), vec!["a\u{FFFD}b"]);
        assert_eq!(s.push(b"dos\r\n"), vec!["dos"]);
    }

    #[test]
    fn recent_keeps_the_newest_200() {
        let mut r = Recent::new(RECENT_LINES, RECENT_BYTES);
        for i in 0..201 {
            r.push(format!("{i}"));
        }
        let all = r.all();
        assert_eq!(all.len(), 200);
        assert_eq!(all[0], "1");
        assert_eq!(all[199], "200");
    }

    #[test]
    fn recent_evicts_the_oldest_over_the_byte_limit() {
        let mut r = Recent::new(10, 10);
        r.push("aaaa".into());
        r.push("bbbb".into());
        r.push("cccc".into());
        assert_eq!(r.all(), vec!["bbbb", "cccc"]);
    }

    #[test]
    fn tail_cuts_on_a_character_boundary() {
        let mut t = Tail::new(4);
        t.push("aé€".as_bytes()); // 1 + 2 + 3 bytes
        assert_eq!(t.text(), "€");
        let mut t = Tail::new(5);
        t.push("ab".as_bytes());
        t.push("é€".as_bytes());
        assert_eq!(t.text(), "é€");
    }

    fn w(id: &str, hash: &str) -> Wanted {
        Wanted {
            id: id.into(),
            hash: hash.into(),
            dir: PathBuf::from("/x"),
            spec: ServiceSpec::default(),
        }
    }

    #[test]
    fn plan_starts_stops_and_restarts() {
        let running: BTreeMap<String, String> = [
            ("same".to_string(), "h1".to_string()),
            ("gone".to_string(), "h2".to_string()),
            ("moved".to_string(), "h3".to_string()),
        ]
        .into_iter()
        .collect();
        let p = plan(
            &running,
            &[w("same", "h1"), w("moved", "h4"), w("new", "h5")],
        );
        assert_eq!(
            p,
            Plan {
                start: vec!["new".into()],
                stop: vec!["gone".into()],
                restart: vec!["moved".into()],
            }
        );
        assert_eq!(
            plan(
                &running,
                &[w("same", "h1"), w("gone", "h2"), w("moved", "h3")]
            ),
            Plan::default()
        );
    }
}
