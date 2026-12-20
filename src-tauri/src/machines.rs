//! Machines: the other computers an agent may run a command on.
//!
//! The agent never signs in to one. It names a machine and a command, Conduit signs in
//! over SSH and hands back what the command printed. So an agent holds no key and no
//! password, and what it ran is written down.
//!
//! Lives in its own `<data_dir>/machines.json`, never in `state.json` (an unparseable
//! value there empties the store and the orphan sweep kills every session).
//!
//! Conduit drives the system `ssh` on purpose: it already knows the tailnet's names, takes
//! Tailscale SSH without being told, reads `~/.ssh/config` and its jump hosts, asks the
//! ssh-agent for keys and remembers host keys in the file the user already has.
//!
//! Secrets rule: a password is written to the macOS Keychain and read back ONLY by the
//! askpass script ssh calls. It is never logged, never returned to the frontend, and no
//! command text or output is passed to `diag`.
//!
//! Design: `docs/superpowers/specs/2026-11-28-machines-design.md`.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const NAME_MAX_LEN: usize = 40;
pub const COMMAND_MAX_LEN: usize = 4_000;
/// How long a command may run when the agent does not say.
pub const RUN_SECS: u64 = 60;
pub const RUN_MAX_SECS: u64 = 600;
/// How long a command waits for the user's yes on a machine that asks first.
pub const ASK_SECS: u64 = 300;
/// How long the user has to approve a Tailscale SSH sign-in, on top of the command's time.
pub const APPROVAL_WAIT_SECS: u64 = 120;
/// How many of a machine's latest commands are kept.
pub const RUNS_KEPT: usize = 200;
/// How much of a running command's output is held. The end of it, where a failure says why.
const OUTPUT_HELD_BYTES: usize = 64 * 1024;
/// How much of a finished command's output the log keeps.
pub const OUTPUT_LOGGED_BYTES: usize = 16 * 1024;
/// The name passwords are filed under, as Keychain Access shows it.
pub const KEYCHAIN_SERVICE: &str = "Conduit machine";
/// The first lines a machine prints, looked through for Tailscale's approval page.
const GREETING_READ_BYTES: usize = 4_000;
const APPROVAL_PREFIX: &str = "# To authenticate, visit: ";
const APPROVAL_HOST: &str = "https://login.tailscale.com/";
/// ssh's own exit code for "I could not do it", as against any code the command gave.
const SSH_FAILED: i32 = 255;
const CHECK_COMMAND: &str = r#"echo "Signed in as $(whoami) on $(hostname).""#;
const CHECK_SECS: u64 = 30;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// How Conduit signs in to a machine.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase", from = "String")]
pub enum SignIn {
    /// Whatever `ssh` on this computer already does for that host.
    #[default]
    Own,
    /// One private key file, and nothing else.
    Key,
    /// A password, kept in the macOS Keychain.
    Password,
}

