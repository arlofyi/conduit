//! The two halves of "sudo for sessions" that run OUTSIDE the app: the root helper
//! (`--sudo-helper`) and the `sudo` client a session's PATH shim execs (`--sudo-client`).
//! Linux only. Design: `docs/superpowers/specs/2026-12-01-linux-sudo-relay-design.md`.
//!
//! The helper is this same binary, started by the app as
//! `sudo -k -S -p '' -- <exe> --sudo-helper <socket>` with the user's password written once
//! to sudo's stdin. sudo reads that stdin a byte at a time, so the pipe is still the app's
//! afterwards: the helper reads GRANT/REVOKE lines from it, and its EOF (the app quit or
//! crashed) ends the helper. Nothing here ever sees the password.
//!
//! Who may run a command is decided HERE, by the kernel's account of the caller
//! (`SO_PEERCRED`) and its process ancestry, never by anything the caller says: the caller
//! must descend from a pane the app granted, and the pane's start time must still match
//! (pid reuse).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::fs::FileTypeExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const HELPER_FLAG: &str = "--sudo-helper";
pub const CLIENT_FLAG: &str = "--sudo-client";

/// The real sudo, by fixed path. Never looked up on PATH: the session's PATH starts with
/// the shim, which would find itself.
pub const REAL_SUDO: [&str; 2] = ["/usr/bin/sudo", "/bin/sudo"];

/// Ubuntu's `secure_path`, which is what a command run by the real sudo gets.
pub const SECURE_PATH: &str =
    "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin";

/// How long a job gets after SIGTERM, once its caller is gone, before SIGKILL.
pub const KILL_GRACE: Duration = Duration::from_secs(5);

/// How far up the process tree a caller is walked looking for a granted pane. A pane's
/// login shell -> agent -> its shell tool -> a script -> sudo is ~5; 64 is generous.
const MAX_DEPTH: usize = 64;
const MAX_REQUEST_BYTES: u32 = 256 * 1024;
/// Signals a client may forward. Anything else is ignored.
const FORWARDED: [i32; 4] = [libc::SIGINT, libc::SIGTERM, libc::SIGHUP, libc::SIGQUIT];

/// Client env a root command keeps: sudo's `env_reset` set, minus display variables.
fn kept_env(key: &str) -> bool {
    matches!(key, "TERM" | "COLORTERM" | "LANG" | "LANGUAGE" | "TZ") || key.starts_with("LC_")
}

/// `/run/user/<uid>/conduit-sudo-<data dir name>.sock`: per user, and per data dir, so a dev
/// build (`CONDUIT_DATA_DIR_NAME`) and the installed app never share one. tmpfs, so a reboot
/// leaves nothing behind.
pub fn socket_path(uid: u32, data_dir: &Path) -> PathBuf {
    let name: String = data_dir
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    PathBuf::from(format!("/run/user/{uid}/conduit-sudo-{name}.sock"))
}

// ------------------------------------------------------------------------------------
// What the shim was asked to do

/// What a `sudo <args>` call becomes.
#[derive(Debug, PartialEq)]
pub enum Plan {
    /// Run this argv as root through the helper. `non_interactive` (`-n`): never raise a
    /// card for it; if the project is not unlocked, fail as `sudo -n` would.
    Run {
        argv: Vec<String>,
        non_interactive: bool,
    },
    /// Hand the call to the real sudo unchanged.
    FallThrough,
}

fn is_root_user(u: &str) -> bool {
    u == "root" || u == "#0"
}

/// The forms the helper serves: `sudo [-H] [-n] [-u root] [--] cmd args...` and
/// `sudo [-n] -v`, short flags clustered or not (`-nv`). `-n` and `-v` matter because agents
/// PROBE with them ("is passwordless sudo available?"): sent to the real sudo, the probe
/// fails under an always-ask policy and the agent concludes sudo is unusable, even in an
/// unlocked project. `-v` becomes `true`, which proves the same thing through the helper.
/// Every other option changes what sudo does (a login shell, an editor, another user, keep
/// the env...) and goes to the real sudo, which asks as it always has.
pub fn plan(args: &[String]) -> Plan {
    let mut non_interactive = false;
    let mut validate = false;
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if a == "--" {
            i += 1;
            break;
        }
        if !a.starts_with('-') || a == "-" {
            break;
        }
        if let Some(long) = a.strip_prefix("--") {
            match long {
                "set-home" => {}
                "non-interactive" => non_interactive = true,
                "validate" => validate = true,
                "user" => match args.get(i + 1) {
                    Some(u) if is_root_user(u) => i += 1,
                    _ => return Plan::FallThrough,
                },
                _ if long.starts_with("user=") => {
                    if !is_root_user(&long["user=".len()..]) {
                        return Plan::FallThrough;
                    }
                }
                _ => return Plan::FallThrough,
            }
        } else {
            let flags = &a[1..];
            for (k, c) in flags.char_indices() {
                match c {
                    'H' => {}
                    'n' => non_interactive = true,
                    'v' => validate = true,
                    'u' => {
                        // `-u root`, `-uroot`, `-nu root`: the user is the rest of the
                        // cluster, else the next argument.
                        let rest = &flags[k + 1..];
                        let user = if rest.is_empty() {
                            i += 1;
                            args.get(i).map(String::as_str)
                        } else {
                            Some(rest)
                        };
                        if !user.is_some_and(is_root_user) {
                            return Plan::FallThrough;
                        }
                        break;
                    }
                    _ => return Plan::FallThrough,
                }
            }
        }
        i += 1;
    }
    let cmd: Vec<String> = args[i.min(args.len())..].to_vec();
    if validate {
        return if cmd.is_empty() {
            Plan::Run {
                argv: vec!["true".to_string()],
                non_interactive,
            }
        } else {
            Plan::FallThrough
        };
    }
    if cmd.first().is_none_or(|c| c.is_empty()) {
        return Plan::FallThrough;
    }
    Plan::Run {
        argv: cmd,
        non_interactive,
    }
}

// ------------------------------------------------------------------------------------
// Provenance

