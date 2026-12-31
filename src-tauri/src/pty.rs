//! PTY manager — ports TerminalLauncher.swift.
//!
//! This is the load-bearing subsystem. In the Swift app, SwiftTerm's
//! LocalProcessTerminalView is a single native control that owns the PTY *and*
//! renders it. Tauri splits that in two: Rust owns the PTY (here), the webview's
//! xterm.js owns rendering. Bytes cross the IPC boundary as base64 over a Channel.
//!
//! Keep-alive: each session's PTY (master/writer/child + reader thread) lives in a
//! DashMap and is never torn down on a tab switch — only on explicit `pty_kill`.
//!
//! Re-attach: the reader streams to a *swappable* sink. When the frontend reloads
//! (or a terminal re-mounts), `spawn` for an existing session points the live reader
//! at the new Channel and nudges the winsize to force a full repaint — so reloading
//! the window reconnects to the running `claude` instead of orphaning it.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use base64::Engine;
use dashmap::DashMap;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use tauri::ipc::Channel;

/// The desktop consumer of a session's output: the channel AND the id of the attachment that
/// installed it, under ONE lock so a guarded detach is an atomic compare-and-clear.
#[derive(Default)]
struct SinkState {
    channel: Option<Channel<String>>,
    attachment: Option<String>,
    /// Stream offset (total bytes the ring has ever seen) the last no-tmux replay already
    /// carried. The flusher drops or trims any batch up to it, so bytes that were in the
    /// ring but still in flight are not delivered twice. 0 = nothing replayed.
    replayed_through: u64,
    /// The session's output has ended (its program exited) and the exit notice has been
    /// sent to whoever was attached then. Set by the flusher under this lock, so an attach
    /// that reads it under the same lock either gets the notice from the flusher or appends
    /// it to its own first frame, never both and never neither.
    exited: bool,
}

/// Printed after a session's last output once its program has exited.
const EXIT_NOTICE: &str = "\r\n\u{1b}[90m[process exited]\u{1b}[0m\r\n";

impl SinkState {
    fn attached(channel: Channel<String>, attachment: Option<String>) -> Self {
        Self {
            channel: Some(channel),
            attachment,
            replayed_through: 0,
            exited: false,
        }
    }

    /// Replace the consumer (spawn / re-attach). `None` stores no attachment.
    fn attach(&mut self, channel: Channel<String>, attachment: Option<String>) {
        self.channel = Some(channel);
        self.attachment = attachment;
    }

    /// Unconditional detach.
    fn detach(&mut self) {
        self.channel = None;
        self.attachment = None;
    }

    /// Detach only if `attachment` is the one currently stored. A sink with no stored
    /// attachment never matches. True when it cleared the channel.
    fn detach_if(&mut self, attachment: &str) -> bool {
        if self.channel.is_some() && self.attachment.as_deref() == Some(attachment) {
            self.detach();
            true
        } else {
            false
        }
    }
}

