# Right column: six tabs, worktree-following panels, several shells

Date: 2026-12-08. Branch: `feat/right-column` (worktree `.claude/worktrees/right-column`).

## Intent

The right column has grown to eleven tabs across two panels, sorted by nothing. The
founder could not say what four of them do (Agents, Model, Agent, Jobs). One tab
(To-dos) is dead. Files does not follow a session that enters a worktree mid-run. The
bottom panel offers exactly one shell per session.

The column should answer three questions, each in one place: what is in this checkout,
what is this session, and what is happening in this project. And a session should have
as many shells as the person wants.

## Goals

1. Six tabs instead of eleven, grouped by subject, each with a name that says what it is.
2. To-dos removed, along with the workaround that kept it alive.
3. Files, Changes and History show the directory the agent is actually working in, also
   after `EnterWorktree` / `ExitWorktree` mid-session.
4. Several shells per session, opened and closed by hand, shown as an accordion.

## Non-goals

- No change to the left sidebar, the center workspace or the phone app.
- No new agent tools. `shell_type` / `shell_read` keep addressing a session's first shell.
- No redesign of the contents of Model, Agent profile, Subagents, Jobs, Decisions or
  Messages. They move; their insides stay.
- No persistence of shells in `state.json`.

## Anti-goals

- An agent terminal must never be remounted, reparented or respawned by any of this
  (the keep-alive rule).
- A shell with something running in it must never be killed because the agent moved
  directory.
- A `state.json` written by this build must stay readable by an older build
  (the orphan-sweep rule). This design adds no field to it.

## Approaches

**A. Regroup into six tabs by subject (picked).** Top panel is the checkout: Files,
Changes, History. Bottom panel is Terminals, Session, Activity. Session holds Model,
Subagents and Agent profile as sections; Activity holds Jobs, Decisions and Messages.
Five tabs disappear and every remaining one has a subject. Costs: one more click to
reach Decisions or Messages; `TopTab` / `BottomTab` values change.

**B. Keep every tab, rename and reorder only.** Agents becomes Subagents, Git moves up.
Cheap, but ten tabs remain and the bottom strip still overflows a narrow column.

**C. One panel with a vertical icon rail.** Fewest pixels, but icons alone would
reproduce the "what does this do" problem, and it discards the two-panel split people
have sized by hand (`conduit.topH`).

The founder picked A on 2026-12-08.

## Design

### 1. Tabs

```
TOP     Files · Changes n · History                      [refresh]
BOTTOM  Terminals · Session · Activity n
```

- `TopTab = "files" | "changes" | "history"`. History is today's Git tab (`GitGraph`),
  moved up beside Changes because both read the same git poll.
- `BottomTab = "terminals" | "session" | "activity"`.
- Both are runtime state with defaults `files` / `terminals`. Nothing persists them, so
  no migration is needed.
- **Session** is one scrolling view with three collapsible sections, in this order:
  Model (`ModelPanel`), Subagents (`SubagentsView`), Agent profile (`AgentPanel`). Each
  header has a one-line caption saying what the section is:
  - Model: "What this session runs on."
  - Subagents: "Helpers this session started."
  - Agent profile: "What this agent knows and can reach."
  A section whose panel has nothing to show is omitted, as `AgentPanel` already omits
  empty sections. Collapsed state is per machine (`localStorage`), not per session.
- **Activity** has a segmented control inside it: Jobs, Decisions, Messages. A segment
  exists only when it has content (jobs for the project; continuity reachable), which is
  today's rule for the three tabs. The Activity tab itself is hidden when no segment
  exists. Its label carries the running-job count, from the existing `jobsTabLabel`
  arithmetic. If the selected segment disappears, select the first that remains; if the
  tab disappears while selected, fall back to Terminals (today's fallback effects,
  merged).
- The word "Agents" no longer appears in the right column. The left sidebar's Agents
  item (hired agents, another branch) is then the only thing with that name.

### 2. To-dos removal

- Remove `TodosView`, `TodoIcon`, the `todos` tab, `TodoItem` / `TodoStatus`,
  `LiveState.todos`, `setTodos`, `applyTodos` and its two call sites in `App.tsx`, the
  `.todo` styles, and the circle icons if nothing else uses them.
- Remove `ClaudeAdapter::env_overrides`' `CLAUDE_CODE_ENABLE_TASKS=0` and its test. It
  existed only so `TodoWrite` kept firing for this panel; without the panel it only
  withholds Claude's Task tools from every session.