/// The two facts about a process the check needs. A trait so tests use a fake tree.
pub trait ProcView: Send + Sync {
    fn ppid(&self, pid: u32) -> Option<u32>;
    fn start_time(&self, pid: u32) -> Option<u64>;
}

pub struct RealProc;

impl ProcView for RealProc {
    fn ppid(&self, pid: u32) -> Option<u32> {
        let s = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
        s.lines()
            .find_map(|l| l.strip_prefix("PPid:"))
            .and_then(|v| v.trim().parse().ok())
    }
    fn start_time(&self, pid: u32) -> Option<u64> {
        start_time_from_stat(&std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?)
    }
}

/// Field 22 of `/proc/<pid>/stat`. `comm` (field 2) may hold spaces and parentheses, so
/// fields are counted from the LAST `)`: the first token after it is field 3.
pub fn start_time_from_stat(stat: &str) -> Option<u64> {
    let rest = &stat[stat.rfind(')')? + 1..];
    rest.split_whitespace().nth(19)?.parse().ok()
}

/// The granted pane `client` descends from, if any. A grant whose start time no longer
/// matches is a reused pid and does not count.
pub fn authorized(view: &dyn ProcView, client: u32, grants: &HashMap<u32, u64>) -> Option<u32> {
    let mut pid = client;
    for _ in 0..MAX_DEPTH {
        if let Some(&start) = grants.get(&pid) {
            if view.start_time(pid) == Some(start) {
                return Some(pid);
            }
        }
        if pid <= 1 {
            return None;
        }
        pid = view.ppid(pid)?;
    }
    None
}

// ------------------------------------------------------------------------------------
// Control lines (app -> helper, on the helper's stdin)

#[derive(Debug, PartialEq)]
pub enum Control {
    Grant {
        pid: u32,
        start: u64,
    },
    Revoke {
        pid: u32,
    },
    RevokeAll,
    /// Lock: stop taking commands now, whatever the pipe does next.
    Quit,
}

pub fn parse_control(line: &str) -> Option<Control> {
    let mut it = line.split_whitespace();
    match it.next()? {
        "grant" => {
            let pid = it.next()?.parse().ok()?;
            let start = it.next()?.parse().ok()?;
            Some(Control::Grant { pid, start })
        }
        "revoke" => Some(Control::Revoke {
            pid: it.next()?.parse().ok()?,
        }),
        "revoke-all" => Some(Control::RevokeAll),
        "quit" => Some(Control::Quit),
        _ => None,
    }
}

// ------------------------------------------------------------------------------------
// Wire (client <-> helper, over the unix socket)

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct RunRequest {
    pub argv: Vec<String>,
    pub cwd: String,
    pub env: Vec<(String, String)>,
    /// For the run log only. The check above never reads it.
    pub session: String,
}

fn peer_cred(fd: RawFd) -> io::Result<(u32, u32)> {
    // SAFETY: getsockopt fills a plain C struct of the size we pass.
    let mut cred: libc::ucred = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    let rc = unsafe {
        libc::getsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            &mut cred as *mut _ as *mut libc::c_void,
            &mut len,
        )
    };
    if rc != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((cred.pid as u32, cred.uid))
}

fn send_fds(sock: RawFd, fds: &[RawFd]) -> io::Result<()> {
    let byte = *b"R";
    let mut iov = libc::iovec {
        iov_base: byte.as_ptr() as *mut libc::c_void,
        iov_len: 1,
    };
    let data_len = std::mem::size_of_val(fds) as u32;
    // SAFETY: the control buffer is sized by CMSG_SPACE for exactly these fds, and the
    // header is written through CMSG_FIRSTHDR of a msghdr that points at it.
    unsafe {
        let space = libc::CMSG_SPACE(data_len) as usize;
        let mut cbuf = vec![0u8; space];
        let mut msg: libc::msghdr = std::mem::zeroed();
        msg.msg_iov = &mut iov;
        msg.msg_iovlen = 1;
        msg.msg_control = cbuf.as_mut_ptr() as *mut libc::c_void;
        msg.msg_controllen = space as _;
        let cmsg = libc::CMSG_FIRSTHDR(&msg);
        (*cmsg).cmsg_level = libc::SOL_SOCKET;
        (*cmsg).cmsg_type = libc::SCM_RIGHTS;
        (*cmsg).cmsg_len = libc::CMSG_LEN(data_len) as _;
        std::ptr::copy_nonoverlapping(fds.as_ptr(), libc::CMSG_DATA(cmsg) as *mut RawFd, fds.len());
        if libc::sendmsg(sock, &msg, 0) < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

fn recv_fds(sock: RawFd, want: usize) -> io::Result<Vec<OwnedFd>> {
    let mut byte = [0u8; 1];
    let mut iov = libc::iovec {
        iov_base: byte.as_mut_ptr() as *mut libc::c_void,
        iov_len: 1,
    };
    let mut out = Vec::new();
    // SAFETY: as in `send_fds`; every fd the kernel installed is taken into an OwnedFd, so
    // none leak even when the message is rejected.
    unsafe {
        let space = libc::CMSG_SPACE((want * std::mem::size_of::<RawFd>()) as u32) as usize;
        let mut cbuf = vec![0u8; space];
        let mut msg: libc::msghdr = std::mem::zeroed();
        msg.msg_iov = &mut iov;
        msg.msg_iovlen = 1;
        msg.msg_control = cbuf.as_mut_ptr() as *mut libc::c_void;
        msg.msg_controllen = space as _;
        let n = libc::recvmsg(sock, &mut msg, libc::MSG_CMSG_CLOEXEC);
        if n < 0 {
            return Err(io::Error::last_os_error());
        }
        let mut cmsg = libc::CMSG_FIRSTHDR(&msg);
        while !cmsg.is_null() {
            if (*cmsg).cmsg_level == libc::SOL_SOCKET && (*cmsg).cmsg_type == libc::SCM_RIGHTS {
                let bytes = (*cmsg).cmsg_len as usize - libc::CMSG_LEN(0) as usize;
                let count = bytes / std::mem::size_of::<RawFd>();
                let data = libc::CMSG_DATA(cmsg) as *const RawFd;
                for k in 0..count {
                    out.push(OwnedFd::from_raw_fd(std::ptr::read_unaligned(data.add(k))));
                }
            }
            cmsg = libc::CMSG_NXTHDR(&msg, cmsg);
        }
        if n != 1 || byte[0] != b'R' || msg.msg_flags & libc::MSG_CTRUNC != 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "bad fd message"));
        }
    }
    if out.len() != want {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "wrong fd count"));
    }
    Ok(out)
}

