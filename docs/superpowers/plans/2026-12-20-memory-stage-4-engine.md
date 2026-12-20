# Memory stage 4: the memory engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Memory becomes searchable, ranked and cleanable. Conduit keeps its own copy of each session's transcript and
reads it into proposed statements. A decision that conflicts with one in force is flagged, and a person can purge a
record for good. Then hired agents' memory moves onto the ledger.

**Architecture:**
- One rebuildable FTS5 index per scope (`index.db`), kept in step with the ledger on append and purge.
- `memory_search` asks `memory_access::readable` first, then ranks only what the caller may read (`memory_rank`,
  pure).
- A transcript mirror per Claude session sits in its scope's folder. One extractor (`memory_extract`) turns text into
  statements with citations, through a no-tool model call (`claude -p`, Haiku). It serves sessions and hired agents
  alike.
- Purge is the ledger's, extended to the index; the window gets a search with a purge dialog.
- Hired agents get a scope each (`agent:<id>`), filled once from Open Graph Memory and kept by the same extractor. Their
  `recall` and `history` answer from the ledger.

**Tech Stack:** Rust (rusqlite with bundled FTS5), React 19 + TypeScript, the agents engine (Bun, TypeScript).

**Spec:**
- `docs/superpowers/specs/2026-12-19-memory-ledger-and-tiered-vaults-design.md`: sections 6.3, 6.4 (purge), 6.8,
  6.10 (contradiction), 6.11 (rank), 7 (row 4), 8 (measurement 4), 9.
