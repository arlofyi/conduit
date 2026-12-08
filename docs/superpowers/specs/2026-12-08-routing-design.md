# Real routing, with terminals that survive a page change

Date: 2026-12-08. Branch: `feat/routing`. Status: approved by the founder 2026-12-08.

## Intent

Conduit has no router. A "page" is a set of store flags, and changing page hides one
subtree with `display: none` and shows another. The founder does not want page changes to
be overlays: a page change should be a real change of what is mounted, driven by a route.

The overlays exist for one reason: a terminal's xterm instance is created and disposed by
a React effect, so unmounting the page would dispose every terminal on it. This design
removes that reason, then builds the router on top.

## What the code does today (read 2026-12-08, not yet exercised)

- `src/App.tsx:1282-1321`: `WorkspaceCenter` and `RightColumn` are always mounted and
  hidden by `coverActive`. Root chat and the Now/Work/Docs views render beside them.
- Current page is derived from five store fields: `selectedProjectId` (80 references in
  17 files), `selectedRootChatId` (26), `globalView` (22), `canvasOpen` (22),
  `centerMode` (21). Precedence is the order of JSX branches. About ten store actions
  each clear `selectedRootChatId` and `globalView` by hand.
- `src/components/Terminal.tsx:278-652`: one `[]` effect creates the xterm and its cleanup
  disposes it. The cleanup does not call `pty_kill`.
- `src-tauri/src/pty.rs:424-438`: `pty_spawn` for a session that is already running swaps
  in the new output channel and nudges the window size so the program repaints. This is
  the path a profile window closing and reopening already uses.
- `pty.rs:804-815`: with no channel (`sink == None`) the reader keeps running and keeps
  filling the 256 KB output ring and the scrollback snapshot. A channel whose webview side
  is gone is only detached after 2000 failed sends; a channel whose JS callback still
  exists is never detached, so its output keeps crossing IPC and is dropped in JS.
- Sessions are started by mounting: the eager-restore effect (`Terminal.tsx:774-784`) and
  the lazy-mount filter (`WorkspaceCenter.tsx:346-355`) mount a `TerminalView` so that its
  effect calls `pty_spawn`. Fleet workers, `session_start`, launch resume and
  restore-on-open all depend on that.
- Status does not depend on xterm. Rust derives it from hooks (`fleet.rs`); the frontend
  `live` map is filled by app-level listeners (`App.tsx:341`, `464`).

