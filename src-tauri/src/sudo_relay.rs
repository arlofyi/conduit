//! The app's half of "sudo for sessions" (Linux): the unlock cards, starting the root
//! helper with the password once, and granting panes to it. The helper and the `sudo`
//! client live in `sudo_helper.rs`. Design:
//! `docs/superpowers/specs/2026-12-01-linux-sudo-relay-design.md`.
//!
//! The password is held only between its arrival (a desktop card or a phone's `sudoUnlock`)
//! and the one write to sudo's stdin in [`SudoRelay::start_helper`]; then its bytes are
//! zeroed. What stays alive afterwards is the helper PROCESS, whose stdin pipe this struct
//! owns: dropping it (Lock, quit, crash) ends the helper.

use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::Mutex;
use std::time::Duration;

use crate::asks::By;

/// How long `/sudo` holds a request for a card. Under the client's own socket wait.
pub const REQUEST_CEILING: Duration = Duration::from_secs(300);
pub const CLIENT_WAIT_SECS: u64 = 310;
const _: () = assert!(REQUEST_CEILING.as_secs() < CLIENT_WAIT_SECS);
/// How long sudo gets to check the password and start the helper.
const UNLOCK_TIMEOUT: Duration = Duration::from_secs(20);
const RECENT: usize = 64;
pub const MAX_PASSWORD_BYTES: usize = 1024;

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SudoRequestView {
    pub id: String,
    pub session_id: String,
    pub project_id: String,
    pub project_name: String,
    /// The command's name only (`apt-get`), never its arguments.
    pub command: String,
    /// True when nothing is unlocked yet: the card asks for the password. False when the
    /// helper is running and only this project is new: the card asks Allow/Deny.
    pub needs_password: bool,
    /// Desktop-only (`silo || local_only`); never pushed to a phone.
    pub private: bool,
    pub created_ms: u64,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SudoStatus {
    pub unlocked: bool,
    pub project_ids: Vec<String>,
}

struct Pending {
    view: SudoRequestView,
    tx: SyncSender<bool>,
}

struct Helper {
    child: Child,
    control: ChildStdin,
}

pub struct SudoRelay {
    socket: PathBuf,
    helper: Mutex<Option<Helper>>,
    granted: Mutex<HashSet<String>>,
    pending: Mutex<HashMap<String, Pending>>,
    recent: Mutex<VecDeque<(String, By)>>,
    next: AtomicU64,
}

/// Why an unlock did not happen, in words for the card.
fn sudo_failure(stderr: &str) -> &'static str {
    let s = stderr.to_ascii_lowercase();
    if s.contains("not in the sudoers") || s.contains("not allowed") {
        "This account is not allowed to use sudo."
    } else if s.contains("sorry") || s.contains("incorrect") || s.contains("no password") {
        "That password was not accepted."
    } else {
        "sudo did not start Conduit's helper."
    }
}

enum StartEvent {
    Ready,
    Stderr(String),
    Closed,
}

impl SudoRelay {
    pub fn new(data_dir: &Path) -> Self {
        let uid = unsafe { libc::getuid() };
        Self {
            socket: crate::sudo_helper::socket_path(uid, data_dir),
            helper: Mutex::new(None),
            granted: Mutex::new(HashSet::new()),
            pending: Mutex::new(HashMap::new()),
            recent: Mutex::new(VecDeque::new()),
            next: AtomicU64::new(0),
        }
    }

    /// Write `<data dir>/bin/sudo` and return the directory to put first on a session's
    /// PATH. None (and no PATH change) when it cannot be written or there is no real sudo.
    pub fn install_shim(&self, data_dir: &Path) -> Option<PathBuf> {
        if !crate::sudo_helper::REAL_SUDO
            .iter()
            .any(|p| Path::new(p).exists())
        {
            return None;
        }
        let exe = std::env::current_exe().ok()?;
        let bin = data_dir.join("bin");
        std::fs::create_dir_all(&bin).ok()?;
        let script = crate::sudo_helper::shim_script(&exe, &self.socket, data_dir);
        crate::machines::write_private(&bin.join("sudo"), script.as_bytes(), 0o755).ok()?;
        Some(bin)
    }