fn write_frame(w: &mut impl Write, body: &[u8]) -> io::Result<()> {
    w.write_all(&(body.len() as u32).to_be_bytes())?;
    w.write_all(body)
}

fn read_frame(r: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut len = [0u8; 4];
    r.read_exact(&mut len)?;
    let len = u32::from_be_bytes(len);
    if len > MAX_REQUEST_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "request too large",
        ));
    }
    let mut buf = vec![0u8; len as usize];
    r.read_exact(&mut buf)?;
    Ok(buf)
}

/// One word, safe for a log line.
fn log_word(s: &str) -> String {
    let base = s.rsplit('/').next().unwrap_or(s);
    let w: String = base
        .chars()
        .take(64)
        .map(|c| {
            if c.is_whitespace() || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    if w.is_empty() {
        "-".into()
    } else {
        w
    }
}

// ------------------------------------------------------------------------------------
// The helper

/// Name, uid and gid of the account the helper serves, from `/etc/passwd`.
fn account(uid: u32) -> (String, u32) {
    let passwd = std::fs::read_to_string("/etc/passwd").unwrap_or_default();
    passwd_entry(&passwd, uid).unwrap_or_else(|| (uid.to_string(), uid))
}

fn passwd_entry(passwd: &str, uid: u32) -> Option<(String, u32)> {
    passwd.lines().find_map(|l| {
        let f: Vec<&str> = l.split(':').collect();
        (f.len() >= 4 && f[2].parse() == Ok(uid))
            .then(|| (f[0].to_string(), f[3].parse().unwrap_or(uid)))
    })
}

/// The environment a root command runs with: sudo's reset, plus the client's terminal and
/// locale variables.
pub fn root_env(
    client: &[(String, String)],
    uid: u32,
    user: &str,
    gid: u32,
    argv: &[String],
) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = client
        .iter()
        .filter(|(k, _)| kept_env(k))
        .cloned()
        .collect();
    for (k, v) in [
        ("PATH", SECURE_PATH.to_string()),
        ("HOME", "/root".to_string()),
        ("USER", "root".to_string()),
        ("LOGNAME", "root".to_string()),
        ("SHELL", "/bin/bash".to_string()),
        ("MAIL", "/var/mail/root".to_string()),
        ("SUDO_USER", user.to_string()),
        ("SUDO_UID", uid.to_string()),
        ("SUDO_GID", gid.to_string()),
        ("SUDO_COMMAND", argv.join(" ")),
    ] {
        env.push((k.to_string(), v));
    }
    env
}

struct HelperState {
    grants: Mutex<HashMap<u32, u64>>,
    closing: AtomicBool,
    active: AtomicUsize,
    allowed_uid: u32,
    user: String,
    gid: u32,
    proc_view: Box<dyn ProcView>,
    log: Mutex<Box<dyn Write + Send>>,
}

impl HelperState {
    fn log(&self, line: &str) {
        let mut out = self.log.lock().unwrap_or_else(|e| e.into_inner());
        let _ = writeln!(out, "{line}");
        let _ = out.flush();
    }
}

/// Bind the socket. Owner-only because `helper_main` sets the umask to 0o177 at startup,
/// before any thread exists (umask is process-wide, so changing it here, mid-run, would race
/// every other thread's file creation). The mode is a second line: every connection is
/// checked by uid with `SO_PEERCRED` regardless. Anything already at the path that is not a socket is
/// refused rather than removed. `lchown`, never `chown`: the directory belongs to the user,
/// and a root `chown` through a planted symlink would hand them any file on the system.
fn bind_socket(path: &Path, owner: u32) -> io::Result<UnixListener> {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_socket() => std::fs::remove_file(path)?,
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                format!("{} exists and is not a socket", path.display()),
            ))
        }
        Err(_) => {}
    }
    let bound = UnixListener::bind(path);
    let listener = bound?;
    if unsafe { libc::geteuid() } == 0 {
        let c = std::ffi::CString::new(path.as_os_str().as_encoded_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "nul in path"))?;
        if unsafe { libc::lchown(c.as_ptr(), owner, u32::MAX) } != 0 {
            let e = io::Error::last_os_error();
            let _ = std::fs::remove_file(path);
            return Err(e);
        }
    }
    Ok(listener)
}

/// Run the helper until `control` says `quit` or reaches EOF, or the app process `owner`
/// (pid, start time) is gone; then wait for running jobs and return. Prints `ready` once it
/// is listening, then one `ran <session> <command> <status>` per job.
///
/// `owner` is the second, independent way the helper learns the app has ended: the pipe's
/// EOF is the first, but if sudo ever relays it through a pseudo-terminal (`use_pty`), an
/// EOF may never arrive. The helper must never outlive the app.
pub fn run_helper(
    socket: &Path,
    allowed_uid: u32,
    control: Box<dyn BufRead + Send>,
    log: Box<dyn Write + Send>,
    proc_view: Box<dyn ProcView>,
    owner: Option<(u32, u64)>,
) -> io::Result<()> {
    let listener = bind_socket(socket, allowed_uid)?;
    listener.set_nonblocking(true)?;
    let (user, gid) = account(allowed_uid);
    let state = Arc::new(HelperState {
        grants: Mutex::new(HashMap::new()),
        closing: AtomicBool::new(false),
        active: AtomicUsize::new(0),
        allowed_uid,
        user,
        gid,
        proc_view,
        log: Mutex::new(log),
    });
    state.log("ready");

    {
        let state = state.clone();
        std::thread::spawn(move || {
            for line in control.lines() {
                let Ok(line) = line else { break };
                let mut grants = state.grants.lock().unwrap_or_else(|e| e.into_inner());
                match parse_control(&line) {
                    Some(Control::Grant { pid, start }) => {
                        grants.insert(pid, start);
                    }
                    Some(Control::Revoke { pid }) => {
                        grants.remove(&pid);
                    }
                    Some(Control::RevokeAll) => grants.clear(),
                    Some(Control::Quit) => break,
                    None => {}
                }
            }
            // EOF: the app closed the pipe (Lock), quit, or died.
            state
                .grants
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clear();
            state.closing.store(true, Ordering::SeqCst);
        });
    }

    let mut next_owner_check = std::time::Instant::now();
    while !state.closing.load(Ordering::SeqCst) {
        if let Some((pid, start)) = owner {
            if std::time::Instant::now() >= next_owner_check {
                next_owner_check = std::time::Instant::now() + Duration::from_secs(1);
                if state.proc_view.start_time(pid) != Some(start) {
                    state
                        .grants
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clear();
                    break;
                }
            }
        }
        match listener.accept() {
            Ok((stream, _)) => {
                let state = state.clone();
                state.active.fetch_add(1, Ordering::SeqCst);
                std::thread::spawn(move || {
                    let _ = serve(&state, stream);
                    state.active.fetch_sub(1, Ordering::SeqCst);
                });
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100))
            }
            Err(_) => std::thread::sleep(Duration::from_millis(100)),
        }
    }
    drop(listener);
    let _ = std::fs::remove_file(socket);
    // Running jobs finish: killing an `apt` half way is worse than letting it end.
    while state.active.load(Ordering::SeqCst) > 0 {
        std::thread::sleep(Duration::from_millis(200));
    }
    Ok(())
}