So the PTY already outlives its xterm. The rule in `CLAUDE.md` ("never unmount an xterm,
it kills the PTY") is stricter than the code.

## Goals

1. One value says what page is showing: a typed route held in browser history.
2. A page change mounts the new page and unmounts the old one. No page is hidden by CSS.
3. Leaving a page never stops, restarts or reflows a session. Coming back shows the
   session's current screen and its scrollback still works.
4. A session can start and run with no terminal mounted anywhere.
5. Back and forward work (keyboard, mouse buttons, menu).
6. Only terminals on the current page hold an xterm, a buffer and a renderer context.

## Non-goals

- Settings, the command palette and dialogs stay modals. (Settings is being rebuilt in
  `feat/settings-rooms`; routing it is a later, separate change.)
- Tab switching inside a workspace page stays as it is: a terminal mounted during this
  visit to the page stays mounted until the page is left.
- No change to the phone bridge, the hook server, or any MCP surface.
- No deep-link scheme registered with the OS (`conduit://`). Routes are internal for now.

## Anti-goals

- A page change that restarts an agent, loses a prompt in flight, or rewraps a running
  agent's output.
- A router that is a second source of truth beside the store flags.
- An xterm kept alive in a hidden pool "just in case". That is the overlay under another
  name. It is the fallback only if the spike fails (see Risks).

## Approaches considered

**A. Dispose on unmount, re-attach on mount (chosen).** The xterm lives exactly as long as
its page. Rust keeps the PTY; a remount re-attaches and the program repaints. Spawning
moves out of the component. Smallest memory, no hidden state, uses a Rust path that
already exists. Cost: a repaint on every return to a page, and work to make the terminal
component safe to remount.

**B. Session-keyed xterm registry.** A module owns each xterm and its DOM node; pages
mount an empty slot and the node is moved in, then parked offscreen on unmount. No
repaint on return. Rejected: every opened terminal still costs a buffer and a renderer
context, moving a live WebGL canvas between parents is untested, and a parked terminal
has zero size, which the fit logic must be taught to ignore. It also keeps the thing the
founder objected to, hidden live UI.

**C. Keep the overlays, add a router that only toggles them.** Cheapest. Rejected: it is
the current design with URLs on top, and does not meet goal 2.

The founder chose A (2026-12-08), and a full URL router over store-only route state.

## Design

### 1. Terminals become re-mountable

**Rust**

- `pty_detach(session_id, attachment)`: a new Tauri command over the existing
  `PtyManager::detach` (`pty.rs:1160`, today called only when a profile window closes).
  Called from the terminal's unmount cleanup, so output for an off-screen session stops
  crossing IPC at once. **It must not clear a newer attachment.** An unmount followed at
  once by a mount (changing project and coming straight back) sends `pty_detach` and
  `pty_spawn` close together, and a detach that lands second would silence the new pane.
  So each attach carries an id minted by the frontend, Rust stores it beside the sink,
  and a detach clears the sink only when its id is the stored one. A test pins the
  out-of-order case.
- `pty_spawn` takes `on_event: Option<Channel<String>>`. `None` is a headless spawn: the
  process starts, the ring and snapshot fill, and nothing is sent to a webview. A headless
  spawn replays nothing (there is nobody to replay to); the first terminal to attach gets
  the normal re-attach treatment below. If a cold spawn's scrollback snapshot would have
  been replayed into the first frame, a headless spawn leaves it for that first attach.
- Re-attach replay for sessions with no tmux (Windows, and POSIX with persistence off):
  on re-attach, send the output ring as the first frame before the size nudge. Under tmux
  nothing is replayed, because tmux redraws the screen itself and a replay would print it
  twice. `warm_spawns` already records the tmux case; reuse it.
- All three need unit tests at the `PtyManager` level, in the style of the existing
  `send_to_sink` tests.

**Frontend**

- `src/sessionRuntime.ts` (pure, no store import): a module-level map from session id to
  plain data that must outlive a terminal component: `spawned`, `spawnedDir`, the spawn
  generation, and whether a "stopped" or "parked" hint is owed. This is the "tagged in
  memory" part: facts about a session, never an xterm or a DOM node.
- `src/sessionSpawn.ts`: builds the `pty_spawn` arguments for a session from the store
  (`spawnArgsFor`), and `ensureSpawned(sessionId, channel?)`, the one caller of
  `pty_spawn`. `Terminal.tsx` and the headless starter both go through it.
- `src/hooks/useSessionStarter.ts`, mounted once in `App`: replaces the eager-restore
  effect and the lazy-mount filter's spawning role. It starts, headless, exactly the
  sessions those two start today (`launchResume`; created this run; `launchMode ===
  "project"` for the current project), and skips stopped, parked and shell-only sessions.
- `Terminal.tsx`: on mount, attach (`ensureSpawned` with a channel: a cold spawn or a
  re-attach, Rust decides). On unmount, `pty_detach`, then dispose. `spawnedRef`,
  `spawnedDirRef`, `spawnGenRef` and `resetOnSpawnRef` read and write `sessionRuntime`
  instead of component refs. A stopped or parked session mounted fresh writes its hint.
  The companion shell's "directory changed" respawn compares against
  `sessionRuntime.spawnedDir`, so a change made while the shell was off-screen is applied
  on the next mount.

**Accepted loss (designer's call):** an OSC 52 clipboard write emitted by a session with
no mounted terminal is dropped, not buffered. It is produced by a mouse selection in that
pane, which cannot happen while the pane is not on screen; a program that writes the
clipboard by itself in the background would be surprising to honour late.

### 2. The router

No library. `src/router/` is about three small files, in this codebase's usual shape
(pure logic, store-free, vitest beside it). Reason: navigation is triggered mostly from
outside React (store actions, menu events, the `cli-open` listener, approval cards), and
the route table is small and closed. This is the designer's call, not the founder's;
swapping in a library later only touches this folder.

- `routes.ts`: the `Route` union, `parseRoute(path)`, `formatRoute(route)`. An unknown
  path, or an id that no longer exists, resolves to `{ name: "home" }`. Round-trip tests.
- `history.ts`: hash-based (`#/project/abc`), on the History API. Hash, because the
  production origin is `tauri://localhost` and a hash survives a reload with no server
  fallback. Exposes `navigate(route, { replace? })`, `back()`, `forward()`,
  `currentRoute()`, `subscribe()`. Each window has its own history.
- `useRoute.ts`: `useSyncExternalStore` over `history.ts`.

| Path | Page | Replaces |
| --- | --- | --- |
| `/` | Home (empty state) | `selectedProjectId === null` |
| `/project/:pid` | Workspace, panes | `selectedProjectId`, `centerMode: terminals` |
| `/project/:pid/s/:sid` | Workspace, that session's tab opened and focused | `selectSession` |
| `/project/:pid/board` | Task board | `centerMode: board` |
| `/project/:pid/continuity` | Continuity view | `centerMode: continuity` |
| `/canvas` | Global orchestration board | `canvasOpen` |
| `/rooms/:chatId` | Root chat | `selectedRootChatId` |
| `/now`, `/work`, `/docs` | Global views | `globalView` |

`/project/:pid/s/:sid` is an intent, applied once on entry (open the tab, focus it, unpark
or start the session, as `selectSession` does today). The pane layout stays the truth for
what is in which pane; when the active tab changes the URL is updated with `replace`.
Navigation from the sidebar, palette, a card or the CLI uses `push`.

The "session already borrowed into the layout on screen" rule in `selectSession`
(`store.ts:3436-3450`) is kept: that case focuses the tab and does not navigate.

Board and Continuity prefs still gate their routes: a route whose view is switched off
resolves to `/project/:pid`.

### 3. Store migration

The route becomes the truth. `selectedProjectId`, `selectedRootChatId`, `globalView`,
`canvasOpen` and `centerMode` stay in the store for now as a **mirror**, written by one
subscriber to the router and by nothing else. The 170 existing readers keep working.
Every action that writes those fields today is changed to call `navigate`. A vitest seam
test (in the style of `store.seam.test.ts`) fails if anything but the mirror writes them.
Removing the mirror fields is follow-up work, not part of this change.

`initialProjectSelection` (`src/startup.ts`) becomes `initialRoute`: the last route if it
still parses to something that exists and `openBehavior` is `"last"`, else home. A stale
memory still never falls back to the first project.

### 4. The shell

```
<App>
  <Sidebar />                 always mounted
  <main>  one of:
    <HomePage />
    <WorkspacePage pid sid? mode />   owns WorkspaceCenter + RightColumn + its terminals
    <CanvasPage />                    owns the board + the terminals of its nodes
    <RoomPage chatId />
    <NowPage /> <WorkPage /> <DocsPage />
  </main>
  docks, toasts, modals       always mounted, as today
</App>
```

`WorkspacePage` is keyed by project id, so changing project is a real unmount and mount.
`coverActive` and both `display: none` wrappers are deleted. Inside a page nothing
changes: panes are still placed by CSS, and the canvas keeps its sibling-layer rules.

`WorkspaceCenter` is split along the line it already has: pane mode goes to
`WorkspacePage`, canvas mode to `CanvasPage`. Each mounts only its own terminals
(`WorkspacePage`: sessions with a tab in this project's layout, borrowed ones included;
`CanvasPage`: sessions with a node on the board). The two pages are separate trees that
share one component for the terminal stack itself: it takes the list of sessions to mount
and a `placeSession` function, and holds the lazy "mount when first visible on this
visit" rule. Only the placement function and the chrome around the stack differ.

"Is this session in front of the user" (`askShouldHandOff`, `doneSeenIn`, the permission
card filter) is answered from the route plus the layout, in one helper.

### 5. History in the UI

Back and forward: `Cmd+[` / `Cmd+]` on macOS, `Alt+Left` / `Alt+Right` elsewhere, mouse
buttons 3 and 4, and two View-menu items. A history entry whose project, session or chat
has been deleted is skipped.

## Order of work

0. **Spike (throwaway).** In an isolated dev build, add a debug switch that unmounts and
   remounts a live agent terminal and a companion shell. Measure time to first correct
   frame; check the repaint is complete under tmux, that wheel scrollback still works,
   and that 20 remounts do not leak WebGL contexts. Decide go or fallback.
1. Rust: `pty_detach`, headless spawn, no-tmux replay. Tests.
2. `sessionRuntime`, `sessionSpawn`, `useSessionStarter`; `Terminal.tsx` made remountable.
   The app still uses overlays at this point, and must behave exactly as before.
3. Router module and tests; the store mirror; writers converted to `navigate`.
4. Pages; overlays deleted; `WorkspaceCenter` split.
5. Back/forward, launch restore.
6. `CLAUDE.md` keep-alive section rewritten to the new rule; changelog; e2e spec that
   navigates away from a running session and back.

Steps 1 and 2 are shippable alone and change no visible behaviour.

## Risks

- **Remount is too slow or flickers.** Unmeasured. The spike decides. Fallback: keep the
  most recently left page's terminals mounted for a short grace period before disposing.
  That is a bounded version of approach B and would need the founder's agreement.
- **Repaint under tmux is incomplete for some agent.** The same nudge already serves
  window re-attach, so this is expected to hold; the spike checks Claude and one other.
- **Parallel branches.** `feat/right-column`, `feat/docs-vault`, `feat/agents`,
  `feat/settings-rooms` and `feat/welcome` all edit `App.tsx` and assume the overlay
  shell. `feat/docs-vault` and `feat/agents` replace `StubView` at `App.tsx:1299`, which
  becomes `DocsPage` / an agents page. **Decided by the founder (2026-12-08): routing
  lands in `main` first, and those branches rebase onto the page slots afterwards.** So
  each page must be an obvious place to put a view: one file per page under
  `src/pages/`, and a new page is one `Route` member, one row in the route table and one
  case in the page switch.
- **Windows.** No tmux, so correctness there rests on the ring replay. It can only be
  checked on the Windows CI leg and by hand.

## Spike result (2026-12-08)

Branch `spike/terminal-remount` (deleted): a key destroyed and recreated every mounted
terminal, agent and companion shell, against the unchanged Rust re-attach path.

The founder ran it by hand in two repositories and reported the redraw as fast and
correct. **Go**, on that report. Not recorded: the measured median, a wheel-scrollback
check, and whether the renderer was still WebGL after 20 rounds. Task 8's manual check
and the e2e spec in Task 10 are where those get a second look.

## Left to the builder

File names inside `src/router/`, the exact shape of `sessionRuntime` entries, how the
no-tmux replay is framed, CSS for page transitions (none is required), and test layout.
