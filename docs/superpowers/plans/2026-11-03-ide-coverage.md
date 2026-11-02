# IDE coverage — plan

Spec: `docs/superpowers/specs/2026-11-03-ide-coverage-design.md`. All tasks done on
`feat/ide-coverage`.

1. **Diagnostics engine** — `src-tauri/src/ide_diagnostics.rs`: tsc / cargo parsers,
   checker discovery (+ references-only tsconfig), per-dir cache with debounced scheduling,
   bounded workspace wait, cold-baseline withholding, prefs, event sink. Unit tests incl. a
   fake runner for the scheduling rules.
2. **IDE host wiring** — `getDiagnostics` → `Action::Diagnostics` answered by the engine;
   `initialize` warms; baseline / Keep / `close_tab` schedule runs; `openFile.startText` →
   `locate_text` → `reveal`; parked diffs dropped when their connection ends.
3. **Selection routing** — pure `route_selection` + `IdeHost::route`; `update_context` no
   longer notifies; `ide_selection` command; `ideTargetSession` in `ideBridge.ts`;
   CodeEditorPane sends Set/Release; `useIdeBridge` sends Retarget.
4. **Commands** — `ide_selection`, `ide_set_diagnostics_prefs`, `ide_diagnostics_snapshot`,
   `ide_file_saved`, `turn_changes` (async).
5. **Editor markers** — `useIdeBridge`: snapshot + `ide-diagnostics` → `setModelMarkers`;
   models created later get theirs via `onDidCreateModel`.
6. **Diff review overlay** — queue count, nav, inline toggle, margin revert, ⌘↩, "Answer in
   terminal" (`hiddenDiffs` + chip in `Terminal.tsx`), "Keep (no changes)".
7. **Badges** — sidebar `pill-diff`, tab `tab-diff`.
8. **Review last turn** — `turn_review.rs` + `TurnReviewOverlay.tsx`; entry points in the
   sidebar session menu and the session tab menu.
9. **Settings** — two toggles in General.
10. **Verification** — cargo fmt/clippy/test, tsc, vitest, build; real-socket integration
    tests; live interactive-claude e2e (throwaway); `e2e/ide-review.e2e.ts`.
11. **Docs** — CHANGELOG `## Unreleased`, CLAUDE.md IDE section.
