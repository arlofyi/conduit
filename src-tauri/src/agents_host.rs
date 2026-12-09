//! Starts and stops the agents engine: the program behind the Agents section.
//!
//! The engine is Conduit Rooms' sidecar compiled to one binary (`sidecars/agents`). It
//! owns hired agents, their chats and their schedules, in its own database under
//! `<dataDir>/agents/`. The window talks to it directly over loopback HTTP; Rust only
//! starts it, says where it is, and stops it. Rust still makes no HTTP call of its own.
//!
//! Rules this file holds:
//! - **Started on demand, never at launch.** `agents_endpoint` starts it the first time the
//!   window asks. A user who never opens Agents never runs it.
//! - **It never outlives Conduit, by two independent paths**: `stop` on quit and before an
//!   update, and the engine watching `CONDUIT_PARENT_PID` itself (a killed Conduit runs no
//!   cleanup). Same shape as the sudo helper.
//! - **Its port is in `PORTS`**, inside `local_ports::CONDUIT_RESERVED`, so port mirroring
//!   never offers the engine to a phone.
//! - **The token is never logged.** It is read from the engine's 0600 runtime file and
//!   handed to the window, nothing else.
//! - **macOS, Linux and Windows.** One engine binary per system, named for its target
//!   triple (`target_triple`). A system with no triple here, or a build with no binary,
//!   answers plainly and spawns nothing.
//!
//! Design: `docs/superpowers/specs/2026-12-08-hired-agents-design.md`.

use serde::{Deserialize, Serialize};
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::Mutex;

/// The engine's ports. After app control's 8538..=8558.
pub const PORTS: RangeInclusive<u16> = 8559..=8579;

/// The file the engine writes once it is listening, in its own data directory.
const RUNTIME_FILE: &str = "sidecar.json";

/// Where the engine is, for the window to call it.
#[derive(Serialize, Clone, PartialEq)]
pub struct Endpoint {
    pub port: u16,
    pub token: String,
}

// Hand-written so the token can never reach a log line through `{:?}`.
impl std::fmt::Debug for Endpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Endpoint {{ port: {}, token: <redacted> }}", self.port)
    }
}

#[derive(Deserialize)]
struct RuntimeFile {
    port: u16,
    token: String,
    pid: u32,
}

/// Read the engine's runtime file. `None` unless it names a port in `PORTS`, a token, and
/// the process we started: a file left by an engine that is gone must not be believed.
pub fn parse_runtime_file(text: &str, expected_pid: u32) -> Option<Endpoint> {
    let file: RuntimeFile = serde_json::from_str(text).ok()?;
    let ours = file.pid == expected_pid && PORTS.contains(&file.port) && !file.token.is_empty();
    ours.then_some(Endpoint {
        port: file.port,
        token: file.token,
    })
}

/// The first port in `PORTS` that `is_free` accepts.
pub fn pick_port(is_free: impl Fn(u16) -> bool) -> Option<u16> {
    PORTS.into_iter().find(|port| is_free(*port))
}

/// The window origins the engine will answer: the built app's, and the dev server's.
///
/// The built app's own origin differs by system: `tauri://localhost` on macOS and Linux,
/// `http://tauri.localhost` on Windows (WebView2 has no custom scheme there; `https://`
/// when the app is configured for it). All are named, since each is only ever this app.
pub fn allowed_origins(dev_port: u16) -> String {
    format!(
        "tauri://localhost,http://tauri.localhost,https://tauri.localhost,\
         http://localhost:{dev_port},http://127.0.0.1:{dev_port}"
    )
}

/// The engine's file name as Tauri bundles an external binary: bare in a built app,
/// suffixed with the target triple in the source tree. `exe` is the system's executable
/// suffix (`.exe` on Windows, nothing elsewhere).
pub fn binary_names(target_triple: &str, exe: &str) -> [String; 2] {
    [
        format!("conduit-agents{exe}"),
        format!("conduit-agents-{target_triple}{exe}"),
    ]
}

/// The Rust target triple the engine is built for on this system, as `build.ts` names its
/// output. `None` where no engine is built: Conduit then has no agents, and says so.
pub fn target_triple() -> Option<String> {
    let os = if cfg!(target_os = "macos") {
        "apple-darwin"
    } else if cfg!(target_os = "linux") {
        "unknown-linux-gnu"
    } else if cfg!(target_os = "windows") {
        "pc-windows-msvc"
    } else {
        return None;
    };
    Some(format!("{}-{os}", std::env::consts::ARCH))
}