/// What a newly attached terminal must be sent BEFORE the winsize nudge. Under tmux: the
/// cold-spawn snapshot a headless spawn held back (consumed by the caller, so it reaches the
/// first attach only), else nothing. Without tmux: that snapshot followed by the output ring
/// (a plain shell does not repaint on a resize, tmux does).
///
/// `exited`: the program has already exited, so nothing will repaint and the exit notice
/// went to an earlier terminal. Whatever is replayed is followed by the notice, so a pane
/// mounted after the exit is not blank.
fn first_frame_decision(
    held_snapshot: Option<Vec<u8>>,
    tmux_wrapped: bool,
    ring: &[u8],
    exited: bool,
) -> Option<Vec<u8>> {
    let mut out = if tmux_wrapped {
        // tmux redraws the whole pane itself, so the ring would print the screen twice;
        // only the pre-spawn history a headless spawn held back is still missing.
        held_snapshot.unwrap_or_default()
    } else {
        // No tmux: the snapshot is the history from before this spawn, the ring is
        // everything since, in that order. The ring drops bytes from its front, so it may
        // open inside a multi-byte character; skip the continuation bytes (0b10xxxxxx).
        let start = ring
            .iter()
            .position(|b| (b & 0b1100_0000) != 0b1000_0000)
            .unwrap_or(ring.len());
        let mut out = held_snapshot.unwrap_or_default();
        out.extend_from_slice(&ring[start..]);
        out
    };
    if exited {
        out.extend_from_slice(EXIT_NOTICE.as_bytes());
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// Of a flusher batch covering stream bytes `[start, end)`, how many leading bytes the
/// replay already sent (`replayed_through`): `None` = the whole batch was replayed, drop it;
/// `Some(n)` = send the batch from byte `n`.
fn unreplayed_from(start: u64, end: u64, replayed_through: u64) -> Option<usize> {
    if end <= replayed_through {
        None
    } else {
        Some(replayed_through.saturating_sub(start) as usize)
    }
}

type Sink = Arc<Mutex<SinkState>>;
type Subscribers = Arc<Mutex<Vec<(u64, SyncSender<String>)>>>;

#[derive(Debug, PartialEq, Eq)]
enum SinkSend {
    Ok,
    Failed,
    Detached,
}

/// One reader-loop send. Detached is NOT a failure — it's the window being closed.
#[cfg(test)]
fn send_to_sink(sink: &Sink, encoded: String) -> SinkSend {
    match sink.lock() {
        Ok(guard) => match guard.channel.as_ref() {
            Some(ch) => {
                if ch.send(encoded).is_ok() {
                    SinkSend::Ok
                } else {
                    SinkSend::Failed
                }
            }
            None => SinkSend::Detached,
        },
        Err(_) => SinkSend::Failed,
    }
}

/// The flusher's send: `batch` covers stream bytes `[start, start + len)`. Under the sink
/// lock it drops or trims what a replay already delivered, so a re-attach never shows a
/// byte twice. `encoded` is the whole batch, reused when nothing is trimmed.
fn send_batch_to_sink(sink: &Sink, batch: &[u8], start: u64, encoded: String) -> SinkSend {
    let Ok(guard) = sink.lock() else {
        return SinkSend::Failed;
    };
    let Some(ch) = guard.channel.as_ref() else {
        return SinkSend::Detached;
    };
    let end = start + batch.len() as u64;
    let payload = match unreplayed_from(start, end, guard.replayed_through) {
        None => return SinkSend::Ok,
        Some(0) => encoded,
        Some(skip) => base64::engine::general_purpose::STANDARD.encode(&batch[skip..]),
    };
    if ch.send(payload).is_ok() {
        SinkSend::Ok
    } else {
        SinkSend::Failed
    }
}

/// Bounded buffer (frames) per remote subscriber before frames start dropping.
const SUBSCRIBER_BUFFER: usize = 1024;

/// How many recent output bytes to retain per session.
///
/// Read by two consumers with different needs: `fleet_peek` wants a readable tail, and the
/// scrollback snapshot wants raw bytes covering a few screens. Sized for the larger of the
/// two (see `scrollback::MAX_BYTES`) — one buffer is cheaper than two, and `fleet_peek`
/// asks for the slice it wants anyway.
const OUTPUT_RING_BYTES: usize = crate::scrollback::MAX_BYTES;

/// Lines of scrollback tmux keeps per persistent session. With `mouse on` this is the
/// history the wheel actually scrolls (see `tmux::conf_body`), so it is the user-visible
/// scrollback depth, not an internal buffer. ~50k lines costs a few MB per session.
#[cfg(not(windows))]
const TMUX_SCROLLBACK: u32 = 50_000;

/// A bounded byte ring buffer of recent PTY output, shared with the reader thread.
/// Backs the Conductor's `fleet_peek` (xterm keeps scrollback in the frontend, so
/// Rust needs its own small tail buffer).
pub struct RingBuffer {
    cap: usize,
    inner: Mutex<VecDeque<u8>>,
    /// Bumped on every push, so the scrollback timer can tell an idle terminal (nothing to
    /// write) from one with new output without comparing 256 KB of bytes.
    generation: AtomicU64,
    /// Total bytes ever pushed, evictions included. Written under `inner`'s lock so a
    /// `snapshot` sees bytes and total agree.
    total: AtomicU64,
}

impl RingBuffer {
    pub fn new(cap: usize) -> Self {
        RingBuffer {
            cap,
            inner: Mutex::new(VecDeque::with_capacity(cap)),
            generation: AtomicU64::new(0),
            total: AtomicU64::new(0),
        }
    }

    pub fn push(&self, bytes: &[u8]) {
        let mut q = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        q.extend(bytes.iter().copied());
        self.total.fetch_add(bytes.len() as u64, Ordering::SeqCst);
        let excess = q.len().saturating_sub(self.cap);
        if excess > 0 {
            q.drain(..excess);
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
    }

    /// How many pushes this buffer has seen.
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Relaxed)
    }

    /// The last `max_bytes` of raw output together with the total ever pushed, read under
    /// one lock so the pair is consistent: the bytes end exactly at stream offset `total`.
    pub fn snapshot(&self, max_bytes: usize) -> (Vec<u8>, u64) {
        let q = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let start = q.len().saturating_sub(max_bytes);
        (
            q.iter().skip(start).copied().collect(),
            self.total.load(Ordering::SeqCst),
        )
    }

    /// Last `max_bytes` of buffered output, lossy-UTF8 and ANSI-stripped.
    pub fn tail_string(&self, max_bytes: usize) -> String {
        strip_ansi(&String::from_utf8_lossy(&self.tail_bytes(max_bytes)))
    }

    /// Last `max_bytes` of buffered output, RAW.
    ///
    /// The escape sequences `tail_string` strips are exactly what a scrollback replay needs
    /// — colors, cursor moves, the lot. Two readers, two shapes, one buffer.
    pub fn tail_bytes(&self, max_bytes: usize) -> Vec<u8> {
        let q = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let start = q.len().saturating_sub(max_bytes);
        q.iter().skip(start).copied().collect()
    }
}

/// Text injected programmatically into a running agent's TUI, plus the Enter that submits
/// it: bracketed paste (DEC mode 2004) around the text, then a bare `\r`.
///
/// A TUI reading stdin cannot tell a keystroke from a machine write, so it guesses, and
/// every modern one guesses the same way -- a single read carrying a lot of text, or any
/// newline, is a PASTE, and a paste is inserted verbatim. The trailing `\r` is then part
/// of the pasted body: it lands in the composer as one more newline instead of submitting,
/// and the message sits there waiting for a human to press Enter. Measured against Claude
/// Code: a 40-character line submitted, a 742-character single line and a three-line brief
/// both sat unsent. The threshold is an implementation detail of somebody else's input
/// handler, so there is nothing safe to target -- wrap EVERY injection, not the long ones.
///
/// `CSI 200~` / `CSI 201~` state the boundary instead of leaving it to be guessed. The end
/// marker closes the paste, so the `\r` after it is unambiguously a keypress -- and that
/// holds even when the whole thing arrives in ONE read. Which is why this is a single
/// string and not two writes with a sleep between them: a delay makes the coalescing race
/// rarer, never absent.
///
/// ESC is dropped from `text` because a `CSI 201~` inside the body would close the paste
/// early and turn the remainder into keystrokes. A mission brief has no business carrying
/// escape sequences, and the alternative is an injection surface.
pub fn paste_and_submit(text: &str) -> String {
    format!("{}\r", paste_only(text))
}

/// The same bracketed paste with no Enter after it: the text is left on the line. ESC is
/// dropped for the reason `paste_and_submit` gives.
pub fn paste_only(text: &str) -> String {
    let body: String = text.chars().filter(|c| *c != '\u{1b}').collect();
    format!("\u{1b}[200~{body}\u{1b}[201~")
}

/// Remove ANSI CSI/OSC escape sequences so peeked output is human/agent-readable.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            match chars.peek() {
                Some('[') => {
                    // CSI: ESC [ ... <final byte 0x40-0x7E>
                    chars.next();
                    while let Some(&n) = chars.peek() {
                        chars.next();
                        if ('\u{40}'..='\u{7e}').contains(&n) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    // OSC: ESC ] ... terminated by BEL or ESC \
                    chars.next();
                    while let Some(&n) = chars.peek() {
                        chars.next();
                        if n == '\u{07}' {
                            break;
                        }
                        if n == '\u{1b}' {
                            chars.next();
                            break;
                        }
                    }
                }
                _ => {
                    chars.next();
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

struct PtySession {
    writer: Box<dyn Write + Send>,
    master: Box<dyn portable_pty::MasterPty + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    sink: Sink,
    subscribers: Subscribers,
    next_sub_id: Arc<AtomicU64>,
    /// Current (cols, rows). Desktop-authoritative: updated on every resize, read by a
    /// newly-attached remote viewer so it matches the desktop instead of resizing the
    /// shared PTY out from under it.
    size: Arc<(AtomicU16, AtomicU16)>,
    /// Recent raw output, for the Conductor's `fleet_peek`.
    output: Arc<RingBuffer>,
    /// Feature 4 silo: when true (a siloed session, private mode or not), output is NOT fanned
    /// out to remote (mobile-bridge) subscribers and new subscriptions are refused. Kept as an
    /// atomic so marking a *running* session sensitive can cut its remote stream immediately.
    suppress_remote: Arc<AtomicBool>,
    /// The cold-spawn scrollback snapshot a HEADLESS spawn took off disk but had no terminal
    /// to send to. Handed to the first terminal that attaches (`attach_frame`, called by
    /// `reattach`).
    held_snapshot: Option<Vec<u8>>,
    /// Whether this session's command was wrapped in tmux (always false on Windows). Decides
    /// whether an attach needs the ring replayed: tmux repaints the whole pane itself.
    tmux_wrapped: bool,
}

#[derive(Default)]
pub struct PtyManager {
    // Arc so the per-session reader thread can hold a clone and remove its own entry
    // when the child exits on its own (otherwise the dead session leaks forever).
    sessions: Arc<DashMap<String, Mutex<PtySession>>>,
    /// Whether new sessions are wrapped in tmux so they outlive the app. Mirrors the
    /// frontend's `persistSessions` setting, pushed down by `set_session_persistence`
    /// rather than threaded through `spawn` -- which already takes 24 arguments.
    ///
    /// Turning it OFF never kills anything: sessions already running under tmux keep
    /// working until they are destroyed. A setting toggle that silently discarded
    /// running work would be a worse bug than the one this feature fixes.
    #[cfg(not(windows))]
    persist: AtomicBool,
    /// Resolved once — probing four fixed paths plus `$PATH` on every spawn would be
    /// wasted work, and the answer cannot change without the app restarting.
    #[cfg(not(windows))]
    tmux: std::sync::OnceLock<Option<PathBuf>>,
    /// Sessions whose most recent spawn ATTACHED to a tmux session that was already running.
    ///
    /// Tracked as the exception rather than the rule, so every other path — no tmux, the
    /// setting off, Windows — is cold by default and gets its scrollback replayed. A warm
    /// reattach must not: tmux repaints the pane itself, and a replay on top of that prints
    /// the same screen twice.
    warm_spawns: DashMap<String, ()>,
    /// When this run started each session's program itself (unix ms). Absent for one tmux
    /// had kept. A program just started is not ready to be typed into (`phone_delivery`).
    cold_starts: DashMap<String, u64>,
    /// The output-ring generation each session's snapshot was last written at. The 20 s
    /// scrollback timer used to rewrite every live terminal's 256 KB unconditionally -- an
    /// idle fleet still wrote ~1 GB/day per terminal into Roaming AppData, each write
    /// scanned by real-time AV. Cleared on spawn, because a new ring restarts at zero.
    saved_generation: DashMap<String, u64>,
    /// Serializes spawn against teardown. `pty_spawn` runs on a worker thread (so a slow
    /// process launch cannot freeze the UI), which turns its "already running? else create"
    /// into a check-then-insert other threads can interleave with: two spawns of one id
    /// would both miss and start two agents, and a kill landing mid-spawn would find
    /// nothing and orphan the process the spawn then inserts. Held for the whole of both.
    lifecycle: Mutex<()>,
    /// The IDE-announce host, set once at startup (`set_ide_host`). Lives here so
    /// `tear_down` can stop a DESTROYED session's IDE server and drop its lock file;
    /// a RETIRE keeps both — the persisted port makes the resume spawn reuse them
    /// (`IdeHost::start_for_session` is idempotent).
    ide_host: std::sync::OnceLock<Arc<crate::ide_host::IdeHost>>,
    /// Settings -> Sessions "Keep Claude in the project folder". Pushed down by
    /// `set_keep_agents_in_project` like `persist`; read at spawn, so it applies to the
    /// next session started rather than to one already running.
    keep_in_project: AtomicBool,
    /// Settings -> Terminal "Short prompt in shells" (`shell_prompt.rs`). Read when a shell
    /// spawns, so it applies to the next shell started.
    short_prompt: AtomicBool,
    /// What the person has typed into each session and not yet sent, so a machine write
    /// (`write_machine`) can stay out of a half-written message. See `input_gate`.
    gates: DashMap<String, Mutex<crate::input_gate::Gate>>,
}

/// What became of a machine write.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MachineWrite {
    /// It went in.
    Sent,
    /// The person was still typing when the limit passed. Nothing was written.
    Held,
}

/// Why a session's processes are being ended. The two verbs kill the same things; they
/// differ only in whether the scrollback snapshot survives, and that single bit is
/// load-bearing enough to name.
///
/// A session that is destroyed is gone — its record, its worktree, or the whole project
/// went with it, so keeping a snapshot would leak a file nothing will ever read. A session
/// that is retired still exists and will be opened again; its snapshot is the only record
/// of what was on screen once tmux is gone, and deleting it would hand the user back an
/// empty terminal after the next launch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Teardown {
    /// The session is going away for good (delete, project removal, `fleet_stop`).
    Destroy,
    /// The session is being hibernated and will come back (Stop session, stop-idle).
    Retire,
}

impl Teardown {
    /// Whether the scrollback snapshot outlives this teardown.
    pub fn keeps_snapshot(self) -> bool {
        matches!(self, Teardown::Retire)
    }
}

impl PtyManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(DashMap::new()),
            #[cfg(not(windows))]
            persist: AtomicBool::new(true),
            #[cfg(not(windows))]
            tmux: std::sync::OnceLock::new(),
            warm_spawns: DashMap::new(),
            cold_starts: DashMap::new(),
            saved_generation: DashMap::new(),
            lifecycle: Mutex::new(()),
            ide_host: std::sync::OnceLock::new(),
            keep_in_project: AtomicBool::new(true),
            short_prompt: AtomicBool::new(true),
            gates: DashMap::new(),
        }
    }

    /// Mirror the frontend's "Short prompt in shells" setting.
    pub fn set_short_prompt(&self, on: bool) {
        self.short_prompt.store(on, Ordering::SeqCst);
    }

    /// What goes directly before `exec <shell> -i -l` for a companion shell: the short
    /// prompt's environment, or "" when the setting is off or nothing could be prepared.
    #[cfg(not(windows))]
    fn shell_prompt_prefix(&self, shell: &str) -> String {
        if !self.short_prompt.load(Ordering::SeqCst) {
            return String::new();
        }
        let zsh_dir = crate::shell_prompt::write_zsh_dir(&crate::store::data_dir()).ok();
        crate::shell_prompt::exec_prefix(shell, zsh_dir.as_deref())
    }

    /// Mirror the frontend's "Keep Claude in the project folder" setting.
    pub fn set_keep_in_project(&self, on: bool) {
        self.keep_in_project.store(on, Ordering::SeqCst);
    }

    /// Env every spawn of `agent` gets from Conduit's own preferences.
    ///
    /// `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR=1` makes Claude Code return its Bash tool to
    /// the session's directory after every command. Without it a single `cd /` or `cd ~`
    /// sticks for the rest of the session -- and in Git Bash `/` is the Git install folder
    /// and `~` the profile folder -- which is how agents ended up working outside the project.
    fn preference_env(&self, agent: crate::agent::AgentId) -> Vec<(String, String)> {
        if agent == crate::agent::AgentId::Claude && self.keep_in_project.load(Ordering::SeqCst) {
            vec![(
                "CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR".to_string(),
                "1".to_string(),
            )]
        } else {
            Vec::new()
        }
    }

    /// Wire the IDE-announce host in at startup. A second call is a no-op (OnceLock),
    /// which is exactly right — there is one host for the app's lifetime.
    pub fn set_ide_host(&self, host: Arc<crate::ide_host::IdeHost>) {
        let _ = self.ide_host.set(host);
    }

    /// Absolute tmux path, or None when tmux is unavailable. Resolved on first use.
    #[cfg(not(windows))]
    pub fn tmux_path(&self) -> Option<&PathBuf> {
        self.tmux
            .get_or_init(|| {
                let found = crate::tmux::find_tmux();
                if let Some(p) = &found {
                    // The tmux server outlives the app and will not re-read `-f` on
                    // relaunch, so the config has to be pushed into a running server.
                    crate::tmux::ensure_conf(p, TMUX_SCROLLBACK);
                }
                found
            })
            .as_ref()
    }

    /// Mirror the frontend's `persistSessions` setting. See the field's note.
    #[cfg(not(windows))]
    pub fn set_persist(&self, on: bool) {
        self.persist.store(on, Ordering::SeqCst);
    }

    /// tmux available AND persistence enabled — the two conditions for wrapping a spawn.
    #[cfg(not(windows))]
    fn persistence_active(&self) -> Option<&PathBuf> {
        if !self.persist.load(Ordering::SeqCst) {
            return None;
        }
        self.tmux_path()
    }

    /// When this run started the session's program (unix ms); `None` = tmux had kept it.
    pub fn cold_since(&self, session_id: &str) -> Option<u64> {
        self.cold_starts.get(session_id).map(|t| *t)
    }

    pub fn has(&self, session_id: &str) -> bool {
        self.sessions.contains_key(session_id)
    }

    /// Whether tmux still holds this session's agent from an earlier attach, so the next
    /// spawn would ATTACH to a program that is already running instead of starting it.
    /// The frontend asks before it sends a message to a session with no PTY: an attach
    /// ignores the spawn's first prompt, so the message has to be typed instead. Always
    /// false without tmux (Windows, tmux missing, persistence off).
    pub fn kept_alive(&self, session_id: &str) -> bool {
        #[cfg(not(windows))]
        {
            self.persistence_active()
                .is_some_and(|tmux| crate::tmux::has_session(tmux, session_id))
        }
        #[cfg(windows)]
        {
            let _ = session_id;
            false
        }
    }

    /// Attach a terminal to a session that is already running: send it the first frame,
    /// make it the session's sink, and nudge the size so a full-screen program repaints.
    /// True when the session was live and is now attached; false (nothing changed) when it
    /// is not running, and the caller should do a full spawn.
    ///
    /// Takes the same `lifecycle` lock as `spawn` and the teardowns, and checks liveness
    /// under it, so a `kill`/`retire` cannot remove the session between "it is live" and
    /// "it is attached".
    pub fn reattach(
        &self,
        session_id: &str,
        cols: u16,
        rows: u16,
        on_event: Channel<String>,
        attachment: Option<String>,
    ) -> bool {
        let _lifecycle = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        self.reattach_locked(session_id, cols, rows, on_event, attachment)
    }

    /// `reattach` for a caller already holding `lifecycle` (`spawn`).
    fn reattach_locked(
        &self,
        session_id: &str,
        cols: u16,
        rows: u16,
        on_event: Channel<String>,
        attachment: Option<String>,
    ) -> bool {
        // Single atomic lookup (no contains_key/get gap).
        let Some(existing) = self.sessions.get(session_id) else {
            return false;
        };
        if let Ok(mut s) = existing.lock() {
            // Everything under ONE hold of the sink lock: the flusher blocks on it, so
            // nothing can reach the new channel before the replay, it records how far the
            // replay got so in-flight bytes are not sent a second time, and `exited` cannot
            // flip between being read here and the notice being sent.
            let sink_lock = s.sink.clone();
            if let Ok(mut sink) = sink_lock.lock() {
                let (frame, through) = Self::attach_frame(&mut s, sink.exited);
                if let Some(frame) = frame {
                    let encoded = base64::engine::general_purpose::STANDARD.encode(&frame);
                    let _ = on_event.send(encoded);
                }
                sink.attach(on_event, attachment);
                if let Some(t) = through {
                    sink.replayed_through = t;
                }
            };
        }
        // Release the shard guard before `resize` re-locks it.
        drop(existing);
        // Replay done; now nudge the size so a full-screen program repaints.
        let _ = self.resize(session_id, cols, rows.saturating_add(1));
        let _ = self.resize(session_id, cols, rows);
        true
    }

    #[allow(clippy::too_many_arguments)]
    pub fn spawn(
        &self,
        session_id: String,
        working_directory: String,
        cols: u16,
        rows: u16,
        hook_port: u16,
        shell_only: bool,
        worktree_name: Option<String>,
        settings_path: Option<String>,
        mcp_config_path: Option<String>,
        // Continuity (Node-gated): the bundled continuity plugin dir, passed to
        // `claude --plugin-dir <dir>` when Some. Additive only -- None changes nothing.
        plugin_dir: Option<String>,
        // Conduit's own bundled skill plugins (`conduit`, `conduit-machines`): one more
        // `--plugin-dir` each. Empty changes nothing.
        extra_plugin_dirs: Vec<String>,
        system_prompt_file: Option<String>,
        initial_prompt: Option<String>,
        account_config_dir: Option<String>,
        agent: crate::agent::AgentId,
        suppress_remote: bool,
        // Switch off the agent's own shared memory: a private or an isolated session
        // (`session_doors::Doors::own_memory_off`; see `private_session_env`). Not privacy:
        // the phone and the work record decide that elsewhere.
        own_memory_off: bool,
        // The session gets the docs server (memory stage 3). Codex takes it through `-c`
        // overrides and its key through the environment (`codex_memory_overrides`).
        memory_docs: bool,
        opencode: Option<crate::agent::OpenCodeSpawnConfig>,
        // Hermes: the per-session managed-config overlay (status hooks, and the endpoint
        // block when provider routing is on). None = spawn untouched.
        hermes: Option<crate::hermes::HermesSpawnConfig>,
        is_conductor: bool,
        model: Option<String>,
        effort: Option<String>,
        resume_token: Option<String>,
        // Add `--strict-mcp-config` alongside `mcp_config_path`, restricting the session to
        // exactly that file's servers. Set only when the session has its own MCP allowlist
        // (Feature C); false keeps the pre-allowlist inheritance behavior.
        strict_mcp: bool,
        // MCP servers this session must not call (`--disallowedTools mcp__<name>`): the
        // connected services, for a private session. Empty for everyone else.
        denied_mcp: Vec<String>,
        // IDE announce: this session's own WS/MCP server port (None = not announcing).
        // POSIX rides build_script's export line (the tmux boundary); Windows rides
        // cmd.env (no tmux there).
        ide_port: Option<u16>,
        // None = headless: start (or find) the session with no terminal attached. A terminal
        // attaches later by calling spawn again with a channel.
        on_event: Option<Channel<String>>,
        attachment: Option<String>,
    ) -> Result<(), String> {
        let _lifecycle = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        // Already running → re-attach the live reader to the new channel rather than
        // spawning a second process. `pty_spawn` normally takes `reattach` before any of its
        // setup; this is the fallback for a session that went live between that check and
        // here.
        match on_event.as_ref() {
            Some(ch) => {
                if self.reattach_locked(&session_id, cols, rows, ch.clone(), attachment.clone()) {
                    return Ok(());
                }
            }
            // A headless call on a live session must leave whoever is attached attached, and
            // must not nudge the size: this early return is what makes a background
            // "make sure it is running" call safe.
            None => {
                if self.sessions.contains_key(&session_id) {
                    return Ok(());
                }
            }
        }

        let began = crate::fleet::now_ms();
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("openpty: {e}"))?;

        let adapter = crate::agent::adapter_for(agent);
        // Codex's memory overrides (memory stage 3): the docs server, and its own memories
        // off for a private session. Empty for every other agent.
        let codex_config = if agent == crate::agent::AgentId::Codex && !shell_only {
            let url = memory_docs
                .then(|| crate::docs_mcp::session_url_without_key(&session_id))
                .flatten();
            crate::agent::codex_memory_overrides(url.as_deref(), own_memory_off)
        } else {
            Vec::new()
        };

        // The prompt rides a file, never the command line (see `write_prompt_file_in`). A
        // spawn without one clears any file a spawn that never ran its script left behind,
        // so a prompt is never delivered twice.
        let initial_prompt = initial_prompt.map(first_prompt);
        let prompt_file = match initial_prompt.as_deref() {
            _ if shell_only => None,
            Some(p) => write_prompt_file_in(&crate::store::data_dir(), &session_id, p),
            None => {
                remove_prompt_file(&session_id);
                None
            }
        };

        // Resolve --resume / transcript_exists against the SELECTED account's transcript
        // store (Feature 2 lever), not Conduit's own default env. Falls back to the
        // process-env CLAUDE_CONFIG_DIR / ~/.claude when no account is pinned.
        let projects_dir = account_config_dir
            .as_ref()
            .map(|d| PathBuf::from(d).join("projects"))
            .or_else(claude_projects_dir);

        // Cold spawn only: the re-attach fast-path above returns before reaching here, so
        // a live session is never "resumed" out from under itself. The agent command
        // resumes/pins the session AND applies worktree/settings.
        //
        // Windows: route through cmd.exe -- it resolves the agents' `.cmd` shims via
        // PATHEXT, and `/K` runs our command then keeps the shell interactive (the
        // analogue of the POSIX `exec zsh -i -l` keep-alive). cwd and env are applied
        // natively by CommandBuilder below, so the inner command is just the agent
        // invocation (no `cd`, no `export`), which sidesteps cmd's command-line quoting.
        #[cfg(windows)]
        let mut cmd = {
            let shell = std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_string());
            let mut cmd = CommandBuilder::new(shell);
            if !shell_only {
                let inner = build_script_win(
                    adapter.as_ref(),
                    &session_id,
                    worktree_name.as_deref(),
                    settings_path.as_deref(),
                    mcp_config_path.as_deref(),
                    plugin_dir.as_deref(),
                    &extra_plugin_dirs,
                    system_prompt_file.as_deref(),
                    initial_prompt.as_deref(),
                    prompt_file.as_deref(),
                    projects_dir.as_deref(),
                    model.as_deref(),
                    effort.as_deref(),
                    resume_token.as_deref(),
                    strict_mcp,
                    &denied_mcp,
                    &codex_config,
                );
                // Never pass `inner` itself: a quoted argument inside it does not survive
                // cmd's re-parse (see `write_spawn_script`). Route through a generated
                // batch file whose caret-escaped path is the only token on the command
                // line, so nothing here needs quoting at all. The fallback keeps a
                // quote-free invocation working if the write fails.
                let arg = match write_spawn_script(&session_id, &inner) {
                    Some(path) => cmd_caret_escape(&path),
                    None => inner,
                };
                cmd.args(["/K", arg.as_str()]);
            }
            // shell_only: a bare `cmd.exe` in the cwd is already an interactive shell.
            cmd
        };

        #[cfg(windows)]
        let tmux_wrapped = false;
        #[cfg(not(windows))]
        let mut tmux_wrapped = false;

        #[cfg(not(windows))]
        let mut cmd = {
            let shell = login_shell();
            let inner = if shell_only {
                format!(
                    "{sudo}cd {dir} 2>/dev/null; {prompt}exec {shell} -i -l",
                    sudo = companion_sudo_env(&session_id),
                    dir = shell_quote(&working_directory),
                    prompt = self.shell_prompt_prefix(&shell),
                    shell = shell,
                )
            } else {
                // The account redirect and the adapter's env overrides must ride the script
                // itself: under tmux, `cmd.env` (below) reaches only the tmux CLIENT, and the
                // server forks every pane from its own environment -- so a session pinned to
                // a non-default account silently ran under the default one.
                let mut session_env: Vec<(String, String)> = adapter
                    .env_overrides()
                    .into_iter()
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect();
                if let Some(dir) = account_config_dir.as_deref() {
                    session_env
                        .extend(crate::agent::with_real_tool_homes(adapter.account_env(dir)));
                }
                // Continuity identity must ride the export line too: `cmd.env` below
                // dies at the tmux server boundary, and continuity would fall back to
                // an unsalted cwd-hash label.
                session_env.extend(continuity_env(&session_id, plugin_dir.is_some()));
                session_env.extend(self.preference_env(agent));
                session_env.extend(private_session_env(agent, own_memory_off));
                // Secrets and per-session config: a 0600 file the script sources, never the
                // command line (which `ps` shows) and never the tmux server's environment.
                let secrets = agent_secret_env(
                    agent,
                    memory_docs,
                    &session_id,
                    opencode.as_ref(),
                    hermes.as_ref(),
                );
                let warm = self
                    .persistence_active()
                    .is_some_and(|tmux| crate::tmux::has_session(tmux, &session_id));
                let source = env_delivery(&secrets, warm, |env| write_env_file(&session_id, env));
                let script = build_script(
                    adapter.as_ref(),
                    &session_id,
                    hook_port,
                    &working_directory,
                    &shell,
                    worktree_name.as_deref(),
                    settings_path.as_deref(),
                    mcp_config_path.as_deref(),
                    plugin_dir.as_deref(),
                    &extra_plugin_dirs,
                    system_prompt_file.as_deref(),
                    initial_prompt.as_deref(),
                    prompt_file.as_deref(),
                    projects_dir.as_deref(),
                    model.as_deref(),
                    effort.as_deref(),
                    resume_token.as_deref(),
                    strict_mcp,
                    &denied_mcp,
                    ide_port,
                    &codex_config,
                );
                // The fallback PATH rides the same line, so an agent that detection found in
                // `~/.local/bin` (or nvm, bun...) also starts when the login shell's own
                // PATH lacks that folder.
                format!(
                    "{}{}{}{source}{script}",
                    crate::agent::posix_path_fallback(),
                    sudo_path_export(),
                    env_export_prefix(&session_env)
                )
            };
            // Persistence: run `inner` inside a tmux session named after this session id,
            // so the agent survives the app quitting. `new-session -A` is attach-or-create,
            // which makes resume conditional for free -- on create tmux runs `inner` (with
            // whatever `--resume` flag the adapter built into it); on attach tmux ignores
            // the command, so a live agent is never resumed out from under itself.
            //
            // Falls through to the direct spawn when tmux is missing or the setting is off,
            // so the unpersisted path stays byte-for-byte what it is today.
            let inner = match self.persistence_active() {
                Some(tmux) => {
                    // Asked BEFORE the wrap, because `new-session -A` erases the difference:
                    // afterwards there is no way to tell an attach from a create. A warm
                    // reattach must NOT replay the scrollback snapshot -- tmux is about to
                    // repaint the same content, and replaying would print it twice.
                    if crate::tmux::has_session(tmux, &session_id) {
                        self.warm_spawns.insert(session_id.clone(), ());
                    }
                    tmux_wrapped = true;
                    crate::tmux::wrap_command(
                        tmux,
                        Some(&crate::tmux::conf_path()),
                        &crate::tmux::session_name(&session_id),
                        &working_directory,
                        &inner,
                    )
                }
                None => inner,
            };
            let mut cmd = CommandBuilder::new(&shell);
            cmd.args(["-i", "-l", "-c", inner.as_str()]);
            cmd
        };

        cmd.cwd(&working_directory);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        // Launching Conduit via a package manager (e.g. `pnpm tauri dev`) leaks
        // `npm_config_prefix` into our env; nvm then refuses to initialize in the
        // login shell ("not compatible with the npm_config_prefix environment
        // variable") and `claude` falls off PATH. Strip it from the child env so the
        // shell's nvm works regardless of how Conduit itself was launched.
        cmd.env_remove("npm_config_prefix");
        // §7.3 research lever: route the CONDUCTOR's native Task subagents (the
        // §3-preferred path over fleet_spawn for homogeneous Claude parallelism) to Haiku
        // -- a documented 40-70% saving on multi-agent workflows. Scoped to the Conductor
        // only; a worker that is itself a specialist may need a stronger subagent model.
        if let Some((k, v)) = subagent_model_env(is_conductor) {
            cmd.env(k, v);
        }
        if !shell_only {
            cmd.env("CONDUIT_SESSION_ID", &session_id);
            cmd.env("CONDUIT_HOOK_PORT", hook_port.to_string());
            // Under tmux the env file carries the key: a value set on the tmux client stays in
            // the server's environment for every later session.
            if !tmux_wrapped {
                cmd.env(
                    "CONDUIT_HOOK_KEY",
                    crate::url_key::key(crate::url_key::HOOK, &session_id),
                );
            }
            // IDE announce. On Windows this is the real delivery path (no tmux). On
            // POSIX it only reaches the tmux CLIENT — the copy that matters rides
            // build_script's export line — but setting it here too keeps the direct
            // (persistence-off) spawn correct with zero extra branching.
            if let Some(p) = ide_port {
                cmd.env("CLAUDE_CODE_SSE_PORT", p.to_string());
                cmd.env("ENABLE_IDE_INTEGRATION", "true");
            }
            // The port ABOVE is fixed for this session's lifetime; the path below is how
            // it stays correct anyway. Hook commands source this file before posting, so a
            // session that outlives an app restart onto a different port finds the live
            // one instead of posting into a closed socket. See `hooks::write_endpoint_file`.
            cmd.env(
                "CONDUIT_HOOK_ENDPOINT",
                crate::hooks::endpoint_file_path().as_os_str(),
            );
            // Continuity identity env: only set when a plugin dir was actually resolved
            // (i.e. continuity is on for this spawn -- see `continuity::continuity_enabled`).
            // SESSION_ID gives continuity a distinct identity per Conduit session; AGENT_ID
            // becomes continuity's presence label so the board can join presence to a card.
            if plugin_dir.is_some() {
                cmd.env("CONTINUITY_SESSION_ID", &session_id);
                cmd.env("CONTINUITY_AGENT_ID", &session_id);
            }
            for (k, v) in adapter.env_overrides() {
                cmd.env(k, v);
            }
            for (k, v) in self.preference_env(agent) {
                cmd.env(k, v);
            }
            // Never under tmux: see `private_client_env`. Windows has no tmux, so this is
            // what reaches the agent there.
            for (k, v) in private_client_env(agent, own_memory_off, tmux_wrapped)
                .into_iter()
                .chain(memory_client_env(
                    agent,
                    memory_docs,
                    &session_id,
                    tmux_wrapped,
                ))
            {
                cmd.env(k, v);
            }
            if adapter.id() == crate::agent::AgentId::Codex {
                cmd.env(
                    "CONDUIT_CODEX_HOOK_RELAY",
                    crate::hooks::codex_hook_relay_path()
                        .to_string_lossy()
                        .as_ref(),
                );
            }
            // Route OpenCode to the configured local/self-hosted provider:
            // an inline config env var that outranks the user's opencode.json files, plus
            // the endpoint key in its own env var (referenced from the config as
            // {env:CONDUIT_OC_APIKEY}). Never in a config file; under tmux the values ride the
            // session's env file, which the script removes once it has read it.
            // Under tmux the env file carries these (`agent_secret_env`); a value set on the
            // tmux client would stay on the server for every later session.
            if let Some(oc) = opencode.as_ref().filter(|_| !tmux_wrapped) {
                cmd.env("OPENCODE_CONFIG_CONTENT", &oc.config_json);
                if let Some(key) = &oc.api_key {
                    cmd.env("CONDUIT_OC_APIKEY", key);
                }
            }
            // Hermes: point this session at its own managed-scope overlay. Hermes
            // deep-merges that file's leaves on top of the user's config.yaml and leaves
            // every sibling key theirs, so this installs Conduit's status hooks (and, when
            // routing is on, the endpoint) without writing a byte to the user's Hermes
            // home. Keys are never written into that file -- every one of them rides in an
            // environment variable the file merely NAMES, so the secret lives in this
            // process env (under tmux: the session's env file, removed once read).
            if let Some(h) = hermes.as_ref().filter(|_| !tmux_wrapped) {
                cmd.env(crate::hermes::MANAGED_DIR_ENV, &h.managed_dir);
                // The ACTIVE endpoint's key goes in the PROVIDER's own variable name, not a
                // Conduit-private one: Hermes' startup credential gate only reads the
                // canonical names. See `hermes::key_env_var`.
                if let Some((var, key)) = &h.api_key {
                    cmd.env(var, key);
                }
                // One variable per POOLED endpoint, each named by that entry's own
                // `key_env`. This is the mechanism `key_env_var` documents as the one that
                // works for a named provider entry, and it is what lets a mid-session
                // `/model --provider` reach a second endpoint with a different key.
                for (var, key) in &h.pool_keys {
                    cmd.env(var, key);
                }
            }
            // Select the pinned account (Feature 1/2) without disturbing the user's default
            // agent. The account->env mapping now lives behind `ProviderAdapter::account_env`
            // (the multi-account extension seam): Claude and Antigravity redirect
            // HOME/USERPROFILE to the profile root (see `agent::claude_profile_env` for why),
            // every other adapter returns nothing. Behavior is byte-identical to the block
            // this replaced. Values are path-derived account identifiers -- never logged.
            if let Some(dir) = account_config_dir.as_deref() {
                for (k, v) in crate::agent::with_real_tool_homes(adapter.account_env(dir)) {
                    cmd.env(k, v);
                }
            }
        }

        // Take the reader/writer from the master BEFORE spawning the child, so a failure
        // here can't orphan an already-spawned process tree.
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("clone reader: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("take writer: {e}"))?;

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("spawn: {e}"))?;

        drop(pair.slave); // so the reader gets EOF when the child exits

        let subscribers: Subscribers = Arc::new(Mutex::new(Vec::new()));
        let subs_for_reader = subscribers.clone();
        let sink: Sink = Arc::new(Mutex::new(match on_event {
            Some(ch) => SinkState::attached(ch, attachment),
            None => SinkState::default(),
        }));
        let output = Arc::new(RingBuffer::new(OUTPUT_RING_BYTES));
        let output_for_reader = output.clone();
        let suppress_flag = Arc::new(AtomicBool::new(suppress_remote));
        let suppress_for_reader = suppress_flag.clone();

        if self.warm_spawns.contains_key(&session_id) {
            self.cold_starts.remove(&session_id);
        } else {
            self.cold_starts.insert(session_id.clone(), began);
        }
        self.saved_generation.remove(&session_id);
        self.sessions.insert(
            session_id.clone(),
            Mutex::new(PtySession {
                writer,
                master: pair.master,
                child,
                sink: sink.clone(),
                subscribers: subscribers.clone(),
                next_sub_id: Arc::new(AtomicU64::new(0)),
                size: Arc::new((AtomicU16::new(cols), AtomicU16::new(rows))),
                output,
                suppress_remote: suppress_flag,
                held_snapshot: None,
                tmux_wrapped,
            }),
        );

        // Cold restore, pushed through the SAME sink as live output and before the reader
        // thread starts — so it is the first frame the terminal receives and can never
        // interleave with what the agent prints next. Doing this from the frontend after
        // the spawn call returns would race exactly there.
        //
        // Nothing is emitted for a warm reattach: tmux repaints the pane itself, and a
        // replay on top of that would show the same screen twice.
        if let Some(snapshot) = self.take_cold_scrollback(&session_id) {
            let attached = sink.lock().map(|s| s.channel.is_some()).unwrap_or(false);
            if attached {
                let encoded = base64::engine::general_purpose::STANDARD.encode(&snapshot);
                let _ = sink.lock().map(|s| {
                    if let Some(ch) = s.channel.as_ref() {
                        let _ = ch.send(encoded);
                    }
                });
            } else if let Some(entry) = self.sessions.get(&session_id) {
                // Headless: no terminal to send it to, so keep it for the first attach.
                if let Ok(mut session) = entry.lock() {
                    session.held_snapshot = Some(snapshot);
                }
            }
        }

        // The reader self-reaps its map entry when the child exits on its own (below), so
        // hand it a clone of the session map and this id. Windows-only: macOS keeps its
        // current behavior so active native development is not disturbed.
        #[cfg(windows)]
        let sessions_for_reader = self.sessions.clone();
        #[cfg(windows)]
        let sid_for_reader = session_id.clone();

        // Two threads per session. The READER does blocking reads into the ring buffer and
        // hands the raw bytes over; the FLUSHER coalesces them (see `OUTPUT_FRAME`) and
        // sends each batch to the current sink. Sink state never ends either loop: only a
        // read EOF/error ends the reader, and the flusher drains what is left and follows.
        let (out_tx, out_rx) = std::sync::mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            let engine = base64::engine::general_purpose::STANDARD;
            // Detach the sink after a long run of failed sends (dead channel that was
            // never re-attached, never detached via a clean window close, never killed)
            // — a safety net so a stuck Channel doesn't retry forever. This never ends
            // the loop: the child may still be alive, so send failure only clears the
            // sink (see the `SinkSend::Failed` arm of the `send_batch_to_sink` match
            // below). Resets on any successful
            // send, so reload gaps don't trip it.
            let mut consecutive_fails: u32 = 0;
            let mut last_flush: Option<std::time::Instant> = None;
            // Stream offset of the next batch's first byte. Every byte the reader pushes to
            // the ring is queued to this thread in order, so this equals the ring's total
            // at the batch start.
            let mut offset: u64 = 0;
            while let Some(batch) = next_output_batch(&out_rx, last_flush, OUTPUT_FRAME) {
                let batch_start = offset;
                offset += batch.len() as u64;
                last_flush = Some(std::time::Instant::now());
                let encoded = engine.encode(&batch);
                // Remote (bridge) fan-out is suppressed for a siloed session so its
                // output never leaves the machine via a paired phone; the desktop sink
                // below still receives everything (the human reads the silo directly).
                if !suppress_for_reader.load(Ordering::Relaxed) {
                    if let Ok(mut subs) = subs_for_reader.lock() {
                        broadcast(&mut subs, &encoded);
                    }
                }
                match send_batch_to_sink(&sink, &batch, batch_start, encoded) {
                    SinkSend::Ok => consecutive_fails = 0,
                    SinkSend::Detached => {} // window closed; ring buffer + scrollback keep running
                    SinkSend::Failed => {
                        consecutive_fails += 1;
                        if consecutive_fails > 2000 {
                            // The channel is dead but the child is alive: detach instead of the
                            // old `break` that left a zombie entry whose next spawn re-attached
                            // to silence.
                            if let Ok(mut s) = sink.lock() {
                                s.detach();
                            }
                            consecutive_fails = 0;
                        }
                    }
                }
            }
            let enc_notice = engine.encode(EXIT_NOTICE);
            if !suppress_for_reader.load(Ordering::Relaxed) {
                if let Ok(mut subs) = subs_for_reader.lock() {
                    broadcast(&mut subs, &enc_notice);
                }
            }
            // Flag and send under one hold: a terminal attaching later reads the flag and
            // puts the notice in its own first frame (see `first_frame_decision`).
            if let Ok(mut s) = sink.lock() {
                s.exited = true;
                if let Some(ch) = s.channel.as_ref() {
                    let _ = ch.send(enc_notice);
                }
            }
        });

        thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            // Only a real read EOF/error sets this — sink/channel state never ends the
            // loop, and neither does the flusher (it only stops after this thread does).
            let child_exited;
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => {
                        child_exited = true;
                        break;
                    }
                    Ok(n) => {
                        output_for_reader.push(&buf[..n]);
                        let _ = out_tx.send(buf[..n].to_vec());
                    }
                }
            }
            // Dropping the sender lets the flusher drain what is left, then print the
            // exit notice after it -- never before the agent's last output.
            drop(out_tx);
            // Free the dead session's handles/buffers and let a re-spawn of this id
            // cold-start instead of re-attaching a dead PTY. Only on a real child exit.
            // Windows-only so macOS behavior is untouched (see the clones above).
            #[cfg(windows)]
            if child_exited {
                if let Some((_, m)) = sessions_for_reader.remove(&sid_for_reader) {
                    if let Ok(mut s) = m.lock() {
                        let _ = s.child.wait();
                    }
                }
            }
            #[cfg(not(windows))]
            let _ = child_exited; // reap is Windows-only; consume here to avoid a warning
        });

        Ok(())
    }

    pub fn write(&self, session_id: &str, data: &str) -> Result<(), String> {
        let entry = self
            .sessions
            .get(session_id)
            .ok_or_else(|| "no such session".to_string())?;
        let mut session = entry.lock().map_err(|_| "lock poisoned".to_string())?;
        session
            .writer
            .write_all(data.as_bytes())
            .map_err(|e| format!("write: {e}"))?;
        session.writer.flush().map_err(|e| format!("flush: {e}"))?;
        Ok(())
    }

    /// Input from a PERSON: the desktop's `pty_write` and a phone's `input`. Written at
    /// once, exactly like `write` -- keystroke order is the order of these calls -- and
    /// also shown to the session's input gate so machine writers know someone is typing.
    pub fn write_human(&self, session_id: &str, data: &str) -> Result<(), String> {
        if let Ok(mut gate) = self.gates.entry(session_id.to_string()).or_default().lock() {
            gate.human(data.as_bytes(), std::time::Instant::now());
        }
        self.write(session_id, data)
    }

    /// Whether text typed into this session now reaches its agent as typed. False while
    /// tmux's client is still starting: until it has put the terminal in raw mode an Enter
    /// arrives as a new line (measured, tmux 3.6), and its first output comes after that.
    pub fn listening(&self, session_id: &str) -> bool {
        self.sessions
            .get(session_id)
            .and_then(|e| {
                let s = e.lock().ok()?;
                Some(!s.tmux_wrapped || s.output.generation() > 0)
            })
            .unwrap_or(true)
    }

    /// Wait for [`Self::listening`], at most `limit`. Blocks the calling thread.
    pub fn wait_listening(&self, session_id: &str, limit: Duration) -> bool {
        wait_until(limit, || self.listening(session_id))
    }

    /// How much longer a machine write into this session should hold.
    pub fn machine_wait(&self, session_id: &str) -> Duration {
        self.machine_wait_with(
            session_id,
            crate::input_gate::quiet(),
            crate::input_gate::draft_limit(),
        )
    }

    fn machine_wait_with(&self, session_id: &str, quiet: Duration, draft: Duration) -> Duration {
        self.gates
            .get(session_id)
            .and_then(|g| {
                g.lock()
                    .ok()
                    .map(|g| g.wait(std::time::Instant::now(), quiet, draft))
            })
            .unwrap_or(Duration::ZERO)
    }

    /// Input from a MACHINE that pastes and submits (`fleet_send`, worker news). Waits
    /// until the person has stopped typing in this terminal, for at most `limit`, then
    /// writes. `Held` means the limit passed first and nothing was written.
    ///
    /// Blocks the calling thread, so never call it from a sync Tauri command.
    pub fn write_machine(
        &self,
        session_id: &str,
        data: &str,
        limit: Duration,
    ) -> Result<MachineWrite, String> {
        self.write_machine_with(
            session_id,
            data,
            limit,
            crate::input_gate::quiet(),
            crate::input_gate::draft_limit(),
        )
    }

    /// `write_machine` with the gate's two limits passed in, so tests need neither the
    /// real seconds nor a process-wide environment variable.
    fn write_machine_with(
        &self,
        session_id: &str,
        data: &str,
        limit: Duration,
        quiet: Duration,
        draft: Duration,
    ) -> Result<MachineWrite, String> {
        const POLL: Duration = Duration::from_millis(50);
        let started = std::time::Instant::now();
        loop {
            if !self.has(session_id) {
                return Err("no such session".to_string());
            }
            let wait = if self.listening(session_id) {
                self.machine_wait_with(session_id, quiet, draft)
            } else {
                POLL
            };
            if wait.is_zero() {
                self.write(session_id, data)?;
                return Ok(MachineWrite::Sent);
            }
            if started.elapsed() >= limit {
                return Ok(MachineWrite::Held);
            }
            thread::sleep(wait.min(POLL));
        }
    }

    /// A session backed by a real PTY running `argv`, for tests that need bytes to arrive
    /// somewhere. Returns everything the program writes back.
    #[cfg(all(test, unix))]
    pub(crate) fn insert_test_session(&self, session_id: &str, argv: &[&str]) -> Receiver<String> {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");
        let mut cmd = CommandBuilder::new(argv[0]);
        cmd.args(&argv[1..]);
        let child = pair.slave.spawn_command(cmd).expect("spawn");
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().expect("reader");
        let writer = pair.master.take_writer().expect("writer");
        let (tx, rx) = sync_channel::<String>(1024);
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0
                    || tx
                        .send(String::from_utf8_lossy(&buf[..n]).into_owned())
                        .is_err()
                {
                    break;
                }
            }
        });
        self.sessions.insert(
            session_id.to_string(),
            Mutex::new(PtySession {
                writer,
                master: pair.master,
                child,
                sink: Arc::new(Mutex::new(SinkState::default())),
                subscribers: Arc::new(Mutex::new(Vec::new())),
                next_sub_id: Arc::new(AtomicU64::new(0)),
                size: Arc::new((AtomicU16::new(80), AtomicU16::new(24))),
                output: Arc::new(RingBuffer::new(4096)),
                suppress_remote: Arc::new(AtomicBool::new(false)),
                held_snapshot: None,
                tmux_wrapped: false,
            }),
        );
        rx
    }

    /// Recent (ANSI-stripped) terminal output for a session, for `fleet_peek`.
    /// None if the session isn't running.
    pub fn recent_output(&self, session_id: &str, max_bytes: usize) -> Option<String> {
        let entry = self.sessions.get(session_id)?;
        let session = entry.lock().ok()?;
        Some(session.output.tail_string(max_bytes))
    }

    pub fn resize(&self, session_id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let entry = self
            .sessions
            .get(session_id)
            .ok_or_else(|| "no such session".to_string())?;
        let session = entry.lock().map_err(|_| "lock poisoned".to_string())?;
        session
            .master
            .resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("resize: {e}"))?;
        session.size.0.store(cols, Ordering::SeqCst);
        session.size.1.store(rows, Ordering::SeqCst);
        Ok(())
    }

    /// Attach an extra output consumer (a bridge connection) to a live session.
    /// Returns a receiver of base64 frames plus an id to detach with, or None if the
    /// session isn't running. Buffer is bounded — see `broadcast` for drop semantics.
    pub fn subscribe(&self, session_id: &str) -> Option<(u64, Receiver<String>)> {
        let entry = self.sessions.get(session_id)?;
        let session = entry.lock().ok()?;
        // A siloed session is never streamed to a remote (mobile-bridge) viewer.
        if session.suppress_remote.load(Ordering::Relaxed) {
            return None;
        }
        let id = session.next_sub_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = sync_channel(SUBSCRIBER_BUFFER);
        session.subscribers.lock().ok()?.push((id, tx));
        Some((id, rx))
    }

    /// Flip a running session's remote-stream suppression (Feature 4 silo). Setting it true
    /// also drops any existing bridge subscribers, so marking a *running* session sensitive
    /// immediately stops a paired phone from receiving further output. No-op if not running.
    pub fn set_remote_suppressed(&self, session_id: &str, suppress: bool) {
        if let Some(entry) = self.sessions.get(session_id) {
            if let Ok(session) = entry.lock() {
                session.suppress_remote.store(suppress, Ordering::Relaxed);
                if suppress {
                    if let Ok(mut subs) = session.subscribers.lock() {
                        subs.clear();
                    }
                }
            }
        }
    }

    /// Detach a previously-subscribed consumer. No-op if the session or id is gone.
    pub fn unsubscribe(&self, session_id: &str, sub_id: u64) {
        if let Some(entry) = self.sessions.get(session_id) {
            if let Ok(session) = entry.lock() {
                if let Ok(mut subs) = session.subscribers.lock() {
                    subs.retain(|(id, _)| *id != sub_id);
                }
            }
        }
    }

    /// Current (cols, rows) of a running session, so a freshly-attached remote viewer
    /// can match the desktop's size instead of resizing the shared PTY. None if gone.
    pub fn session_size(&self, session_id: &str) -> Option<(u16, u16)> {
        let entry = self.sessions.get(session_id)?;
        let session = entry.lock().ok()?;
        Some((
            session.size.0.load(Ordering::SeqCst),
            session.size.1.load(Ordering::SeqCst),
        ))
    }

    /// The root of a live session's process tree, for `agent_activity`: the PTY child
    /// (cmd.exe on Windows, the login shell on a direct POSIX spawn) or, under tmux, the
    /// pane's process -- there the PTY child is only a tmux client and the agent belongs to
    /// the tmux server. None if the session is not running here.
    pub fn session_root_pid(&self, session_id: &str) -> Option<u32> {
        #[cfg(not(windows))]
        if let Some(tmux) = self.tmux_path() {
            if let Some(pid) = crate::tmux::pane_pid(tmux, session_id) {
                return Some(pid);
            }
        }
        self.registry_root_pid(session_id)
    }

    /// [`Self::session_root_pid`], or `None` when tmux did not say. Its client's own pid has
    /// no children, so in place of an answer it would read as "the agent is gone".
    pub fn pane_root_pid(&self, session_id: &str) -> Option<u32> {
        #[cfg(not(windows))]
        if self.under_tmux(session_id) {
            return crate::tmux::pane_pid(self.tmux_path()?, session_id);
        }
        self.session_root_pid(session_id)
    }

    #[cfg(not(windows))]
    fn under_tmux(&self, session_id: &str) -> bool {
        self.sessions
            .get(session_id)
            .is_some_and(|e| e.lock().is_ok_and(|s| s.tmux_wrapped))
    }

    /// Wait for the session to have a process, at most `limit`. Blocks the calling thread.
    pub fn wait_process(&self, session_id: &str, limit: Duration) -> bool {
        wait_until(limit, || self.sessions.contains_key(session_id))
    }

    /// Ids of all currently-running sessions (for the bridge `list` message).
    pub fn session_ids(&self) -> Vec<String> {
        self.sessions.iter().map(|e| e.key().clone()).collect()
    }

    /// Persist every live session's recent output as a cold-restore snapshot.
    ///
    /// Called on a slow timer and once more at quit. Cheap enough to be unconditional: the
    /// buffer is already in memory, and the write is a few hundred kilobytes per session.
    pub fn save_scrollback(&self) {
        for entry in self.sessions.iter() {
            let Ok(session) = entry.value().lock() else {
                continue;
            };
            let generation = session.output.generation();
            if self.saved_generation.get(entry.key()).map(|g| *g) == Some(generation) {
                continue; // nothing new since the last write
            }
            let bytes = session.output.tail_bytes(crate::scrollback::MAX_BYTES);
            if bytes.is_empty() {
                continue;
            }
            crate::scrollback::save(entry.key(), &bytes);
            self.saved_generation
                .insert(entry.key().clone(), generation);
        }
    }

    /// The scrollback to replay for a session that has just spawned, if any.
    ///
    /// Returns `None` for a warm reattach, since tmux is about to repaint the pane itself.
    /// CONSUMES the answer: a session is cold once, and a second call within the same run
    /// (a re-attach, a remount) must not replay the snapshot again on top of live output.
    pub fn take_cold_scrollback(&self, session_id: &str) -> Option<Vec<u8>> {
        if self.warm_spawns.remove(session_id).is_some() {
            return None;
        }
        let snapshot = crate::scrollback::load(session_id)?;
        // Consumed by deleting it: the next save (seconds away, on the flush timer) rewrites
        // it from the live buffer, and in between a crash simply costs one cold restore its
        // scrollback rather than replaying stale content twice.
        crate::scrollback::remove(session_id);
        Some(snapshot)
    }

    /// What a terminal attaching to this live session must be sent first, and (without
    /// tmux only) the stream offset that replay reaches. Takes the held snapshot, so only
    /// the first attach gets it. `exited` is the sink's flag, read by the caller under the
    /// sink lock. Lock order: session -> sink -> ring.
    fn attach_frame(session: &mut PtySession, exited: bool) -> (Option<Vec<u8>>, Option<u64>) {
        let (ring, total) = session.output.snapshot(crate::scrollback::MAX_BYTES);
        let held = session.held_snapshot.take();
        let through = if session.tmux_wrapped {
            None
        } else {
            Some(total)
        };
        (
            first_frame_decision(held, session.tmux_wrapped, &ring, exited),
            through,
        )
    }

    /// The bytes a terminal that has just attached to a RUNNING session must be sent before
    /// the winsize nudge (see `first_frame_decision`).
    #[cfg(all(test, unix))]
    pub fn first_frame_for_attach(&self, session_id: &str) -> Option<Vec<u8>> {
        let entry = self.sessions.get(session_id)?;
        let mut session = entry.lock().ok()?;
        let exited = session.sink.lock().map(|s| s.exited).unwrap_or(false);
        Self::attach_frame(&mut session, exited).0
    }

    /// Detach a session's desktop consumer (its window closed). The PTY, tmux session and
    /// reader thread all keep running; the next `pty_spawn` re-attaches warm. Called from
    /// `lib.rs`'s `on_window_event` `Destroyed` arm for every session belonging to the
    /// window's profile.
    pub fn detach(&self, session_id: &str) {
        if let Some(entry) = self.sessions.get(session_id) {
            if let Ok(s) = entry.lock() {
                if let Ok(mut sink) = s.sink.lock() {
                    sink.detach();
                }
            }
        }
    }

    /// Detach only if `attachment` is still the one that installed the current sink. A
    /// terminal that unmounts and remounts quickly sends its detach AFTER the new
    /// terminal's spawn re-attached; an unconditional detach would silence the new one.
    /// True when it cleared the sink.
    pub fn detach_attachment(&self, session_id: &str, attachment: &str) -> bool {
        let Some(entry) = self.sessions.get(session_id) else {
            return false;
        };
        let Ok(s) = entry.lock() else {
            return false;
        };
        let Ok(mut sink) = s.sink.lock() else {
            return false;
        };
        sink.detach_if(attachment)
    }

    pub fn kill(&self, session_id: &str) {
        self.tear_down(session_id, Teardown::Destroy);
    }

    /// Hibernate: end this session's processes and free their memory, while leaving
    /// everything needed to bring it back — the session record, its transcript, and its
    /// scrollback snapshot. The session comes back exactly the way one reaped by
    /// `session_budget` does, or one whose tmux server was lost to a reboot: a cold spawn
    /// that replays the snapshot and resumes the agent.
    ///
    /// The distinction from `kill` is the whole feature. `kill` means DESTROY and deletes
    /// the snapshot; using it here would free the memory but throw away the scrollback the
    /// user was promised on their next launch.
    pub fn retire(&self, session_id: &str) {
        self.tear_down(session_id, Teardown::Retire);
    }

    /// Every shell id of `session`: the first one always, registered ones, and (with tmux)
    /// ones that only survive in a tmux server from a previous run. Deduplicated.
    pub fn shell_ids(&self, session: &str) -> Vec<String> {
        #[cfg(not(windows))]
        let tmux_names = self
            .tmux_path()
            .map(|t| crate::tmux::list_sessions(t))
            .unwrap_or_default();
        #[cfg(windows)]
        let tmux_names: Vec<String> = Vec::new();
        Self::shells_among(session, &self.session_ids(), &tmux_names)
    }

    /// `shell_ids` against an already-read registry and list of tmux session names.
    fn shells_among(session: &str, registry: &[String], tmux_names: &[String]) -> Vec<String> {
        let own = crate::tmux::session_name(session);
        let own = own.strip_prefix(crate::tmux::PREFIX).unwrap_or(&own);
        crate::shell_ids::collect(
            session,
            own,
            registry.iter().map(String::as_str),
            tmux_names
                .iter()
                .filter_map(|n| n.strip_prefix(crate::tmux::PREFIX)),
        )
    }

    /// The root pid of every live shell of each of `sessions`, for `busy_sessions`. A shell
    /// alive only in tmux (from a previous run, never re-attached) is found through its
    /// pane, the same way `session_root_pid` finds an agent; a shell that is running nowhere
    /// has no entry. One tmux call answers the whole batch: this runs on the auto-stop timer.
    pub fn shell_root_pids(&self, sessions: &[String]) -> HashMap<String, Vec<u32>> {
        #[cfg(not(windows))]
        let panes = self
            .tmux_path()
            .map(|t| crate::tmux::pane_pids(t))
            .unwrap_or_default();
        #[cfg(windows)]
        let panes: HashMap<String, u32> = HashMap::new();
        let tmux_names: Vec<String> = panes.keys().cloned().collect();
        let registry = self.session_ids();
        sessions
            .iter()
            .map(|session| {
                let roots = Self::shells_among(session, &registry, &tmux_names)
                    .iter()
                    .filter_map(|id| {
                        panes
                            .get(&crate::tmux::session_name(id))
                            .copied()
                            .or_else(|| self.registry_root_pid(id))
                    })
                    .collect();
                (session.clone(), roots)
            })
            .collect()
    }

    /// The PTY child's pid for a session registered in this run, ignoring tmux.
    fn registry_root_pid(&self, session_id: &str) -> Option<u32> {
        let entry = self.sessions.get(session_id)?;
        let session = entry.lock().ok()?;
        session.child.process_id()
    }

    /// DESTROY every shell of `session` (snapshots deleted, as `kill`).
    pub fn kill_shells(&self, session: &str) {
        for id in self.shell_ids(session) {
            self.kill(&id);
        }
    }

    /// RETIRE every shell of `session` (snapshots kept, as `retire`).
    pub fn retire_shells(&self, session: &str) {
        for id in self.shell_ids(session) {
            self.retire(&id);
        }
    }

    /// The one implementation behind `kill` and `retire`. They differ only in the two
    /// dispositions `Teardown` names, which is exactly why that decision is a tested table
    /// rather than a comment.
    fn tear_down(&self, session_id: &str, how: Teardown) {
        let _lifecycle = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        // Freshen the snapshot BEFORE dropping the PTY: after the entry is gone the live
        // buffer is unreachable, and a retire that saved nothing would come back to
        // whatever the slow flush timer last happened to write.
        if how.keeps_snapshot() {
            self.save_scrollback_for(session_id);
        }
        self.gates.remove(session_id);
        if let Some((_, m)) = self.sessions.remove(session_id) {
            if let Ok(mut session) = m.lock() {
                // Windows: child.kill() is TerminateProcess on cmd.exe only, which orphans
                // the real tree (cmd.exe -> node(agent) -> MCP servers / git / dev servers).
                // Kill the whole tree by PID first, while cmd.exe is still alive to be found.
                #[cfg(windows)]
                if let Some(pid) = session.child.process_id() {
                    use crate::NoWindow;
                    let _ = std::process::Command::new("taskkill")
                        .args(["/T", "/F", "/PID", &pid.to_string()])
                        .no_window()
                        .status();
                }
                let _ = session.child.kill();
                let _ = session.child.wait(); // reap so we don't leave a zombie
            }
        }
        // Both verbs kill the tmux session. For DESTROY it prevents stranding a session
        // (and its agent) running forever with nothing able to reattach; for RETIRE it IS
        // the point — killing the PTY alone would only detach the client, and the agent
        // would keep every byte of its memory. Deliberately asymmetric with `kill_all`,
        // which leaves tmux alone because persistence is its entire purpose.
        #[cfg(not(windows))]
        if let Some(tmux) = self.tmux_path() {
            crate::tmux::kill_session(tmux, session_id);
        }
        // The next spawn must be COLD either way, so it replays rather than assuming tmux
        // will repaint a pane that no longer exists.
        self.warm_spawns.remove(session_id);
        self.cold_starts.remove(session_id);
        self.saved_generation.remove(session_id);
        if !how.keeps_snapshot() {
            crate::scrollback::remove(session_id);
            remove_prompt_file(session_id);
            // DESTROY also ends the session's IDE server and removes its lock file —
            // pending diff reviews are answered DIFF_REJECTED first so claude's blocked
            // openDiff resolves instead of dangling. RETIRE deliberately keeps both:
            // the listener costs kilobytes, and the persisted port lets the resume
            // spawn hand the SAME env to a claude that may still be running under tmux.
            if let Some(h) = self.ide_host.get() {
                h.reject_all(session_id);
                h.stop_for_session(session_id);
            }
        }
    }

    /// Snapshot one session's scrollback now. `save_scrollback` does every session on a
    /// timer; this is the single-session form a retire needs.
    fn save_scrollback_for(&self, session_id: &str) {
        let Some(entry) = self.sessions.get(session_id) else {
            return;
        };
        let Ok(session) = entry.value().lock() else {
            return;
        };
        let bytes = session.output.tail_bytes(crate::scrollback::MAX_BYTES);
        if !bytes.is_empty() {
            crate::scrollback::save(session_id, &bytes);
        }
    }

    /// App quit. Drops every PTY and -- unlike `kill` -- deliberately leaves the tmux
    /// sessions alone, which is the entire point of persistence: the agents keep working
    /// and the next launch reattaches to them.
    ///
    /// The instinct when reading this is to make it consistent with `kill`. Don't; that
    /// would silently restore the old behavior where quitting kills every agent.
    pub fn kill_all(&self) {
        // Last chance to capture what each terminal was showing. On a normal quit tmux keeps
        // the session and the next launch reattaches warm, so this snapshot is never used --
        // it is here for the launch AFTER a reboot, when there is no tmux left to reattach
        // to and the snapshot is the only record of the screen.
        self.save_scrollback();
        // IDE lock files die with the process's listeners: leaving them would show dead
        // "Conduit" entries in other terminals' /ide menus until the next boot's sweep.
        // The agents themselves keep running under tmux; the next launch re-binds each
        // session's persisted port and rewrites its lock.
        if let Some(h) = self.ide_host.get() {
            h.remove_all_locks();
        }
        let ids: Vec<String> = self.sessions.iter().map(|e| e.key().clone()).collect();
        for id in ids {
            if let Some((_, m)) = self.sessions.remove(&id) {
                if let Ok(mut session) = m.lock() {
                    #[cfg(windows)]
                    if let Some(pid) = session.child.process_id() {
                        use crate::NoWindow;
                        let _ = std::process::Command::new("taskkill")
                            .args(["/T", "/F", "/PID", &pid.to_string()])
                            .no_window()
                            .status();
                    }
                    let _ = session.child.kill();
                    let _ = session.child.wait();
                }
            }
        }
    }
}

