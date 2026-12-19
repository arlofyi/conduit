# Memory Stage 1: Trust Base Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Conduit a durable, scoped record of work and a screen to review what agents changed, on top of which stage 2 builds tiered vaults.

**Architecture:** A per-scope, append-only SQLite ledger owned by the Rust core (`memory_*.rs`), settings in `memory.json`, one pure access function, events written by Conduit from the hook stream, an index of every note property, and a "What changed" screen in Docs. The existing vault keeps working as before and is treated as the global scope's vault.

**Tech Stack:** Rust (`rusqlite` bundled with FTS5, `sha2`, `serde_json`, all already in `src-tauri/Cargo.toml`), React 19 and TypeScript, vitest. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-19-memory-ledger-and-tiered-vaults-design.md` (sections 4, 6.1 to 6.7, 6.10, 7 stage 1).

**Depends on:** stage 0 (`2026-12-19-memory-stage-0-privacy-gaps.md`) merged into the working branch: this plan uses `Session.parent_session_id`.

## Global Constraints

- Branch: `feat/memory-trust-base`, created from the branch that holds stage 0. Never push or merge to `main` without the owner's word.
- Commits: Conventional Commits, scoped `feat(memory): ...`. No `Co-Authored-By`, no AI attribution. Commit as `git -c user.name='Usman Kaisser' -c user.email='usman@arlo.fyi' commit ...`.
- Nothing here writes `state.json`. Settings live in `<dataDir>/memory.json`; data under `<dataDir>/memory/`.
- Files that hold memory are created mode 0600 and folders 0700 (`machines::write_private` shows the create-then-rename pattern).
- Private means `silo || local_only`. A private session's content never enters a shared ledger. Its project ledger gets `private.worked` events carrying times only.
- Every command that opens a ledger, hashes a file or runs git is `#[tauri::command(async)]` or runs on its own thread. Nothing here runs on the hook server's accept loop.
- Every git call goes through `git::command`.
- Times are unix milliseconds (`i64`). Record ids are UUID v4 strings. Hashes are lowercase hex SHA-256.
- Text shown to a person follows `src/plainError.ts`; failures are told with `tellError` or `tellCouldNot`, never `notify_user`.
- New screens mount beside `.term-stack`, never under it, and are not wrapped around a terminal page.
- Stage 1 does not change what a session may write to the existing vault, and leaves `docs_journal.rs` and `docs_access.rs` as they are. Both change in stage 2.
- No version bump; bullets go under `## Unreleased` in `CHANGELOG.md`.
- Run cargo with `CARGO_TARGET_DIR="$HOME/.cache/conduit-target"` (the checkout is on a slow NTFS drive).
- Pre-PR checks, all must pass: `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`, `cargo fmt --check --manifest-path src-tauri/Cargo.toml`, `cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings`, `cargo test --manifest-path src-tauri/Cargo.toml`.

## Review Focus

1. An edit to a file outside the project (for example `~/.zshrc`) must leave no `file.edited` record: the path itself is information. (Task 5)
2. A private session's edits must never appear in its project's ledger, by path or by count. (Task 5)
3. Two threads appending to one ledger at once must both land, in order, with no lost row. (Task 3)
4. A scope id with path characters (`../x`, an empty string) must never name a folder. (Task 1)
5. Undo of a change whose note has changed again must refuse and leave the file untouched. (Task 7)

## File structure

| File | Responsibility |
|---|---|
| `src-tauri/src/memory_scope.rs` | Scopes, their keys and folder names, the chain. Pure. |
| `src-tauri/src/memory_settings.rs` | `memory.json`: load, save, defaults, migration from `docs.json`. |
| `src-tauri/src/memory_store.rs` | One ledger: schema, triggers, append, blobs, list, purge. |
| `src-tauri/src/memory_access.rs` | `decide` and `readable`. Pure. |
| `src-tauri/src/memory_record.rs` | Hook verb to event; commit detection; routing shared against sealed. |
| `src-tauri/src/memory.rs` | `Memory`: the managed state that opens ledgers per scope; Tauri commands. |
| `src-tauri/src/vault_scan.rs`, `vault_index.rs` | All frontmatter properties and property links in the index. |
| `src/docs/changes.ts`, `src/docs/lineDiff.ts` | Pure rules for the review list and its diff. |
| `src/docs/WhatChanged.tsx` | The review screen. |

