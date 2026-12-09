//! What the welcome's "Getting this computer ready" step found: which of the programs
//! Conduit runs on are installed, and whether Claude Code has a login.
//!
//! Facts only. What to say about each, and how to put right what is missing, is worded in
//! `src/welcome/setupRows.ts`. Every probe looks and changes nothing, and is read afresh on
//! every call: the person asking has usually just installed something in a terminal and
//! come back to see whether it took.
//!
//! Two rules:
//!
//! - **Looking never reads a secret.** The sign-in probe asks the Keychain whether an entry
//!   EXISTS (`find-generic-password` without `-w`), which reads nothing and raises no
//!   prompt. The plan-usage path reads the token, and only on explicit user action.
//! - **Each probe has its own deadline, and a child that overruns it is killed.** A slow
//!   `claude --version` (a cold nvm shell) costs that row, never the page, and leaves no
//!   shell behind: the page rechecks every time the window regains focus.

use std::sync::mpsc;
use std::time::Duration;

use crate::agent::{self, AgentId};
use crate::tmux;

/// How long one probe may take before its row reads "not found".
const PROBE_DEADLINE: Duration = Duration::from_secs(4);

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolFact {
    pub installed: bool,
    /// What it says its version is. None when missing, or when it would not say.
    pub version: Option<String>,
}

#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum SignIn {
    ApiKey,
    /// A login exists on this computer. Conduit can look for it but cannot test it: one
    /// that has expired still reads as found.
    Found,
    NotFound,
}

#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeFact {
    pub installed: bool,
    pub version: Option<String>,
    pub sign_in: SignIn,
}

#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OtherAgent {
    pub id: AgentId,
    pub label: String,
}

#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SetupFacts {
    pub claude: ClaudeFact,
    /// None on Windows, where Conduit keeps the non-persistent path and asks for no tmux.
    pub tmux: Option<ToolFact>,
    pub git: ToolFact,
    /// Some only on Linux: every hook posts through curl, and a stock Ubuntu desktop has none.
    pub curl: Option<bool>,
    /// Installed agents other than Claude.
    pub other_agents: Vec<OtherAgent>,
    /// The line that installs tmux here, when there is a sensible one.
    pub tmux_install: Option<String>,
    pub git_install: Option<String>,
    pub platform: &'static str,
    /// What the in-app browser needs: Chrome, and the driver Conduit installs on request.
    pub browser: crate::browser_lib::BrowserFact,
}

/// The first dotted number in a `--version` line: `tmux 3.5a`, `git version 2.50.1 (Apple
/// Git-155)`, `2.1.312 (Claude Code)`. None when there is none, which is not an error: the
/// tool is still installed.
pub fn parse_version(stdout: &str) -> Option<String> {
    let bytes = stdout.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric()) {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i + 1 < bytes.len() && bytes[i] == b'.' && bytes[i + 1].is_ascii_digit() {
                while i < bytes.len()
                    && (bytes[i].is_ascii_alphanumeric() || matches!(bytes[i], b'.' | b'-' | b'_'))
                {
                    i += 1;
                }
                let found = stdout[start..i].trim_end_matches(['.', '-', '_']);
                return Some(found.to_string());
            }
        } else {
            i += 1;
        }
    }
    None
}

/// How Claude Code will sign in. A key in the environment is what it uses when both exist.
pub fn sign_in(api_key_set: bool, credentials_file: bool, keychain_entry: bool) -> SignIn {
    if api_key_set {
        SignIn::ApiKey
    } else if credentials_file || keychain_entry {
        SignIn::Found
    } else {
        SignIn::NotFound
    }
}

/// The line that installs Git on `platform`, or None when there is nothing sensible to
/// paste (Windows, where it is a download; a Linux with no package manager we recognize).
/// Linux walks the same managers, in the same order, as `tmux::install_hint`.
pub fn git_install_hint(platform: &str, has: impl Fn(&str) -> bool) -> Option<String> {
    match platform {
        "macos" => Some("xcode-select --install".to_string()),
        "linux" => [
            (
                "apt-get",
                "sudo apt-get update && sudo apt-get install -y git",
            ),
            ("dnf", "sudo dnf install -y git"),
            ("pacman", "sudo pacman -S --noconfirm git"),
            ("zypper", "sudo zypper install -y git"),
            ("apk", "sudo apk add git"),
        ]
        .into_iter()
        .find(|(mgr, _)| has(mgr))
        .map(|(_, cmd)| cmd.to_string()),
        _ => None,
    }
}