- Keep, untouched: the `todos` hook verb in adapter profiles (Gemini still emits it),
  `fleet.rs`'s `todos_total` / `todos_done` and `fleet_list`'s output. They are agent
  facing, cost nothing, and removing them changes a tool reply for no gain. The frontend
  simply stops having a `case "todos"`. `activity` labels derived from tool names stay.
- `plugins/events.ts` mentions todos in a comment; update the comment only.

### 3. Following the worktree

Evidence (transcripts on this machine, claude 2.1.325): after `EnterWorktree` every
record's `cwd` becomes `<repo>/.claude/worktrees/<name>`; after `ExitWorktree` it
returns to the repo root. Hook bodies carry the same `cwd` field.

- **Capture.** `App.tsx`'s hook listener, before its `switch`, does
  `if (typeof body?.cwd === "string") st.noteSessionCwd(session, body.cwd)`. Stored as
  `observedCwd: Record<sessionId, string>` in the store, runtime only. Any agent whose
  hooks carry `cwd` benefits; none is named.
- **Resolve.** A new async Rust command `worktree_root(project_path, cwd) ->
  Option<String>` (in `fsops.rs` or `worktree.rs`, through `git::command`): the git
  toplevel of `cwd`, returned only when its `--git-common-dir` is the project's. So a
  `cd src/` maps to the same root, and a `cd` into an unrelated repository is ignored.
  Pure comparison logic gets a Rust test.
- **One resolver, still.** `useSessionDirs` stays the sole writer of `sessionDirs`. Its
  rule gains a first line: if the session has an observed cwd, resolve it (cached per
  cwd string) and, when it yields a root that exists, that root is the entry. Otherwise
  today's rules apply unchanged. A root that later disappears falls back through the
  existing deletion sweep. The pure decision (observed root, worktreePath, project path,
  which exist) is extracted into a tested function; the hook only does I/O.
- **Consumers.** Files, Changes, History, the tab-strip path and Open in VS Code already
  read `effectiveDirOf`, so they follow with no change. The branch bar shows
  `worktree · <dir name>` when the effective dir is not the project root and not the
  session's own `worktreePath`.
- **Not persisted.** After a restart the first hook of the resumed agent reports the
  truth again. `Session.worktreePath` is never rewritten by observation.
- **Shells do not follow by being killed.** See 4.

### 4. Terminals

- **Identity.** A session's first shell keeps the id `<session>::term`. Further shells
  are `<session>::term-<k>` with `k` a short random token. Every existing consumer of
  the first shell (app control, sudo, phone) keeps working untouched.
- **The list lives in `localStorage`** (`conduit.shells`: session id to ordered
  `{ id, name }[]`), read defensively like `conduit.canvas`. Absent means one shell, the
  first. Pure helpers in a new `src/shells.ts` with tests (add, close, rename, default,
  prune for deleted sessions, parse of a corrupt blob).
- **Rust knows shells by prefix, not by list.** One helper module owns the naming:
  `is_shell(id)`, `base_session(id)`, and "all PTY ids for session X". Every place that
  writes `format!("{id}::term")` to kill or retire (`lib.rs` x4, `fleet_mcp.rs`) instead
  tears down every PTY whose id is the session's shell. `PtyManager` gains
  `kill_shells(session)` / `retire_shells(session)`, which enumerate its own registry
  and tmux session names by prefix. Also updated, each with its test:
  - `tmux::sweep_orphans`: a tmux session named for a live session's shell (any suffix)
    is not an orphan.
  - `session_budget::split_name`: `cdt-<id>__term-<k>` belongs to group `<id>`.
  - `sudo_relay::base_session`: strips `::term` and `::term-<k>`.
  - `Sidebar.tsx`'s `pty_kill` of `::term` becomes a call that closes every shell.
- **Mounting.** Shells stay keep-alive: one `TerminalView shellOnly` per shell of every
  session, in a stable id order, never reparented. Only the first shell of a session is
  spawned lazily on first reveal as today; an added shell spawns when first expanded.
- **Accordion.** In the Terminals tab, each shell of the active session is a row:
  chevron, name (double-click to rename), directory (last path segment), close button.
  A `+` in the tab's header adds a shell and expands it. Several rows may be expanded;
  expanded rows share the height equally, collapsed rows are header only. Placement is
  CSS only (flex order / display), per the keep-alive rule. Expanding is a real box
  change, so a fit is allowed. With one shell the header row is still shown, so `+` and
  the name are discoverable.
