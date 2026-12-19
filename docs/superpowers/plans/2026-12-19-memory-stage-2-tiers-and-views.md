# Memory Stage 2: Tiers and Views Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every scope has its own vault folder, Docs can show any of them, agents record into their own session and reach wider scopes only through proposals a person accepts, the vault tools move onto the one access rule, and Conduit renders each scope's memory as pages in `_conduit/` that a person can correct.

**Architecture:** Builds on stage 1 (`memory_store.rs`, `memory_access.rs`, `memory.rs`). New Rust modules: `memory_vault.rs` (scope folders, safe file names), `memory_propose.rs` (proposals, bundles, hand promotion), `memory_statement.rs` (`memory_record`, `memory_document`), `memory_render.rs` (pages, corrections). `docs_mcp.rs` moves from `docs_access` levels to `memory_access::decide` for project and global scopes, reads across the caller's chain, and files proposals for every write. `VaultState` keeps being the Docs view's vault, and can now show any scope's vault for the session without writing `docs.json`.

**Tech Stack:** Rust (`rusqlite`, `serde`, `serde_json`, `serde_yaml`, `sha2`, all present), React 19 and TypeScript, vitest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-19-memory-ledger-and-tiered-vaults-design.md` (D2, D3, D7, D8; 6.2 to 6.6, 6.8 first bullet, 6.9, 6.10; 7 stage 2; 8 to 11).

**Branch:** `feat/memory-tiers-views`, created from `feat/memory-trust-base` (which holds stage 0 and stage 1).

## Global Constraints

- Never push or merge. Commit as `git -c user.name='Usman Kaisser' -c user.email='usman@arlo.fyi' commit ...`, Conventional Commits scoped `feat(memory)` / `feat(docs)`, no AI attribution.
- Nothing writes `state.json`. New `ScopeSettings` fields are `#[serde(default)]`. `docs.json` keeps being written for the global vault.
- Memory files 0600, folders 0700 (`memory_store::private_dir`, `machines::write_private`).
- Private means `silo || local_only`. Nothing a private session records leaves its sealed ledger except a person's hand promotion, carrying only the text the person approved.
- An agent's statement is `class: model`, `integrity: agent` and can never be set higher. A person's is `integrity: human`; a record a person accepted is `reviewed`. A derived record takes the strictest privacy and lowest integrity of its inputs.
- Everything outside `_conduit/` is the person's zone: the renderer and agents never write there, and an agent may not name a path under `_conduit/`. Page writes are `vault_ops::write_note` with the stat Conduit last wrote; a file that changed since is never overwritten.
- `Deny` and "does not exist" answer with `docs_mcp::NO_VAULT`. The docs server is never added to a coding session's `--allowedTools`; a root chat's allow list names each tool.
- Commands that open a ledger, render or walk a folder are `#[tauri::command(async)]`; rendering runs on its own thread, coalesced per scope.
- Text follows `src/plainError.ts`; failures go through `explain`/`tellError`.
- The old journal (`docs-agent-log.json`, `docs-history/`) stays on disk, readable and restorable from Settings; agents' writes no longer add to it.
- No version bump; bullets under `## Unreleased`; update `CLAUDE.md`.
- Cargo with `CARGO_TARGET_DIR="$HOME/.cache/conduit-target" CARGO_INCREMENTAL=0`; vitest `--maxWorkers=4`.
- Pre-PR checks: `pnpm exec tsc --noEmit`, `pnpm test --maxWorkers=4`, `pnpm build`, `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`.

## Review Focus