/// End a `std::process::Child` and everything it started, then reap it.
///
/// On Windows `Child::kill` is TerminateProcess on the immediate child only. Conduit's
/// headless `claude -p` children (titler, root chat) are `cmd.exe /C claude ...`, so a
/// plain kill ends the cmd.exe and leaves the real `claude` running. `taskkill /T` walks
/// the tree while the root is still alive to be found -- the same order `tear_down` uses.
pub(crate) fn kill_process_tree(child: &mut std::process::Child) {
    #[cfg(windows)]
    {
        use crate::NoWindow;
        let _ = std::process::Command::new("taskkill")
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .no_window()
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// True if a transcript named `<session_id>.jsonl` exists under any project-slug
/// subdirectory of `projects_dir`. Matching by the globally-unique UUID filename
/// means we never reproduce Claude's cwd-slug algorithm (so worktree cwds work too).
pub(crate) fn transcript_exists(session_id: &str, projects_dir: &Path) -> bool {
    let file = format!("{session_id}.jsonl");
    let Ok(entries) = fs::read_dir(projects_dir) else {
        return false;
    };
    entries
        .flatten()
        .any(|entry| entry.path().join(&file).exists())
}

/// `facts` with its Claude transcript filled in from the store (memory stage 4's mirror).
/// Only for a Claude session; never from anything a hook body says.
pub(crate) fn with_transcript(
    store: &crate::store::Store,
    mut facts: crate::memory_record::SessionFacts,
) -> crate::memory_record::SessionFacts {
    if facts.agent == "claude" {
        let conversation = store.claude_conversation_id(&facts.session_id);
        facts.transcript = session_projects_dir(store, &facts.session_id)
            .and_then(|dir| transcript_path(&conversation, &dir))
            .map(|p| p.to_string_lossy().into_owned());
        facts.conversation_id = Some(conversation);
    }
    facts
}

/// Path to `<session_id>.jsonl` under whichever project-slug dir holds it. None if absent.
pub(crate) fn transcript_path(session_id: &str, projects_dir: &Path) -> Option<PathBuf> {
    let file = format!("{session_id}.jsonl");
    fs::read_dir(projects_dir)
        .ok()?
        .flatten()
        .find_map(|entry| {
            let p = entry.path().join(&file);
            p.exists().then_some(p)
        })
}

/// §7.3: the env var/value pair to set on a Conductor spawn (`None` for a worker or any
/// non-Conductor session). Pulled out as a pure function since `CommandBuilder` has no
/// way to read its env back afterward, so this is the only part of the wiring that's
/// actually unit-testable -- the call site just applies whatever this returns.
pub(crate) fn subagent_model_env(is_conductor: bool) -> Option<(&'static str, &'static str)> {
    is_conductor.then_some(("CLAUDE_CODE_SUBAGENT_MODEL", "claude-haiku-4-5-20251001"))
}

/// Resolve Claude's transcript store: `$CLAUDE_CONFIG_DIR/projects` if set,
/// else `~/.claude/projects`. None when no home dir is available.
/// A session's Claude transcript store: its account's `<config_dir>/projects` when it runs
/// under a registered account, else the default store. Every per-session transcript reader
/// resolves through here, since a session on a non-default account writes elsewhere.
pub(crate) fn session_projects_dir(
    store: &crate::store::Store,
    session_id: &str,
) -> Option<PathBuf> {
    match store.session_account_config_dir(session_id) {
        Some(cfg) if !cfg.is_empty() => Some(PathBuf::from(cfg).join("projects")),
        _ => claude_projects_dir(),
    }
}

pub(crate) fn claude_projects_dir() -> Option<PathBuf> {
    match std::env::var("CLAUDE_CONFIG_DIR") {
        Ok(cfg) if !cfg.is_empty() => Some(PathBuf::from(cfg).join("projects")),
        _ => dirs::home_dir().map(|h| h.join(".claude").join("projects")),
    }
}

/// The user's login shell, for every POSIX spawn that runs `<shell> -i -l -c ...`.
///
/// `$SHELL` first, as before. When it is unset or names a shell that is not there (a GUI
/// launch with a scrubbed environment, a `.desktop` entry run by something other than the
/// session manager), Linux reads the account's own shell from `/etc/passwd` by the uid in
/// `/proc/self/status`. The last resort is per-platform: `/bin/zsh` is macOS's default
/// shell, but a stock Ubuntu has no zsh at all, so falling back to it there made every
/// session, agent probe and titler fail to start rather than run under the default shell.
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn login_shell() -> String {
    pick_login_shell(
        std::env::var("SHELL").ok(),
        passwd_shell(),
        cfg!(target_os = "macos"),
        |p| Path::new(p).is_file(),
    )
}

/// `login_shell` with every input injected. Pure.
#[cfg_attr(windows, allow(dead_code))]
fn pick_login_shell(
    env_shell: Option<String>,
    passwd_shell: Option<String>,
    macos: bool,
    exists: impl Fn(&str) -> bool,
) -> String {
    let usable = |s: &Option<String>| {
        s.as_deref()
            .map(str::trim)
            .filter(|s| s.starts_with('/') && exists(s))
            .map(str::to_string)
    };
    if let Some(s) = usable(&env_shell).or_else(|| usable(&passwd_shell)) {
        return s;
    }
    let defaults: &[&str] = if macos {
        &["/bin/zsh", "/bin/bash", "/bin/sh"]
    } else {
        &["/bin/bash", "/usr/bin/bash", "/bin/sh"]
    };
    defaults
        .iter()
        .find(|d| exists(d))
        .unwrap_or(&"/bin/sh")
        .to_string()
}

/// This account's shell from `/etc/passwd`, matched by the real uid. Linux only: macOS keeps
/// accounts in Directory Services, and its `/etc/passwd` lists only system users.
#[cfg_attr(windows, allow(dead_code))]
fn passwd_shell() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        let status = std::fs::read_to_string("/proc/self/status").ok()?;
        let passwd = std::fs::read_to_string("/etc/passwd").ok()?;
        passwd_shell_for(&status, &passwd)
    }
    #[cfg(not(target_os = "linux"))]
    {
        None
    }
}

