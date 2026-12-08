# Hired agents: Conduit Rooms' agent system inside Conduit

Date: 2026-12-08. Status: awaiting approval.

## The short version

- **What:** the Agents section of the sidebar becomes real. Hire an agent (name,
  instructions, persona), chat with it in its own chat, give it schedules. As in Conduit
  Rooms.
- **How:** Rooms' own engine (its Node sidecar) is copied into this repo, compiled to one
  binary with no `node_modules`, and started by Conduit. Rooms' chat screen is copied too
  and drawn with Tailwind. Decided by the founder on 2026-12-08, over porting onto
  Conduit's `root_chat.rs` (cheaper, but not the Rooms experience).
- **Size:** the largest thing added to Conduit in one piece. About 18,000 lines of sidecar,
  9,000 of screen, 2,800 of shared types, all copied; perhaps 1,500 new.
- **Four phases, each ends in something that runs:** the binary boots and answers; Conduit
  starts and stops it; the screen; packaging.
- **First version is macOS only**, and three of the sidecar's tool families are off (below).
- **Biggest risks:** the database driver under the compiled runtime, signing a compiled JS
  binary for notarization, and a private dependency in a public repo. Phase 1 exists to
  hit the first before anything is built on it.

## Intent

The founder finds Rooms' chat better than Conduit's and wants its agents in Conduit:
agents that are their own chat, with schedules. "The truest experience."

## Goals

1. Hire, edit and dismiss an agent, with the model-written draft Rooms offers.
2. A direct chat with each agent that looks and behaves as it does in Rooms: streaming,
   steps, stop, rerun, drafts, earlier messages.
3. Schedules: every N minutes, or daily at a time on chosen weekdays; run now; the report
   lands in the agent's chat.
4. Instructions, persona, notes and memory tabs.
5. It ships inside Conduit's installer. No Node, no `node_modules`, nothing to check out.

## Non-goals (first version)

- Rooms' rooms (multi-lead conversations), project leads, briefs, Work, Docs, Now, the
  in-app browser, Services/connectors. The code comes along (the sidecar is one program)
  but Conduit shows none of it.
- Windows and Linux. The sidecar has never run there and assumes macOS at boot.
- The phone app.
- Moving Conduit's existing rooms (root chats) onto this engine.

## Anti-goals

- **The sidecar must never write inside Conduit's data** (`state.json` and its
  neighbours). It reads `state.json` today and writes nothing there; that stays true and
  a test pins it. An unreadable `state.json` kills every running session.
- **An agent must not type into a Conduit session behind Conduit's back.** Rooms' agents
  can start and message sessions by driving tmux on Conduit's own socket. That bypasses
  the input gate (`write_machine`) and the private-session rules. Off until it goes
  through Conduit's own doors.
- **The sidecar must never outlive Conduit**, and never run when the feature is off.
- **Conduit must start, and everything else must work, when the binary is missing** (a
  build from source without access to the private dependency).
- Tailwind must not restyle anything outside the agent screens.

## Approaches

1. **Bundle Rooms' sidecar, copied into this repo (picked by the founder).**
2. Port the agent system onto `root_chat.rs`. Rejected by the founder: not the Rooms chat.
3. Talk to a Rooms sidecar that happens to be running. Rejected: only works on one machine.

Within 1, the source could stay in the Rooms repo and be pinned. The founder chose to copy
it: the copy in `sidecars/agents/` is now Conduit's, and will drift from Rooms unless one
is retired. Recorded, not solved.

## Decisions the founder made

- Engine source is **copied** into Conduit's public repo.
- Chat screen comes over **as-is with Tailwind 4** added to Conduit.
- **Graph memory (`open-graph-memory`) is included.**

## Design

### What is copied, and where