---

### Task 1: Scopes and the chain

**Files:**
- Create: `src-tauri/src/memory_scope.rs`; register `mod memory_scope;` in `src-tauri/src/lib.rs`

**Interfaces:**
- Produces:
  - `pub enum Scope { Global, Profile(String), Project(String), Session(String) }`
  - `pub const DEFAULT_PROFILE: &str = "default";`
  - `impl Scope { pub fn key(&self) -> String; pub fn parse(key: &str) -> Option<Scope>; pub fn dir_name(&self) -> Option<String> }`: keys are `global`, `profile:<id>`, `project:<id>`, `session:<id>`; folder names are `global`, `profile-<id>`, `project-<id>`, `session-<id>`; `dir_name` is `None` unless the id is 1 to 128 characters of `[A-Za-z0-9_-]`
  - `pub struct Place { pub session_id: Option<String>, pub project_id: Option<String>, pub profile_id: Option<String> }`
  - `pub fn chain(place: &Place) -> Vec<Scope>` nearest first

- [ ] **Step 1: Write the failing tests.**

```rust
#[test]
fn a_sessions_chain_runs_session_project_profile_global() {
    let p = Place { session_id: Some("s1".into()), project_id: Some("p1".into()), profile_id: None };
    assert_eq!(chain(&p), vec![Scope::Session("s1".into()), Scope::Project("p1".into()),
        Scope::Profile("default".into()), Scope::Global]);
}
#[test]
fn a_chat_has_no_session_or_project() {
    let p = Place { session_id: None, project_id: None, profile_id: Some("work".into()) };
    assert_eq!(chain(&p), vec![Scope::Profile("work".into()), Scope::Global]);
}
#[test]
fn keys_round_trip_and_bad_ids_name_no_folder() {
    for s in [Scope::Global, Scope::Profile("work".into()), Scope::Project("p-1".into()), Scope::Session("s_1".into())] {
        assert_eq!(Scope::parse(&s.key()), Some(s.clone()));
    }
    assert_eq!(Scope::Project("p-1".into()).dir_name().as_deref(), Some("project-p-1"));
    assert_eq!(Scope::Project("../x".into()).dir_name(), None);
    assert_eq!(Scope::Session(String::new()).dir_name(), None);
}
```

- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml memory_scope`; see it fail to compile.
- [ ] **Step 3: Implement the module.**
- [ ] **Step 4: Run** the tests; expect PASS.
- [ ] **Step 5: Commit** `feat(memory): scopes and the read chain`.

### Task 2: Settings in `memory.json`

Read `src-tauri/src/mobile_devices.rs` for the load and save rules this file copies, and `vault.rs` `DocsConfig`.

**Files:**
- Create: `src-tauri/src/memory_settings.rs`

**Interfaces:**
- Consumes: `Scope` (Task 1), `vault::DocsConfig`, `docs_access::AgentAccess`
- Produces:
  - `pub struct MemorySettings { pub version: u32, pub scopes: BTreeMap<String, ScopeSettings> }` keyed by `Scope::key()`, serde camelCase with `default`
  - `pub struct ScopeSettings { pub on: Option<bool>, pub vault_path: Option<String>, pub readers: Readers, pub auto_accept: bool }`
  - `pub struct Readers { pub all_projects: bool, pub project_ids: Vec<String> }`
  - `impl MemorySettings { pub fn is_on(&self, scope: &Scope) -> bool; pub fn project_may_read(&self, scope: &Scope, project_id: &str) -> bool; pub fn from_docs(docs: &DocsConfig) -> MemorySettings }`
  - `pub struct SettingsFile` with `pub fn at(path: PathBuf) -> SettingsFile`, `pub fn get(&self) -> MemorySettings`, `pub fn update(&self, f: impl FnOnce(&mut MemorySettings)) -> Result<(), String>`
- Rules: with no explicit `on`, session and project scopes are on, profile and global are off. `project_may_read` matters for `Global` and `Profile` only and is `readers.all_projects || readers.project_ids` contains the project. `from_docs` with a `vault_path` yields `scopes["global"]` with `on: Some(true)`, that path, and readers copied from `agents.all_projects` and `agents.project_ids`. An unparseable file is renamed to `memory.json.bak.<secs>-<8 hex>` and defaults load; a file that cannot be read makes every `update` return `Err`.

- [ ] **Step 1: Write the failing tests:** `defaults_turn_session_and_project_on_and_the_rest_off`; `an_explicit_switch_wins`; `todays_vault_becomes_the_global_scope_with_its_project_switches` (a `DocsConfig` with `vault_path: Some("/v")` and `agents.project_ids: ["a"]` gives `is_on(Global)`, `project_may_read(Global, "a")` true and `"b"` false); `an_unparseable_file_is_set_aside_and_defaults_load`; `an_unreadable_file_refuses_every_write` (unix only, by making the path a directory).
- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml memory_settings`; see it fail.
- [ ] **Step 3: Implement.** On first load with no `memory.json`, build from `docs.json` and save.
- [ ] **Step 4: Run** the tests; expect PASS.
- [ ] **Step 5: Commit** `feat(memory): settings file and migration of the existing vault`.

### Task 3: The ledger

**Files:**
- Create: `src-tauri/src/memory_store.rs`

**Interfaces:**
- Produces:
  - `pub enum Privacy { Shared, Sealed }`, `pub enum Class { Found, Rule, Model }`, `pub enum Integrity { Human, Reviewed, System, Agent, External }`, each with `as_str`
  - `pub struct Origin { pub kind: String, pub id: Option<String>, pub agent: Option<String>, pub parent_session: Option<String> }`
  - `pub struct Cite { pub source_id: Option<String>, pub locator: Option<String>, pub file_path: Option<String>, pub commit_id: Option<String> }`
  - `pub struct NewRecord { pub kind: String, pub type_: String, pub body: String, pub data: serde_json::Value, pub privacy: Privacy, pub class: Class, pub integrity: Integrity, pub origin: Origin, pub recorded_at: i64, pub valid_from: Option<i64>, pub supersedes: Option<String>, pub retracts: Option<String>, pub cites: Vec<Cite>, pub links: Vec<(String, String)> }`
  - `pub struct Record` (the same fields plus `seq: i64`, `id: String`), serialised camelCase
  - `pub struct Query { pub types: Vec<String>, pub after_seq: Option<i64>, pub file_path: Option<String>, pub limit: usize }`
  - `impl Ledger { pub fn open(dir: &Path) -> Result<Ledger, String>; pub fn append(&self, r: &NewRecord) -> Result<String, String>; pub fn put_blob(&self, bytes: &[u8]) -> Result<String, String>; pub fn blob(&self, hash: &str) -> Option<Vec<u8>>; pub fn list(&self, q: &Query) -> Vec<Record>; pub fn get(&self, id: &str) -> Option<Record>; pub fn is_closed(&self, id: &str) -> bool; pub fn purge(&self, id: &str, by: &str, reason: &str) -> Result<(), String> }`