/// The shell field of the `/etc/passwd` line whose uid is the real uid in `status`
/// (`/proc/self/status`'s `Uid:` line). Pure.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn passwd_shell_for(status: &str, passwd: &str) -> Option<String> {
    let uid = status
        .lines()
        .find_map(|l| l.strip_prefix("Uid:"))?
        .split_whitespace()
        .next()?;
    passwd.lines().find_map(|line| {
        let f: Vec<&str> = line.split(':').collect();
        (f.len() >= 7 && f[2] == uid && !f[6].is_empty()).then(|| f[6].to_string())
    })
}

/// Single-quote a string for safe interpolation into a /bin/sh -c command.
/// (Windows spawns route through cmd.exe and use `win_quote`, so this is unused there.)
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Quote a single token for a cmd.exe command line. Bare when it's a "simple" token
/// (alphanumerics, path/flag punctuation -- covers UUIDs, flags, and space-free paths);
/// otherwise wrapped in double quotes (cmd's only quoting), doubling any embedded quote.
/// Note: a compound command passed as a single `cmd /K` argument that contains embedded
/// double quotes is not fully robust under cmd's re-parse; normal (quote-free) sessions
/// are the supported path -- see `build_script_win`.
///
/// cmd.exe expands `%VAR%` sequences during command-line parsing even *inside* double
/// quotes -- quoting alone does not stop it. A mission/prompt string that happens to
/// contain e.g. `%CONDUIT_OC_APIKEY%` would otherwise have that secret substituted into
/// the literal, OS-visible process command line before the target CLI ever runs.
/// `%` (and the caret used to escape it) are excluded from the "simple" bare charset
/// above, so any such string already falls into this quoted branch. `^` must be escaped
/// *before* `%` -- escaping `%` first would double the very carets meant to guard it,
/// and an even number of carets in front of a `%` cancels the escape and lets it expand
/// again (empirically verified against a real cmd.exe: `^^%FOO%` still substitutes,
/// `^%FOO^%` does not, regardless of whether the text sits inside quotes).
///
/// **That rule is for a COMMAND LINE only** (`cmd /C <line>`, which root chat still
/// uses -- see `win_quote_cmdline`). Agent invocations no longer run from a command line:
/// they are written into a `.cmd` spawn script (`write_spawn_script`), and a batch file
/// parses `%` differently. There a lone `%` starts a variable reference that runs to the
/// NEXT `%` -- across quotes and across arguments -- and an undefined one expands to
/// nothing, while a caret inside double quotes is literal text. So the command-line
/// escape mangled every prompt with a `%` in it: `"80^%" "a^^b" "x ^%Y^% z"` reached the
/// agent as the single argument `80^Y^ z` (measured against a real cmd.exe). In a batch
/// file `%%` is the escape for a literal `%`, and it also blocks `%VAR%` expansion.
#[cfg(windows)]
pub(crate) fn win_quote(s: &str) -> String {
    win_quote_with(s, |q| q.replace('%', "%%"))
}

/// `win_quote` for a string run as a `cmd /C` COMMAND LINE rather than from a batch file
/// (root chat's `claude -p`). See the escaping notes above `win_quote`.
#[cfg(windows)]
pub(crate) fn win_quote_cmdline(s: &str) -> String {
    win_quote_with(s, |q| q.replace('^', "^^").replace('%', "^%"))
}

///
/// A control character never survives: a CR or LF ends the batch (or `cmd /C`) line and runs
/// whatever follows as a NEW command, so a model id arriving from an MCP tool call as
/// `opus<CR><LF>calc.exe` would have executed `calc.exe`. They become spaces -- no argument
/// quoted here has a legitimate line break (a prompt with one is rerouted to a file first,
/// see `windows_prompt_arg`).
#[cfg(windows)]
fn win_quote_with(s: &str, escape_percent: impl Fn(&str) -> String) -> String {
    let flat: String = s
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let s = flat.as_str();
    let simple = !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./:@=\\".contains(c));
    if simple {
        s.to_string()
    } else {
        format!("\"{}\"", escape_percent(s).replace('"', "\"\""))
    }
}

/// Caret-escape every character cmd.exe's parser treats specially, so a token survives
/// cmd's re-parse as a literal. Used for exactly one thing: the PATH of the generated
/// spawn script (see `write_spawn_script`), which is the only token left on the
/// `cmd /K` command line.
///
/// Why carets and not quotes. `portable_pty::CommandBuilder` builds the child command
/// line with MSVCRT/`ArgvQuote` rules, which escape an embedded `"` as `\"`. cmd.exe has
/// no such escape -- it only ever counts quotes -- so a quoted token handed to `cmd /K`
/// comes back out with literal backslash-quotes in it and the child's CRT then splits the
/// contents on spaces. `^` passes through `ArgvQuote` untouched (it escapes only `"` and
/// runs of `\`), so it is the one escape that reaches cmd intact. Verified against a real
/// cmd.exe: a batch path containing a space runs correctly as `...has^ space\spawn.cmd`.
#[cfg(windows)]
pub(crate) fn cmd_caret_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for c in s.chars() {
        if " &()[]{}^=;!'+,`~%<>|\"".contains(c) {
            out.push('^');
        }
        out.push(c);
    }
    out
}

/// Windows: write this session's agent invocation to a `.cmd` script and return its path.
///
/// **This is the whole reason a Windows spawn is not fragile any more.** An invocation
/// containing a quoted argument -- a fleet worker's initial prompt, a `--settings` path
/// with a space in it, the Conductor's persona-file flag -- cannot survive being passed
/// as a single `cmd /K` argument: cmd strips the outer quote pair and hands the rest to
/// the child with `\"` sequences where the quotes were, so `cmdc "a b c"` reaches the
/// agent as three separate arguments. That is the "too many arguments. Expected 1
/// argument but got N" spawn failure, and it hit EVERY adapter that puts a prompt on the
/// command line, not just one. `hooks::write_codex_result_script` already worked around
/// the same re-parse locally; this generalizes the fix to the spawn itself.
///
/// Inside a batch file the ordinary cmd quoting rules apply and `win_quote` is exactly
/// right, so nothing about `build_invocation` has to change. The body is one line
/// prefixed with `@` -- which suppresses the echo of that line ONLY, rather than
/// `@echo off`, which would leave echo disabled for the interactive shell `/K` drops the
/// user into and hide their prompt.
///
/// One file per session id, overwritten on each cold spawn, so the set is bounded by the
/// session count rather than growing per launch (same convention as
/// `fleet::write_prompt_file`). Returns None on any I/O failure; the caller then falls
/// back to the inline command, which is still correct for a quote-free invocation.
#[cfg(windows)]
fn write_spawn_script(session_id: &str, invocation: &str) -> Option<String> {
    let path = crate::store::data_dir().join(format!("spawn-{session_id}.cmd"));
    fs::write(&path, format!("@{invocation}\r\n")).ok()?;
    Some(path.to_string_lossy().into_owned())
}

/// Where a session's initial prompt waits for its spawn: `initial-prompt-<id>.txt` in `dir`.
/// One file per session id, overwritten on each spawn that carries a prompt, so the set is
/// bounded by the session count (same convention as `write_spawn_script`).
fn prompt_file_path_in(dir: &Path, session_id: &str) -> PathBuf {
    dir.join(format!("initial-prompt-{session_id}.txt"))
}

/// Write a session's initial prompt to its prompt file, owner-only, and return the path.
///
/// The prompt goes through a file because it can be 64 KB (`conduit --prompt-file`), and
/// inlined into the spawn command -- twice, once per `||` branch -- it overruns cmd.exe's
/// 8191-char line limit, tmux's command size and Linux's 128 KB per-argument cap. Same
/// fix, same reason, as the Conductor persona (`fleet::write_prompt_file`).
///
/// The old file is removed first so the 0600 mode applies even when one was left behind
/// with looser permissions. Returns None on any I/O failure; the caller then inlines the
/// prompt, which is still correct for a short one.
pub(crate) fn write_prompt_file_in(dir: &Path, session_id: &str, prompt: &str) -> Option<String> {
    let path = prompt_file_path_in(dir, session_id);
    let _ = fs::remove_file(&path);
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(&path).ok()?;
    if f.write_all(prompt.as_bytes()).is_err() {
        drop(f);
        let _ = fs::remove_file(&path);
        return None;
    }
    Some(path.to_string_lossy().into_owned())
}

/// Delete a session's prompt file, if any. The POSIX script deletes it itself as soon as
/// it has read it; this is the backstop for a spawn that never ran its script, and for
/// Windows, where the agent reads the file at a time Conduit cannot see.
fn remove_prompt_file(session_id: &str) {
    let _ = fs::remove_file(prompt_file_path_in(&crate::store::data_dir(), session_id));
}

/// The shell variable the POSIX spawn script reads the prompt file into.
#[cfg_attr(windows, allow(dead_code))]
const PROMPT_VAR: &str = "CONDUIT_INITIAL_PROMPT";

/// Look every 20 ms until it is so, at most `limit`. Blocks the calling thread.
fn wait_until(limit: Duration, so: impl Fn() -> bool) -> bool {
    let until = std::time::Instant::now() + limit;
    loop {
        if so() {
            return true;
        }
        if std::time::Instant::now() >= until {
            return false;
        }
        thread::sleep(Duration::from_millis(20));
    }
}

/// A first prompt goes on the agent's command line, where one that starts with a dash (a
/// bullet list) reads as an option: the agent prints "unknown option" and never starts. A
/// single word can be one of its subcommands: `claude update` updates Claude.
fn first_prompt(prompt: String) -> String {
    if prompt.starts_with('-') || prompt.split_whitespace().count() == 1 {
        format!(" {prompt}")
    } else {
        prompt
    }
}

/// POSIX: the script prefix that loads the initial prompt, and the word `build_invocation`
/// splices in for it. With a prompt file the prefix reads it into `PROMPT_VAR` and deletes
/// it at once (the agent never needs the file, and both `||` branches share the variable),
/// so the command line carries only the path. Without one (the write failed) the prompt is
/// inlined, single-quoted. The variable is not exported, so the interactive shell the
/// script `exec`s into does not inherit it. `$(...)` drops trailing newlines, which a
/// prompt does not need.
#[cfg_attr(windows, allow(dead_code))]
fn posix_prompt(
    initial_prompt: Option<&str>,
    prompt_file: Option<&str>,
) -> (String, Option<String>) {
    match (initial_prompt, prompt_file) {
        (Some(_), Some(file)) => {
            let q = shell_quote(file);
            (
                format!("{PROMPT_VAR}=$(cat {q}); rm -f {q}; "),
                Some(format!("\"${PROMPT_VAR}\"")),
            )
        }
        (Some(p), None) => (String::new(), Some(shell_quote(p))),
        (None, _) => (String::new(), None),
    }
}

/// How long a start may take to be refused (an unknown conversation, an id in use). An agent
/// that has run longer had started.
#[cfg_attr(windows, allow(dead_code))]
const REFUSED_WITHIN_SECS: u64 = 30;

/// POSIX: the `||` command of a prompted start is for one that was refused, and gets the
/// prompt too. After a crash (or an out-of-memory kill) hours later the same `||` ran it
/// again with the session's first message, as if just sent. So the prompt is dropped when the
/// first command was killed (a status over 128) or had been running for `secs`; the agent
/// still comes back, without it.
#[cfg_attr(windows, allow(dead_code))]
fn prompt_once(invocation: &str, secs: u64) -> String {
    let word = format!("\"${PROMPT_VAR}\"");
    let Some((first, second)) = invocation.split_once(&format!("{word} || ")) else {
        return invocation.to_string();
    };
    // an empty prompt must be no argument, not an empty one
    let second = second.replace(&word, &format!("${{{PROMPT_VAR}:+{word}}}"));
    format!(
        "CONDUIT_T0=$(date +%s); {first}{word} || {{ [ $? -gt 128 ] || [ $(($(date +%s) - CONDUIT_T0)) -ge {secs} ] && {PROMPT_VAR}=; {second}; }}"
    )
}

/// The longest prompt Windows inlines into the spawn batch file. The invocation is one
/// batch line, capped at 8191 chars, and carries the prompt twice (`||`) beside the flags.
#[cfg_attr(not(windows), allow(dead_code))]
const WIN_INLINE_PROMPT_MAX: usize = 2000;

/// Windows: the word `build_invocation` splices in for the initial prompt. cmd.exe has no
/// `$(cat file)`, and CreateProcess caps a whole command line at 32767 chars, so a long
/// prompt cannot reach the agent as an argument at all. A short single-line prompt is
/// inlined as before; a long one, or one with a line break (which would end the batch
/// line and run the rest as commands), becomes a short instruction to read the prompt
/// file -- the persona's approach, where the agent reads a file Conduit wrote.
#[cfg_attr(not(windows), allow(dead_code))]
fn windows_prompt_arg(initial_prompt: Option<&str>, prompt_file: Option<&str>) -> Option<String> {
    let p = initial_prompt?;
    // Measured AFTER quoting: `win_quote` doubles every `"` and every `%`,
    // so a short prompt full of them can still overrun the batch line.
    let quoted = quote_arg(p);
    let inline_ok = quoted.len() <= WIN_INLINE_PROMPT_MAX && !p.contains(['\n', '\r']);
    match prompt_file {
        Some(file) if !inline_ok => Some(quote_arg(&format!(
            "Your task brief is in the file {file}. Read it and follow it."
        ))),
        // No file to point at: a line break would still split the batch line, so flatten it.
        None if !inline_ok => Some(quote_arg(&p.replace(['\r', '\n'], " "))),
        _ => Some(quoted),
    }
}

/// OS-appropriate argument quoting for the agent invocation string: POSIX single-quoting
/// under a `sh -c` login shell, cmd.exe quoting under `cmd /K`. Used by the provider
/// adapters so one `build_invocation` implementation serves both platforms.
pub(crate) fn quote_arg(s: &str) -> String {
    #[cfg(windows)]
    {
        win_quote(s)
    }
    #[cfg(not(windows))]
    {
        shell_quote(s)
    }
}

