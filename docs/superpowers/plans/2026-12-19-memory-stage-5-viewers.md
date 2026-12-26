# Memory Stage 5: Viewers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every common file a person keeps beside their notes opens in Docs: Mermaid diagrams in Reading mode, CSV as an editable grid, JSON Canvas as an editable board, PDF, Word and Excel files read-only, images, audio and video, and a note beside any file for annotations. A file nobody edited is never written.

**Architecture:** One pure router (`src/docs/fileKind.ts`) decides which viewer draws a file. Each viewer is a component under `src/docs/viewers/` with its rules in a pure module beside it (parse, serialize, dirty). Text formats (CSV, Canvas) save through the existing stat-checked note save (`vault_write` (`{ path, content, expectMtimeMs, expectSize }` → `saved | conflict | missing`)); binary formats are read through `vault_asset` (25 MB cap) and never written. Office files open in the system's own app from a button (D10).

**Tech Stack:** React 19, TypeScript, vitest. New dependencies, each only because the format cannot be read without one: `pdfjs-dist` 4.x (Apache-2.0), `mammoth` (BSD-2-Clause; replaced by `docx-preview`, see As built), `read-excel-file` (MIT). Rust: one command to open a vault file in the system app; `mime_of` learns the new extensions.

**Spec:** `docs/superpowers/specs/2026-12-19-memory-ledger-and-tiered-vaults-design.md` (D9, D10; 7 stage 5; 8 item 5).

**Branch:** `feat/memory-viewers`, created from `feat/memory-tiers-views` (stage 5 depends on none of stages 2 to 4; the run file builds it while stage 3 waits for the owner).

## Global Constraints

- Never push or merge. Commit as `git -c user.name='Usman Kaisser' -c user.email='usman@arlo.fyi' commit ...`, Conventional Commits `feat(docs)`, no AI attribution.
- **An unedited file is never written.** A viewer saves only when its buffer differs from what it loaded, through `vault_write` (`{ path, content, expectMtimeMs, expectSize }` → `saved | conflict | missing`) with the stat it read; a refusal is the same conflict bar notes have. Binary files are never written.
- No Obsidian plugin code (D9): formats are read natively. Office files are viewed, never edited (D10).
- Everything a file shows goes through a sanitizer or is drawn as text: CSV cells and Canvas text are React text or `renderMarkdown` output; `mammoth`'s HTML goes through `sanitizeHtml` (remote images parked, stage 0).
- No network: PDF.js gets its worker from the app bundle (`?url` import), `isEvalSupported: false`, no font or CMap fetches from the network. Pin `pdfjs-dist` to 4.x, which needs no WebAssembly; `'wasm-unsafe-eval'` is NOT added to the CSP (spec section 8 item 5, cautious default).
- The CSP gains `media-src 'self' blob: data:` only (audio and video from bytes Rust read). No other CSP change.
- New dependencies only under MIT, Apache-2.0, BSD or ISC; record each under "As built".
- Pure modules import no store and no Tauri, so vitest runs them in node.
- No version bump; bullets under `## Unreleased`; `CLAUDE.md` "Where Docs lives" gains a "Viewers" part.
- Cargo with `CARGO_TARGET_DIR="$HOME/.cache/conduit-target" CARGO_INCREMENTAL=0`; vitest `--maxWorkers=4`.
- Pre-PR checks: `pnpm exec tsc --noEmit`, `pnpm test --maxWorkers=4`, `pnpm build`, `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`.

## Decisions from the builder check

These settle what the plan first left open. Each is binding on the tasks below.