- **Closing** asks for confirmation only when the shell has a running command (the
  existing `busy` process check, if cheap to reuse; otherwise always confirm for a shell
  that has had input). It kills the PTY and removes the entry. Closing the last shell
  leaves the session with a fresh unspawned first shell.
- **Directory.** A shell starts in the session's effective dir at spawn. The existing
  kill-and-respawn-on-dir-change effect stays for the two cases it was written for (a
  session's own worktree confirmed late, or deleted). It must NOT fire for a change
  caused by observed drift (section 3): the person may be running a dev server there.
  Instead the row shows "agent moved to <name>" with a "New shell there" action. The
  shell's spawn dir is therefore passed separately from the panels' dir: shells get the
  pre-drift resolution, panels get the full one. `store.seam.test.ts` gains the reason.
- **Focus.** The existing rule holds: focus a shell only when the person opens the
  Terminals tab or expands a row, never on session switch.

### 5. Layout and style

- Tab strips keep `.panel-tabs` / `PanelTab`. New pieces (section headers, segmented
  control, accordion rows) reuse existing tokens in `theme.css`; no new colours.
- `RightColumn.tsx` is 541 lines and gains the most. Split it: `RightColumn.tsx`
  (frame, tabs, git poll), `ChangesView.tsx`, `SessionTab.tsx`, `ActivityTab.tsx`,
  `TerminalsTab.tsx`.
- No `ErrorBoundary` around anything that holds a `TerminalView`.

## Constraints

- `store.ts` cannot be imported under vitest; new pure logic goes in standalone modules
  (`shells.ts`, the session-dir decision) with colocated tests.
- Any Rust command that runs `git` is `#[tauri::command(async)]`.
- Windows has no tmux: prefix enumeration there covers the `PtyManager` registry only.
- Changes land under `## Unreleased` in `CHANGELOG.md`; no version bump.
- CLAUDE.md gets its right-column, session-directory and session-persistence sections
  updated for the new shell naming and the observed-cwd rule.

## Verification

- `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`, `cargo fmt/clippy/test`.
- By hand in the isolated dev build (`CONDUIT_DATA_DIR_NAME=ConduitTauri-dev`): tabs,
  section collapse, Activity appearing and disappearing, add / rename / close shells,
  stop and delete a session with three shells and confirm no tmux session is left,
  restart the app and confirm extra shells survive, and a real Claude session that runs
  `EnterWorktree` then `ExitWorktree` while Files is open.

## Left to the builder

- Exact markup and CSS of section headers, segmented control and accordion rows.
- Whether the close confirmation reuses `busy_sessions` or a simpler rule.
- Where the Rust shell-naming helper lives.
- Task order, so long as To-dos removal and the tab regroup land before Terminals.

## Settled after review (builder's calls, not the founder's)

- **Two maps, one writer.** `useSessionDirs` writes `sessionDirs` (the full resolution,
  drift included; every existing `effectiveDirOf` caller keeps its signature) and a new
  `shellBaseDirs` (today's rules only, no drift). Shells read `shellBaseDirs`; their
  `dirReady` gate reads it too. Nothing about a shell's directory goes in
  `localStorage`. A shell whose base dir is deleted respawns by the existing rule.
- **Close confirmation:** always confirm for a shell that has been spawned; never for
  one that has not. No process check.
- **After a restart** `observedCwd` is empty, so today's rules apply until the first
  hook arrives. A session that never sends one simply shows its base directory.
- **Activity:** jobs are event-driven (`jobs-changed`), so the segment goes at once.
  `feedAvailable` alone decides Decisions and Messages, as today. A segment that comes
  back is not re-selected.
- **`worktree_root` failing** (git missing, not a repository, timeout) is `None`. The
  result is cached per cwd string, failures included, so nothing retries in a loop;
  the cache entry is dropped when the session reports a different cwd.
- **A corrupt `conduit.shells`** reads as "one shell per session", with a one-time
  `.bak` copy on the next write (the `conduit.canvas` rule). Extra shells that were
  running stay alive but unlisted until their session is stopped or deleted, or the
  session budget retires them. Accepted.

## Calls made without asking (check these)

1. `CLAUDE_CODE_ENABLE_TASKS=0` is removed, so Claude sessions get Task tools back.
2. Fleet todo counters in Rust stay.
3. Shell list in `localStorage`, not `state.json`.
4. Running shells are not killed when the agent changes worktree; a hint is shown.
5. Observed directory is not persisted across restarts.
6. Session tab order: Model, Subagents, Agent profile.
