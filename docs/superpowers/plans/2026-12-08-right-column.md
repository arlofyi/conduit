# Right Column Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Regroup the right column into six tabs, remove To-dos, make Files/Changes/History follow a worktree the agent enters mid-session, and give each session several shells in an accordion.

**Architecture:** The frontend keeps one session-directory resolver (`useSessionDirs`) that now writes two maps: `sessionDirs` (panels, follows the agent's observed `cwd`) and `shellBaseDirs` (shells, never follows drift). Shells are identified by id prefix (`<session>::term`, `<session>::term-<k>`); Rust tears them down by prefix and the list of names lives in `localStorage`. `RightColumn.tsx` is split into one file per tab.

**Tech Stack:** React 19 + TypeScript + Zustand (`src/`), Rust + Tauri v2 (`src-tauri/src/`), vitest, cargo test.

**Spec:** `docs/superpowers/specs/2026-12-08-right-column-design.md`

## Global Constraints

- Work only in `.claude/worktrees/right-column` on `feat/right-column`. Never push or merge to `main`.
- Commits: Conventional Commits, scoped. **No `Co-Authored-By` or any AI trailer.**
- Never remount, reparent or respawn an agent `TerminalView`. Shell placement is CSS only. No `ErrorBoundary` around a `TerminalView`.
- No new field in `state.json`.
- `store.ts` cannot be imported under vitest: pure logic goes in standalone modules with colocated `*.test.ts`.
- A Rust command that runs `git` is `#[tauri::command(async)]` and goes through `git::command`.
- No native form controls; use existing components (`Dropdown.tsx`) and existing `theme.css` tokens. No new colours.
- Changes land under `## Unreleased` in `CHANGELOG.md`. The three version files are not touched.
- Never run `pnpm tauri dev` without `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev`.
- Rust on this machine: `export PATH="$HOME/.cargo/bin:$PATH"` before cargo.
- Checks before each commit that touches the language: `pnpm exec tsc --noEmit && pnpm test` and/or `cargo fmt --manifest-path src-tauri/Cargo.toml && cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings && cargo test --manifest-path src-tauri/Cargo.toml`.

## Review Focus

1. A session with three shells is stopped or deleted: no `cdt-<id>__term*` tmux session may survive. (Task 5 tests.)
2. App restart with extra shells running: the orphan sweep must not kill them, and the budget must count them in their session's group. (Task 5 tests.)
3. Agent runs `cd some/subdir` or `cd /another/repo`: panels must stay on the worktree root, or ignore the foreign repository. (Task 3 tests.)
4. Agent enters a worktree while a dev server runs in a shell: that shell must not be killed. (Task 4 test: `shellBase` unaffected by `observedRoot`.)
5. `conduit.shells` holds garbage, or names a shell id belonging to another session: reads as one shell per session, never crashes, never adopts the foreign id. (Task 6 tests.)

---

### Task 1: Remove To-dos

**Files:**
- Modify: `src/components/RightColumn.tsx` (drop `TodosView`, `TodoIcon`, the tab, the `TodoStatus`/`liveState` imports if unused)
- Modify: `src/store.ts` (`TodoStatus`, `TodoItem`, `LiveState.todos`, `EMPTY_LIVE`, `setTodos`, `TopTab`)
- Modify: `src/App.tsx` (`applyTodos`, `case "todos"`, the `TodoWrite` branch of `case "tooluse"`, type imports; keep `toolActivity` labels)
- Modify: `src/theme.css` (`.todo*`, `.live-note` only if now unused), `src/components/Icons.tsx` (circle icons only if now unused), `src/plugins/events.ts` (comment)
- Modify: `src-tauri/src/agent.rs:506-509` and its test near `:2938`

**Interfaces:**
- Produces: `TopTab = "files" | "changes" | "subagents"` for now (Task 2 finishes it). `LiveState` without `todos`.

- [ ] **Step 1:** Delete the frontend pieces above. Leave `case "tooluse":` with no body removed entirely if nothing else is in it. Grep `todos` under `src/` until only agent tool-name labels in `toolActivity` remain.
- [ ] **Step 2:** In `agent.rs`, delete `ClaudeAdapter::env_overrides` (the trait default returns an empty vec; confirm that) and delete or invert its test to `assert!(ClaudeAdapter.env_overrides().is_empty())`. Leave adapter hook rows with `verb: "todos"`, `structured_todos`, and all of `fleet.rs` untouched.
- [ ] **Step 3:** Run `pnpm exec tsc --noEmit && pnpm test` and the cargo trio. Expected: all pass.
- [ ] **Step 4:** Commit: `refactor(right-column): remove the To-dos panel and the TodoWrite workaround`

### Task 2: Six tabs

**Files:**
- Create: `src/rightTabs.ts`, `src/rightTabs.test.ts`
- Create: `src/components/ChangesView.tsx`, `src/components/SessionTab.tsx`, `src/components/ActivityTab.tsx`
- Modify: `src/components/RightColumn.tsx`, `src/store.ts:474-475,2223-2224,3852`, `src/theme.css`

**Interfaces:**
- Produces in `src/rightTabs.ts`:
  - `type TopTab = "files" | "changes" | "history"`; `type BottomTab = "terminals" | "session" | "activity"` (store re-exports both)
  - `type ActivitySegment = "jobs" | "decisions" | "messages"`
  - `activitySegments(jobCount: number, feedAvailable: boolean): ActivitySegment[]`
  - `pickSegment(current: ActivitySegment | null, available: ActivitySegment[]): ActivitySegment | null`
  - `type SessionSection = "model" | "subagents" | "profile"`; `SECTION_CAPTIONS: Record<SessionSection, { title: string; caption: string }>`
  - `readCollapsed(raw: string | null): SessionSection[]` (key `conduit.sessionSections`)
- `ActivityTab` props: `{ projectId: string; jobs: Job[]; sessionNames: Record<string,string>; feedAvailable: boolean; onOpenRow: (r: ContinuityRow) => void }`
- `SessionTab` props: `{ sessionId: string | null }`

- [ ] **Step 1: Write failing tests** in `src/rightTabs.test.ts`:

```ts
expect(activitySegments(0, false)).toEqual([]);
expect(activitySegments(2, false)).toEqual(["jobs"]);
expect(activitySegments(0, true)).toEqual(["decisions", "messages"]);
expect(activitySegments(1, true)).toEqual(["jobs", "decisions", "messages"]);
expect(pickSegment("decisions", ["jobs", "decisions", "messages"])).toBe("decisions");
expect(pickSegment("jobs", ["decisions", "messages"])).toBe("decisions");
expect(pickSegment(null, ["jobs"])).toBe("jobs");
expect(pickSegment("jobs", [])).toBeNull();
expect(SECTION_CAPTIONS.model.caption).toBe("What this session runs on.");
expect(SECTION_CAPTIONS.subagents).toEqual({ title: "Subagents", caption: "Helpers this session started." });
expect(SECTION_CAPTIONS.profile).toEqual({ title: "Agent profile", caption: "What this agent knows and can reach." });
expect(readCollapsed("not json")).toEqual([]);
expect(readCollapsed('["model","bogus"]')).toEqual(["model"]);
```

- [ ] **Step 2:** Run `pnpm test src/rightTabs.test.ts`. Expected: FAIL, module missing.
- [ ] **Step 3:** Implement `src/rightTabs.ts`. Run again. Expected: PASS.
- [ ] **Step 4:** Move `ChangesView` verbatim into its own file.
- [ ] **Step 5:** `SessionTab`: one `.panel-scroll` with three collapsible sections in the order model, subagents, profile; header = chevron + title + caption from `SECTION_CAPTIONS`; body = `ModelPanel` / `SubagentsView` / `AgentPanel`. No session: one placeholder "No session selected." Collapsed set stored in `localStorage` (try/catch). The Subagents section is omitted when `sessionId` is null.
- [ ] **Step 6:** `ActivityTab`: segmented control over `activitySegments(...)`, local state run through `pickSegment` on every render; bodies are the existing `JobsPanel`, `DecisionsPanel`, `MessagesPanel`.
- [ ] **Step 7:** `RightColumn.tsx`: top tabs Files, Changes n, History (`GitGraph` in `.git-host`); bottom tabs Terminals, Session, Activity. Activity tab rendered only when `activitySegments(jobs.length, feedAvailable).length > 0`, label `Activity` plus the running count when `jobsTabLabel(jobs)` carries one (derive from `jobs`, not by parsing the label; add a helper to `src/jobs.ts` if none exists). One effect replaces the two fallback effects: tab `activity` with no segments falls back to `terminals`. The shell `visible` test and `focusShellOnReveal` use `"terminals"`. Store defaults become `files` / `terminals`.
- [ ] **Step 8:** `pnpm exec tsc --noEmit && pnpm test && pnpm build`. Expected: pass. Grep `"git"`, `"model"`, `"agent"`, `"jobs"`, `"decisions"`, `"messages"`, `"subagents"` as tab values across `src/` and `e2e/`: none left as `setBottomTab`/`setTopTab` arguments.
- [ ] **Step 9:** Commit: `feat(right-column): six tabs grouped by subject`

### Task 3: `worktree_root` command

**Files:**
- Modify: `src-tauri/src/worktree.rs` (logic + tests), `src-tauri/src/lib.rs` (command + registration)

**Interfaces:**
- Produces: `worktree::same_repo(project_common_dir: &Path, cwd_common_dir: &Path) -> bool` (pure; compares canonicalized paths, false if either fails to canonicalize)
- Produces: `worktree::root_for(project_path: &str, cwd: &str) -> Option<String>`: `git -C <cwd> rev-parse --show-toplevel` and `--git-common-dir` (resolved against cwd when relative) for both sides via `git::command`; `Some(toplevel)` only when `same_repo`; any failure is `None`.
- Produces: Tauri command `worktree_root(project_path: String, cwd: String) -> Option<String>`, `#[tauri::command(async)]`.

- [ ] **Step 1: Write failing tests** in `worktree.rs` using a temp repo made with `git init` + one commit + `git worktree add <tmp>/wt`:
  - `root_for(repo, repo/sub)` is `Some(repo)` (canonical compare)
  - `root_for(repo, wt)` and `root_for(repo, wt/sub)` are `Some(wt)`
  - `root_for(repo, other_repo)` is `None`
  - `root_for(repo, "/nonexistent")` is `None`
  - `root_for(repo, non_git_tmpdir)` is `None`
  Skip (return early) when `git` is not on PATH, as neighbouring tests do.
- [ ] **Step 2:** `cargo test --manifest-path src-tauri/Cargo.toml worktree`. Expected: FAIL to compile.
- [ ] **Step 3:** Implement, register the command in `lib.rs`'s `invoke_handler`. Run. Expected: PASS. Then the cargo trio.
- [ ] **Step 4:** Commit: `feat(worktree): resolve the worktree root of an observed directory`

### Task 4: Panels follow the observed directory

**Files:**
- Create: `src/sessionDirRule.ts`, `src/sessionDirRule.test.ts`
- Modify: `src/store.ts` (near `:1443`, `:2149`, `:4584`), `src/App.tsx` (hook listener, before the `switch` near `:366`), `src/hooks/useSessionDirs.ts`, `src/components/RightColumn.tsx` (branch bar; shells read the base map), `src/store.seam.test.ts` (reason note if its allowlist is touched)

**Interfaces:**
- Consumes: `invoke<string | null>("worktree_root", { projectPath, cwd })` from Task 3.
- Produces in `src/sessionDirRule.ts`:

```ts
export interface DirFacts {
  projectPath: string;
  worktreePath: string | null;   // Session.worktreePath
  worktreeExists: boolean | null; // null = not checked this tick
  observedRoot: string | null;    // resolved root of the hook cwd, null if none/foreign
  observedExists: boolean;
  prevBase: string | undefined;   // current shellBaseDirs entry
}
export interface DirDecision { panel: string | undefined; shellBase: string | undefined }
export function decideDirs(f: DirFacts): DirDecision;
export function branchBarLabel(effective: string, projectPath: string, worktreePath: string | null, sessionBranch: string | null, gitBranch: string | null): string;
```

  `shellBase` reproduces today's rules exactly (see the comment block at the top of `useSessionDirs.ts`): no worktreePath gives projectPath; worktreePath pending and not existing gives `undefined` unless `prevBase` is set, in which case `prevBase` is kept; existing gives worktreePath; confirmed then gone gives projectPath; `worktreeExists === null` keeps `prevBase`. `panel` is `observedRoot` when it is non-null and `observedExists`, otherwise `shellBase`.
- Produces in the store: `observedCwd: Record<string,string>`, `noteSessionCwd(id, cwd)` (no-op when unchanged), `shellBaseDirs: Record<string,string>`, `setShellBaseDir(id, dir)`, and both maps pruned by `pruneSessionDirs`.

- [ ] **Step 1: Write failing tests** covering each `shellBase` rule above, plus:

```ts
// drift moves panels, never the shell base
expect(decideDirs({ projectPath: "/p", worktreePath: null, worktreeExists: null,
  observedRoot: "/p/.claude/worktrees/x", observedExists: true, prevBase: "/p" }))
  .toEqual({ panel: "/p/.claude/worktrees/x", shellBase: "/p" });
// observed root deleted: panels fall back to the base
expect(decideDirs({ projectPath: "/p", worktreePath: null, worktreeExists: null,
  observedRoot: "/p/.claude/worktrees/x", observedExists: false, prevBase: "/p" }).panel).toBe("/p");
// observed root equal to the base is not drift
expect(branchBarLabel("/p", "/p", null, null, "main")).toBe("main");
expect(branchBarLabel("/p/wt", "/p", "/p/wt", "feat/a", "feat/a")).toBe("worktree · feat/a");
expect(branchBarLabel("/p/.claude/worktrees/x", "/p", null, null, "x-branch")).toBe("worktree · x");
expect(branchBarLabel("/p", "/p", null, null, null)).toBe("no branch");
```

- [ ] **Step 2:** `pnpm test src/sessionDirRule.test.ts`. Expected: FAIL. Implement. Expected: PASS.
- [ ] **Step 3:** Store fields and actions. `App.tsx`: `if (typeof body?.cwd === "string" && body.cwd) st.noteSessionCwd(session, body.cwd);` before the `switch`.
- [ ] **Step 4:** Rewrite the per-session body of `useSessionDirs` to gather `DirFacts` and apply `decideDirs`, keeping: sole writer of both maps, `running` re-entrancy guard, the 5-tick sweep cadence for existence checks of confirmed dirs (applies to the observed root too), IPC failure never demoting a confirmed dir. Resolve `observedCwd` through a module-level `Map<string, string | null>` cache keyed by `projectPath + "\n" + cwd` (failures cached as `null`); drop a session's stale key when its cwd changes.
- [ ] **Step 5:** `RightColumn.tsx`: shells get `workingDirectory={shellBaseDirs[id] ?? project.path}` and `dirReady={!session.worktreePath || shellBaseDirs[id] !== undefined}`; branch bar uses `branchBarLabel`.
- [ ] **Step 6:** `pnpm exec tsc --noEmit && pnpm test`. Expected: pass, including `store.seam.test.ts`.
- [ ] **Step 7:** Commit: `feat(right-column): Files, Changes and History follow the agent into a worktree`

### Task 5: Rust knows every shell of a session

**Files:**
- Create: `src-tauri/src/shell_ids.rs` (+ `mod shell_ids;` in `lib.rs`)
- Modify: `src-tauri/src/pty.rs` (after `retire`, `:1183`), `src-tauri/src/tmux.rs:427` (`orphans`), `src-tauri/src/session_budget.rs:118,145` (`split_name`), `src-tauri/src/lib.rs:1328,2798,2855,2912` (+ new command), `src-tauri/src/fleet_mcp.rs:588`, `src-tauri/src/sudo_relay.rs` (test only)

**Interfaces:**
- Produces in `shell_ids.rs` (all pure):
  - `pub const FIRST: &str = "::term";`
  - `pub fn first(session: &str) -> String` (`<session>::term`)
  - `pub fn owner(id: &str) -> Option<&str>`: `Some(session)` for `<session>::term` and `<session>::term-<k>` where `k` matches `[a-z0-9]{1,16}`; `None` otherwise (including an empty session part).
  - `pub fn owner_of_tmux_rest(rest: &str) -> Option<(&str, String)>`: for a tmux name with `tmux::PREFIX` already stripped, `cdt-`-less `abc__term` gives `("abc", "abc::term")`, `abc__term-x1` gives `("abc", "abc::term-x1")`; else `None`.
- Produces on `PtyManager`: `pub fn shell_ids(&self, session: &str) -> Vec<String>` (always contains `first(session)`; plus registry ids whose `owner` is the session; plus, when tmux is available, ids recovered from `tmux::list_sessions` by `owner_of_tmux_rest`; deduplicated), `pub fn kill_shells(&self, session: &str)`, `pub fn retire_shells(&self, session: &str)`.
- Produces: Tauri command `pty_kill_shells(session_id: String)`, `#[tauri::command(async)]`, registered.
- `app_mcp.rs:284` switches to `shell_ids::first` (same value).

- [ ] **Step 1: Write failing tests:**
  - `shell_ids`: `owner("abc::term") == Some("abc")`, `owner("abc::term-x1") == Some("abc")`, `owner("abc") == None`, `owner("::term") == None`, `owner("abc::term-") == None`, `owner("abc::term-X!") == None`, `owner("abc::terminal") == None`; `owner_of_tmux_rest("abc__term-x1") == Some(("abc", "abc::term-x1".into()))`, `owner_of_tmux_rest("abc") == None`, `owner_of_tmux_rest("__term") == None`.
  - `tmux::orphans`: with existing `["cdt-alive", "cdt-alive__term", "cdt-alive__term-k2", "cdt-dead__term-k2"]` and live `["alive", "alive::term"]`, the result is exactly `["cdt-dead__term-k2"]`.
  - `session_budget::split_name("cdt-abc__term-k2") == Some(("abc", true))`; the existing `cdt-__term` case still holds; a `group_sessions` case with agent + two shells yields one group with three names.
  - `sudo_relay::base_session("abc::term-k2") == "abc"`.
- [ ] **Step 2:** Run the four test modules. Expected: FAIL.
- [ ] **Step 3:** Implement. `orphans` keeps a name when its `owner_of_tmux_rest` session is in the live set (live ids that are themselves shell ids count through `owner`). Replace each `kill(&format!("{..}::term"))` with `kill_shells(..)` and each `retire(..::term)` with `retire_shells(..)`. Leave `lib.rs:4008,4054` as they are (the first shell is still listed; extras are covered by the `orphans` rule).
- [ ] **Step 4:** Add a `PtyManager` test if the module already has registry-level tests that do not need a real PTY; otherwise rely on the pure tests and Task 8's manual check. Run the cargo trio. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(pty): tear down, sweep and budget every shell of a session by id prefix`

### Task 6: Shell list model

**Files:**
- Create: `src/shells.ts`, `src/shells.test.ts`

**Interfaces:**
- Produces:

```ts
export const SHELLS_KEY = "conduit.shells";
export interface Shell { id: string; name: string }
export type ShellMap = Record<string, Shell[]>;          // session id -> ordered shells
export function firstShellId(sessionId: string): string; // `${id}::term`
export function parseShells(raw: string | null): { map: ShellMap; corrupt: boolean };
export function shellsOf(map: ShellMap, sessionId: string): Shell[]; // never empty
export function addShell(map: ShellMap, sessionId: string, token: string): { map: ShellMap; shell: Shell };
export function closeShell(map: ShellMap, sessionId: string, shellId: string): ShellMap;
export function renameShell(map: ShellMap, sessionId: string, shellId: string, name: string): ShellMap;
export function pruneShells(map: ShellMap, liveSessionIds: Set<string>): ShellMap;
export function allShells(map: ShellMap, sessionIds: string[]): { sessionId: string; shell: Shell }[]; // sorted by shell id
```

  Rules: default is `[{ id: firstShellId(s), name: "shell 1" }]`. `addShell` id is `${s}::term-${token}` with token required to match `/^[a-z0-9]{1,16}$/` (throw otherwise); name is `shell N` with N one above the highest `shell <n>` in use. `parseShells` drops any entry whose id is not `firstShellId(key)` or `${key}::term-<token>`, and any non-string name; names are trimmed and capped at 40 characters; an empty name becomes `shell`. `closeShell` on the last shell yields the default. `renameShell` with an empty trimmed name is a no-op. Functions never mutate their input.

- [ ] **Step 1: Write failing tests** for each rule, including: `parseShells("{oops")` gives `{ map: {}, corrupt: true }`; `parseShells('{"a":[{"id":"b::term","name":"x"}]}')` gives an empty list for `a` so `shellsOf(map,"a")` is the default; `parseShells("null")` is `{ map: {}, corrupt: false }`; adding twice then closing the first leaves names `shell 2`, `shell 3` and a third add is `shell 4`; `allShells` order is stable under session reordering.
- [ ] **Step 2:** `pnpm test src/shells.test.ts`. Expected: FAIL. Implement. Expected: PASS.
- [ ] **Step 3:** Commit: `feat(shells): pure model for a session's list of shells`

### Task 7: Terminals accordion

**Files:**
- Create: `src/components/TerminalsTab.tsx`, `src/hooks/useShells.ts`
- Modify: `src/components/RightColumn.tsx`, `src/components/Terminal.tsx` (only if a prop is needed; the `shellOnly` respawn effect at `:789` is unchanged), `src/components/Sidebar.tsx:175`, `src/store.ts` (session removal path), `src/theme.css`

**Interfaces:**
- Consumes: Task 6's functions; `invoke("pty_kill_shells", { sessionId })`, `invoke("pty_kill", { sessionId: shellId })`; `shellBaseDirs` and `sessionDirs` from Task 4.
- Produces `useShells(): { map: ShellMap; add(sessionId): Shell; close(sessionId, shellId): void; rename(...): void }`: loads `SHELLS_KEY` once, writes on change, takes a one-time `conduit.shells.bak` copy of a corrupt value before the first write, and prunes against live session ids when `projects` changes. Token from `crypto.getRandomValues`, 6 chars of `[a-z0-9]`.

- [ ] **Step 1:** `TerminalsTab` owns the bottom panel's terminal area. It renders **every shell of every session** (from `allShells`, stable order) as `<div class="shell-row">` containing a header and a `TerminalView shellOnly` keyed and identified by `shell.id`. Rows of non-active sessions, and the whole area when the tab is not `terminals`, are hidden with CSS (`display: none` on the row), never unmounted. `visible` on a `TerminalView` is: tab is `terminals`, session is active, row expanded.
- [ ] **Step 2:** Expanded set is component state keyed by shell id, default: a session's first shell expanded. The container is a flex column; expanded rows `flex: 1 1 0; min-height: 0`, collapsed rows header only. Header: chevron button, name (double-click turns it into a text input; Enter or blur commits through `rename`, Escape cancels), last path segment of the shell's base dir, close button. Header buttons are real `<button>`s with `title`s.
- [ ] **Step 3:** `+` button in the bottom `.panel-tabs` strip, shown only on the Terminals tab with a session selected: `add` then expand the new row and focus it. `focusOnReveal` for a row is true on the render where the person opened the Terminals tab, expanded that row, or just added it; never on a session switch.
- [ ] **Step 4:** Close: if `invoke<boolean>("pty_is_running", { sessionId: shell.id })` is true, confirm with the dialog plugin's `ask` ("Close <name>? Anything running in it will stop."); then `pty_kill` and `close`. Not running: close with no prompt.
- [ ] **Step 5:** Drift hint: for the active session, when `sessionDirs[id]` differs from `shellBaseDirs[id]`, each of its rows whose shell was spawned in the base dir shows `agent moved to <last segment>` and a "New shell there" button. That button adds a shell whose `TerminalView` gets `workingDirectory={sessionDirs[id]}`; record per-shell override dirs in component state (`Record<shellId, string>`, runtime only) and prefer it over the base dir for that shell.
- [ ] **Step 6:** `Sidebar.tsx:175` calls `pty_kill_shells`. Wherever the frontend removes a session's `::term` PTY or state, use the same command; `useShells` pruning removes its list entry.
- [ ] **Step 7:** `pnpm exec tsc --noEmit && pnpm test && pnpm build`. Expected: pass.
- [ ] **Step 8:** Launch `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev pnpm tauri dev` (only if the installed app's state is isolated by that variable; never plain). Check by hand: add three shells, type in each, collapse and expand (no reset of content), rename, close a running one (prompt) and a fresh one (no prompt), switch sessions and back (content intact, focus stays in the agent pane), `tmux -L <socket> ls` shows `cdt-<id>__term-<k>` names, stop the session (all gone), delete a session with shells (all gone), restart the app (extra shells listed and re-attached). Record what was and was not checked.
- [ ] **Step 9:** Commit: `feat(right-column): several shells per session in an accordion`

### Task 8: Records and end-to-end check

**Files:**
- Modify: `CHANGELOG.md` (`## Unreleased`), `CLAUDE.md`

- [ ] **Step 1:** `CHANGELOG.md` bullets, one each: Changed (six tabs; Agents is now Subagents under Session; Git is now History beside Changes), Removed as `Changed` (To-dos panel; Claude's own task tools are no longer disabled), Fixed (Files, Changes and History follow a worktree entered mid-session), Added (several shells per session).
- [ ] **Step 2:** `CLAUDE.md`: add "Where the right column lives" (tab map, `rightTabs.ts`, why Activity hides); update "Where the unified session directory lives" (two maps, one writer, observed cwd, shells never follow drift, `worktree_root` same-repository rule, not persisted); update "Where session persistence's safety net lives" and the budget note (a group is the agent plus every shell, `shell_ids.rs` owns the naming, the shell list is `localStorage` and why); remove the `CLAUDE_CODE_ENABLE_TASKS` mention if present.
- [ ] **Step 3:** In the dev build, with a real Claude session and Files open: ask it to enter a worktree, confirm Files/Changes/History and the branch bar move within a few seconds and the shells stay; ask it to exit, confirm they move back. Confirm the Session tab's three sections and the Activity tab appearing after `conduit run --bg -- sleep 30` and disappearing when jobs are gone and continuity is absent.
- [ ] **Step 4:** Full gate: `pnpm exec tsc --noEmit && pnpm test && pnpm build` and the cargo trio. Expected: all pass.
- [ ] **Step 5:** Commit: `docs(right-column): changelog and agent notes`