/// Everything the engine is told, as environment. `claude` is the Claude CLI to run turns
/// with; without one the engine still starts and a turn reports that it cannot run.
pub fn engine_env(
    data_dir: &Path,
    conduit_data_dir: &Path,
    port: u16,
    parent_pid: u32,
    origins: &str,
    claude: Option<&str>,
) -> Vec<(String, String)> {
    let mut env = vec![
        ("CONDUIT_EMBEDDED".to_string(), "1".to_string()),
        (
            "ROOMS_DATA_DIR".to_string(),
            data_dir.to_string_lossy().into_owned(),
        ),
        (
            "CONDUIT_DATA_DIR".to_string(),
            conduit_data_dir.to_string_lossy().into_owned(),
        ),
        ("ROOMS_SIDECAR_PORT".to_string(), port.to_string()),
        ("CONDUIT_PARENT_PID".to_string(), parent_pid.to_string()),
        ("ROOMS_ALLOWED_ORIGINS".to_string(), origins.to_string()),
    ];
    if let Some(claude) = claude {
        env.push(("CONDUIT_CLAUDE_PATH".to_string(), claude.to_string()));
    }
    env
}

pub struct AgentsHost {
    child: Mutex<Option<Child>>,
}

impl Default for AgentsHost {
    fn default() -> Self {
        Self::new()
    }
}

impl AgentsHost {
    pub fn new() -> Self {
        AgentsHost {
            child: Mutex::new(None),
        }
    }

    /// `<dataDir>/agents`: the engine's own directory. Per data dir, so a dev build and
    /// the installed app never share an engine or its database.
    fn data_dir() -> PathBuf {
        crate::store::data_dir().join("agents")
    }

    /// Where the engine is, starting it if it is not running. Holds the lock for the whole
    /// start, so two windows asking at once get one engine, not two.
    pub fn endpoint(&self) -> Result<Endpoint, String> {
        self.endpoint_in(&Self::data_dir())
    }

    /// `endpoint`, with the engine's directory named: tests run a real engine in a temp dir.
    fn endpoint_in(&self, data_dir: &Path) -> Result<Endpoint, String> {
        let mut slot = self.child.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(child) = slot.as_mut() {
            // Still ours and still up: answer from its runtime file.
            let state = child.try_wait();
            if matches!(state, Ok(None)) {
                if let Some(found) = read_endpoint(data_dir, child.id()) {
                    return Ok(found);
                }
                crate::diag::warn(
                    "agents",
                    "engine is running but its runtime file is not readable",
                );
            } else {
                crate::diag::warn("agents", format!("engine is no longer running: {state:?}"));
            }
            // Gone, or never came up: clear it away and start again.
            terminate(slot.take());
        }
        // Checking a port and then starting on it is a race: another Conduit's engine can
        // take the port in between, and ours then stops at once. So a start that dies is
        // tried again on the next port, a few times, before it is called a failure.
        let mut tried: Vec<u16> = Vec::new();
        let mut last = String::new();
        for _ in 0..START_ATTEMPTS {
            let (mut child, port) = spawn(data_dir, &tried)?;
            match await_endpoint(data_dir, &mut child) {
                Ok(found) => {
                    crate::diag::info("agents", format!("engine listening on port {}", found.port));
                    *slot = Some(child);
                    return Ok(found);
                }
                Err(e) => {
                    terminate(Some(child));
                    tried.push(port);
                    last = e;
                }
            }
        }
        Err(last)
    }

    /// Stop the engine if it is running. Quit, an update, or the feature switched off.
    pub fn stop(&self) {
        let child = self.child.lock().unwrap_or_else(|e| e.into_inner()).take();
        terminate(child);
    }
}

fn read_endpoint(data_dir: &Path, pid: u32) -> Option<Endpoint> {
    let text = std::fs::read_to_string(data_dir.join(RUNTIME_FILE)).ok()?;
    parse_runtime_file(&text, pid)
}

/// Whether nothing is listening on a loopback port.
///
/// Binding alone does not answer that: `std` binds with SO_REUSEADDR, and the bind
/// succeeds on macOS while another program is listening there on the wildcard address.
/// Measured on 2026-12-08: with one engine on 8559, a bind to 127.0.0.1:8559 succeeded,
/// the port was handed to a second engine, and that engine stopped with "Port 8559 is
/// taken". So a port is free only if it can be bound AND nothing answers a connection.
fn port_is_free(port: u16) -> bool {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let answered =
        std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(200)).is_ok();
    !answered && std::net::TcpListener::bind(addr).is_ok()
}