/// Run `f` on its own thread and give up waiting after `limit`. A probe that overruns is
/// left to finish by itself (its child exits, the thread ends); only the wait is bounded.
pub fn with_deadline<T: Send + 'static>(
    limit: Duration,
    f: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f());
    });
    rx.recv_timeout(limit).ok()
}

fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

/// Run `cmd` and give back its stdout, or None when it fails, exits non-zero, or is still
/// running at `limit`. A child that overruns is KILLED and reaped: this is called again
/// every time the window regains focus, and a hung login shell left behind on each call
/// would pile up without bound.
///
/// stdout is read after exit. Every probe here prints a line or two, far under a pipe's
/// buffer, so the child never blocks on a reader that is not there yet.
pub fn run_bounded(mut cmd: std::process::Command, limit: Duration) -> Option<String> {
    use std::io::Read;
    use std::process::Stdio;

    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = std::time::Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    if !status.success() {
        return None;
    }
    let mut out = String::new();
    child.stdout.take()?.read_to_string(&mut out).ok()?;
    Some(out)
}

/// A command that has to find an AGENT binary, built the way a session would find it: the
/// login shell plus the fallback folders on POSIX, cmd.exe on Windows.
fn agent_command(cmd: &str) -> std::process::Command {
    use crate::agent::UserPath;
    use crate::NoWindow;
    #[cfg(windows)]
    let mut command = {
        let shell = std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_string());
        let mut command = std::process::Command::new(shell);
        command.args(["/C", cmd]);
        command
    };
    #[cfg(not(windows))]
    let mut command = {
        let cmd = format!("{}{cmd}", agent::posix_path_fallback());
        let mut command = std::process::Command::new(crate::pty::login_shell());
        command.args(["-i", "-l", "-c", &cmd]);
        command
    };
    command
        .env_remove("npm_config_prefix")
        .user_path()
        .no_window();
    command
}

/// A plain program on Conduit's own PATH (git, tmux by absolute path, xcode-select).
fn tool_command(program: &std::ffi::OsStr, arg: &str) -> std::process::Command {
    use crate::NoWindow;
    let mut command = std::process::Command::new(program);
    command.arg(arg).no_window();
    command
}

fn on_path(bin: &str) -> bool {
    tmux::find_in_path(bin, std::env::var("PATH").ok().as_deref()).is_some()
}

/// True when running `git` would not run Git at all. On a Mac without Apple's developer
/// tools, `/usr/bin/git` is a stub that raises the system's "install the command line
/// developer tools" dialog. A check that looks and changes nothing must not raise it,
/// least of all again every time that dialog is dismissed and the window regains focus.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn apple_git_stub(git: Option<&std::path::Path>, developer_tools: bool) -> bool {
    git == Some(std::path::Path::new("/usr/bin/git")) && !developer_tools
}

/// `git --version`, or None when Git is missing (or is Apple's stub; see `apple_git_stub`).
fn git_version_line() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let git = tmux::find_in_path("git", std::env::var("PATH").ok().as_deref());
        let developer_tools = run_bounded(
            tool_command(std::ffi::OsStr::new("/usr/bin/xcode-select"), "-p"),
            PROBE_DEADLINE,
        )
        .is_some();
        if apple_git_stub(git.as_deref(), developer_tools) {
            return None;
        }
    }
    run_bounded(
        tool_command(std::ffi::OsStr::new("git"), "--version"),
        PROBE_DEADLINE,
    )
}