    /// Is the helper running? Reaps it (and forgets every grant) if it has ended.
    pub fn alive(&self) -> bool {
        let mut h = self.helper.lock().unwrap_or_else(|e| e.into_inner());
        let ended = match h.as_mut() {
            Some(helper) => !matches!(helper.child.try_wait(), Ok(None)),
            None => return false,
        };
        if ended {
            *h = None;
            self.granted
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clear();
        }
        !ended
    }

    pub fn status(&self) -> SudoStatus {
        let unlocked = self.alive();
        let mut project_ids: Vec<String> = if unlocked {
            self.granted
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .cloned()
                .collect()
        } else {
            Vec::new()
        };
        project_ids.sort();
        SudoStatus {
            unlocked,
            project_ids,
        }
    }

    pub fn is_granted(&self, project_id: &str) -> bool {
        self.alive()
            && self
                .granted
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .contains(project_id)
    }

    /// Tell the helper this session's pane may use it. Done per request, so a session
    /// started after the unlock is granted the first time it asks.
    pub fn grant_pane(&self, pid: u32) -> bool {
        let Some(start) =
            crate::sudo_helper::ProcView::start_time(&crate::sudo_helper::RealProc, pid)
        else {
            return false;
        };
        let mut h = self.helper.lock().unwrap_or_else(|e| e.into_inner());
        let Some(helper) = h.as_mut() else {
            return false;
        };
        writeln!(helper.control, "grant {pid} {start}").is_ok() && helper.control.flush().is_ok()
    }

    /// Close the helper's pipe: it stops taking commands, lets running ones finish, exits.
    pub fn lock(&self) {
        let taken = self.helper.lock().unwrap_or_else(|e| e.into_inner()).take();
        self.granted
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        if let Some(Helper {
            mut child,
            mut control,
        }) = taken
        {
            let _ = writeln!(control, "quit");
            let _ = control.flush();
            drop(control);
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            crate::diag::info("sudo", "locked");
        }
    }

