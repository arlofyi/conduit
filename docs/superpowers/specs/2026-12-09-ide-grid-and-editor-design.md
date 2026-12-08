# Pane grid and a stronger editor

Date: 2026-12-09. Status: stage 1 built on `feat/ide-grid`; stages 2 to 5 are design only.

## Why

The founder asked for two things: a pane splitter that is not messy, and an editor that is
a real IDE. Both were scoped with them on 2026-12-09:

- Splitter: the full grid. Split any pane left, right, up or down, nested to any depth.
- Editor: language intelligence, search and replace across files, editing robustness,
  navigation and git in the editor. All four, in an order this document sets.

It is built in five stages. Each one is usable and testable alone, and each ends with a
launch of the app, never with a typecheck.

## What exists today

Read from `main` at `dc91edd`.

- A project's layout is `groups` (each a list of tabs and an active tab) plus `weights`,
  one number per group. That is a single row of columns. There is no up/down split.
- The pane header is two rows at the top of the workspace (`--tabstrip-h`), one header per
  column, all at `top: 0`. `.term-stack` starts below that band.
- Terminals, editors and file viewers are placed by CSS alone (`left` and `width` in
  percent). Nothing is reparented when the layout changes. That rule is why a terminal
  survives a layout change, and this design keeps it.
- Dragging a tab or a sidebar session shows three full-height bands on each pane, 30, 40
  and 30 percent wide: split left, add as a tab, split right. The middle band looks like
  it will create a narrow pane. Nothing previews the result. There is no split command and
  no shortcut.
- One Monaco editor per group. Models live in `monaco/registry.ts`, keyed by path and
  ref-counted, with a view state per group. A file open in two groups already shares one
  model.
- The editor has: save, format on save, a banner when the file changed or vanished on
  disk, a diff against HEAD, change markers in the gutter (`git_diff_hunks`), markdown and
  image preview, diagnostics drawn from the checker cache (`ide_diagnostics.rs`), quick
  open, and find in files (`search_content`, no replace).
- The editor lacks: any language service (no definition, hover, completion, references or
  rename), autosave, replace across files, an outline, go to symbol, revert of one hunk,
  blame, and recovery of unsaved text after a crash.

## Stage 1: the pane grid

### The layout model

A layout gains a tree. A node is either a leaf naming a group, or a split with a direction
and children:

```ts
type GridNode =
  | { group: string }                                   // a group id
  | { dir: "row" | "col"; children: GridNode[]; weights: number[] };
```

`row` lays its children left to right, `col` top to bottom. `weights` is parallel to
`children` and sums to about 1, as today.

`ProjectLayout` keeps `groups`, `activeGroupId` and `weights` exactly as they are and adds
one optional field, `grid`.

- **Absent `grid` means one row of every group in order, with `weights`.** That is what
  every layout written before this feature means, so every existing `state.json` and
  every stored layout is already valid. Read it through one function, `gridOf(layout)`,
  never off the object (the `tabProjectId` rule).
- **`groups` stays the list of groups, in the tree's leaf order.** `weights` stays the
  width each group would get as a column. An older build ignores `grid`, reads those two
  and shows every pane as a column: it loses the vertical arrangement and nothing else.
- **In Rust `grid` is `Option`, `#[serde(default)]`, skipped when `None`.** A layout that
  uses no vertical split writes no `grid` key, so a build from before this reads a file it
  wrote itself. Tests pin all three: an old layout parses, a grid survives a round trip,
  a flat layout grows no key. This is the orphan-sweep rule: a `state.json` that fails to
  parse is an empty store, and the startup sweep then kills every running session.
- The tree is stored as loose JSON on the Rust side (`serde_json::Value`), validated only
  in TypeScript. Rust never needs to walk it, and a typed recursive enum there would be
  one more way for a file to fail to parse.

### Repair

`repairLayout` already runs on every layout write. It gains the tree:

- A leaf whose group is gone or empty is dropped.
- A split left with one child is replaced by that child.
- A split whose child is a split in the same direction absorbs it (no `row` inside `row`).
- A group that exists but is in no leaf is appended to the root, so no pane can be lost.
- A `grid` that is not shaped like a tree is thrown away and the layout falls back to one
  row. A bad tree must never cost the tabs.
- Weights are normalised per split.

### Geometry

`placement.ts` gains `rects(layout)`: a rectangle per group in percent of the workspace
(`left`, `top`, `width`, `height`), computed from the tree. No DOM measurement, as now.