| From `conduit-rooms` | To Conduit | Notes |
| --- | --- | --- |
| `apps/sidecar/` | `sidecars/agents/` | Whole program. Beside the existing `sidecars/matrix-adapter`. |
| `packages/shared/` | `sidecars/agents/shared/` | Types and routes; imported by the sidecar and by the frontend. |
| `apps/desktop/src` closure of agent chat (98 files) | `src/agents/` | Folder structure kept, so later copies from Rooms are a diff. |

`sidecars/agents/` is its own pnpm project with its own lockfile, as `matrix-adapter` is.
Conduit's root `pnpm install` does not install it.

### The binary

- One executable per platform, built by `sidecars/agents/build` into
  `src-tauri/binaries/conduit-agents-<target-triple>` (Tauri's `externalBin` naming).
- **Runtime: Bun's `--compile`.** Measured on 2026-12-08: Rooms' sidecar compiles as-is in
  0.4 s to 78 MB, then stops at boot with `No such built-in module: node:sqlite`. So the
  build aliases `node:sqlite` to a small shim over `bun:sqlite` that provides the calls the
  code uses (`DatabaseSync`, `prepare` → `get`/`all`/`run`, `exec`, `.changes`; no
  `iterate`, no custom functions, positional parameters only). `open-graph-memory` imports
  `node:sqlite` too and gets the same shim.
  Node's single-executable build is the fallback if the shim cannot be made faithful; it
  was not tried (the attempt was stopped by a permission check).
- **Claude:** the Agent SDK today runs the Claude runtime that sits in its own package
  folder. In one binary that folder does not exist, so `query()` is given
  `pathToClaudeCodeExecutable` — the `claude` Conduit already finds for its sessions,
  passed in by environment variable.
- **Left out of the build:** `playwright-core` (the in-app browser) is stubbed so the
  module resolves and every browser tool answers "not available here".
- Build needs Bun and read access to the private `open-graph-memory` repo. Without either,
  the build is skipped with one line saying so, and Conduit builds without the binary.

### What the sidecar may do inside Conduit

Settings passed by environment, added where the copy does not have them:

| Setting | Value in Conduit |
| --- | --- |
| Data dir | `<Conduit data dir>/agents/` (its `rooms.db`, `memory.db`, `sidecar.json`). Per data dir, so a dev build and the installed app never share one. |
| Conduit data dir | Conduit's own, read only. |
| Port | The first free one in `8559..=8579`, added to `local_ports::CONDUIT_RESERVED` so port mirroring never offers it. Not Rooms' fixed 8530: Rooms may be running. |
| Allowed origins | Conduit's window origins. |
| Parent | Conduit's pid; the sidecar exits when it is gone. |

Switched off by a single `CONDUIT_EMBEDDED=1` check in `main.ts`, so the difference from
Rooms is one place:

- **Session tools** (`start_session`, `message_session`, `read_session`, live terminals,
  hosted sessions, the session watcher, the idle check). No tmux object is built.
- **Machines** (ssh, askpass, Keychain, `~/.ssh`). Conduit has its own Machines.
- **The gate warm-up** (it calls Ollama at boot; the gate is not on the direct-chat path).
- **The browser.**

Left on: agents, direct chats, the scheduler, personas, notes, memory, artifacts, web
search and fetch, the event stream. A hired agent's own access is the web only: no file
reads, no shell. That is Rooms' rule and it is kept.

Memory needs Ollama for embeddings; without it memory reports that and chat still works.

### Conduit's side (Rust)

New `agents_host.rs`, modelled on Rooms' `sidecar.rs`:

- Starts the binary lazily, the first time the Agents section needs it, never at launch.
  Scrubs `npm_config_prefix`, as every spawn here does.
- `agents_endpoint` (async command) returns `{port, token}` read from `sidecar.json`, and
  starts or restarts the sidecar if needed. The token is never logged.
- Stops it on quit, in `prepare_for_update`, and when the feature is switched off. Two
  independent paths, as for the sudo helper: Conduit kills it, and it watches Conduit's pid.
- macOS only (`#[cfg(target_os = "macos")]`); elsewhere `agents_endpoint` answers
  "not available on this system" and the Agents section says so.
- Rust still makes no HTTP calls: the window talks to the sidecar itself.

`tauri.conf.json`: `connect-src` gains `http://127.0.0.1:*`. That is a real widening of
the content security policy (the window may then reach any local port), accepted because
the port is not known at build time; the sidecar still demands its token.

A setting, Settings → General → "Agents", default **on** where the binary exists.

### The screen

- Tailwind 4 through `@tailwindcss/vite`, **without its reset**: only `theme` and
  `utilities` are imported, and Rooms' tokens are defined under `.agents-root`, the element
  every agent screen lives in. Rooms' colour variables are mapped onto Conduit's theme
  variables there, so the three Conduit themes carry through.
- New dependencies in the window: `swr`, `@headlessui/react`, `marked` (Rooms' own).
- The Agents section lists hired agents with Rooms' lettered badge and unread dot; `+`
  opens Rooms' Hire dialog; clicking one opens its chat.
- An agent's chat is a `globalView` (`{ kind: "agent", id }`), covering the workspace as
  Now does. No terminal is unmounted.
- Rooms' `useWorkspace()` is given a thin Conduit-side provider that answers only what the
  agent screens ask of it.
- Parts of the copied closure that lead to things Conduit does not have (the connector
  tab, product dialog, started-session cards, task pills) are cut at the import, each with
  a comment naming what was cut.

### Phases

1. **The binary.** Copy the sidecar and shared types; the sqlite shim; the Claude path;
   the embedded switch; the build script. Done when the compiled binary, with no
   `node_modules` beside it and an empty data dir, hires an agent, answers a message and
   runs a schedule, driven by `curl`.
2. **The host.** `agents_host.rs`, port, endpoint command, lifecycle, CSP, the setting.
   Done when `tauri dev` starts the sidecar on demand and it is gone after quit.
3. **The screen.** Tailwind, the copied components, the sidebar section, the chat view,
   hire, schedules, the four tabs. Done when it is used by hand in the dev app.
4. **Packaging.** `externalBin`, signing and notarization of the binary, the release
   workflow's access to the private dependency. Done when an installed build runs it.

Phase 1 is first because everything else rests on it, and it is where the unknowns are.

## Risks, plainly

1. **The sqlite shim.** 152 `prepare` calls depend on it behaving like `node:sqlite`.
   Rooms' own 47 test files run against it in phase 1; any that fail decide between
   fixing the shim and switching to Node's single-executable build.
2. **Notarization.** A Bun-compiled binary needs JIT entitlements under the hardened
   runtime. Not tried. If Apple refuses it, phase 4 changes runtime.
3. **The private dependency in a public repo.** CI needs a token secret; outside
   contributors cannot build the binary. Mitigated by the build being skippable.
   Its compiled code ships in every installer (the founder's decision).
4. **Two copies of the engine.** Rooms keeps changing; this copy will not follow by itself.
5. **Size.** About 80 MB added to the macOS installer.
6. **The CSP widening** above.
7. **Hard-coded model ids** in the copy (`claude-opus-5-5`, `claude-haiku-5-5`): an agent
   turn spends the user's Claude plan at the top model, on a clock when scheduled.

## Left to the builder

- The shim's internals; the build script's language.
- How `useWorkspace` is satisfied on Conduit's side.
- Exact Tailwind token mapping, matched by eye to Rooms.

## Changed after approval

- **2026-12-08: `open-graph-memory` is vendored**, at the founder's suggestion. It was a
  git dependency on a private repository (risk 3 above), which CI could not install
  without a secret and no outside contributor could install at all. Its source (1,205
  lines, Apache-2.0, no dependencies of its own) is now copied unmodified into
  `sidecars/agents/vendor/open-graph-memory`. Every mention above of a private dependency,
  a CI token, or a build that must skip the engine for lack of access is superseded: the
  engine builds from this repository alone.