    pub fn register(&self, mut view: SudoRequestView) -> (String, Receiver<bool>) {
        let n = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        view.id = format!("sudo-{n}");
        let id = view.id.clone();
        let (tx, rx) = sync_channel(1);
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.clone(), Pending { view, tx });
        (id, rx)
    }

    pub fn get(&self, id: &str) -> Option<SudoRequestView> {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .map(|p| p.view.clone())
    }

    pub fn pending(&self) -> Vec<SudoRequestView> {
        let mut v: Vec<SudoRequestView> = self
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(|p| p.view.clone())
            .collect();
        v.sort_by_key(|x| x.created_ms);
        v
    }

    pub fn recent_resolutions(&self) -> Vec<(String, By)> {
        self.recent
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .cloned()
            .collect()
    }

    /// Settle one request. False if it was already settled.
    pub fn resolve(&self, id: &str, ok: bool, by: By) -> bool {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        let Some(p) = pending.remove(id) else {
            return false;
        };
        let mut recent = self.recent.lock().unwrap_or_else(|e| e.into_inner());
        recent.push_back((id.to_string(), by));
        while recent.len() > RECENT {
            recent.pop_front();
        }
        let _ = p.tx.try_send(ok);
        true
    }

    /// A card's answer. `password` is consumed and zeroed whatever happens. An Err leaves
    /// the request pending, so the card can say why and be tried again.
    pub fn answer(
        &self,
        id: &str,
        allow: bool,
        password: Option<String>,
        by: By,
    ) -> Result<(), String> {
        let mut password = password.map(String::into_bytes);
        let result = self.answer_inner(id, allow, password.as_deref(), by);
        if let Some(p) = password.as_mut() {
            zero(p);
        }
        result
    }

    fn answer_inner(
        &self,
        id: &str,
        allow: bool,
        password: Option<&[u8]>,
        by: By,
    ) -> Result<(), String> {
        let view = self
            .get(id)
            .ok_or_else(|| "This request was already answered.".to_string())?;
        if !allow {
            self.resolve(id, false, by);
            return Ok(());
        }
        if !self.alive() {
            let pw = password
                .filter(|p| !p.is_empty())
                .ok_or_else(|| "Enter your password to unlock sudo.".to_string())?;
            if pw.len() > MAX_PASSWORD_BYTES || pw.contains(&b'\n') {
                return Err("That password was not accepted.".into());
            }
            self.start_helper(pw)?;
        }
        self.granted
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(view.project_id.clone());
        crate::diag::info("sudo", format!("unlocked project={}", view.project_id));
        // Every other request from the same project is answered by the same unlock.
        let same: Vec<String> = self
            .pending()
            .into_iter()
            .filter(|v| v.project_id == view.project_id)
            .map(|v| v.id)
            .collect();
        for other in same {
            self.resolve(&other, true, by);
        }
        Ok(())
    }

    /// `sudo -k -S -p '' -- <exe> --sudo-helper <socket>`, with the password as the one line
    /// on stdin. `-k` ignores any cached credential, so this is a real check of the password.
    fn start_helper(&self, password: &[u8]) -> Result<(), String> {
        let real = crate::sudo_helper::REAL_SUDO
            .iter()
            .find(|p| Path::new(p).exists())
            .ok_or_else(|| "sudo is not installed.".to_string())?;
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let me = std::process::id();
        let my_start = crate::sudo_helper::ProcView::start_time(&crate::sudo_helper::RealProc, me)
            .ok_or("could not read Conduit's own start time")?;
        let mut cmd = Command::new(real);
        cmd.args(["-k", "-S", "-p", "", "--"])
            .arg(&exe)
            .arg(crate::sudo_helper::HELPER_FLAG)
            .arg(&self.socket)
            .arg(me.to_string())
            .arg(my_start.to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // Its own session, so sudo has no terminal even when Conduit was started from one:
        // then `use_pty` does not apply, and the helper's stdin is OUR pipe, not a relay.
        // SAFETY: setsid is async-signal-safe.
        unsafe {
            std::os::unix::process::CommandExt::pre_exec(&mut cmd, || {
                if libc::setsid() < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("could not run sudo: {e}"))?;
        let mut stdin = child.stdin.take().ok_or("no stdin")?;
        let mut line = Vec::with_capacity(password.len() + 1);
        line.extend_from_slice(password);
        line.push(b'\n');
        let wrote = stdin.write_all(&line).and_then(|_| stdin.flush());
        zero(&mut line);
        if wrote.is_err() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("sudo did not start Conduit's helper.".into());
        }

        let (tx, rx) = std::sync::mpsc::channel();
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;
        {
            let tx = tx.clone();
            std::thread::spawn(move || {
                let mut ready = false;
                for line in BufReader::new(stdout).lines() {
                    let Ok(line) = line else { break };
                    let line = line.trim();
                    if !ready && line == "ready" {
                        ready = true;
                        let _ = tx.send(StartEvent::Ready);
                    } else if line.starts_with("ran ") {
                        crate::diag::info("sudo", line);
                    }
                }
                let _ = tx.send(StartEvent::Closed);
            });
        }
        std::thread::spawn(move || {
            // Line by line, as they come: after a wrong password sudo prints "Sorry, try
            // again." and then BLOCKS on a second read, so it never reaches EOF by itself.
            for line in BufReader::new(stderr.take(64 * 1024)).lines() {
                let Ok(line) = line else { break };
                if !line.trim().is_empty() && tx.send(StartEvent::Stderr(line)).is_err() {
                    break;
                }
            }
        });
        let deadline = std::time::Instant::now() + UNLOCK_TIMEOUT;
        let mut err = String::new();
        let mut stdin = Some(stdin);
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match rx.recv_timeout(left) {
                Ok(StartEvent::Ready) => break,
                Ok(StartEvent::Stderr(l)) => {
                    err.push_str(&l);
                    err.push('\n');
                    // sudo said no and now waits for another try: close its stdin so it
                    // gives up rather than wait for one that never comes.
                    if sudo_failure(&err) != "sudo did not start Conduit's helper." {
                        stdin = None;
                    }
                }
                Ok(StartEvent::Closed) => {
                    drop(stdin.take());
                    let _ = child.wait();
                    crate::diag::warn("sudo", "unlock refused");
                    return Err(sudo_failure(&err).into());
                }
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("sudo did not answer in time.".into());
                }
            }
        }
        let control = stdin.take().ok_or("sudo did not start Conduit's helper.")?;
        *self.helper.lock().unwrap_or_else(|e| e.into_inner()) = Some(Helper { child, control });
        crate::diag::info("sudo", "helper started");
        Ok(())
    }
}

