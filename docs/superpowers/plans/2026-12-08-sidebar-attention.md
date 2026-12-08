# Sidebar Attention (part 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Conduit's sidebar shows each project's status, orders projects by urgency, folds idle ones into Quiet, and gains a top block (Find or jump, Now, Work, Docs) with HQ relabelled Rooms.

**Architecture:** Two pure modules (`src/sidebarArrange.ts`, `src/nowList.ts`) decide order and grouping from projects + the `live` map; `Sidebar.tsx` and a new `NowView.tsx` only draw. Now/Work/Docs are a runtime-only `globalView` store field that covers the workspace with CSS exactly as the root chat layer does.

**Tech Stack:** React 19, TypeScript, Zustand (`src/store.ts`), vitest (node env, colocated), plain CSS (`src/theme.css`).

**Spec:** `docs/superpowers/specs/2026-12-08-sidebar-attention-design.md`

## Global Constraints

- Work only in the worktree `.claude/worktrees/sidebar-rooms` (branch `feat/sidebar-rooms`).
- No terminal may be unmounted, remounted or reparented. New views must not wrap `.term-stack` or `RightColumn`; no `ErrorBoundary` around them.
- Persisted project order never changes by itself. Do not call `reorderProject` except from the user's drag.
- `sidebarArrange.ts` and `nowList.ts` must not import `store.ts` (it touches `localStorage` and the Tauri bridge at module scope). Import types with `import type` only if the type's module is itself store-free; otherwise declare the minimal structural type locally.
- No native controls (`<select>`, `window.prompt`). Icons come from `src/components/Icons.tsx`; add missing ones there in the file's existing style.
- No new colour tokens: working = `var(--accent)`, done = `var(--green)`, needs you = whatever `.pill-needs` uses.
- No Rust changes. No version bump. Changelog bullets go under `## Unreleased`.
- Commits: Conventional Commits, scoped `sidebar`. **No `Co-Authored-By` or any AI trailer.**
- Checks: `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`.

## Review Focus

1. A status flips while the pointer is over the list: rows reorder; a click must land on the row drawn at click time, and an open rename input or context menu must survive the reorder (stable React keys by project id — Task 4).
2. A session is `stopped` but still has a stale `live` entry saying `running`: project must read idle (Task 1 test).
3. `localStorage` value for `conduit.sidebar.quietOpen` is garbage or storage throws: fold renders closed, no crash (Task 4 helper + Task 1-style unit test in `sidebarArrange.test.ts` for the parser).
4. The selected project goes quiet-eligible (its last session is stopped): it stays in the kept list (Task 1 test).
5. A project hidden by the profile filter has a `needsInput` session: it must not count in the Now badge or appear in Now (callers pass the filtered list — Task 2 test + Task 5).

## File Structure

| File | Responsibility |
| --- | --- |
| `src/sidebarArrange.ts` (new) | Rollup status, urgency order, kept/quiet split, quiet-fold flag parser. Pure. |
| `src/sidebarArrange.test.ts` (new) | Its tests. |
| `src/nowList.ts` (new) | Groups sessions into Needs you / Done / Working; needs-you count. Pure. |
| `src/nowList.test.ts` (new) | Its tests. |
| `src/store.ts` | `globalView`, `openGlobalView`, `palette`, `setPalette`. |
| `src/App.tsx` | Palette state from store; covering layer = root chat OR global view. |
| `src/components/NowView.tsx` (new) | Draws `nowList` output. |
| `src/components/StubView.tsx` (new) | Work/Docs placeholder. |
| `src/components/Sidebar.tsx` | Top block, Rooms section, status label, arranged list, Quiet fold, header `+`. |
| `src/components/Icons.tsx` | `NowIcon`, `BoardIcon` (if absent), `HashIcon`, `FileIcon` (if absent). |
| `src/theme.css` | Styles for the above. |
| `CHANGELOG.md` | Unreleased bullets. |

---

### Task 1: `sidebarArrange.ts`

**Files:**
- Create: `src/sidebarArrange.ts`, `src/sidebarArrange.test.ts`

**Interfaces:**
- Produces:

```ts
export type ProjectStatus = "needs_you" | "done" | "working" | "idle";
export const STATUS_RANK: Record<ProjectStatus, number>; // needs_you 0, done 1, working 2, idle 3
export const STATUS_LABEL: Record<ProjectStatus, string>; // "needs you", "done", "working", ""
export interface ArrangeSession { id: string; stopped?: boolean }
export interface ArrangeProject { id: string; sessions: ArrangeSession[] }
export type LiveStatuses = Record<string, { status: string } | undefined>;
export function projectStatus(p: ArrangeProject, live: LiveStatuses): ProjectStatus;
export interface SidebarEntry<P> { kind: "project"; project: P; status: ProjectStatus }
export interface SidebarArrangement<P> { entries: SidebarEntry<P>[]; quiet: P[] }
export function arrangeSidebar<P extends ArrangeProject>(
  projects: readonly P[], live: LiveStatuses, selectedProjectId: string | null,
): SidebarArrangement<P>;
export const QUIET_OPEN_KEY = "conduit.sidebar.quietOpen";
export function parseQuietOpen(raw: string | null): boolean; // "1" => true, anything else => false
```

Rules (from spec): session status `needsInput`→needs_you, `done`→done, `running`→working, else idle; `stopped === true` or no `live` entry → idle. Project status = lowest rank among sessions. Kept = status not idle, OR `id === selectedProjectId`, OR any session with a `live` entry and not stopped. `entries` = kept, stable-sorted by rank (input order breaks ties); `quiet` = the rest in input order. `kind: "project"` exists so part 2 can add `"product"`.

- [ ] **Step 1: Write failing tests** in `src/sidebarArrange.test.ts`. Helper `p(id, ...sessions)`. Tests, by name:
  - `rollup takes the most pressing session`: sessions running + needsInput → `"needs_you"`; running + done → `"done"`.
  - `a stopped session is idle even with a stale live entry`: `{id:"s",stopped:true}`, live `s: running` → `"idle"`.
  - `orders needs_you, done, working, idle and keeps input order on ties`: input ids `[w1, idleStarted, n1, d1, w2, n2]` → entries ids `[n1, n2, d1, w1, w2, idleStarted]`.
  - `a project with only stopped or never-started sessions is quiet`: lands in `quiet`, not `entries`.
  - `the selected project is never quiet`: same project with `selectedProjectId` = its id → in `entries`, status `"idle"`.
  - `a started idle session keeps its project, ranked idle`: live `s: idle` → in `entries` with `"idle"`.
  - `a project with no sessions is quiet`.
  - `every project appears exactly once`: ids of `entries` ∪ `quiet` equal input ids, no duplicates, for a mixed input of 8.
  - `parseQuietOpen`: `"1"`→true; `null`, `""`, `"true"`, `"{"`→false.