- `docs/superpowers/specs/2026-12-20-memory-addendum-isolation-and-hired-agent-memory.md`: Part 2, and 1.6 ("memory_search
  in stage 4 must use the access function").

**Branch:** `feat/memory-engine`, cut from `feat/memory-isolation`.

## Global Constraints

- Every new read path (search, recall, the window's search) asks `memory_access::readable` / `decide` BEFORE it
  ranks or counts; refused and "no such scope" answer alike. Isolation and the private group hold there.
- Every answer carrying remembered text ends with `NOTE_TEXT_NOTICE` and `MEMORY_PRECEDENCE`.
- A model-made record is `class: model`, `integrity: agent` at most, and goes through review like any agent
  statement. It never closes a record by itself.
- A private session's transcript is never sent to a model. Its mirror lives only in its sealed compartment.
- Nothing stores a weight (6.11): rank is computed when read.
- The engine stays a readable diff from Rooms: every change is behind `CONDUIT_EMBEDDED=1` and is a row in
  `sidecars/agents/README.md`.
- The old Open Graph Memory store is never written or deleted by Conduit.
- Measurements first, with the pass bar written before the run; a bar that is missed leaves the feature off (the
  cautious default) and the State table says so with the numbers.
- No new dependency. FTS5 must come from rusqlite's bundled SQLite; if it is not compiled in, turning on a feature
  of the same crate (MIT) is allowed and recorded. A `LIKE` scan instead of FTS5 is not acceptable.

## Review Focus

1. A search whose words match a record in a scope the caller may not read: no hit, no count, no different wording.
2. A purge of a record that another record supersedes: the later record reads "replaced a purged record", nothing of
   the purged text survives in the index, the blobs or the WAL.
3. A transcript that shrinks (a `/clear` that starts a new file under the same id): the mirror never shrinks.
4. The extractor's answer is not JSON, is truncated, or cites a line that is not in the input: no statement is kept.
5. The import run twice, or interrupted halfway: the record count is the same as one clean run.

---

### Task 1: The index

**Files:** Create `src-tauri/src/memory_index.rs`. Modify `src-tauri/src/memory_store.rs` (append and purge keep it
in step), `src-tauri/src/memory.rs` (`Memory::index(scope, sealed)`).

**Interfaces — Produces:**
- `pub struct Index` over `<scope dir>/index.db` (0600): table `doc(seq INTEGER PRIMARY KEY, id TEXT UNIQUE)` and
  FTS5 table `fts(id UNINDEXED, body, files)` with `tokenize='unicode61 remove_diacritics 2'`.
- `Index::open(dir) -> Result<Index, String>`; `index_record(&Record)`; `remove(id)`; `rebuild(&Ledger)`;
  `search(query: &str, limit: usize) -> Vec<(String /*id*/, f64 /*bm25*/)>`. A query is turned into FTS5 terms by
  `fts_query(text) -> Option<String>` (pure: words of 2+ letters, each quoted, joined by OR; FTS syntax never passes
  through).
- `Ledger::append` calls a hook the `Memory` installs (`Ledger::set_on_append`), so the index follows every append;
  `Ledger::purge` removes the index row before its `VACUUM` and runs `INSERT INTO fts(fts) VALUES('optimize')`.
- On open, an index whose newest `seq` is behind the ledger's is rebuilt from the ledger.

- [ ] Tests: a record is found by a word of its body and by a cited file path; FTS operators in a query are inert
  (`"a OR"`, `NEAR(`, `*`); purge removes the hit and leaves no row; an index deleted from disk is rebuilt on open; a
  test that the bundled SQLite has FTS5 (`SELECT sqlite_compileoption_used('ENABLE_FTS5')`).

### Task 2: Rank

**Files:** Create `src-tauri/src/memory_rank.rs` (pure).

**Interfaces — Produces:** `pub fn rank(r: &RankInput, now_ms: i64) -> f64` with `RankInput { relevance: f64,
type_: String, closed: bool, integrity: Integrity, recorded_at: i64, confirmations: u32 }`; `HALF_LIFE_DAYS` per
type (decision 365, ruling 730, preference 365, fact 180, question 30, log 14, document 365, events 30).
Closed always ranks below every open record. Integrity weight: human 1.5, reviewed 1.3, system 1.0, agent 0.8,
external 0.7. Confirmations are records that `link` to it (`carries`, `confirms`) and count once each, capped at 5.

- [ ] Tests: a closed decision ranks last against any open one; a newer decision beats an older one of equal
  relevance; human beats agent at equal age; half-life halves the time factor.

### Task 3: `memory_search`

**Files:** `src-tauri/src/docs_mcp.rs` (tool spec, dispatch, `allowed_tool_names`, the skill text check),
`src-tauri/src/memory.rs` (`Memory::search(caller, query, scope?, limit)`),
`resources/conduit-plugin/skills/conduit/SKILL.md`.

**Interfaces — Produces:** `Memory::search(&self, caller: &memory_access::Caller, query: &str, scope: Option<&Scope>,
limit: usize) -> Vec<Hit>`; `Hit { scope: Scope, record: Record, closed: bool, score: f64 }`. `SEARCH_MAX` 20.

- Scopes are `readable(caller)` (or the one named, only if readable); each is opened sealed by `sealed_for`. Results
  are merged, ranked by `memory_rank::rank` and cut to the limit only after filtering.
- The answer: one line per hit, `[scope word] date type: first line (closed: "replaced on date")`, then the notices.
  An unknown or unreadable `scope` answers exactly as an empty one.

- [ ] Tests: done-when for isolation and the group (an isolated session finds only its own records; a private
  Conductor finds its private worker's; a sibling does not); Review Focus 1; a closed decision ranks below its
  replacement.

### Task 4: The contradiction flag

**Files:** `src-tauri/src/memory_propose.rs`, `src-tauri/src/memory_statement.rs`, the review screen
(`src/docs/WhatChanged.tsx` and its pure rules).

**Interfaces — Produces:** `memory_propose::contradicts(index, ledger, statement) -> Vec<String>`: decisions in force
in the target scope whose FTS match on the statement's words scores at or above `CONTRADICTION_MIN` (set from the
test fixture), excluding itself. A proposal item that has any carries `data.contradicts: [ids]`; such a bundle always
waits for a look, even with auto-accept on. Accepting an item lets the person choose "replaces it" (the accepted
record `supersedes` the old one) or "keep both".

- [ ] Tests: a new decision "Use Postgres" against "Use SQLite for the ledger" in force is flagged; an unrelated one
  is not; auto-accept does not accept a flagged bundle; accepting with "replaces" closes the old decision, which then
  ranks last in `memory_search` (design row 4's first done-when).

### Task 5: The transcript mirror

**Files:** Create `src-tauri/src/memory_mirror.rs`. Modify `src-tauri/src/memory.rs` (`on_hook`, turn end and session
end).

**Interfaces — Produces:** `mirror_path(memory_dir, scope_dir) -> PathBuf` (`<scope folder>/transcript.jsonl`, the
sealed compartment's for a private session); `save(src, dst) -> io::Result<bool>` (never shrinks: a shorter source is
a new conversation and is appended after a separator line `{"conduitMirror":"restarted"}`; written 0600).
Claude sessions only (their transcript path is `store.claude_conversation_id` + `pty::session_projects_dir`).

- [ ] Tests: a growing source is copied; a shorter source does not shrink the mirror; a private session's mirror is
  in its compartment and nowhere else; the file is 0600.

### Task 6: The extractor and consolidation

**Files:** Create `src-tauri/src/memory_extract.rs` (prompt, parsing: pure; the model call: a seam). Modify
`src-tauri/src/memory.rs` (`consolidate` after a session's end, on its own thread),
`src-tauri/src/memory_settings.rs` (`consolidate: bool`, default from the measurement), Settings, Memory (one
switch).

**Interfaces — Produces:**
- `pub struct Line { pub n: usize, pub text: String }`; `pub fn prompt(lines: &[Line]) -> String`;
  `pub fn parse(answer: &str, lines: &[Line]) -> Vec<Extracted>`; `Extracted { type_: String, body: String,
  lines: Vec<usize> }`. Only types in `STATEMENT_TYPES`; a statement whose cited lines are not in the input, or with
  no line, is dropped; at most `EXTRACT_MAX` 12 per run; bodies clamp to `BODY_MAX_BYTES`.
- `pub trait Model { fn complete(&self, prompt: &str) -> Result<String, String>; }`; `ClaudeHaiku` runs
  `claude -p --model haiku --output-format text --strict-mcp-config --allowedTools ""` in an empty temp folder with
  the prompt on stdin, 120 s deadline, the same account redirect as the session, never for a private session.
- `Memory::consolidate(facts)`: the mirror's lines since the last consolidated line (kept in
  `memory/consolidated.json`) → extracted statements → appended to the session's own scope as `class: model`,
  `integrity: agent`, cites `locator: "transcript:<line>"`, `data.extractor`. They ride the session's end bundle.
- **Measurement 4, before wiring it on:** `tests/fixtures/extractor/*.json` (8 Conduit-shaped inputs: a spec note,
  agent turns with tool calls, a decision reversed mid-conversation, a secret pasted in) each with the statements a
  person expects. Pass bar, written now: at least 75% of expected statements found (keyword match), at most one
  statement per input that the input does not support, and no secret-shaped text kept (`scan_sensitivity` finds
  nothing in the output). Run once with the real model (`CONDUIT_RUN_EXTRACTOR=1 cargo test -- --ignored
  extractor_measurement`). Passed: `consolidate` defaults on for shared sessions; missed: off, and the State table
  records the numbers.

- [ ] Tests (with a fake `Model`): parse drops invented lines and unknown types; a private session is never
  consolidated; a second consolidation reads only new lines; statements land in the session's own scope with cites.

### Task 7: Purge with its dialog

**Files:** `src-tauri/src/memory.rs` (`Memory::purge(scope, id, reason_class)`), a `memory_purge` and a
`memory_search_person` Tauri command, `src/docs/MemorySearch.tsx` (+ pure `src/docs/memorySearch.ts` and test).

**Interfaces — Produces:** reason classes `secret`, `private`, `wrong`, `other`; the person's search reads the active
profile's scopes and global (`CallerKind::Person`, decision 6.6); the dialog names the record, says it cannot be
undone and that agents' own transcripts, Continuity, provider logs and git history are not reached (design 9).

- [ ] Tests (done-when): a planted secret in a statement and its blob is gone from the ledger, the blobs, the index
  and the WAL (`grep` the files) after purge; a record that superseded it reads "replaced a purged record"; the
  window's rules (`memorySearch.ts`) word the dialog.

### Task 8: Hired agents' memory on the ledger (last; addendum Part 2)

**Files:** `src-tauri/src/memory_scope.rs` (`Scope::Agent(id)`, key `agent:<id>`, folder `agent-<id>`),
`memory_access.rs` (an `Agent` scope is readable by the person and by `CallerKind::Hired` whose `place` names it;
nobody else), `docs_mcp.rs` (engine door: `memory_recall(question)`, `memory_subject(subject)`,
`memory_claims()`, `memory_mark_wrong(id)`, `memory_ingest(sources)`), create `src-tauri/src/memory_import.rs`, the
engine (`sidecars/agents/src/memory/agentMemory.ts` behind `CONDUIT_EMBEDDED=1`, README table row).

**Interfaces — Produces:**
- `memory_import::import_ogm(db_copy: &Path, memory: &Memory) -> ImportReport` reads a COPY of
  `<dataDir>/agents/memory.db` (copied with its `-wal` into a temp folder first; the original is never opened for
  write): each claim becomes a `statement` in `agent:<scope>` with `data.ogm_id`, `recorded_at` and `valid_from` from
  the claim, its source texts as blobs and cites; a claim with `retracts` becomes a `retracts` record by the person; a
  record with that `ogm_id` already present is skipped (run twice: same count).
- **Measurement before the switch:** a fixed fixture OGM database (`tests/fixtures/ogm/`, 30 claims) and 10
  questions; pass bar written now: the expected claim is in the top 5 of `memory_search` for at least 8 of 10. Missed:
  hired agents stay on Open Graph Memory, nothing switches, the State table records the numbers.
- Passed: the engine (embedded) answers `recall`, `history` and the Memory tab from the door, sends each exchange to
  `memory_ingest`, and marks wrong through `memory_mark_wrong`. Open Graph Memory stays vendored for the import.

- [ ] Tests (addendum 2.4): recall finds a fact from before the import and one ingested after; marking a claim wrong
  takes it out of recall; purge reaches an `agent:` scope; a session, a Lead and a second hired agent are refused an
  agent's scope and the answer equals an unknown scope's; the import run twice leaves the same count and the source
  database's bytes unchanged.

### Closing checks

The six pre-PR checks; the engine's two test runs (`pnpm test` and `bunx --bun vitest run --config
vitest.bun.config.ts` in `sidecars/agents`); a fresh review on `fable`; one fix pass; "As built" with both
measurements.

## Builder check (fresh subagent, 2026-12-20), settled

Fifteen gaps; each is settled here and the tasks read with these.

1. **The extractor runs no tool and leaves nothing behind.** The call is `claude -p --model haiku --tools ""
   --strict-mcp-config --mcp-config '{"mcpServers":{}}' --setting-sources "" --disable-slash-commands
   --no-session-persistence --system-prompt <EXTRACTOR_SYSTEM>`, with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, cwd a 0700
   temp folder under `<dataDir>/memory/tmp/`, the prompt on stdin, 120 s deadline (flags read from `claude --help`,
   2.1.353). Before it is wired on, a probe run asks the model to list or use any tool and must show none was
   available (recorded under "As built"). The transcript text is wrapped as quoted data in the prompt.
2. **Once private, never mirrored or consolidated.** A session that has a sealed compartment
   (`memory/private/session-<id>` exists) or is private now is never mirrored into a shared folder nor consolidated,
   whatever its switch says later (`Memory::ever_private`).
3. **Purge reaches every copy Conduit made.**
   - `Ledger::purge` also removes blobs named by `data.hash` and by every item in `data.items`.
   - It runs `PRAGMA secure_delete=ON` for the delete, then `VACUUM` followed by `wal_checkpoint(TRUNCATE)`.
   - `index.db` gets the same treatment: `secure_delete`, the FTS `delete` and `optimize`, `VACUUM`, checkpoint.
   - Purging a record also purges the records that carry or copy it (`link` rel `carries` in other ledgers, and a
     `promotion.proposed` whose `data.items` hold it). Each scope then renders again, which rewrites its pages and
     `render-state` copies.
   - The dialog offers to delete the session's transcript mirror too (a file Conduit owns).
   - The person's search covers the active profile's project, session and private-compartment scopes, global, and
     every `agent:` scope.
   - Design 9's list is what purge cannot reach: agents' own transcripts, Continuity, provider logs and git history.
4. **Which hired agent is calling.**
   - The engine names the agent by its id, `?engine=<agent id>` (it sends the display name today).
   - The door's key stays the engine's own. Conduit trusts the engine's word on which hired agent a call is for, as
     Open Graph Memory did, since the engine is Conduit's own process.
   - A Lead's calls carry no agent id and get no `agent:` scope.
   - `Caller.agent_id: Option<String>`; `Place` is unchanged.
   - `memory_mark_wrong` writes `integrity: human` only for the Memory tab's route. The person's click goes through
     the engine's token-checked API, and the agent's own tool may not call it.
   - Ruling: this is the trust Rooms' memory already had. Cost if wrong: an engine bug could cross agents' memories.
5. **`Scope::Agent` everywhere.**
   - `is_on` defaults it on.
   - Every match and parser gets the case: `key`, `parse`, `from_dir_name`, `dir_name`, `scope_word`,
     `shared_scopes`, `showable`, `in_active_profile`, `scopeWords`, `WhatChanged`, and the Settings list.
   - `after_change` renders no pages for it.
   - `access_for` gives an `Agent` scope no vault root. It is read only through the memory tools.
6. **The mirror has a cursor per conversation.** `memory/mirror.json` keeps, per session, the conversation id and
   the bytes already copied. A new conversation id appends a separator line and starts its cursor at 0. A shorter
   file under the same id also appends a separator and starts at 0. Neither ever shrinks the mirror.
7. **Model-made statements always wait for a look.** `consolidate` runs before the end bundle: `bundle_on_end` runs
   on the session's end thread after `consolidate` returns, or after its 120 s deadline passes. A bundle holding a
   `class: model` item is never auto-accepted.
8. **What the mirror needs.** The `SessionFacts` gets `conversation_id: Option<String>` and
   `projects_dir: Option<String>` from `Store::memory_facts` (`claude_conversation_id`, the session's
   account-resolved projects dir). A hook body's `transcript_path` is never used.
9. **The extractor's input.** Lines are `transcript::parse_line` items of kind user text and assistant text only;
   tool calls and results are left out. Each line is clamped to 2,000 characters. Runs are cut into chunks of at most
   `EXTRACT_INPUT_MAX` 40,000 characters, newest first, up to 3 chunks a session end. Tests never touch
   `store::data_dir()`: the model call takes its folder as a parameter. A hired agent's ingest uses the default
   account.
10. **Contradiction.**
    - Words are compared after a fixed English stop-word list (`STOP_WORDS`) and a minimum of 2 shared content words.
    - The test fixture is "Use Postgres for the ledger" against "Use SQLite for the ledger": shared content word
      "ledger", flagged. "Rename the button" is not flagged.
    - bm25 is negated to a positive relevance and normalised per scope to 0..1 (`score / best in that scope`) before
      scopes are merged.
    - `rank = relevance * time_factor * integrity_weight * (1 + 0.1 * confirmations)`, and a closed record's rank
      is multiplied by 0.01.
    - Confirmations are `promotion.accepted` and `review.kept` records whose `settles` or `carries` link names it
      within the same ledger. Zero is allowed.
    - `contradicts` is called in `propose` for each statement item.
    - Per-item "replaces it" goes through `memory_proposal_accept(id, replaces: Vec<String>)` and
      `MemoryProposals.tsx`. The accepted copy gets `supersedes` set after `as_new`.
11. **Index after a crash.** On open the index removes every id that has a `tombstone` in the ledger. The ledger gets
    `set_on_change(Box<dyn Fn(Change)>)` with `Change::Appended(Record)` / `Change::Purged(id)`; `append` reads the
    row back by id to hand over a `Record`. Every record kind is indexed (events by their body and file paths), but
    proposals' `data.items` are not.
12. **`memory_search` for an isolated session** is listed in `session_tools` for every session caller and dispatched
    through `memory_caller`, beside `memory_history` and `memory_brief`, never through `access_for`.
13. **Hired agents' interface.**
    - `memory_recall(question, as_of?)`.
    - `memory_subject(subject)` matches `data.subject`, which the import keeps and the extractor sets when it names
      one.
    - `memory_claims()` returns the engine's `AgentMemoryResponse` shape. A source's `where` is
      `data.where`, kept at ingest.
    - `memory_ingest(sources: [{id, session, at, text, where}])` answers at once. Extraction runs on Conduit's
      thread and is not awaited.
    - The switch is `memory.json` `hiredAgents: "ledger" | "ogm"`, written by the import when its measurement passes.
      The engine reads it through a new door call, `memory_mode`.
    - The import runs once at start when `hiredAgents` is unset and the OGM database exists.
    - Times: ISO strings are parsed to milliseconds.
    - `same_as` and `not_same_as` claims become links (`same_as` / `not_same_as`).
    - Integrity: `actor: "user"` claims are `human` and `actor: "ai"` claims `agent`. A retraction keeps its actor's
      integrity.
    - The copy: the database and its `-wal` are copied together into a 0700 folder under
      `<dataDir>/memory/tmp/`, after a check that both are unchanged across the copy (size and mtime before and
      after; up to 3 tries).
14. **Paths.** The skill is `src-tauri/resources/conduit-plugin/skills/conduit/SKILL.md`. `memory_brief.rs`'s tool
    list and its tests change. New Ledger calls: `closed_by(id) -> Option<Closer>` with
    `Closer::Record(Record) | Closer::Purged(Tombstone)`.
15. **Smaller items.** Rank proposing archiving and "how often used" are deferred (not stored). The contradiction row
    shows the decision it conflicts with, by title. A purge inside a private compartment is the person's, from the
    same dialog. Fixture "secrets" use obviously fake shapes that GitHub's scanner ignores (`sk-test-FAKE…`).