- Rules: the schema is the SQL in spec section 6.4, verbatim. Triggers abort `UPDATE` on `record`, `source`, `cite`, `link`, and `DELETE` on them unless `tombstone` holds that record id. `open` sets WAL mode. `blob` accepts only 64 hex characters. `list` returns newest first; `file_path` matches `cite.file_path` exactly. `purge` writes the tombstone, deletes the record with its cites and links, deletes a blob named in its `data.before` or `data.after` only when no other record names it, then checkpoints and vacuums.

- [ ] **Step 1: Write the failing tests** (each on a fresh folder under `std::env::temp_dir()` with a uuid, removed at the end): `append_then_list_returns_it_newest_first`; `the_database_refuses_update_and_delete` (a raw `UPDATE record SET body='x'` and a raw `DELETE FROM record` through a second connection both return an error); `a_superseding_record_closes_the_old_one`; `a_blob_is_stored_once_under_its_hash_and_bad_names_read_nothing` (`blob("../../x")` is `None`); `purge_removes_the_row_and_its_uncited_blob_and_leaves_a_tombstone`; `it_survives_reopen`; `files_are_private` (unix: `ledger.db` is 0600); and

```rust
#[test]
fn two_threads_appending_lose_nothing() {
    let l = std::sync::Arc::new(Ledger::open(&dir).unwrap());
    let hs: Vec<_> = (0..2).map(|t| { let l = l.clone(); std::thread::spawn(move || {
        for i in 0..200 { l.append(&event(&format!("t{t}-{i}"))).unwrap(); }
    })}).collect();
    for h in hs { h.join().unwrap(); }
    assert_eq!(l.list(&Query { limit: 1000, ..Default::default() }).len(), 400);
}
```

- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml memory_store`; see it fail.
- [ ] **Step 3: Implement.** One `Mutex<rusqlite::Connection>` per ledger; an append and its cites and links are one transaction.
- [ ] **Step 4: Run** the tests; expect PASS.
- [ ] **Step 5: Commit** `feat(memory): append-only ledger with blobs and purge`.

### Task 4: The access function

**Files:**
- Create: `src-tauri/src/memory_access.rs`

**Interfaces:**
- Consumes: `Scope`, `Place`, `chain` (Task 1); `MemorySettings` (Task 2)
- Produces:
  - `pub enum CallerKind { Person, Session, RootChat, Hired, Lead }`
  - `pub struct Caller { pub kind: CallerKind, pub place: Place, pub private: bool, pub phone: bool, pub peeked_private: bool }`
  - `pub enum Op { Read, Record, Promote }`, `pub enum Verdict { Allow, Review, Deny }`
  - `pub fn readable(settings: &MemorySettings, caller: &Caller) -> Vec<Scope>`
  - `pub fn decide(settings: &MemorySettings, caller: &Caller, op: Op, target: &Scope) -> Verdict`
- Rules: the table in spec section 6.6. `readable` is the caller's chain, minus scopes that are off, minus a global or profile scope the caller's project may not read. A `Hired` caller's chain is `Global` only, whatever its `place` says. `Read` is `Allow` exactly for scopes in `readable` (a `Person` may read every scope whose profile is theirs, and global). `Record`: a `Session` gets `Allow` for its own session scope and `Deny` elsewhere; `RootChat`, `Hired` and `Lead` get `Review` for scopes in `readable`, except a chat with `phone` or `peeked_private`, which gets `Deny`; a `Person` gets `Allow`. `Promote` is `Allow` for a `Person` and `Deny` for everyone else. Anything else is `Deny`.

- [ ] **Step 1: Write the failing tests**, one per row of the table: `a_session_reads_its_own_project_and_no_other`; `a_session_never_reads_another_profile`; `global_is_read_only_when_on_and_the_project_is_listed`; `a_session_records_only_to_its_own_session_scope`; `a_private_session_records_to_its_own_scope_and_nowhere_shared`; `a_desktop_chat_proposes`; `a_hired_agent_reads_global_only`; `a_phone_or_peeked_chat_cannot_record`; `only_a_person_promotes`; `a_scope_that_is_off_is_denied_for_everyone_but_reads_nothing_special` (the verdict for an off scope equals the verdict for a scope that does not exist).
- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml memory_access`; see it fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests; expect PASS.
- [ ] **Step 5: Commit** `feat(memory): one access rule for every scope`.

