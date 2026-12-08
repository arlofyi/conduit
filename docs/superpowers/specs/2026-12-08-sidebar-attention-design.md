# Sidebar that shows what needs you (part 1 of 2)

Date: 2026-12-08. Status: awaiting approval.

## Intent

With many projects in Conduit, the sidebar stops answering the two questions it is opened
for: which projects are active, and which need me. Today the list is flat, in manual drag
order, and a project row shows no status at all; collapse a project and its session dots
disappear, so a busy project looks the same as a dead one.

Conduit Rooms (`~/ooozzy/conduit-rooms`, `apps/desktop/src/features/shell/`) solves this
and the founder finds it more intuitive. This design copies its sidebar into Conduit.

Part 1 (this document): the top block, the Rooms relabel, and project status, ordering and
the Quiet fold. Frontend only.

Part 2 (own design, after part 1 lands): **Products** — a persisted group of projects that
can be created, renamed, drag-sorted, and that folds its idle projects into "N quiet
repos". It touches the Rust store, so it is kept apart.

## Goals

1. A project row says what state the project is in, collapsed or not.
2. Projects that need the user come first, then finished, then working, without the user
   arranging anything.
3. Projects with nothing going on fold away, so the list stays short however many exist.
4. A top block: Find or jump, Now, Work, Docs.
5. The "HQ" section is called "Rooms" and looks like Rooms' room list.

## Non-goals

- Products (part 2).
- Rooms' Agents and Services sections. Conduit has no such concepts.
- Real Work and Docs views. Both are stubs.
- Rooms' Now dashboard (timeline, lanes, reply box). Now here is one list.
- Porting Rooms' multi-lead conversations. A "room" in Conduit is still a root chat.
- Renaming `rootChat` in code, in settings copy, or in the phone app.
- A "pin this project so it never goes quiet" switch. Open the Quiet fold instead.
- New keyboard shortcuts for Now/Work/Docs.

## Anti-goals

- **No terminal may be unmounted, remounted or reparented** by any of this. New views
  cover the workspace with CSS exactly as the root chat layer does (`App.tsx`,
  `rootChatActive`); none wraps `.term-stack` or `RightColumn`, and no `ErrorBoundary`
  goes around them.
- **The persisted project order must not change by itself.** Ordering by urgency is a
  view; `state.json`, `reorderProject` and the `project_reorder` MCP tool keep meaning
  the user's own order.
- A project the user is working in must never disappear into Quiet.
- A status label must never disagree with the session dots under it.

## Approaches

1. **A pure arrange function and a thin render (picked).** `src/sidebarArrange.ts` takes
   the visible projects, the `live` map and the selection, and returns ordered entries
   plus the quiet list. `Sidebar.tsx` draws the result. It is the shape Rooms uses, it is
   testable under node-env vitest (it must not import `store.ts`), and a product becomes
   a second entry kind in part 2 with no rewrite.
2. **Sort in the store.** Rejected: it rewrites persisted order on every status flip,
   destroys the user's drag order, and makes `project_reorder` meaningless.
3. **CSS `order` on the existing rows.** Rejected: untestable, and the Quiet fold and
   counts still need the same logic somewhere.

## Design

### Project status (the rollup)

One status per project, the most pressing among its sessions' `live[id].status`. A stopped
session, or one with no `live` entry, counts as idle.

| Session status | Project status | Label on the row | Rank |
| --- | --- | --- | --- |
| `needsInput` | needs you | `needs you` | 0 |
| `done` (finished, unseen) | done | `done` | 1 |
| `running` | working | `working` | 2 |
| otherwise | idle | none | 3 |

`done` ranks above `working` because it is waiting on the user and a working session is
not. (Rooms has three states; Conduit's `done` is a fourth it does not have. My call.)

The row shows a dot plus the label at the right of the project name, in the colour the
session dots already use for that status. An idle project shows nothing. `done` clears by
the existing rule (`useDoneSeen`), so the label and the dots cannot disagree: both read
the same `live` entry.

### Order

Entries are sorted by rank; inside one rank they keep the user's own order (the order of
`projects` in the store). The sort must be stable. Dragging a project still calls
`reorderProject` with indices from the store's list, unchanged; a drop across ranks moves
it in the stored order and shows once both are the same rank. (Rooms breaks ties by
recency; Conduit has a manual order and keeps it. My call.)

Rows move when a status changes. That is the feature; no animation is required.

### Quiet

A project is **kept** when any of these holds, else it is **quiet**:

- its status is not idle;
- it is the selected project;
- it has at least one session that has a `live` entry and is not stopped — a session whose
  agent has started this run, even if it is idle now.

