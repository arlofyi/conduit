# Docs viewers: a FigJam-like canvas, one spreadsheet grid, Word pages, an audio player

Date: 2026-12-26. Ships in the memory ingestion change (`feat/memory-ingestion`), on the
founder's word: what files Docs opens was decided there; this decides how they feel.

## Why

Hands-on testing of the viewers on macOS found that they read files correctly and present
them poorly: a canvas with straight unarrowed lines and file cards that show only a name, a
workbook as an unpadded table, a Word file with no page, borders or margins, and the
system's grey audio pill. The same testing found two faults in reading documents into memory.

## Part 1: two faults in reading documents

1. **A document added right after "Send new documents to Claude Haiku" was never sent.** The
   baseline of "already here" was taken at the end of the first pass after the switch (up to
   five minutes later), so it swallowed files added in between. The baseline is now a list of
   the vault's files (path, size, time; nothing is read) written when the switch is turned on.
   A file is skipped for good only if it is on that list unchanged.
2. **Attaching a notes folder read its documents without asking.** The global memory switches
   on when a vault is attached, and the pass then read every PDF, Word and spreadsheet file
   in it and kept their text. `ScopeSettings.documents` now decides, and absent means: yes for
   a folder Conduit made, no for a folder the person attached. Settings, Memory has the
   switch. Reading a file that a cloud service keeps online can download it, which the
   switch says. Sending to Haiku needs reading, so its row shows only while reading is on.
   Turning reading off reads nothing new and removes nothing already kept (find and purge
   does that).

## Part 2: small fixes

"What changed" is a plain row with an icon and a count, not an outlined box that reads as a
search field. "1 note", "1 page". Canvas colours 1 to 6 are six different colours.

## Part 3: the canvas

**The file is the truth.** `canvas.ts` keeps the parsed JSON and every edit is a pure
function from one `CanvasFile` to the next, so unknown fields survive and an unedited canvas
still writes back byte for byte. React Flow (`@xyflow/react`, MIT) draws it and reports
gestures; its state is derived from the file and never saved.

- **Tools** (a toolbar at the bottom): select (V), hand (H), sticky (S), text (T), shape (R),
  section (F), connector (C), add a file. A key acts only while the board has the keyboard.
- **Moving about:** two-finger scroll pans, pinch or Cmd/Ctrl+scroll zooms at the pointer,
  space-drag or the hand pans, zoom to fit (Shift+1), 100% (Shift+0).
- **Cards:** double-click empty board for a sticky; double-click a card to edit; drag a box to
  select several; resize; snap to neighbours' edges and centres; Cmd/Ctrl+D duplicates;
  Delete removes a card and its connectors; colour and shape from a bar over the selection.
- **Next card:** a click on a side's dot makes the next card there, already joined and open to
  type in. Tidy up lines a selection up in rows with even gaps. Both follow the founder's own
  board app (Midnight), as do the shapes and the bent connectors.
- **Connectors:** drag from the dot on any side of a card to another card. A new one is bent
  (it goes round the two cards it joins); the bar offers bent, curved, straight and dashed.
  The choice is `conduitLine` (`elbow` or `straight`; absent is curved, how other programs
  draw every line) and `conduitDashed`. Arrow at the end by default as the standard says, `fromEnd`/`toEnd`/sides/label/colour honoured.
  A side the file does not give is chosen for drawing and never written.
- **File cards** show the file: a note drawn as in Reading view (or the `subpath` section), an
  image, otherwise its kind and name. Note bodies load only while the card is on screen.
  Link cards show the site and address; nothing is fetched.
- **Sections** are the standard's groups. What a section holds is geometric and taken once at
  the start of a drag. Section backgrounds are drawn (`cover`, `ratio`, `repeat`).
- **Undo and redo** keep whole `CanvasFile` values (100), per open tab.
- **Shapes** are text cards with `conduitShape`, one of 31 names (`canvasForms.ts`: rounded,
  ellipse, diamond, cylinder, process and other flowchart shapes). The field
  is not in the standard; another program shows a rectangle and may drop the field on save.
- **Order:** the standard's z-order is array order. New cards go last, new sections first;
  selecting a card never reorders the file.
- Not built, because the standard has nowhere to keep them: drawing, stamps, voting. Live
  cursors need a server.

## Part 4: one spreadsheet grid

`SheetGrid` draws both CSV and Excel: column letters, row numbers, frozen headings, only the
visible rows and columns in the DOM, column resize, a selection moved with the keyboard,
copy as tab-separated text, a formula bar, and count/sum/average of the selection.

- **CSV is edited in it:** type to replace, Enter/F2 to edit, Tab/Enter to move, paste a
  block, clear, undo/redo, add/insert/delete rows and columns. `csv.ts` keeps its rule: only
  what was edited changes.
- **Excel is read-only.** Writing one back would lose charts, macros or styles. `xlsx.ts`
  reads the workbook itself (`fflate` to unzip, `DOMParser` for the XML) and replaces
  `read-excel-file`, which returns bare values: number formats, column widths, merged cells,
  bold/italic, fills, alignment and formulas are what make it look like Excel. Uncompressed
  size is capped before anything is unpacked. Sheet tabs sit at the bottom.

## Part 5: Word pages

docx-preview already draws pages; the sanitizer removed their classes and styles. The pages
now go into a shadow root, so their stylesheet cannot reach the app, and the sanitizer
(`docxPages`) keeps `class` and a filtered `style`. Its stylesheet is parsed by the browser
and rebuilt from allowed rules: no `@import`, no `url()` except `data:`, no `position: fixed`.
Remote images stay parked. The page is white in every theme, as paper is. Zoom and fit
width. Read-only, with "Open in default app".

## Part 6: the audio player

Play, a waveform to seek on, back and forward 10 s, speed (remembered on this computer),
keyboard (space, arrows), and "Add a note at this time", which adds a section to the note
beside the file. A waveform needs the whole recording decoded in memory, so past
`WAVE_MAX_SECONDS` (20 minutes) or 30 MB there is a plain bar instead. A file whose waveform
cannot be made still plays.

## Limits kept from before

Viewers never navigate the window, never fetch from the network, and never write a file
nobody edited. Saves stay stat-checked.

## Checks

Pure modules have colocated tests. The window is driven with the bundled app, because the
content policy does not apply under `tauri dev`.