fn serve(state: &HelperState, mut stream: UnixStream) -> io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let (pid, uid) = peer_cred(stream.as_raw_fd())?;
    if uid != state.allowed_uid {
        return stream.write_all(b"refused bad-uid\n");
    }
    let fds = recv_fds(stream.as_raw_fd(), 3)?;
    let req: RunRequest = match serde_json::from_slice(&read_frame(&mut stream)?) {
        Ok(r) => r,
        Err(_) => return stream.write_all(b"refused bad-request\n"),
    };
    if req.argv.first().is_none_or(|a| a.is_empty()) {
        return stream.write_all(b"refused bad-request\n");
    }
    let granted = {
        let grants = state.grants.lock().unwrap_or_else(|e| e.into_inner());
        authorized(state.proc_view.as_ref(), pid, &grants)
    };
    if granted.is_none() || state.closing.load(Ordering::SeqCst) {
        return stream.write_all(b"refused not-granted\n");
    }
    stream.set_read_timeout(None)?;

    let mut fds = fds.into_iter();
    let (fd0, fd1, fd2) = (
        fds.next().unwrap(),
        fds.next().unwrap(),
        fds.next().unwrap(),
    );
    let cwd = if Path::new(&req.cwd).is_dir() {
        req.cwd.clone()
    } else {
        "/".to_string()
    };
    let mut cmd = Command::new(&req.argv[0]);
    cmd.args(&req.argv[1..])
        .env_clear()
        .envs(root_env(
            &req.env,
            state.allowed_uid,
            &state.user,
            state.gid,
            &req.argv,
        ))
        .current_dir(cwd)
        .stdin(Stdio::from(fd0))
        .stdout(Stdio::from(fd1))
        .stderr(Stdio::from(fd2));
    // SAFETY: setsid is async-signal-safe. Its own session and group, so a forwarded
    // signal reaches the whole job and nothing of the caller's terminal leaks in.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let line = format!("exit 127 {}\n", log_word(&e.to_string()));
            state.log(&format!(
                "ran {} {} 127",
                log_word(&req.session),
                log_word(&req.argv[0])
            ));
            return stream.write_all(line.as_bytes());
        }
    };
    stream.write_all(b"started\n")?;
    let pgid = child.id() as i32;
    let done = Arc::new(AtomicBool::new(false));

    // Forwarded signals, and the caller going away. An agent whose shell tool timed out
    // kills the client; the root job must not outlive it.
    {
        let reader = stream.try_clone()?;
        let done = done.clone();
        std::thread::spawn(move || {
            let signal_job = |sig: i32| {
                if !done.load(Ordering::SeqCst) {
                    // SAFETY: plain kill(2) of the job's own process group.
                    unsafe { libc::kill(-pgid, sig) };
                }
            };
            for line in BufReader::new(reader).lines() {
                let Ok(line) = line else { break };
                if let Some(n) = line
                    .strip_prefix("sig ")
                    .and_then(|n| n.trim().parse::<i32>().ok())
                {
                    if FORWARDED.contains(&n) {
                        signal_job(n);
                    }
                }
            }
            signal_job(libc::SIGTERM);
            let deadline = std::time::Instant::now() + KILL_GRACE;
            while std::time::Instant::now() < deadline {
                if done.load(Ordering::SeqCst) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            signal_job(libc::SIGKILL);
        });
    }

    let status = child.wait()?;
    done.store(true, Ordering::SeqCst);
    let (line, code) = match (status.code(), status.signal()) {
        (Some(c), _) => (format!("exit {c}\n"), c),
        (None, Some(s)) => (format!("signal {s}\n"), 128 + s),
        _ => ("exit 1\n".to_string(), 1),
    };
    state.log(&format!(
        "ran {} {} {code}",
        log_word(&req.session),
        log_word(&req.argv[0])
    ));
    let _ = stream.write_all(line.as_bytes());
    let _ = stream.shutdown(std::net::Shutdown::Both);
    Ok(())
}