So a project is quiet when nothing in it is running: no sessions, or all of them stopped,
parked or never started. Quiet projects are listed under the kept ones, behind a divider
and a fold row: `Quiet  7  >`. The fold is closed by default; its state is stored in
`localStorage` (`conduit.sidebar.quietOpen`, read defensively). Open, it lists full
`ProjectBlock`s, in the user's order, with everything they do today.

With no quiet projects the divider and fold are not drawn. (This rule is my reading of
Rooms' "idle and never talked to" for an app whose projects hold sessions rather than
chats. My call.)

### Top block

Above the sections, in this order:

- **Find or jump** — a bordered button with the shortcut at its right. It opens the
  existing command palette. The palette's open state is local to `App.tsx` today; move it
  to where the sidebar can set it (builder's choice how). Show the palette's real
  shortcut, read from wherever the menu defines it, not a hard-coded `⌘K`.
- **Now** — opens the Now view. Trailing number: how many sessions are `needsInput`
  across the visible projects; hidden at zero.
- **Work** — opens a stub. No number.
- **Docs** — opens a stub.

Exactly one sidebar row reads as selected: Now/Work/Docs when its view is open, else the
room or session as today.

### The global view slot

A new runtime-only store field, `globalView: "now" | "work" | "docs" | null`. It behaves
as `selectedRootChatId` does: every action that clears `selectedRootChatId` to focus the
workspace also clears it, selecting a room clears it, and setting it clears
`selectedRootChatId`. `App.tsx` treats "root chat or global view" as one covering layer:
the workspace and `RightColumn` wrappers get the same `display: none`, and the view
renders in the root chat's place. Not persisted; a launch never opens on one.

### Now view

`src/nowList.ts` (pure, tested, no store import) builds three groups from the visible
projects and `live`: **Needs you**, **Done**, **Working**; a group with no rows is not
drawn. A row: the project's accent (through `resolveProjectColor`), project name, session
name, the agent glyph, and what it waits for or is doing (`needsKind`, `activity`) when
known. Clicking a row runs the store's own `selectSession`, which leaves the view. With
nothing in any group: "Nothing needs you. Nothing is running."

Respects the profile filter exactly as the sidebar does.

### Work and Docs stubs

One shared placeholder component: the name, one line ("Not built yet."), nothing
interactive.

### Rooms section

- The label reads `Rooms`, with a `+` at its right that calls `addRootChat` ("New room").
  The "New chat" row is removed.
- Each row leads with `#` instead of the current icon. Rename, context menu, selection
  and the profile filter are unchanged.
- Only this section's label and tooltip copy change. Settings still says "root chats".

### Projects section header

`Projects` gets a `+` at its right that does what the bottom "Add Project" button does
today, and that button is removed from the add bar. (In part 2 the `+` becomes a menu:
project or product.) The add bar keeps status pill, settings and theme.

## Constraints

- `sidebarArrange.ts` and `nowList.ts` must be importable without `store.ts` (it touches
  `localStorage` and the Tauri bridge at module scope). Colocated vitest files.
- No native controls; use the existing `Dropdown.tsx`/icon set (`Icons.tsx`).
- Light and dark themes: status colours come from existing tokens.
- `CHANGELOG.md`: bullets under `## Unreleased`. No version bump.
- Verify by launching: `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev pnpm tauri dev`, plus
  `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`.

## Tests the arrange function must have

- needs you before done before working before idle; ties keep input order.
- a project with only stopped / never-started sessions is quiet; the same project when
  selected is kept.
- a project with a started idle session is kept, ranked idle.
- every project appears exactly once across entries and quiet.
- the rollup takes the most pressing session.

## Settled after review (my calls)

- **Colours.** `working` uses `var(--accent)` and `done` uses `var(--green)`, the tokens
  `.dot.running` / `.dot.done` use (`theme.css`). `needs you` uses whatever the sidebar's
  needs-input accessory uses today (`StatusAccessory` in `Sidebar.tsx`); no new tokens.
- **Palette.** Its open state moves into the store (`palette` + `setPalette`), replacing
  the `useState` in `App.tsx`; the sidebar button calls `setPalette("commands")`.
- **Shortcut text.** There is no frontend registry; the accelerator is `CmdOrCtrl+K` in
  `menu.rs`. Show `⌘K` on macOS and `Ctrl K` elsewhere through `isMacPlatform`
  (`keyboardGuards.ts`).
- **Stopped wins.** `session.stopped === true` is idle even if a stale `live` entry says
  otherwise.
- **`nowList.ts` takes the already-filtered project list** from its caller; it does not
  re-implement the profile filter.

## Left to the builder

- Markup and CSS for the label, the fold row and the top block, matched to the Rooms
  screenshot and Conduit's existing sidebar tokens.
- How the palette's open state reaches the sidebar.
- Whether `ProjectBlock` is split into smaller components while it is being edited.