1. A private session's statement or document never reaches a shared ledger, a proposal, a bundle or a page; hand promotion carries only the person's text and names no private session. (Tasks 3, 4, 7)
2. A person's edit to a rendered page is never overwritten, even by a render already running, and accepting the correction does not loop into another one. (Task 6)
3. A file name built from a record (a decision's first line, a session name, a document name) never leaves `_conduit/`: `../`, `/`, `\`, `:`, `CON`, an empty name and case-only collisions all yield a safe, stable name. (Tasks 1, 6)
4. Accepting a note proposal whose note changed since refuses and writes nothing; an agent can never write the person's zone or `_conduit/` directly. (Task 5)
5. A root chat a phone can reach, or one that read a private session, can read but never record, propose or write, whatever its vault level. (Tasks 2, 4, 5)

## File structure

| File | Responsibility |
|---|---|
| `src-tauri/src/memory_vault.rs` | A scope's vault folder, where its pages go, `safe_name`. |
| `src-tauri/src/memory_store.rs` | Serde for `NewRecord` and labels; blob copy between ledgers. |
| `src-tauri/src/memory_propose.rs` | Proposals (statements, notes, corrections), session bundles, hand promotion. |
| `src-tauri/src/memory_statement.rs` | Build and file `memory_record` / `memory_document`. |
| `src-tauri/src/memory_render.rs` | Pages from a ledger (pure), render with corrections. |
| `src-tauri/src/docs_mcp.rs`, `docs_access.rs` | Access by `decide`; reads across the chain; writes propose. |
| `src-tauri/src/vault_watch.rs`, `vault_commands.rs` | Docs can show a scope's vault without changing `docs.json`. |
| `src-tauri/src/memory.rs` | Commands for Settings, proposals, pages, a person's records. |
| `src/memorySettings.ts`, `src/components/MemorySettings.tsx` | Settings → Memory. |
| `src/docs/changes.ts`, `WhatChanged.tsx`, `docsStore.ts`, `VaultSidebar.tsx` | Proposals, applied records, the vault picker. |
| `src/docs/PrivateMemory.tsx` | Hand promotion. |

---

### Task 1: Scope vault folders and safe names

**Files:** Create `src-tauri/src/memory_vault.rs`; modify `memory_settings.rs`, `memory.rs`, `vault_commands.rs`.

**Interfaces:**
- `ScopeSettings` gains `write_pages: bool` and `created: bool` (both `#[serde(default)]`).
- `pub enum VaultKind { Created, Attached }`; `pub struct ScopeVault { pub scope: Scope, pub root: PathBuf, pub kind: VaultKind, pub pages_root: PathBuf, pub state_dir: PathBuf }`
- `pub fn scope_vault(data_dir: &Path, settings: &MemorySettings, scope: &Scope, sealed: bool) -> Option<ScopeVault>` (pure)
- `pub fn safe_name(s: &str, taken: &mut HashSet<String>) -> String`
- `impl Memory { pub fn vault(&self, scope: &Scope, sealed: bool) -> Option<ScopeVault>; pub fn set_global_vault(&self, path: &str, created: bool) }`
- Rules:
  - No `vault_path`: `Created` at `<dataDir>/memory/scopes/<dir>/vault/` (sealed: `<dataDir>/memory/private/session-<id>/vault/`). With `vault_path`: `Created` when `created` is true, else `Attached`.
  - `pages_root`: the vault for `Created`, or `Attached` with `write_pages`; otherwise `<dataDir>/memory/scopes/<dir>/pages/`. `state_dir` is always `<dataDir>/memory/scopes/<dir>/` (sealed: its compartment).
  - `None` when the scope is off or its id names no folder. `Memory::vault` creates `root` (for `Created`) and `pages_root`, 0700.
  - `vault_attach` calls `set_global_vault(path, false)`, `vault_create` calls `set_global_vault(path, true)`: `scopes["global"].vault_path` = path, `created` as given, `on: Some(true)` unless an explicit `on` is stored.
  - `memory.json` becomes the owner of the global scope. Stage 1's `MemorySettings::with_docs` (global follows `docs.json` at every read) is replaced by `set_global_vault` plus a sync at load that adopts `docs.json`'s vault when `memory.json` names none; `docs.json` `agents.projectIds`/`allProjects` stop deciding access (Task 2) but keep being written for older builds. Stage 1's `a_vault_attached_after_memory_json_exists_is_recorded` must still pass.
  - `safe_name`: first line only, at most 80 characters; every character outside `[A-Za-z0-9 ._-]` becomes `-`; leading dots and trailing dots/spaces removed; empty becomes `untitled`; a Windows reserved stem (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, any case) gets a trailing `-`; a name already in `taken` (compared lowercased) gets ` 2`, ` 3`, … The caller passes names in a stable order (record `seq` ascending).

- [ ] **Step 1: Failing tests:** `a_scope_with_no_folder_gets_one_in_the_data_dir`; `an_attached_vault_gets_pages_only_when_switched_on`; `a_vault_conduit_created_gets_pages_at_once`; `a_sealed_scope_lives_in_the_private_compartment`; `an_off_scope_or_bad_id_has_no_vault`; `safe_name_never_leaves_the_folder` (`../x`, `a/b`, `a\\b`, `C:`, `""`, `...`, `con`, `Nul.txt`, `Plan` then `plan` → `plan 2`); `attaching_the_docs_vault_points_the_global_scope_at_it`.
- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml --lib memory_vault`; see it fail.
- [ ] **Step 3: Implement.** **Step 4: Run**; PASS.
- [ ] **Step 5: Commit** `feat(memory): a vault folder per scope`.

### Task 2: The vault tools on the access rule, across the chain

Read `CLAUDE.md` "Agents and the vault". This task replaces `docs_access`'s per-project switches with `memory.json` `readers` (spec 6.2: the switches became grants in stage 1's migration).

**Files:** Modify `docs_mcp.rs`, `docs_access.rs`, `lib.rs` (spawn delivery, root chat allow list), `src/docs/agentAccess.ts` and `src/components/DocsSettings.tsx` (the project switches now read and write `memory.json` readers for `global` through Task 8's `memory_set_scope`).

**Interfaces:**
- `pub fn docs_caller(store: &Store, claim: &Claim) -> Option<memory_access::Caller>`: a session (private allowed, with `private: true`), a root chat (`phone`, `peeked_private` from `RootChat`, place = its profile), the engine (`Hired`).
- `pub fn level_for(caller: &Caller, chat_level: Level, hired_level: Level) -> Level`: a session `Write` (`Read` when private); a chat or hired agent its `docs_access` level, capped at `Read` when `phone` or `peeked_private`. The levels for chats and hired agents stay in `docs.json` `agents` (they are not projects).
- Read tools take an optional `scope` argument (`session`, `project`, `profile`, `global`; default: every scope in `readable`, nearest first). Answers name each hit's scope (`[project] path`). A scope's index is built on demand from its vault (`vault_index::build` over `walk`), cached by the folder's newest mtime; the Docs `VaultState` index is used when the scope is the one Docs shows.
- Write tools (Task 5) target the global scope's vault only.
- `tools/list` and `allowed_tool_names` come from the caller's readable scopes and level; `memory_record`/`memory_document` (Task 4) are listed when `decide(Record)` is not `Deny` for some scope.
- Spawn delivery (`lib.rs` docs block): any non-shell session whose `readable` is not empty.
- Rules: `docs_access::session_caller`'s project switch is gone; a private session reads (spec section 2, lead's call). `Deny` everywhere answers `NO_VAULT`.

- [ ] **Step 1: Failing tests:** `a_session_reads_global_only_when_its_project_is_a_reader`; `a_session_reads_its_project_vault_and_not_anothers`; `a_private_session_reads_and_is_offered_no_write_tool`; `a_phone_chat_is_offered_read_tools_only`; `search_names_the_scope_of_each_hit`; `the_root_chat_allow_list_names_the_record_tools_only_when_it_may_record`. Update the existing `docs_access` and `docs_mcp` tests that pinned the old project switch.
- [ ] **Step 2: Run** `cargo test ... --lib docs_`; see them fail.
- [ ] **Step 3: Implement.** **Step 4: Run** `cargo test ... --lib` and `pnpm exec vitest run src/docs`; PASS.
- [ ] **Step 5: Commit** `feat(memory): the vault tools read the caller's chain under one rule`.

### Task 3: Proposals and session bundles

**Files:** Create `memory_propose.rs`; modify `memory_store.rs`, `memory.rs`, `lib.rs` (`retire_session` calls `memory.session_stopped`).

**Interfaces:**
- `memory_store.rs`: `NewRecord`, `Origin`, `Cite`, `Privacy`, `Class`, `Integrity` derive `Serialize` and `Deserialize` (labels by their words, an unknown word reading as the cautious value); `pub fn copy_blob(from: &Ledger, to: &Ledger, hash: &str) -> bool`.
- `pub fn propose(memory: &Memory, target: &Scope, from: &str, kind: &str, items: Vec<NewRecord>, sources: &[(Arc<Ledger>, String)]) -> Result<String, String>`: one `promotion.proposed` (or `correction.proposed` when `kind == "correction"`) in the target ledger, `data: {"kind", "from", "items": [...]}`, `integrity` the lowest of its items, one `link` `("carries", <source record id>)` per source; blobs the items name are copied into the target ledger now.
- `pub struct Proposal { pub scope: String, pub id: String, pub seq: i64, pub at: i64, pub from: String, pub kind: String, pub items: Vec<serde_json::Value> }`
- `pub fn open_proposals(memory: &Memory, profile: Option<&str>) -> Vec<Proposal>`: walks `<dataDir>/memory/scopes/` (skipping `session-*`), opens each ledger that is on, keeps proposals with no later record linking `("settles", id)`; profile scopes other than `profile` are skipped.
- `pub fn accept(memory: &Arc<Memory>, scope: &Scope, id: &str) -> Result<(), String>`: per kind (statements: each item appended with `integrity: Reviewed` unless lower; note: Task 5; correction: Task 6), then `promotion.accepted` with `("settles", id)`; then `memory.after_change(scope)` (a no-op until Task 6 makes it render).
- `pub fn reject(memory: &Arc<Memory>, scope: &Scope, id: &str) -> Result<(), String>`: `promotion.rejected` with `("settles", id)`. Answering twice: `That has already been answered.`
- `pub fn bundle_on_end(memory: &Arc<Memory>, facts: &SessionFacts)`: a shared session's statements and documents in its session ledger not yet carried by any proposal in its project ledger (by `carries` links) go to its project as one `statements` proposal; with the project's `auto_accept` on it is accepted at once. A private session: nothing.
- `Memory::session_stopped(self: &Arc<Self>, facts: SessionFacts)`: records `session.ended` (as for the hook) and runs `bundle_on_end`; called from `record_hook` on `sessionend` and from `retire_session`.
- Corrections and notes are settled by the same `promotion.accepted`/`promotion.rejected` events (spec 6.4 lists no other).
- Commands: `memory_proposals() -> Vec<Proposal>` (active profile), `memory_proposal_texts(scope, id, index) -> ChangeTexts` (before/after of a note or correction item), `memory_proposal_accept(scope, id)`, `memory_proposal_reject(scope, id)`.

- [ ] **Step 1: Failing tests:** `a_record_round_trips_through_json`; `a_session_end_bundles_its_statements_into_one_proposal`; `a_second_end_bundles_only_what_is_new`; `stopping_a_session_in_the_app_bundles_too`; `auto_accept_accepts_the_bundle_at_once`; `accepting_appends_reviewed_records_and_copies_their_blobs`; `rejecting_appends_nothing_but_the_answer`; `an_answered_proposal_cannot_be_answered_again`; `a_private_session_end_bundles_nothing`; `another_profiles_proposals_are_not_listed`.
- [ ] **Step 2: Run**; fail. **Step 3: Implement.** **Step 4: Run**; PASS.
- [ ] **Step 5: Commit** `feat(memory): proposals and session bundles`.

### Task 4: Statements and documents

**Files:** Create `memory_statement.rs`; modify `docs_mcp.rs`, `resources/conduit-plugin/skills/conduit/SKILL.md`, `memory.rs`.

**Interfaces:**
- `pub const STATEMENT_TYPES: [&str; 5] = ["decision", "fact", "question", "log", "preference"];` `pub const BODY_MAX_BYTES: usize = 8 * 1024;` `pub const DOCUMENT_MAX_BYTES: usize = 512 * 1024;` `pub const CITES_MAX: usize = 20;`
- `pub struct CiteArg { pub file: Option<String>, pub locator: Option<String>, pub commit: Option<String> }`
- `pub fn statement(caller: &Caller, project_path: Option<&SessionFacts>, type_: &str, body: &str, files: &[String], cites: &[CiteArg], now_ms: i64) -> Result<NewRecord, String>` (pure): `kind: "statement"`, `class: Model`, `integrity: Agent`, `privacy: Sealed` for a private caller; a file or cite path is kept only when repository-relative after `memory_record::rel_path` (absolute inside the project) or plain relative without `.`/`..`; others are refused with a sentence; a commit must be 7 to 40 hex.
- `pub fn document(caller: &Caller, name: &str, hash: &str, bytes: usize, now_ms: i64) -> Result<NewRecord, String>`: `kind: "document"`, `type: "document"`, `data: {name, hash, bytes}`.
- `pub enum Filed { Recorded { scope: Scope, id: String }, Proposed { scope: Scope, id: String } }`
- `pub fn file(memory: &Arc<Memory>, caller: &Caller, rec: NewRecord, blob: Option<&[u8]>) -> Result<Filed, String>`: the caller's own session scope (sealed when private) when `decide(Record)` is `Allow`; else the nearest scope in `readable` with `Review` gets a one-item proposal (Task 3); else `Err(NO_VAULT)`. A document's blob goes into the ledger it lands in.
- MCP `memory_record { type, body, files?, cites? }` and `memory_document { name, text }`; answers end with `MEMORY_PRECEDENCE`. A document is never written as a file by this tool: it is a record; Task 6 renders it at `_conduit/Documents/<safe name>.md`. Two documents with one name are two records; their pages get ` 2`.
- `memory_record_person(scope, type, body) -> Result<String, String>` command: a person's statement, `integrity: human`, `class: found`, origin `person`, into any scope of the active profile or global.
- A project Lead has no docs-server address; its memory tools come in stage 3. Hired agents get no new tools in this stage either (their tools are the engine's five doc tools); stage 3 delivers per agent.
- SKILL.md gains a paragraph: record decisions and facts worth keeping, file a document when a write-up should outlive the session, never record secrets or raw transcripts, both tools named.

- [ ] **Step 1: Failing tests:** `an_agent_statement_is_model_and_agent_integrity`; `an_unknown_type_empty_or_oversized_body_is_refused`; `a_file_outside_the_project_is_refused`; `a_session_records_into_its_own_scope`; `a_private_session_records_only_into_its_sealed_ledger`; `a_desktop_chat_files_a_proposal_into_global` (profile scope off in the fixture); `a_phone_or_peeked_chat_is_refused_with_the_no_vault_sentence`; `a_document_keeps_its_text_as_a_blob`; `a_person_records_with_human_integrity`; `the_skill_names_both_record_tools`.
- [ ] **Step 2: Run**; fail. **Step 3: Implement.** **Step 4: Run**; PASS.
- [ ] **Step 5: Commit** `feat(memory): agents record statements and file documents`.

### Task 5: Vault writes become proposals (D3)

**Files:** Modify `docs_mcp.rs`, `memory_propose.rs`, `lib.rs`, `vault_commands.rs`, `src/App.tsx`, `src/docs/docsStore.ts`, `sidecars/agents/src/leads/prompts.ts` and its test (the sentence that says hired agents write docs says they propose changes a person accepts). Stop writing the journal: remove `docs_mcp::Log`'s journal half and `Ctx.journal`. Keep `docs_journal.rs`'s reading side, `vault_agent_log`, `vault_agent_restore` and Settings → Docs → "Earlier agent changes" (stage 1 review I3: writes from before the ledger stay restorable; `journalList.seam.test.ts` pins it).

**Interfaces:**
- `pub fn propose_note(memory: &Arc<Memory>, who: &str, tool: &str, path: &str, before: Option<&[u8]>, after: &[u8]) -> Result<String, String>`: a `note` proposal in the global ledger, `items[0].data: {"tool", "path", "who", "before": <hash or null>, "after": <hash>}`, both texts as blobs. `Err(NO_VAULT)` when the global scope is off (agents never write a note directly; D3).
- Accept of a note: the note's current SHA-256 must equal `before` (a create: the note must not exist; `create_note_with`), then `vault_ops::write_note` with the stat just read, `vault.wrote` with the proposal's `who`, a `review.kept` linking to that `vault.wrote` (so it shows settled), and `promotion.accepted`. Otherwise `CHANGED_AGAIN` and nothing written.
- `agent_path` refuses a path whose first segment is `_conduit` (any case), as it refuses dot segments.
- Each write tool answers `Proposed: <path>. The person will see it under What changed in Docs and decide.` then `MEMORY_PRECEDENCE`, and emits `docs-agent-proposed` `{who, path, tool}`. `docs-agent-wrote` is emitted on accept.
- `docsStore.openWhatChanged()`: loads the vault if needed, sets `whatChanged`; `App.tsx`'s toast for `docs-agent-proposed` reads `<who> proposed a change to <path>.` with the button "Open What changed" that navigates to Docs and calls it.

- [ ] **Step 1: Failing tests:** `each_write_tool_proposes_and_leaves_the_note_untouched`; `a_path_under_conduit_pages_is_refused`; `with_global_memory_off_a_write_is_refused`; `accepting_a_note_proposal_writes_it_and_records_the_write_as_kept`; `accepting_after_the_note_changed_refuses_and_writes_nothing`; `accepting_a_created_note_that_now_exists_refuses`. Rewrite stage-1 tests that asserted direct writes.
- [ ] **Step 2: Run**; fail. **Step 3: Implement**, then stop the journal's writes. **Step 4: Run** `cargo test ... --lib`, `pnpm exec vitest run src/docs`, `pnpm exec tsc --noEmit`, and in `sidecars/agents` `pnpm test` (or the runner its README names); PASS.
- [ ] **Step 5: Commit** `feat(memory): agents propose notes instead of writing them`.

### Task 6: The renderer and corrections

**Files:** Create `memory_render.rs`; modify `memory.rs`, `memory_propose.rs`.

**Interfaces:**
- `pub struct Page { pub rel: String, pub text: String }` (`rel` under `_conduit/`)
- `pub struct RenderInput<'a> { pub scope_label: &'a str, pub records: &'a [Record], pub closed: &'a HashSet<String>, pub session_names: &'a HashMap<String, String>, pub open_proposals: usize, pub now_ms: i64 }`
- `pub fn pages(input: &RenderInput) -> Vec<Page>` (pure): `_conduit/Home.md`; `_conduit/Decisions.md`; `_conduit/Decisions/<safe name of first body line>.md` per decision; `_conduit/Documents/<safe name>.md` per document (the blob's text); `_conduit/Timeline/<YYYY-MM-DD>.md` per UTC day with statements, documents, commits or session starts (at most 200 lines a day, then `… and N more`); `_conduit/Sessions/<safe name>.md` per session seen (at most 200 lines).
  - Frontmatter `generated: true`, `view: <name>`, `rendered: <ISO UTC>`. Every stated line ends ` ([evidence](conduit:record/<id>) <YYYY-MM-DD>)`. Dates are UTC and Home says so.
  - `Decisions.md`: "In force" (open decisions and person rulings), then "Replaced" (`<title> — replaced by <title> on <date>`). Nothing is hidden. Counts are computed.
  - `Home.md`: counts by type, what changed in the last 7 days (at most 50 lines), "Needs a look: N proposals" (from `open_proposals`).
- `pub fn render(memory: &Memory, scope: &Scope) -> RenderReport { written, corrections, removed }`; `impl Memory { pub fn render_soon(self: &Arc<Self>, scope: Scope) }`; `after_change` (Task 3) now calls `render_soon`.
- Rules (spec 6.9):
  - Scopes rendered: project, profile and global (not session or sealed). Triggers: `after_change` (accept, reject, a person's record, a new proposal), and `memory_render(scope)`.
  - Render state `<state_dir>/render-state.json` (0600): `rel` → `{mtimeMs, size, hash}` of what Conduit last wrote.
  - A page is written when its text, ignoring the `rendered:` line, differs from what is on disk, and only when the file still matches the stored state (or does not exist and was never written). A missing page Conduit wrote is written again.
  - A file that no longer matches becomes one open `correction` proposal for that page (never two: an open one for the same page is updated by a new proposal only after it is answered), `items[0].data: {"page", "before": <hash Conduit wrote>, "after": <hash on disk>}`, both texts as blobs, `integrity: human`; the page is left alone.
  - Accept: a `ruling` statement (`integrity: human`, `class: found`) whose body is the page's changed lines (`- removed` / `+ added`, from a line diff), then the render state for that page is set to the file's current stat and hash, then render: the ruling appears under Decisions "In force", so the person's change is kept in what the page says.
  - Reject: render that page over the person's text, stat-checked against the text the correction saw; if it changed again, a new correction.
  - A page Conduit wrote that the ledger no longer produces is removed only if it still matches the state.
  - `conduit:record/<id>` links are inert: the sanitizer drops their `href` in the ordinary Docs reader (`isSafeLinkHref`), and the Memory reader draws them as text.

- [ ] **Step 1: Failing tests:** `pages_lists_open_decisions_and_marks_replaced_ones`; `every_stated_line_links_its_evidence_and_date`; `page_names_are_stable_across_renders`; `render_writes_pages_and_a_second_render_at_the_same_time_writes_nothing`; `an_edited_page_becomes_one_correction_and_is_not_overwritten`; `accepting_a_correction_records_a_ruling_shows_it_and_does_not_loop`; `rejecting_a_correction_renders_over_it_only_if_unchanged_since`; `a_page_no_longer_produced_is_removed_only_if_untouched`; `timeline_and_home_are_capped`.
- [ ] **Step 2: Run**; fail. **Step 3: Implement.** **Step 4: Run**; PASS.
- [ ] **Step 5: Done-when test** in `memory.rs`: `a_decision_recorded_in_a_session_is_proposed_approved_and_rendered` (record, session ends, bundle accepted, the project's `_conduit/Decisions.md` names it; edit the file; next render files a correction and leaves the edit).
- [ ] **Step 6: Commit** `feat(memory): render each scope's memory as pages`.

### Task 7: The private compartment and hand promotion

**Files:** Modify `memory_propose.rs`, `memory.rs`; create `src/docs/PrivateMemory.tsx`; modify `WhatChanged.tsx`.

**Interfaces:**
- `pub fn private_records(memory: &Memory, session_id: &str) -> Vec<Record>` (statements and documents of the sealed ledger)
- `pub fn promote_by_hand(memory: &Arc<Memory>, session_id: &str, record_id: &str, body: &str, target: &Scope) -> Result<String, String>`: target must be `project:<the session's project>`, that project's profile, or `global`, and on; appends a statement with the person's `body`, `integrity: human`, `privacy: shared`, origin `person` with no id or agent, no cite or link naming the session; then `promotion.accepted` with `("settles", <original id>)` in the SEALED ledger; then `after_change(target)`.
- Commands `memory_private_sessions() -> Vec<{ sessionId, name, project, count }>` (only sessions that exist and are private now or have a compartment), `memory_private_records(session_id)`, `memory_promote_private(session_id, record_id, body, target)`.
- UI: "What changed" gains a "Private sessions" section listing those sessions; each record shows its text in an editable box (the person redacts), a scope choice and "Promote to <scope in words>"; the button asks once, naming the scope ("This will be readable by every session in <project>.").

- [ ] **Step 1: Failing tests:** `hand_promotion_carries_only_the_persons_text`; `the_promoted_record_names_no_private_session`; `promotion_is_refused_into_another_project_or_an_off_scope`.
- [ ] **Step 2: Run**; fail. **Step 3: Implement.** **Step 4: Run**; PASS; `pnpm exec tsc --noEmit`.
- [ ] **Step 5: Commit** `feat(memory): a person promotes from a private session by hand`.

### Task 8: Settings → Memory

Read `CLAUDE.md` "Where Tailwind lives" and `src/settingsNav.ts`.

**Files:** Create `src/memorySettings.ts`, `src/memorySettings.test.ts`, `src/components/MemorySettings.tsx`; modify `src/settingsNav.ts` (`memory` under "Privacy & security", keywords `memory ledger scopes project profile global vault folder pages promotion auto accept readers size`), `Settings.tsx`, `memory.rs`, `lib.rs`.

**Interfaces:**
- `memory_settings() -> Vec<ScopeView>`: `global`, `profile:<id>` per profile (the default as `profile:default`), `project:<id>` per project; each `{ scope, on, vaultPath, writePages, created, autoAccept, readers, bytes, pagesFolder }` (`pagesFolder` absolute).
- `memory_set_scope(scope: String, patch: ScopePatch) -> Result<(), String>`, `ScopePatch { on: Option<bool>, vault_path: Option<String>, clear_vault_path: bool, write_pages: Option<bool>, auto_accept: Option<bool>, readers: Option<Readers> }`. Setting or clearing the global vault also re-points the Docs vault through `VaultState::attach` (so `docs.json` follows). Conduit never moves files: re-pointing says "Conduit does not move the files; move them yourself first if you want them in the new folder."
- TS: `scopeLabel(key, names)`, `readerSummary(readers, projects)`, `patchFor(change)`, tested.
- The page states once: "Kept out of the tools, not out of the files." Global and profile rows show "Which projects may read it"; project rows "Accept routine proposals without asking"; attached folders "Write Conduit's pages into this vault". Settings → Docs's project switches are the same `readers` of `global` (Task 2).

- [ ] **Step 1: Failing tests:** TS helpers; `settingsNav.test.ts` finds the page by "promotion"; Rust `set_scope_changes_only_the_fields_given` and `clearing_the_vault_path_clears_it`.
- [ ] **Step 2: Run**; fail. **Step 3: Implement.** **Step 4: Run**; PASS; tsc.
- [ ] **Step 5: Commit** `feat(memory): Settings for memory per scope`.

### Task 9: Docs shows any scope's vault, and What changed shows proposals

**Files:** Modify `vault_watch.rs`, `vault_commands.rs`, `memory.rs`, `src/docs/docsStore.ts`, `VaultSidebar.tsx`, `changes.ts`, `changes.test.ts`, `WhatChanged.tsx`, `docs.css`.

**Interfaces:**
- `VaultState::show(&self, path: Option<&str>)`: shows another folder for this run without writing `docs.json` (None: back to the saved vault); `vault_status` reports it with `scope`. The agents' tools never use the shown folder (Task 2 resolves each scope's folder itself).
- `vault_show_scope(scope: Option<String>) -> VaultStatus` (only scopes of the active profile, global, and none sealed).
- `memory_vaults() -> Vec<{ scope, label, root, pagesRoot }>` for the picker; a scope whose pages live outside its vault appears twice: its vault, and "<label> — Conduit's pages".
- Sidebar: a vault picker above the tree (`vaultName` becomes a menu listing those folders). Prefs stay keyed by folder path, so each vault keeps its own tabs.
- `changes.ts`: `proposalRows(proposals)` (newest first, words for scope and kind); `needsLookCount(rows, proposals) = unseenCount(rows, seen) + proposals.length` drives the sidebar badge.
- "What changed": "Waits for a look" lists proposals (statements: type and body per item; note and correction: their diff through `memory_proposal_texts`) with Accept and Reject; "Applied" lists agent vault writes (stage 1) and the statements and documents recorded in session scopes of the active profile in the last 7 days, each with "Retract" (a person's `retracts` record, `memory_retract(scope, id)`); "Record" opens a small form (scope, type, text) calling `memory_record_person`; then Task 7's private sessions.

- [ ] **Step 1: Failing tests:** Rust `showing_a_scope_vault_leaves_docs_json_alone`, `a_sealed_or_other_profile_scope_cannot_be_shown`, `retract_closes_a_record`; TS `proposalRows`, `needsLookCount`.
- [ ] **Step 2: Run**; fail. **Step 3: Implement.** **Step 4: Run**; PASS; tsc; `pnpm build`.
- [ ] **Step 5: Live check for the owner** (not a gate): in `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev pnpm tauri dev`, record a decision from a Claude session, stop it, accept the bundle, pick the project's vault in Docs, open `_conduit/Decisions.md`, edit it, and see the correction under What changed.
- [ ] **Step 6: Commit** `feat(docs): every scope's vault in Docs, and proposals in What changed`.

### Task 10: Changelog, CLAUDE.md, checks

- [ ] **Step 1: `CHANGELOG.md`:** Added: agents record decisions, facts and documents into their own session; a session's records reach its project as one proposal you accept or reject; Conduit writes pages of each scope's memory into `_conduit/`, and editing one asks instead of being overwritten; Settings → Memory; promoting from a private session by hand; Docs opens any memory folder. Changed: agents propose changes to your notes instead of writing them; which projects may read your notes is set per project in Settings → Memory (same switches as before); a private session can read your notes.
- [ ] **Step 2: `CLAUDE.md`:** extend "Where memory lives" (folders, proposals, renderer and corrections, D3, hand promotion, each with its pinning test) and rewrite "Agents and the vault" (journal gone; access by `decide` and `readers`; writes propose; reads across the chain; `_conduit/` refused).
- [ ] **Step 3: Run every pre-PR check.** All must pass.
- [ ] **Step 4: Commit** `docs: record memory tiers and views`.