- `.term-stack` moves to `top: 0`. Each terminal, editor and file viewer is placed at its
  group's rectangle, less the header's height at the top. Still CSS on a mounted element;
  still no reparenting and no reordering.
- Each `.group-chrome` sits at its own group's `top` and `left`.
- The board and Continuity views still start under the top band of headers
  (`top: var(--tabstrip-h)`). While one is open, only the headers along the top edge are
  drawn and the dividers are hidden: a lower pane's header sits above the view in z-order
  and would paint through it. The top headers stay because the view's own toggle is there.
- Maximize is unchanged in meaning: the maximized group gets the whole rectangle and the
  others are hidden but mounted.
- A terminal is refit when its logical box changes. Splitting a pane changes boxes, so the
  panes it touches refit once. That is correct and already how a column split behaves.

### Dividers

One divider per boundary between two children of a split, drawn from the tree: vertical
bars inside a `row`, horizontal bars inside a `col`. Dragging one changes the two weights
beside it, down to a minimum in pixels (220 wide, 140 tall), and the drag distance is
measured against that split's own size, not the window's. Double-click evens that split.

### Drop targets

While a tab or a sidebar session is dragged, each pane shows five zones and ONE preview:

- Zones: the outer 25 percent on each side is left, right, top or bottom; the middle is
  "add as a tab". Corners resolve to the nearer edge.
- The preview is a single tinted rectangle that covers exactly the area the dropped tab
  will occupy: the left half for a left split, the whole pane for the middle. It replaces
  the three bands. The zones themselves are invisible.
- The pure rule `dropZoneAt(x, y, width, height)` is tested.
- Dropping on the tab row still inserts at the caret, as now.
- The overlay stays a sibling layer above `.term-stack` that exists only during a drag. It
  wraps nothing.

### Operations

`layout.ts` gains pure, tested operations; the store only calls them:

- `splitGroup(layout, ref, targetGroupId, side, newGroupId)` for all four sides. Splitting
  a pane whose parent already runs that way inserts a sibling; otherwise the leaf becomes
  a two-child split.
- `moveTab`, `insertTabAt`, `reopenTabAt` are unchanged; they act on groups, and repair
  folds the tree after them.
- Commands and shortcuts (`paneKey.ts`): split right (Cmd+\), split down (Shift+Cmd+\),
  focus the pane to the left, right, above or below (Opt+Cmd+Arrow). On Windows and Linux
  the same with Ctrl+Alt in place of Cmd, because Ctrl+\ alone is SIGQUIT in a terminal.
  No Cmd+K chord: Cmd+K is already "Find or jump". "Split pane right", "Split pane down"
  and "Even out all panes" are in the command palette, and "Split Right" and "Split Down"
  in the tab's right-click menu. A split needs a second tab in the pane to split from.
- "Focus the pane to the left" is geometric: the pane whose rectangle is nearest in that
  direction, pure and tested.

### What does not change

Borrowed tabs, the mixed-layout badge, the session drag MIME type, hidden tabs of stopped
sessions, `followActiveTab`, and the canvas, which has its own placement.

## Stage 2: editing robustness

- **Autosave.** Off, after a delay, or when focus leaves the editor (Settings → General).
  It goes through the existing `saveFile`, so the stat check and the `saving` guard apply.
  It never saves over a file that changed on disk: that raises the existing banner.
- **Unsaved text survives a crash: already built, not part of this stage.** Hot exit
  (`hotexit.rs`, `useHotExit`, `flushHotExit`) writes the dirty set every 3 s and restores
  it into the buffer when the tab is next shown. The first draft of this spec listed it as
  new work; a second store beside it was written and removed the same day.
- **A save is checked against the file on disk** (`fsops::write_file_checked`). The stat
  the buffer was read at goes with the write; a file that is no longer that one is left
  alone and the banner is raised. This is what makes autosave safe.
- **An agent's edit to an open file.** Clean buffer: reloaded, with the cursor kept (this
  exists). Dirty buffer: the banner offers compare, keep mine, take theirs. Compare opens
  the diff editor between the two.
- **Large and binary files.** Above a size limit a file opens read-only with tokenisation
  and the minimap off; a binary file shows a notice instead of an editor. The limits are
  constants with tests.
- **The same file in two panes** already shares a model. What is added: a save in one
  marks both clean, a rename or delete updates both, and closing one never disposes the
  model the other shows (the ref-count already says so; a test pins it).