/// The engine's binary: beside Conduit's own executable in a built app, or in
/// `src-tauri/binaries` when run from the source tree.
fn find_binary() -> Option<PathBuf> {
    let triple = target_triple()?;
    let dirs = [
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf)),
        Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries")),
    ];
    dirs.into_iter()
        .flatten()
        .flat_map(|dir| {
            binary_names(&triple, std::env::consts::EXE_SUFFIX).map(|name| dir.join(name))
        })
        .find(|path| path.is_file())
}

fn spawn(data_dir: &Path, skip: &[u16]) -> Result<(Child, u16), String> {
    use std::process::{Command, Stdio};

    let binary = find_binary().ok_or_else(|| {
        crate::diag::warn_once(
            "agents-no-binary",
            "agents",
            format!(
                "no engine binary beside the app ({:?}) or in the build's binaries folder",
                std::env::current_exe()
                    .ok()
                    .and_then(|e| e.parent().map(Path::to_path_buf))
            ),
        );
        "This build of Conduit does not include the agents engine.".to_string()
    })?;
    std::fs::create_dir_all(data_dir)
        .map_err(|e| format!("Could not make the agents folder: {}", e.kind()))?;
    let port = pick_port(|p| !skip.contains(&p) && port_is_free(p))
        .ok_or_else(|| "No free port for the agents engine.".to_string())?;
    // A runtime file from an earlier engine must not be read as this one's.
    let _ = std::fs::remove_file(data_dir.join(RUNTIME_FILE));

    // The engine's own log, in its own folder. Not `diag`: its lines are the engine's.
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(data_dir.join("engine.log"))
        .map_err(|e| format!("Could not open the agents engine's log: {}", e.kind()))?;
    let errors = log
        .try_clone()
        .map_err(|e| format!("Could not open the agents engine's log: {}", e.kind()))?;

    let dev_port = std::env::var("CONDUIT_DEV_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(1420);
    let claude = crate::agent::detect_agents()
        .into_iter()
        .find(|a| a.id == crate::agent::AgentId::Claude)
        .and_then(|a| a.path);

    let mut command = Command::new(binary);
    command
        .envs(engine_env(
            data_dir,
            &crate::store::data_dir(),
            port,
            std::process::id(),
            &allowed_origins(dev_port),
            claude.as_deref(),
        ))
        // Leaked in by a package-manager launch; nvm then refuses to load and `claude`
        // falls off PATH for anything the engine starts (see CLAUDE.md, spawn rule).
        .env_remove("npm_config_prefix")
        .current_dir(data_dir)
        .stdin(Stdio::null())
        .stdout(log)
        .stderr(errors);
    // Its own group: a Ctrl-C in the terminal that runs `tauri dev` must reach it
    // through `stop`, in order, not as a stray signal.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    // The engine is a console program: without this Windows opens a black window for it.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
        .spawn()
        .map(|child| (child, port))
        .map_err(|e| format!("Could not start the agents engine: {}", e.kind()))
}

/// How many ports a start is tried on before giving up (see `endpoint_in`).
const START_ATTEMPTS: usize = 3;

/// How long a start may take before it is called a failure.
const START_DEADLINE: std::time::Duration = std::time::Duration::from_secs(15);

/// Wait for the engine to say it is listening, or to die trying.
fn await_endpoint(data_dir: &Path, child: &mut Child) -> Result<Endpoint, String> {
    let started = std::time::Instant::now();
    while started.elapsed() < START_DEADLINE {
        if let Some(found) = read_endpoint(data_dir, child.id()) {
            return Ok(found);
        }
        if let Ok(Some(status)) = child.try_wait() {
            crate::diag::warn("agents", format!("engine exited at start: {status}"));
            return Err("The agents engine stopped while starting. See agents/engine.log.".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    crate::diag::warn("agents", "engine did not start in time");
    Err("The agents engine did not start in time.".to_string())
}

/// Ask it to stop, so it closes its database and removes its runtime file; then insist.
fn terminate(child: Option<Child>) {
    let Some(mut child) = child else { return };
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("/bin/kill")
            .args(["-TERM", &child.id().to_string()])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        for _ in 0..20 {
            if !matches!(child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_runtime_file_is_believed_only_for_our_own_engine() {
        let good = r#"{"port":8561,"token":"abc","pid":42}"#;
        assert_eq!(
            parse_runtime_file(good, 42),
            Some(Endpoint {
                port: 8561,
                token: "abc".into()
            })
        );
        // Another process's file, a port outside ours, no token, or not JSON.
        assert_eq!(parse_runtime_file(good, 43), None);
        assert_eq!(
            parse_runtime_file(r#"{"port":8530,"token":"abc","pid":42}"#, 42),
            None
        );
        assert_eq!(
            parse_runtime_file(r#"{"port":8561,"token":"","pid":42}"#, 42),
            None
        );
        assert_eq!(parse_runtime_file("{", 42), None);
        assert_eq!(parse_runtime_file("", 42), None);
    }

    #[test]
    fn the_token_does_not_print() {
        let shown = format!(
            "{:?}",
            Endpoint {
                port: 8561,
                token: "s3cret".into()
            }
        );
        assert!(!shown.contains("s3cret"), "{shown}");
        assert!(shown.contains("8561"));
    }

    #[test]
    fn the_first_free_port_in_the_range_is_taken() {
        assert_eq!(pick_port(|_| true), Some(8559));
        assert_eq!(pick_port(|p| p >= 8570), Some(8570));
        assert_eq!(pick_port(|p| p == 8579), Some(8579));
        assert_eq!(pick_port(|_| false), None);
        // Never a port outside the range, whatever is free.
        assert_eq!(pick_port(|p| p == 8558 || p == 8580), None);
    }

    #[test]
    fn the_ports_are_reserved_and_clear_of_app_control() {
        let reserved = crate::local_ports::CONDUIT_RESERVED;
        assert!(reserved.contains(PORTS.start()) && reserved.contains(PORTS.end()));
        assert!(*PORTS.start() > 8558, "8538..=8558 is app control's");
    }

    #[test]
    fn the_engine_answers_the_app_window_and_the_dev_server_only() {
        assert_eq!(
            allowed_origins(1420),
            "tauri://localhost,http://tauri.localhost,https://tauri.localhost,\
             http://localhost:1420,http://127.0.0.1:1420"
        );
        assert!(allowed_origins(1555).contains("http://localhost:1555"));
    }

    #[test]
    fn the_binary_is_found_bare_or_with_its_triple() {
        assert_eq!(
            binary_names("aarch64-apple-darwin", ""),
            [
                "conduit-agents".to_string(),
                "conduit-agents-aarch64-apple-darwin".to_string()
            ]
        );
        // Windows: the suffix goes last, after the triple, as Tauri names it.
        assert_eq!(
            binary_names("x86_64-pc-windows-msvc", ".exe"),
            [
                "conduit-agents.exe".to_string(),
                "conduit-agents-x86_64-pc-windows-msvc.exe".to_string()
            ]
        );
    }

    #[test]
    fn every_system_conduit_ships_on_has_an_engine_triple() {
        let triple = target_triple().expect("macOS, Linux and Windows each build an engine");
        assert!(triple.starts_with(std::env::consts::ARCH), "{triple}");
        let known = ["apple-darwin", "unknown-linux-gnu", "pc-windows-msvc"];
        assert!(known.iter().any(|os| triple.ends_with(os)), "{triple}");
    }

    #[test]
    fn the_engine_is_told_it_is_embedded_and_where_everything_is() {
        let env = engine_env(
            Path::new("/d/agents"),
            Path::new("/d"),
            8561,
            42,
            "tauri://localhost",
            Some("/bin/claude"),
        );
        let get = |k: &str| {
            env.iter()
                .find(|(key, _)| key == k)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(get("CONDUIT_EMBEDDED"), Some("1"));
        assert_eq!(get("ROOMS_DATA_DIR"), Some("/d/agents"));
        assert_eq!(get("CONDUIT_DATA_DIR"), Some("/d"));
        assert_eq!(get("ROOMS_SIDECAR_PORT"), Some("8561"));
        assert_eq!(get("CONDUIT_PARENT_PID"), Some("42"));
        assert_eq!(get("ROOMS_ALLOWED_ORIGINS"), Some("tauri://localhost"));
        assert_eq!(get("CONDUIT_CLAUDE_PATH"), Some("/bin/claude"));
        // No Claude found: the variable is absent, never empty.
        let env = engine_env(Path::new("/a"), Path::new("/b"), 8561, 42, "x", None);
        assert!(env.iter().all(|(k, _)| k != "CONDUIT_CLAUDE_PATH"));
    }

    /// The whole life of a real engine, when one has been built
    /// (`bun run build.ts` in sidecars/agents). Without the binary there is nothing to
    /// run and the test says so; CI does not build it.
    #[test]
    fn a_real_engine_starts_once_answers_and_stops() {
        if find_binary().is_none() {
            eprintln!("skipped: no agents engine binary in src-tauri/binaries");
            return;
        }
        let dir =
            std::env::temp_dir().join(format!("conduit-agents-host-{}", uuid::Uuid::new_v4()));
        let host = AgentsHost::new();

        let first = host.endpoint_in(&dir).expect("the engine starts");
        assert!(PORTS.contains(&first.port));
        assert_eq!(first.token.len(), 64);
        let pid = host.child.lock().unwrap().as_ref().unwrap().id();

        // Asked again, it is the same engine: no second process, the same token.
        let again = host.endpoint_in(&dir).expect("still there");
        assert_eq!(again, first);
        assert_eq!(host.child.lock().unwrap().as_ref().unwrap().id(), pid);

        // It listens on the port it said.
        assert!(std::net::TcpStream::connect(("127.0.0.1", first.port)).is_ok());

        host.stop();
        assert!(host.child.lock().unwrap().is_none());
        // Stopped by request, it freed the port; and where it can be ASKED to stop
        // (a signal, on unix) it removed its own runtime file. Windows has no such
        // signal: the engine is ended outright and the file stays, which is harmless,
        // since a runtime file is only believed for the pid we started and is deleted
        // before the next start.
        #[cfg(unix)]
        assert!(!dir.join(RUNTIME_FILE).exists());
        assert!(std::net::TcpStream::connect(("127.0.0.1", first.port)).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_port_something_is_listening_on_is_not_free() {
        // On the wildcard address, as the engine listens: the case a bind alone misses.
        let held = std::net::TcpListener::bind(("0.0.0.0", 0)).unwrap();
        let port = held.local_addr().unwrap().port();
        assert!(!port_is_free(port));
        drop(held);
        assert!(port_is_free(port));
    }

    // ---- Packaging. A release build is the only place these are exercised, so they are
    // pinned here: a slip would ship an app whose Agents section says there is no engine.

    #[test]
    fn an_ordinary_build_does_not_need_the_engine() {
        // `externalBin` in the shared config would make EVERY build (dev, CI, Windows,
        // Linux) fail unless the binary had been built first.
        let shared = include_str!("../tauri.conf.json");
        assert!(
            !shared.contains("externalBin"),
            "the engine belongs in the release config"
        );
    }

    #[test]
    fn the_macos_release_ships_and_entitles_the_engine() {
        let release: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.release-macos.conf.json")).unwrap();
        // The name `find_binary` looks for beside Conduit's own executable.
        assert_eq!(
            release["bundle"]["externalBin"],
            serde_json::json!([format!("binaries/{}", binary_names("x", "")[0])])
        );
        assert_eq!(
            release["bundle"]["macOS"]["entitlements"],
            "entitlements.release.plist"
        );
        // Without this the hardened engine does not start (measured; see the plist).
        let plist = include_str!("../entitlements.release.plist");
        assert!(plist.contains("<key>com.apple.security.cs.allow-jit</key>"));
        // And nothing wider than what was measured to be needed.
        for wider in [
            "disable-library-validation",
            "allow-unsigned-executable-memory",
            "allow-dyld-environment-variables",
            "get-task-allow",
        ] {
            assert!(
                !plist.contains(wider),
                "{wider} is not needed by the engine"
            );
        }
    }

    #[test]
    fn linux_and_windows_releases_ship_the_engine_too() {
        for conf in [
            include_str!("../tauri.release-linux.conf.json"),
            include_str!("../tauri.release-windows.conf.json"),
        ] {
            let release: serde_json::Value = serde_json::from_str(conf).unwrap();
            assert_eq!(
                release["bundle"]["externalBin"],
                serde_json::json!(["binaries/conduit-agents"])
            );
        }
        let workflow = include_str!("../../.github/workflows/release.yml");
        assert!(workflow.contains("--config src-tauri/tauri.release-linux.conf.json"));
        assert!(workflow.contains("--config src-tauri/tauri.release-windows.conf.json"));
        // No leg is skipped: the engine is built, then booted, on every one.
        assert!(!workflow
            .contains("if: matrix.platform == 'macos-latest'\n        uses: oven-sh/setup-bun"));
        assert!(workflow.contains("bun run smoke.ts"));
    }

    #[test]
    fn the_release_workflow_builds_the_engine_for_the_app_it_bundles() {
        let workflow = include_str!("../../.github/workflows/release.yml");
        assert!(workflow.contains("--config src-tauri/tauri.release-macos.conf.json"));
        // One app for both kinds of Mac needs one engine for both.
        assert!(workflow.contains("--target universal-apple-darwin"));
        assert!(workflow.contains("bun run build.ts --universal"));
        // The engine builds from this repository alone: no secret, no private repository.
        assert!(!workflow.contains("AGENTS_ENGINE_DEPS_TOKEN"));
        let engine = include_str!("../../sidecars/agents/package.json");
        assert!(
            !engine.contains("github:") && !engine.contains("git+"),
            "a dependency fetched from a git repository cannot be installed in CI"
        );
    }
}