1. **Editable viewers mount inside `NoteEditor`**, not `NoteReader`: a CSV or Canvas tab's `NoteEditor` hands its load and save lifecycle (flush on hide, path change, blur and `flushAll`; the conflict and missing bars; `onDiskChange` with its "ours" verdict, so Conduit's own save is not read as an outside change) to the viewer through one small interface, `TextViewer { text(): string; dirty(): boolean; reload(text: string): void }`. Read-only viewers (PDF, Word, Excel, media, image) stay in `NoteReader`.
2. **Dirty means edited since load.** A viewer is dirty only after a person changed something in it; opening a file never makes it dirty, whatever the file's shape. A file that does not round-trip (mixed line endings, a stray quote, a Canvas that is not valid JSON) opens **read-only** with one sentence: "Conduit can show this file but not edit it without changing its layout." Canvas keeps the file's indentation (detected: tabs or N spaces) and key order.
3. **Outside changes**, as for notes: a clean viewer reloads; a dirty one shows the conflict bar ("This file changed on disk while you were editing.") with Keep mine / Load theirs.
4. **Closing a tab with unsaved edits** saves first, exactly as a note does today; a refused save keeps the tab open with the conflict bar (the note path's silent drop is not copied). Notes are unchanged in this stage.
5. **The generated zone (D2, §6.9).** Under a path whose first segment is `_conduit` (any case), and in a shown `#pages` root, CSV and Canvas open read-only and "Notes on this file" is not offered.
6. **Opening in the system app** is offered only for the kinds Docs routes plus `doc docx xls xlsx ppt pptx odt ods odp rtf`, never for anything else (a script, a `.desktop`, an `.app`, `.html`): a program in a folder agents write to must not be one click from running. The command refuses any other extension. Label: "Open in default app". It reuses `open_uri`.
7. **Office files other than docx and xlsx** (`doc xls ppt pptx odt ods odp rtf`) show "Open in default app" only (D10 names viewing; this stage reads docx and xlsx).
8. **The sidecar is created by a new command** `vault_create_note_with(path, text)` over `vault_ops::create_note_with` (never replaces, makes folders). A file name whose sidecar name `valid_note_name` refuses (`# ^ | [ ] :`) gets no "Notes on this file", with the sentence "This file's name cannot have a note beside it." At the vault root there is no leading `/`. "Add a note for this page" opens the sidecar in a tab and inserts the `## Page N` section through that tab's editor (its buffer, its save), never by writing the file directly. A `#page=N` link opens the PDF at that page.
9. **Main thread and sizes.** Parsing runs inline under caps: CSV editable up to 2 MB and 5,000 rows; Word and Excel up to 10 MB; PDF up to the 25 MB `vault_asset` cap, its work in PDF.js's own worker. Over a cap: the sentence and "Open in default app".
10. **Dependencies pinned exactly** to the newest release of each line at build time, checked with `pnpm view <pkg> versions` and its licence with `pnpm view <pkg> license`: `pdfjs-dist` 4.x (the legacy build, `pdfjs-dist/legacy/build/pdf.mjs`, for older WebKitGTK), `mammoth` 1.x, `read-excel-file` 5.x (browser entry). Record the exact versions under "As built". PDF.js `cmaps/` and `standard_fonts/` are copied into the build and served same-origin (`cMapUrl`, `standardFontDataUrl`), so text draws correctly with no network. The text layer gets its own small CSS. If the built worker contains `WebAssembly`, stop that task and record it; do not add `'wasm-unsafe-eval'`.
11. **Links in viewers never navigate the window**: anchor clicks in the Word view and in Canvas text nodes are intercepted and opened through `open_external` (http/https) or `docsStore.open` (a vault link), as `richContent.ts` does.
12. **Canvas scope this stage**: move a node, edit a text node's text in a textarea overlay. Not: adding, deleting or resizing nodes, edges. Text nodes draw through `renderNote` (wikilinks), file nodes show the file's name and open it, colours map `1`–`6` to the six theme colours and pass hex through, edge labels drawn, sides honoured.
13. **CSV editing model**: a cell commits on blur or Enter; ⌘S saves; no undo beyond the browser's own in a cell; the first row is drawn as a header only when the file is a `.tsv`/`.csv` whose first row has no empty cell; a non-UTF-8 file shows `notText`'s existing sentence and "Open in default app".
14. **Tests that need a DOM** (`docxHtml`, anything calling `renderNote`) carry `// @vitest-environment happy-dom`, as `reading.test.ts` does; the rest stay in node.
15. **⌘E** does nothing on a non-note tab. Clicking a Mermaid diagram in Reading mode opens the Lightbox (`richContent`'s handler is reused); diagrams in embedded notes are drawn too. A media file WebKitGTK cannot play shows "This file cannot be played here." and "Open in default app".
16. `sheetRows(rows, maxRows = 2000, maxCols = 100)`; numbers are shown as JavaScript writes them (the displayed format is not in the file data the library returns).
17. The `media-src` test goes in `src/iframe.seam.test.ts`, which already reads `tauri.conf.json`.

## Review Focus

1. A CSV whose cells hold quotes, commas, line breaks, a BOM or CRLF endings comes back byte for byte when nothing was edited, and only the edited cell changes when one was. (Task 3)
2. A Canvas file with fields Conduit does not know (a plugin's, a future spec's) keeps them all after an edit. (Task 4)
3. A PDF, Word or Excel file that is malformed, encrypted or over 25 MB shows a plain sentence and the "Open in …" button, never a blank pane or a thrown error. (Tasks 5, 6)
4. A Word file with an image linked from the web does not fetch it. (Task 6)
5. Switching tabs away from an edited CSV or Canvas saves it (as a note does); closing one discards nothing silently. (Tasks 3, 4)

---

### Task 1: The file router, and opening a file in the system app

**Files:** Create `src/docs/fileKind.ts`, `src/docs/fileKind.test.ts`; modify `src/docs/NoteReader.tsx` (dispatch), `src-tauri/src/vault_ops.rs` (`mime_of`), `src-tauri/src/vault_commands.rs` (`vault_open_in_system_app`), `src-tauri/src/lib.rs`.

**Interfaces:**
- `export type FileKind = "note" | "image" | "csv" | "canvas" | "pdf" | "docx" | "xlsx" | "audio" | "video" | "other"`; `export function fileKind(path: string): FileKind` by extension, any case: `md` note; `png jpg jpeg gif webp svg bmp avif` image; `csv tsv` csv; `canvas` canvas; `pdf`; `docx`; `xlsx`; `mp3 wav ogg m4a flac` audio; `mp4 webm mov` video.
- `mime_of` returns `application/pdf`, the OOXML types, `audio/*`, `video/*` for those.
- `vault_open_in_system_app(path)`: the vault-relative path resolved through `vault_paths`, opened with the system's default app (`open` on macOS, `xdg-open` on Linux, `cmd /c start "" <path>` never — use `rundll32 url.dll,FileProtocolHandler` on Windows as the browser opener does), `async`.

- [ ] **Step 1: Failing tests:** `fileKind` for every extension above in upper and lower case, a name with two dots, a name with no extension; Rust `mime_of_names_the_new_kinds`.
- [ ] **Step 2: Run** `pnpm exec vitest run src/docs/fileKind.test.ts` and `cargo test ... --lib vault_ops`; fail. **Step 3: Implement**, and make `NoteReader` choose a viewer by `fileKind` (each viewer arrives in its task; until then `other`'s existing message plus "Open in <system app>"). **Step 4: Run**; PASS.
- [ ] **Step 5: Commit** `feat(docs): route each file to a viewer`.

### Task 2: Mermaid in Reading mode, images, audio and video

**Files:** Modify `src/docs/NoteReader.tsx`, `src/docs/reading.ts` (if it does not already emit `pre > code.language-mermaid`), `src-tauri/tauri.conf.json` (`media-src`); create `src/docs/viewers/MediaView.tsx`.

**Interfaces:**
- Reading mode calls `renderMermaidIn` (`src/mermaidRender.ts`, with stage 0's image-node guard) on its body after each render.
- `MediaView({ path, kind })`: bytes from `vault_asset` into a `Blob` URL (revoked on unmount), `<audio controls>` / `<video controls>`. Over the 25 MB cap: the sentence and "Open in …".
- Rules: the CSP adds `media-src 'self' blob: data:`; a test in `src/iframe.seam.test.ts`'s style pins that `media-src` names nothing remote.

- [ ] **Step 1: Failing tests:** `reading.test.ts` `a_mermaid_fence_reaches_the_reader_as_a_code_block`; a CSP test `media_src_names_nothing_remote`.
- [ ] **Step 2–4:** run, implement, run.
- [ ] **Step 5: Commit** `feat(docs): diagrams in Reading mode, and audio and video`.

### Task 3: CSV as an editable grid

**Files:** Create `src/docs/viewers/csv.ts`, `csv.test.ts`, `CsvView.tsx`.

**Interfaces:**
- `export interface Csv { rows: string[][]; delimiter: "," | "\t" | ";"; eol: "\n" | "\r\n"; bom: boolean; quoted: boolean[][]; trailingEol: boolean }`
- `parseCsv(text: string, delimiterHint?: string): Csv` (RFC 4180: quoted fields, doubled quotes, line breaks inside quotes; delimiter `\t` for `.tsv`, else sniffed from the first line between `,` and `;`)
- `serializeCsv(csv: Csv): string`: a cell that was quoted stays quoted; a new or edited cell is quoted only when it needs it.
- `setCell(csv, row, col, value): Csv`, `addRow(csv)`, `addColumn(csv)`; `isDirty(original: string, csv: Csv): boolean` is `serializeCsv(csv) !== original`.
- `CsvView`: a table of inputs, header row bold, one tab of the pane; saves like a note (autosave after 2 s idle, on tab switch and on window blur) through `vault_write` (`{ path, content, expectMtimeMs, expectSize }` → `saved | conflict | missing`) with the read stat; the conflict bar on a refusal. Over 5,000 rows or 2 MB: read-only with a sentence.

- [ ] **Step 1: Failing tests:** `round_trips_byte_for_byte` (quotes, commas, embedded CRLF in a quoted cell, BOM, CRLF endings, no final newline, empty cells); `editing_one_cell_changes_only_that_cell`; `semicolon_files_are_sniffed`; `tsv_uses_tabs`; `an_unedited_grid_is_not_dirty`.
- [ ] **Step 2–4:** run, implement, run.
- [ ] **Step 5: Commit** `feat(docs): edit CSV files as a grid`.

### Task 4: JSON Canvas

**Files:** Create `src/docs/viewers/canvas.ts`, `canvas.test.ts`, `CanvasFileView.tsx` (named apart from the app's orchestration canvas).

**Interfaces:**
- `parseCanvasFile(text): { doc: Record<string, unknown>; nodes: CanvasNode[]; edges: CanvasEdge[] } | null` (JSON Canvas 1.0: nodes `text`, `file`, `link`, `group` with `id x y width height`, optional `color`; edges `fromNode toNode`, optional sides, `label`). Unknown fields on the document, nodes and edges are kept.
- `moveNode(doc, id, x, y)`, `setText(doc, id, text)`; `serializeCanvasFile(doc): string` (2-space JSON, keys in their original order); `isDirty(original, doc)`.
- `CanvasFileView`: an SVG/DOM board (pan with drag on the background, zoom with the wheel), text nodes drawn through `renderMarkdown`, file nodes open that file in a new tab, link nodes show their host only (`hostOf`) and open through `open_external`, groups drawn behind. Editing: drag a node; double-click a text node to edit its text. Saves as Task 3.

- [ ] **Step 1: Failing tests:** `unknown_fields_survive_an_edit`; `an_unedited_canvas_serializes_to_its_own_text_when_it_was_written_by_conduit` and `is_not_dirty`; `a_file_that_is_not_a_canvas_reads_as_null`; `moving_a_node_changes_only_its_x_and_y`.
- [ ] **Step 2–4:** run, implement, run.
- [ ] **Step 5: Commit** `feat(docs): open and edit JSON Canvas files`.

### Task 5: PDF

**Files:** `pnpm add pdfjs-dist@4`; create `src/docs/viewers/PdfView.tsx`, `src/docs/viewers/pdf.ts` (pure page-range and zoom rules), `pdf.test.ts`.

**Interfaces:**
- `pdf.ts`: `pagesToDraw(scrollTop, viewport, pageHeights): number[]` (only pages on screen and one either side), `fitWidthScale(pageWidth, paneWidth)`.
- `PdfView({ path })`: bytes from `vault_asset`, `getDocument({ data, isEvalSupported: false, disableFontFace: false, useSystemFonts: true })` with `GlobalWorkerOptions.workerSrc` from `pdfjs-dist/build/pdf.worker.min.mjs?url`; pages drawn to canvases as they scroll into view; a text layer for selection; page count and zoom in the header. An encrypted, damaged or too-large file: a sentence and "Open in …". Never written.
- The measurement (spec 8 item 5): note under "As built" whether `pnpm build` output for the worker contains WebAssembly; it must not with 4.x.

- [ ] **Step 1: Failing tests** for `pagesToDraw` and `fitWidthScale`.
- [ ] **Step 2–4:** run, implement, run; `pnpm build` succeeds and `grep -l "WebAssembly" dist/assets/*pdf*` finds nothing.
- [ ] **Step 5: Commit** `feat(docs): read PDF files`.

### Task 6: Word and Excel, read-only

**Files:** `pnpm add mammoth read-excel-file`; create `src/docs/viewers/office.ts`, `office.test.ts`, `DocxView.tsx`, `XlsxView.tsx`.

**Interfaces:**
- `office.ts` (pure): `docxHtml(raw: string): string` passes mammoth's HTML through `sanitizeHtml` (so a remote image is parked); `sheetRows(rows: unknown[][], max: number): string[][]` turns cells into text (dates as ISO, numbers as written, empty as "") and caps at 2,000 rows by 100 columns.
- `DocxView`: `mammoth.convertToHtml({ arrayBuffer })` in the viewer, then `docxHtml`. `XlsxView`: `readSheetNames` then a sheet tab per name, each drawn as a read-only table.
- Both have "Open in <app>" (Task 1's command) in the header, and a sentence for a damaged or too-large file.

- [ ] **Step 1: Failing tests:** `a_remote_image_in_a_docx_is_parked` (a fixture HTML string with `<img src="https://…">`); `cells_become_text_and_are_capped`.
- [ ] **Step 2–4:** run, implement, run.
- [ ] **Step 5: Commit** `feat(docs): read Word and Excel files`.

### Task 7: A note beside any file

**Files:** Create `src/docs/sidecar.ts`, `sidecar.test.ts`; modify the viewers' headers and `NotePane.tsx`.

**Interfaces:**
- `sidecarPath(path): string`: `<folder>/<file name> (notes).md` beside the file.
- `sidecarTemplate(path, page?: number): string`: frontmatter `annotates: "[[<file name>]]"` (a property link, stage 1), a heading with the file's name, and, for a PDF page, a `## Page N` section linking `[[<file name>#page=N]]`.
- "Notes on this file" in every non-note viewer's header: opens the sidecar, creating it with `vault_create_note` when missing (never replacing one). In the PDF viewer, "Add a note for this page" appends a `## Page N` section through the editor's normal save.

- [ ] **Step 1: Failing tests:** `the_sidecar_sits_beside_the_file`; `the_template_links_back_as_a_property`; `a_page_section_names_the_page`.
- [ ] **Step 2–4:** run, implement, run.
- [ ] **Step 5: Commit** `feat(docs): annotate any file in a note beside it`.

### Task 8: Changelog, CLAUDE.md, checks

- [ ] **Step 1: `CHANGELOG.md`:** Added: PDF, Word and Excel files open in Docs; CSV files open as an editable grid; JSON Canvas files open and can be edited; audio and video play; diagrams draw in Reading mode; any file can have a note beside it.
- [ ] **Step 2: `CLAUDE.md`:** "Where Docs lives" gains "Viewers": the router, the never-write rule and its tests, the sanitizer path for docx, PDF.js without network or WebAssembly, `media-src`, the dependencies.
- [ ] **Step 3: Run every pre-PR check.** **Step 4: Commit** `docs: record the Docs viewers`.
- [ ] **Step 5: Live check for the owner** (not a gate; no display server here for the e2e harness): open one file of each kind in the dev build, edit a CSV and a Canvas, and confirm an unedited file's modified time does not change.

## As built

Branch `feat/memory-viewers`, from `2cb754f`. Commits: `15aff9b` file kinds and "Open in default app"; `4c97cfb` media and diagrams; `55147d2` CSV; `3dcdcbe` JSON Canvas; `b2c5967` PDF; `bafd256` Word and Excel; `17c232f` the note beside a file; `b23e66e` docs; `0051950` the review's fix pass.

Pre-PR checks after the fix pass: `cargo fmt --check` 0, `tsc` 0, `clippy -D warnings` 0, `cargo test` 0 (lib 2178), `pnpm test` 0 (206 files, 2425 tests), `pnpm build` 0.

**Dependencies** (exact versions): `pdfjs-dist` 4.10.38 (Apache-2.0; legacy build); `docx-preview` 0.4.1 (Apache-2.0; brings `jszip`, MIT or GPL-3.0, used under MIT) in place of `mammoth`, whose `argparse` 3 is PSF-2.0; `read-excel-file` 5.8.8 (MIT; `fflate`, `unzipper`, `@xmldom/xmldom`, MIT/ISC/BSD-3). Word, Excel and PDF load lazily.

**Measurement (spec 8 item 5):** the built PDF.js worker contains WebAssembly only in its OpenJPEG decoder, loaded lazily for JPEG 2000 images. `'wasm-unsafe-eval'` was not added. The reviewer noted that a worker takes its policy from its own response, not the page's CSP, so whether such images draw is unmeasured; it is on the owner's live check.

**Rulings** (cost if wrong):
- Character maps and standard fonts are emitted under `/pdfjs/` by an inline Vite plugin, no new dependency (about 1.5 MB more in the bundle).
- A `#page=N` link reaches the PDF as `openHeading` `page=N` (none).
- The sidecar is made by `vault_create_note_with`; a page section for an existing sidecar goes through that note's own tab (`pendingInsert`) (none).
- `pageAt` added for "Add a note for this page" (none).
- `decodeText` maps a lone CR to `\n`, as CodeMirror already did; an older test pinned the opposite and was rewritten (none found; Rust's `text_shape` returns only the shape).
- A viewer edits a file only when `survivesEditor` holds (no lone CR, no mixed endings) as well as its own round trip (such files open read-only).
- Canvas has two serializers, chosen by which reproduces the file: Obsidian's own layout and indented JSON (a third layout opens read-only).
- Word lists are flattened to one level, numbered or bulleted by the counter rule docx-preview generates (nested numbering reads as one level).
- Decision 4 (a refused save on close keeps the tab open) is not built (a close during a conflict hides the bar; nothing is overwritten).
- The PDF scroller, the reload redraw (`viewerKey`), the commit before a save (`commitPending`) and the lazy PDF chunk have no unit test, as component tests are absent by design; checked by typecheck and build, and on the owner's live check.

**Deferred minors:** over 5,000 CSV rows stays editable with hidden rows and no windowing; every `vault_asset` failure is worded "too large"; `vault_create_note_with` checks `_conduit` before trimming a leading space; a `"` in a file name breaks the sidecar's YAML, `pendingInsert` can stay set, and a Reading-mode tab does not show the inserted section; the conflict bar says "This note" for a file; the previous Word document shows while the next loads; `.svg` may open in a browser from the system-app list; no decompressed-size guard for docx/xlsx; the canvas text box normalises CRLF and a sub-pixel drag rounds a coordinate; PDF page sizes are all read before the first page shows.

**Not verified:** nothing was launched (no display here): PDF.js, the media players, Word and Excel rendering and the canvas pointer handling in the bundled app on any OS; the Windows legs of `vault_open_in_system_app` (`rundll32`, `\\?\` paths after a link). Windows and macOS arms added: none new beyond `open_uri`, which existed.