### Task 5: The work record

Read `CLAUDE.md` "Where the local trust boundary lives" (`hook_post_admitted`, the hook worker), "Where the unified session directory lives" (subagent `agent_id`), and `fleet.rs` `apply_event` for how hook bodies are read.

**Files:**
- Create: `src-tauri/src/memory_record.rs`, `src-tauri/src/memory.rs`
- Modify: `src-tauri/src/hooks.rs` (the worker that handles an admitted post), `src-tauri/src/lib.rs` (`.manage(...)` beside the vault state at about line 4430), `src-tauri/src/docs_mcp.rs` (beside each `journal.record(...)` call)

**Interfaces:**
- Consumes: `Ledger`, `NewRecord` (Task 3); `MemorySettings` (Task 2); `Scope` (Task 1)
- Produces:
  - `pub struct SessionFacts { pub session_id: String, pub project_id: String, pub project_path: String, pub worktree: Option<String>, pub agent: String, pub private: bool, pub parent_session: Option<String> }`
  - `pub fn rel_path(facts: &SessionFacts, abs: &str) -> Option<String>`: the path relative to the worktree or the project folder, with `/` separators; `None` when it is under neither
  - `pub fn event_from_hook(verb: &str, body: &serde_json::Value, facts: &SessionFacts, now_ms: i64) -> Option<NewRecord>`
  - `pub fn parse_commits(git_log_output: &str) -> Vec<(String, String)>` for lines of `<40 hex>\t<subject>`
  - `pub struct Memory` with `pub fn new(data_dir: PathBuf) -> Memory`, `pub fn settings(&self) -> MemorySettings`, `pub fn ledger(&self, scope: &Scope, sealed: bool) -> Option<Arc<Ledger>>` (`None` when the scope is off or its id names no folder), `pub fn record_hook(&self, facts: &SessionFacts, verb: &str, body: &serde_json::Value)`, `pub fn record_vault_write(&self, who: &str, tool: &str, rel_path: &str, before: Option<&[u8]>, after: &[u8])`
- Rules:
  - Verbs: `sessionstart` gives `session.started`; `sessionend` gives `session.ended`; `stop` gives `turn.ended`; `stopfailure` gives `turn.failed` with the failure kind as `fleet.rs` sanitises it; `tooluse` whose `tool_name` is `Edit`, `Write`, `MultiEdit` or `NotebookEdit` and whose `tool_input.file_path` resolves through `rel_path` gives `file.edited` with one cite carrying `file_path`. Every other verb gives `None`. A body with a non-empty `agent_id` puts it in `data.agentId`.
  - Every event is `kind: "event"`, `class: Found`, `integrity: System` and `origin.kind = "conduit"`: it is Conduit's own observation, not an agent's text. `origin.id` is the session id and `origin.agent` the agent's name.
  - A shared session's events go to `Scope::Project(project_id)` with `Privacy::Shared`. A private session's events go to the sealed ledger at `<dataDir>/memory/private/session-<id>/` with `Privacy::Sealed`, and the project ledger gets `private.worked` with `data: {"start": <ms>}` on the session's first event of the run, then a superseding `private.worked` with `{"start", "end"}` on `sessionend`. A `private.worked` record has an empty body, no cites and no session id.
  - `record_hook` is called only for a post `hook_post_admitted` accepted. On `stop`, a thread (never the hook worker) runs `git rev-parse HEAD` in the session's directory and, when the head moved since the last `commit.made` for that session, `git log --format=%H%x09%s <old>..<new>` capped at 50, appending one `commit.made` each with a cite carrying `commit_id`. A commit id already present in that project's ledger is skipped. When the session has no worktree of its own, the record carries `data.sharedCheckout: true`.
  - `record_vault_write` appends `vault.wrote` to the global ledger with `data: {"tool", "path", "before": <hash or null>, "after": <hash>}` and stores both texts as blobs when each is at most 1 MiB.

