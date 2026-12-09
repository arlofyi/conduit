<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="96" alt="">
</p>

<h1 align="center">Conduit</h1>

<p align="center">
  <strong>Your whole team of coding agents, in one window.</strong><br>
  Run Claude Code, Codex, Gemini and five more side by side as real terminals,<br>
  give every project a Lead that drives them, and keep an eye on all of it from your phone.
</p>

<p align="center">
  <a href="https://github.com/arlofyi/conduit/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/arlofyi/conduit?label=download&color=2ea44f"></a>
  <img alt="macOS, Windows, Linux" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-555">
  <a href="./LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <a href="https://tauri.app"><img alt="Built with Tauri v2" src="https://img.shields.io/badge/built%20with-Tauri%20v2-24C8DB"></a>
</p>

<p align="center">
  <a href="https://github.com/arlofyi/conduit/releases/latest"><strong>Download for macOS, Windows or Linux</strong></a>
  &nbsp;·&nbsp; <a href="#conduit-on-your-phone">Phone app</a>
  &nbsp;·&nbsp; <a href="#build-from-source">Build from source</a>
</p>

![Conduit with three projects: the sidebar, two agents working in split panes, and the right column](docs/screenshots/hero.png)

## Why Conduit

Running several agents at once usually means a wall of terminal tabs, and no idea which one
is waiting on you. Conduit gives each agent a real terminal and puts an IDE, an orchestrator
and a notebook around them.

- **The real CLIs, not a wrapper.** Every session is the agent's own interactive program in
  its own terminal, so `/resume`, your `CLAUDE.md`, your skills and your MCP servers work
  exactly as they do on the command line.
- **You always know who needs you.** Each session wears its agent's logo, ringed with what it
  is doing. Questions and permission prompts surface as cards, on the desktop or the phone.
- **Nothing dies when you look away.** Switch projects, close the window, even quit: agents
  keep running (under `tmux`) and pick up where they left off.
- **Local first.** Your code, conversations and notes stay on your computer. The phone talks
  to it over your own Tailscale network, never through a Conduit server.

## Eight agents, side by side

**Claude Code, OpenAI Codex, Google Gemini, Google Antigravity, OpenCode, Command Code,
Hermes Agent and Conduit Code.** Pick a default, override it per session, and route work by
task: planning to one agent, bulk edits to a cheaper one, with a fallback when a plan's quota
runs out. Usage meters for every account and agent sit in one bar.

Split the workspace left, right, up or down to any depth, drag a session from the sidebar
into a pane, and put two projects side by side. A file the agent names in the terminal opens
in the editor beside it with one click.

## A Lead for every project

Click a project's name and you are talking to its **Lead**: an orchestrator that knows the
project, starts sessions on the right agents, messages them, and reports back as they finish.
It sees what you see, minus anything you marked private.

