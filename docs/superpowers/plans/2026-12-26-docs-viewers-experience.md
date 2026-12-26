# Plan: Docs viewers

Design: `docs/superpowers/specs/2026-12-26-docs-viewers-experience-design.md`. One commit a part.

1. Memory: `ScopeSettings.documents`, `reads_documents`, the gate in `memory_ingest::pass`,
   the baseline written by `Memory::set_scope`; Settings row; tests for both faults.
2. Small fixes: the What changed row, plurals.
3. Canvas: `canvas.ts` edits (tests first), `canvasForms.ts` (shapes), `canvasRoute.ts` (lines), `canvasFlow.ts` (file to React Flow, sides,
   section membership, snapping; pure), `CanvasFileView.tsx`, `CanvasCards.tsx`.
4. Grid: `gridModel.ts` (pure), `SheetGrid.tsx`, `CsvView.tsx`, `xlsx.ts` + `numFmt.ts`
   (pure), `XlsxView`; drop `read-excel-file`.
5. Word: `docxPages.ts` (pure), `DocxView` with a shadow root and zoom.
6. Audio: `audio.ts` (pure), `AudioPlayer.tsx`, `sidecar.ts timeSection`.
7. CHANGELOG, CLAUDE.md, full checks, bundled build driven by hand with screenshots.