/// `quote_arg` for a string that runs as a `cmd /C` COMMAND LINE on Windows instead of
/// from the spawn script (root chat). POSIX quoting is the same either way.
pub(crate) fn quote_cmdline_arg(s: &str) -> String {
    #[cfg(windows)]
    {
        win_quote_cmdline(s)
    }
    #[cfg(not(windows))]
    {
        shell_quote(s)
    }
}

/// Per-subscriber buffered fan-out. Sends one base64 frame to every subscriber.
/// A subscriber whose bounded buffer is full has the frame DROPPED (slow consumer —
/// must never block the desktop webview); a subscriber whose receiver hung up is
/// pruned from the list. Mutates `subs` in place.
/// How long a busy terminal's output is held to coalesce it into one frame.
///
/// Every batch crosses to the webview as its own script evaluation, and on Windows each one
/// is dispatched through the UI thread -- the same thread that delivers keystrokes. A TUI
/// agent repaints in many small writes, so a dozen live sessions sent read-by-read keep that
/// thread busy with hundreds of evaluations a second. The first chunk after a quiet spell
/// is never held (keystroke echo stays immediate); only a stream arriving faster than this
/// is merged. VS Code's terminal buffers its PTY data for the same reason.
const OUTPUT_FRAME: std::time::Duration = std::time::Duration::from_millis(8);

/// A single batch is capped so one flood cannot build an unbounded frame.
const OUTPUT_BATCH_MAX: usize = 256 * 1024;

/// The next batch of PTY output to send, or None once the reader is gone and nothing is left.
///
/// Blocks for the first chunk. If the previous flush was less than `frame` ago the output is
/// streaming, so it keeps collecting until that frame boundary; either way it then takes
/// whatever else is already queued.
fn next_output_batch(
    rx: &std::sync::mpsc::Receiver<Vec<u8>>,
    last_flush: Option<std::time::Instant>,
    frame: std::time::Duration,
) -> Option<Vec<u8>> {
    use std::sync::mpsc::RecvTimeoutError;
    let mut batch = rx.recv().ok()?;
    if let Some(deadline) = last_flush.map(|t| t + frame) {
        while batch.len() < OUTPUT_BATCH_MAX {
            let now = std::time::Instant::now();
            if now >= deadline {
                break;
            }
            match rx.recv_timeout(deadline - now) {
                Ok(more) => batch.extend_from_slice(&more),
                Err(RecvTimeoutError::Timeout) | Err(RecvTimeoutError::Disconnected) => break,
            }
        }
    }
    while batch.len() < OUTPUT_BATCH_MAX {
        match rx.try_recv() {
            Ok(more) => batch.extend_from_slice(&more),
            Err(_) => break,
        }
    }
    Some(batch)
}

fn broadcast(subs: &mut Vec<(u64, SyncSender<String>)>, frame: &str) {
    subs.retain(|(_, tx)| match tx.try_send(frame.to_string()) {
        Ok(()) => true,
        Err(TrySendError::Full(_)) => true,
        Err(TrySendError::Disconnected(_)) => false,
    });
}

/// Build the `sh -c` script that launches one agent session. The agent invocation
/// (and its `|| <bare>` fallback) is delegated to the adapter; Conduit's own env
/// (CONDUIT_SESSION_ID/HOOK_PORT) and the worktree/settings flags are applied here.
/// `worktree`/`settings` are only set by callers when the adapter supports worktrees.
#[cfg(not(windows))]
#[allow(clippy::too_many_arguments)]
fn build_script(
    adapter: &dyn crate::agent::ProviderAdapter,
    session_id: &str,
    port: u16,
    working_directory: &str,
    shell: &str,
    worktree: Option<&str>,
    settings: Option<&str>,
    mcp_config: Option<&str>,
    plugin_dir: Option<&str>,
    extra_plugin_dirs: &[String],
    system_prompt_file: Option<&str>,
    initial_prompt: Option<&str>,
    // The file `write_prompt_file_in` put `initial_prompt` in; see `posix_prompt`.
    prompt_file: Option<&str>,
    projects_dir: Option<&Path>,
    model: Option<&str>,
    effort: Option<&str>,
    resume_token: Option<&str>,
    strict_mcp: bool,
    // Servers the session may not call; see `spawn`. Claude only: the flag is its own.
    denied_mcp: &[String],
    // IDE announce (2026-09-23 spec): the session's own WS/MCP server port. Rides the
    // export line because that is the ONLY per-session env channel that crosses the
    // tmux server boundary — `cmd.env` reaches the tmux CLIENT, and the server keeps
    // its own environment for every session after the one that started it.
    ide_port: Option<u16>,
    // Codex's memory `-c` overrides (`agent::codex_memory_overrides`); Codex only.
    codex_config: &[String],
) -> String {
    let mut flags = String::new();
    if adapter.id() == crate::agent::AgentId::Codex {
        if let Some(profile) = adapter.hooks_profile() {
            for config in crate::hooks::codex_hook_overrides(&profile.rows) {
                flags.push_str(&format!(" -c {}", shell_quote(&config)));
            }
        }
        for config in codex_config {
            flags.push_str(&format!(" -c {}", shell_quote(config)));
        }
    }
    if let Some(name) = worktree {
        flags.push_str(&format!(" --worktree {}", shell_quote(name)));
    }
    if let Some(path) = settings {
        flags.push_str(&format!(" --settings {}", shell_quote(path)));
    }
    if let Some(cfg) = mcp_config {
        flags.push_str(&format!(" --mcp-config {}", shell_quote(cfg)));
        // Only ever set alongside a config generated for a session's own MCP allowlist. It
        // suppresses EVERY other MCP source -- user scope, the repo's own `.mcp.json` --
        // so it must never appear for a session that didn't opt in. The Conductor's
        // fleet-only config passes false and keeps inheriting.
        if strict_mcp {
            flags.push_str(" --strict-mcp-config");
        }
    }
    // A private session must not send its work to a hosted service. The servers stay
    // listed (they are registered for every session of the user), but no tool of theirs
    // can be called. Its own flag, apart from `--mcp-config`: it applies with or without one.
    if !denied_mcp.is_empty() && adapter.id() == crate::agent::AgentId::Claude {
        flags.push_str(&format!(
            " --disallowedTools {}",
            shell_quote(&denied_mcp.join(" "))
        ));
    }
    // Continuity (Node-gated, board-enabled Claude sessions only): the bundled plugin
    // dir, resolved by `continuity::continuity_asset_dir`. None (continuity off) leaves
    // this flag out entirely -- same additive shape as `--mcp-config` above.
    if let Some(dir) = plugin_dir {
        flags.push_str(&format!(" --plugin-dir {}", shell_quote(dir)));
    }
    // Conduit's own skill plugins. `--plugin-dir` is repeatable (`claude --help`).
    for dir in extra_plugin_dirs {
        flags.push_str(&format!(" --plugin-dir {}", shell_quote(dir)));
    }
    // File, not inline text: see `fleet::write_prompt_file` for the Windows
    // command-line-length reason. `flags` is duplicated by build_invocation's `||`
    // fallback, so keeping the persona out of it is what stays under cmd.exe's 8191 limit.
    if let Some(path) = system_prompt_file {
        flags.push_str(&format!(
            " --append-system-prompt-file {}",
            shell_quote(path)
        ));
    }
    let retry_flags = flags.clone();
    // SPEC-B: populated for any adapter whose `supports_model_flags()` is true (the
    // caller in lib.rs gates on exactly that) -- verified real flags per CLI, not a guess.
    // `--model` is spelled the same by every agent that takes one; the effort flag is NOT
    // (Hermes spells it `--reasoning`), so its spelling comes from the adapter. An unknown
    // flag does not degrade -- the CLI exits non-zero and the whole session falls through
    // to its bare `||` fallback with the effort silently lost.
    if let Some(m) = model {
        flags.push_str(&format!(" {} {}", adapter.model_flag(), shell_quote(m)));
    }
    if let Some(e) = effort {
        flags.push_str(&format!(
            " {} {}",
            adapter.effort_flag(),
            shell_quote(&adapter.effort_value(e))
        ));
    }
    let (load_prompt, prompt_arg) = posix_prompt(initial_prompt, prompt_file);
    let invocation = adapter.build_invocation_with_retry_flags(
        session_id,
        projects_dir,
        &flags,
        &retry_flags,
        prompt_arg.as_deref(),
        resume_token,
    );
    // The prompt loader is POSIX (`VAR=$(...)`), but without tmux this script runs under
    // the user's own `$SHELL`, and fish rejects a standalone assignment at parse time --
    // nothing would run, not even the trailing `exec`. So a prompted agent runs in its own
    // `sh -c`, single-quoted as one word (the tmux path already uses `sh -c`), and the outer
    // script stays plain `export; cd &&; exec`. A spawn without a prompt file is unchanged.
    let invocation = if load_prompt.is_empty() {
        invocation
    } else {
        format!(
            "sh -c {}",
            shell_quote(&format!(
                "{load_prompt}{}",
                prompt_once(&invocation, REFUSED_WITHIN_SECS)
            ))
        )
    };
    format!(
        "export CONDUIT_SESSION_ID={sid} CONDUIT_HOOK_PORT={port} CONDUIT_HOOK_ENDPOINT={endpoint}{relay}{ide}; cd {dir} && {invocation}; exec {shell} -i -l",
        // The hook key is NOT here: this line is visible in `ps` to every account. It rides
        // the session's env file (`agent_secret_env`).
        sid = shell_quote(session_id),
        port = port,
        // The hook command SOURCES this file before posting, and the file's port wins over
        // CONDUIT_HOOK_PORT -- so a stale value here re-routes every hook. `cmd.env` alone
        // stops at the tmux client, and a tmux server keeps the environment of whoever
        // started it: a dev build launched from a terminal inside the installed Conduit
        // inherited the INSTALLED app's endpoint, and every hook of every dev session went
        // to the installed app's port (the dev build saw no status at all).
        endpoint = shell_quote(&crate::hooks::endpoint_file_path().to_string_lossy()),
        relay = if adapter.id() == crate::agent::AgentId::Codex {
            format!(
                " CONDUIT_CODEX_HOOK_RELAY={}",
                shell_quote(&crate::hooks::codex_hook_relay_path().to_string_lossy())
            )
        } else {
            String::new()
        },
        // CLAUDE_CODE_SSE_PORT is the 2.1.267 auto-connect trigger;
        // ENABLE_IDE_INTEGRATION covers older CLIs (harmless on new ones).
        ide = ide_port
            .map(|p| format!(" CLAUDE_CODE_SSE_PORT={p} ENABLE_IDE_INTEGRATION=true"))
            .unwrap_or_default(),
        dir = shell_quote(working_directory),
        invocation = invocation,
        shell = shell,
    )
}

/// The sudo shim's PATH entry (`sudo_relay::path_export`), or "" off Linux.
#[cfg_attr(windows, allow(dead_code))]
fn sudo_path_export() -> String {
    #[cfg(target_os = "linux")]
    return crate::sudo_relay::path_export();
    #[cfg(not(target_os = "linux"))]
    String::new()
}

/// A companion shell gets the sudo shim too, and the session id the shim's client needs to
/// say which project is asking. Nothing at all when there is no shim.
#[cfg_attr(windows, allow(dead_code))]
fn companion_sudo_env(session_id: &str) -> String {
    let path = sudo_path_export();
    if path.is_empty() {
        return path;
    }
    format!(
        "export CONDUIT_SESSION_ID={}; {path}",
        shell_quote(session_id)
    )
}

/// `export K='v' ...; ` for env that must reach the agent through the tmux server boundary
/// (see the call site in `spawn`), or "" when there is none. Keys are adapter-supplied
/// constants; anything that is not a plain env name is dropped rather than interpolated.
/// Never put a secret here: the script is visible in `ps` for the session's lifetime.
#[cfg_attr(windows, allow(dead_code))]
fn env_export_prefix(env: &[(String, String)]) -> String {
    let pairs: Vec<String> = env
        .iter()
        .filter(|(k, _)| {
            !k.is_empty()
                && !k.starts_with(|c: char| c.is_ascii_digit())
                && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        })
        .map(|(k, v)| format!("{k}={}", shell_quote(v)))
        .collect();
    if pairs.is_empty() {
        String::new()
    } else {
        format!("export {}; ", pairs.join(" "))
    }
}

/// Env for a private (silo or local-only) session. Claude keeps "auto memory" per
/// repository (`~/.claude/projects/<project>/memory/`), shared by every session in that
/// repository and its worktrees, so a private Claude session runs with it off. The switch is
/// Claude Code's own ("To disable auto memory via environment variable, set
/// CLAUDE_CODE_DISABLE_AUTO_MEMORY=1."). Other agents: nothing measured yet (stage 3).
/// Shared by the POSIX export line (the tmux boundary) and `cmd.env` (Windows).
fn private_session_env(agent: crate::agent::AgentId, private: bool) -> Vec<(String, String)> {
    if private && agent == crate::agent::AgentId::Claude {
        vec![(
            "CLAUDE_CODE_DISABLE_AUTO_MEMORY".to_string(),
            "1".to_string(),
        )]
    } else {
        Vec::new()
    }
}

/// Per-session values that must reach the agent but not the command line or the tmux
/// server (memory stage 3): the hook key (every agent), the docs key (Codex), OpenCode's config and endpoint key, and
/// Hermes' overlay folder and keys. On POSIX they ride a 0600 file the script sources
/// (`write_env_file`); `cmd.env` carries them only where there is no tmux server to keep
/// one session's values for every later one.
#[cfg_attr(windows, allow(dead_code))]
fn agent_secret_env(
    agent: crate::agent::AgentId,
    docs: bool,
    session_id: &str,
    opencode: Option<&crate::agent::OpenCodeSpawnConfig>,
    hermes: Option<&crate::hermes::HermesSpawnConfig>,
) -> Vec<(String, String)> {
    // The session's proof to the hook server that a post is its own (`hooks.rs`,
    // `hook_post_admitted`). Never on the command line (memory acceptance finding 2).
    let mut env = vec![(
        "CONDUIT_HOOK_KEY".to_string(),
        crate::url_key::key(crate::url_key::HOOK, session_id),
    )];
    env.extend(memory_env(agent, docs, session_id));
    if let Some(oc) = opencode {
        env.push(("OPENCODE_CONFIG_CONTENT".into(), oc.config_json.clone()));
        if let Some(key) = &oc.api_key {
            env.push(("CONDUIT_OC_APIKEY".into(), key.clone()));
        }
    }
    if let Some(h) = hermes {
        env.push((
            crate::hermes::MANAGED_DIR_ENV.into(),
            h.managed_dir.to_string_lossy().into_owned(),
        ));
        env.extend(h.api_key.iter().cloned());
        env.extend(h.pool_keys.iter().cloned());
    }
    env
}

/// Write `env` as `export K='v'` lines into `<dir>/session-env-<id>.sh`, 0600. None when there
/// is nothing to write or the write failed. Keys that are not plain names are dropped, as on
/// the export line.
#[cfg_attr(windows, allow(dead_code))]
fn write_env_file_in(
    dir: &Path,
    session_id: &str,
    env: &[(String, String)],
) -> Option<std::path::PathBuf> {
    let text: String = env
        .iter()
        .filter(|(k, _)| {
            !k.is_empty()
                && !k.starts_with(|c: char| c.is_ascii_digit())
                && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        })
        .map(|(k, v)| format!("export {k}={}\n", shell_quote(v)))
        .collect();
    if text.is_empty() {
        return None;
    }
    let path = dir.join(format!("session-env-{session_id}.sh"));
    crate::machines::write_private(&path, text.as_bytes(), 0o600).ok()?;
    Some(path)
}

#[cfg_attr(windows, allow(dead_code))]
fn write_env_file(session_id: &str, env: &[(String, String)]) -> Option<std::path::PathBuf> {
    write_env_file_in(&crate::store::data_dir(), session_id, env)
}

/// How `secrets` reach the session's script: the line that sources their file, or nothing.
/// Nothing on a warm attach (tmux ignores the script, so nothing would read or remove the
/// file) and nothing when the file cannot be written: the values are then left out rather
/// than put on a command line every process can list.
#[cfg_attr(windows, allow(dead_code))]
fn env_delivery(
    secrets: &[(String, String)],
    warm: bool,
    write: impl FnOnce(&[(String, String)]) -> Option<std::path::PathBuf>,
) -> String {
    if secrets.is_empty() || warm {
        return String::new();
    }
    match write(secrets) {
        Some(path) => source_line(&path),
        None => {
            crate::diag::warn(
                "spawn",
                "the session's env file could not be written; its hook key, endpoint settings and memory key are left out",
            );
            String::new()
        }
    }
}

/// The script's first words: read the session's env file, then remove it, so a provider key
/// sits on disk only between the write and the shell's start (an attach to a live tmux
/// session runs no script; `session_files` sweeps what is left).
#[cfg_attr(windows, allow(dead_code))]
fn source_line(path: &Path) -> String {
    let p = shell_quote(&path.to_string_lossy());
    format!(". {p}; rm -f {p}; ")
}

/// The docs server's key for a Codex session that gets the server (memory stage 3): Codex
/// sends it as a bearer header (`agent::codex_memory_overrides`), so it is never in argv.
/// Rides the export line on POSIX; `cmd.env` only when not under tmux (`memory_client_env`).
fn memory_env(agent: crate::agent::AgentId, docs: bool, session_id: &str) -> Vec<(String, String)> {
    if docs && agent == crate::agent::AgentId::Codex {
        vec![(
            crate::agent::CODEX_DOCS_KEY_ENV.to_string(),
            crate::docs_mcp::session_key(session_id),
        )]
    } else {
        Vec::new()
    }
}

/// `memory_env` for `cmd.env`: nothing under tmux, whose server would keep one session's key
/// for every later session (the same reason as `private_client_env`).
fn memory_client_env(
    agent: crate::agent::AgentId,
    docs: bool,
    session_id: &str,
    tmux_wrapped: bool,
) -> Vec<(String, String)> {
    if tmux_wrapped {
        Vec::new()
    } else {
        memory_env(agent, docs, session_id)
    }
}

/// `private_session_env` for `cmd.env`, which is the tmux CLIENT's environment when the
/// spawn is wrapped. A tmux server keeps the environment of the client that started it, so
/// a private session that happened to start the server would switch auto memory off for
/// every later session on it. Under tmux the export line carries the switch; nothing here.
fn private_client_env(
    agent: crate::agent::AgentId,
    private: bool,
    tmux_wrapped: bool,
) -> Vec<(String, String)> {
    if tmux_wrapped {
        Vec::new()
    } else {
        private_session_env(agent, private)
    }
}

/// Continuity identity env for a spawn: empty unless continuity is on. Shared by the POSIX
/// export line (the only channel that crosses the tmux server) and unit tests.
#[cfg_attr(windows, allow(dead_code))]
fn continuity_env(session_id: &str, enabled: bool) -> Vec<(String, String)> {
    if !enabled {
        return Vec::new();
    }
    vec![
        ("CONTINUITY_SESSION_ID".to_string(), session_id.to_string()),
        ("CONTINUITY_AGENT_ID".to_string(), session_id.to_string()),
    ]
}

/// Windows counterpart of `build_script`: returns just the agent invocation (with its
/// worktree/settings flags) to hand to `cmd.exe /K`. The working directory and Conduit's
/// own env (CONDUIT_SESSION_ID/HOOK_PORT) are applied natively by `CommandBuilder`
/// (`cmd.cwd()` / `cmd.env()`), so -- unlike the POSIX script -- there is no `cd`,
/// `export`, or trailing `exec`, which keeps the command free of cmd-quoting hazards for
/// the common (flag-free) session. Flags are cmd-quoted via `quote_arg`.
#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn build_script_win(
    adapter: &dyn crate::agent::ProviderAdapter,
    session_id: &str,
    worktree: Option<&str>,
    settings: Option<&str>,
    mcp_config: Option<&str>,
    plugin_dir: Option<&str>,
    extra_plugin_dirs: &[String],
    system_prompt_file: Option<&str>,
    initial_prompt: Option<&str>,
    // The file `write_prompt_file_in` put `initial_prompt` in; see `windows_prompt_arg`.
    prompt_file: Option<&str>,
    projects_dir: Option<&Path>,
    model: Option<&str>,
    effort: Option<&str>,
    resume_token: Option<&str>,
    strict_mcp: bool,
    // Servers the session may not call; see `spawn`. Claude only: the flag is its own.
    denied_mcp: &[String],
    // Codex's memory `-c` overrides (`agent::codex_memory_overrides`); Codex only.
    codex_config: &[String],
) -> String {
    let mut flags = String::new();
    if adapter.id() == crate::agent::AgentId::Codex {
        if let Some(profile) = adapter.hooks_profile() {
            for config in crate::hooks::codex_hook_overrides(&profile.rows) {
                flags.push_str(&format!(" -c {}", quote_arg(&config)));
            }
        }
        for config in codex_config {
            flags.push_str(&format!(" -c {}", quote_arg(config)));
        }
    }
    if let Some(name) = worktree {
        flags.push_str(&format!(" --worktree {}", quote_arg(name)));
    }
    if let Some(path) = settings {
        flags.push_str(&format!(" --settings {}", quote_arg(path)));
    }
    if let Some(cfg) = mcp_config {
        flags.push_str(&format!(" --mcp-config {}", quote_arg(cfg)));
        // See build_script's matching comment: strict mode is opt-in per session and
        // suppresses every other MCP source. The flag itself needs no cmd-quoting.
        if strict_mcp {
            flags.push_str(" --strict-mcp-config");
        }
    }
    // See build_script: a private session may not call a connected service.
    if !denied_mcp.is_empty() && adapter.id() == crate::agent::AgentId::Claude {
        flags.push_str(&format!(
            " --disallowedTools {}",
            quote_arg(&denied_mcp.join(" "))
        ));
    }
    // Continuity: same additive shape as the POSIX `build_script` above, cmd-quoted.
    if let Some(dir) = plugin_dir {
        flags.push_str(&format!(" --plugin-dir {}", quote_arg(dir)));
    }
    for dir in extra_plugin_dirs {
        flags.push_str(&format!(" --plugin-dir {}", quote_arg(dir)));
    }
    // File, not inline text -- this is the actual fix for the Windows "command line is too
    // long" Conductor failure (see `fleet::write_prompt_file`): the ~5 KB persona must not
    // ride on the cmd.exe command line, doubly so because build_invocation repeats `flags`.
    if let Some(path) = system_prompt_file {
        flags.push_str(&format!(" --append-system-prompt-file {}", quote_arg(path)));
    }
    let retry_flags = flags.clone();
    // SPEC-B: see build_script's matching comment -- the effort flag's spelling is the
    // adapter's, because Hermes spells it `--reasoning`.
    if let Some(m) = model {
        flags.push_str(&format!(" {} {}", adapter.model_flag(), quote_arg(m)));
    }
    if let Some(e) = effort {
        flags.push_str(&format!(
            " {} {}",
            adapter.effort_flag(),
            quote_arg(&adapter.effort_value(e))
        ));
    }
    let prompt_arg = windows_prompt_arg(initial_prompt, prompt_file);
    adapter.build_invocation_with_retry_flags(
        session_id,
        projects_dir,
        &flags,
        &retry_flags,
        prompt_arg.as_deref(),
        resume_token,
    )
}