![A project's Lead in conversation, with cards for the sessions it started](docs/screenshots/lead.png)

## Hire agents, connect services

**Hired agents** are standing helpers with their own chat, persona and schedule: a morning
triage, a weekly dependency check. **Services** (Sentry, Linear, GitHub and 45 more) connect
with a sign-in or a token; your coding agents can then use them without ever holding a token.

## Pages and a browser beside the chat

An agent can answer with a **page**: a plan laid out, options side by side, a diagram. It
opens in a panel beside the chat, sealed off from the network. Next to it sits a **browser**
you and the agent share: it opens sites to check them while you watch, with its cursor on
screen. It uses the Chrome already on your computer; the small driver it needs installs with one click.

![An agent's page open beside its chat](docs/screenshots/page.png)

## Your notes, where your agents work

**Docs** opens your Obsidian vault inside Conduit: Live Preview editing, backlinks, tags,
search and the graph, all on the same files Obsidian uses. Give your agents access per project
and they can read and write notes; every change they make is journalled and one click undoes it.

![The Docs view with a note in Live Preview and the graph beside it](docs/screenshots/docs.png)

## An editor that keeps up

Monaco with language servers for TypeScript, JavaScript and Rust, search and replace across
the project, an outline and Go to Symbol, each change's diff with one-click revert, and blame
for the line you are on. Saves never overwrite a file an agent changed underneath you.

## Everything else

- **Orchestration board.** One canvas across every project, arranged by hand, with an
  attention rail of everything waiting on you.
- **Rooms.** A chat across your projects that can propose work and start sessions once you approve.
- **Machines.** Agents run commands on your other computers over SSH, without ever seeing a key.
- **`conduit` on the command line.** `conduit .` opens a folder; `conduit run --bg` hands a
  slow build to Conduit so the agent stays free.
- **Plugins.** Add pages, panels, commands, themes, agent skills and background services.
  Conduit asks before running one, and again if its files change.
- **Several accounts** per agent, per project or per session, and **private sessions** that
  never leave the computer.

## Conduit on your phone

The companion app (Android and iOS) shows every session as a chat. Answer questions and
permission prompts from anywhere, start new sessions, browse and edit project files, and get
notified when an agent needs you or finishes (Android). It connects to your computer over
Tailscale only. Pairing and build steps: [mobile/README.md](./mobile/README.md).

<p align="center">
  <img src="docs/screenshots/mobile-sessions.jpg" width="260" alt="The phone's Sessions tab, with sessions from several projects">
  &nbsp;
  <img src="docs/screenshots/mobile-chats.jpg" width="260" alt="A session read as a chat on the phone">
</p>

## Install

Download the latest release from the [Releases page](https://github.com/arlofyi/conduit/releases/latest):

| System | File |
| --- | --- |
| macOS 13 or later (Apple silicon and Intel) | `Conduit_<version>_universal.dmg` |
| Windows 10/11 (x64) | `Conduit_<version>_x64_en-US.msi` |
| Ubuntu / Debian | `Conduit_<version>_amd64.deb` (or the `.AppImage`) |
| Android | `conduit-mobile-<version>-b<build>.apk` |

You need at least one agent CLI installed; the welcome screen finds what you have and can
install the rest. Conduit then updates itself (see [Updating](#updating)).

> The Windows installer is not code-signed yet, so SmartScreen warns on first install, and
> hired agents, services and project Leads need Smart App Control turned off. Everything
> else works with it on.

## Privacy

Conduit runs on your computer. It sends one anonymous usage ping, which you can read in full
and turn off under **Settings → Privacy** (`DO_NOT_TRACK` is honoured too). Diagnostics and
logs never leave the computer.

## Build from source

```bash
pnpm install
pnpm tauri dev
```

**Requirements:** [Rust](https://rustup.rs) + [Node](https://nodejs.org) (with
[pnpm](https://pnpm.io)) + at least one supported agent CLI on your `PATH`, plus `git` and
`curl`. Hired agents and services also need the agents engine, built with
[Bun](https://bun.sh): `cd sidecars/agents && bun run build.ts`. On macOS you'll also need the
Xcode Command Line Tools; on Windows, the MSVC toolchain (`rustup`
`stable-x86_64-pc-windows-msvc` plus the Visual Studio C++ Build Tools with the Windows SDK);
on Linux, the WebKitGTK development packages (see [Linux](#linux) below).

> Run a development build beside an installed Conduit with
> `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev pnpm tauri dev`, so the two keep separate data.

## Build a distributable

```bash
pnpm tauri build          # → src-tauri/target/release/bundle/macos/Conduit.app
```

This is an **unsigned** local build — macOS Gatekeeper will want a right-click → Open
the first time (or `xattr -dr com.apple.quarantine Conduit.app`).

A `.dmg` is opt-in (its styling step needs a GUI/Finder session, so it doesn't run in
headless/CI):

```bash
pnpm tauri build --bundles dmg
```

<details>
<summary>Universal binary &amp; code signing / notarization</summary>

```bash
# Universal (Apple Silicon + Intel)
rustup target add x86_64-apple-darwin aarch64-apple-darwin
pnpm tauri build --target universal-apple-darwin

# Signed + notarized (needs an Apple Developer account; read from env, never committed)
export APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)"
export APPLE_ID="you@example.com"
export APPLE_PASSWORD="app-specific-password"   # appleid.apple.com → App-Specific Passwords
export APPLE_TEAM_ID="TEAMID"
pnpm tauri build
```

The app is non-sandboxed (it spawns shells/PTYs and `git`), so no special
entitlements are required. Notifications use `osascript` and need no usage strings;
to attribute them to the app on a signed build, switch the macOS branch of
`src-tauri/src/notify.rs` to `tauri-plugin-notification`.

</details>

### Windows

One-time toolchain setup (via [winget](https://learn.microsoft.com/windows/package-manager/)):

```powershell
winget install Rustlang.Rustup
winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
rustup default stable-x86_64-pc-windows-msvc
```

The default `app` bundle target is macOS-only, so pass `--bundles nsis` (a Windows `.exe`
setup) or `msi`:

```powershell
pnpm tauri build --bundles nsis   # into src-tauri/target/release/bundle/nsis/Conduit_<ver>_x64-setup.exe
```

This is an **unsigned** local build, so SmartScreen may warn on first run ("More info"
then "Run anyway"). Sessions spawn through `cmd.exe`, so the agent CLIs (`claude.cmd`
and friends) just need to be on your `PATH`.

### Linux

Conduit runs on x86_64 Linux. Each release carries a `.deb` for Debian, Ubuntu and their
derivatives, and an `.AppImage` for other distributions. Both need WebKitGTK 4.1, which means
Ubuntu 22.04, Debian 12 or newer. Install the `.deb` with:

```bash
sudo apt install ./Conduit_<version>_amd64.deb
```

The release `.deb` is built on Ubuntu 22.04, so it runs there and on everything newer. Before
release it was installed through apt and started on Ubuntu 22.04, 24.04 and 25.10, Debian 12
and 13, and Linux Mint 22, under X11 and natively under Wayland. The GUI end-to-end suite
passes on Ubuntu 22.04. The main target is Ubuntu LTS under GNOME on Wayland.

To build it yourself, build on the oldest release you will install on: a `.deb` built on
24.04 links glibc 2.39 and will not start on 22.04. One-time setup on Ubuntu/Debian:

```bash
sudo apt install build-essential curl wget file git pkg-config tmux \
  libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

Build and install:

```bash
pnpm tauri build --bundles deb    # → src-tauri/target/release/bundle/deb/Conduit_<ver>_amd64.deb
sudo apt install ./src-tauri/target/release/bundle/deb/Conduit_*_amd64.deb
```

Install with `apt`, not `dpkg -i`: the package depends on `curl` (every agent hook posts
through it, so without it sessions never show a status) and recommends `tmux` and `git`,
and only `apt` pulls those in. Conduit then appears in the app grid; the binary is
`conduit-tauri` on your `PATH`.

**What works on Linux** — the same as macOS, through the same code paths:

- **Sessions** run in a real PTY through your login shell (`$SHELL`, else your account's
  shell from `/etc/passwd`, else `bash`), so nvm and `~/.local/bin` are on `PATH` and agent
  detection finds the same binaries your terminal does.
- **Sessions survive a restart** under `tmux` (Settings → General), exactly as on macOS, and
  resume their conversation. Without `tmux` installed, Conduit offers the `apt` command.
- **Phone access** over Tailscale: install Tailscale's Linux package, run `sudo tailscale up`
  once, then pair from Settings → Mobile. Conduit reads `tailscale status` without root and
  listens on your Tailscale address only. There is no Tailscale app to open on Linux, so the
  Mobile panel tells you the command instead.
- **Plan usage** reads Claude Code's `~/.claude/.credentials.json` — no keychain prompt.
- **Memory budget** reads `/proc/meminfo`; **port mirroring** reads `ss`.

**Differences from macOS:** "Reveal in Finder" becomes **Open containing folder**
(`xdg-open` cannot select a file); the window uses your desktop's own title bar; there is
no Tailscale app button. If the window opens **blank** under Wayland (a known WebKitGTK
issue on some Intel and NVIDIA drivers), start it once with
`WEBKIT_DISABLE_DMABUF_RENDERER=1 conduit-tauri` — and please open an issue saying which
GPU.

**Choosing accounts.** Register accounts (work / personal / …) in
_Settings → Agent accounts_ and assign them per session, per project, or globally —
no environment variables needed. For a headless default you can still set
`CONDUIT_CLAUDE_CONFIG_DIR` to a `.claude` folder; Conduit exports it as
`CLAUDE_CONFIG_DIR` to sessions that have no account assigned.

## Updating

Conduit updates itself on macOS, Windows and Linux. It checks GitHub Releases in the
background (and on demand under **Settings → About → Check for updates**); when a newer
release exists, a notice offers **Install & Relaunch**. Every update is minisign-verified
before it installs, and the macOS build is Developer ID–signed and notarized. Running
sessions are stopped cleanly first and come back after the relaunch.

On **Linux** a release `.deb` updates in place: **Install & Relaunch** asks for your
password through the system's polkit dialog and installs the new package with `dpkg`. The
AppImage replaces itself.

> macOS builds older than 0.5.0 have no updater: download a release once by hand from the
> [Releases page](https://github.com/arlofyi/conduit/releases). Every version after that
> updates in place.

## How it works (for contributors)

| Concern                                                       | Where                                               |
| ------------------------------------------------------------- | --------------------------------------------------- |
| PTY manager — spawn / write / resize / keep-alive / re-attach | `src-tauri/src/pty.rs`                              |
| Project/session/account store + layout persistence (JSON)     | `src-tauri/src/store.rs`                            |
| Agent provider adapters — per-CLI spawn / detect / hooks / MCP | `src-tauri/src/agent.rs`                           |
| Hook HTTP listener + per-agent hook/plugin installer          | `src-tauri/src/hooks.rs`                            |
| Conductor fleet — status mirror + MCP tools                   | `src-tauri/src/fleet.rs`, `src-tauri/src/fleet_mcp.rs` |
| Task board (Kanban) — `.conduit/` files, `task_*` MCP, stage-gate | `src-tauri/src/tasks/*.rs`, `src-tauri/src/fleet_mcp.rs` |
| Continuity coordination — bundled plugin + read-only view     | `src-tauri/src/continuity.rs`, `src-tauri/src/continuity_read.rs` |
| Claude **service** status (status.claude.com)                 | `src-tauri/src/claude_status.rs`                   |
| Claude **usage** — local consumption + per-account plan limits | `src-tauri/src/claude_usage.rs`                    |
| Antigravity **usage** — quota pools + conversation capture    | `src-tauri/src/agy_usage.rs`                        |
| Command Code **usage** + config GUI                           | `src-tauri/src/commandcode_usage.rs`, `src-tauri/src/commandcode_config.rs` |
| Agent **routing** — task kind → ordered agent/model chain     | `src-tauri/src/routing.rs`, `src/routing.ts`        |
| Usage meter semantics (shared by the panel and the router)    | `src/usageRows.ts`                                  |
| Pure workspace-layout transforms (split/move/repair/drag)     | `src/layout.ts`                                     |
| Global orchestration board — geometry, sections, undo, attention | `src/canvas.ts`, `src/canvasHistory.ts`, `src/canvasAttention.ts`, `src/terminalZoom.ts` |
| Orchestration board UI — canvas, sections, rail/edge pips     | `src/components/CanvasView.tsx`, `src/components/CanvasSection.tsx`, `src/components/CanvasRail.tsx` |
| Local LLM servers — detect / list models / tool-call probe    | `src-tauri/src/local_llm.rs`                       |
| Per-agent model endpoints, endpoint pool, OpenRouter spend    | `src-tauri/src/store.rs`, `src/providers.ts`, `src-tauri/src/openrouter_usage.rs` |
| Hermes Agent adapter (managed config overlay)                 | `src-tauri/src/hermes.rs`                           |
| Agent tab (memory, skills, MCP)                               | `src-tauri/src/agent_profile.rs`, `src/components/AgentPanel.tsx` |
| Claude Code IDE integration (diff review, selections)         | `src-tauri/src/ide_host.rs`, `src/components/DiffReviewOverlay.tsx` |
| Root chat (HQ) + dispatch proposals                           | `src-tauri/src/root_chat.rs`, `src-tauri/src/root_mcp.rs`, `src-tauri/src/proposals.rs` |
| Session lifecycle — launch rule, idle auto-stop               | `src/sessionLifecycle.ts`, `src-tauri/src/agent_activity.rs` |
| Question / permission cards (`/ask`, `/permission` hooks)     | `src-tauri/src/asks.rs`, `src-tauri/src/broker.rs`, `src-tauri/src/hooks.rs` |
| Continuity view — map, tables, live watch                     | `src-tauri/src/continuity_graph.rs`, `continuity_tables.rs`, `continuity_watch.rs` |
| `conduit` CLI — `/open` route + generated shim                | `src-tauri/src/cli_open.rs`, `src-tauri/src/cli_shim.rs` |
| Mobile bridge (WebSocket over Tailscale), pairing, devices    | `src-tauri/src/bridge.rs`, `pairing.rs`, `mobile_devices.rs`, `tailscale.rs` |
| Phone views: projects, files, usage, session options, Antigravity chats | `src-tauri/src/bridge_view.rs`, `phone_fs.rs`, `phone_usage.rs`, `session_options.rs`, `agy_transcript.rs` |
| Port mirroring (local web apps on the phone)                  | `src-tauri/src/local_ports.rs`, `src-tauri/src/port_tunnel.rs` |
| Phone app (Android + iOS)                                     | `mobile/` (see `mobile/README.md`)                  |
| Git metadata + branch graph data                              | `src-tauri/src/git.rs`                              |
| Read/write filesystem (tree, editor, search)                  | `src-tauri/src/fsops.rs`, `src-tauri/src/text_search.rs` |
| Notifications                                                 | `src-tauri/src/notify.rs`                           |
| App entry, commands, window/bundle config                     | `src-tauri/src/lib.rs`, `src-tauri/tauri.conf.json` |
| Workspace state + Tauri command bridge                        | `src/store.ts`                                      |
| Workspace UI (groups, tabs, tree, editor, graph)              | `src/components/*`, `src/App.tsx`                   |
| Routing (typed hash routes, back/forward)                     | `src/router/*`, `src/routeMirror.ts`                |
| Pages (one mounted per route)                                 | `src/pages/*`                                       |
| Theme (palette + ANSI)                                        | `src/theme.css`, `src/components/GitGraph.tsx`      |

**The load-bearing trick:** one page is mounted at a time, and a terminal's `claude`
process is owned by the Rust side, so it keeps running when its page is not on screen.
Coming back to a session re-attaches to the running process and repaints it. Within a page,
terminals are positioned purely by CSS (percentages derived from group weights) and never
reordered or reparented, which is what lets you split, move and rearrange groups cleanly.
State persists to `~/Library/Application Support/ConduitTauri/state.json`
(`%APPDATA%\ConduitTauri\state.json` on Windows).

## Tech

Tauri v2 (Rust) · React 19 + TypeScript + Vite · `@xterm/xterm` (WebGL renderer, canvas fallback) ·
`monaco-editor` · `portable-pty` · `tiny_http` (hook listener) ·
`rusqlite` (Continuity read) · `tauri-plugin-{dialog,notification,window-state}`.

## Changelog

See [CHANGELOG.md](./CHANGELOG.md) for the full release history.

## Contributing

Issues and PRs welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE) © uziiuzair