static SHIM_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn set_shim_dir(dir: PathBuf) {
    let _ = SHIM_DIR.set(dir);
}

/// `export PATH=<shim dir>:"$PATH"; ` for a session's script, or "" when there is no shim.
/// Prepended, so the shim wins over `/usr/bin/sudo`; rides the export line because that is
/// the only env that crosses the tmux server (see `pty::build_script`).
pub fn path_export() -> String {
    SHIM_DIR
        .get()
        .map(|d| {
            format!(
                "export PATH={}:\"$PATH\"; ",
                crate::pty::shell_quote(&d.to_string_lossy())
            )
        })
        .unwrap_or_default()
}

/// Overwrite secret bytes before the buffer is freed.
fn zero(buf: &mut [u8]) {
    for b in buf.iter_mut() {
        // SAFETY: a volatile write to a valid &mut u8, so the zeroing is not optimized out.
        unsafe { std::ptr::write_volatile(b, 0) };
    }
    std::sync::atomic::compiler_fence(Ordering::SeqCst);
}

/// The project a session belongs to (a companion shell `<id>::term` counts as its agent's).
pub fn base_session(session_id: &str) -> &str {
    session_id.split("::").next().unwrap_or(session_id)
}

// ------------------------------------------------------------------------------------
// The `/sudo` route on the hook server