- [ ] **Step 2: Run** `pnpm test src/sidebarArrange.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement** the interface above. `Array.prototype.sort` is stable; sort a copy.
- [ ] **Step 4: Run** `pnpm test src/sidebarArrange.test.ts` — expect PASS.
- [ ] **Step 5: Commit** `feat(sidebar): arrange projects by urgency with a quiet list`.

### Task 2: `nowList.ts`

**Files:**
- Create: `src/nowList.ts`, `src/nowList.test.ts`

**Interfaces:**
- Consumes: nothing from Task 1 (kept independent; both read `live`).
- Produces:

```ts
export interface NowSession { id: string; name: string; agent: string; stopped?: boolean }
export interface NowProject { id: string; name: string; color?: string | null; sessions: NowSession[] }
export type NowLive = Record<string, { status: string; activity?: string; needsKind?: string } | undefined>;
export interface NowRow {
  projectId: string; projectName: string; projectColor: string | null;
  sessionId: string; sessionName: string; agent: string;
  activity?: string; needsKind?: string;
}
export interface NowGroups { needsYou: NowRow[]; done: NowRow[]; working: NowRow[] }
export function nowGroups(projects: readonly NowProject[], live: NowLive): NowGroups;
export function needsYouCount(projects: readonly NowProject[], live: NowLive): number;
```

Rows keep project order then session order. Stopped sessions and sessions with no `live` entry appear nowhere. The caller passes the profile-filtered project list. `projectColor` is the stored `color ?? null` only; the view resolves the accent.

- [ ] **Step 1: Write failing tests**:
  - `groups sessions by status in project then session order` (two projects, statuses needsInput/running/done/idle → exact row id lists per group; idle in none).
  - `a stopped session appears nowhere even with a stale running entry`.
  - `carries activity and needsKind onto the row`.
  - `needsYouCount counts only the projects it is given` (pass one of two projects → count excludes the other).
  - `empty input gives three empty groups and zero`.
- [ ] **Step 2: Run** `pnpm test src/nowList.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(sidebar): group sessions for the Now view`.

### Task 3: store slot, palette state, covering layer, views

**Files:**
- Modify: `src/store.ts` (state interface near `selectedRootChatId: string | null` ~1463; initial state ~2113; the 9 sites that set `selectedRootChatId: null`; `openRootChat` ~3250; `addRootChat` ~3210)
- Modify: `src/App.tsx` (`useState` palette at ~180; `rootChatActive` at ~144, ~1276–1300)
- Create: `src/components/NowView.tsx`, `src/components/StubView.tsx`
- Modify: `src/theme.css`

**Interfaces:**
- Consumes: `nowGroups`, `NowRow` (Task 2).
- Produces (store):

```ts
export type GlobalView = "now" | "work" | "docs";
export type PaletteKind = "quickopen" | "search" | "commands";
globalView: GlobalView | null;                 // runtime only, initial null
openGlobalView: (v: GlobalView) => void;       // sets globalView, clears selectedRootChatId
palette: PaletteKind | null;                   // runtime only, initial null
setPalette: (p: PaletteKind | null) => void;
```

- [ ] **Step 1: Store.** Add the four members. At every site that sets `selectedRootChatId: null` to focus the workspace, also set `globalView: null` (grep `selectedRootChatId: null`; `closeRootChat` included). In `openRootChat` and `addRootChat`, where `selectedRootChatId` is set to an id, also set `globalView: null`. Do not add either field to anything persisted.
- [ ] **Step 2: App palette.** Replace `const [palette, setPalette] = useState(...)` with the store's `palette`/`setPalette`; behaviour unchanged.
- [ ] **Step 3: App layer.** `const globalView = useStore((s) => s.globalView)`; `const coverActive = rootChatActive || globalView !== null`. Replace `rootChatActive` with `coverActive` in the three `display` conditions (workspace wrapper, resizer, RightColumn wrapper). Render, in the root chat's place: `rootChatActive ? <RootChatView/>` (unchanged, inside its ErrorBoundary) else `globalView === "now" ? <NowView/>` else `globalView ? <StubView name={globalView === "work" ? "Work" : "Docs"}/>`. The new views may sit in an `ErrorBoundary name="global-view"`; nothing else moves.
- [ ] **Step 4: `StubView`.** Props `{ name: string }`. Centered: the name as a heading, one line `Not built yet.` Nothing interactive.
- [ ] **Step 5: `NowView`.** Reads `projects`, `profiles`, `activeProfileId`/`windowProfile`, `live`, `autoProjectColors` from the store; filters projects with the same `inProfile` call `Sidebar()` uses (export a shared `useVisibleProjects()` hook from a new small section in `Sidebar.tsx` or a new `src/hooks/useVisibleProjects.ts` — pick the hook file; Task 5 uses it too). Draws headings `Needs you`, `Done`, `Working`, each omitted when empty; each row: accent swatch (`resolveProjectColor(projectId, projectColor, autoProjectColors)`), project name, session name, `AgentGlyph` for `agent`, then `needsLabel(needsKind).text` for needs-you rows or `activity` for working rows when present. Click → `selectSession(projectId, sessionId)` (check the store's actual signature and use it as `SessionRow` does). All groups empty → `Nothing needs you. Nothing is running.` Scrollable; styled with existing sidebar/HQ tokens.
- [ ] **Step 6: Verify.** `pnpm exec tsc --noEmit` clean; `pnpm test` green.
- [ ] **Step 7: Commit** `feat(sidebar): global Now, Work and Docs views`.

### Task 4: project status label, urgency order, Quiet fold

**Files:**
- Modify: `src/components/Sidebar.tsx` (`Sidebar()` ~139–218, `ProjectBlock` ~299–441), `src/theme.css`

**Interfaces:**
- Consumes: `arrangeSidebar`, `STATUS_LABEL`, `ProjectStatus`, `QUIET_OPEN_KEY`, `parseQuietOpen` (Task 1); `useVisibleProjects` (Task 3).

- [ ] **Step 1: Arrange.** In `Sidebar()`, read `live` and `selectedProjectId`; `const { entries, quiet } = useMemo(() => arrangeSidebar(visibleProjects, live, selectedProjectId), [...])`. Render `entries.map(e => <ProjectBlock key={e.project.id} project={e.project} status={e.status} />)`.
- [ ] **Step 2: Label.** `ProjectBlock` takes `status: ProjectStatus`. In `.project-head`, between the name and `.menu-btn`, when status is not idle render `<span className={`project-status ${status}`}><span className="project-status-dot" />{STATUS_LABEL[status]}</span>`. CSS: right-aligned, does not shrink the name below its ellipsis; colours per Global Constraints; visible collapsed and expanded.
- [ ] **Step 3: Quiet fold.** Below the entries, when `quiet.length > 0`: a divider and a button row `Quiet`, the count, a chevron (rotates when open), `aria-expanded`. State initialised from `parseQuietOpen(localStorage.getItem(QUIET_OPEN_KEY))` and written as `"1"`/`"0"`, both inside try/catch. Open → `quiet.map(p => <ProjectBlock key={p.id} project={p} status="idle" />)`.
- [ ] **Step 4: Drag still works.** Leave `onDrop` as is (it reads indices from `useStore.getState().projects`). Confirm by reading that nothing in it depends on render order.
- [ ] **Step 5: Verify.** `pnpm exec tsc --noEmit`; `pnpm test`.
- [ ] **Step 6: Commit** `feat(sidebar): project status, urgency order and the Quiet fold`.

### Task 5: top block, Rooms section, header `+`

**Files:**
- Modify: `src/components/Sidebar.tsx`, `src/components/Icons.tsx`, `src/theme.css`

**Interfaces:**
- Consumes: `openGlobalView`, `globalView`, `setPalette` (Task 3); `needsYouCount` (Task 2); `useVisibleProjects` (Task 3).

- [ ] **Step 1: Icons.** Add what is missing among `NowIcon` (dot inside a broken ring), `BoardIcon` (three uneven bars), `FileIcon`, `HashIcon`, in `Icons.tsx`'s existing component style (`size`, `className`).
- [ ] **Step 2: Top block**, first child of `.sidebar-scroll`:
  - Button `.sidebar-find`: text `Find or jump`, trailing `<kbd>` showing `⌘K` when `isMacPlatform()` (`keyboardGuards.ts`) else `Ctrl K`; `onClick={() => setPalette("commands")}`.
  - Rows `.nav-row` Now / Work / Docs: icon, label, optional trailing number; class `selected` when `globalView` equals it; click → `openGlobalView(...)`. Now's number = `needsYouCount(visibleProjects, live)`, hidden at 0, `title` = `N session(s) need you`.
- [ ] **Step 3: Rooms.** Section label text `Rooms` with a trailing `+` button (`title="New room"`, `onClick={() => void addRootChat()}`); delete the `New chat` row. In `RootChatRow` replace `ChatBubbleIcon` with `HashIcon`, keeping the `running` class and the running dot. Update the two doc comments that say "HQ chat" to "room (root chat)". Rows must not read `selected` while a global view is open: `selectedRootChatId` is already cleared by `openGlobalView`.
- [ ] **Step 4: Projects header.** Section label `Projects` with a trailing `+` (`title="Add project"`) calling the existing `pickProject`; remove the `Add Project` button from `.add-bar`, keep the pill, settings and theme switcher, and fix the bar's layout for the missing button.
- [ ] **Step 5: Section-label CSS.** `.section-label` becomes a flex row so the `+` sits at the right; the `+` is dim until hover, as the Rooms screenshot shows.
- [ ] **Step 6: Verify.** `pnpm exec tsc --noEmit`; `pnpm test`; `pnpm build`.
- [ ] **Step 7: Commit** `feat(sidebar): find bar, Now/Work/Docs rows and the Rooms section`.

### Task 6: changelog and launch check

**Files:**
- Modify: `CHANGELOG.md`

- [ ] **Step 1: Changelog.** Under `## Unreleased`, five bullets in the file's format (`- **Added|Changed — short title.** …`), written for a user: project status on the row; projects ordered by what needs you; Quiet fold; Find or jump + Now view (Work and Docs named as placeholders); HQ is now Rooms and `+` lives in section headers.
- [ ] **Step 2: Full checks.** `pnpm exec tsc --noEmit && pnpm test && pnpm build` — all pass.
- [ ] **Step 3: Launch** `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev pnpm tauri dev` and check by hand: a running session's project shows `working` and rises above idle ones; stopping all sessions of an unselected project sends it to Quiet; the fold opens, closes and remembers; Now lists the session and clicking it returns to its terminal **with the terminal's scrollback intact** (proves no remount); Work/Docs show the stub; Find or jump opens the palette; `+` on Rooms and Projects work; drag-reorder of two idle kept projects still works; light theme reads correctly.
- [ ] **Step 4: Commit** `docs(changelog): sidebar status, Quiet and the top block`.