/// `<exe> --sudo-helper <socket> <app pid> <app start time>`, as started by the app
/// through sudo.
pub fn helper_main(args: &[String]) -> i32 {
    let Some(socket) = args.first() else {
        eprintln!("usage: --sudo-helper <socket> <app pid> <app start time>");
        return 2;
    };
    let owner = match (
        args.get(1).and_then(|p| p.parse().ok()),
        args.get(2).and_then(|s| s.parse().ok()),
    ) {
        (Some(pid), Some(start)) => Some((pid, start)),
        _ => {
            eprintln!("sudo-helper: the app's pid and start time are required");
            return 2;
        }
    };
    // As root, the account to serve is the one sudo says invoked it, never an argument.
    let uid = if unsafe { libc::geteuid() } == 0 {
        match std::env::var("SUDO_UID")
            .ok()
            .and_then(|u| u.parse::<u32>().ok())
        {
            Some(u) if u != 0 => u,
            _ => {
                eprintln!("sudo-helper: must be started through sudo by a normal user");
                return 2;
            }
        }
    } else {
        unsafe { libc::getuid() }
    };
    // SAFETY: single-threaded here. Everything the helper creates (its socket) is private.
    unsafe { libc::umask(0o177) };
    let control = Box::new(BufReader::new(io::stdin()));
    match run_helper(
        Path::new(socket),
        uid,
        control,
        Box::new(io::stdout()),
        Box::new(RealProc),
        owner,
    ) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("sudo-helper: {e}");
            1
        }
    }
}

// ------------------------------------------------------------------------------------
// The client

#[derive(Debug, PartialEq)]
pub enum Attempt {
    /// The job ran; this is the exit code to return.
    Exit(i32),
    /// The helper refused, with its reason.
    Refused(String),
    /// No helper to talk to (not running, or not the one we expect).
    Unavailable,
}

static SIG_PIPE: AtomicI32 = AtomicI32::new(-1);

extern "C" fn on_signal(sig: libc::c_int) {
    let fd = SIG_PIPE.load(Ordering::Relaxed);
    if fd >= 0 {
        let b = sig as u8;
        // SAFETY: write(2) is async-signal-safe.
        unsafe { libc::write(fd, &b as *const u8 as *const libc::c_void, 1) };
    }
}

fn forward_signals(mut to: UnixStream) {
    let mut p = [0 as libc::c_int; 2];
    // SAFETY: a fresh pipe; its write end is only ever used by `on_signal`.
    if unsafe { libc::pipe(p.as_mut_ptr()) } != 0 {
        return;
    }
    SIG_PIPE.store(p[1], Ordering::SeqCst);
    for s in FORWARDED {
        unsafe { libc::signal(s, on_signal as *const () as libc::sighandler_t) };
    }
    let mut rx = unsafe { std::fs::File::from_raw_fd(p[0]) };
    std::thread::spawn(move || {
        let mut b = [0u8; 1];
        while rx.read_exact(&mut b).is_ok() {
            if to.write_all(format!("sig {}\n", b[0]).as_bytes()).is_err() {
                break;
            }
        }
    });
}

/// One try at running `req` through the helper at `socket`. `server_uid` is who the helper
/// must be (root in real use): a same-user process that bound the path first would
/// otherwise receive the caller's terminal.
pub fn attempt(socket: &Path, server_uid: u32, req: &RunRequest) -> Attempt {
    let Ok(mut stream) = UnixStream::connect(socket) else {
        return Attempt::Unavailable;
    };
    match peer_cred(stream.as_raw_fd()) {
        Ok((_, uid)) if uid == server_uid => {}
        _ => return Attempt::Unavailable,
    }
    if send_fds(stream.as_raw_fd(), &[0, 1, 2]).is_err() {
        return Attempt::Unavailable;
    }
    let Ok(body) = serde_json::to_vec(req) else {
        return Attempt::Unavailable;
    };
    if write_frame(&mut stream, &body).is_err() {
        return Attempt::Unavailable;
    }
    let Ok(reader) = stream.try_clone() else {
        return Attempt::Unavailable;
    };
    let mut lines = BufReader::new(reader).lines();
    match lines.next() {
        Some(Ok(l)) if l == "started" => {}
        Some(Ok(l)) => {
            if let Some(code) = l
                .strip_prefix("exit ")
                .and_then(|r| r.split(' ').next()?.parse().ok())
            {
                return Attempt::Exit(code);
            }
            return Attempt::Refused(l.strip_prefix("refused ").unwrap_or(&l).to_string());
        }
        _ => return Attempt::Unavailable,
    }
    forward_signals(stream);
    match lines.next() {
        Some(Ok(l)) => finish_code(&l),
        _ => Attempt::Exit(1),
    }
}

fn finish_code(line: &str) -> Attempt {
    let mut it = line.split_whitespace();
    match (it.next(), it.next().and_then(|n| n.parse::<i32>().ok())) {
        (Some("exit"), Some(c)) => Attempt::Exit(c),
        (Some("signal"), Some(s)) => Attempt::Exit(128 + s),
        _ => Attempt::Exit(1),
    }
}

/// The live hook port: the endpoint file first (it follows a Conduit restart), then the
/// session's own variable.
fn hook_port(data_dir: &Path) -> Option<u16> {
    std::fs::read_to_string(data_dir.join("hook-endpoint.sh"))
        .ok()
        .and_then(|s| {
            s.lines()
                .find_map(|l| l.trim().strip_prefix("CONDUIT_HOOK_PORT="))
                .and_then(|p| p.trim().parse().ok())
        })
        .or_else(|| std::env::var("CONDUIT_HOOK_PORT").ok()?.parse().ok())
}

fn url_encode(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// Ask the app to unlock sudo for this session (a card on the desktop and the phone), and
/// wait for the answer. True only on a plain `200 ok`.
fn request_unlock(data_dir: &Path, session: &str, command: &str) -> bool {
    let Some(port) = hook_port(data_dir) else {
        return false;
    };
    let Ok(token) = std::fs::read_to_string(crate::cli_open::token_file_path_in(data_dir)) else {
        return false;
    };
    let body = serde_json::json!({ "command": command }).to_string();
    let Ok(mut s) = std::net::TcpStream::connect(("127.0.0.1", port)) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_secs(
        crate::sudo_relay::CLIENT_WAIT_SECS,
    )));
    let req = format!(
        "POST /sudo?session={} HTTP/1.1\r\nHost: 127.0.0.1\r\n{}: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        url_encode(session),
        crate::cli_open::TOKEN_HEADER,
        token.trim(),
        body.len()
    );
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut resp = String::new();
    let _ = s.take(64 * 1024).read_to_string(&mut resp);
    resp.starts_with("HTTP/1.1 200") && resp.ends_with("ok")
}

