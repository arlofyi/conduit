# Memory stage 3b: isolation and the private group Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A session can be isolated (it reads nothing but its own work), and a private Conductor can read the private
workers it started, while nothing outside that group reads inside it.

**Architecture:** One new persisted flag (`Session.isolated`) and one read rule for sessions reading sessions
(`store::session_reads`), used by every fleet read, worker news and memory's access function. Which doors a session
gets at spawn is decided in one pure function (`session_doors::doors`) that `pty_spawn` and `pty::spawn` ask.

**Tech Stack:** Rust (Tauri 2), React 19 + TypeScript, vitest.

**Spec:** `docs/superpowers/specs/2026-12-20-memory-addendum-isolation-and-hired-agent-memory.md`, Part 1 (the
addendum), over `docs/superpowers/specs/2026-12-19-memory-ledger-and-tiered-vaults-design.md` (the design).

**Branch:** `feat/memory-isolation`, cut from `fix/memory-acceptance` (`97a0b47`). The addendum's own commit
(`bfa9743`) is the first commit on it.

## Global Constraints

- Words (addendum 1.1): **private** = nothing else may read the session; **isolated** = the session reads nothing but
  its own work and what is addressed to it; **local only** = its model runs here, and it is also private. Each switch
  is independent; private and isolated together seal both ways.
- Refusal and "that does not exist" stay one answer for every new case.
- The flag is absent from `state.json` when off (`skip_serializing_if`), and `#[serde(default)]`: `main` (`d980430`)
  must still parse a file this build writes.
- With every new switch off, every test of stages 0 to 3 passes unchanged.
- Not containment. Wherever the switch is shown: "Kept out of the tools, not out of the files." A session marked
  isolated after it started keeps what it already read; the switch takes effect at its next start, and the screen
  says so.
- Desktop only. No phone frame changes (`bridge_protocol_released.json` untouched).
- The addendum's "Calls made while writing this" are the design: an isolated session must have its own worktree
  (refused in a project that is not a git repository); it gets none of app control, machines, connected services,
  plugin tools or user-level MCP servers; isolation is not inherited; a Conductor cannot be isolated; a Conductor that
  started private workers cannot be made shared again.

## Review Focus

1. A session marked private AFTER it started workers: its existing shared workers stay readable by it; its private
   workers become readable only while it is private.
2. A Conductor made shared again while a private worker exists: refused, and the store unchanged.
3. An isolated Claude session with a user MCP allowlist already set: the allowlist is ignored, strict mode holds.
4. An isolated worker of a shared Conductor: the Conductor still reads its results (isolation is not privacy).
5. Worker news from a private session that is not the Conductor's own worker: never queued for it.

---

### Task 1: The flag, the trust update and the read rule

**Files:** `src-tauri/src/store.rs` (+ tests), `src-tauri/src/lib.rs` (`set_session_trust` command),
`src-tauri/src/fleet_mcp.rs` (its `set_session_trust` call), `src-tauri/src/bridge.rs` or wherever else
`set_session_trust` is called.