/// Whether the macOS Keychain holds Claude Code's login. Existence only: no `-w`, so
/// nothing is read and no prompt is raised. stdout (the entry's attributes, never its
/// secret) is discarded unread.
fn keychain_has_claude_login() -> bool {
    #[cfg(target_os = "macos")]
    {
        let mut command = std::process::Command::new("/usr/bin/security");
        command.args(["find-generic-password", "-s", "Claude Code-credentials"]);
        run_bounded(command, PROBE_DEADLINE).is_some()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Set while an agents probe that overran its deadline is still running somewhere.
/// `detect_agents` owns its own children, so it cannot be killed from here; it is not
/// started a second time on top of itself instead.
static AGENTS_PROBE_RUNNING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

fn detect_agents_once() -> Option<Vec<agent::AgentInfo>> {
    use std::sync::atomic::Ordering;
    if AGENTS_PROBE_RUNNING.swap(true, Ordering::SeqCst) {
        return None;
    }
    with_deadline(PROBE_DEADLINE, || {
        let found = agent::detect_agents();
        AGENTS_PROBE_RUNNING.store(false, Ordering::SeqCst);
        found
    })
}

/// A probe that gave no answer is logged by name, never with what it was looking at.
fn named<T>(name: &str, got: Option<T>) -> Option<T> {
    if got.is_none() {
        crate::diag::warn_once(
            &format!("setup_facts:{name}"),
            "setup_facts",
            format!("{name} probe gave no answer"),
        );
    }
    got
}

pub fn read() -> SetupFacts {
    // Started together, collected in turn: the page waits for the slowest, never the sum.
    let agents = std::thread::spawn(detect_agents_once);
    let claude_version =
        std::thread::spawn(|| run_bounded(agent_command("claude --version"), PROBE_DEADLINE));
    let git = std::thread::spawn(git_version_line);
    let keychain = std::thread::spawn(keychain_has_claude_login);
    #[cfg(not(windows))]
    let tmux_fact = std::thread::spawn(|| {
        tmux::find_tmux().map(|path| ToolFact {
            installed: true,
            version: run_bounded(tool_command(path.as_os_str(), "-V"), PROBE_DEADLINE)
                .and_then(|s| parse_version(&s)),
        })
    });

    let agents = named("agents", agents.join().ok().flatten()).unwrap_or_default();
    let claude_version = claude_version.join().ok().flatten();
    // Either probe is proof: when the agents scan gave no answer, a `claude` that printed
    // its version is still installed.
    let claude_found =
        claude_version.is_some() || agents.iter().any(|a| a.id == AgentId::Claude && a.found);
    let git = git.join().ok().flatten();
    let keychain = keychain.join().unwrap_or(false);

    let api_key = std::env::var("ANTHROPIC_API_KEY").is_ok_and(|v| !v.trim().is_empty());
    let credentials_file = dirs::home_dir()
        .map(|home| home.join(".claude").join(".credentials.json").is_file())
        .unwrap_or(false);

    #[cfg(not(windows))]
    let tmux = Some(tmux_fact.join().ok().flatten().unwrap_or(ToolFact {
        installed: false,
        version: None,
    }));
    #[cfg(windows)]
    let tmux = None;

    SetupFacts {
        claude: ClaudeFact {
            installed: claude_found,
            version: claude_version.as_deref().and_then(parse_version),
            sign_in: sign_in(api_key, credentials_file, keychain),
        },
        tmux,
        git: ToolFact {
            installed: git.is_some(),
            version: git.as_deref().and_then(parse_version),
        },
        curl: cfg!(target_os = "linux").then(|| on_path("curl")),
        other_agents: agents
            .iter()
            .filter(|a| a.found && a.id != AgentId::Claude)
            .map(|a| OtherAgent {
                id: a.id,
                label: a.label.clone(),
            })
            .collect(),
        tmux_install: tmux::install_hint_here().map(|hint| hint.command),
        git_install: git_install_hint(platform(), on_path),
        platform: platform(),
        browser: crate::browser_lib::fact(&crate::store::data_dir()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread::sleep;
    use std::time::Instant;

    #[test]
    fn version_is_the_first_dotted_number() {
        assert_eq!(parse_version("tmux 3.5a\n"), Some("3.5a".into()));
        assert_eq!(
            parse_version("git version 2.50.1 (Apple Git-155)"),
            Some("2.50.1".into())
        );
        assert_eq!(
            parse_version("2.1.312 (Claude Code)"),
            Some("2.1.312".into())
        );
    }

    #[test]
    fn an_unreadable_version_is_none_not_an_error() {
        assert_eq!(parse_version("next-3"), None);
        assert_eq!(parse_version(""), None);
        assert_eq!(parse_version("tmux master"), None);
    }

    #[test]
    fn a_version_does_not_swallow_the_sentence_after_it() {
        assert_eq!(parse_version("codex 0.44.0."), Some("0.44.0".into()));
    }

    #[test]
    fn an_api_key_outranks_a_login() {
        assert_eq!(sign_in(true, true, true), SignIn::ApiKey);
    }

    #[test]
    fn either_login_store_counts() {
        assert_eq!(sign_in(false, true, false), SignIn::Found);
        assert_eq!(sign_in(false, false, true), SignIn::Found);
        assert_eq!(sign_in(false, false, false), SignIn::NotFound);
    }

    #[test]
    fn git_hint_per_platform() {
        assert_eq!(
            git_install_hint("macos", |_| false).as_deref(),
            Some("xcode-select --install")
        );
        assert_eq!(
            git_install_hint("linux", |b| b == "dnf").as_deref(),
            Some("sudo dnf install -y git")
        );
        assert_eq!(git_install_hint("linux", |_| false), None);
        assert_eq!(git_install_hint("windows", |_| true), None);
    }

    #[test]
    fn a_probe_past_its_deadline_is_none_and_does_not_block() {
        let started = Instant::now();
        let slow = with_deadline(Duration::from_millis(50), || {
            sleep(Duration::from_secs(5));
            1
        });
        assert_eq!(slow, None);
        assert!(started.elapsed() < Duration::from_secs(1));
        assert_eq!(with_deadline(Duration::from_secs(1), || 2), Some(2));
    }

    #[cfg(unix)]
    #[test]
    fn a_child_past_its_deadline_is_killed_not_left_running() {
        let marker =
            std::env::temp_dir().join(format!("conduit-setup-facts-{}", std::process::id()));
        let _ = std::fs::remove_file(&marker);
        let mut cmd = std::process::Command::new("/bin/sh");
        cmd.arg("-c")
            .arg(format!("sleep 1; echo late > '{}'", marker.display()));
        let started = Instant::now();
        assert_eq!(run_bounded(cmd, Duration::from_millis(100)), None);
        assert!(started.elapsed() < Duration::from_millis(900));
        // Had it only been abandoned, it would write the marker a second in.
        sleep(Duration::from_millis(1400));
        assert!(!marker.exists(), "the overrunning child was left running");
    }

    #[cfg(unix)]
    #[test]
    fn a_child_that_finishes_gives_its_output_and_a_failing_one_gives_none() {
        let mut ok = std::process::Command::new("/bin/sh");
        ok.arg("-c").arg("echo tmux 3.5a");
        assert_eq!(
            run_bounded(ok, Duration::from_secs(4)).as_deref(),
            Some("tmux 3.5a\n")
        );
        let mut bad = std::process::Command::new("/bin/sh");
        bad.arg("-c").arg("echo nope; exit 3");
        assert_eq!(run_bounded(bad, Duration::from_secs(4)), None);
        let missing = std::process::Command::new("/nonexistent/conduit-no-such-tool");
        assert_eq!(run_bounded(missing, Duration::from_secs(4)), None);
    }

    #[test]
    fn apples_git_stub_is_never_run() {
        use std::path::Path;
        assert!(apple_git_stub(Some(Path::new("/usr/bin/git")), false));
        assert!(!apple_git_stub(Some(Path::new("/usr/bin/git")), true));
        assert!(!apple_git_stub(
            Some(Path::new("/opt/homebrew/bin/git")),
            false
        ));
        assert!(!apple_git_stub(None, false));
    }

    #[test]
    fn sign_in_serializes_as_the_frontend_reads_it() {
        assert_eq!(
            serde_json::to_string(&SignIn::NotFound).unwrap(),
            "\"not_found\""
        );
        assert_eq!(
            serde_json::to_string(&SignIn::ApiKey).unwrap(),
            "\"api_key\""
        );
    }

    #[test]
    fn facts_serialize_with_the_keys_setup_rows_reads() {
        let facts = SetupFacts {
            claude: ClaudeFact {
                installed: true,
                version: None,
                sign_in: SignIn::Found,
            },
            tmux: None,
            git: ToolFact {
                installed: false,
                version: None,
            },
            curl: None,
            other_agents: vec![],
            tmux_install: None,
            git_install: None,
            platform: "macos",
            browser: crate::browser_lib::BrowserFact {
                chrome: true,
                library: false,
                library_version: None,
                wanted_version: "1".into(),
            },
        };
        let json = serde_json::to_value(&facts).unwrap();
        let mut keys: Vec<_> = json.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "browser",
                "claude",
                "curl",
                "git",
                "gitInstall",
                "otherAgents",
                "platform",
                "tmux",
                "tmuxInstall"
            ]
        );
        assert_eq!(json["claude"]["signIn"], "found");
    }
}
