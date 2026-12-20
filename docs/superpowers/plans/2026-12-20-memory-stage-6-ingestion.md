# Memory stage 6: ingestion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A document a person drops in their zone of a memory vault (PDF, Word, Excel, Markdown, text) is read in: hashed,
its text extracted in Rust, searchable with page citations, shown on a rendered source page, followed when it moves or is
deleted, and offered to the extractor for statements that wait for a look. The file itself is never written.

**Architecture:**
- `memory_ingest.rs` walks a scope's vault folder outside `_conduit/` and the dot folders.
- It hashes each file (the ledger's `source` table, one row per content hash) and records where the file was seen
  (`sighting`).
- It extracts text by kind (`memory_text.rs`, pure per format, page by page for PDF) into one `document` record per
  source, `class: found`, `integrity: external`, with a cite per page (`locator: "page:<n>"`). The index (stage 4) then
  finds it.
- A rendered page per source sits under `_conduit/Sources/`.
- The extractor (stage 4) reads a new source's text into a proposal, which waits for a look on its first run (design
  6.10).

**Tech Stack:** Rust; new crates `pdf-extract` (MIT; its `lopdf` is MIT) and `calamine` (MIT). `zip` and `quick-xml` are
already in the lockfile (via Tauri) and become direct dependencies. Every transitive crate is checked to be MIT,
Apache-2.0, BSD, ISC or Zlib before the first build.

**Spec:** `docs/superpowers/specs/2026-12-19-memory-ledger-and-tiered-vaults-design.md` (D2, 6.3, 6.4 `source` and
`sighting`, 6.5 `external`, 6.9, 6.10, 7 row 6), the research report R09 (pure-Rust extraction first, heavy parsing
optional), and the addendum (every new read path through the access function).

**Branch:** `feat/memory-ingestion`, cut from `feat/memory-engine`.

## Global Constraints

- The person's zone is never written: no file under the vault but `_conduit/` is created, changed, moved or deleted
  (D2). A test hashes every file before and after a run.
- Only scopes whose vault the scope's own memory renders into are walked: global (when on), profiles, projects. Never
  a session scope, never a private compartment, never an `agent:` scope.
- Reads go through `memory_access`: a document record lives in its scope's ledger and is found only by callers who may
  read that scope.
