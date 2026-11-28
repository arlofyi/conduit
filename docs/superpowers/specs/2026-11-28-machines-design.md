# Machines: agents run commands on other computers, through Conduit

Date: 2026-11-28. Branch: `feat/machines`. Status: approved 2026-11-28, built on this branch.

## Intent

The user works across several computers, most of them on a tailnet, some that still need
a key file or a password. Today an agent that should do something on one of them either
cannot, or has to be handed a credential.

Machines removes the credential from the agent. A machine is a named computer Conduit
knows how to sign in to. An agent names a machine and a command; Conduit signs in over
SSH, runs it, and hands back what it printed and its exit code. The agent never sees a
key or a password, and every command is written down.

This was built first in conduit-rooms (its `specs/conflicts.md`, C152 and C153, and
`apps/sidecar/src/machines/`). This design ports that feature to Conduit, then gives
agents a way to call it (an MCP server) and a way to know it exists (Agent Skills).

This is NOT the "SSH machines" step declined on 2026-11-17. That one hosted a whole
session on another computer and needed the PTY holder process. This one runs one command
at a time from this computer and needs neither.

## Goals

- A list of machines in Settings, each with: name, host, user, port, how to sign in,
  ask-first switch, and the projects that may use it.
- Three ways to sign in: `own` (whatever `ssh` on this computer already does: Tailscale
  SSH, ssh-agent, `~/.ssh/config`), `key` (one private key file), `password` (kept in
  the macOS Keychain).
- A picker that lists the tailnet's computers, read from the Tailscale already here.
- Two MCP tools, `list_machines` and `run_on_machine`, served to Conduit sessions.
- A log of the latest commands per machine, with output, visible in Settings.
- Ask-first: a machine can require the user's yes before each command.
- Agent Skills, shipped inside Conduit, that tell a Claude session it runs inside
  Conduit (and where the `conduit` manual is) and how to use Machines.

## Non-goals

- Hosting a session, a terminal or a PTY on another machine.
- File transfer, port forwarding, or an interactive remote shell.
- Finer rules than ask-first (for example "read-only commands pass").
- MCP delivery to agents other than Claude and Command Code. See "Delivery per agent".
- Reaching the MCP server from outside Conduit (Claude Desktop and the like).
- A `conduit` CLI verb for machines. The shared-name contract with Conduit Code is not
  touched.
- Password sign-in on Windows or Linux.
- A machines page on the phone.

## Anti-goals

- A credential, or anything it can be derived from, reaching an agent, a log line, the
  frontend, `state.json`, or the phone.
- A machine an agent's project was not given being visible to it in any way, including
  through a different error message.
- A private session (`silo` or `local_only`) sending work to another computer.
- A corrupt machines file costing running sessions (the orphan-sweep rule).
- Writing to any agent's user-level config or skills directory.

## What this is and is not, said plainly

Every Conduit agent already has a shell on this computer, as the user, and can type
`ssh` itself. So Machines is not containment. What it adds: machines the agent could not
otherwise reach (password machines, and any machine without handing over a key), a
record of what was run, and the ask-first gate. The Settings page says so in one line.

On 2026-11-17 `conduit run` was made a CLI and not an MCP tool, so the agent's own
command rules would still apply. `run_on_machine` is an MCP tool by the user's choice
(2026-11-28). It is not a full bypass: Claude's own permission prompt still fires for an
MCP tool, and the user can allow or deny `mcp__conduit-machines__run_on_machine` in
their own settings. Conduit must NOT add this server to `--allowedTools`. The guards
Conduit adds are the per-machine project list and ask-first.

## Approaches considered

1. **Claude first, a seam for the rest. (Chosen, 2026-11-28.)** The machines server is
   merged into the per-session `--mcp-config` file Claude sessions already get; skills
   ship in bundled plugin directories passed with `--plugin-dir`; Command Code gets the
   server where its worktree `.mcp.json` is already written. Other agents get nothing
   until each one's per-session MCP path has been measured. Small, touches no user file.