**Interfaces — Produces:**
- `Session.isolated: bool` (`#[serde(default, skip_serializing_if = "std::ops::Not::not")]`, wire `isolated`).
- `SessionTrust.isolated: Option<bool>` (`#[serde(default)]`): `None` keeps the stored value, so callers that know
  nothing of it (the phone's `sessionset`, `inherited_trust`) never clear it.
- `pub fn is_private(s: &Session) -> bool` (`silo || local_only`) in `store.rs`; `fleet_caller::is_private` calls it.
- `pub fn in_private_group(reader: &Session, target: &Session) -> bool`: reader private, reader a Conductor,
  `target.parent_session_id == Some(reader.id)`.
- `pub fn session_reads(private_mode: bool, reader: &Session, target: &Session) -> bool`: same id → true; reader
  isolated → false; `in_private_group` → true; target private → false; else `!private_mode || can_read(reader,
  target)`.
- `pub fn session_reads_board(reader: &Session, target: &Session) -> bool`: the same, ending in `can_read`.
- `Store::set_session_trust(&self, id, trust) -> Result<(), String>`, refusing, store unchanged:
  `ISOLATED_CONDUCTOR` ("A Conductor cannot be isolated: it must read its workers."), `ISOLATED_NEEDS_WORKTREE`
  ("An isolated session needs its own worktree, and this one runs in the project folder."), `KEEPS_PRIVATE` ("This
  Conductor started private workers, and its conversation now holds what they produced, so it stays private.").
- `Store::readable_children(&self, reader_id) -> Vec<(String, bool)>`: sessions whose `parent_session_id` is the
  reader that `session_reads_board` lets it read, each with whether it is private.

- [ ] Tests: an old session JSON loads with `isolated == false`; a non-isolated session serializes no `isolated` key;
  an isolated one round-trips; `session_reads` truth table: shared reader / private target → false; private
  Conductor / its private worker → true; private Conductor / private session it did not start → false; worker A /
  worker B of one private Conductor → false; shared Conductor / its private worker → false; isolated reader / any
  other → false; same id → true; a reader that is private but not a Conductor / its "child" → false.
- [ ] Tests: each refusal above, with the store unchanged; `isolated: None` keeps the stored value.

### Task 2: Fleet reads and worker news follow the rule

**Files:** `src-tauri/src/fleet_mcp.rs`, `src-tauri/src/fleet_caller.rs`, `src-tauri/src/fleet_news.rs`.

**Interfaces — Consumes:** Task 1's `session_reads`, `session_reads_board`, `Session.isolated`.
**Produces:** `fleet_caller::ISOLATED_ALLOWED: &[&str] = &["fleet_result"]`.

- [ ] `fleet_peek` uses `session_reads`; `readable_by` uses `session_reads_board`. Refusal text unchanged.
- [ ] `authorize`: a session caller that is isolated may call only `ISOLATED_ALLOWED` (a Conductor cannot be one).
- [ ] `fleet_spawn` takes `isolated: bool` (schema + description: "Isolated: reads nothing but its own work; not
  containment"). An isolated worker is created with `isolated: Some(true)` (its worktree is always made).
- [ ] `fleet_news::on_hook_event` queues news for the Conductor only when `session_reads_board(conductor, session)`.
- [ ] Tests (fleet_mcp's own world): a private Conductor peeks and reads results of its private worker; a shared
  Conductor, a Lead and a sibling worker cannot; an isolated worker is refused `fleet_inbox`, `task_list` and allowed
  `fleet_result`; a shared Conductor still reads its isolated (shared) worker's results; a private session's news is
  not queued for a shared Conductor; a private worker's news is queued for its private Conductor.

### Task 3: Memory's access function takes isolation and children

**Files:** `src-tauri/src/memory_access.rs`, `src-tauri/src/docs_mcp.rs`, `src-tauri/src/memory.rs`.

**Interfaces — Produces:**
- `memory_access::Caller.isolated: bool`, `Caller.children: Vec<Child>`; `pub struct Child { pub id: String,
  pub sealed: bool }`.
- `readable`: an isolated caller reads only its own session scope; any other session caller also reads each child's
  session scope (after its chain).
- `docs_mcp::memory_caller` fills both (`Store::readable_children`); the scope folder of a child is opened sealed when
  the child is private, the caller's own when the caller is private.
- `docs_mcp::session_tools(vault_level, history, isolated)`: isolated → no vault tools, no `memory_history`, only
  `memory_brief` (plus the record tools as today).
- `Memory::brief_for(facts, scopes, can_record, now)` reads `facts.isolated`: only its own session scope (sealed when
  private), no project ledger. `SessionFacts.isolated: bool` from `Store::memory_facts`.

- [ ] Tests: done-when 1 — an isolated session's `readable` is its own scope in each T1 configuration (profile and
  global on, global readers including its project); `decide` Read of project/profile/global is `Deny`; the docs
  answer for a project scope equals the answer for an unknown scope (`NO_VAULT`). Done-when 2 — its brief holds no
  decision or commit from the project ledger and does hold its own sealed and shared session records. A private
  Conductor's `readable` holds its private worker's scope; a shared parent's holds its shared child's.

### Task 4: One place decides a session's doors

**Files:** Create `src-tauri/src/session_doors.rs` (pure, tested). Modify `src-tauri/src/lib.rs` (`pty_spawn`,
`spawn_start_reasons`), `src-tauri/src/pty.rs`, `src-tauri/src/app_control.rs`, `src-tauri/src/machines.rs`,
`src-tauri/src/plugin_agent.rs`, `src-tauri/src/agent.rs` (`service_denies` callers).

**Interfaces — Produces:**
```rust
pub struct DoorInput { pub private: bool, pub isolated: bool, pub has_worktree: bool }
pub struct Doors {
    pub app_control: bool, pub machines: bool, pub services: bool, pub plugin_servers: bool,
    pub plugin_skills: bool, pub user_mcp: bool, pub continuity: bool,
    /// Switch off the agent's own shared memory (Claude's auto memory, Codex's memories).
    pub own_memory_off: bool,
    /// Ask before starting an agent whose own memory cannot be switched off.
    pub ask_for_own_memory: bool,
}
pub fn doors(i: &DoorInput) -> Doors;
pub fn may_start(i: &DoorInput) -> Result<(), &'static str>; // ISOLATED_NEEDS_WORKTREE
```
- Shared: everything as today. Private: as today (no app control, machines, services, plugin servers, continuity;
  skills kept; own memory off; asks). Isolated: all of private's, plus no plugin skills and no user MCP servers.
- `app_control::caller_for` and `machines::caller_for` refuse an isolated session (one constant each: isolated reads
  as "no such session", as private does).
- `pty_spawn`: refuses an isolated session with no worktree before anything is written; an isolated Claude session
  gets a generated strict `--mcp-config` holding only Conduit's own blocks (fleet, docs), whatever its allowlist;
  continuity, auto memory, Codex memories, service denies and plugin input all read `doors`.
- `store::private_start_reasons` takes `own_memory_private_or_isolated` so an isolated session on Hermes, Gemini,
  Antigravity or Command Code asks first.

- [ ] Tests: `doors` for shared, private, isolated, both; `may_start` refuses isolated without a worktree;
  `caller_for` refuses an isolated session in both modules; `private_start_reasons` asks for an isolated Hermes
  session; `plugin_agent::spawn_plugins` with isolated gives no skills and no block.

### Task 5: Claude's deny list for an isolated session

**Files:** `src-tauri/src/memory_access.rs` (`DenyInput.own_isolated`), `src-tauri/src/lib.rs`
(`claude_read_denies`).

- [ ] Test (done-when 6): with `own_isolated`, the list holds every other session's worktree and Claude transcript
  folder (shared ones too), every attached vault, every scope folder but its own and every private compartment but
  its own; never its own worktree.
- [ ] `claude_read_denies` builds `private_session_denies` for every other session of every project when the session
  is isolated, and for private sessions only otherwise (as today).

### Task 6: The switch in the window

**Files:** Create `src/isolation.ts` (+ test). Modify `src/store.ts` (types, `setSessionTrust`, `addSession`
options), `src/components/TrustPanel.tsx`, the New Session dialog, `src/newSessionOptions.ts`, `CHANGELOG.md`,
`CLAUDE.md`.

**Interfaces — Produces:** `ISOLATION_CAVEAT = "Kept out of the tools, not out of the files."`,
`ISOLATION_NEXT_START = "Takes effect at its next start."`, `isolationOffer(session, project): { show: boolean;
disabled?: string }` (no offer for a Conductor; disabled with the Rust sentence when there is no worktree).

- [ ] Tests: the three Rust refusal sentences equal the TS constants (read `store.rs` like `cloudConsent.test.ts`);
  `isolationOffer` cases.
- [ ] TrustPanel: an "Isolated" switch with the caveat and the next-start line; a refusal is told with `tellError`.
  New Session: "Isolated" forces "Use a worktree" on.
- [ ] CHANGELOG bullets; CLAUDE.md: a "Stage 3b: isolation" bullet under "Where memory lives" and the fleet section's
  read rule.

### Task 7: Compatibility

- [ ] Test: a `state.json` written by this build with an isolated session parses with a struct that has no
  `isolated` field (serde ignores unknown keys: a test deserializes the written JSON into a copy of `main`'s shape —
  assert `Session` and `SessionTrust` carry no `deny_unknown_fields`).
- [ ] The full suite unchanged (done-when 9).

### Closing checks

The six pre-PR checks; a fresh review on `fable`; one fix pass; "As built"; the run file's State row.

## Builder check (fresh subagent, 2026-12-20), settled

Eighteen gaps were found. Each is settled here; the tasks above read with these.

1. **Two caller builders.** `docs_caller`'s session arm and `memory_caller` become one: `docs_mcp::session_caller(store, id)`
   builds the `memory_access::Caller` both use, with `isolated` and `children`. `memory_access::Caller` derives
   `Default` (`CallerKind` defaults to `Session`) so literals use `..Default::default()`.
2. **An isolated session's brief.** `brief_for_session` and `memory_brief` are offered when the caller may read its
   own session scope (`decide`), not only when `history_offered`.
3. **Refused at call time, not only unlisted.** `access_for` returns `None` for an isolated caller (no vault roots;
   every vault tool answers `NO_VAULT`); `memory_history` is refused by `decide` (project scope unreadable). The fleet
   server's `tools/list` is filtered per caller by `authorize`.
4. **Read rule call sites.** `fleet_peek`, `readable_by` and `fleet_wait.rs` (its `can_read` filter) use the new
   rule. `may_read_session` is unchanged: root chat keeps it (a desktop chat may still peek a local-only session).
   `session_reads` follows addendum 1.2: a private target (`silo || local_only`) is never read by a session outside
   its group. Ruling: this changes `fleet_peek` for a local-only worker of a shared Conductor, which the addendum's
   table requires; an older test that asserts the old answer is changed, with the ruling named in it.
5. **Isolation is not privacy.** `pty::spawn`'s `private` parameter is renamed `own_memory_off` and given
   `doors.own_memory_off`. `memory_facts.private`, `suppress_remote`, `is_session_siloed` and the phone stay
   privacy-only.
6. **Worktree.** "Has a worktree" is `Session.use_worktree`. `set_session_trust` refuses `isolated: Some(true)` when it
   is false; `pty_spawn` refuses an isolated session when it is false. `fleet_spawn` sets `isolated: Some(true)` in
   the same `SessionTrust` it already writes.
7. **The window.** The switch is in the sidebar session menu (`Sidebar.tsx`, beside "Mark sensitive"), not
   `TrustPanel.tsx`. `store.ts` `setSessionTrust` shows Rust's sentence (`sayFailure`) instead of the fixed one;
   `addSession` takes `isolated` like `sensitive` (forces a worktree; a refusal removes the session). The SPEC-F
   comment that says "isolated" is reworded.
8. **`set_session_trust` callers:** the Tauri command in `lib.rs` (returns `Result`; `set_remote_suppressed` only on
   success), `app_mcp.rs`, `fleet_mcp.rs`; test calls get `.unwrap()`.
9. **New fields:** `SessionFacts.isolated` (literals in `memory_propose.rs`, `memory_statement.rs`, `memory_record.rs`,
   `memory.rs`, `store.rs`), `plugin_agent::SpawnInput.isolated`.
10. **Sealed or not, per scope.** `access_for` and `Memory` open a child's scope sealed exactly when that child is
    private (looked up in `caller.children`), the caller's own when the caller is private. The brief's scope words
    leave children out.
11. **Claude only.** User MCP servers, services and plugin limits are enforceable for Claude only (and Command Code's
    worktree file). For other agents isolation is what Conduit withholds: memory scope, vault, fleet, app control,
    machines. Tests, changelog and the screen say so.
12. **Conduit's own skill plugin.** `Doors.conduit_skill`: off for an isolated session (it teaches app control).
13. **Strict MCP.** An isolated Claude session takes the allowlist arm with an empty server list: a generated strict
    config holding the fleet block if it has one; the docs block is merged later as today; app and machines blocks
    never exist for it (their `caller_for` refuse).
14. **News.** When a session's news may not go to the Conductor it is not queued, but `kick` still runs and the
    Conductor is returned, so news it already holds is released as before.
15. **Isolated worker's messages and brief.** Its Conductor's messages reach it by `fleet_send` (typed), which needs
    no tool. An isolated worker gets `fleet::ISOLATED_WORKER_BRIEF`, which names only `fleet_result`. The private
    group outlives deletion: `Session.kept_private: bool` (absent when false) is set on a Conductor when it starts a
    private worker, and `KEEPS_PRIVATE` checks it.
16. **Deny list.** An isolated session always gets the Codex, Hermes and agy session-store denies, and
    `private_session_denies` for every other session. Known limit (named in CLAUDE.md and the changelog): the project
    folder holds its worktree, so a session that runs in the project root cannot be denied to it.
17. **Start question.** `spawn_start_reasons` asks for a session that is private or isolated;
    `private_start_reasons(agent, local_only, own_memory_off, consented, local_endpoint)` (the third parameter renamed).
    `start_consent` is cleared when a session becomes isolated, as when it becomes private.
    `CLOUD_CONSENT_NEEDED` stays the matching string; the dialog's words come from the reasons.
18. **Small items.** `authorize` refuses an isolated caller with `isolated-session: an isolated session can only hand
    back its result`. `fleet_spawn`'s description names `isolated`. `app_control::caller_for` and
    `machines::caller_for` call `store::is_private` and refuse `isolated`.

## As built

Branch `feat/memory-isolation`, cut from `fix/memory-acceptance` (`97a0b47`). Built 2026-12-20.

**Commits.** Addendum `bfa9743`; plan `b74a3fb`; tasks `89354e3` (flag and rule), `3d296db` (fleet reads, news,
isolated worker brief), `3e573de` (memory access), `85dc62e` (doors), `4906373` (deny list), `bbc4a1e` (window),
`deba442` (compatibility). Fix pass: `260ac8f`, `5a26221`.

**Checks after the fix pass:** `cargo fmt --check` 0; `cargo clippy -- -D warnings` 0; `cargo test` 0 (2,354 passed
across lib and integration suites, 3 ignored); `pnpm exec tsc --noEmit` 0; `pnpm test --maxWorkers=4` 0 (2,437);
`pnpm build` 0.

**Final review** (fresh reviewer, Fable):
- C1, Critical. A Conductor could be made shared again unless `fleet_spawn` had made its worker private: a worker
  marked by hand, or one from an older `state.json`, slipped through, and the test pinned it. Fixed:
  `set_session_trust` refuses whenever the Conductor is private and has a private child, and marks `kept_private`
  when the group forms either way.
- I1, Important. The deny list is written at spawn. Every Claude transcript store is now denied whole to an isolated
  session. Ruled: a worktree of a session started after it stays readable, a named limit (its own worktree is in the
  same folder, and whether Claude re-reads `--settings` mid-run is unmeasured).

**Rulings.**
- Builder check 4: `fleet_peek` of a local-only worker by a shared Conductor now follows the addendum (refused). No
  older test asserted the old answer.
- The isolated box is offered only where the dialog allows a worktree. Fleet workers of other agents can be isolated
  by `fleet_spawn`.
- Later sessions' worktrees are a known limit (see I1). Cost if wrong: an isolated worker can Read a sibling started
  after it.

**Deferred minors** (from the review):
- The brief's how-to lines name `memory_history` and the vault tools to an isolated session.
- Strict MCP fails open when its file cannot be written.
- There is no test of the allowlist override, nor of `on_hook_event` releasing held news.
- `session-mcp-<id>.json` is written with the default mode when no later block merges into it.
- `Doors.app_control`, `machines`, `plugin_*` are carried but those doors are decided by `caller_for` and
  `spawn_plugins`.
- Child scope roots are all labelled "session".
- The changelog says "memory" for child scopes; no tool reads a child's ledger until stage 4's `memory_search`.
- A manual isolated session in a board project gets the worker brief naming a Conductor.
- The hook channel's `note` skips `authorize`.
- An isolated session is not denied root chats' transcripts, `rootchat/` or `docs-history/`.
- The caveat is shown in tooltips and the toast only.
- The start question words the own-memory reason for privacy, not isolation.
- The menu offers "Clear sensitive mark" on a kept Conductor and then refuses it.
- `pty_spawn` checks `use_worktree`, not `worktree_name`.

**Not verified.**
- Live: the menu item and dialog checkbox, an isolated Claude session refused another session's files, and a private
  Conductor peeking its private worker. These need the window and a real session.
- The Windows and macOS arms: none were added.

**Dependencies:** none.