#[cfg(test)]
mod tests {
    // `super::*` brings in `fs`, `Path`, and `PathBuf` from the file's top-level
    // imports (same pattern as the hooks.rs test module).
    use super::*;

    #[test]
    fn only_a_private_claude_session_turns_auto_memory_off() {
        use crate::agent::AgentId;
        let on = private_session_env(AgentId::Claude, true);
        assert_eq!(
            on,
            vec![(
                "CLAUDE_CODE_DISABLE_AUTO_MEMORY".to_string(),
                "1".to_string()
            )]
        );
        assert!(private_session_env(AgentId::Claude, false).is_empty());
        assert!(private_session_env(AgentId::Codex, true).is_empty());
    }

    #[test]
    fn codex_gets_its_docs_key_in_the_environment_and_never_under_tmux_on_the_client() {
        use crate::agent::AgentId;
        let env = memory_env(AgentId::Codex, true, "s1");
        assert_eq!(
            env,
            vec![(
                crate::agent::CODEX_DOCS_KEY_ENV.to_string(),
                crate::docs_mcp::session_key("s1")
            )]
        );
        assert!(memory_env(AgentId::Codex, false, "s1").is_empty());
        assert!(memory_env(AgentId::Claude, true, "s1").is_empty());
        assert!(memory_client_env(AgentId::Codex, true, "s1", true).is_empty());
        assert_eq!(memory_client_env(AgentId::Codex, true, "s1", false), env);
    }

    #[cfg(not(windows))]
    #[test]
    fn codex_script_carries_the_memory_overrides_and_no_key() {
        let overrides = crate::agent::codex_memory_overrides(
            Some("http://127.0.0.1:8444/mcp?session=sid-1"),
            true,
        );
        let script = build_script(
            &*crate::agent::adapter_for(crate::agent::AgentId::Codex),
            "sid-1",
            8423,
            "/repo",
            "/bin/sh",
            None,
            None,
            None,
            None,
            &[],
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            false,
            &[],
            None,
            &overrides,
        );
        assert!(
            script.contains(
                " -c 'mcp_servers.conduit-docs.url=http://127.0.0.1:8444/mcp?session=sid-1'"
            ),
            "{script}"
        );
        assert!(script.contains(" -c 'features.memories=false'"), "{script}");
        let docs_key = crate::docs_mcp::session_key("sid-1");
        assert!(!script.contains(&docs_key), "{script}");
        // Another agent ignores them.
        let claude = build_script(
            &*crate::agent::adapter_for(crate::agent::AgentId::Claude),
            "sid-1",
            8423,
            "/repo",
            "/bin/sh",
            None,
            None,
            None,
            None,
            &[],
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            false,
            &[],
            None,
            &overrides,
        );
        assert!(!claude.contains("mcp_servers"), "{claude}");
    }