2. **All eight agents at once.** Needs a spike per agent, and several only read MCP
   servers from user-level config Conduit refuses to edit. Slow, and likely to break
   silently.
3. **A stdio bridge, `conduit mcp`.** Uniform, but each agent has to be registered by
   hand, and a new CLI verb means a contract bump in the conduit-code repo as well.

For the server itself, one way: a third in-app MCP server, separate from `fleet_mcp.rs`
and `root_mcp.rs`. One authorizer serving two shapes is what produced the earlier
cross-project leak; the three share no `authorize()`.

## Design

### Data

`machines.rs` owns `<dataDir>/machines.json`, never `state.json`. Same rules as
`mobile-devices.json`: an unparseable file is set aside as `.bak.<secs>-<8 hex>` and
defaults load; if it can neither be read nor set aside, every write is refused so the
original survives. Atomic write (temp file, rename).

A machine: `id` (uuid), `name`, `host`, `user`, `port`, `signIn` (`own|key|password`),
`keyPath`, `askFirst`, `projectIds`, `createdAt`. `signIn` is a persisted string enum
and must degrade through `PersistedEnum` (unknown value reads as `own`).

Rules, ported from Rooms:
- `name` is normalized: lowercase, runs of non-alphanumerics become `-`, trimmed, at
  most 40 characters, unique. It is what an agent types.
- `host` matches `^[A-Za-z0-9_][A-Za-z0-9._:-]{0,252}$` and `user` is empty or
  `^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$`, so neither can be taken for an ssh option.
