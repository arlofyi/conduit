# sudo for sessions: one password per run, typed on the phone or the desktop, never kept

Status: IMPLEMENTED (2026-12-01) on `feat/linux-sudo-relay`; not yet tried by hand with a real password.
Linux only for now. macOS needs a different peer check (`LOCAL_PEERPID`) and is left out.
Windows has no sudo.

## Requirements (the user's words, condensed)

1. Enter the password once; no further sudo interruptions in that project until Conduit
   quits or the machine shuts down. **Not** a 30-minute window.
2. The password can come from the phone, securely.
3. **The password is not saved anywhere**, not on disk and not kept in memory as text.
4. Scoped to the project being worked on (chosen over the account-wide option).

## What was measured (Nitro 5, Ubuntu, sudo 1.9.17p2, Wayland)

- Claude Code's Bash tool has no TTY, so an agent's `sudo` fails at once ("a terminal is
  required"). sudo's askpass fallback also needs `DISPLAY`, which a session lacks.
- `/etc/sudoers.d/nitro5-always-ask` (root-only, 2026-11-29) is the user's own policy, and this
  design leaves it alone.
- Mobile access was OFF on this machine (`enabled:false`, 0 devices; the bridge only ever
  bound loopback). Tailscale is `Running`. Turning it on is a setting, not part of this work.

## Rejected designs

- **sudo's timestamp made global** (sudoers drop-in, `timestamp_type=global`): the password
  is not kept, but the unlock covers the whole account (every terminal, every agent outside
  Conduit) and overrides always-ask. Fails requirement 4.
- **Conduit as `SUDO_ASKPASS`**: scoped, but it must hold the password to answer each
  prompt. Fails requirement 3.

## The design: a root helper started once per unlock

```
phone ──(bridge WS, tailnet/WireGuard)──┐
desktop card ──(Tauri IPC)──────────────┤
                                        ▼
                         Conduit (Rust): password bytes
                           │ written ONCE to the stdin pipe of
                           │   sudo -S -p '' -- <conduit exe> --sudo-helper <uid> <socket>
                           │ then the buffer is zeroed and dropped
                           ▼
                 root helper (same binary, helper mode, no GUI)
                   - listens on /run/user/<uid>/conduit-sudo.sock (0600, owned by user)
                   - reads GRANT/REVOKE lines from the SAME stdin pipe (sudo passes it on)
                   - stdin EOF (Conduit quit or crashed) => stop accepting, exit
                                        ▲
   session's `sudo` (PATH shim) ── conduit exe --sudo-client <argv> ──┘
     sends argv/cwd/env + its fds 0/1/2 (SCM_RIGHTS); gets the exit code back
```

### Why "never kept" holds

- The password exists only between arrival and the write to sudo's stdin: one Rust
  `Vec<u8>`, zeroed right after the write. sudo reads stdin one byte at a time, so nothing
  past the newline is consumed and the pipe is still Conduit's control channel afterwards.
- Never in a log, event, file, `state.json`, the phone's offline cache, or a `Debug`
  (`ClientMsg::SudoUnlock` hand-writes `<redacted>`).
- After the unlock, what stays alive is a root PROCESS, not a credential. When it ends,
  nothing remains to reuse.
- A wrong password: sudo prints "Sorry, try again" and waits for another line. Conduit gives
  it exactly one line and closes the pipe, so sudo exits non-zero and the card says "wrong
  password". sudo's own failure logging applies as usual.

### Lifetime

- **Conduit quits or crashes** => the kernel closes the pipe => the helper sees EOF, stops
  accepting, lets running commands finish, then exits. There is no timer.
- **Independently, the helper polls the app's pid + start time every second** (passed as
  arguments) and closes the same way when it is gone. The pipe alone is not trusted: with
  Ubuntu's `use_pty`, a sudo that has a terminal relays stdin through a pseudo-terminal, where
  EOF may never arrive. sudo is also spawned under `setsid`, so it never has a terminal.
- **Shutdown/reboot** => the helper dies with the system. `/run/user/<uid>` is tmpfs.
- **Lock now** (Settings) => Conduit writes `quit` and closes the pipe. Same path.

### Who may use it: process provenance, checked by the root helper

A session id is not a secret, and same-user processes can reach the socket. So the
helper never trusts what a client says:

1. `SO_PEERCRED` on the accepted socket gives the client's pid and uid, from the kernel.
   The uid must be the user's.
2. Conduit GRANTs `(pane pid, pane start time)` for each live session of an unlocked
   project (tmux `#{pane_pid}`). The start time is `/proc/<pid>/stat` field 22, and it
   defeats pid reuse.
3. The helper walks `/proc/<pid>/status` `PPid` up from the client. It must reach a granted
   pane whose start time still matches; otherwise the request is refused. As root, the
   helper reads `/proc` fully.
4. REVOKE when a project is locked or a session is removed. A new session in an unlocked
   project is granted when its pane appears.

