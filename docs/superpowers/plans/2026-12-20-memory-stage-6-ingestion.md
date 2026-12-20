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

## As built

Branch `feat/memory-ingestion`, cut from `feat/memory-engine` (`7c55e6f`). Built 2026-12-20.

**Commits.**
- Plan: `3c8800d`.
- Tasks: `6645ea3` text, `f9e6711` pass, `ba8173e` search by page, `c796113` Sources pages and enrichment.
- Fix pass: `abe5df1`.

**Checks after the fix pass:**
- `cargo fmt --check` 0; `cargo clippy -- -D warnings` 0; `cargo test` 0 (2,430 passed).
- `pnpm exec tsc --noEmit` 0; `pnpm test --maxWorkers=4` 0 (2,443); `pnpm build` 0.

**Measured with the built binary as `--extract-text`, on Linux:**
- A hand-made PDF gave its text (0.02 s, 61 MB peak).
- A broken PDF gave "no text layer".
- A 204 KB `.docx` that inflates to 200 MB gave "no text layer" in 0.71 s at 167 MB peak: the inflate cap held.

**Dependencies.**
- Direct, under `[dependencies]` for every platform: `pdf-extract` 0.12, `calamine` 0.40, `zip` 9 (deflate only),
  `quick-xml` 0.42.
- Dev-dependency: `lopdf` 0.42, for the PDF fixture.
- New in the lockfile: adobe-cmap-parser, aes, atoi_simd, block-padding, calamine, cbc, cfb, cff-parser, cipher,
  codepage, core_detect, crossbeam-deque, crossbeam-epoch, debug_unsafe, ecb, either, encoding_rs, euclid,
  fast-float2, inout, jiff, jiff-core, jiff-static, jiff-tzdb, jiff-tzdb-platform, lopdf, md-5, multiversion_no_op,
  pdf-extract, pom, portable-atomic, portable-atomic-util, postscript, quick-xml, rangemap, rayon, rayon-core,
  stringprep, ttf-parser, type1-encoding-parser, unicode-bidi, unicode-normalization, unicode-properties, zlib-rs,
  zopfli.
- Each was checked against MIT, Apache-2.0, BSD, ISC and Zlib through `cargo metadata`. All pass.

**Final review** (fresh reviewer, Fable): 2 Critical, 16 Important, and minors.

Fixed:
- C1: the readers were listed under `cfg(unix)`, so Windows would not have compiled.
- C2: documents already in the vault when enrichment is switched on are never sent. The first call after the switch
  takes a baseline of every known hash.
- I1: purge takes every version of the document, its move and gone events, and statements that cite it.
- I2: a lost state file reads nothing in twice (the ledger is looked up by hash), and the state is saved after every
  document.
- I3: an unreadable vault, or a file iCloud took off this computer, changes nothing.
- I4: a failed reading says "could not be read". The child is killed with its whole process group and runs its own
  clock. Inherited file descriptors are closed, and the answer cap is 8 MiB.
- I5: the mtime comparison has the JSON slack. A file over 25 MB is never read to hash it.
- I6: page rows stay out of the record search, so the contradiction check still sees decisions.
- I8: sources stay out of "Recorded lately".
- I9: a source is named by where it is now.
- I10: the switch's wording was rewritten to match the code.
- I11: model calls are counted, a failure ends the pass, the proposal is named for the document, and enrichment does
  not run on Windows.
- I12: vault roots are compared as real folders, and the folders of scopes that are off are excluded.
- I13: a long document keeps its first pages.
- I14: Word text keeps `&`, `<` and `>`, tabs and line breaks.
- I16: an earlier version that comes back is current again.
- Office lock files are skipped.

**Rulings.**
- No `source` or `sighting` table: purge must be able to remove what the ledger knew.
- Only documents are read in (PDF, DOCX, XLSX/XLS/ODS); notes stay the vault tools' to search.
- The walk reuses `vault_index::walk`, so a linked file inside the vault is read.
- A file must be settled by its own mtime before it is read.
- A scope excludes the other scopes' vaults that sit inside it.
- One search answer per document.
- The switch is stored as `enrichSince`.
- The model runs on this computer's Claude sign-in, which the switch's wording names.
- Every edit is kept for ever (append only). A person purges a document with all its versions.
- A lost `ingest-state.json` forgets which hashes were purged, so such a file is read in again.
- `setrlimit`'s answer is not checked (macOS may refuse it); the clocks still bound the child.
- `pdf-extract` returns the pages before the first page that fails.
- Reading a cloud vault's online-only files downloads them.

**Deferred minors** (in the ledger):
- An edit while a backlog waits can leave the old version gone instead of superseded.
- A future mtime never settles.
- A linked file's target is not checked against `_conduit` and dot folders.
- Empty trailing spreadsheet cells become tabs.
- "Page N" is printed for a sheet and for a whole Word file.
- Excerpts go into the pages unescaped, apart from brackets.
- A ledger is opened for every project on every pass.
- A rebuild reads every page under the ledger map's lock.
- An accepted correction of a Sources page becomes a ruling made of excerpt text.

**Not verified.**
- The window: Sources pages in Obsidian, the switch, a proposal from a document.
- A live enrichment call.
- macOS: `RLIMIT_AS`, iCloud and cloud vaults.
- Windows: compiled in CI only, and enrichment is off there.
- No real vault of hundreds of files was tried (hashing cost on the first pass).