- `port` is absent or 1..=65535.
- `key` needs a `keyPath` that exists (a leading `~/` is expanded).
- `allProjects` (added 2026-11-28 at the user's request, after trying the build) is true
  for a new machine: every project may use it, including ones added later. With it off,
  `projectIds` decides, and an empty list means nobody. The original design started every
  machine at nobody.

The run log is separate from the machines file (builder's choice of file layout), keeps
the latest 200 runs per machine, and stores at most 16 KB of output per run (the end of
it). A run: `id`, `machineId`, `sessionId`, `projectId`, `command`, `state`
(`waiting|running|done|failed|refused`), `exitCode`, `output`, `startedAt`, `endedAt`.
A run still `waiting` or `running` at startup is ended as `failed`.

### Signing in

Conduit drives the system `ssh` binary, no SSH library, so tailnet names, Tailscale SSH,
jump hosts, ssh-agent and `known_hosts` behave as they do in the user's terminal.

Arguments, in order: shared options, sign-in options, `-p`/`-l` when set, `--`, host,
then the command as ONE argument (no local shell reads it).

- Shared: `-T`, `ConnectTimeout=10`, `StrictHostKeyChecking=accept-new` (a new host key
  is taken on first sight, a changed one refused), `ServerAliveInterval=15`,
  `ServerAliveCountMax=3`, and on unix `ControlMaster=auto`,
  `ControlPath=~/.ssh/conduit-%C`, `ControlPersist=600`. The control path is in `~/.ssh`
  because a socket path may not pass 104 characters and the data dir uses most of them.
  Windows OpenSSH has no ControlMaster; those three are left out there.
- `own`: `BatchMode=yes`.
- `key`: `BatchMode=yes`, `IdentitiesOnly=yes`, `-i <path>`.
- `password`: `PubkeyAuthentication=no`,
  `PreferredAuthentications=password,keyboard-interactive`, `NumberOfPasswordPrompts=1`,
  with env `SSH_ASKPASS=<dataDir>/machine-askpass.sh`, `SSH_ASKPASS_REQUIRE=force`,
  `CONDUIT_MACHINE_ID=<id>`.

stdin is closed. Output (stdout and stderr together) keeps its last 64 KB, cut on a
UTF-8 boundary, with a line saying the start was dropped. Timeout: 60 s by default, the
caller may ask for 1..=600. On timeout SIGTERM, then SIGKILL after 2 s. ssh's exit 255
means the connection failed, and its output is mapped to a plain reason (`why_not`:
refused sign-in, changed host key, unknown name, no answer, connection refused).

**Tailscale SSH check mode.** When stderr's first 4,000 characters contain a whole line
`# To authenticate, visit: https://login.tailscale.com/...`, Conduit opens that page in
the browser, adds 120 s to the deadline, and strips Tailscale's three notice lines from
the output. Only `login.tailscale.com` is ever opened.

**Password.** macOS only. Written with `security -i` reading
`add-generic-password -a <id> -s "Conduit machine" -U -w <hex>` on stdin (never on a
command line), stored as hex because `security` prints non-ASCII passwords as hex with
no way to tell afterwards. Conduit only writes and deletes it. It is read back solely by
the generated askpass script (0700), which answers only a prompt containing `assword`
(so it can never answer "continue connecting?") and pipes
`security find-generic-password -w` through `xxd -r -p`. The password is never in
Conduit's memory after the save call, and is never returned to the frontend; the UI gets
`hasPassword`. On Windows and Linux creating a `password` machine is refused with a
reason.

Changing a machine, its password, or removing it closes its kept connection
(`ssh -O exit`). Quit and `prepare_for_update` close them all, best effort.

### Who may use a machine

A machine lists project ids. A session may use a machine when all of these hold, checked
at CALL time, not at spawn:
1. the session exists in the store,
2. it is not private (`silo || local_only`, the same predicate as
   `bridge_view::session_is_private`),
3. the machine has `allProjects`, or its own project's id is in the machine's `projectIds`.

A machine the caller may not use answers exactly as one that does not exist.

### The MCP server

`machines_mcp.rs`: an in-app HTTP MCP server on the first free port in 8517..=8537
(clear of hooks 8423..=8443, bridge 8455..=8474, fleet 8475..=8495, root 8496..=8516).
The range joins `local_ports::CONDUIT_RESERVED`. Same skeleton as `fleet_mcp.rs` (POST
only, 405 on GET, idempotent `initialize`, one thread per request), server name
`conduit-machines`.

URL: `http://127.0.0.1:<port>/mcp?session=<session id>&key=<key>`.

- The fleet server trusts the session id alone. This one runs commands with stored
  credentials, so it also wants a key: `HMAC-SHA256(install secret, session id)`, hex.
  The install secret is 32 random bytes in `<dataDir>/machines-secret` (0600), made on
  first use. Derived rather than random-per-spawn so a still-running agent re-attached
  after a Conduit restart keeps a valid URL. Compared in constant time.
- A request carrying an `Origin` header is refused first, before the key is looked at
  (a web page must never reach it, and the route must not be a key oracle).
- The key and the secret are never logged (Secrets rule; `diag::redact` is a second
  line of defence, not the first).

Tools:

- `list_machines` — no arguments. One line per usable machine: name, `signed in as
  <user>` when set, `reachable now`/`offline now` when it is on the tailnet, `the person
  is asked before each command` when ask-first. Empty list says so.
- `run_on_machine` — `machine` (string), `command` (string, at most 4,000 characters),
  `timeout_seconds` (optional, 1..=600). Returns `Ran on <m> and succeeded (exit 0).`
  or `and failed (exit N).` followed by the output; or `The command did not finish on
  <m>. <reason>`; or `Not run on <m>. <why> Do not try another way around: tell the
  person what you wanted to run and why.` The agent is handed the last 12,000 characters
  of output.

Tool descriptions carry the rules an agent must know, ported from Rooms: Conduit signs
in, never ask for or type a credential; nobody is at a keyboard there, pass the flags
that stop a prompt; read before you change, do not delete, overwrite, restart or deploy
unless asked for exactly that; each call is a fresh shell in the home folder, join steps
with `&&`; cut off after 60 s unless asked, 10 minutes at most, longer work goes in the
background there (`nohup`, `tmux`). The numbers in the text are formatted from the
constants that enforce them, and a test pins it.

A password machine with no password saved refuses with a message that sends the agent to
the person.

### Ask-first

A run on an ask-first machine is recorded `waiting` and held until the user answers, up
to 300 s. No answer or "no" ends it `refused`. A machine removed while a run waits ends
that run and nothing is sent.

**As built (2026-11-28): its own card, on the desktop only.** The plan was to reuse the
permission registry (`broker.rs`) as `agy_prompts.rs` does. Reading it ruled that out:

- A broker card is raised only while the ask gate is open (`hooks::card_holder`), and
  the gate needs the Continuity view enabled. With it off, the default, nobody could be
  asked and every command on an ask-first machine would be refused.
- `permissionsToShow` hides a permission for the terminal in front of the user, because
  Claude's own dialog is asking there. Nothing else asks about a machine command, so a
  hidden card would be a command nobody can approve.

So `machines.rs` keeps its own waiters (run id -> a channel), `machines_waiting` and
`machine_answer` are the commands, and `MachineAskDock` draws the card in `.hold-dock`
whenever a run is waiting, whatever is in front. The phone does not get the card: a new
card there means a new bridge frame type, which is its own change to the frozen
protocol.

Anything other than an explicit yes is a refusal. After the wait the machine is read
again, so one removed, or taken from the caller's project, while the command waited
sends nothing.

### Delivery per agent

A session gets the server only when it is a real agent session (not `shell_only`), it is
not private, and its project is on at least one machine's list at spawn time. A project
added to a machine later reaches a session at its next start. (The call-time check still
decides every call, so a project removed from a machine loses access at once.)

- **Claude.** `agent::session_mcp_config_json` grows from one optional fleet block to a
  list of extra blocks; the machines block is one of them. With an allowlist the
  generated file already exists and stays strict. With no allowlist and no fleet block,
  a config file is now written just for machines, and it is NOT strict.
- **Command Code.** `fleet::write_project_mcp_config` adds the machines entry to the
  worktree `.mcp.json` it already writes. Never the shared project root.
- **Everyone else.** `ProviderAdapter` gets no new guess. Their sessions have no
  machines tools, and the Settings page says which agents do.

### Agent Skills

Two bundled plugin directories under `src-tauri/resources/`, listed in
`tauri.conf.json` resources, resolved and stripped of a `\\?\` prefix exactly as the
continuity plugin dir is:

- `conduit-plugin/` — one skill, `conduit`. Says: you are running inside Conduit; the
  `conduit` command exists; run `conduit --skill` for its manual. It points at the
  manual instead of copying it, so `cli_shim::SKILL` stays the one tested source.
  Attached to every real Claude session.
- `conduit-machines-plugin/` — one skill, `machines`. When to reach for
  `list_machines`/`run_on_machine`, the same working rules as the tool description, and
  what to do on a refusal. Attached only when the machines server is.

Neither plugin declares an MCP server (the URL is per session, so it rides
`--mcp-config`) or a hook. `pty.rs` takes a list of plugin dirs in place of the single
optional one; a test pins that continuity alone renders exactly as before.

Command Code gets the tools and no skill; the tool descriptions carry the rules.

### Settings

Settings → Devices → Machines (`MachinesPanel.tsx`, pure rules in `src/machines.ts`
with a colocated test; `Dropdown.tsx`, no native controls).

```
Machines
Agents run commands on these through Conduit and never hold the key or password.
An agent can already use ssh from its own shell; this adds the record and the
machines it could not reach.

  workshop        arlo-workshop.tail1234.ts.net     online     Ask first
  db-staging      10.0.4.12 as deploy               password   2 projects
  [ + Add machine ]  [ From your tailnet... ]

workshop
  Name / Where it is / Sign in as / Port
  Sign in:  (•) As ssh on this computer does   ( ) A key file   ( ) A password
  [x] Ask me before each command
  Projects that may use it:  [conduit] [arlo] [+]
  [ Try the connection ]   Signed in as uzair on workshop.
  Recent commands
    14:02  conduit / session-2   df -h          exit 0   >
    13:51  conduit / session-2   systemctl ...  refused  >
```

Tauri commands, all `#[tauri::command(async)]`: list, create, update, remove, set and
forget password, check, runs, tailnet. One event, `machines-changed`. "Try the
connection" runs `echo "Signed in as $(whoami) on $(hostname)."` with a 30 s limit, is
logged with no session, and never asks first.

The tailnet list comes from `tailscale.rs` (read-only calls only; extend its parser for
OS, online, last seen and the Tailscale SSH flag if they are not already read).

### Constraints carried from the codebase

- No new HTTP client, no SSH crate, no async runtime. HMAC and SHA-256 use what the
  crate already has; add a dependency only if nothing does.
- Unix-only pieces are cfg-gated, and the Windows CI leg must compile and lint the rest.
- Errors go through `diag`, never `eprintln!`. No command text, output, password or key
  is passed to `diag`.
- Tests fork a stand-in `ssh` script; they run one at a time for the reason
  `tests/cli_jobs.rs` does.
- `CHANGELOG.md` bullets under `## Unreleased`; no version bump. A new CLAUDE.md
  section, "Where Machines lives".

## To measure before building on it

1. How long Claude Code waits on an HTTP MCP tool call with no bytes. A call can
   legitimately take 300 s (ask) + 600 s (run) + 120 s (approval). If Claude gives up
   sooner, the ceilings come down to fit, as a `const` assert like the ask ceilings.
2. That a non-strict `--mcp-config` holding only the machines server leaves the user's
   own MCP servers and the repo's `.mcp.json` loaded.

Already measured (2026-11-28, `claude --help`): `--plugin-dir` is repeatable
(`--plugin-dir A --plugin-dir B.zip`), so two bundled plugin directories plus
continuity's are three flags, no merging.

## Answers from the builder check

- **The broker card's text.** `broker::permission_summary` shows a command only for the
  tool name `Bash` (its `command` field); any other tool name is shown as the bare name.
  A machine ask is therefore registered with a tool name that reads as what it is and a
  summary of `<machine>: <command>`. If that needs `permission_summary` to learn one new
  tool name, add it there with a test; do not register the ask as `Bash`, which would
  tell the user the command runs on this computer.
- **Cancellation.** `turn_moved_on` (stop, prompt, sessionend) cancelling a waiting
  machine ask is intended, and ends the run `refused`.
- **HMAC.** The crate has `sha2` and no `hmac`. HMAC-SHA256 is written by hand over
  `sha2` (about fifteen lines) and pinned by an RFC 4231 test vector. No new dependency.
- **Plugin dirs.** `pty.rs` threads one `Option<String>` today; it becomes a list on
  both the POSIX and Windows script builders, and `lib.rs`'s spawn path fills it.
- **Tailscale fields.** `tailscale.rs` already reads OS and Online. Last-seen and the
  Tailscale SSH flag are not read; take the field names from a real
  `tailscale status --json` on this computer, every field optional, and leave the SSH
  badge out when the field is absent.

## Left to the builder

File layout of the run log; how the ssh runner is injected for tests;
exact wording of UI copy and tool text within the rules above; whether ask-first rides
the broker or the fallback card.

## Calls made without asking

- Access is by project, not by agent kind or by session.
- Private sessions get no machines.
- Ask-first cards are on the desktop only (see "Ask-first": the broker reuse did not
  hold up).
- A new machine asks first by default in the form. Rust's default stays off, so a file
  written by hand without the field does not start asking.
- The server URL carries a derived key and refuses `Origin`; fleet's does neither.
- Two plugin directories, so the machines skill costs nothing in a session with no
  machines.
- Conduit does not pre-allow the tools; Claude's own permission prompt stays.