/// Lenient on purpose: an unknown value (a downgrade past a new way to sign in) reads as
/// `own`, never as a file that will not parse.
impl From<String> for SignIn {
    fn from(s: String) -> Self {
        match s.as_str() {
            "key" => SignIn::Key,
            "password" => SignIn::Password,
            _ => SignIn::Own,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Machine {
    pub id: String,
    /// What agents call it: "workshop". Lowercase, no spaces.
    pub name: String,
    /// A tailnet name, a hostname, an address, or a Host from the user's ssh config.
    pub host: String,
    /// Empty to leave it to ssh.
    pub user: String,
    pub port: Option<u16>,
    pub sign_in: SignIn,
    pub key_path: Option<String>,
    /// Every command an agent sends here waits for the user's yes.
    pub ask_first: bool,
    /// Every project's sessions may use it, including projects added later. When set,
    /// `project_ids` is kept but not consulted. Absent in a file reads as false.
    pub all_projects: bool,
    /// The projects whose sessions may use it when `all_projects` is off.
    pub project_ids: Vec<String>,
    pub created_at: u64,
}

/// What the user writes. A create and an update both take the whole of it.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MachineDraft {
    pub name: String,
    pub host: String,
    pub user: String,
    pub port: Option<u16>,
    pub sign_in: SignIn,
    pub key_path: Option<String>,
    pub ask_first: bool,
    pub all_projects: bool,
    pub project_ids: Vec<String>,
}

/// A machine as the frontend sees it. The password itself is never here.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MachineView {
    #[serde(flatten)]
    pub machine: Machine,
    pub has_password: bool,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RunState {
    /// The machine asks first, and the user has not answered.
    Waiting,
    Running,
    /// It ran. `exit_code` says how it ended.
    Done,
    /// It never ran or never finished.
    Failed,
    /// The user said no, or did not answer in time.
    Refused,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MachineRun {
    pub id: String,
    pub machine_id: String,
    pub machine_name: String,
    /// Null when the user ran it, to try the connection.
    pub session_id: Option<String>,
    pub project_id: Option<String>,
    pub command: String,
    pub state: RunState,
    pub exit_code: Option<i32>,
    pub output: String,
    pub started_at: u64,
    pub ended_at: Option<u64>,
}

/// A session that may ask for machines: one of ours, and not private.
#[derive(Clone, Debug, PartialEq)]
pub struct Caller {
    pub session_id: String,
    pub project_id: String,
}

/// Pure: who is calling. `None` for a session that does not exist or is private (silo or
/// local-only) -- a remote command sends work off this computer.
pub fn caller_for(projects: &[crate::store::Project], session_id: &str) -> Option<Caller> {
    projects.iter().find_map(|p| {
        let s = p.sessions.iter().find(|s| s.id == session_id)?;
        (!crate::store::is_private(s) && !s.isolated).then(|| Caller {
            session_id: s.id.clone(),
            project_id: p.id.clone(),
        })
    })
}

/// "My Workshop Mac" becomes "my-workshop-mac": what an agent can type back unquoted.
pub fn machine_name_from(text: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for c in text.chars() {
        if c.is_ascii_alphanumeric() {
            if dash && !out.is_empty() {
                out.push('-');
            }
            dash = false;
            out.push(c.to_ascii_lowercase());
        } else {
            dash = true;
        }
    }
    out.chars()
        .take(NAME_MAX_LEN)
        .collect::<String>()
        .trim_end_matches('-')
        .to_string()
}

/// A hostname, an address or an ssh config Host. Never anything ssh could take for an option.
pub fn is_machine_host(text: &str) -> bool {
    let mut chars = text.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    text.len() <= 253
        && (first.is_ascii_alphanumeric() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
}

/// A login name, or empty for ssh's own choice.
pub fn is_machine_user(text: &str) -> bool {
    if text.is_empty() {
        return true;
    }
    let mut chars = text.chars();
    let first = chars.next().unwrap_or('-');
    text.len() <= 64
        && (first.is_ascii_alphanumeric() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// "~/.ssh/id_ed25519" as the path it stands for.
fn from_home(path: &str) -> PathBuf {
    match (path.strip_prefix("~/"), dirs::home_dir()) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => PathBuf::from(path),
    }
}

// ---- ssh ----

/// Where ssh keeps the connections it holds open, one socket per machine. A short path:
/// a socket's whole path may not pass 104 characters on a Mac, and the data dir uses most.
fn control_path() -> Option<String> {
    if cfg!(windows) {
        // Windows OpenSSH has no ControlMaster.
        return None;
    }
    let dir = dirs::home_dir()?.join(".ssh");
    if !dir.exists() {
        // Made as ssh itself would make it. One that is already there is left as it is.
        let _ = fs::create_dir_all(&dir);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
        }
    }
    Some(dir.join("conduit-%C").to_string_lossy().into_owned())
}

/// The arguments for one command. The command is a single argument, so nothing in it is
/// read by a shell on this computer. `--` ends the options, so a host can never be one.
pub fn ssh_arguments(m: &Machine, command: &str, control: Option<&str>) -> Vec<String> {
    let mut a: Vec<String> = vec!["-T".into()];
    let mut opt = |o: &str| {
        a.push("-o".into());
        a.push(o.into());
    };
    opt("ConnectTimeout=10");
    // A host key is taken on the first visit and must never change after it.
    opt("StrictHostKeyChecking=accept-new");
    opt("ServerAliveInterval=15");
    opt("ServerAliveCountMax=3");
    if let Some(c) = control {
        // Kept open ten minutes, so a second command does not sign in again: that matters
        // most where signing in opens a browser or takes a password.
        opt("ControlMaster=auto");
        opt(&format!("ControlPath={c}"));
        opt("ControlPersist=600");
    }
    match m.sign_in {
        // With no password to give, ssh must fail at once instead of waiting at a prompt.
        SignIn::Own => opt("BatchMode=yes"),
        SignIn::Key => {
            opt("BatchMode=yes");
            opt("IdentitiesOnly=yes");
        }
        SignIn::Password => {
            opt("PubkeyAuthentication=no");
            opt("PreferredAuthentications=password,keyboard-interactive");
            opt("NumberOfPasswordPrompts=1");
        }
    }
    if m.sign_in == SignIn::Key {
        if let Some(k) = &m.key_path {
            a.push("-i".into());
            a.push(from_home(k).to_string_lossy().into_owned());
        }
    }
    if let Some(p) = m.port {
        a.push("-p".into());
        a.push(p.to_string());
    }
    if !m.user.is_empty() {
        a.push("-l".into());
        a.push(m.user.clone());
    }
    a.push("--".into());
    a.push(m.host.clone());
    a.push(command.to_string());
    a
}

/// What ssh runs when a server asks for a password. It answers only a question about a
/// password, so it can never say yes to "are you sure you want to continue connecting".
/// The password is stored as hex and turned back here.
pub fn askpass_script() -> String {
    format!(
        "#!/bin/sh\ncase \"$1\" in\n  *assword*) ;;\n  *) exit 1 ;;\nesac\n/usr/bin/security find-generic-password -a \"$CONDUIT_MACHINE_ID\" -s \"{KEYCHAIN_SERVICE}\" -w | /usr/bin/xxd -r -p\n"
    )
}

/// ssh's reason, in words that say what to do about it. ssh's own line follows in the output.
pub fn why_not(output: &str) -> &'static str {
    let o = output.to_ascii_lowercase();
    if o.contains("permission denied") || o.contains("too many authentication failures") {
        "The machine refused the sign-in."
    } else if o.contains("host key verification failed")
        || o.contains("remote host identification has changed")
    {
        "The machine's host key is not the one seen before, so nothing was sent. Check the machine, then clear its old key with ssh-keygen -R."
    } else if o.contains("could not resolve hostname") {
        "No machine answers to that name from this computer."
    } else if o.contains("timed out")
        || o.contains("no route to host")
        || o.contains("network is unreachable")
    {
        "The machine did not answer. It may be off, asleep or off the network."
    } else if o.contains("connection refused") {
        "The machine is there and is not taking SSH connections."
    } else {
        "The connection could not be made."
    }
}

/// The page Tailscale wants a checked sign-in approved on. Only a WHOLE line naming
/// Tailscale's own sign-in host counts: what a server prints as it greets you is the
/// server's to choose, and Conduit opens this page in the browser.
pub fn approval_page(greeting: &str) -> Option<String> {
    let whole = &greeting[..greeting.rfind('\n')? + 1];
    whole.lines().find_map(|line| {
        let url = line.trim_end_matches('\r').strip_prefix(APPROVAL_PREFIX)?;
        (url.starts_with(APPROVAL_HOST) && !url.contains(char::is_whitespace))
            .then(|| url.to_string())
    })
}

/// What Tailscale prints around a checked sign-in is no part of what the command printed.
fn strip_approval_lines(output: &str) -> String {
    output
        .lines()
        .filter(|l| {
            !(l.starts_with("# Tailscale SSH requires an additional check.")
                || l.starts_with(APPROVAL_PREFIX)
                || l.starts_with("# Authentication checked with Tailscale SSH."))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Keeps the last `limit` bytes of what is printed, saying so when the start was dropped.
struct Tail {
    kept: VecDeque<u8>,
    limit: usize,
    dropped: bool,
}

impl Tail {
    fn new(limit: usize) -> Self {
        Self {
            kept: VecDeque::new(),
            limit,
            dropped: false,
        }
    }
    fn add(&mut self, chunk: &[u8]) {
        self.kept.extend(chunk);
        while self.kept.len() > self.limit {
            self.kept.pop_front();
            self.dropped = true;
        }
    }
    fn text(&self) -> String {
        let bytes: Vec<u8> = self.kept.iter().copied().collect();
        let text = String::from_utf8_lossy(&bytes);
        // A cut in the middle of a character leaves a replacement mark at the very start.
        let text = text.trim_start_matches('\u{fffd}').trim_end();
        if self.dropped {
            format!("[the start of the output was dropped]\n{text}")
        } else {
            text.to_string()
        }
    }
}

/// The end of `text`, at most `limit` bytes, cut on a character boundary.
pub fn the_end(text: &str, limit: usize, note: &str) -> String {
    if text.len() <= limit {
        return text.to_string();
    }
    let mut start = text.len() - limit;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    format!("{note}\n{}", &text[start..])
}

#[derive(Debug, PartialEq)]
pub enum SshResult {
    /// The command ran on the machine and ended.
    Ran { exit_code: i32, output: String },
    /// It never ran, or never finished.
    Failed { why: String, output: String },
}

fn open_in_browser(url: &str) {
    // Only ever Tailscale's sign-in page (`approval_page`); checked again here.
    if !url.starts_with(APPROVAL_HOST) {
        return;
    }
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = Command::new("xdg-open");
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    let _ = cmd
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
}

fn stop_child(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        // SAFETY: signalling a pid we spawned and have not yet reaped.
        unsafe {
            libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
        }
        let until = Instant::now() + Duration::from_secs(2);
        while Instant::now() < until {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Runs one command on a machine through `ssh_bin`, and waits for it.
fn run_ssh(
    ssh_bin: &Path,
    askpass: &Path,
    m: &Machine,
    command: &str,
    timeout: Duration,
) -> SshResult {
    let control = control_path();
    let mut cmd = Command::new(ssh_bin);
    cmd.args(ssh_arguments(m, command, control.as_deref()))
        // Nothing to type: a command that reads its input finds it empty and carries on.
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if m.sign_in == SignIn::Password {
        cmd.env("SSH_ASKPASS", askpass)
            .env("SSH_ASKPASS_REQUIRE", "force")
            .env("CONDUIT_MACHINE_ID", &m.id);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: only async-signal-safe calls between fork and exec. See `jobs.rs`: a
        // descriptor inherited by a long-lived child holds its reader until the child ends.
        unsafe {
            cmd.pre_exec(|| {
                crate::jobs::close_inherited_fds();
                Ok(())
            });
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return SshResult::Failed {
                why: format!("ssh could not be started on this computer: {e}"),
                output: String::new(),
            }
        }
    };

    let tail = Arc::new(Mutex::new(Tail::new(OUTPUT_HELD_BYTES)));
    // The page a sign-in waits on, until the command prints something, which means it was approved.
    let page: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let asked = Arc::new(AtomicBool::new(false));
    let (done_tx, done_rx) = sync_channel::<()>(2);

    if let Some(mut out) = child.stdout.take() {
        let (tail, page, done) = (tail.clone(), page.clone(), done_tx.clone());
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = out.read(&mut buf) {
                if n == 0 {
                    break;
                }
                *page.lock().unwrap_or_else(|e| e.into_inner()) = None;
                tail.lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .add(&buf[..n]);
            }
            let _ = done.try_send(());
        });
    }
    if let Some(mut err) = child.stderr.take() {
        let (tail, page, asked, done) = (tail.clone(), page.clone(), asked.clone(), done_tx);
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            let mut greeting = String::new();
            while let Ok(n) = err.read(&mut buf) {
                if n == 0 {
                    break;
                }
                tail.lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .add(&buf[..n]);
                if asked.load(Ordering::SeqCst) || greeting.len() > GREETING_READ_BYTES {
                    continue;
                }
                greeting.push_str(&String::from_utf8_lossy(&buf[..n]));
                if let Some(url) = approval_page(&greeting) {
                    asked.store(true, Ordering::SeqCst);
                    open_in_browser(&url);
                    *page.lock().unwrap_or_else(|e| e.into_inner()) = Some(url);
                }
            }
            let _ = done.try_send(());
        });
    }

    let start = Instant::now();
    let mut out_of_time = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) => {
                // The wait for the user is not the command's time.
                let extra = if asked.load(Ordering::SeqCst) {
                    Duration::from_secs(APPROVAL_WAIT_SECS)
                } else {
                    Duration::ZERO
                };
                if start.elapsed() >= timeout + extra {
                    out_of_time = true;
                    stop_child(&mut child);
                    break None;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => break None,
        }
    };
    // Both readers, but never forever: a process that outlived ssh may hold a pipe open.
    for _ in 0..2 {
        if done_rx.recv_timeout(Duration::from_millis(500)).is_err() {
            break;
        }
    }

    let output = strip_approval_lines(&tail.lock().unwrap_or_else(|e| e.into_inner()).text())
        .trim_end()
        .to_string();
    let waiting_on = page.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if out_of_time {
        let why = match waiting_on {
            Some(url) => format!("Tailscale holds sign-ins to this machine until the person approves them in a browser, and this one was not approved in time. The page was opened for them: {url}"),
            None => format!("It was still going after {} seconds and was cut off. It may still be running on the machine.", timeout.as_secs()),
        };
        return SshResult::Failed { why, output };
    }
    match status.and_then(|s| s.code()) {
        Some(code) if code != SSH_FAILED => SshResult::Ran {
            exit_code: code,
            output,
        },
        _ => SshResult::Failed {
            why: why_not(&output).to_string(),
            output,
        },
    }
}

/// Closes the connection kept open to a machine, so the next command signs in afresh.
fn hang_up(ssh_bin: &Path, m: &Machine) {
    let Some(control) = control_path() else {
        return;
    };
    let mut cmd = Command::new(ssh_bin);
    cmd.arg("-o").arg(format!("ControlPath={control}"));
    if let Some(p) = m.port {
        cmd.arg("-p").arg(p.to_string());
    }
    if !m.user.is_empty() {
        cmd.arg("-l").arg(&m.user);
    }
    let _ = cmd
        .args(["-O", "exit", "--"])
        .arg(&m.host)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

// ---- Keychain (macOS) ----

#[cfg(target_os = "macos")]
mod keychain {
    use super::KEYCHAIN_SERVICE;
    use std::io::Write;
    use std::process::{Command, Stdio};

    fn hex(s: &str) -> String {
        s.bytes().map(|b| format!("{b:02x}")).collect()
    }

    /// Written as hex: `security` prints a password with any character outside ASCII as
    /// hex and every other one as it is, with no telling the two apart afterwards. Sent on
    /// standard input, because a command line can be read by every program on the Mac.
    pub fn save(machine_id: &str, password: &str) -> Result<(), String> {
        let refused = || "The Keychain would not take the password.".to_string();
        let mut child = Command::new("/usr/bin/security")
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| refused())?;
        let line = format!(
            "add-generic-password -a {machine_id} -s \"{KEYCHAIN_SERVICE}\" -U -w {}\n",
            hex(password)
        );
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(line.as_bytes()).map_err(|_| refused())?;
        }
        match child.wait() {
            Ok(s) if s.success() && has(machine_id) => Ok(()),
            _ => Err(refused()),
        }
    }

    pub fn has(machine_id: &str) -> bool {
        Command::new("/usr/bin/security")
            .args([
                "find-generic-password",
                "-a",
                machine_id,
                "-s",
                KEYCHAIN_SERVICE,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    pub fn forget(machine_id: &str) {
        // Nothing there to delete is the same as deleted.
        let _ = Command::new("/usr/bin/security")
            .args([
                "delete-generic-password",
                "-a",
                machine_id,
                "-s",
                KEYCHAIN_SERVICE,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[cfg(not(target_os = "macos"))]
mod keychain {
    pub fn save(_: &str, _: &str) -> Result<(), String> {
        Err(super::NO_PASSWORDS_HERE.to_string())
    }
    pub fn has(_: &str) -> bool {
        false
    }
    pub fn forget(_: &str) {}
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
const NO_PASSWORDS_HERE: &str =
    "Signing in with a password needs the macOS Keychain. On this computer, use a key file or ssh's own sign-in.";

// ---- The key in a session's server address ----

/// HMAC-SHA256 (RFC 2104), by hand over `sha2`: the crate has no `hmac`.
pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    let mut block = [0u8; 64];
    if key.len() > 64 {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    inner.update(block.map(|b| b ^ 0x36));
    inner.update(message);
    let mut outer = Sha256::new();
    outer.update(block.map(|b| b ^ 0x5c));
    outer.update(inner.finalize());
    outer.finalize().into()
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Compared without stopping at the first difference.
pub fn same_key(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// The install secret: 64 hex characters in `<data_dir>/machines-secret` (0600), made on
/// first use. Never logged.
pub(crate) fn load_secret(path: &Path) -> String {
    if let Ok(s) = fs::read_to_string(path) {
        let s = s.trim().to_string();
        if s.len() >= 32 {
            return s;
        }
    }
    let secret = crate::mobile_devices::mint_secret();
    let _ = write_private(path, secret.as_bytes(), 0o600);
    secret
}

/// Write a file that holds a secret: created with `_mode` (unix), so it is never readable
/// by anyone else even for a moment, then renamed into place.
pub(crate) fn write_private(path: &Path, bytes: &[u8], _mode: u32) -> io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(_mode);
    }
    let mut file = opts.open(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    #[cfg(unix)]
    {
        // An older copy keeps the mode it had.
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(_mode))?;
    }
    fs::rename(&tmp, path)
}

// ---- The registry ----

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
struct FileV1 {
    version: u32,
    machines: Vec<Machine>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct RunsFile {
    runs: Vec<MachineRun>,
}

type OnChange = Box<dyn Fn() + Send + Sync>;

pub struct Machines {
    path: PathBuf,
    runs_path: PathBuf,
    askpass: PathBuf,
    ssh_bin: PathBuf,
    secret: String,
    inner: Mutex<FileV1>,
    /// The file exists but could not be read or set aside: every write is refused so the
    /// original survives.
    read_failed: bool,
    /// Oldest first.
    runs: Mutex<VecDeque<MachineRun>>,
    /// The commands waiting on the user, each with the way to let it go on.
    asks: Mutex<HashMap<String, SyncSender<bool>>>,
    has_password: Mutex<HashMap<String, bool>>,
    seq: AtomicU64,
    ask_wait: Duration,
    on_change: Mutex<Option<OnChange>>,
}

impl Machines {
    /// Only `NotFound` means "no machines yet". An unparseable file is renamed to a unique
    /// `.bak.<secs>-<8 hex>`; any other failure keeps defaults in memory and refuses writes.
    pub fn load(dir: &Path) -> Self {
        Self::load_with(dir, PathBuf::from("ssh"), Duration::from_secs(ASK_SECS))
    }

    pub fn load_with(dir: &Path, ssh_bin: PathBuf, ask_wait: Duration) -> Self {
        let path = dir.join("machines.json");
        let runs_path = dir.join("machine-runs.json");
        let mut read_failed = false;
        let inner = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<FileV1>(&bytes) {
                Ok(f) => f,
                Err(_) => {
                    let bak = PathBuf::from(format!(
                        "{}.bak.{}-{}",
                        path.display(),
                        now_ms() / 1000,
                        &uuid::Uuid::new_v4().simple().to_string()[..8]
                    ));
                    if fs::rename(&path, &bak).is_err() {
                        read_failed = true;
                    }
                    FileV1::default()
                }
            },
            Err(e) => {
                if e.kind() != io::ErrorKind::NotFound {
                    read_failed = true;
                }
                FileV1::default()
            }
        };
        // The log is a record, not state: one that will not parse is simply started again.
        let mut runs: VecDeque<MachineRun> = fs::read(&runs_path)
            .ok()
            .and_then(|b| serde_json::from_slice::<RunsFile>(&b).ok())
            .map(|f| f.runs.into())
            .unwrap_or_default();
        // A command that was waiting or running when Conduit last stopped never finished.
        for r in runs.iter_mut() {
            if matches!(r.state, RunState::Waiting | RunState::Running) {
                r.state = RunState::Failed;
                r.output = "Conduit stopped before this command finished.".into();
                r.ended_at = Some(now_ms());
            }
        }
        let askpass = dir.join("machine-askpass.sh");
        if cfg!(target_os = "macos") {
            let _ = write_private(&askpass, askpass_script().as_bytes(), 0o700);
        }
        Self {
            secret: load_secret(&dir.join("machines-secret")),
            path,
            runs_path,
            askpass,
            ssh_bin,
            inner: Mutex::new(inner),
            read_failed,
            runs: Mutex::new(runs),
            asks: Mutex::new(HashMap::new()),
            has_password: Mutex::new(HashMap::new()),
            seq: AtomicU64::new(0),
            ask_wait,
            on_change: Mutex::new(None),
        }
    }

    /// Called after anything a list on screen would show differently.
    pub fn set_on_change(&self, f: OnChange) {
        *self.on_change.lock().unwrap_or_else(|e| e.into_inner()) = Some(f);
    }

    fn changed(&self) {
        if let Some(f) = self
            .on_change
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
        {
            f();
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, FileV1> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn runs_lock(&self) -> std::sync::MutexGuard<'_, VecDeque<MachineRun>> {
        self.runs.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Apply to a clone, persist, and only then commit to memory.
    fn update<R>(&self, apply: impl FnOnce(&mut FileV1) -> Result<R, String>) -> Result<R, String> {
        if self.read_failed {
            return Err("machines.json could not be read, so nothing is written over it.".into());
        }
        let mut g = self.lock();
        let mut next = g.clone();
        next.version = 1;
        let out = apply(&mut next)?;
        let json = serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?;
        write_private(&self.path, &json, 0o600)
            .map_err(|e| format!("The machines file could not be saved: {e}"))?;
        *g = next;
        Ok(out)
    }

    fn save_runs(&self) {
        let runs = RunsFile {
            runs: self.runs_lock().iter().cloned().collect(),
        };
        if let Ok(json) = serde_json::to_vec(&runs) {
            let _ = write_private(&self.runs_path, &json, 0o600);
        }
    }

    /// The key that must come with `session_id` in the server's address.
    pub fn session_key(&self, session_id: &str) -> String {
        to_hex(&hmac_sha256(self.secret.as_bytes(), session_id.as_bytes()))
    }

    pub fn all(&self) -> Vec<Machine> {
        self.lock().machines.clone()
    }

    fn password_kept(&self, m: &Machine) -> bool {
        if m.sign_in != SignIn::Password {
            return false;
        }
        let mut map = self.has_password.lock().unwrap_or_else(|e| e.into_inner());
        *map.entry(m.id.clone())
            .or_insert_with(|| keychain::has(&m.id))
    }

    fn view(&self, m: Machine) -> MachineView {
        MachineView {
            has_password: self.password_kept(&m),
            machine: m,
        }
    }

    pub fn list(&self) -> Vec<MachineView> {
        self.all().into_iter().map(|m| self.view(m)).collect()
    }

    /// The machines a project's sessions may use.
    pub fn usable_by(&self, project_id: &str) -> Vec<Machine> {
        self.all()
            .into_iter()
            .filter(|m| m.all_projects || m.project_ids.iter().any(|p| p == project_id))
            .collect()
    }

    pub fn any_for(&self, project_id: &str) -> bool {
        !self.usable_by(project_id).is_empty()
    }

    /// A draft with its name made typeable, or the reason it will not do.
    fn checked(
        draft: MachineDraft,
        others: &[Machine],
        own_id: Option<&str>,
    ) -> Result<MachineDraft, String> {
        let mut d = draft;
        d.name = machine_name_from(&d.name);
        if d.name.is_empty() {
            return Err("A machine needs a name with at least one letter or number.".into());
        }
        if others
            .iter()
            .any(|m| m.name == d.name && Some(m.id.as_str()) != own_id)
        {
            return Err(format!("There is already a machine called {}.", d.name));
        }
        d.host = d.host.trim().to_string();
        d.user = d.user.trim().to_string();
        if !is_machine_host(&d.host) {
            return Err("Where the machine is has to be a hostname, an address, or a Host from your ssh config.".into());
        }
        if !is_machine_user(&d.user) {
            return Err(
                "The name to sign in as can hold letters, numbers, dots, dashes and underscores."
                    .into(),
            );
        }
        if d.port == Some(0) {
            return Err("A port is a number from 1 to 65535.".into());
        }
        d.key_path = d
            .key_path
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty());
        match d.sign_in {
            SignIn::Key => {
                let Some(k) = &d.key_path else {
                    return Err(
                        "Signing in with a key needs the key's path on this computer.".into(),
                    );
                };
                if !from_home(k).is_file() {
                    return Err(format!("There is no key at {k}."));
                }
            }
            SignIn::Password if !cfg!(target_os = "macos") => {
                return Err(NO_PASSWORDS_HERE.into());
            }
            _ => {}
        }
        d.project_ids.sort();
        d.project_ids.dedup();
        Ok(d)
    }

    fn apply(m: &mut Machine, d: MachineDraft) {
        m.name = d.name;
        m.host = d.host;
        m.user = d.user;
        m.port = d.port;
        m.sign_in = d.sign_in;
        m.key_path = d.key_path;
        m.ask_first = d.ask_first;
        m.all_projects = d.all_projects;
        m.project_ids = d.project_ids;
    }

    pub fn create(
        &self,
        draft: MachineDraft,
        password: Option<String>,
    ) -> Result<MachineView, String> {
        let machine = self.update(|f| {
            let d = Self::checked(draft, &f.machines, None)?;
            let mut m = Machine {
                id: uuid::Uuid::new_v4().to_string(),
                created_at: now_ms(),
                ..Machine::default()
            };
            Self::apply(&mut m, d);
            f.machines.push(m.clone());
            Ok(m)
        })?;
        if let (SignIn::Password, Some(p)) = (machine.sign_in, password.filter(|p| !p.is_empty())) {
            // The machine is kept even when the Keychain refuses: the page shows it has no password.
            if keychain::save(&machine.id, &p).is_ok() {
                self.note_password(&machine.id, true);
            }
        }
        self.changed();
        Ok(self.view(machine))
    }

    pub fn update_machine(&self, id: &str, draft: MachineDraft) -> Result<MachineView, String> {
        let (before, after) = self.update(|f| {
            let d = Self::checked(draft, &f.machines, Some(id))?;
            let m = f
                .machines
                .iter_mut()
                .find(|m| m.id == id)
                .ok_or("That machine is no longer here.")?;
            let before = m.clone();
            Self::apply(m, d);
            Ok((before, m.clone()))
        })?;
        // A connection kept open was made the old way. The next command signs in the new way.
        hang_up(&self.ssh_bin, &before);
        self.changed();
        Ok(self.view(after))
    }

    /// Forgets a machine, its password and its commands.
    pub fn remove(&self, id: &str) -> Result<(), String> {
        let machine = self.update(|f| {
            let at = f
                .machines
                .iter()
                .position(|m| m.id == id)
                .ok_or("That machine is no longer here.")?;
            Ok(f.machines.remove(at))
        })?;
        // Gone before anything is answered, so a command that was held finds no machine.
        let waiting: Vec<String> = self
            .runs_lock()
            .iter()
            .filter(|r| r.machine_id == id && r.state == RunState::Waiting)
            .map(|r| r.id.clone())
            .collect();
        for run_id in waiting {
            let _ = self.answer(&run_id, false);
        }
        self.runs_lock()
            .retain(|r| r.machine_id != id || r.state == RunState::Waiting);
        self.save_runs();
        self.has_password
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id);
        hang_up(&self.ssh_bin, &machine);
        keychain::forget(id);
        self.changed();
        Ok(())
    }

    fn note_password(&self, id: &str, kept: bool) {
        self.has_password
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.to_string(), kept);
    }

    fn require(&self, id: &str) -> Result<Machine, String> {
        self.all()
            .into_iter()
            .find(|m| m.id == id)
            .ok_or_else(|| "That machine is no longer here.".to_string())
    }

    pub fn set_password(&self, id: &str, password: &str) -> Result<MachineView, String> {
        let m = self.require(id)?;
        if password.is_empty() {
            return Err("A password cannot be empty.".into());
        }
        keychain::save(id, password)?;
        self.note_password(id, true);
        hang_up(&self.ssh_bin, &m);
        self.changed();
        Ok(self.view(m))
    }

    pub fn forget_password(&self, id: &str) -> Result<MachineView, String> {
        let m = self.require(id)?;
        keychain::forget(id);
        // Asked, not assumed: `forget` does not say whether the Keychain let the entry go,
        // and the window shows "no password saved" from this answer.
        self.note_password(id, keychain::has(id));
        hang_up(&self.ssh_bin, &m);
        self.changed();
        Ok(self.view(m))
    }

    /// A machine's latest commands, newest first.
    pub fn runs(&self, machine_id: &str) -> Vec<MachineRun> {
        self.runs_lock()
            .iter()
            .rev()
            .filter(|r| r.machine_id == machine_id)
            .cloned()
            .collect()
    }

    /// The commands waiting for the user's yes, oldest first.
    pub fn waiting(&self) -> Vec<MachineRun> {
        self.runs_lock()
            .iter()
            .filter(|r| r.state == RunState::Waiting)
            .cloned()
            .collect()
    }

    fn insert_run(
        &self,
        m: &Machine,
        caller: Option<&Caller>,
        command: &str,
        state: RunState,
    ) -> MachineRun {
        let n = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let run = MachineRun {
            id: format!("run-{}-{n}", now_ms()),
            machine_id: m.id.clone(),
            machine_name: m.name.clone(),
            session_id: caller.map(|c| c.session_id.clone()),
            project_id: caller.map(|c| c.project_id.clone()),
            command: command.to_string(),
            state,
            exit_code: None,
            output: String::new(),
            started_at: now_ms(),
            ended_at: None,
        };
        let mut runs = self.runs_lock();
        runs.push_back(run.clone());
        // Only the latest of each machine's finished commands are kept.
        let mine = runs.iter().filter(|r| r.machine_id == m.id).count();
        if mine > RUNS_KEPT {
            if let Some(at) = runs.iter().position(|r| {
                r.machine_id == m.id && !matches!(r.state, RunState::Waiting | RunState::Running)
            }) {
                runs.remove(at);
            }
        }
        run
    }

    fn end_run(
        &self,
        id: &str,
        state: RunState,
        exit_code: Option<i32>,
        output: &str,
    ) -> Option<MachineRun> {
        let ended = {
            let mut runs = self.runs_lock();
            let r = runs.iter_mut().find(|r| r.id == id)?;
            r.state = state;
            r.exit_code = exit_code;
            r.output = the_end(
                output,
                OUTPUT_LOGGED_BYTES,
                "[only the end of the output was kept]",
            );
            r.ended_at = Some(now_ms());
            r.clone()
        };
        self.save_runs();
        self.changed();
        Some(ended)
    }

    fn send(&self, m: &Machine, run: &MachineRun, timeout: Duration) -> MachineRun {
        let (state, code, output) =
            match run_ssh(&self.ssh_bin, &self.askpass, m, &run.command, timeout) {
                SshResult::Ran { exit_code, output } => (RunState::Done, Some(exit_code), output),
                SshResult::Failed { why, output } => (
                    RunState::Failed,
                    None,
                    [why, output]
                        .into_iter()
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n\n"),
                ),
            };
        self.end_run(&run.id, state, code, &output)
            .unwrap_or_else(|| run.clone())
    }

    /// Signs in and asks the machine who it is. Run by the user, so it never asks first.
    pub fn check(&self, id: &str) -> Result<MachineRun, String> {
        let m = self.require(id)?;
        let run = self.insert_run(&m, None, CHECK_COMMAND, RunState::Running);
        self.changed();
        Ok(self.send(&m, &run, Duration::from_secs(CHECK_SECS)))
    }

    /// The user's yes or no to a command that is waiting.
    pub fn answer(&self, run_id: &str, allow: bool) -> Result<(), String> {
        let tx = self
            .asks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(run_id)
            .ok_or("That command is no longer waiting.")?;
        let _ = tx.try_send(allow);
        Ok(())
    }

    /// Runs a session's command on a machine its project may use, and returns once the
    /// command has ended, failed or been refused. `Err` is something the caller got wrong,
    /// worded for the agent.
    pub fn run_for(
        &self,
        caller: &Caller,
        machine: &str,
        command: &str,
        timeout_secs: Option<u64>,
    ) -> Result<MachineRun, String> {
        let command = command.trim();
        if command.is_empty() {
            return Err("There was no command to run.".into());
        }
        if command.chars().count() > COMMAND_MAX_LEN {
            return Err(format!("A command can be {COMMAND_MAX_LEN} characters at most. Put a longer one in a script on the machine and run that."));
        }
        // A machine the project is not on answers exactly as one that does not exist, so
        // its name tells the agent nothing.
        let missing = || {
            format!("You have no machine called \"{machine}\". list_machines shows the ones you may use.")
        };
        let wanted = machine_name_from(machine);
        let m = self
            .usable_by(&caller.project_id)
            .into_iter()
            .find(|m| m.name == wanted)
            .ok_or_else(missing)?;
        if m.sign_in == SignIn::Password && !self.password_kept(&m) {
            return Err(format!("{} signs in with a password and none has been saved for it. Ask the person to add it in Conduit's Settings, under Machines.", m.name));
        }
        let secs = timeout_secs.unwrap_or(RUN_SECS).clamp(1, RUN_MAX_SECS);

        if !m.ask_first {
            let run = self.insert_run(&m, Some(caller), command, RunState::Running);
            self.changed();
            return Ok(self.send(&m, &run, Duration::from_secs(secs)));
        }

        let run = self.insert_run(&m, Some(caller), command, RunState::Waiting);
        let (tx, rx) = sync_channel(1);
        self.asks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(run.id.clone(), tx);
        self.changed();
        let answer = match rx.recv_timeout(self.ask_wait) {
            Ok(allow) => Some(allow),
            Err(RecvTimeoutError::Timeout) | Err(RecvTimeoutError::Disconnected) => None,
        };
        self.asks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&run.id);

        // Read again: it may have been removed, changed, or taken from this project while
        // the command waited. Anything but a clear yes for the same machine sends nothing.
        let still = self
            .usable_by(&caller.project_id)
            .into_iter()
            .find(|now| now.id == m.id);
        let refusal = match (answer, &still) {
            (_, None) => Some(format!("{} was removed before the command ran.", m.name)),
            (Some(true), Some(_)) => None,
            (Some(false), _) => Some("The person said no to this command.".to_string()),
            (None, _) => Some(format!(
                "Nobody answered within {} minutes, so it was not run.",
                (self.ask_wait.as_secs() / 60).max(1)
            )),
        };
        if let Some(why) = refusal {
            return Ok(self
                .end_run(&run.id, RunState::Refused, None, &why)
                .unwrap_or(run));
        }
        let m = still.unwrap_or(m);
        if let Some(r) = self.runs_lock().iter_mut().find(|r| r.id == run.id) {
            r.state = RunState::Running;
        }
        self.changed();
        Ok(self.send(&m, &run, Duration::from_secs(secs)))
    }

    /// Quit, or an update about to replace the app: nothing waits, no connection is kept.
    pub fn shut_down(&self) {
        let ids: Vec<String> = self
            .asks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .keys()
            .cloned()
            .collect();
        for id in ids {
            let _ = self.answer(&id, false);
        }
        for m in self.all() {
            hang_up(&self.ssh_bin, &m);
        }
    }
}

// ---- The tailnet ----

/// A computer on the tailnet, as Tailscale on this one lists it.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TailnetNode {
    pub name: String,
    /// Its full name, which works from here wherever the user is.
    pub dns_name: String,
    pub address: String,
    pub os: String,
    pub online: bool,
    /// It runs Tailscale SSH, which signs you in by who you are on the tailnet.
    pub tailscale_ssh: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Tailnet {
    Ready {
        nodes: Vec<TailnetNode>,
    },
    /// Tailscale is not installed here.
    Missing,
    /// Installed and not connected.
    Stopped,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawNode {
    #[serde(rename = "HostName")]
    host_name: String,
    #[serde(rename = "DNSName")]
    dns_name: String,
    #[serde(rename = "TailscaleIPs")]
    ips: Vec<String>,
    #[serde(rename = "OS")]
    os: String,
    #[serde(rename = "Online")]
    online: bool,
    #[serde(rename = "sshHostKeys")]
    ssh_host_keys: Vec<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawStatus {
    #[serde(rename = "BackendState")]
    backend_state: String,
    #[serde(rename = "Peer")]
    peers: Option<HashMap<String, RawNode>>,
}

/// Pure: `tailscale status --json` as the picker's list. Every field is optional.
pub fn parse_tailnet(json: &str) -> Tailnet {
    let Ok(raw) = serde_json::from_str::<RawStatus>(json) else {
        return Tailnet::Stopped;
    };
    if raw.backend_state != "Running" {
        return Tailnet::Stopped;
    }
    let mut nodes: Vec<TailnetNode> = raw
        .peers
        .unwrap_or_default()
        .into_values()
        .map(|p| TailnetNode {
            address: p.ips.into_iter().next().unwrap_or_default(),
            name: p.host_name,
            dns_name: p.dns_name.trim_end_matches('.').to_string(),
            os: p.os,
            online: p.online,
            tailscale_ssh: !p.ssh_host_keys.is_empty(),
        })
        .filter(|n| !n.dns_name.is_empty() || !n.address.is_empty())
        .collect();
    nodes.sort_by(|a, b| a.name.cmp(&b.name).then(a.dns_name.cmp(&b.dns_name)));
    Tailnet::Ready { nodes }
}

pub fn tailnet() -> Tailnet {
    match crate::tailscale::status_json() {
        None => Tailnet::Missing,
        Some(Err(_)) => Tailnet::Stopped,
        Some(Ok(json)) => parse_tailnet(&json),
    }
}

/// Whether the tailnet says a machine's host is reachable. `None` for one not on it.
pub fn online_on_tailnet(net: &Tailnet, host: &str) -> Option<bool> {
    let Tailnet::Ready { nodes } = net else {
        return None;
    };
    let h = host.to_ascii_lowercase();
    nodes
        .iter()
        .find(|n| {
            n.dns_name.eq_ignore_ascii_case(&h)
                || n.address == h
                || n.name.eq_ignore_ascii_case(&h)
                || n.dns_name
                    .split('.')
                    .next()
                    .is_some_and(|short| short.eq_ignore_ascii_case(&h))
        })
        .map(|n| n.online)
}

// ---- Commands ----

type MachinesState<'a> = tauri::State<'a, Arc<Machines>>;

#[tauri::command(async)]
pub fn machines_list(machines: MachinesState) -> Vec<MachineView> {
    machines.list()
}

#[tauri::command(async)]
pub fn machines_waiting(machines: MachinesState) -> Vec<MachineRun> {
    machines.waiting()
}

#[tauri::command(async)]
pub fn machines_tailnet() -> Tailnet {
    tailnet()
}

#[tauri::command(async)]
pub fn machine_create(
    machines: MachinesState,
    draft: MachineDraft,
    password: Option<String>,
) -> Result<MachineView, String> {
    machines.create(draft, password)
}

#[tauri::command(async)]
pub fn machine_update(
    machines: MachinesState,
    id: String,
    draft: MachineDraft,
) -> Result<MachineView, String> {
    machines.update_machine(&id, draft)
}

#[tauri::command(async)]
pub fn machine_remove(machines: MachinesState, id: String) -> Result<(), String> {
    machines.remove(&id)
}

#[tauri::command(async)]
pub fn machine_set_password(
    machines: MachinesState,
    id: String,
    password: String,
) -> Result<MachineView, String> {
    machines.set_password(&id, &password)
}

#[tauri::command(async)]
pub fn machine_forget_password(machines: MachinesState, id: String) -> Result<MachineView, String> {
    machines.forget_password(&id)
}

#[tauri::command(async)]
pub fn machine_check(machines: MachinesState, id: String) -> Result<MachineRun, String> {
    machines.check(&id)
}

#[tauri::command(async)]
pub fn machine_runs(machines: MachinesState, id: String) -> Vec<MachineRun> {
    machines.runs(&id)
}

#[tauri::command(async)]
pub fn machine_answer(machines: MachinesState, run_id: String, allow: bool) -> Result<(), String> {
    machines.answer(&run_id, allow)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn machine(name: &str) -> Machine {
        Machine {
            id: format!("id-{name}"),
            name: name.into(),
            host: "box.example".into(),
            ..Machine::default()
        }
    }

    fn draft(name: &str, projects: &[&str]) -> MachineDraft {
        MachineDraft {
            name: name.into(),
            host: "box.example".into(),
            project_ids: projects.iter().map(|p| p.to_string()).collect(),
            ..MachineDraft::default()
        }
    }

    #[test]
    fn a_machine_for_every_project_reaches_one_it_never_named() {
        let dir =
            std::env::temp_dir().join(format!("conduit-machines-all-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let machines = Machines::load_with(&dir, "ssh".into(), Duration::from_secs(1));
        machines.create(draft("picked", &["p1"]), None).unwrap();
        let mut open = draft("open", &[]);
        open.all_projects = true;
        machines.create(open, None).unwrap();

        let names = |project: &str| -> Vec<String> {
            machines
                .usable_by(project)
                .into_iter()
                .map(|m| m.name)
                .collect()
        };
        let mut for_p1 = names("p1");
        for_p1.sort();
        assert_eq!(for_p1, ["open", "picked"]);
        assert_eq!(names("made-later"), ["open"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_written_before_all_projects_keeps_its_list() {
        let old = r#"{"id":"m1","name":"box","host":"h","projectIds":["p1"]}"#;
        let m: Machine = serde_json::from_str(old).unwrap();
        assert!(!m.all_projects);
        assert_eq!(m.project_ids, ["p1"]);
    }

    #[test]
    fn names_become_typeable() {
        assert_eq!(machine_name_from("My Workshop Mac"), "my-workshop-mac");
        assert_eq!(machine_name_from("  --db_01!! "), "db-01");
        assert_eq!(machine_name_from("!!!"), "");
        assert!(machine_name_from(&"a ".repeat(60)).len() <= NAME_MAX_LEN);
        assert!(!machine_name_from(&"a ".repeat(60)).ends_with('-'));
    }

    #[test]
    fn a_host_or_user_can_never_be_an_ssh_option() {
        assert!(is_machine_host("arlo-workshop.tail1234.ts.net"));
        assert!(is_machine_host("10.0.4.12"));
        assert!(is_machine_host("fd7a:115c::1"));
        for bad in ["", "-oProxyCommand=x", "a b", "a;b", "host/x", ".x", "a@b"] {
            assert!(!is_machine_host(bad), "{bad}");
        }
        assert!(is_machine_user(""));
        assert!(is_machine_user("deploy_1"));
        for bad in ["-l", "a b", "root@x", "a;b"] {
            assert!(!is_machine_user(bad), "{bad}");
        }
    }

    #[test]
    fn the_command_is_one_argument_after_the_host() {
        let mut m = machine("w");
        m.user = "deploy".into();
        m.port = Some(2222);
        let a = ssh_arguments(&m, "echo hi; rm -rf /", Some("/c/%C"));
        let n = a.len();
        assert_eq!(&a[n - 3..], ["--", "box.example", "echo hi; rm -rf /"]);
        assert!(a.windows(2).any(|w| w == ["-p", "2222"]));
        assert!(a.windows(2).any(|w| w == ["-l", "deploy"]));
        assert!(a.contains(&"BatchMode=yes".to_string()));
        assert!(a.contains(&"StrictHostKeyChecking=accept-new".to_string()));
        assert!(a.contains(&"ControlPath=/c/%C".to_string()));
    }

    #[test]
    fn each_sign_in_gets_its_own_options() {
        let mut m = machine("w");
        m.sign_in = SignIn::Key;
        m.key_path = Some("/keys/k".into());
        let a = ssh_arguments(&m, "x", None);
        assert!(a.contains(&"IdentitiesOnly=yes".to_string()));
        assert!(a.windows(2).any(|w| w == ["-i", "/keys/k"]));
        assert!(!a.iter().any(|s| s.starts_with("ControlMaster")));

        m.sign_in = SignIn::Password;
        let a = ssh_arguments(&m, "x", None);
        assert!(a.contains(&"PubkeyAuthentication=no".to_string()));
        assert!(!a.contains(&"BatchMode=yes".to_string()));
        assert!(!a.contains(&"-i".to_string()));
    }

    #[test]
    fn the_askpass_script_answers_only_a_password_question() {
        let s = askpass_script();
        assert!(s.contains("*assword*) ;;"));
        assert!(s.contains("*) exit 1 ;;"));
        assert!(s.contains(KEYCHAIN_SERVICE));
    }

    #[test]
    fn hmac_matches_rfc_4231() {
        // Test case 2.
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            to_hex(&mac),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        // Test case 6: a key longer than the block is hashed first.
        let mac = hmac_sha256(
            &[0xaa; 131],
            b"Test Using Larger Than Block-Size Key - Hash Key First",
        );
        assert_eq!(
            to_hex(&mac),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );
        assert!(same_key("abc", "abc"));
        assert!(!same_key("abc", "abd"));
        assert!(!same_key("abc", "ab"));
    }

    #[test]
    fn only_tailscales_own_page_on_a_whole_line_is_an_approval_page() {
        let url = "https://login.tailscale.com/a/1234abcd";
        assert_eq!(
            approval_page(&format!(
                "# Tailscale SSH requires an additional check.\n# To authenticate, visit: {url}\n"
            )),
            Some(url.to_string())
        );
        // Half a line that arrived first is never taken for the page.
        assert_eq!(
            approval_page(&format!("# To authenticate, visit: {url}")),
            None
        );
        assert_eq!(
            approval_page("# To authenticate, visit: https://evil.example/x\n"),
            None
        );
        assert_eq!(approval_page("welcome\n"), None);
        assert_eq!(
            strip_approval_lines(&format!("# To authenticate, visit: {url}\nhello\n# Authentication checked with Tailscale SSH.")),
            "hello"
        );
    }

    #[test]
    fn why_not_names_what_to_do() {
        assert_eq!(
            why_not("deploy@x: Permission denied (publickey)."),
            "The machine refused the sign-in."
        );
        assert!(why_not("Host key verification failed.").contains("host key"));
        assert!(why_not("ssh: Could not resolve hostname nope").contains("No machine answers"));
        assert!(why_not("connect to host x port 22: Connection refused").contains("not taking SSH"));
        assert_eq!(why_not("???"), "The connection could not be made.");
    }

    #[test]
    fn the_tail_keeps_the_end_and_says_so() {
        let mut t = Tail::new(8);
        t.add(b"hello ");
        assert_eq!(t.text(), "hello");
        t.add(b"wide world");
        assert_eq!(t.text(), "[the start of the output was dropped]\nde world");
        assert_eq!(the_end("abcdef", 10, "n"), "abcdef");
        assert_eq!(the_end("abcdef", 3, "n"), "n\ndef");
        // Never cut inside a character.
        assert_eq!(the_end("aé", 1, "n"), "n\n");
    }

    #[test]
    fn an_unknown_sign_in_reads_as_own_and_never_breaks_the_file() {
        let f: FileV1 = serde_json::from_str(
            r#"{"version":1,"machines":[{"id":"1","name":"a","host":"h","signIn":"hologram"}]}"#,
        )
        .unwrap();
        assert_eq!(f.machines[0].sign_in, SignIn::Own);
        let json = serde_json::to_string(&Machine {
            sign_in: SignIn::Password,
            ..machine("a")
        })
        .unwrap();
        assert!(json.contains(r#""signIn":"password""#), "{json}");
        let back: Machine = serde_json::from_str(&json).unwrap();
        assert_eq!(back.sign_in, SignIn::Password);
    }

    #[test]
    fn machines_survive_a_reload_and_an_unparseable_file_is_set_aside() {
        let dir = tempdir("reload");
        let ms = Machines::load(&dir);
        let made = ms.create(draft("Workshop", &["p1"]), None).unwrap();
        assert_eq!(made.machine.name, "workshop");
        assert!(ms
            .create(draft("workshop", &[]), None)
            .unwrap_err()
            .contains("already"));
        assert!(ms
            .create(
                MachineDraft {
                    host: "-oX".into(),
                    ..draft("b", &[])
                },
                None
            )
            .is_err());

        let again = Machines::load(&dir);
        assert_eq!(again.all().len(), 1);
        assert_eq!(again.session_key("s"), ms.session_key("s"));
        assert_ne!(again.session_key("s"), again.session_key("t"));

        fs::write(dir.join("machines.json"), "{nope").unwrap();
        let broken = Machines::load(&dir);
        assert!(broken.all().is_empty());
        assert!(fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().contains(".bak.")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_project_sees_only_the_machines_it_was_given() {
        let dir = tempdir("access");
        let ms = Machines::load(&dir);
        ms.create(draft("a", &["p1"]), None).unwrap();
        ms.create(draft("b", &["p2"]), None).unwrap();
        ms.create(draft("c", &[]), None).unwrap();
        assert_eq!(
            ms.usable_by("p1")
                .iter()
                .map(|m| m.name.as_str())
                .collect::<Vec<_>>(),
            ["a"]
        );
        assert!(!ms.any_for("p3"));
        let caller = Caller {
            session_id: "s".into(),
            project_id: "p1".into(),
        };
        // One it was not given answers exactly as one that does not exist.
        let not_given = ms.run_for(&caller, "b", "true", None).unwrap_err();
        let not_there = ms.run_for(&caller, "zzz", "true", None).unwrap_err();
        assert_eq!(not_given.replace("\"b\"", "\"zzz\""), not_there);
        assert!(ms.run_for(&caller, "a", "  ", None).is_err());
        assert!(ms
            .run_for(&caller, "a", &"x".repeat(COMMAND_MAX_LEN + 1), None)
            .is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_private_or_unknown_session_is_no_caller() {
        let projects: Vec<crate::store::Project> = serde_json::from_value(serde_json::json!([
            { "id": "p1", "name": "p", "path": "/p", "sessions": [
                { "id": "open", "name": "a" },
                { "id": "silo", "name": "b", "silo": true },
                { "id": "local", "name": "c", "localOnly": true },
                { "id": "iso", "name": "d", "isolated": true }
            ]}
        ]))
        .unwrap();
        assert_eq!(
            caller_for(&projects, "open"),
            Some(Caller {
                session_id: "open".into(),
                project_id: "p1".into()
            })
        );
        assert_eq!(caller_for(&projects, "silo"), None);
        assert_eq!(caller_for(&projects, "local"), None);
        assert_eq!(caller_for(&projects, "nobody"), None);
        assert_eq!(caller_for(&projects, "iso"), None, "isolated: no machines");
    }

    #[test]
    fn the_tailnet_list_reads_what_tailscale_prints() {
        let json = r#"{"BackendState":"Running","Peer":{
            "k1":{"HostName":"workshop","DNSName":"workshop.tail1.ts.net.","TailscaleIPs":["100.64.0.2"],"OS":"linux","Online":true,"sshHostKeys":["ssh-ed25519 AAAA"]},
            "k2":{"HostName":"phone","DNSName":"phone.tail1.ts.net.","TailscaleIPs":["100.64.0.3"],"OS":"iOS","Online":false}}}"#;
        let net = parse_tailnet(json);
        let Tailnet::Ready { nodes } = &net else {
            panic!("not ready")
        };
        assert_eq!(nodes.len(), 2);
        assert_eq!(nodes[1].dns_name, "workshop.tail1.ts.net");
        assert!(nodes[1].tailscale_ssh && !nodes[0].tailscale_ssh);
        assert_eq!(online_on_tailnet(&net, "workshop"), Some(true));
        assert_eq!(online_on_tailnet(&net, "100.64.0.3"), Some(false));
        assert_eq!(online_on_tailnet(&net, "elsewhere.example"), None);
        assert_eq!(
            parse_tailnet(r#"{"BackendState":"Stopped"}"#),
            Tailnet::Stopped
        );
    }

    fn tempdir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "conduit-machines-{tag}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    mod with_a_stand_in_ssh {
        use super::*;
        use std::os::unix::fs::PermissionsExt;

        /// These fork while other tests in this binary fork too; one at a time (see
        /// `tests/cli_jobs.rs` for what the race looks like).
        static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

        /// A stand-in `ssh` that runs its LAST argument (the command) in a local shell. A
        /// hang-up (`-O exit`) does nothing, as with no connection kept open.
        fn fake_ssh(dir: &Path, body: &str) -> PathBuf {
            let path = dir.join("fake-ssh");
            fs::write(&path, format!("#!/bin/sh\ncase \"$*\" in *\"-O exit\"*) exit 0 ;; esac\nfor last; do :; done\n{body}\n")).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            path
        }

        fn setup(tag: &str, body: &str, ask_wait: Duration) -> (PathBuf, Machines, Caller) {
            let dir = tempdir(tag);
            let ssh = fake_ssh(&dir, body);
            let ms = Machines::load_with(&dir, ssh, ask_wait);
            let caller = Caller {
                session_id: "s1".into(),
                project_id: "p1".into(),
            };
            (dir, ms, caller)
        }

        #[test]
        fn a_command_runs_and_is_written_down() {
            let _g = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            let (dir, ms, caller) =
                setup("run", r#"exec /bin/sh -c "$last""#, Duration::from_secs(1));
            let m = ms.create(draft("box", &["p1"]), None).unwrap().machine;

            let run = ms
                .run_for(&caller, "Box", "echo out; echo err >&2; exit 3", None)
                .unwrap();
            assert_eq!(run.state, RunState::Done);
            assert_eq!(run.exit_code, Some(3));
            assert!(
                run.output.contains("out") && run.output.contains("err"),
                "{}",
                run.output
            );
            assert_eq!(run.session_id.as_deref(), Some("s1"));

            let logged =
                Machines::load_with(&dir, PathBuf::from("ssh"), Duration::from_secs(1)).runs(&m.id);
            assert_eq!(logged.len(), 1);
            assert_eq!(logged[0].command, "echo out; echo err >&2; exit 3");
            let _ = fs::remove_dir_all(&dir);
        }

        #[test]
        fn ssh_failing_to_connect_is_a_failure_with_a_reason() {
            let _g = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            let (dir, ms, caller) = setup(
                "fail",
                "echo 'x: Permission denied (publickey).' >&2; exit 255",
                Duration::from_secs(1),
            );
            ms.create(draft("box", &["p1"]), None).unwrap();
            let run = ms.run_for(&caller, "box", "true", None).unwrap();
            assert_eq!(run.state, RunState::Failed);
            assert_eq!(run.exit_code, None);
            assert!(
                run.output.starts_with("The machine refused the sign-in."),
                "{}",
                run.output
            );
            let _ = fs::remove_dir_all(&dir);
        }

        #[test]
        fn a_command_out_of_time_is_cut_off() {
            let _g = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            let (dir, ms, caller) = setup("slow", "exec sleep 30", Duration::from_secs(1));
            ms.create(draft("box", &["p1"]), None).unwrap();
            let started = Instant::now();
            let run = ms.run_for(&caller, "box", "true", Some(1)).unwrap();
            assert!(started.elapsed() < Duration::from_secs(10));
            assert_eq!(run.state, RunState::Failed);
            assert!(run.output.contains("cut off"), "{}", run.output);
            let _ = fs::remove_dir_all(&dir);
        }

        #[test]
        fn a_machine_that_asks_first_sends_nothing_without_a_yes() {
            let _g = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            let (dir, ms, caller) = setup(
                "ask",
                r#"touch "$0.ran"; exec /bin/sh -c "$last""#,
                Duration::from_millis(300),
            );
            let ms = Arc::new(ms);
            let marker = dir.join("fake-ssh.ran");
            ms.create(
                MachineDraft {
                    ask_first: true,
                    ..draft("box", &["p1"])
                },
                None,
            )
            .unwrap();

            // Nobody answers.
            let run = ms.run_for(&caller, "box", "echo hi", None).unwrap();
            assert_eq!(run.state, RunState::Refused);
            assert!(run.output.contains("Nobody answered"));
            assert!(!marker.exists());

            // The user says no, then yes.
            for (allow, state) in [(false, RunState::Refused), (true, RunState::Done)] {
                let (ms2, caller2) = (ms.clone(), caller.clone());
                let waiter = std::thread::spawn(move || {
                    ms2.run_for(&caller2, "box", "echo hi", None).unwrap()
                });
                let id = loop {
                    if let Some(r) = ms.waiting().first() {
                        break r.id.clone();
                    }
                    std::thread::sleep(Duration::from_millis(5));
                };
                ms.answer(&id, allow).unwrap();
                let run = waiter.join().unwrap();
                assert_eq!(run.state, state);
                assert_eq!(marker.exists(), allow);
                assert!(ms.answer(&id, true).is_err(), "answered once only");
            }
            let _ = fs::remove_dir_all(&dir);
        }

        #[test]
        fn a_machine_taken_away_while_a_command_waits_sends_nothing() {
            let _g = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            let (dir, ms, caller) = setup("gone", r#"touch "$0.ran""#, Duration::from_secs(5));
            let ms = Arc::new(ms);
            let m = ms
                .create(
                    MachineDraft {
                        ask_first: true,
                        ..draft("box", &["p1"])
                    },
                    None,
                )
                .unwrap()
                .machine;
            let (ms2, caller2) = (ms.clone(), caller.clone());
            let waiter =
                std::thread::spawn(move || ms2.run_for(&caller2, "box", "echo hi", None).unwrap());
            while ms.waiting().is_empty() {
                std::thread::sleep(Duration::from_millis(5));
            }
            ms.remove(&m.id).unwrap();
            let run = waiter.join().unwrap();
            assert_eq!(run.state, RunState::Refused);
            assert!(!dir.join("fake-ssh.ran").exists());
            let _ = fs::remove_dir_all(&dir);
        }
    }
}
