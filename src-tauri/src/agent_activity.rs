//! Is an agent still doing something after its turn ended?
//!
//! The hook stream says when a TURN ends (`Stop` -> `done`), not when an agent has nothing
//! left to do. An agent that started a background shell -- a dev server, a test watcher,
//! a CI watch it will be woken by -- reports `done` and then waits. The idle auto-stop read
//! that as finished and retired the session, killing the very work it was waiting on.
//!
//! The process tree answers the question the hooks cannot: the agent's background work is a
//! SHELL running under it. Claude Code's Bash tool runs each command in a shell (bash on
//! macOS/Linux and in Git Bash on Windows; the PowerShell tool in powershell/pwsh), and a
//! background command's shell stays alive until the command does. MCP servers are spawned
//! directly (python, node, uv...), not through a shell, so they never count -- otherwise
//! every session with an MCP server would look busy forever.
//!
//! A shell counts only BELOW the agent (depth >= 2 from the session's root process): the
//! root itself is cmd.exe on Windows and the login shell on POSIX, and its direct child is
//! the agent. A hook (also run through a shell) is a few milliseconds long, so catching one
//! costs one skipped auto-stop tick at worst.

use std::collections::HashMap;

/// One row of the process table: (pid, parent pid, executable name).
pub type ProcRow = (u32, u32, String);

/// Shell executables whose presence under an agent means a command is still running.
const WORK_SHELLS: [&str; 8] = [
    "bash",
    "sh",
    "zsh",
    "fish",
    "dash",
    "pwsh",
    "powershell",
    "nu",
];

fn is_work_shell(name: &str) -> bool {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let base = base
        .strip_suffix(".exe")
        .unwrap_or(base)
        .to_ascii_lowercase();
    // `-bash` is how a login shell names itself in `ps`.
    let base = base.trim_start_matches('-');
    WORK_SHELLS.contains(&base)
}

/// Whether the tree under `root` holds a shell at depth >= 2 (below the agent).
pub fn has_background_work(procs: &[ProcRow], root: u32) -> bool {
    let mut children: HashMap<u32, Vec<&ProcRow>> = HashMap::new();
    for p in procs {
        if p.0 != p.1 {
            children.entry(p.1).or_default().push(p);
        }
    }
    let mut pending: Vec<(u32, usize)> = vec![(root, 0)];
    let mut seen = std::collections::HashSet::new();
    while let Some((pid, depth)) = pending.pop() {
        if !seen.insert(pid) {
            continue;
        }
        for child in children.get(&pid).into_iter().flatten() {
            let d = depth + 1;
            if d >= 2 && is_work_shell(&child.2) {
                return true;
            }
            pending.push((child.0, d));
        }
    }
    false
}

/// Long-lived helpers a shell starts for itself, not for the person: powerlevel10k's
/// `gitstatusd-<os>-<arch>` lives as long as the shell, and Windows' console host can sit
/// under a console process. Neither is a command anyone is waiting on.
fn is_shell_helper(name: &str) -> bool {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let base = base.to_ascii_lowercase();
    base.starts_with("gitstatusd") || base == "conhost.exe" || base == "conhost"
}

/// Whether a companion shell rooted at `root` is running a command.
///
/// Depth means something different here than in `has_background_work`. A shell's root IS
/// the interactive shell (the tmux pane's process, the login shell of a direct POSIX spawn,
/// cmd.exe on Windows), so anything below it that is a PROGRAM is something the person
/// started: a dev server, a watcher, a build.
///
/// What does not count is the shell's own furniture: its helpers (`is_shell_helper`) and
/// forks of a shell. Prompt frameworks keep those alive for as long as the shell lives
/// (powerlevel10k starts gitstatusd under a forked zsh; zsh-async and pure keep zsh workers),
/// so counting them would make every such session impossible to auto-stop. A fork of a shell
/// is looked THROUGH rather than skipped: `sh -c "npm run dev"` is busy because of the node
/// under it. The cost is that a script written entirely in shell builtins reads as idle.
pub fn has_running_command(procs: &[ProcRow], root: u32) -> bool {
    let mut children: HashMap<u32, Vec<&ProcRow>> = HashMap::new();
    for p in procs {
        if p.0 != p.1 {
            children.entry(p.1).or_default().push(p);
        }
    }
    let mut pending = vec![root];
    let mut seen = std::collections::HashSet::new();
    while let Some(pid) = pending.pop() {
        if !seen.insert(pid) {
            continue;
        }
        for child in children.get(&pid).into_iter().flatten() {
            if !is_shell_helper(&child.2) && !is_work_shell(&child.2) {
                return true;
            }
            pending.push(child.0);
        }
    }
    false
}

