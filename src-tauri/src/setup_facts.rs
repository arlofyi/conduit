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
//! - **Each probe has its own deadline.** A slow `claude --version` (a cold nvm shell) costs
//!   that row, never the page.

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

/// stdout of a command that has to find an AGENT binary, run the way a session would find
/// it: the login shell plus the fallback folders on POSIX, cmd.exe on Windows.
fn agent_stdout(cmd: &str) -> Option<String> {
    use crate::agent::UserPath;
    use crate::NoWindow;
    #[cfg(windows)]
    let out = {
        let shell = std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_string());
        std::process::Command::new(shell)
            .args(["/C", cmd])
            .env_remove("npm_config_prefix")
            .user_path()
            .no_window()
            .output()
    };
    #[cfg(not(windows))]
    let out = {
        let cmd = format!("{}{cmd}", agent::posix_path_fallback());
        std::process::Command::new(crate::pty::login_shell())
            .args(["-i", "-l", "-c", &cmd])
            .env_remove("npm_config_prefix")
            .user_path()
            .no_window()
            .output()
    };
    let out = out.ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// stdout of a plain program on Conduit's own PATH (git, tmux by absolute path).
fn tool_stdout(program: &std::ffi::OsStr, arg: &str) -> Option<String> {
    use crate::NoWindow;
    let out = std::process::Command::new(program)
        .arg(arg)
        .no_window()
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

fn on_path(bin: &str) -> bool {
    tmux::find_in_path(bin, std::env::var("PATH").ok().as_deref()).is_some()
}

/// Whether the macOS Keychain holds Claude Code's login. Existence only: no `-w`, so
/// nothing is read and no prompt is raised.
fn keychain_has_claude_login() -> bool {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/security")
            .args(["find-generic-password", "-s", "Claude Code-credentials"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Run one probe under the deadline; a timeout is logged by name and reads as None.
fn probe<T: Send + 'static>(
    name: &'static str,
    f: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    let got = with_deadline(PROBE_DEADLINE, f);
    if got.is_none() {
        crate::diag::warn("setup_facts", format!("{name} probe timed out"));
    }
    got
}

pub fn read() -> SetupFacts {
    // Started together, collected in turn: the page waits for the slowest, never the sum.
    let agents = std::thread::spawn(|| probe("agents", agent::detect_agents));
    let claude_version =
        std::thread::spawn(|| probe("claude", || agent_stdout("claude --version")));
    let git = std::thread::spawn(|| {
        probe("git", || {
            tool_stdout(std::ffi::OsStr::new("git"), "--version")
        })
    });
    let keychain = std::thread::spawn(|| probe("keychain", keychain_has_claude_login));
    #[cfg(not(windows))]
    let tmux_fact = std::thread::spawn(|| {
        probe("tmux", || {
            tmux::find_tmux().map(|path| ToolFact {
                installed: true,
                version: tool_stdout(path.as_os_str(), "-V").and_then(|s| parse_version(&s)),
            })
        })
    });

    let agents = agents.join().ok().flatten().unwrap_or_default();
    let claude_found = agents.iter().any(|a| a.id == AgentId::Claude && a.found);
    let claude_version = claude_version.join().ok().flatten().flatten();
    let git = git.join().ok().flatten().flatten();
    let keychain = keychain.join().ok().flatten().unwrap_or(false);

    let api_key = std::env::var("ANTHROPIC_API_KEY").is_ok_and(|v| !v.trim().is_empty());
    let credentials_file = dirs::home_dir()
        .map(|home| home.join(".claude").join(".credentials.json").is_file())
        .unwrap_or(false);

    #[cfg(not(windows))]
    let tmux = Some(
        tmux_fact
            .join()
            .ok()
            .flatten()
            .flatten()
            .unwrap_or(ToolFact {
                installed: false,
                version: None,
            }),
    );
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
        };
        let json = serde_json::to_value(&facts).unwrap();
        let mut keys: Vec<_> = json.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            [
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