- [ ] **Step 1: Write the failing tests** in `memory_record.rs`: `an_edit_inside_the_project_becomes_file_edited_with_a_relative_path`; `an_edit_in_a_worktree_is_relative_to_the_worktree`; `an_edit_outside_the_project_records_nothing` (`/home/u/.zshrc` with a project at `/home/u/app`); `a_subagents_edit_keeps_its_agent_id`; `unknown_verbs_record_nothing`; `git_log_lines_parse` ; and in `memory.rs`, on a temp data dir: `a_shared_sessions_edit_lands_in_its_project_ledger`; `a_private_sessions_edit_lands_only_in_its_sealed_ledger` (the project ledger then holds exactly one record, type `private.worked`, whose serialised form contains no part of the edited path); `a_scope_switched_off_records_nothing`; `a_commit_seen_by_two_sessions_is_recorded_once`.
- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml memory_record` and `... memory::`; see them fail.
- [ ] **Step 3: Implement the two modules.**
- [ ] **Step 4: Wire them.** Manage `Arc<Memory>`; call `record_hook` from the hook worker after status handling, building `SessionFacts` from the store (skip silently when the session is gone); call `record_vault_write` beside every `journal.record(...)` in `docs_mcp.rs`.
- [ ] **Step 5: Add a git test** (unix only, one at a time, like `tests/cli_jobs.rs`): in a temp repository, make two commits and assert two `commit.made` records with the right subjects.
- [ ] **Step 6: Run** `cargo test --manifest-path src-tauri/Cargo.toml --lib`; expect PASS.
- [ ] **Step 7: Commit** `feat(memory): Conduit records sessions, edits, commits and vault writes`.

### Task 6: Every note property in the index

Read `CLAUDE.md` "Where Docs lives" on `vault_syntax_cases.json` and the link resolver.

**Files:**
- Modify: `src-tauri/src/vault_syntax_cases.json`, `src-tauri/src/vault_scan.rs`, `src-tauri/src/vault_index.rs`, `src/docs/types.ts`

**Interfaces:**
- Produces:
  - `Scan.properties: BTreeMap<String, serde_json::Value>` and `Scan.property_links: Vec<(String, Link)>` (the property name, the link)
  - `NoteMeta.properties: BTreeMap<String, serde_json::Value>` serialised as `properties`; `ResolvedLink.via: Option<String>` serialised only when present
  - In `types.ts`: `NoteMeta.properties: Record<string, unknown>` and `ResolvedLink.via?: string`
- Rules: every frontmatter key is kept with its YAML value converted to JSON, at most 64 keys and 16 KiB per note (extra keys are dropped, longest values first). A string value, or a string item of a list, that is exactly one wikilink (`[[Target]]`, `[[Target|label]]`, `[[Target#heading]]`) is a property link. Property links are resolved by the same resolver as body links and added to `links` with `via` set to the property name. `tags` and `aliases` keep working exactly as today.

- [ ] **Step 1: Add cases first** to `vault_syntax_cases.json` under a new key `properties`: a scalar, a list, a nested map, `related: "[[X]]"`, `up: ["[[A]]", "[[B|label]]"]`, a value that merely contains a link in a sentence (not a property link), and frontmatter that is not a map (no properties).
- [ ] **Step 2: Write the failing Rust tests** that walk those cases, in `vault_scan.rs` (properties and property links) and `vault_index.rs` (a property link shows in the target's backlinks with `via`).
- [ ] **Step 3: Run** `cargo test --manifest-path src-tauri/Cargo.toml vault_`; see them fail.
- [ ] **Step 4: Implement**, and update `types.ts`. If `src/docs/syntax.test.ts` iterates every top-level key of the cases file, make it skip `properties` with a comment that the screen does not interpret property links yet.
- [ ] **Step 5: Run** the cargo tests and `pnpm exec vitest run src/docs`; expect PASS. Run `pnpm exec tsc --noEmit`.
- [ ] **Step 6: Commit** `feat(docs): index every note property and links stored as properties`.

### Task 7: "What changed" in Docs

Read `CLAUDE.md` "Where Docs lives", "Where toasts with a button live" and "Where failure wording lives". The wireframe is in the research report `10-knowledge-ux-and-visualization.md`, "A. What changed".

**Files:**
- Modify: `src-tauri/src/memory.rs` (commands), `src-tauri/src/lib.rs` (register them)
- Create: `src/docs/changes.ts`, `src/docs/changes.test.ts`, `src/docs/lineDiff.ts`, `src/docs/lineDiff.test.ts`, `src/docs/WhatChanged.tsx`
- Modify: `src/docs/DocsView.tsx` (a "What changed" entry with its count), `src/docs/docs.css`, `src/components/DocsSettings.tsx` (replace the `AgentWrites` list with a button that opens the screen)

**Interfaces:**
- Consumes: `Memory`, `Ledger`, `Query`, `Record` (Tasks 3 and 5); `vault_ops::write_note`
- Produces, as async Tauri commands:
  - `memory_changes(after_seq: Option<i64>) -> Vec<ChangeRow>` where `ChangeRow { seq, id, at, who, tool, path, before: Option<String>, after: String, settled: Option<String> }` (`settled` is `"kept"` or `"undone"` when a later `review.kept` or `review.undone` links to it)
  - `memory_change_texts(id: String) -> ChangeTexts { before: Option<String>, after: Option<String> }` (`None` when a blob is missing or not UTF-8)
  - `memory_change_keep(id: String) -> Result<(), String>` appends `review.kept`
  - `memory_usage() -> Vec<ScopeUsage>` where `ScopeUsage { scope: String, bytes: u64 }` (ledger plus blobs), shown as one line at the foot of the screen
  - `memory_change_undo(id: String) -> Result<(), String>`: only when the note's current SHA-256 equals the row's `after`; it writes the `before` text through `vault_ops::write_note` with the current stat and appends `review.undone`. Otherwise it returns `This note has changed since. Open it to compare.` and writes nothing. A change with no `before` (a created note) cannot be undone here and says so.
- Produces, in TypeScript:
  - `lineDiff(before: string, after: string): DiffLine[]` with `DiffLine = { kind: "same" | "added" | "removed"; text: string }`
  - `groupChanges(rows: ChangeRow[]): { needsLook: ChangeRow[]; routine: ChangeRow[] }`: unsettled rows only; a row needs a look when `tool` is `vault_write` or `vault_edit` and `before` is not the `after` of any earlier row for the same path (it replaced text no agent wrote); everything else is routine
  - `unseenCount(rows: ChangeRow[], seenSeq: number): number`

- [ ] **Step 1: Write the failing tests.** Rust, in `memory.rs`: `undo_puts_the_old_text_back_and_records_it`; `undo_refuses_when_the_note_changed_again_and_leaves_it_untouched`; `keep_settles_a_row`. TypeScript: `lineDiff` on an insertion, a removal and identical texts; `groupChanges` on an agent overwriting a person's text (needs a look), an agent editing its own earlier write (routine), an append (routine), a kept row (in neither list).
- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml memory::` and `pnpm exec vitest run src/docs/changes.test.ts src/docs/lineDiff.test.ts`; see them fail.
- [ ] **Step 3: Implement the commands and the two pure modules.** If the repository already has a line-diff helper (search `src/` for one), use it and drop `lineDiff.ts`.
- [ ] **Step 4: Build the screen.** Only `vault.wrote` rows are listed. Two groups, "Needs a look" and "Applied", newest first. Each row: who, tool in words, path, time, and the diff (removed lines, then added lines) on expand. Buttons: Keep, Undo, Open note. A count beside the "What changed" entry from `unseenCount`, with the last seen `seq` kept per vault in the existing `conduit.docs` localStorage. The list reloads on the `docs-agent-wrote` event. No modal, no toast per row.
- [ ] **Step 5: Run** the tests; expect PASS. Run `pnpm exec tsc --noEmit` and `pnpm build`.
- [ ] **Step 6: Launch the app** (`CONDUIT_DATA_DIR_NAME=ConduitTauri-dev pnpm tauri dev`), have an agent write a note, and confirm the row, the diff, Keep and Undo. Say in the pull request what was and was not checked by hand.
- [ ] **Step 7: Commit** `feat(docs): a What changed screen with diff, keep and undo`.

### Task 8: `memory_history` for agents

Read `CLAUDE.md` "Agents and the vault" (the server's rules, `NO_VAULT`, tool text tied to constants by tests).

**Files:**
- Modify: `src-tauri/src/docs_mcp.rs` (tool spec, dispatch), `src-tauri/src/lib.rs` (deliver the docs server to a Claude session when its project's memory is on, not only when its project is switched on for the vault)
- Modify: `src-tauri/resources/conduit-plugin/skills/` (one paragraph in the existing Conduit skill, or a new `conduit-memory` skill, naming the tool)

**Interfaces:**
- Consumes: `memory_access::decide`, `Memory::ledger`, `Query { file_path }`
- Produces: MCP tool `memory_history` with input `{ "path": string }` (repository-relative). It answers at most `HISTORY_MAX = 40` lines, newest first, each `YYYY-MM-DD  <session name> (<agent>)  edited` or `... commit <7 hex> <subject>`, then the line `The code and the user's latest message win over memory.` A caller that may not read its project scope, or a private session, gets the same `NO_VAULT` sentence as today.
- Rules: the vault tools stay offered only to callers `docs_access` admits. `memory_history` is offered to every non-private session whose project scope is on. It reads the caller's project ledger only.

- [ ] **Step 1: Write the failing tests** in `docs_mcp.rs`: `history_lists_edits_and_commits_for_a_path_newest_first`; `history_is_capped_and_ends_with_the_precedence_line` (the cap in the tool's description equals `HISTORY_MAX`); `a_private_session_gets_the_no_vault_sentence`; `a_session_outside_the_vault_is_offered_history_and_no_vault_tools`.
- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml docs_mcp`; see them fail.
- [ ] **Step 3: Implement** the tool and the delivery change.
- [ ] **Step 4: Run** the tests; expect PASS.
- [ ] **Step 5: Commit** `feat(memory): agents can ask for a file's history`.

### Task 9: Changelog, CLAUDE.md, checks

**Files:**
- Modify: `CHANGELOG.md`, `CLAUDE.md`

- [ ] **Step 1: Add under `## Unreleased`:** Added, Conduit keeps a record of each session's edits and commits per project; Added, a "What changed" screen in Docs with diff, keep and undo; Added, agents can ask for a file's history; Changed, the list of agent writes moved from Settings into Docs and no longer drops old entries; Changed, links stored as note properties count as links.
- [ ] **Step 2: Add a `CLAUDE.md` section "Where memory lives"** stating: the files and folders; that the ledger is append-only by trigger and purge is the only removal; that `memory.json` follows the `mobile-devices.json` rules; that events are written only for admitted hook posts and never on the accept loop; that a private session writes only to its sealed ledger and leaves `private.worked` with times only; that the vault tools still use `docs_access` until stage 2; and the name of each test that pins these.
- [ ] **Step 3: Run every pre-PR check** from Global Constraints. All must pass.
- [ ] **Step 4: Commit** `docs: record where memory lives`.