- Limits: a file over `INGEST_FILE_MAX` (25 MB, the viewers' asset cap) is recorded as a sighting with no text; at most
  `INGEST_TEXT_MAX` (2 MB) of text per source; `INGEST_FILES_PER_PASS` 200 per pass, the rest next pass.
- A pass runs on its own thread, at most one per scope at a time, on vault change and at start; never under
  `cfg(test)` by itself.
- A scan or an image-only PDF has no text layer: it is recorded with no text and says so on its page. OCR is not in
  this stage (R09: heavy parsing is an opt-in service).

## Review Focus

1. A file renamed or moved inside the vault (same bytes): no second document, one new sighting, the old path gone
   from the page.
2. A file deleted: its document stays (the ledger is append only), marked "no longer in the vault" on its page and in
   search results; a purge still removes it.
3. A file edited: a new source and a new document that `supersedes` the old one.
4. A PDF that fails to parse, an encrypted one, or a zip bomb posing as DOCX: no panic, no unbounded memory; recorded
   with no text.
5. The same document in two scopes' vaults: one document per scope, each found only by that scope's readers.

---

### Task 1: Text by format (`memory_text.rs`, pure)

- [ ] `pub fn extract(kind: Kind, bytes: &[u8]) -> Extracted { pages: Vec<String>, note: Option<&'static str> }`
  for `pdf` (per page, `pdf-extract`), `docx` (zip + `quick-xml`: `w:p` text, one page), `xlsx`/`xls`/`ods`
  (`calamine`: one page per sheet, tab-separated rows), `md`/`txt`/`csv` (as text). Kinds come from
  `file_kinds.json` (shared with the window).
- [ ] Guards: zip entries capped (100 MB uncompressed in total, 10,000 entries); any parser error or panic
  (`catch_unwind`) is `note: Some("no text layer")`.
- [ ] Tests: a two-page PDF fixture (generated in the test with `lopdf`) gives two pages; a DOCX built in the test with
  `zip` gives its paragraphs; an XLSX fixture gives its rows; a broken file gives the note; a zip bomb (a 1 MB
  entry claiming 1 GB) stops at the cap.

### Task 2: Sources and sightings

- [ ] `Ledger::put_source(hash, kind, bytes)` (insert-or-ignore), `Ledger::sight(hash, root, rel, at)`,
  `Ledger::sightings(hash) -> Vec<(root, rel, at)>`.
- [ ] `memory_ingest::pass(memory, scope) -> PassReport` walks the vault (skipping `_conduit/`, dot folders and
  symbolic links), hashes changed files (by size and mtime against `ingest-state.json` in the scope's own folder), adds
  a source and a sighting, extracts text for a new hash, and appends the document record:
  - `kind: "document"`, `type: "source"`, `body` = the file name, `data: {hash, name, rel, pages, note}`;
  - the full text as a blob;
  - cites `page:<n>`, each with that page's first 200 characters;
  - an edited file `supersedes` the record of its previous hash at that path.
- [ ] A path that is gone records a `source.gone` event linking the document. Search shows "no longer in the vault".
- [ ] Tests: Review Focus 1 to 3 and 5; byte-identical vault before and after; limits.

### Task 3: Page citations in search

- [ ] The index gets one row per page for a source document (`fts` row id `<record id>#<n>`); `memory_search` answers
  `[scope] date source: name, page N: excerpt`.
- [ ] Done-when test: a PDF written into a project's vault folder is found by a word on its page 2, the answer names
  page 2, and the file's bytes are unchanged.

### Task 4: The source page and enrichment

- [ ] `_conduit/Sources/<name>.md` per source document: name, where it is (all sightings), pages and their first lines,
  "no longer in the vault" when gone. Written by the renderer under its existing rules.
- [ ] Enrichment: a new source's text, cut like a transcript (`memory_extract::chunks`), is read by the extractor. The
  statements are filed as a proposal into that scope (`integrity: external`, `class: model`, cites `page:<n>`) and
  always wait for a look. The switch is the scope's `consolidate`. It never runs under `cfg(test)`.
- [ ] Tests: the page lists pages and sightings; with a fake model, a proposal with page cites is filed and not
  auto-accepted.

### Closing checks

The six pre-PR checks; a fresh review on `fable`; one fix pass; "As built".

## Builder check (fresh subagent, 2026-12-20), settled

Thirteen gaps; the tasks above read with these. Where this section and a task differ, this section wins.

1. **What is ingested: documents only.** PDF, DOCX, XLSX, XLS and ODS (`memory_ingest::ingest_kind`, its own list,
   not `file_kinds.json`). Markdown, text and CSV are notes the vault tools already search, and the editor autosaves
   them every 2 s. iCloud placeholders (`*.icloud`) are skipped.
2. **The walk** covers the vault's `root` (D2: the person's zone is read in whether or not Conduit's pages go there).
   It skips:
   - `_conduit` at any depth, dot folders, symbolic links, Obsidian's `userIgnoreFilters`;
   - every other scope's vault root nested inside it, and every folder in an exclude list the caller passes: Conduit's
     data folder, and every private session's worktree;
   - the whole scope, when its root is inside Conduit's data folder or contains it (a sealed compartment must never be
     walked).

   Scopes walked: global, profiles and projects, while on. Never session, private or `agent:` scopes. A global
   record's readers are the global vault's own readers, so nothing is widened.
3. **No `source` and `sighting` rows** in this stage: `source` refuses DELETE by trigger, and purge must remove what
   it knew. A document's own data holds everything:
   `data: {name, hash (the file's), text (the hash of its text blob), pages: [{n, excerpt}], rel}`.
   Its text blob is a JSON array of page texts, at most 1 MiB (`BLOB_MAX_BYTES`, design 6.4). Over that, only the
   name and the hash are kept.
4. **Purge** removes blobs named under `data.text` too. `Index::remove` and the tombstone sweep remove `<id>` and every
   `<id>#<n>` page row. A purged document's file hash is marked purged in `ingest-state.json` and never ingested
   again in that scope while the file stays. Purging the same file in another scope (same `data.hash`) is a purge of
   that copy too.
5. **Moves, gone, return.** `ingest-state.json` keeps, per hash, the document id and its current paths, set by the
   last pass.
   - A known hash at a new path appends a `source.moved` event with `{rel}` and a link `source` to the document.
   - A hash that is nowhere any more appends `source.gone`: a plain event and link, not a retraction.
   - A gone hash that comes back appends `source.moved`.
   - An edit at a path (new hash where an old one was) is a new document that `supersedes` the old.
   - An edit back to earlier bytes is that hash coming back.
   - The source page lists current paths from the latest `source.moved`, and "no longer in the vault" after a
     `source.gone`.
6. **Bounds.**
   - A file must be unchanged for `SETTLE_SECS` (10 s). At most `INGEST_FILES_PER_PASS` (50) new files are taken per
     pass.
   - The file size cap is 25 MB (above it: name and hash only; the hash is streamed).
   - Text is extracted in a CHILD PROCESS: this binary run as `--extract-text <path> <kind>` (dispatched in `main.rs`
     beside `sudo_entry`). On unix its address space is capped at 1 GiB (`setrlimit RLIMIT_AS`). It is killed after
     30 s, and its output (JSON pages) is capped at 2 MiB. A hostile or broken file costs that child, never the app.
   - Zip readers count inflated bytes through `take`.
7. **When.** A background thread (`ingest_loop`, started in `setup`) runs a pass over every scope at start and then
   every `INGEST_EVERY` (5 min). It gets the scopes and the exclude list from a closure built from the store, as the
   namer is. Under `cfg(test)` nothing runs by itself; tests call `pass` directly.
8. **Search.**
   - One extra index row per page, `<id>#<n>`, holding the page text.
   - `Ledger::search` resolves a page row to its document and answers a `page`. Hits are deduplicated per document,
     keeping the best page.
   - `Hit.page: Option<usize>`.
   - `memory_search` prints `source: <name>, page N: <excerpt>` and "(no longer in the vault)".
   - `half_life_days("source")` is 365.
   - A rebuild re-adds page rows from the text blob.
9. **Pages.**
   - Type `source` stays out of Documents, Home counts, Timeline and Sessions.
   - `_conduit/Sources/<name>.md` per source holds its name, current paths or "no longer in the vault", its pages and
     their first lines, and its evidence link.
   - A person's edit to a source page becomes a correction like any other, and is accepted as a ruling.
   - A pass that finds nothing appends nothing and renders nothing.
10. **Dependencies.**
    - New: `pdf-extract` 0.12 (MIT) and `calamine` 0.40 (MIT), with `lopdf` 0.48 (MIT) as a dev-dependency for the
      test fixture.
    - `zip` 9 and `quick-xml` 0.37 become direct (deflate needed for DOCX).
    - Every transitive crate was checked against MIT, Apache-2.0, BSD, ISC and Zlib: all pass. About 28 are new to the
      lockfile; they are listed under "As built".
11. **Enrichment is off by default** (`ScopeSettings.enrich: Option<bool>`, None = off), per scope, with a switch in
    Settings, Memory: the person's documents go to a cloud model only when they say so.
    - When on, only documents ingested after the switch went on are read: no first-pass flood.
    - At most `ENRICH_PER_PASS` 3 model calls per pass.
    - Pages become numbered lines (`n` = page), chunked from the start (`chunks_from_start`).
    - The prompt is the document wording (`prompt_document`).
    - It is filed with `propose(..., sources = [(ledger, doc id)])`, `integrity: external`, cites `page:<n>` with
      `source_id` set to the document id. The proposal always waits.
    - The model runs under the default account.
12. **Types.** `source` (a document's type), `source.moved` and `source.gone` extend design 6.4's list for this stage.
13. **Ruled:** an edit back to earlier bytes does not reopen the superseded document; it records the hash's return.
    Cost if wrong: the page shows the newer document as current while the file holds the older text.