## Stage 3: search and replace across files

The search palette becomes a panel that stays open.

- Options: match case, whole word, regular expression, files to include, files to exclude.
- Results are grouped by file with the matching line; arrow keys step through them and
  the editor follows.
- Replace: one match, every match in a file, or everything. A file that is open is
  changed through its model, so undo works and it is saved like any edit. A file that is
  not open is written by Rust against the stat the search read; a file that changed since
  is skipped and listed, never overwritten (the rule `vault_links::update_links` follows).
- The search itself stays in Rust on the thread pool and can be cancelled; a new query
  drops the old one's results.

## Stage 4: navigation and git in the editor

- **Outline and breadcrumbs** for the open file, and **go to symbol** in the file (Cmd+Shift+O).
  The symbols come from the language server once stage 5 exists. Until then, from Monaco's
  own tokeniser for the languages it can do, and nothing for the rest: an empty outline is
  hidden, not drawn empty.
- **Change markers** exist. Added: click a marker to see that hunk's before and after
  inline, with "revert this change", which edits the model (so it can be undone).
- **Blame** on demand for the current line, from `git blame --porcelain` through
  `git::command`. Never on a timer.
- **Next and previous change** in the file.

## Stage 5: language intelligence

Monaco has no language service configured in Conduit. Real ones come from language
servers, run by Rust.

- **`lsp_host.rs`** starts one server per (project folder, language), on the first open of
  a file of that language, and stops it when the last such file closes or the project
  goes. It speaks the protocol's framing over the server's stdin and stdout by hand with
  `serde_json`: no async runtime and no client library, in line with the lean-dependency
  rule.
- **Servers are not bundled.** They are found in the project (`node_modules/.bin`) or on
  the user's PATH, extended with `agent::posix_path_fallback`. First two:
  `typescript-language-server` and `rust-analyzer`. A missing server is a quiet line in
  the editor's status row with the install command, not a dialog.
- **The window talks to it through Tauri commands and one event stream.** Monaco providers
  for completion, hover, definition, references, rename, signature help, document symbols
  and formatting forward to it. Every request carries the model's version and a late
  answer for an older version is dropped.
- **Diagnostics have one source per file.** Where a language server is running it supplies
  them; otherwise the checker cache does, as today. Claude's `getDiagnostics` keeps
  reading the checker cache: its baseline rules were measured against that and are not
  disturbed.
- **Commands are `(async)`**, and reading a server's output is its own thread, so nothing
  here runs on the thread that carries terminal keystrokes.
- **A server runs code the repository names.** A TypeScript server loads plugins listed in
  `tsconfig.json`; rust-analyzer runs build scripts. That is the same trust as opening the
  folder in VS Code, and it is more than Conduit's git reads allow today
  (`git::hardened_args`). So: no server starts until a file is opened in the editor, the
  feature has a switch (Settings → General), and a project can be marked "no language
  servers". The plan decides whether the first start in a project asks once.
- Windows and Linux compile the host; only macOS is verified by hand.

### Stage 5 as built (2026-12-09)

- The first start in a project asks (open question 2): default `ask`, with `on` and `off`
  in Settings → General.
- Built: completion, hover, signature help, go to definition across files, diagnostics by
  push and by pull. Not built: rename, references, code actions, server formatting.
- Found while building: TypeScript 7 is its own server and breaks
  `typescript-language-server`; it also only answers pulled diagnostics.
- The outline stays `symbols.ts` for now; `textDocument/documentSymbol` is allowed through
  the host but not yet used.

## Order and size

| Stage | What | Rough size |
| --- | --- | --- |
| 1 | Pane grid | large: model, repair, geometry, dividers, drop targets, commands |
| 2 | Editing robustness | medium |
| 3 | Search and replace | medium |
| 4 | Navigation and git | medium; outline is thin until stage 5 |
| 5 | Language intelligence | largest; its own plan |

Stage 1 first because it is what was called messy and everything else sits in its panes.
Stage 5 last because it is the largest and the only one that adds a long-lived process.

## Not in this design

- A debugger, a test runner, extensions for the editor, remote folders.
- Tabs or panes for anything but sessions and files.
- Floating panes or panes in a second window.

## Open questions for the plan

1. (Settled in stage 1: see Geometry.)
2. Whether a language server's first start in a project asks first.
3. The size limits for large files.