fn query_session(url: &str) -> Option<String> {
    let q = url.split('?').nth(1)?;
    q.split('&').find_map(|pair| {
        let v = pair.strip_prefix("session=")?;
        Some(percent_decode(v))
    })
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

/// `POST /sudo?session=<id>` from the `sudo` client: Origin refused first, then the CLI
/// token. Answers `200 ok` once the session's project is unlocked (granting its pane), or
/// `403 denied`. Blocking; runs on its own thread.
pub fn handle_sudo(mut request: tiny_http::Request, token: &str, app: &tauri::AppHandle) {
    use tauri::{Emitter, Manager};
    let headers: Vec<(String, String)> = request
        .headers()
        .iter()
        .map(|h| {
            (
                h.field.as_str().as_str().to_string(),
                h.value.as_str().to_string(),
            )
        })
        .collect();
    let deny = |request: tiny_http::Request| {
        let _ =
            request.respond(tiny_http::Response::from_string("denied").with_status_code(403u16));
    };
    if crate::cli_open::authenticate(&headers, token).is_err() {
        deny(request);
        return;
    }
    let url = request.url().to_string();
    let mut body = String::new();
    let _ = request.as_reader().take(4096).read_to_string(&mut body);
    let command = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| {
            v.get("command")?
                .as_str()
                .map(|s| s.chars().take(64).collect::<String>())
        })
        .unwrap_or_default();
    let (Some(relay), Some(store), Some(pty)) = (
        app.try_state::<std::sync::Arc<SudoRelay>>(),
        app.try_state::<std::sync::Arc<crate::store::Store>>(),
        app.try_state::<std::sync::Arc<crate::pty::PtyManager>>(),
    ) else {
        deny(request);
        return;
    };
    let Some(session) = query_session(&url) else {
        deny(request);
        return;
    };
    let projects = store.list();
    let base = base_session(&session);
    let Some(project) = projects
        .iter()
        .find(|p| p.sessions.iter().any(|s| s.id == base))
    else {
        deny(request);
        return;
    };
    let grant = || {
        pty.session_root_pid(&session)
            .is_some_and(|pid| relay.grant_pane(pid))
    };
    if relay.is_granted(&project.id) {
        if grant() {
            let _ = request.respond(tiny_http::Response::from_string("ok"));
        } else {
            deny(request);
        }
        return;
    }
    let view = SudoRequestView {
        id: String::new(),
        session_id: base.to_string(),
        project_id: project.id.clone(),
        project_name: project.name.clone(),
        command,
        needs_password: !relay.alive(),
        private: crate::bridge_view::session_is_private(&projects, base),
        created_ms: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
    };
    let (id, rx) = relay.register(view);
    if let Some(v) = relay.get(&id) {
        let _ = app.emit("sudo-request", &v);
    }
    let ok = match rx.recv_timeout(REQUEST_CEILING) {
        Ok(ok) => ok,
        Err(_) => {
            relay.resolve(&id, false, By::Timeout);
            rx.try_recv().unwrap_or(false)
        }
    };
    let by = relay
        .recent_resolutions()
        .iter()
        .rev()
        .find(|(i, _)| *i == id)
        .map_or(By::Cancelled, |(_, b)| *b);
    let _ = app.emit(
        "sudo-resolved",
        serde_json::json!({ "id": id, "ok": ok, "by": by.as_str() }),
    );
    if ok && grant() {
        let _ = request.respond(tiny_http::Response::from_string("ok"));
    } else {
        deny(request);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view(project: &str) -> SudoRequestView {
        SudoRequestView {
            id: String::new(),
            session_id: "s".into(),
            project_id: project.into(),
            project_name: "P".into(),
            command: "apt-get".into(),
            needs_password: true,
            private: false,
            created_ms: 1,
        }
    }

    fn relay() -> SudoRelay {
        SudoRelay::new(&std::env::temp_dir().join("conduit-sudo-relay-test"))
    }

    #[test]
    fn deny_settles_the_request_and_records_who() {
        let r = relay();
        let (id, rx) = r.register(view("p1"));
        assert!(r.answer(&id, false, Some("pw".into()), By::Phone).is_ok());
        assert_eq!(rx.try_recv(), Ok(false));
        assert!(r.get(&id).is_none());
        assert_eq!(r.recent_resolutions(), vec![(id.clone(), By::Phone)]);
        assert!(
            r.answer(&id, true, None, By::Desktop).is_err(),
            "first answer wins"
        );
    }

    #[test]
    fn allow_without_a_password_while_locked_keeps_the_card() {
        let r = relay();
        let (id, rx) = r.register(view("p1"));
        let e = r.answer(&id, true, None, By::Desktop).unwrap_err();
        assert!(e.contains("password"), "{e}");
        assert!(r.get(&id).is_some());
        assert!(rx.try_recv().is_err());
        // A newline would let a phone smuggle a second line into sudo's stdin.
        assert!(r.answer(&id, true, Some("a\nb".into()), By::Phone).is_err());
        assert!(r.get(&id).is_some());
    }

    #[test]
    fn sudo_failures_read_as_plain_words() {
        assert_eq!(
            sudo_failure("Sorry, try again.\nsudo: no password was provided"),
            "That password was not accepted."
        );
        assert_eq!(
            sudo_failure("usman is not in the sudoers file."),
            "This account is not allowed to use sudo."
        );
        assert_eq!(
            sudo_failure("something else"),
            "sudo did not start Conduit's helper."
        );
    }

    #[test]
    fn zero_overwrites() {
        let mut b = b"hunter2".to_vec();
        zero(&mut b);
        assert!(b.iter().all(|&x| x == 0));
    }

    #[test]
    fn query_and_companion_sessions() {
        assert_eq!(
            query_session("/sudo?session=abc%3A%3Aterm"),
            Some("abc::term".into())
        );
        assert_eq!(query_session("/sudo?x=1"), None);
        assert_eq!(base_session("abc::term"), "abc");
        assert_eq!(base_session("abc::term-k2"), "abc");
        assert_eq!(base_session("abc"), "abc");
    }

    #[test]
    fn locked_relay_reports_nothing_unlocked() {
        let r = relay();
        assert!(!r.alive());
        assert_eq!(
            r.status(),
            SudoStatus {
                unlocked: false,
                project_ids: vec![]
            }
        );
        assert!(!r.is_granted("p1"));
        assert!(!r.grant_pane(std::process::id()));
    }
}