fn exec_real_sudo(args: &[String]) -> i32 {
    let Some(real) = REAL_SUDO.iter().find(|p| Path::new(p).exists()) else {
        eprintln!("sudo: command not found");
        return 127;
    };
    let err = Command::new(real).args(args).exec();
    eprintln!("sudo: {err}");
    1
}

/// `<exe> --sudo-client <socket> <data dir> -- <sudo args...>`, from the generated shim.
pub fn client_main(args: &[String]) -> i32 {
    let (Some(socket), Some(data_dir)) = (args.first(), args.get(1)) else {
        eprintln!("usage: --sudo-client <socket> <data dir> -- <args>");
        return 2;
    };
    let sudo_args: Vec<String> = match args.get(2).map(String::as_str) {
        Some("--") => args[3..].to_vec(),
        _ => args[2..].to_vec(),
    };
    let session = std::env::var("CONDUIT_SESSION_ID").unwrap_or_default();
    let (argv, non_interactive) = match plan(&sudo_args) {
        Plan::Run {
            argv,
            non_interactive,
        } if !session.is_empty() => (argv, non_interactive),
        _ => return exec_real_sudo(&sudo_args),
    };
    let req = RunRequest {
        argv: argv.clone(),
        cwd: std::env::current_dir()
            .map(|d| d.to_string_lossy().into_owned())
            .unwrap_or_else(|_| "/".into()),
        env: std::env::vars().filter(|(k, _)| kept_env(k)).collect(),
        session: session.clone(),
    };
    let socket = Path::new(socket);
    let data_dir = Path::new(data_dir);
    let mut asked = false;
    loop {
        match attempt(socket, 0, &req) {
            Attempt::Exit(code) => return code,
            Attempt::Refused(r) if r != "not-granted" => return exec_real_sudo(&sudo_args),
            _ if asked => return exec_real_sudo(&sudo_args),
            // `-n` never asks anyone. Say how to get asked, then fail as `sudo -n` does.
            _ if non_interactive => {
                eprintln!("sudo: sudo is not unlocked for this Conduit project yet. Run the command with sudo but WITHOUT -n: the user is then asked once, on their computer or phone, and it runs.");
                return exec_real_sudo(&sudo_args);
            }
            _ => {
                asked = true;
                eprintln!("sudo: waiting for you to unlock sudo in Conduit (on this computer or your phone)...");
                if !request_unlock(data_dir, &session, &log_word(&argv[0])) {
                    eprintln!("sudo: not unlocked in Conduit; asking sudo directly");
                    return exec_real_sudo(&sudo_args);
                }
                // The helper may still be binding its socket after an unlock.
                for _ in 0..25 {
                    if socket.exists() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }
            }
        }
    }
}