/// Whether any of a session's shells (their root pids) is running a command. A session
/// whose shell runs a dev server is not idle, whatever its agent is doing: idle auto-stop
/// retires every shell of the session along with the agent.
pub fn any_shell_running(procs: &[ProcRow], shell_roots: &[u32]) -> bool {
    shell_roots
        .iter()
        .any(|&root| has_running_command(procs, root))
}

/// A snapshot of every process on the machine, or empty if it cannot be read (which makes
/// every session look idle -- the same answer as before this check existed).
pub fn process_table() -> Vec<ProcRow> {
    #[cfg(windows)]
    {
        windows_process_table()
    }
    #[cfg(not(windows))]
    {
        let Ok(out) = std::process::Command::new("ps")
            .args(["-A", "-o", "pid=,ppid=,comm="])
            .output()
        else {
            return Vec::new();
        };
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|line| {
                let mut it = line.split_whitespace();
                let pid = it.next()?.parse().ok()?;
                let ppid = it.next()?.parse().ok()?;
                let name = it.collect::<Vec<_>>().join(" ");
                Some((pid, ppid, name))
            })
            .collect()
    }
}

/// Toolhelp snapshot through kernel32 directly: three functions do not justify a
/// `windows-sys` dependency (the lean-dependencies rule).
#[cfg(windows)]
fn windows_process_table() -> Vec<ProcRow> {
    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }
    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const INVALID_HANDLE_VALUE: isize = -1;
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> isize;
        fn Process32FirstW(snapshot: isize, entry: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(snapshot: isize, entry: *mut ProcessEntry32W) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }

    let mut rows = Vec::new();
    // SAFETY: plain Win32 calls on a struct we own; `dw_size` is set before the first call
    // as the API requires, and the snapshot handle is closed on every path.
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap == 0 {
            return rows;
        }
        let mut entry: ProcessEntry32W = std::mem::zeroed();
        entry.dw_size = std::mem::size_of::<ProcessEntry32W>() as u32;
        let mut ok = Process32FirstW(snap, &mut entry);
        while ok != 0 {
            let len = entry
                .sz_exe_file
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.sz_exe_file.len());
            rows.push((
                entry.th32_process_id,
                entry.th32_parent_process_id,
                String::from_utf16_lossy(&entry.sz_exe_file[..len]),
            ));
            ok = Process32NextW(snap, &mut entry);
        }
        CloseHandle(snap);
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(pid: u32, ppid: u32, name: &str) -> ProcRow {
        (pid, ppid, name.to_string())
    }

    /// cmd.exe (root) -> claude.exe -> {python MCP, bash background task}
    #[test]
    fn a_background_shell_under_the_agent_is_work() {
        let procs = vec![
            row(10, 1, "cmd.exe"),
            row(11, 10, "claude.exe"),
            row(12, 11, "python.exe"),
            row(13, 11, "bash.exe"),
        ];
        assert!(has_background_work(&procs, 10));
    }

    #[test]
    fn mcp_servers_alone_are_not_work() {
        let procs = vec![
            row(10, 1, "cmd.exe"),
            row(11, 10, "claude.exe"),
            row(12, 11, "python.exe"),
            row(13, 12, "python.exe"),
            row(14, 11, "node.exe"),
            row(15, 11, "conhost.exe"),
        ];
        assert!(!has_background_work(&procs, 10));
    }

    /// POSIX: login shell (root, depth 0) -> claude (1) -> zsh background (2).
    #[test]
    fn the_root_shell_itself_never_counts_but_one_below_the_agent_does() {
        let idle = vec![row(20, 1, "-zsh"), row(21, 20, "claude")];
        assert!(!has_background_work(&idle, 20));
        let busy = vec![
            row(20, 1, "-zsh"),
            row(21, 20, "claude"),
            row(22, 21, "/bin/zsh"),
        ];
        assert!(has_background_work(&busy, 20));
        let powershell = vec![
            row(10, 1, "cmd.exe"),
            row(11, 10, "claude.exe"),
            row(12, 11, "cmd.exe"),
            row(13, 12, "powershell.exe"),
        ];
        assert!(has_background_work(&powershell, 10));
    }

    #[test]
    fn a_cycle_from_pid_reuse_cannot_hang_the_walk() {
        let procs = vec![row(1, 2, "a"), row(2, 1, "b")];
        assert!(!has_background_work(&procs, 1));
        // Terminates, and "b" under "a" is a command.
        assert!(has_running_command(&procs, 1));
    }

    /// A companion shell's root IS the interactive shell (depth 0). At its prompt it has
    /// no children; anything it started is a command, whatever it is called.
    #[test]
    fn a_shell_at_its_prompt_is_idle_and_any_command_under_it_is_busy() {
        let idle = vec![row(30, 1, "-zsh")];
        assert!(!has_running_command(&idle, 30));
        let dev_server = vec![
            row(30, 1, "-zsh"),
            row(31, 30, "node"),
            row(32, 31, "esbuild"),
        ];
        assert!(has_running_command(&dev_server, 30));
        let windows = vec![row(40, 1, "cmd.exe"), row(41, 40, "python.exe")];
        assert!(has_running_command(&windows, 40));
    }

    /// Prompt helpers that live for the whole life of a shell (powerlevel10k's gitstatusd)
    /// and the console host are not commands: counting them would make every session whose
    /// shell uses such a prompt impossible to auto-stop.
    #[test]
    fn prompt_daemons_and_the_console_host_are_not_commands() {
        let procs = vec![
            row(30, 1, "-zsh"),
            row(31, 30, "/Users/me/.cache/gitstatus/gitstatusd-darwin-arm64"),
            row(32, 30, "conhost.exe"),
        ];
        assert!(!has_running_command(&procs, 30));
    }

    /// powerlevel10k starts gitstatusd under a FORKED zsh, and zsh-async / pure keep plain
    /// zsh workers for the life of the shell. None of that is a command; a program under a
    /// shell fork is.
    #[test]
    fn forks_of_a_shell_are_looked_through_not_counted() {
        let p10k = vec![
            row(30, 1, "-zsh"),
            row(31, 30, "zsh"),
            row(32, 31, "gitstatusd-darwin-arm64"),
            row(33, 30, "/bin/zsh"),
        ];
        assert!(!has_running_command(&p10k, 30));
        let script = vec![row(30, 1, "-zsh"), row(31, 30, "sh"), row(32, 31, "node")];
        assert!(has_running_command(&script, 30));
    }

    #[test]
    fn a_session_is_busy_when_any_of_its_shells_runs_something() {
        let procs = vec![
            row(30, 1, "-zsh"),
            row(50, 1, "-bash"),
            row(51, 50, "cargo"),
        ];
        assert!(!any_shell_running(&procs, &[]));
        assert!(!any_shell_running(&procs, &[30]));
        assert!(any_shell_running(&procs, &[30, 50]));
        // A root that is not in the table (the shell is gone) is not busy.
        assert!(!any_shell_running(&procs, &[99]));
    }
}