    #[test]
    fn agent_secrets_name_opencode_and_hermes_and_the_docs_key() {
        use crate::agent::AgentId;
        let oc = crate::agent::OpenCodeSpawnConfig {
            config_json: "{\"mcp\":{}}".into(),
            api_key: Some("sk-oc".into()),
        };
        let h = crate::hermes::HermesSpawnConfig {
            managed_dir: std::path::PathBuf::from("/d/hermes/s1"),
            api_key: Some(("OPENROUTER_API_KEY".into(), "sk-or".into())),
            pool_keys: vec![("CONDUIT_HERMES_KEY_X".into(), "sk-x".into())],
        };
        let env = agent_secret_env(AgentId::Codex, true, "s1", Some(&oc), Some(&h));
        let names: Vec<&str> = env.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "CONDUIT_HOOK_KEY",
                crate::agent::CODEX_DOCS_KEY_ENV,
                "OPENCODE_CONFIG_CONTENT",
                "CONDUIT_OC_APIKEY",
                crate::hermes::MANAGED_DIR_ENV,
                "OPENROUTER_API_KEY",
                "CONDUIT_HERMES_KEY_X",
            ]
        );
        // Every agent session gets its hook key here, and only here.
        assert_eq!(
            agent_secret_env(AgentId::Claude, false, "s1", None, None),
            vec![(
                "CONDUIT_HOOK_KEY".to_string(),
                crate::url_key::key(crate::url_key::HOOK, "s1")
            )]
        );
    }

    #[test]
    fn a_warm_attach_writes_no_env_file_and_a_failed_write_puts_nothing_on_the_line() {
        let secrets = vec![("CONDUIT_OC_APIKEY".to_string(), "sk-secret".to_string())];
        let mut wrote = false;
        assert_eq!(
            env_delivery(&secrets, true, |_| {
                wrote = true;
                Some(std::path::PathBuf::from("/d/session-env-s1.sh"))
            }),
            ""
        );
        assert!(
            !wrote,
            "tmux ignores the script on a warm attach: nothing would remove it"
        );
        assert_eq!(env_delivery(&secrets, false, |_| None), "");
        let line = env_delivery(&secrets, false, |_| {
            Some(std::path::PathBuf::from("/d/session-env-s1.sh"))
        });
        assert!(line.starts_with(". '/d/session-env-s1.sh'"), "{line}");
        assert!(!line.contains("sk-secret"));
        assert_eq!(env_delivery(&[], false, |_| panic!("nothing to write")), "");
    }

    #[test]
    fn the_env_file_is_private_and_holds_the_values_out_of_the_command_line() {
        let dir = std::env::temp_dir().join(format!("envfile-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let env = vec![
            (
                "OPENCODE_CONFIG_CONTENT".to_string(),
                "{\"a\":\"it's\"}".to_string(),
            ),
            ("BAD;rm".to_string(), "x".to_string()),
        ];
        let path = write_env_file_in(&dir, "s1", &env).unwrap();
        assert!(path.ends_with("session-env-s1.sh"));
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(
            text,
            "export OPENCODE_CONFIG_CONTENT='{\"a\":\"it'\\''s\"}'\n"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        let line = source_line(&path);
        assert!(
            line.starts_with(". '") && line.contains("; rm -f '"),
            "{line}"
        );
        assert!(!line.contains("it's"));
        assert!(write_env_file_in(&dir, "s2", &[]).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn under_tmux_the_auto_memory_switch_never_reaches_the_client() {
        // A tmux server keeps the environment of the client that started it, so a switch
        // set on the client would reach every later session (measured on tmux 3.6,
        // stage 0 review). Under tmux only the export line carries it.
        use crate::agent::AgentId;
        assert!(private_client_env(AgentId::Claude, true, true).is_empty());
        assert_eq!(
            private_client_env(AgentId::Claude, true, false),
            private_session_env(AgentId::Claude, true)
        );
    }
    use std::sync::atomic::{AtomicU32, Ordering};

    #[test]
    fn attach_under_tmux_replays_nothing() {
        assert_eq!(
            first_frame_decision(None, true, b"some output", false),
            None
        );
    }

    #[test]
    fn attach_without_tmux_replays_the_ring() {
        assert_eq!(
            first_frame_decision(None, false, b"prompt$ ls\r\n", false),
            Some(b"prompt$ ls\r\n".to_vec())
        );
        // The replay is cut on a code-point boundary, like a scrollback snapshot.
        let mut ring = vec![0xA9u8]; // continuation byte of a split sequence
        ring.extend_from_slice("ok".as_bytes());
        assert_eq!(
            first_frame_decision(None, false, &ring, false),
            Some(b"ok".to_vec())
        );
    }

    #[test]
    fn without_tmux_a_held_snapshot_is_followed_by_the_ring() {
        assert_eq!(
            first_frame_decision(Some(b"old|".to_vec()), false, b"new", false),
            Some(b"old|new".to_vec())
        );
    }

    #[test]
    fn under_tmux_a_held_snapshot_goes_alone() {
        assert_eq!(
            first_frame_decision(Some(b"old".to_vec()), true, b"ring", false),
            Some(b"old".to_vec())
        );
    }

    #[test]
    fn a_second_attach_without_tmux_gets_the_ring_alone() {
        assert_eq!(
            first_frame_decision(None, false, b"ring", false),
            Some(b"ring".to_vec())
        );
    }

    #[test]
    fn an_empty_ring_replays_nothing() {
        assert_eq!(first_frame_decision(None, false, b"", false), None);
    }

    #[test]
    fn an_exited_session_with_nothing_to_replay_sends_the_notice() {
        // Under tmux nothing is replayed and nothing will repaint: without the notice a
        // pane mounted after the exit would be blank.
        assert_eq!(
            first_frame_decision(None, true, b"ring", true),
            Some(EXIT_NOTICE.as_bytes().to_vec())
        );
        assert_eq!(
            first_frame_decision(None, false, b"", true),
            Some(EXIT_NOTICE.as_bytes().to_vec())
        );
    }

    #[test]
    fn an_exited_session_replays_the_ring_then_the_notice() {
        let mut want = b"last words".to_vec();
        want.extend_from_slice(EXIT_NOTICE.as_bytes());
        assert_eq!(
            first_frame_decision(None, false, b"last words", true),
            Some(want)
        );
        let mut held = b"old".to_vec();
        held.extend_from_slice(EXIT_NOTICE.as_bytes());
        assert_eq!(
            first_frame_decision(Some(b"old".to_vec()), true, b"ring", true),
            Some(held)
        );
    }

    #[test]
    fn reattach_of_an_unknown_session_is_false_and_changes_nothing() {
        let pty = PtyManager::new();
        assert!(!pty.reattach("no-such-session", 80, 24, live_channel(), Some("a".into())));
        assert!(!pty.has("no-such-session"));
    }

    #[cfg(unix)]
    #[test]
    fn reattach_of_a_live_session_installs_the_new_attachment() {
        let pty = PtyManager::default();
        let _rx = pty.insert_test_session("live-reattach", &["cat"]);
        assert!(pty.reattach("live-reattach", 80, 24, live_channel(), Some("b".into())));
        {
            let entry = pty.sessions.get("live-reattach").unwrap();
            let s = entry.lock().unwrap();
            let sink = s.sink.lock().unwrap();
            assert!(sink.channel.is_some());
            assert_eq!(sink.attachment.as_deref(), Some("b"));
        }
        pty.kill("live-reattach");
    }

    #[test]
    fn a_replayed_prefix_is_not_sent_again_by_the_flusher() {
        // Batch covers stream bytes [start, end); the replay already carried [0, through).
        assert_eq!(unreplayed_from(10, 20, 20), None); // fully before: dropped
        assert_eq!(unreplayed_from(10, 20, 25), None);
        assert_eq!(unreplayed_from(10, 20, 14), Some(4)); // straddling: suffix only
        assert_eq!(unreplayed_from(10, 20, 10), Some(0)); // fully after: whole
        assert_eq!(unreplayed_from(10, 20, 0), Some(0));
    }

    #[test]
    fn the_rings_total_keeps_counting_past_its_cap() {
        let ring = RingBuffer::new(4);
        ring.push(b"abc");
        ring.push(b"defgh");
        let (bytes, total) = ring.snapshot(16);
        assert_eq!(bytes, b"efgh");
        assert_eq!(total, 8);
    }

    #[cfg(unix)]
    #[test]
    fn the_held_snapshot_is_consumed_by_the_first_attach() {
        let pty = PtyManager::default();
        let _rx = pty.insert_test_session("held-once", &["cat"]);
        {
            let entry = pty.sessions.get("held-once").unwrap();
            let mut s = entry.lock().unwrap();
            s.held_snapshot = Some(b"history".to_vec());
            s.tmux_wrapped = true;
        }
        assert_eq!(
            pty.first_frame_for_attach("held-once"),
            Some(b"history".to_vec())
        );
        assert_eq!(pty.first_frame_for_attach("held-once"), None);
        pty.kill("held-once");
    }

    #[test]
    fn output_batch_after_quiet_spell_is_not_held() {
        // Keystroke echo: nothing flushed recently, so the chunk goes out alone and at once
        // even though a long frame is configured.
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(b"a".to_vec()).unwrap();
        let started = std::time::Instant::now();
        let batch = next_output_batch(&rx, None, std::time::Duration::from_secs(5)).unwrap();
        assert_eq!(batch, b"a");
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
    }

    #[test]
    fn output_batch_merges_what_is_queued_in_order() {
        let (tx, rx) = std::sync::mpsc::channel();
        for chunk in [&b"one "[..], b"two ", b"three"] {
            tx.send(chunk.to_vec()).unwrap();
        }
        assert_eq!(
            next_output_batch(&rx, None, OUTPUT_FRAME).unwrap(),
            b"one two three"
        );
    }

    #[test]
    fn output_batch_while_streaming_waits_for_the_frame_boundary() {
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(b"x".to_vec()).unwrap();
        let later = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(20));
            tx.send(b"y".to_vec()).unwrap();
        });
        // Flushed just now, so this is a stream: "y" lands inside the frame and joins "x".
        let batch = next_output_batch(
            &rx,
            Some(std::time::Instant::now()),
            std::time::Duration::from_secs(2),
        )
        .unwrap();
        later.join().unwrap();
        assert_eq!(batch, b"xy");
    }

    #[test]
    fn output_batch_ends_after_the_reader_is_gone() {
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(b"last".to_vec()).unwrap();
        drop(tx);
        assert_eq!(next_output_batch(&rx, None, OUTPUT_FRAME).unwrap(), b"last");
        assert!(next_output_batch(&rx, None, OUTPUT_FRAME).is_none());
    }

    const ID: &str = "11111111-2222-3333-4444-555555555555";

    #[test]
    fn detached_sink_send_never_counts_a_failure() {
        // Pure helper the reader loop uses; None = detached, must not tick the fail counter.
        let sink: Sink = Arc::new(Mutex::new(SinkState::default()));
        assert_eq!(send_to_sink(&sink, "x".into()), SinkSend::Detached);
        let live: Sink = Arc::new(Mutex::new(SinkState::attached(
            tauri::ipc::Channel::new(|_| Ok(())),
            None,
        )));
        assert_eq!(send_to_sink(&live, "x".into()), SinkSend::Ok);
    }

    fn live_channel() -> Channel<String> {
        tauri::ipc::Channel::new(|_| Ok(()))
    }

    #[test]
    fn detach_with_a_stale_attachment_leaves_the_newer_sink() {
        let sink: Sink = Arc::new(Mutex::new(SinkState::attached(
            live_channel(),
            Some("a".into()),
        )));
        // Re-attach by a newer terminal.
        sink.lock()
            .unwrap()
            .attach(live_channel(), Some("b".into()));
        assert!(!sink.lock().unwrap().detach_if("a"));
        assert!(sink.lock().unwrap().channel.is_some());
        assert_eq!(send_to_sink(&sink, "x".into()), SinkSend::Ok);
    }

    #[test]
    fn detach_with_the_current_attachment_clears_the_sink() {
        let sink: Sink = Arc::new(Mutex::new(SinkState::attached(
            live_channel(),
            Some("a".into()),
        )));
        assert!(sink.lock().unwrap().detach_if("a"));
        assert!(sink.lock().unwrap().channel.is_none());
        assert_eq!(send_to_sink(&sink, "x".into()), SinkSend::Detached);
    }

    #[test]
    fn detach_never_matches_a_sink_with_no_attachment() {
        let sink: Sink = Arc::new(Mutex::new(SinkState::attached(live_channel(), None)));
        assert!(!sink.lock().unwrap().detach_if("a"));
        assert!(!sink.lock().unwrap().detach_if(""));
        assert!(sink.lock().unwrap().channel.is_some());
    }

    #[test]
    fn detach_of_an_unknown_session_is_false() {
        let pty = PtyManager::new();
        assert!(!pty.detach_attachment("no-such-session", "a"));
    }

    #[test]
    fn detach_flips_sink_and_reattach_restores() {
        let sink: Sink = Arc::new(Mutex::new(SinkState::attached(
            tauri::ipc::Channel::new(|_| Ok(())),
            None,
        )));
        sink.lock().unwrap().detach(); // what detach() does
        assert_eq!(send_to_sink(&sink, "x".into()), SinkSend::Detached);
        sink.lock()
            .unwrap()
            .attach(tauri::ipc::Channel::new(|_| Ok(())), None);
        assert_eq!(send_to_sink(&sink, "x".into()), SinkSend::Ok);
    }

    #[test]
    fn destroying_a_session_drops_its_scrollback_but_retiring_keeps_it() {
        // The whole difference between hibernating a session and deleting one. A retired
        // session has to come back looking like it survived a reboot, and it cannot do that
        // without its snapshot -- the same contract `session_budget`'s reaper depends on.
        assert!(!Teardown::Destroy.keeps_snapshot());
        assert!(Teardown::Retire.keeps_snapshot());
    }

    #[test]
    fn conductor_spawn_sets_subagent_model_env() {
        assert_eq!(
            subagent_model_env(true),
            Some(("CLAUDE_CODE_SUBAGENT_MODEL", "claude-haiku-4-5-20251001"))
        );
    }

    #[test]
    fn worker_spawn_does_not_set_subagent_model_env() {
        assert_eq!(subagent_model_env(false), None);
    }

    #[test]
    fn injected_text_is_bracketed_and_ends_in_a_bare_cr() {
        // The CR must fall OUTSIDE the paste, or the TUI reads it as one more newline in
        // the pasted body and the message waits in the composer for a human.
        assert_eq!(
            paste_and_submit("ship it"),
            "\u{1b}[200~ship it\u{1b}[201~\r"
        );
    }

    #[test]
    fn a_newline_in_the_brief_stays_inside_the_paste() {
        let out = paste_and_submit("line one\nline two");
        assert!(out.starts_with("\u{1b}[200~line one\nline two\u{1b}[201~"));
        assert!(out.ends_with("\u{1b}[201~\r"));
    }

    #[test]
    fn an_escape_in_the_brief_cannot_close_the_paste_early() {
        // Otherwise a body carrying `CSI 201~` ends the paste and the rest of it arrives
        // as keystrokes -- an injection surface, not a formatting quirk.
        let out = paste_and_submit("safe\u{1b}[201~rm -rf /");
        assert_eq!(out.matches("\u{1b}[201~").count(), 1);
        assert_eq!(out, "\u{1b}[200~safe[201~rm -rf /\u{1b}[201~\r");
    }

    #[test]
    fn strip_ansi_removes_csi_and_osc_sequences() {
        let raw = "\x1b[31mhello\x1b[0m \x1b[2Kworld";
        assert_eq!(strip_ansi(raw), "hello world");
        // OSC title set, BEL-terminated, is removed too.
        assert_eq!(strip_ansi("\x1b]0;title\x07done"), "done");
    }

    #[test]
    fn ring_buffer_keeps_only_the_tail() {
        let buf = RingBuffer::new(8);
        buf.push(b"abcdef");
        buf.push(b"ghij"); // total 10 -> keep last 8
        assert_eq!(buf.tail_string(100), "cdefghij");
    }

    /// A unique, empty `.../projects` dir for one test.
    fn fresh_projects_dir(tag: &str) -> PathBuf {
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir()
            .join(format!("conduit_pty_test_{tag}_{}_{n}", std::process::id()))
            .join("projects");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp projects dir");
        dir
    }

    /// Plant `<projects>/<slug>/<id>.jsonl` to simulate a Claude transcript.
    fn plant_transcript(projects: &Path, slug: &str, id: &str) {
        let slug_dir = projects.join(slug);
        fs::create_dir_all(&slug_dir).unwrap();
        fs::write(slug_dir.join(format!("{id}.jsonl")), b"{}\n").unwrap();
    }

    #[test]
    fn transcript_absent_in_empty_store() {
        let projects = fresh_projects_dir("absent");
        assert!(!transcript_exists(ID, &projects));
    }

    #[test]
    fn transcript_found_under_any_slug() {
        let projects = fresh_projects_dir("found");
        // Arbitrary slug incl. dots — detection must NOT depend on the cwd-slug algorithm.
        plant_transcript(&projects, "-some-weird-Slug.with.dots", ID);
        assert!(transcript_exists(ID, &projects));
    }

    #[test]
    fn transcript_other_ids_ignored() {
        let projects = fresh_projects_dir("others");
        plant_transcript(&projects, "-proj", "99999999-0000-0000-0000-000000000000");
        assert!(!transcript_exists(ID, &projects));
    }

    #[test]
    fn transcript_missing_dir_is_false() {
        let missing = std::env::temp_dir().join("conduit_pty_does_not_exist_dir/projects");
        let _ = fs::remove_dir_all(&missing);
        assert!(!transcript_exists(ID, &missing));
    }

    #[cfg(not(windows))]
    #[test]
    fn build_script_wraps_adapter_invocation_with_conduit_env() {
        let script = build_script(
            &crate::agent::ClaudeAdapter,
            "sid-1",
            7777,
            "/repo",
            "/bin/zsh",
            None,
            None,
            None,
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            false, // strict_mcp
            &[],   // denied_mcp
            None,  // ide_port
            &[],
        );
        assert!(script.contains("export CONDUIT_SESSION_ID='sid-1' CONDUIT_HOOK_PORT=7777"));
        // The endpoint file rides the export line too, or a tmux server started by another
        // Conduit instance hands its sessions that instance's hook port.
        let endpoint = shell_quote(&crate::hooks::endpoint_file_path().to_string_lossy());
        assert!(script.contains(&format!(
            "CONDUIT_HOOK_PORT=7777 CONDUIT_HOOK_ENDPOINT={endpoint}"
        )));
        // The hook key is a secret: it rides the session's env file, never the command line
        // every account can list (memory acceptance finding 2).
        assert!(!script.contains("CONDUIT_HOOK_KEY"), "{script}");
        assert!(!script.contains(&crate::url_key::key(crate::url_key::HOOK, "sid-1")));
        assert!(script.contains("claude --session-id 'sid-1' || claude"));
        assert!(script.contains("cd '/repo' &&"));
        // No IDE announce → neither env var appears anywhere.
        assert!(!script.contains("CLAUDE_CODE_SSE_PORT"));
        assert!(!script.contains("ENABLE_IDE_INTEGRATION"));
    }

    #[cfg(not(windows))]
    #[test]
    fn env_export_prefix_quotes_values_and_drops_bad_keys() {
        assert_eq!(env_export_prefix(&[]), "");
        let env = vec![
            (
                "CLAUDE_CONFIG_DIR".to_string(),
                "/Users/a b/.claude-arlo".to_string(),
            ),
            ("HOME".to_string(), "/it's".to_string()),
            ("BAD;rm".to_string(), "x".to_string()),
            ("1X".to_string(), "x".to_string()),
        ];
        assert_eq!(
            env_export_prefix(&env),
            "export CLAUDE_CONFIG_DIR='/Users/a b/.claude-arlo' HOME='/it'\\''s'; "
        );
        let only_bad = vec![("".to_string(), "x".to_string())];
        assert_eq!(env_export_prefix(&only_bad), "");
    }

    #[cfg(not(windows))]
    #[test]
    fn account_env_rides_the_script_for_a_flat_config_dir() {
        // A `CLAUDE_CONFIG_DIR=~/.claude-x claude` alias layout: the dir is not named
        // `.claude`, so the redirect is CLAUDE_CONFIG_DIR, and it must be in the exported
        // prefix (the only channel that survives the tmux server), not just cmd.env.
        let tmp = std::env::temp_dir().join(format!("conduit-acct-{}", uuid::Uuid::new_v4()));
        let dir = tmp.join(".claude-arlo");
        std::fs::create_dir_all(&dir).unwrap();
        use crate::agent::ProviderAdapter as _;
        let env = crate::agent::ClaudeAdapter.account_env(dir.to_str().unwrap());
        let prefix = env_export_prefix(&env);
        assert_eq!(
            prefix,
            format!(
                "export CLAUDE_CONFIG_DIR={}; ",
                shell_quote(dir.to_str().unwrap())
            )
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(not(windows))]
    #[test]
    fn continuity_identity_rides_the_export_line_only_when_enabled() {
        let on = env_export_prefix(&continuity_env("sid-9", true));
        assert!(on.contains("CONTINUITY_SESSION_ID='sid-9'"), "{on}");
        assert!(on.contains("CONTINUITY_AGENT_ID='sid-9'"), "{on}");
        let off = env_export_prefix(&continuity_env("sid-9", false));
        assert!(!off.contains("CONTINUITY_"), "{off}");
        assert!(continuity_env("sid-9", false).is_empty());
    }

    #[cfg(not(windows))]
    #[test]
    fn build_script_exports_ide_port_when_present() {
        // The IDE vars MUST ride the export line: `cmd.env` dies at the tmux server
        // boundary for every session after the first (the server keeps its own env),
        // and the export inside `sh -c` is the mechanism that already carries
        // CONDUIT_SESSION_ID per session.
        let script = build_script(
            &crate::agent::ClaudeAdapter,
            "sid-1",
            7777,
            "/repo",
            "/bin/zsh",
            None,
            None,
            None,
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            false, // strict_mcp
            &[],   // denied_mcp
            Some(61234),
            &[],
        );
        let endpoint = shell_quote(&crate::hooks::endpoint_file_path().to_string_lossy());
        assert!(script.contains(&format!(
            "export CONDUIT_SESSION_ID='sid-1' CONDUIT_HOOK_PORT=7777 \
             CONDUIT_HOOK_ENDPOINT={endpoint} CLAUDE_CODE_SSE_PORT=61234 ENABLE_IDE_INTEGRATION=true;"
        )));
    }

    #[cfg(not(windows))]
    #[test]
    fn build_script_keeps_a_private_session_from_calling_a_service() {
        let denied = vec!["mcp__sentry".to_string(), "mcp__linear".to_string()];
        let script = build_script(
            &crate::agent::ClaudeAdapter,
            "sid-1",
            7777,
            "/repo",
            "/bin/zsh",
            None,
            None,
            None, // mcp_config: the deny stands with no config at all
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            false, // strict_mcp
            &denied,
            None, // ide_port
            &[],
        );
        assert!(
            script.contains("--disallowedTools 'mcp__sentry mcp__linear'"),
            "{script}"
        );

        // Nothing denied: the flag is not there at all.
        let script = build_script(
            &crate::agent::ClaudeAdapter,
            "sid-1",
            7777,
            "/repo",
            "/bin/zsh",
            None,
            None,
            None, // mcp_config: the deny stands with no config at all
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            false, // strict_mcp
            &[],
            None, // ide_port
            &[],
        );
        assert!(!script.contains("--disallowedTools"), "{script}");

        // Claude's own flag: another agent's command line must never grow it.
        let script = build_script(
            &crate::agent::CodexAdapter,
            "sid-1",
            7777,
            "/repo",
            "/bin/zsh",
            None,
            None,
            None, // mcp_config: the deny stands with no config at all
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            false, // strict_mcp
            &denied,
            None, // ide_port
            &[],
        );
        assert!(!script.contains("--disallowedTools"), "{script}");
    }

    #[cfg(not(windows))]
    #[test]
    fn build_script_appends_strict_mcp_config_when_set() {
        let script = build_script(
            &crate::agent::ClaudeAdapter,
            "sid-1",
            7777,
            "/repo",
            "/bin/zsh",
            None,
            None,
            Some("/cfg/mcp.json"),
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            true, // strict_mcp
            &[],  // denied_mcp
            None, // ide_port
            &[],
        );
        assert!(script.contains("--mcp-config '/cfg/mcp.json'"));
        assert!(script.contains("--strict-mcp-config"));
    }

    #[cfg(not(windows))]
    #[test]
    fn build_script_omits_strict_mcp_config_by_default() {
        // The Conductor passes an mcp-config WITHOUT strict mode: it must keep inheriting
        // the user's own MCP servers, exactly as it did before session allowlists existed.
        let script = build_script(
            &crate::agent::ClaudeAdapter,
            "sid-1",
            7777,
            "/repo",
            "/bin/zsh",
            None,
            None,
            Some("/cfg/mcp.json"),
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            false, // strict_mcp
            &[],   // denied_mcp
            None,  // ide_port
            &[],
        );
        assert!(script.contains("--mcp-config '/cfg/mcp.json'"));
        assert!(!script.contains("--strict-mcp-config"));
    }

    #[cfg(not(windows))]
    #[test]
    fn build_script_appends_conductor_flags_and_prompt() {
        let adapter = crate::agent::adapter_for(crate::agent::AgentId::Claude);
        let script = build_script(
            &*adapter,
            "sid-1",
            8423,
            "/repo",
            "/bin/zsh",
            None,                     // worktree
            Some("/cfg/hooks.json"),  // settings
            Some("/cfg/mcp.json"),    // mcp_config
            None,                     // plugin_dir
            &[],                      // extra_plugin_dirs
            Some("/cfg/persona.txt"), // system_prompt_file
            None,                     // initial_prompt
            None,                     // prompt_file
            None,                     // projects_dir
            None,                     // model
            None,                     // effort
            None,
            false, // strict_mcp
            &[],   // denied_mcp
            None,  // ide_port
            &[],
        );
        assert!(script.contains("--settings '/cfg/hooks.json'"), "{script}");
        assert!(script.contains("--mcp-config '/cfg/mcp.json'"), "{script}");
        // The persona rides as a FILE path, never inline text (see write_prompt_file):
        // the bare `--append-system-prompt` (no `-file`) must not appear.
        assert!(
            script.contains("--append-system-prompt-file '/cfg/persona.txt'"),
            "{script}"
        );
        assert!(
            !script.contains("--append-system-prompt "),
            "persona must never be inlined: {script}"
        );
    }

    /// The regression this whole indirection exists for. A multi-word initial prompt used
    /// to reach the agent as one argument per WORD ("too many arguments. Expected 1
    /// argument but got 16"), because cmd re-parses the `/K` argument and `ArgvQuote`'s
    /// `\"` is not an escape it understands. The command line must therefore carry no
    /// double quote at all -- only the caret-escaped script path.
    #[cfg(windows)]
    #[test]
    fn windows_spawn_arg_carries_no_quotes_and_hides_the_prompt() {
        let adapter = crate::agent::adapter_for(crate::agent::AgentId::CommandCode);
        let inner = build_script_win(
            &*adapter,
            ID,
            None,
            None,
            None,
            None,
            &[], // extra_plugin_dirs
            None,
            Some("Refactor the parser and add sixteen distinct words here right now ok"),
            None, // prompt_file
            None,
            None,
            None,
            None,
            false,
            &[], // denied_mcp
            &[],
        );
        assert!(
            inner.contains('"'),
            "the invocation itself is quoted: {inner}"
        );

        let path = write_spawn_script(ID, &inner).expect("write spawn script");
        let arg = cmd_caret_escape(&path);
        assert!(
            !arg.contains('"'),
            "a quote on the /K command line is the bug: {arg}"
        );

        let body = fs::read_to_string(&path).unwrap();
        assert!(body.starts_with('@'), "line-local echo suppression: {body}");
        assert!(
            !body.contains("echo off"),
            "`@echo off` would disable the prompt of the shell /K leaves behind: {body}"
        );
        assert!(body.contains(&inner), "{body}");
        let _ = fs::remove_file(&path);
    }

    #[cfg(windows)]
    #[test]
    fn caret_escape_covers_cmd_metacharacters_and_spaces() {
        // A data dir under a user profile with a space is the common case, and the one
        // that silently produced a truncated path before.
        assert_eq!(
            cmd_caret_escape(r"C:\Users\A B\ConduitTauri\spawn-1.cmd"),
            r"C:\Users\A^ B\ConduitTauri\spawn-1.cmd"
        );
        // `%` must be escaped or cmd substitutes an env var into the path; `&` would end
        // the command outright.
        assert_eq!(cmd_caret_escape("a%B%c&d"), "a^%B^%c^&d");
        // Backslash and colon are NOT special to cmd and must pass through untouched,
        // or every path on Windows would be mangled.
        assert_eq!(cmd_caret_escape(r"C:\x\y"), r"C:\x\y");
    }

    /// `claude '- fix the tests'` answers "unknown option" and never starts (measured), so a
    /// bullet list sent to a stopped session was lost with it.
    #[test]
    fn a_first_prompt_that_looks_like_an_option_does_not() {
        assert_eq!(first_prompt("- fix\n- test".into()), " - fix\n- test");
        assert_eq!(first_prompt("--help me".into()), " --help me");
        assert_eq!(first_prompt("fix - now".into()), "fix - now");
        // and `claude update` updates Claude instead of telling it anything (measured with mcp)
        assert_eq!(first_prompt("update".into()), " update");
        assert_eq!(first_prompt("update the docs".into()), "update the docs");
    }

    #[cfg(not(windows))]
    #[test]
    fn build_script_passes_initial_prompt_positional() {
        let adapter = crate::agent::adapter_for(crate::agent::AgentId::Claude);
        let script_with = |file: Option<&str>| {
            build_script(
                &*adapter,
                "sid-2",
                8423,
                "/repo",
                "/bin/zsh",
                None,
                None,
                None,
                None, // plugin_dir
                &[],  // extra_plugin_dirs
                None,
                Some("implement the parser"),
                file, // prompt_file
                None,
                None,
                None,
                None,
                false, // strict_mcp
                &[],   // denied_mcp
                None,  // ide_port
                &[],
            )
        };
        // The normal path: the script reads the prompt file into a variable, deletes the
        // file, and both `||` branches pass the variable as one positional.
        let script = script_with(Some("/data/initial-prompt-sid-2.txt"));
        let (outer, inner) = script
            .split_once("cd '/repo' && sh -c '")
            .unwrap_or_else(|| panic!("a prompted agent runs in its own sh -c: {script}"));
        // Fish parses the outer script: no POSIX-only assignment may sit at top level.
        assert!(!outer.contains("CONDUIT_INITIAL_PROMPT="), "{script}");
        assert!(
            inner.starts_with(
                "CONDUIT_INITIAL_PROMPT=$(cat '\\''/data/initial-prompt-sid-2.txt'\\''); rm -f "
            ),
            "prompt must be loaded from its file before the agent starts: {script}"
        );
        assert!(
            inner.contains(" \"$CONDUIT_INITIAL_PROMPT\" || ")
                && inner.contains(" ${CONDUIT_INITIAL_PROMPT:+\"$CONDUIT_INITIAL_PROMPT\"}; }"),
            "both branches pass the prompt as one quoted positional: {script}"
        );
        assert!(script.ends_with("'; exec /bin/zsh -i -l"), "{script}");
        assert!(!script.contains("implement the parser"), "{script}");

        // The write-failed fallback still inlines a quoted positional.
        let script = script_with(None);
        assert!(
            script.contains("'implement the parser'"),
            "prompt must be a quoted positional: {script}"
        );
    }

    #[cfg(unix)]
    fn prompt_test_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("conduit-prompt-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A prompt with every character a shell or a JSON layer could mangle, padded to the
    /// 64 KB `/open` accepts.
    fn hostile_64k_prompt() -> String {
        let unit = "Fix 'it' \"now\" $HOME `id` \\ 100% !bang\n\ttabbed line\n";
        let mut p = unit.repeat(65_536 / unit.len());
        while p.len() < 65_536 {
            p.push('x');
        }
        p
    }

    #[cfg(not(windows))]
    #[test]
    fn a_64_kb_prompt_rides_a_file_not_the_command_line() {
        let dir = prompt_test_dir();
        let prompt = hostile_64k_prompt();
        assert_eq!(prompt.len(), 65_536);
        let file = write_prompt_file_in(&dir, "sid-64", &prompt).expect("write prompt file");
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            prompt,
            "exact prompt on disk"
        );

        let adapter = crate::agent::adapter_for(crate::agent::AgentId::Claude);
        let script = build_script(
            &*adapter,
            "sid-64",
            8423,
            "/repo",
            "/bin/zsh",
            None,
            None,
            None,
            None,
            &[], // extra_plugin_dirs
            None,
            Some(&prompt),
            Some(&file),
            None,
            None,
            None,
            None,
            false,
            &[], // denied_mcp
            None,
            &[],
        );
        assert!(script.len() < 1024, "{} bytes: {script}", script.len());
        assert!(script.contains(&shell_quote(&file)), "{script}");
        assert!(!script.contains("tabbed line"), "prompt inlined: {script}");
        fs::remove_dir_all(&dir).ok();
    }

    /// The whole prompted script, run for real with persistence off: an outer POSIX shell
    /// stands in for `$SHELL -c`, a fake `claude` on PATH records what it received, and
    /// `true` stands in for the trailing interactive shell. Also parsed by `fish -n` when
    /// fish is installed, since a fish `$SHELL` runs this script directly.
    #[cfg(unix)]
    #[test]
    fn a_prompted_script_delivers_the_exact_prompt_and_parses_under_fish() {
        use std::os::unix::fs::PermissionsExt;
        let dir = prompt_test_dir();
        let bin = dir.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let out_file = dir.join("got.txt");
        let fake = bin.join("claude");
        fs::write(
            &fake,
            format!(
                "#!/bin/sh\nfor a; do last=$a; done\nprintf '%s|%s' \"$#\" \"$last\" > {}\n",
                shell_quote(&out_file.to_string_lossy())
            ),
        )
        .unwrap();
        fs::set_permissions(&fake, fs::Permissions::from_mode(0o755)).unwrap();

        let prompt = hostile_64k_prompt().trim_end_matches('\n').to_string();
        let file = write_prompt_file_in(&dir, "sid-e2e", &prompt).unwrap();
        let adapter = crate::agent::adapter_for(crate::agent::AgentId::Claude);
        let script = build_script(
            &*adapter,
            "sid-e2e",
            8423,
            &dir.to_string_lossy(),
            "true",
            None,
            None,
            None,
            None,
            &[], // extra_plugin_dirs
            None,
            Some(&prompt),
            Some(&file),
            None,
            None,
            None,
            None,
            false,
            &[], // denied_mcp
            None,
            &[],
        );
        let path = format!(
            "{}:{}",
            bin.display(),
            std::env::var("PATH").unwrap_or_default()
        );
        let status = std::process::Command::new("sh")
            .arg("-c")
            .arg(&script)
            .env("PATH", &path)
            .status()
            .unwrap();
        assert!(status.success(), "{script}");
        // `--session-id <id> <prompt>`: three args, the prompt intact as the last one.
        assert_eq!(
            fs::read_to_string(&out_file).unwrap(),
            format!("3|{prompt}")
        );
        assert!(
            !Path::new(&file).exists(),
            "the script deletes the prompt file"
        );

        if let Ok(out) = std::process::Command::new("fish")
            .args(["-n", "-c", &script])
            .output()
        {
            assert!(
                out.status.success(),
                "fish cannot parse the script: {}\n{script}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
        fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn prompt_file_is_owner_only_and_replaces_a_looser_leftover() {
        use std::os::unix::fs::PermissionsExt;
        let dir = prompt_test_dir();
        let stale = prompt_file_path_in(&dir, "sid-m");
        fs::write(&stale, "old").unwrap();
        fs::set_permissions(&stale, fs::Permissions::from_mode(0o644)).unwrap();
        let file = write_prompt_file_in(&dir, "sid-m", "new").unwrap();
        let mode = fs::metadata(&file).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
        fs::remove_dir_all(&dir).ok();
    }

    /// Run the real prefix under `sh`: the agent gets the exact prompt as ONE argument
    /// (printf is a builtin, so 64 KB is no exec limit here), and the file is gone before
    /// the agent would start.
    #[cfg(unix)]
    #[test]
    fn the_prompt_prefix_hands_over_the_exact_prompt_and_deletes_the_file() {
        let dir = prompt_test_dir();
        let prompt = hostile_64k_prompt().trim_end_matches('\n').to_string();
        let file = write_prompt_file_in(&dir, "sid-sh", &prompt).unwrap();
        let (load, arg) = posix_prompt(Some(&prompt), Some(&file));
        let arg = arg.unwrap();
        let out = std::process::Command::new("sh")
            .arg("-c")
            .arg(format!("{load}printf '%s' {arg}; printf '|%s' \"$#\""))
            .output()
            .unwrap();
        assert!(out.status.success());
        let stdout = String::from_utf8(out.stdout).unwrap();
        assert_eq!(stdout.strip_suffix("|0"), Some(prompt.as_str()));
        assert!(
            !Path::new(&file).exists(),
            "the script deletes the prompt file"
        );
        fs::remove_dir_all(&dir).ok();
    }

    /// The second command is for a start that was refused. An agent that ran and then died
    /// took its first message long ago, and must not be given it again.
    #[cfg(unix)]
    #[test]
    fn a_first_message_is_not_given_again_after_a_crash() {
        let word = format!("\"${PROMPT_VAR}\"");
        let line = format!("false {word} || printf '%s|' again --flag {word}");
        let run = |secs: u64| {
            let script = format!("{PROMPT_VAR}='do  it'; {}", prompt_once(&line, secs));
            let out = std::process::Command::new("sh")
                .args(["-c", &script])
                .output()
                .unwrap();
            assert!(out.status.success(), "{script}");
            String::from_utf8(out.stdout).unwrap()
        };
        assert_eq!(run(60), "again|--flag|do  it|", "refused at once");
        assert_eq!(run(0), "again|--flag|", "it had been running");

        // killed: it had started, however soon that was
        let killed = prompt_once(
            &format!("sh -c 'kill -9 $$' x {word} || printf '%s|' again {word}"),
            60,
        );
        let out = std::process::Command::new("sh")
            .args(["-c", &format!("{PROMPT_VAR}=words; {killed}")])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "again|");

        // one that worked runs nothing else, and a line of another shape is left alone
        let ok = prompt_once(&format!("true {word} || echo no {word}"), 0);
        let out = std::process::Command::new("sh")
            .args(["-c", &ok])
            .output()
            .unwrap();
        assert_eq!(out.stdout, b"");
        let other = format!("agent run {word}; agent || agent --plain");
        assert_eq!(prompt_once(&other, 0), other);
    }

    /// Windows has no `$(cat file)` and caps a command line at 32767 chars: a long or
    /// multi-line prompt is replaced by an instruction to read the file, and a short
    /// single-line one is still inlined.
    #[test]
    fn windows_prompt_arg_points_at_the_file_for_a_long_or_multiline_prompt() {
        let file = r"C:\Users\u\AppData\Roaming\ConduitTauri\initial-prompt-s.txt";
        let long = hostile_64k_prompt();
        let arg = windows_prompt_arg(Some(&long), Some(file)).unwrap();
        assert!(arg.len() < 300, "{arg}");
        assert!(arg.contains(file), "{arg}");

        let multi = windows_prompt_arg(Some("line one\nline two"), Some(file)).unwrap();
        assert!(
            multi.contains(file) && !multi.contains("line one"),
            "{multi}"
        );

        // Short in bytes, long once quoted: win_quote doubles `"` (and shell_quote turns
        // `'` into four chars), so the limit must be measured on the quoted form.
        let quotes = "\"'".repeat(700);
        assert!(quotes.len() <= WIN_INLINE_PROMPT_MAX);
        let arg = windows_prompt_arg(Some(&quotes), Some(file)).unwrap();
        assert!(arg.contains(file) && !arg.contains("\"'\"'"), "{arg}");

        let short = windows_prompt_arg(Some("say hello"), Some(file)).unwrap();
        assert_eq!(short, quote_arg("say hello"));

        // No file to point at: a line break must still never reach the batch line.
        let flat = windows_prompt_arg(Some("a\r\nb"), None).unwrap();
        assert!(!flat.contains(['\r', '\n']), "{flat}");
        assert_eq!(windows_prompt_arg(None, Some(file)), None);
    }

    #[test]
    fn broadcast_delivers_same_frame_to_all() {
        let (tx1, rx1) = sync_channel(8);
        let (tx2, rx2) = sync_channel(8);
        let mut subs = vec![(1u64, tx1), (2u64, tx2)];
        broadcast(&mut subs, "QUJD");
        assert_eq!(rx1.recv().unwrap(), "QUJD");
        assert_eq!(rx2.recv().unwrap(), "QUJD");
        assert_eq!(subs.len(), 2);
    }

    #[test]
    fn broadcast_prunes_disconnected() {
        let (tx1, rx1) = sync_channel(8);
        let (tx2, rx2) = sync_channel(8);
        drop(rx2);
        let mut subs = vec![(1u64, tx1), (2u64, tx2)];
        broadcast(&mut subs, "Zg==");
        assert_eq!(rx1.recv().unwrap(), "Zg==");
        assert_eq!(subs.len(), 1);
        assert_eq!(subs[0].0, 1);
    }

    #[test]
    fn broadcast_slow_subscriber_drops_frame_not_others() {
        let (tx_slow, _rx_slow) = sync_channel(1);
        tx_slow.try_send("queued".into()).unwrap();
        let (tx_fast, rx_fast) = sync_channel(8);
        let mut subs = vec![(1u64, tx_slow), (2u64, tx_fast)];
        broadcast(&mut subs, "next");
        assert_eq!(rx_fast.recv().unwrap(), "next");
        assert_eq!(subs.len(), 2);
    }

    /// A line break would end the batch line and run the rest as a new command.
    #[cfg(windows)]
    #[test]
    fn win_quote_never_lets_a_line_break_through() {
        for q in [
            win_quote("opus\r\ncalc.exe"),
            win_quote_cmdline("opus\ncalc.exe"),
        ] {
            assert!(!q.contains(['\r', '\n']), "{q:?}");
            assert!(q.starts_with('"'), "a flattened value is quoted: {q:?}");
        }
        assert_eq!(win_quote("a\tb"), "\"a b\"");
    }

    #[cfg(windows)]
    #[test]
    fn win_quote_bare_vs_quoted() {
        // UUIDs / flags / space-free paths stay bare (cmd needs no quoting).
        assert_eq!(win_quote(ID), ID);
        assert_eq!(win_quote("--session-id"), "--session-id");
        assert_eq!(win_quote(r"C:\Users\me\.claude"), r"C:\Users\me\.claude");
        // Spaces force double-quoting; embedded quotes are doubled.
        assert_eq!(win_quote("hello world"), "\"hello world\"");
        assert_eq!(win_quote(r"C:\a b\h.json"), "\"C:\\a b\\h.json\"");
    }

    #[cfg(windows)]
    #[test]
    fn win_quote_cmdline_neutralizes_percent_expansion() {
        // cmd.exe expands %VAR% even inside double quotes -- a mission/prompt string
        // containing e.g. "%CONDUIT_OC_APIKEY%" must never reach the command line
        // un-escaped. Verified empirically against a real cmd.exe (see the doc comment
        // on win_quote): '^' before '%' blocks expansion; escaping '%' alone does not.
        assert_eq!(
            win_quote_cmdline("leak %CONDUIT_OC_APIKEY% here"),
            "\"leak ^%CONDUIT_OC_APIKEY^% here\""
        );
        // An attacker-supplied caret placed right before a '%' must not be able to
        // cancel the escape by pairing up with it (an even number of carets in front
        // of a '%' un-escapes it) -- caret must be escaped before percent is.
        assert_eq!(
            win_quote_cmdline("leak ^%CONDUIT_OC_APIKEY% here"),
            "\"leak ^^^%CONDUIT_OC_APIKEY^% here\""
        );
        assert_eq!(
            win_quote_cmdline("leak ^^%CONDUIT_OC_APIKEY% here"),
            "\"leak ^^^^^%CONDUIT_OC_APIKEY^% here\""
        );
    }

    #[cfg(windows)]
    #[test]
    fn win_quote_doubles_percent_for_the_batch_spawn_script() {
        assert_eq!(
            win_quote("leak %CONDUIT_OC_APIKEY% here"),
            "\"leak %%CONDUIT_OC_APIKEY%% here\""
        );
        // A caret is literal inside quotes in a batch file, so it is left alone.
        assert_eq!(win_quote("a^b 80%"), "\"a^b 80%%\"");
    }

    /// Runs the quoted words through a REAL batch file, the way a spawn script runs them,
    /// and checks what arrives. `echo` prints its arguments after cmd's percent pass, so
    /// each word must come back exactly as `"<original>"`.
    #[cfg(windows)]
    #[test]
    fn win_quote_survives_a_real_batch_file() {
        use std::os::windows::process::CommandExt;
        let words = [
            "raise coverage to 80%",
            "a^b and a^^b",
            "leak %USERNAME% here",
            "two 50% and 60%",
            "caret then percent ^%PATH%",
        ];
        let line: Vec<String> = words.iter().map(|w| win_quote(w)).collect();
        let dir = std::env::temp_dir().join(format!("conduit-winquote-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let bat = dir.join("q.cmd");
        fs::write(&bat, format!("@echo {}\r\n", line.join(" "))).unwrap();
        let out = std::process::Command::new("cmd.exe")
            .args(["/D", "/C"])
            .raw_arg(format!("\"{}\"", bat.display()))
            .output()
            .unwrap();
        let _ = fs::remove_dir_all(&dir);
        let got = String::from_utf8_lossy(&out.stdout);
        let want: Vec<String> = words.iter().map(|w| format!("\"{w}\"")).collect();
        assert_eq!(got.trim_end(), want.join(" "));
    }

    #[cfg(windows)]
    #[test]
    fn build_script_win_is_bare_invocation_for_normal_session() {
        // No cd / export / exec: cwd + CONDUIT env are applied natively by CommandBuilder,
        // so a normal session's command line is quote-free.
        let script = build_script_win(
            &crate::agent::ClaudeAdapter,
            ID,
            None,
            None,
            None,
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            false,
            &[], // denied_mcp
            &[],
        );
        assert_eq!(script, format!("claude --session-id {ID} || claude"));
        assert!(!script.contains("cd "));
        assert!(!script.contains("export "));
    }

    #[cfg(windows)]
    #[test]
    fn build_script_win_quotes_spaced_flags() {
        let script = build_script_win(
            &*crate::agent::adapter_for(crate::agent::AgentId::Claude),
            "sid-1",
            None,
            Some(r"C:\cfg dir\hooks.json"),
            None,
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            Some(r"C:\cfg dir\persona.txt"),
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            false,
            &[], // denied_mcp
            &[],
        );
        assert!(
            script.contains("--settings \"C:\\cfg dir\\hooks.json\""),
            "{script}"
        );
        // Persona rides as a (double-quoted, spaced) FILE path -- never inline text. This
        // is the guard for the Windows "command line is too long" Conductor-spawn fix.
        assert!(
            script.contains("--append-system-prompt-file \"C:\\cfg dir\\persona.txt\""),
            "{script}"
        );
        assert!(
            !script.contains("--append-system-prompt \""),
            "persona must never be inlined: {script}"
        );
    }

    #[cfg(windows)]
    #[test]
    fn build_script_win_appends_strict_mcp_config_when_set() {
        let script = build_script_win(
            &*crate::agent::adapter_for(crate::agent::AgentId::Claude),
            "sid-1",
            None,
            None,
            Some(r"C:\cfg\mcp.json"),
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            true, // strict_mcp
            &[],  // denied_mcp
            &[],
        );
        assert!(script.contains("--strict-mcp-config"), "{script}");
    }

    #[cfg(windows)]
    #[test]
    fn build_script_win_conductor_stays_under_cmd_line_limit() {
        // The actual regression guard for "The command line is too long." The persona
        // rides as a FILE path, so the doubled (`||` fallback) invocation stays far under
        // cmd.exe's hard 8191-char ceiling even though the persona itself is ~5 KB.
        let persona_path = r"C:\Users\u\AppData\Roaming\ConduitTauri\conductor-persona-11111111-2222-3333-4444-555555555555.txt";
        let script = build_script_win(
            &*crate::agent::adapter_for(crate::agent::AgentId::Claude),
            ID,
            None,
            None,
            Some(r"C:\Users\u\AppData\Roaming\ConduitTauri\conductor-mcp-x.json"),
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            Some(persona_path),
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            false,
            &[], // denied_mcp
            &[],
        );
        assert!(script.len() < 8000, "len={}: {script}", script.len());
        // Sanity: inlining the real persona twice (the OLD behavior) WOULD have overflowed
        // the limit -- i.e. this test would be meaningless if the persona were tiny.
        assert!(crate::fleet::CONDUCTOR_PERSONA.len() * 2 > 8191);
    }

    #[cfg(not(windows))]
    #[test]
    fn build_script_appends_model_and_effort_flags() {
        let adapter = crate::agent::adapter_for(crate::agent::AgentId::Claude);
        let script = build_script(
            &*adapter,
            "sid-1",
            8423,
            "/repo",
            "/bin/zsh",
            None,
            None,
            None,
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            Some("claude-opus-4-8"),
            Some("high"),
            None,
            false, // strict_mcp
            &[],   // denied_mcp
            None,  // ide_port
            &[],
        );
        assert!(script.contains("--model 'claude-opus-4-8'"), "{script}");
        assert!(script.contains("--effort 'high'"), "{script}");
    }

    #[cfg(not(windows))]
    #[test]
    fn codex_script_uses_model_and_reasoning_config() {
        let script = build_script(
            &*crate::agent::adapter_for(crate::agent::AgentId::Codex),
            "sid-1",
            8423,
            "/repo",
            "/bin/sh",
            None,
            None,
            None,
            None,
            &[], // extra_plugin_dirs
            None,
            None,
            None,
            None, // prompt_file
            Some("gpt-6-sol"),
            Some("high"),
            None,
            false,
            &[], // denied_mcp
            None,
            &[],
        );
        // The per-launch hook overrides lead and the pin follows them; the retry after
        // `||` keeps the hooks and drops only the pin (same contract as the Windows test).
        let (pinned, retry) = script.split_once(" || ").expect("a retry leg");
        assert!(pinned.contains("codex -c 'hooks."), "{script}");
        assert!(
            pinned.ends_with(" -m 'gpt-6-sol' -c 'model_reasoning_effort=high'"),
            "{script}"
        );
        assert!(retry.starts_with("codex -c 'hooks."), "{script}");
        assert!(!retry.contains("gpt-6-sol"), "{script}");
    }

    #[cfg(windows)]
    #[test]
    fn build_script_win_appends_model_and_effort_flags() {
        let script = build_script_win(
            &*crate::agent::adapter_for(crate::agent::AgentId::Claude),
            "sid-1",
            None,
            None,
            None,
            None, // plugin_dir
            &[],  // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            Some("claude-opus-4-8"),
            Some("high"),
            None,
            false,
            &[], // denied_mcp
            &[],
        );
        assert!(script.contains("--model claude-opus-4-8"), "{script}");
        assert!(script.contains("--effort high"), "{script}");
    }

    #[cfg(windows)]
    #[test]
    fn codex_script_win_uses_model_and_reasoning_config() {
        let script = build_script_win(
            &*crate::agent::adapter_for(crate::agent::AgentId::Codex),
            "sid-1",
            None,
            None,
            None,
            None,
            &[], // extra_plugin_dirs
            None,
            None,
            None,
            None, // prompt_file
            Some("gpt-6-sol"),
            Some("high"),
            None,
            false,
            &[], // denied_mcp
            &[],
        );
        // The per-launch hook overrides lead; the pin follows them. The retry after `||`
        // keeps the hooks (structural) and drops only the model pin.
        let (pinned, retry) = script.split_once(" || ").expect("a retry leg");
        assert!(pinned.starts_with("codex -c \"hooks."), "{script}");
        assert!(
            pinned.ends_with(" -m gpt-6-sol -c model_reasoning_effort=high"),
            "{script}"
        );
        assert!(retry.starts_with("codex -c \"hooks."), "{script}");
        assert!(!retry.contains("gpt-6-sol"), "{script}");
    }

    #[cfg(not(windows))]
    #[test]
    fn build_script_appends_plugin_dir_when_present() {
        let adapter = crate::agent::adapter_for(crate::agent::AgentId::Claude);
        let with_plugin = build_script(
            &*adapter,
            "sid-1",
            8423,
            "/repo",
            "/bin/zsh",
            None,
            None,
            None,
            Some("/opt/continuity-plugin"), // plugin_dir
            &[],                            // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            false, // strict_mcp
            &[],   // denied_mcp
            None,  // ide_port
            &[],
        );
        assert!(
            with_plugin.contains("--plugin-dir '/opt/continuity-plugin'"),
            "{with_plugin}"
        );

        // None (continuity off) must add nothing -- purely additive.
        let without_plugin = build_script(
            &*adapter,
            "sid-1",
            8423,
            "/repo",
            "/bin/zsh",
            None,
            None,
            None,
            None,
            &[],
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            false,
            &[], // denied_mcp
            None,
            &[],
        );
        assert!(!without_plugin.contains("--plugin-dir"), "{without_plugin}");
    }

    #[cfg(windows)]
    #[test]
    fn build_script_win_appends_plugin_dir_when_present() {
        let adapter = crate::agent::adapter_for(crate::agent::AgentId::Claude);
        let with_plugin = build_script_win(
            &*adapter,
            "sid-1",
            None,
            None,
            None,
            Some(r"C:\continuity-plugin"), // plugin_dir
            &[],                           // extra_plugin_dirs
            None,
            None,
            None, // prompt_file
            None,
            None,
            None,
            None,
            false,
            &[], // denied_mcp
            &[],
        );
        assert!(
            with_plugin.contains("--plugin-dir C:\\continuity-plugin"),
            "{with_plugin}"
        );

        // None (continuity off) must add nothing -- purely additive.
        let without_plugin = build_script_win(
            &*adapter,
            "sid-1",
            None,
            None,
            None,
            None,
            &[],
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            false,
            &[], // denied_mcp
            &[],
        );
        assert!(!without_plugin.contains("--plugin-dir"), "{without_plugin}");
    }
    /// Everything the program has written back within `within`, joined.
    #[cfg(unix)]
    fn drain(rx: &Receiver<String>, within: Duration) -> String {
        let deadline = std::time::Instant::now() + within;
        let mut out = String::new();
        while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(chunk) => out.push_str(&chunk),
                Err(_) => break,
            }
        }
        out
    }

    #[cfg(unix)]
    const MS: fn(u64) -> Duration = Duration::from_millis;

    #[cfg(unix)]
    #[test]
    fn a_machine_write_goes_in_at_once_when_nobody_is_typing() {
        let pty = PtyManager::new();
        let rx = pty.insert_test_session("s", &["cat"]);
        let started = std::time::Instant::now();
        let out = pty.write_machine_with("s", "hello-machine\r", MS(2000), MS(300), MS(1500));
        assert_eq!(out, Ok(MachineWrite::Sent));
        assert!(started.elapsed() < MS(200), "it waited with no one typing");
        assert!(drain(&rx, MS(500)).contains("hello-machine"));
        pty.kill("s");
    }

    #[cfg(unix)]
    #[test]
    fn a_machine_write_waits_for_the_person_to_send_their_draft() {
        let pty = Arc::new(PtyManager::new());
        let rx = pty.insert_test_session("s", &["cat"]);
        // The person is mid-sentence...
        pty.write_human("s", "half a thou").unwrap();
        let writer = pty.clone();
        let machine = thread::spawn(move || {
            let started = std::time::Instant::now();
            let out = writer.write_machine_with("s", "MACHINE\r", MS(5000), MS(300), MS(4000));
            (out, started.elapsed())
        });
        // ...and finishes 400 ms later.
        thread::sleep(MS(400));
        pty.write_human("s", "ght\r").unwrap();
        let (out, took) = machine.join().unwrap();
        assert_eq!(out, Ok(MachineWrite::Sent));
        assert!(
            took >= MS(400),
            "it went in before the person pressed Enter ({took:?})"
        );
        assert!(
            took < MS(2000),
            "it kept waiting after the draft was sent ({took:?})"
        );
        let seen = drain(&rx, MS(500));
        let human = seen
            .find("half a thought")
            .expect("the person's line arrived whole");
        let machine = seen.find("MACHINE").expect("the machine's line arrived");
        assert!(
            human < machine,
            "the machine's text landed inside the draft: {seen:?}"
        );
        pty.kill("s");
    }

    #[cfg(unix)]
    #[test]
    fn a_machine_write_is_held_when_the_person_never_stops() {
        let pty = PtyManager::new();
        let rx = pty.insert_test_session("s", &["cat"]);
        pty.write_human("s", "still typing").unwrap();
        let out = pty.write_machine_with("s", "MACHINE\r", MS(300), MS(300), MS(60_000));
        assert_eq!(out, Ok(MachineWrite::Held));
        assert!(
            !drain(&rx, MS(300)).contains("MACHINE"),
            "a held write was written anyway"
        );
        pty.kill("s");
    }

    /// Until tmux's client has taken the terminal over, the line discipline turns an Enter
    /// into a new line: the message then sat in the agent's box and joined the next one.
    #[cfg(unix)]
    #[test]
    fn nothing_is_typed_until_tmux_has_the_terminal() {
        let pty = PtyManager::default();
        let rx = pty.insert_test_session("s", &["/bin/cat"]);
        pty.sessions.get("s").unwrap().lock().unwrap().tmux_wrapped = true;
        assert!(!pty.listening("s"));
        let out = pty.write_machine_with("s", "EARLY\r", MS(200), MS(0), MS(0));
        assert_eq!(out, Ok(MachineWrite::Held));
        assert!(rx.recv_timeout(MS(200)).is_err(), "something was written");

        let ring = pty
            .sessions
            .get("s")
            .unwrap()
            .lock()
            .unwrap()
            .output
            .clone();
        ring.push(b"\x1b[?1049h");
        assert!(pty.listening("s"));
        let out = pty.write_machine_with("s", "READY\r", MS(200), MS(0), MS(0));
        assert_eq!(out, Ok(MachineWrite::Sent));
        assert!(rx.recv_timeout(MS(2000)).unwrap().contains("READY"));
        pty.kill("s");
    }

    #[cfg(unix)]
    #[test]
    fn a_session_being_started_is_waited_for() {
        let pty = Arc::new(PtyManager::default());
        let t = std::time::Instant::now();
        assert!(!pty.wait_process("s", MS(120)));
        assert!(t.elapsed() >= MS(120));
        let p = pty.clone();
        let later = std::thread::spawn(move || {
            std::thread::sleep(MS(80));
            p.insert_test_session("s", &["/bin/cat"])
        });
        assert!(pty.wait_process("s", MS(5000)));
        assert!(t.elapsed() < MS(4000));
        let _rx = later.join().unwrap();
        pty.kill("s");
    }

    /// A session under tmux whose pane tmux did not name: its client is not its agent.
    #[cfg(unix)]
    #[test]
    fn a_pane_tmux_does_not_name_is_not_known() {
        let pty = PtyManager::default();
        let _rx = pty.insert_test_session("s", &["/bin/cat"]);
        assert!(
            pty.pane_root_pid("s").is_some(),
            "no tmux: the child is the root"
        );
        pty.sessions.get("s").unwrap().lock().unwrap().tmux_wrapped = true;
        assert_eq!(pty.pane_root_pid("s"), None);
        pty.kill("s");
    }

    /// A phone that types right after opening a session (`input`) waits for the same thing, but
    /// not for ever.
    #[cfg(unix)]
    #[test]
    fn a_phones_keys_wait_for_tmux_to_have_the_terminal() {
        let pty = Arc::new(PtyManager::default());
        let _rx = pty.insert_test_session("s", &["/bin/cat"]);
        pty.sessions.get("s").unwrap().lock().unwrap().tmux_wrapped = true;
        let t = std::time::Instant::now();
        assert!(!pty.wait_listening("s", MS(120)));
        assert!(t.elapsed() >= MS(120));

        let ring = pty
            .sessions
            .get("s")
            .unwrap()
            .lock()
            .unwrap()
            .output
            .clone();
        let later = std::thread::spawn(move || {
            std::thread::sleep(MS(80));
            ring.push(b"\x1b[?1049h");
        });
        assert!(pty.wait_listening("s", MS(5000)));
        assert!(t.elapsed() < MS(4000));
        later.join().unwrap();
        assert!(pty.wait_listening("gone", MS(5000)), "nothing to wait for");
        pty.kill("s");
    }

    #[cfg(unix)]
    #[test]
    fn a_machine_write_to_a_dead_session_is_an_error_not_a_wait() {
        let pty = PtyManager::new();
        assert!(pty
            .write_machine_with("gone", "x", MS(5000), MS(300), MS(300))
            .is_err());
    }

    #[cfg(unix)]
    #[test]
    fn tearing_a_session_down_forgets_what_was_typed_into_it() {
        let pty = PtyManager::new();
        let _rx = pty.insert_test_session("s", &["cat"]);
        pty.write_human("s", "draft").unwrap();
        assert!(!pty.machine_wait("s").is_zero());
        pty.kill("s");
        assert!(pty.machine_wait("s").is_zero());
    }
}

#[cfg(test)]
mod login_shell_tests {
    use super::{passwd_shell_for, pick_login_shell};

    fn on(present: &'static [&'static str]) -> impl Fn(&str) -> bool {
        move |p| present.contains(&p)
    }

    #[test]
    fn shell_env_wins_when_it_exists() {
        let s = pick_login_shell(
            Some("/usr/bin/fish".into()),
            Some("/bin/bash".into()),
            false,
            on(&["/usr/bin/fish", "/bin/bash"]),
        );
        assert_eq!(s, "/usr/bin/fish");
    }

    #[test]
    fn a_missing_or_relative_shell_env_falls_to_passwd() {
        for env in [
            None,
            Some(String::new()),
            Some("zsh".into()),
            Some("/bin/zsh".into()),
        ] {
            let s = pick_login_shell(env, Some("/bin/bash".into()), false, on(&["/bin/bash"]));
            assert_eq!(s, "/bin/bash");
        }
    }

    /// The bug this exists for: a stock Ubuntu has no zsh, and the old fallback was zsh.
    #[test]
    fn linux_never_falls_back_to_a_zsh_it_does_not_have() {
        let s = pick_login_shell(None, None, false, on(&["/bin/bash", "/bin/sh"]));
        assert_eq!(s, "/bin/bash");
        let s = pick_login_shell(None, None, false, on(&["/bin/sh"]));
        assert_eq!(s, "/bin/sh");
    }

    #[test]
    fn macos_keeps_zsh_as_its_default() {
        let s = pick_login_shell(None, None, true, on(&["/bin/zsh", "/bin/bash"]));
        assert_eq!(s, "/bin/zsh");
    }

    #[test]
    fn nothing_present_still_names_a_shell() {
        assert_eq!(pick_login_shell(None, None, false, |_| false), "/bin/sh");
    }

    #[test]
    fn passwd_is_matched_by_the_real_uid_not_the_first_line() {
        let status = "Name:\tconduit\nUid:\t1000\t1000\t1000\t1000\nGid:\t1000\n";
        let passwd = "root:x:0:0:root:/root:/bin/bash\n\
                      daemon:x:1:1::/usr/sbin:/usr/sbin/nologin\n\
                      usman:x:1000:1000:Usman,,,:/home/usman:/usr/bin/zsh\n";
        assert_eq!(
            passwd_shell_for(status, passwd).as_deref(),
            Some("/usr/bin/zsh")
        );
        // uid 10000 must not match 1000 by prefix.
        let other = "Uid:\t10000\t10000\t10000\t10000\n";
        assert_eq!(passwd_shell_for(other, passwd), None);
        assert_eq!(passwd_shell_for("no uid here", passwd), None);
    }
}