/// The shim placed first on a session's PATH. Generated, like the CLI shim, because the
/// executable's path and the data dir are only known at run time.
pub fn shim_script(exe: &Path, socket: &Path, data_dir: &Path) -> String {
    let q = |p: &Path| crate::pty::shell_quote(&p.to_string_lossy());
    format!(
        "#!/bin/sh\n# Generated by Conduit: sudo for sessions. Rewritten at every start.\nexec {} {CLIENT_FLAG} {} {} -- \"$@\"\n",
        q(exe),
        q(socket),
        q(data_dir)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn plan_takes_the_plain_forms_and_hands_on_the_rest() {
        let run = |v: &[&str]| Plan::Run {
            argv: s(v),
            non_interactive: false,
        };
        let quiet = |v: &[&str]| Plan::Run {
            argv: s(v),
            non_interactive: true,
        };
        assert_eq!(
            plan(&s(&["apt-get", "update"])),
            run(&["apt-get", "update"])
        );
        assert_eq!(plan(&s(&["-H", "--", "ls", "-la"])), run(&["ls", "-la"]));
        assert_eq!(plan(&s(&["-u", "root", "id"])), run(&["id"]));
        assert_eq!(plan(&s(&["-uroot", "id"])), run(&["id"]));
        assert_eq!(plan(&s(&["--user=root", "id"])), run(&["id"]));
        assert_eq!(plan(&s(&["--user", "root", "id"])), run(&["id"]));
        assert_eq!(plan(&s(&["-u", "#0", "id"])), run(&["id"]));
        // A command's own flags are its own.
        assert_eq!(
            plan(&s(&["rm", "-rf", "/tmp/x"])),
            run(&["rm", "-rf", "/tmp/x"])
        );
        // The probes agents use: `-n` runs without ever asking, `-v` proves access.
        assert_eq!(plan(&s(&["-n", "true"])), quiet(&["true"]));
        assert_eq!(plan(&s(&["--non-interactive", "id"])), quiet(&["id"]));
        assert_eq!(plan(&s(&["-nH", "id"])), quiet(&["id"]));
        assert_eq!(plan(&s(&["-nu", "root", "id"])), quiet(&["id"]));
        assert_eq!(plan(&s(&["-v"])), run(&["true"]));
        assert_eq!(plan(&s(&["-nv"])), quiet(&["true"]));
        assert_eq!(plan(&s(&["-n", "-v"])), quiet(&["true"]));
        assert_eq!(plan(&s(&["--validate"])), run(&["true"]));
        for args in [
            &["-i"][..],
            &["-s"],
            &["-e", "/etc/hosts"],
            &["-l"],
            &["-k"],
            &["-K"],
            &["-S", "id"],
            &["-A", "id"],
            &["-E", "id"],
            &["-Su", "id"],
            &["-nS", "id"],
            &["-u", "postgres", "psql"],
            &["-upostgres", "id"],
            &["--user=www-data", "id"],
            &["-nu", "postgres", "id"],
            &["-u"],
            &[],
            &["--"],
            &["--", ""],
            &["-n"],
            &["--preserve-env", "id"],
            &["-v", "id"],
            &["-ni"],
        ] {
            assert_eq!(plan(&s(args)), Plan::FallThrough, "{args:?}");
        }
    }

    struct FakeProc(HashMap<u32, (u32, u64)>);
    impl ProcView for FakeProc {
        fn ppid(&self, pid: u32) -> Option<u32> {
            self.0.get(&pid).map(|p| p.0)
        }
        fn start_time(&self, pid: u32) -> Option<u64> {
            self.0.get(&pid).map(|p| p.1)
        }
    }

    #[test]
    fn a_caller_must_descend_from_a_granted_pane_that_is_still_the_same_process() {
        // 1 <- 100 (pane, started 500) <- 200 (claude) <- 300 (bash) <- 400 (client)
        // 1 <- 900 (unrelated)
        let tree = FakeProc(HashMap::from([
            (1, (0, 1)),
            (100, (1, 500)),
            (200, (100, 600)),
            (300, (200, 700)),
            (400, (300, 800)),
            (900, (1, 900)),
        ]));
        let grants = HashMap::from([(100, 500)]);
        assert_eq!(authorized(&tree, 400, &grants), Some(100));
        assert_eq!(authorized(&tree, 100, &grants), Some(100));
        assert_eq!(authorized(&tree, 900, &grants), None);
        assert_eq!(authorized(&tree, 400, &HashMap::new()), None);
        // The pane's pid was reused by another process: its start time no longer matches.
        assert_eq!(authorized(&tree, 400, &HashMap::from([(100, 499)])), None);
        // A process that vanished mid-walk is refused, not assumed.
        assert_eq!(authorized(&tree, 12345, &grants), None);
    }

    #[test]
    fn start_time_is_read_after_the_last_parenthesis() {
        let stat = "4242 (we(ird) name) S 1 4242 4242 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 987654 1000 10";
        assert_eq!(start_time_from_stat(stat), Some(987654));
        assert_eq!(start_time_from_stat("garbage"), None);
    }

    #[test]
    fn control_lines_parse_and_junk_is_ignored() {
        assert_eq!(
            parse_control("grant 12 34"),
            Some(Control::Grant { pid: 12, start: 34 })
        );
        assert_eq!(
            parse_control("revoke 12"),
            Some(Control::Revoke { pid: 12 })
        );
        assert_eq!(parse_control("revoke-all"), Some(Control::RevokeAll));
        assert_eq!(parse_control("quit"), Some(Control::Quit));
        for junk in ["", "grant", "grant x 1", "grant 1", "hello", "revoke -1"] {
            assert_eq!(parse_control(junk), None, "{junk}");
        }
    }

    #[test]
    fn root_env_resets_like_sudo_and_keeps_only_terminal_and_locale() {
        let client = vec![
            ("TERM".to_string(), "xterm-256color".to_string()),
            ("LC_ALL".to_string(), "C.UTF-8".to_string()),
            ("PATH".to_string(), "/home/u/evil:/usr/bin".to_string()),
            ("LD_PRELOAD".to_string(), "/tmp/x.so".to_string()),
            ("ANTHROPIC_API_KEY".to_string(), "sk-...".to_string()),
        ];
        let env: HashMap<String, String> =
            root_env(&client, 1000, "usman", 1000, &s(&["apt", "update"]))
                .into_iter()
                .collect();
        assert_eq!(env["PATH"], SECURE_PATH);
        assert_eq!(env["HOME"], "/root");
        assert_eq!(env["TERM"], "xterm-256color");
        assert_eq!(env["LC_ALL"], "C.UTF-8");
        assert_eq!(env["SUDO_USER"], "usman");
        assert_eq!(env["SUDO_UID"], "1000");
        assert_eq!(env["SUDO_COMMAND"], "apt update");
        assert!(!env.contains_key("LD_PRELOAD"));
        assert!(!env.contains_key("ANTHROPIC_API_KEY"));
    }

    #[test]
    fn passwd_lookup() {
        let p = "root:x:0:0:root:/root:/bin/bash\nusman:x:1000:1001:,,,:/home/usman:/bin/bash\n";
        assert_eq!(passwd_entry(p, 1000), Some(("usman".into(), 1001)));
        assert_eq!(passwd_entry(p, 5), None);
    }

    #[test]
    fn socket_path_is_per_user_and_per_data_dir() {
        assert_eq!(
            socket_path(1000, Path::new("/home/u/.local/share/ConduitTauri-dev")),
            PathBuf::from("/run/user/1000/conduit-sudo-ConduitTauri-dev.sock")
        );
        assert_eq!(
            socket_path(1000, Path::new("/x/we ird")),
            PathBuf::from("/run/user/1000/conduit-sudo-we_ird.sock")
        );
    }

    #[test]
    fn the_shim_quotes_every_path() {
        let s = shim_script(
            Path::new("/opt/my app/conduit"),
            Path::new("/run/user/1/s.sock"),
            Path::new("/home/u/it's"),
        );
        assert!(s.starts_with("#!/bin/sh\n"));
        assert!(s.contains("exec '/opt/my app/conduit' --sudo-client '/run/user/1/s.sock' "));
        assert!(s.ends_with(" -- \"$@\"\n"));
        assert!(!s.contains("/home/u/it's"), "a quote must be escaped: {s}");
    }

    #[test]
    fn finish_lines() {
        assert_eq!(finish_code("exit 0"), Attempt::Exit(0));
        assert_eq!(finish_code("exit 100"), Attempt::Exit(100));
        assert_eq!(finish_code("signal 15"), Attempt::Exit(143));
        assert_eq!(finish_code("what"), Attempt::Exit(1));
    }

    // --- The helper for real, unprivileged: it runs commands as the current user, which
    // exercises everything except the uid switch sudo performs before it starts.

    struct Harness {
        dir: PathBuf,
        socket: PathBuf,
        control: Option<std::fs::File>,
        log: Arc<Mutex<Vec<u8>>>,
        done: std::sync::mpsc::Receiver<io::Result<()>>,
    }

    struct SharedLog(Arc<Mutex<Vec<u8>>>);
    impl Write for SharedLog {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(b);
            Ok(b.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn me() -> u32 {
        unsafe { libc::getuid() }
    }

    fn start_helper() -> Harness {
        let me_pid = std::process::id();
        start_helper_owned(Some((me_pid, RealProc.start_time(me_pid).unwrap())))
    }

    fn start_helper_owned(owner: Option<(u32, u64)>) -> Harness {
        let dir = std::env::temp_dir().join(format!("conduit-sudo-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let socket = dir.join("h.sock");
        let mut p = [0 as libc::c_int; 2];
        assert_eq!(unsafe { libc::pipe(p.as_mut_ptr()) }, 0);
        let rx = unsafe { std::fs::File::from_raw_fd(p[0]) };
        let tx = unsafe { std::fs::File::from_raw_fd(p[1]) };
        let log = Arc::new(Mutex::new(Vec::new()));
        let (done_tx, done) = std::sync::mpsc::channel();
        {
            let socket = socket.clone();
            let log = SharedLog(log.clone());
            std::thread::spawn(move || {
                let r = run_helper(
                    &socket,
                    me(),
                    Box::new(BufReader::new(rx)),
                    Box::new(log),
                    Box::new(RealProc),
                    owner,
                );
                let _ = done_tx.send(r);
            });
        }
        for _ in 0..50 {
            if String::from_utf8_lossy(&log.lock().unwrap()).contains("ready") {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Harness {
            dir,
            socket,
            control: Some(tx),
            log,
            done,
        }
    }

    impl Harness {
        fn send(&mut self, line: &str) {
            let c = self.control.as_mut().unwrap();
            writeln!(c, "{line}").unwrap();
            c.flush().unwrap();
            std::thread::sleep(Duration::from_millis(50));
        }
        fn grant_self(&mut self) {
            let pid = std::process::id();
            let start = RealProc.start_time(pid).unwrap();
            self.send(&format!("grant {pid} {start}"));
        }
    }

    impl Drop for Harness {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn req(argv: &[&str]) -> RunRequest {
        RunRequest {
            argv: s(argv),
            cwd: "/".into(),
            env: vec![],
            session: "sid-1".into(),
        }
    }

    // The tests below pass the test process's own fds 0/1/2 to the job, like a real client.
    // Exit codes and the refusal are what is asserted.

    #[test]
    fn helper_refuses_an_ungranted_caller_then_runs_once_granted() {
        let mut h = start_helper();
        assert_eq!(
            attempt(&h.socket, me(), &req(&["true"])),
            Attempt::Refused("not-granted".into())
        );
        h.grant_self();
        assert_eq!(attempt(&h.socket, me(), &req(&["true"])), Attempt::Exit(0));
        assert_eq!(
            attempt(&h.socket, me(), &req(&["sh", "-c", "exit 7"])),
            Attempt::Exit(7)
        );
        assert_eq!(
            attempt(&h.socket, me(), &req(&["no-such-command-xyz"])),
            Attempt::Exit(127)
        );
        h.send("revoke-all");
        assert_eq!(
            attempt(&h.socket, me(), &req(&["true"])),
            Attempt::Refused("not-granted".into())
        );
        let log = String::from_utf8_lossy(&h.log.lock().unwrap()).into_owned();
        assert!(log.contains("ran sid-1 true 0"), "{log}");
        assert!(log.contains("ran sid-1 sh 7"), "{log}");
    }

    #[test]
    fn a_client_refuses_a_helper_run_by_someone_else() {
        let mut h = start_helper();
        h.grant_self();
        // Expecting root, finding ourselves: treated as no helper at all.
        assert_eq!(
            attempt(&h.socket, me() + 1, &req(&["true"])),
            Attempt::Unavailable
        );
    }

    #[test]
    fn closing_the_control_pipe_ends_the_helper_and_removes_the_socket() {
        let mut h = start_helper();
        h.grant_self();
        assert!(h.socket.exists());
        h.control = None;
        let r = h
            .done
            .recv_timeout(Duration::from_secs(5))
            .expect("helper did not stop");
        assert!(r.is_ok());
        assert!(!h.socket.exists());
        assert_eq!(
            attempt(&h.socket, me(), &req(&["true"])),
            Attempt::Unavailable
        );
    }

    #[test]
    fn quit_ends_the_helper_even_while_the_pipe_stays_open() {
        let mut h = start_helper();
        h.send("quit");
        let r = h
            .done
            .recv_timeout(Duration::from_secs(5))
            .expect("helper did not stop");
        assert!(r.is_ok());
        assert!(h.control.is_some(), "the pipe was never closed");
        assert!(!h.socket.exists());
    }

    #[test]
    fn the_helper_ends_when_the_app_is_gone_even_if_no_eof_arrives() {
        // Stand-in for the app: a process we can kill while the control pipe stays open.
        let mut app = Command::new("sleep").arg("30").spawn().unwrap();
        let pid = app.id();
        let start = RealProc.start_time(pid).unwrap();
        let h = start_helper_owned(Some((pid, start)));
        assert!(h.socket.exists());
        app.kill().unwrap();
        app.wait().unwrap();
        let r = h
            .done
            .recv_timeout(Duration::from_secs(5))
            .expect("helper outlived the app");
        assert!(r.is_ok());
        assert!(!h.socket.exists());
    }

    #[test]
    fn a_job_dies_with_its_caller() {
        let mut h = start_helper();
        h.grant_self();
        let marker = h.dir.join("still-running");
        // Connect by hand so the "client" can vanish mid-job.
        let mut stream = UnixStream::connect(&h.socket).unwrap();
        send_fds(stream.as_raw_fd(), &[0, 1, 2]).unwrap();
        let script = format!("sleep 30; touch {}", marker.display());
        let body = serde_json::to_vec(&req(&["sh", "-c", &script])).unwrap();
        write_frame(&mut stream, &body).unwrap();
        let mut line = String::new();
        BufReader::new(stream.try_clone().unwrap())
            .read_line(&mut line)
            .unwrap();
        assert_eq!(line, "started\n");
        drop(stream);
        // The job is SIGTERMed at once; its log line arrives when it has been reaped.
        for _ in 0..50 {
            if String::from_utf8_lossy(&h.log.lock().unwrap()).contains("ran sid-1 sh") {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let log = String::from_utf8_lossy(&h.log.lock().unwrap()).into_owned();
        assert!(log.contains("ran sid-1 sh 143"), "{log}");
        assert!(!marker.exists());
    }

    #[test]
    fn something_that_is_not_a_socket_is_never_removed() {
        let dir = std::env::temp_dir().join(format!("conduit-sudo-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("h.sock");
        std::fs::write(&path, "precious").unwrap();
        assert!(bind_socket(&path, me()).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "precious");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