Not stopped, as `CLAUDE.md` "Where the local trust boundary lives" already says: a
same-user process that types into a granted pane (`tmux send-keys`) or ptraces a process
inside it. Ubuntu's `ptrace_scope=1` limits the second. This is the same exposure as a
terminal where sudo already has a cached credential, but limited to Conduit's panes.

### Running the command (the helper's child)

- Fork, then `setsid` (its own process group, so a signal reaches the whole job), then dup2
  the client's three fds onto 0/1/2 and `chdir` to the client's cwd.
- sudo's env_reset: `PATH=` Ubuntu's secure_path, `HOME=/root`,
  `USER=LOGNAME=root`, `SHELL=/bin/bash`, `SUDO_USER/SUDO_UID/SUDO_GID/SUDO_COMMAND`, plus
  `TERM`, `LANG`, `LC_*` and `COLORTERM` from the client. Nothing else passes; `-E` is not
  supported.
- The client forwards SIGINT/SIGTERM/SIGHUP/SIGQUIT as messages. If the client disappears
  (an agent's Bash tool timed out and killed it), the helper SIGTERMs the job, then SIGKILLs
  it after 5 s, so no root process outlives its caller.
- Every command goes to `diag` (`sudo-helper ran <argv[0]> for session <id> -> exit N`;
  argv[0] only, since arguments can hold secrets) and to syslog through `logger`, so
  `journalctl` shows it as it would a real sudo.

### The `sudo` shim (`<dataDir>/bin/sudo`, generated, first on the session PATH)

It handles the common forms: `sudo [-u root] [-H] [-n] [--] cmd args...` and `sudo [-n] -v` (run as `true`). `-n` and `-v` are included because agents probe with `sudo -n true` before using sudo; a hand test showed that sending the probe to the real sudo made an agent in an already unlocked project give up. `-n` never raises a card. Anything else falls
through to the real `/usr/bin/sudo`, which then asks as usual (or fails without a TTY): `-i`, `-s`,
`-e`/`sudoedit`, `-l`, `-k`, `-K`, `-S`, `-A`, `-u <other>`, `-E`, and unknown
flags. Exit code 1 with one line ("sudo: Conduit sudo is locked...") is never used. Instead:

- **Helper not running** => the client POSTs `/sudo-unlock?session=<id>` (CLI token, Origin
  refused first) and waits up to 300 s while a card is raised on the desktop and the phone.
  Unlocked => run. Denied, timed out or no one watching => fall through to the real sudo.
- **Running but this project not granted** => the same route raises the short card "Allow
  sudo for <project>?" (no password: the helper is already up). Allow => GRANT.

### Surfaces

- Desktop: `SudoDock.tsx` beside `MachineAskDock` (always visible, not behind the ask gate,
  for the same reason Machines' card is not). Masked field, project + session + command
  name, "Unlock until Conduit quits", Deny. The field is cleared on submit.
- Phone: new server frames `sudoPending {id, sessionId, projectName, command, needsPassword}`
  / `sudoResolved {id, by, ok}` and client frame `sudoUnlock {id, allow, password?}`. Old
  phones ignore unknown frame types (`default:` in `LiveProvider.tsx` and `logic/frames.ts`).
  These are SEPARATE frames, not a new `kind` in `pending`, because an old phone's
  `pending.fromWire` maps an unknown kind to `ask`. The card uses a `secureTextEntry`
  `TextInput`, the value is dropped from state the moment it is sent, and it is never
  written to the offline cache or the phone's diag log. Private sessions are desktop-only
  (`holder_for`). Frozen-protocol entries are added and none are edited.
- Settings -> Sessions -> "sudo for sessions": on/off (default on, Linux), "Unlocked:
  <projects>", **Lock now**. The phone gets Lock in its settings for this computer.

### Tests

- Rust unit: shim/client argv rules, provenance walk on a fake `/proc` tree (granted,
  ungranted, pid reused, uid mismatch), control-line parsing, env reset, the redacted
  `Debug`, and route ordering (Origin, then token).
- Rust integration (unprivileged): run the helper as the normal user on a temp socket;
  the client's fds reach the child, the exit code comes back, an ungranted caller is refused,
  a dropped client kills the job, and stdin EOF ends the helper. No test runs sudo or
  needs root.
- Desktop vitest: card state. Mobile jest: frame parsing and card states, plus a test that
  the password never reaches the offline cache.
- By hand on this machine: an agent runs `sudo apt-get update`, the phone shows a card,
  unlock; a second agent call runs with no card; a terminal outside Conduit still asks; quit
  Conduit and the helper is gone (`pgrep -f -- --sudo-helper`).

## Not covered

- `pkexec`/polkit dialogs (the updater uses `pkexec dpkg -i`) stay desktop-only.
- Interactive `[Y/n]` and other prompts in a bare pane, from the phone: separate change
  (a raw-keys send).
- `sudo -i`/`-s` interactive root shells: they fall through to real sudo.
