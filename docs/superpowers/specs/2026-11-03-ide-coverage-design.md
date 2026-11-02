# IDE coverage: diagnostics, selection routing, review UX — design

**Date:** 2026-11-03
**Status:** built on `feat/ide-coverage`
**Builds on:** `2026-09-23-ide-integration-design.md` (read that first: lock files, the
per-session server, the two-item `FILE_SAVED` contract)

## Why

An audit against the installed claude **2.1.312** (strings of the binary, then live
sessions) found that Conduit served the IDE protocol correctly but covered little of what
the CLI actually USES:

| What claude does with an IDE | Before |
| --- | --- |
| `getDiagnostics {uri}` before every Edit/Write (baseline, 500 ms budget) and `getDiagnostics {}` at the next query step (2 s budget); new ones are injected into the conversation | Always `[]`: Monaco here has syntax highlighting only, no language service, so there were never markers to answer from |
| Keeps the last `selection_changed` until the connection resets and attaches it to EVERY prompt (`selected_lines_in_ide` / `opened_file_in_ide`) | Fanned to every session in the project; never cleared |
| `openFile {filePath, startText}` | Opened the file, ignored `startText` |
| `openDiff` review | All-or-nothing, no queue count, no badge outside the session's own pane |

Also confirmed: claude exposes only `mcp__ide__getDiagnostics` and `mcp__ide__executeCode`
to the MODEL (`jn` allowlist in the binary); `getCurrentSelection`, `getOpenEditors`,
`getWorkspaceFolders`, `checkDocumentDirty`, `saveDocument` are never called by 2.1.312.
They stay served (older CLIs) but get no further work.

## Empirical findings that shape the design

1. **`TAB_CLOSED` as an `openDiff` reply means ACCEPT.** The handler maps it to
   `{newContent: <proposed>, saved: false}`, computes non-empty edits and logs
   `tengu_ext_diff_accepted`. So "let me answer in the terminal" must send NOTHING: the
   terminal prompt runs in parallel, and answering it makes claude `close_tab`.
2. **Keep with every change reverted is a reject**: zero computed edits → "User denied via
   IDE". The button says "Keep (no changes)".
3. **A selection is cleared by `{text: "", selection: {start, end}}` with NO `filePath`**:
   the handler ignores a notification without a range, and zod rejects `filePath: null`.
   Verified live: after the clear, the model reported no selection.
4. **`claude -p` never connects to an IDE.** Only interactive sessions do; any future
   end-to-end check must drive an interactive `claude` (tmux), not print mode.
5. **Diagnostics wire shape**: `[{uri:"file://…", diagnostics:[{message, severity:
   "Error"|"Warning"|"Info"|"Hint", source, code, range:{start,end}}]}]`, 0-based. A
   per-file reply must name the asked uri (claude checks `result[0].uri`).
6. **Diff ids restart at `d0` per connection**, so a parked diff surviving its connection
   collided with the next one (deduped away in the frontend, or answered with a dead rpc
   id in Rust). Pre-existing bug; fixed here.

## Diagnostics (`ide_diagnostics.rs`)

Hosting language servers costs hundreds of MB per worktree, which the original spec's
memory constraint rules out. Instead: **one cache per session directory**, filled by the
project's OWN checker and answered from instantly.

- **Checkers**: `tsc --noEmit --incremental` (the project's `node_modules/typescript`, never
  a global one; buildinfo kept under `data_dir()/ide-diagnostics`), and opt-in
  `cargo check --message-format=json`. Discovered in the session dir and its immediate
  children, skipping dot-dirs (a root session contains every worktree under
  `.claude/worktrees`), `node_modules`, `target`. A references-only tsconfig (Vite) expands
  to the projects it references. Run under `nice -n 10`, one at a time app-wide (tsc peaks
  near 1 GB), with timeouts; a timed-out run is not a result.
- **Scheduling**: the baseline call is the "an edit is imminent" signal → run after
  `EDIT_SETTLE` (300 ms, debounced). Also after a Keep verdict and a `close_tab`, on editor
  save, and `WARM_DELAY` (15 s) after a session connects. The workspace fetch waits up to
  `WORKSPACE_WAIT` (1.8 s) for a run in flight.
- **Cold baselines**: a baseline taken before the cache ever completed is empty, so every
  pre-existing error in that file would read as NEW. Those files are withheld from workspace
  replies until a warm baseline lifts them. Missing a diagnostic beats a false "you broke
  this".
- **Prefs**: per machine (`conduit.ideDiagnostics`), TypeScript on, Rust off (`cargo check`
  takes the target dir's lock and makes the agent's own builds wait).
- **Editor**: results are broadcast as `ide-diagnostics` and drawn as Monaco markers
  (`useIdeBridge.ts`). The frontend no longer pushes Monaco markers up — those markers now
  come FROM the cache, and echoing them back would be a loop.
- Alternative noted in Settings: Claude Code's own LSP plugins give the model diagnostics
  without Conduit.

## Selection routing (`ide_host::route_selection`, pure)

Per project, Rust remembers `{target session, last selection}`. Inputs: `Set` (editor
selection changed), `Release(path)` (the pane let go of `path`; ignored unless it is what
was last sent, so one pane closing cannot wipe another's), `Retarget` (the session in front
changed: clear the old one, tell the new one). The target is `ideTargetSession(layout)`
(`ideBridge.ts`): active group's active session tab, else any visible session tab, else any
session tab — the same rule the explicit "Send selection to Claude" uses.

## Review UX

- **openDiff overlay**: queue count, jump to first change, ↑/↓ between changes, per-change
  revert (Monaco `renderMarginRevertIcon`) so revert + Keep is a partial accept, inline /
  side-by-side (remembered), ⌘↩ Keep, Esc Reject, "Answer in terminal" (hide only;
  `hiddenDiffs`, pruned on every queue change because ids restart per connection).
- **Badges**: `pill-diff` on the sidebar row (also keeps the row visible in a collapsed
  project), `tab-diff` on the session tab.
- **Review last turn** (`turn_review.rs` + `TurnReviewOverlay.tsx`): reads the session's
  transcript, finds the last HUMAN prompt (`transcript_user::parse_user` bubble), and
  collects every Edit/Write result after it. The before-state is the first change's
  `originalFile`; when that is null (`contentNotInModelContext`) the patches are
  reverse-applied to the file on disk, and a reverse-apply that does not line up gives up
  honestly (`originalKnown: false`). Read-only, needs no git, costs nothing while the agent
  works. Same covers-never-replaces overlay contract as the diff review.

## Verification

- Rust unit tests for parsers, discovery, the engine's scheduling/cold-baseline rules,
  routing, `locate_text`, reverse-apply and turn collection; `tests/ide_host.rs` drives
  diagnostics, routing and the dropped-connection fix over real sockets.
- Live, against interactive claude 2.1.312 under tmux with the real `IdeHost` (throwaway
  harness, not committed): claude edited a file into a type error, printed "Found 1 new
  diagnostic issue in 1 file", and the model quoted `TS2322`; a routed selection showed as
  "⧉ Selected 1 lines from src/main.ts in Conduit" and, after the clear, the model reported
  none.
- `e2e/ide-review.e2e.ts` drives the review overlays and badges in the real window.
