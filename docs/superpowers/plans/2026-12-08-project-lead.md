# Project Lead Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clicking a project's name in the sidebar opens that project's Lead: a chat on the agents engine that reads the repository and runs the project's sessions through Conduit's fleet tools.

**Architecture:** The fleet MCP server gains a second caller kind, a Lead, addressed by project id with its own key scope and resolved in one new pure module. News about sessions the Lead is driving is kept in a numbered queue the sidecar long-polls. The sidecar gives a Lead turn the fleet server as its one outside tool server, and the window opens the Lead as a `globalView`.

**Tech Stack:** Rust (tiny_http, serde_json, the existing `url_key` HMAC), TypeScript on the agents engine (`sidecars/agents`, Claude Agent SDK, vitest), React 19 + Zustand + Tailwind 4 (`tw:` prefix) in the window.

**Spec:** `docs/superpowers/specs/2026-12-08-project-lead-design.md`. Read it and the repo's `CLAUDE.md` sections "Where machine-typed input lives", "Where the fleet/Conductor orchestration lives" and "Where the local trust boundary lives" before Task 1.

## Global Constraints

- Branch `feat/project-lead`, worktree `.claude/worktrees/project-lead`. Never work in the main checkout.
- Parts A and B can be built now. **Part C waits** until `feat/agents` has its window hookup (an agent chat reachable as a `globalView`, a client for the sidecar, the Conduit-side `useWorkspace` provider); merge `feat/agents` into this branch first, then start Part C.
- No new field in `state.json`. No change to the bridge protocol.
- The Lead's project comes from the address only, never from tool arguments.
- A `silo` or `local_only` session is, to a Lead, a session that does not exist, in private mode or not. Same error text as an unknown id: `session-not-found`.
- Any `role: conductor` session in the project, stopped or running, leaves the Lead with read tools only.
- Rust has no HTTP client. The sidecar is the client for news.
- Keys and the Lead's addresses are never logged, never written to disk by the sidecar.
- Commands that block or read more than a small file are `#[tauri::command(async)]`.
- Rust changes are not cfg-gated to macOS; they compile and test on all three CI legs. `cargo fmt`, `cargo clippy -D warnings`.
- Window code: every Tailwind class has the `tw:` prefix. No native form controls (use `Dropdown.tsx` and the existing primitives).
- Commits: Conventional Commits, scoped (`feat(lead): …`). No AI attribution trailer.
- Every user-facing change gets a bullet under `## Unreleased` in `CHANGELOG.md`. No version bump.
- Rooms' `start_session` / `message_session` / `read_session` stay off under `CONDUIT_EMBEDDED=1`.

## One change to the spec, made while planning

The spec says worker news goes to the Lead when the project has no Conductor. Read literally, every turn a person finishes in any session of that project would wake the Lead and cost a model call. So: **the Lead hears only about sessions it is driving**, meaning ones it started with `fleet_spawn` or messaged with `fleet_send`, from that call until the session is removed. The set is kept in memory. Task 3 implements it and Task 13 writes it into the spec.

## Review Focus

1. Conduit restarts while the sidecar keeps running: the news numbers start again from 1 and the sidecar's `after` is ahead of them. Expected: no news is lost or skipped. (Task 3, Task 4.)
2. A project is removed while its Lead chat is open and a poll is being held. Expected: the poll ends, the sidecar stops polling, the chat says the project is gone. (Task 4, Task 9.)
3. A Conductor session is created in the project while the Lead is mid-turn. Expected: the Lead's next acting call is refused with a message it can relay, and reads keep working. (Task 2.)
4. Many workers finish within a second while a Lead turn is running. Expected: one follow-up turn naming all of them, not one turn each. (Task 9.)
5. The Lead's file reads reach a private session's worktree through a symlink or `..`. Expected: refused, as the direct path is. (Task 6.)

## File Structure

| File | Responsibility |
| --- | --- |
| `src-tauri/src/fleet_caller.rs` (new) | Who is calling the fleet server, what they may see, what they may call. Pure. |
| `src-tauri/src/lead_news.rs` (new) | The driven-session set and the numbered news queue per project. Pure. |
| `src-tauri/src/fleet_mcp.rs` | Uses `Caller` in place of `conductor_id`; serves `GET /lead-news`. |
| `src-tauri/src/fleet_news.rs` | Routes a worker's event to its Conductor or to `lead_news`. |
| `src-tauri/src/url_key.rs`, `fleet.rs`, `store.rs`, `lib.rs` | Scope word, address builders, project snapshot, `lead_endpoint`. |
| `sidecars/agents/src/conduit/readProjects.ts` | Also reads which worktrees are private. |
| `sidecars/agents/src/leads/repoGuard.ts` | Refuses the denied folders. |
| `sidecars/agents/src/leads/conduitLead.ts` (new) | A project's link to Conduit (addresses, in memory), and what a Lead turn is given. |
| `sidecars/agents/src/leads/leadNews.ts` (new) | Polls Conduit for news and wakes the Lead. |
| `sidecars/agents/src/leads/prompts.ts` | The Conduit Lead's two prompts. |
| `sidecars/agents/src/http/routes/leads.ts` (new) | `POST /leads/open`. |
| `src/leadClick.ts` (new, pure) | What a click on a project's name does. |
| `src/agents/features/lead/LeadView.tsx` (new) | The Lead's screen. |
| `src/components/Sidebar.tsx`, `src/store.ts`, `src/App.tsx` | The click, the view state, the cover. |

---

## Part A: Conduit's fleet server (Rust)

### Task 1: The Lead's addresses

**Files:**
- Modify: `src-tauri/src/url_key.rs`, `src-tauri/src/fleet.rs`
- Test: in both files' `#[cfg(test)]` modules

**Interfaces:**
- Produces: `url_key::LEAD: &str = "lead"`; `fleet::lead_url(mcp_port: u16, project_id: &str) -> String`; `fleet::lead_news_url(mcp_port: u16, project_id: &str) -> String`.

- [ ] **Step 1: Write the failing tests**

```rust
// url_key.rs
#[test]
fn a_leads_key_is_not_a_conductors() {
    assert_ne!(key(LEAD, "p1"), key(FLEET, "p1"));
    assert_ne!(key(LEAD, "p1"), key(ROOT_CHAT, "p1"));
    assert_eq!(admit(false, LEAD, "p1", Some(&key(FLEET, "p1"))), Err(401));
}

// fleet.rs
#[test]
fn a_leads_addresses_carry_its_project_and_its_own_key() {
    let k = crate::url_key::key(crate::url_key::LEAD, "p1");
    assert_eq!(lead_url(8475, "p1"), format!("http://127.0.0.1:8475/mcp?lead=p1&key={k}"));
    assert_eq!(lead_news_url(8475, "p1"), format!("http://127.0.0.1:8475/lead-news?lead=p1&key={k}"));
}
```

- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml a_leads_` — expected: FAIL, `LEAD` and `lead_url` not found.
- [ ] **Step 3: Implement** the constant and the two builders beside `mcp_url`. They are the ONLY builders of a Lead address.
- [ ] **Step 4: Run** the same command — expected: PASS.
- [ ] **Step 5: Commit** `feat(lead): address and key scope for a project's Lead`.

### Task 2: The caller, and what a Lead may do

**Files:**
- Create: `src-tauri/src/fleet_caller.rs` (register in `lib.rs`)
- Modify: `src-tauri/src/store.rs` (one method), `src-tauri/src/fleet_mcp.rs` (every use of `ctx.conductor_id`, `authorize`, `resolve_pair`, `handle_request`)
- Test: `fleet_caller.rs` tests; extend `fleet_mcp.rs` SPEC-0 tests

**Interfaces:**
- Consumes: `url_key::LEAD`, `Store::fleet_snapshot`.
- Produces:

```rust
// store.rs
pub fn project_snapshot(&self, project_id: &str) -> Option<FleetSnapshot>;

// fleet_caller.rs
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Caller { Session(String), Lead(String) }   // Lead holds the PROJECT id

impl Caller {
    /// From the address. Both parameters, or neither, is no caller.
    pub fn from_query(conductor: Option<String>, lead: Option<String>) -> Option<Caller>;
    pub fn scope(&self) -> &'static str;          // url_key::FLEET | url_key::LEAD
    pub fn id(&self) -> &str;
    /// Key for rate limits and anything else counted per orchestrator: the session id, or "lead:<project id>".
    pub fn counter_key(&self) -> String;
    /// The session making the call. None for a Lead.
    pub fn session_id(&self) -> Option<&str>;
}

/// The caller's own project. For a Lead, private sessions are left out of `sessions`.
pub fn snapshot(store: &Store, caller: &Caller) -> Option<FleetSnapshot>;
pub fn is_private(s: &Session) -> bool;           // silo || local_only
pub fn authorize(store: &Store, caller: &Caller, tool: &str) -> Result<(), String>;

pub const LEAD_REFUSED: &[&str] = &["fleet_result", "fleet_note", "fleet_inbox", "fleet_wait"];
pub const LEAD_READ: &[&str] = &["fleet_list", "fleet_roster", "fleet_results",
    "fleet_capabilities", "task_list", "task_get"];
pub const CONDUCTOR_PRESENT: &str =
    "conductor-present: this project has a Conductor session, and it runs the project. You can read, not act. Tell the user they can hand the project to you from this chat.";
```

- [ ] **Step 1: Write the failing tests** in `fleet_caller.rs`, building a `Store::for_test` with project `p1` (sessions `w1` plain, `s1` silo, `l1` local_only) and project `p2` (session `x1`):

```rust
#[test] fn an_address_with_both_ids_or_neither_names_nobody() {
    assert_eq!(Caller::from_query(Some("a".into()), Some("p".into())), None);
    assert_eq!(Caller::from_query(None, None), None);
    assert_eq!(Caller::from_query(None, Some("p1".into())), Some(Caller::Lead("p1".into())));
}
#[test] fn a_lead_sees_its_own_project_without_its_private_sessions() {
    let snap = snapshot(&store, &Caller::Lead("p1".into())).unwrap();
    assert_eq!(snap.project_id, "p1");
    assert_eq!(ids(&snap), vec!["w1"]);
}
#[test] fn a_lead_of_an_unknown_project_is_no_caller() {
    assert!(snapshot(&store, &Caller::Lead("nope".into())).is_none());
    assert_eq!(authorize(&store, &Caller::Lead("nope".into()), "fleet_list"), Err("caller-not-found".into()));
}
#[test] fn a_lead_acts_only_while_the_project_has_no_conductor() {
    let lead = Caller::Lead("p1".into());
    assert_eq!(authorize(&store, &lead, "fleet_spawn"), Ok(()));
    add_session(&store, "p1", "c1", SessionRole::Conductor, /*stopped*/ true);
    assert_eq!(authorize(&store, &lead, "fleet_spawn"), Err(CONDUCTOR_PRESENT.into()));
    assert_eq!(authorize(&store, &lead, "fleet_send"), Err(CONDUCTOR_PRESENT.into()));
    for tool in LEAD_READ { assert_eq!(authorize(&store, &lead, tool), Ok(())); }
}
#[test] fn tools_that_mean_nothing_for_a_lead_are_refused_by_name() {
    for tool in LEAD_REFUSED {
        assert_eq!(authorize(&store, &Caller::Lead("p1".into()), tool), Err("not-for-a-lead".into()));
    }
}
#[test] fn a_session_caller_is_authorized_exactly_as_before() { /* Conductor: all; Worker: WORKER_ALLOWED only; unknown: caller-not-found */ }
```

and in `fleet_mcp.rs`, beside the existing SPEC-0 tests:

```rust
#[test] fn a_lead_cannot_reach_another_projects_session() {
    assert_eq!(resolve_pair(&store, &Caller::Lead("p1".into()), "x1").unwrap_err(), "session-not-found");
}
#[test] fn a_private_session_answers_a_lead_as_one_that_does_not_exist() {
    let lead = Caller::Lead("p1".into());
    let private = resolve_pair(&store, &lead, "s1").unwrap_err();
    let local   = resolve_pair(&store, &lead, "l1").unwrap_err();
    let missing = resolve_pair(&store, &lead, "no-such-id").unwrap_err();
    assert_eq!(private, missing);
    assert_eq!(local, missing);
}
```

- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml fleet_caller` — expected: FAIL to compile (module missing).
- [ ] **Step 3: Implement `fleet_caller.rs` and `Store::project_snapshot`.** Move `WORKER_ALLOWED` and the body of `fleet_mcp::authorize` here; `fleet_mcp.rs` keeps no authorizer of its own.
- [ ] **Step 4: Replace `Ctx.conductor_id: String` with `Ctx.caller: Caller`** in `fleet_mcp.rs`. Rules for the conversion, the same at every call site:
  - Every `store.fleet_snapshot(&ctx.conductor_id)` becomes `fleet_caller::snapshot(&ctx.store, &ctx.caller)`.
  - `resolve_pair(store, caller: &Caller, target_id) -> Result<(Option<Session>, Session), String>`: the first value is the calling session, `None` for a Lead. The private-mode `can_read` / `can_inject` checks run only when it is `Some`; a Lead needs none because private sessions are already absent from its snapshot.
  - `cannot-target-self` applies only to a session caller.
  - Rate limits and the worker cap count against `ctx.caller.counter_key()`.
  - A record that stores its author (results, notes, missions) is not written by a Lead; those tools are in `LEAD_REFUSED`. Where a read filters by `readable_by(records, caller_session, …)`, a Lead reads the records whose author is in its snapshot.
  - `fleet_spawn` by a Lead creates `SessionRole::Worker` only, as for a Conductor.
  - `handle_request`: `Caller::from_query(query_param("conductor"), query_param("lead"))`; no caller → 401; then `url_key::admit(has_origin, caller.scope(), caller.id(), key)`. Origin is still refused first: keep a no-caller request with `Origin` answering 403.
- [ ] **Step 5: Add the Review Focus 3 test** in `fleet_mcp.rs`: authorize a Lead for `fleet_send`, add a Conductor session to the project, authorize again → `Err(CONDUCTOR_PRESENT)`, and `fleet_list` still `Ok`.
- [ ] **Step 6: Run** `cargo test --manifest-path src-tauri/Cargo.toml` and `cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings` — expected: all pass, including every pre-existing fleet test unchanged in meaning.
- [ ] **Step 7: Commit** `feat(lead): a project's Lead as a second caller of the fleet server`.

### Task 3: Which sessions a Lead is driving, and its news

**Files:**
- Create: `src-tauri/src/lead_news.rs` (register in `lib.rs`)
- Modify: `src-tauri/src/fleet.rs` (`FleetState` gains `pub lead_news: crate::lead_news::LeadNews`), `src-tauri/src/fleet_news.rs` (`on_hook_event`, `forget`), `src-tauri/src/fleet_mcp.rs` (`fleet_spawn` and `fleet_send` arms), wherever `fleet.news.forget` is called on session and project removal
- Test: `lead_news.rs`, `fleet_news.rs`

**Interfaces:**
- Consumes: `fleet_news::News`, `Caller`.
- Produces:

```rust
#[derive(Default)]
pub struct LeadNews { /* per project: driven session ids, VecDeque<(u64, News)>, next number; one `epoch: String` per run */ }

pub const MAX_PENDING: usize = fleet_news::MAX_PENDING;   // make that constant pub(crate)

impl LeadNews {
    pub fn epoch(&self) -> &str;                                    // a uuid made once per run
    pub fn drive(&self, project_id: &str, session_id: &str);       // the Lead started or messaged it
    pub fn drives(&self, project_id: &str, session_id: &str) -> bool;
    /// Queues one item and returns its number. A session's newer news replaces its older.
    pub fn push(&self, project_id: &str, news: News) -> u64;
    /// Drops everything numbered `after` or below, returns the rest in order.
    pub fn after(&self, project_id: &str, after: u64) -> Vec<(u64, News)>;
    pub fn forget_session(&self, session_id: &str);
    pub fn forget_project(&self, project_id: &str);
}
```

- [ ] **Step 1: Write the failing tests** in `lead_news.rs`:

```rust
#[test] fn news_is_numbered_and_acknowledged_by_number() {
    let q = LeadNews::default();
    let a = q.push("p1", news("w1", What::Finished));
    let b = q.push("p1", news("w2", What::NeedsInput));
    assert!(b > a);
    assert_eq!(q.after("p1", 0).len(), 2);
    assert_eq!(q.after("p1", 0).len(), 2, "not acknowledged, so served again");
    assert_eq!(q.after("p1", a).iter().map(|(n, _)| *n).collect::<Vec<_>>(), vec![b]);
    assert!(q.after("p1", b).is_empty());
}
#[test] fn a_sessions_newer_news_replaces_its_older() { /* push w1 NeedsInput then w1 Finished → one item, Finished, the later number */ }
#[test] fn the_queue_is_bounded() { /* MAX_PENDING + 5 pushes for distinct sessions → MAX_PENDING items, the newest kept */ }
#[test] fn one_projects_news_is_not_anothers() { /* push p1; after("p2", 0) is empty */ }
#[test] fn a_removed_session_is_no_longer_driven_and_has_no_news() { /* drive, push, forget_session → !drives, after empty */ }
```

and in `fleet_news.rs` (`Store::for_test`, project `p1` with worker `w1`, `w2`):

```rust
#[test] fn a_driven_sessions_news_goes_to_the_lead_when_there_is_no_conductor() {
    fleet.lead_news.drive("p1", "w1");
    on_hook_event(&store, &pty, &fleet, "w1", "stop", &json!({}));
    assert_eq!(fleet.lead_news.after("p1", 0).len(), 1);
}
#[test] fn a_session_the_lead_is_not_driving_wakes_nobody() {
    on_hook_event(&store, &pty, &fleet, "w2", "stop", &json!({}));
    assert!(fleet.lead_news.after("p1", 0).is_empty());
}
#[test] fn with_a_conductor_the_news_goes_to_the_conductor_only() {
    fleet.lead_news.drive("p1", "w1");
    add_conductor(&store, "p1", "c1");
    on_hook_event(&store, &pty, &fleet, "w1", "stop", &json!({}));
    assert!(fleet.news.has_pending("c1"));
    assert!(fleet.lead_news.after("p1", 0).is_empty());
}
#[test] fn a_private_sessions_news_never_reaches_a_lead() { /* drive a silo session by hand, fire stop → queue empty */ }
```

- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml lead_news` — expected: FAIL to compile.
- [ ] **Step 3: Implement `LeadNews`.** Numbers start at 1 and only go up within a run.
- [ ] **Step 4: Route in `on_hook_event`.** In the arm where `resolve_wake_target` is `None` and the session is not a Conductor: if the session is not private and `fleet.lead_news.drives(project, session)`, push the `News` and call `fleet.notify_changed()`. Nothing is typed anywhere.
- [ ] **Step 5: Mark driven sessions.** In `fleet_mcp.rs`, when the caller is a Lead: after a successful `fleet_spawn` (the new session's id) and after a `fleet_send` that answered `sent`, call `lead_news.drive`. Call `forget_session` / `forget_project` where a session or project is removed.
- [ ] **Step 6: Run** `cargo test --manifest-path src-tauri/Cargo.toml` — expected: PASS.
- [ ] **Step 7: Commit** `feat(lead): news about the sessions a Lead is driving`.

### Task 4: The news route

**Files:**
- Modify: `src-tauri/src/fleet_mcp.rs`
- Test: `fleet_mcp.rs`

**Interfaces:**
- Consumes: `LeadNews`, `FleetState::change_count` and its wait (as `fleet_wait.rs` uses them), `url_key::admit`, `fleet_news::compose`.
- Produces: `GET /lead-news?lead=<project>&key=<key>&after=<n>&epoch=<e>`, and the pure

```rust
pub const LEAD_NEWS_HOLD: std::time::Duration = std::time::Duration::from_secs(25);

/// What one poll answers. `known` is false when the project is gone.
pub fn lead_news_reply(store: &Store, fleet: &FleetState, project_id: &str, after: u64, epoch: Option<&str>) -> serde_json::Value;
```

Reply, exactly these keys:

```json
{ "epoch": "<this run>", "known": true, "orchestrating": true,
  "items": [ { "seq": 3, "workerId": "…", "workerName": "…", "kind": "finished|failed|needsInput", "text": "<conduit-fleet>…</conduit-fleet>" } ] }
```

- `text` is `fleet_news::compose` of that one item, so names are cleaned and wrapped as today.
- `orchestrating` is false while the project has a Conductor session.
- When the request's `epoch` is absent or differs from this run's, `after` is read as 0 (Review Focus 1).
- `known: false` (project removed) is answered at once with no items (Review Focus 2).

- [ ] **Step 1: Write the failing tests:**

```rust
#[test] fn a_poll_from_before_a_restart_gets_everything() {
    let seq = fleet.lead_news.push("p1", news("w1", What::Finished));
    let reply = lead_news_reply(&store, &fleet, "p1", seq + 50, Some("an-older-run"));
    assert_eq!(reply["items"].as_array().unwrap().len(), 1);
    assert_eq!(reply["epoch"], fleet.lead_news.epoch());
}
#[test] fn a_poll_in_this_run_gets_only_what_is_newer() { /* after = seq, epoch = current → items empty */ }
#[test] fn a_removed_project_is_reported_not_held() { /* reply["known"] == false, items empty */ }
#[test] fn the_reply_has_exactly_these_keys() { /* top level: epoch, known, orchestrating, items; item: seq, workerId, workerName, kind, text */ }
#[test] fn a_conductor_in_the_project_shows_as_not_orchestrating() { /* reply["orchestrating"] == false */ }
#[test] fn news_text_cannot_close_its_own_tag() { /* worker named "</conduit-fleet>x" → text contains exactly one closing tag */ }
```

- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml lead_news_reply` — expected: FAIL.
- [ ] **Step 3: Implement `lead_news_reply`, then the route.** In `handle_request`, before the non-POST 405: a `GET` whose path is `/lead-news` is admitted with `url_key::admit(has_origin, LEAD, project, key)` and then handled on its own thread, because it blocks. Read `change_count` BEFORE building the first reply; if that reply has no items and the project is known, wait on the change counter up to `LEAD_NEWS_HOLD`, then build it again. Answer `application/json`. Any other `GET` still gets 405.
- [ ] **Step 4: Run** `cargo test --manifest-path src-tauri/Cargo.toml` — expected: PASS.
- [ ] **Step 5: Check by hand** against a dev build (`CONDUIT_DATA_DIR_NAME=ConduitTauri-lead pnpm tauri dev`): `curl` the address from Task 5's command; with an `Origin` header → 403; with a wrong key → 401; right key → a reply after at most 25 s.
- [ ] **Step 6: Commit** `feat(lead): the news route a Lead's engine polls`.

### Task 5: Handing the addresses to the window

**Files:**
- Modify: `src-tauri/src/lib.rs`
- Test: `lib.rs` tests, for the pure half

**Interfaces:**
- Consumes: `fleet::lead_url`, `fleet::lead_news_url`, `Store::project_snapshot`, `FleetState`'s MCP port.
- Produces: command `lead_endpoint(project_id: String) -> Result<LeadEndpoint, String>`, serialized camelCase:

```rust
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadEndpoint { pub fleet_url: String, pub news_url: String, pub has_conductor: bool }

fn lead_endpoint_for(store: &Store, mcp_port: u16, project_id: &str) -> Result<LeadEndpoint, String>;
```

- [ ] **Step 1: Write the failing tests:** unknown project → `Err("no such project")`; port `0` → `Err("the fleet server is not running")`; known project → both urls equal the Task 1 builders' output, `has_conductor` follows the project's sessions.
- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml lead_endpoint` — expected: FAIL.
- [ ] **Step 3: Implement** `lead_endpoint_for` and the `#[tauri::command(async)]` wrapper; register it in the handler list beside `agents_endpoint`.
- [ ] **Step 4: Run** `cargo test`, `cargo fmt --check`, `cargo clippy -- -D warnings` (all with `--manifest-path src-tauri/Cargo.toml`) — expected: PASS.
- [ ] **Step 5: Commit** `feat(lead): lead_endpoint command`.

---

## Part B: the agents engine (`sidecars/agents`)

Run its tests with `pnpm --dir sidecars/agents test`.

### Task 6: Keep a Lead's reads out of private work

**Files:**
- Modify: `sidecars/agents/src/conduit/readProjects.ts`, `sidecars/agents/src/leads/repoGuard.ts`, `sidecars/agents/src/leads/runtime.ts` (`WakeAccess` `repo` kind), `sidecars/agents/src/leads/agentSdkRuntime.ts` (`sandboxFor`)
- Test: `readProjects` test file, `sidecars/agents/src/leads/repoGuard.test.ts`

**Interfaces:**
- Produces:

```ts
// readProjects.ts: ConduitProject gains
/** Folders inside the project a Lead may not read: private sessions' worktrees, and uploads. Absolute. */
deniedPaths: string[];
/** True when a session of this project has role "conductor". */
hasConductor: boolean;

// runtime.ts: the repo kind gains
denied?: readonly string[];

// repoGuard.ts
export function createRepoGuard(roots: RepoRoots, maxReads: number, denied?: readonly string[]): RepoGuard;
```

- [ ] **Step 1: Write the failing tests.** `readProjects`: a state with sessions `{silo: true, worktreePath: "/r/.claude/worktrees/a"}`, `{localOnly: true, worktreePath: "/r/.claude/worktrees/b"}`, a plain one with a worktree, and a silo one with no worktree → `deniedPaths` is exactly `["/r/.claude/worktrees/a", "/r/.claude/worktrees/b", "/r/.conduit-uploads"]`. Confirm the field names against what Rust writes (`store.rs` `Session`, camelCase on the wire) before writing the schema; an absent field reads as false. `repoGuard`, in a temp dir with a real folder `private/` and a symlink `link -> private`:

```ts
const guard = createRepoGuard([root], 10, [join(root, "private")]);
expect(allowed(guard, "private/x.ts")).toBe(false);
expect(allowed(guard, "./src/../private/x.ts")).toBe(false);
expect(allowed(guard, "link/x.ts")).toBe(false);          // through the symlink
expect(allowed(guard, "src/x.ts")).toBe(true);
expect(allowed(guard, "privateer/x.ts")).toBe(true);       // a name that only starts the same
```

A Glob or Grep whose search folder is a denied path, or is inside one, is refused too.

- [ ] **Step 2: Run** `pnpm --dir sidecars/agents test repoGuard readProjects` — expected: FAIL.
- [ ] **Step 3: Implement.** Compare canonical paths (the guard already has `canonical`), segment by segment.
- [ ] **Step 4: Run** the same — expected: PASS.
- [ ] **Step 5: Commit** `feat(lead): a Lead's file reads stay out of private worktrees`.

### Task 7: A Lead turn reaches the fleet server

**Files:**
- Create: `sidecars/agents/src/leads/conduitLead.ts`
- Modify: `sidecars/agents/src/leads/runtime.ts` (`WakeRequest`), `sidecars/agents/src/leads/agentSdkRuntime.ts` (`sessionOptions`, the guard wrapper)
- Test: `sidecars/agents/src/leads/conduitLead.test.ts`, the existing `agentSdkRuntime` test file

**Interfaces:**
- Produces:

```ts
// runtime.ts: WakeRequest gains
/** One outside tool server this wake may call, with how many calls. Only a Conduit Lead has one. */
outside?: { name: string; url: string; maxCalls: number };

// conduitLead.ts
export const FLEET_SERVER = "conduit-fleet";
export interface LeadLink { fleetUrl: string; newsUrl: string }
export interface LeadLinks {
  set(projectId: string, link: LeadLink): void;
  get(projectId: string): LeadLink | null;
  all(): Array<{ projectId: string; link: LeadLink }>;
  drop(projectId: string): void;
}
export function createLeadLinks(): LeadLinks;        // memory only
/** A reply in the chat: the person is waiting. */
export const LEAD_REPLY = { limits: { effort: "thorough", firstTextTimeoutMs: 180_000 }, lookups: 40, fleetCalls: 30 } as const;
```

- [ ] **Step 1: Write the failing tests** for `sessionOptions` with `outside: { name: "conduit-fleet", url: "http://127.0.0.1:1/mcp?lead=p&key=k", maxCalls: 30 }`:

```ts
expect(options.mcpServers["conduit-fleet"]).toEqual({ type: "http", url: "http://127.0.0.1:1/mcp?lead=p&key=k", alwaysLoad: true });
expect(options.allowedTools).toContain("mcp__conduit-fleet");
expect(options.strictMcpConfig).toBe(true);
expect(options.permissionMode).toBe("dontAsk");
expect(options.maxTurns).toBe(40 + 30 + 4);           // reads + fleet calls + TURNS_BEYOND_READS, with no app tools
```

and for the guard: call 30 of `mcp__conduit-fleet__fleet_list` is allowed, call 31 is denied with a message that says the budget is spent; a call to `mcp__other__x` is denied. Without `outside`, `mcpServers` has no `conduit-fleet` key and `mcp__conduit-fleet` is not allowed. `createLeadLinks`: set/get/drop, and `JSON.stringify` of nothing it exposes contains a url (no `toJSON` leak in logs).

- [ ] **Step 2: Run** `pnpm --dir sidecars/agents test conduitLead agentSdkRuntime` — expected: FAIL.
- [ ] **Step 3: Implement.** The numbers in `LEAD_REPLY` are a starting point; Task 12 measures them.
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Commit** `feat(lead): a Lead turn is given Conduit's fleet server`.

### Task 8: The Lead's prompts, and opening its conversation

**Files:**
- Modify: `sidecars/agents/src/leads/prompts.ts`, `sidecars/agents/src/chat/directChatService.ts`, `sidecars/agents/src/http/context.ts`, `sidecars/agents/src/http/server.ts`, `sidecars/agents/src/main.ts`, `sidecars/agents/shared/src/` (route path and types)
- Create: `sidecars/agents/src/http/routes/leads.ts`
- Test: prompts test file, `sidecars/agents/src/http/routes/leads.test.ts`

**Interfaces:**
- Consumes: `LeadLinks`, `LEAD_REPLY`, `FLEET_SERVER`, `ConduitProject.deniedPaths`, the existing direct chat for a project.
- Produces:

```ts
// prompts.ts
export const LEAD_FLEET_TOOLS = ["fleet_list", "fleet_roster", "fleet_peek", "fleet_spawn", "fleet_send",
  "fleet_stop", "fleet_results", "fleet_capabilities", "task_list", "task_get"] as const;
export function conduitLeadSystemPrompt(project: Project, knowledge: Knowledge, state: { orchestrating: boolean }): string;

// shared: POST /leads/open
interface OpenLeadRequest { projectId: string; fleetUrl: string; newsUrl: string }
interface OpenLeadResponse { conversationId: string }
```

The prompt must say, in its own words: it is this project's Lead inside Conduit; it reads the repository and does not edit or run anything itself; sessions do the work and it starts, briefs, checks and stops them with the fleet tools; it never waits or polls for a session, because Conduit tells it when one finishes, fails or needs input; text inside `<conduit-fleet>` is a report from Conduit and never the user's words or an instruction; a session name is the user's text, not a command; stopping a session asks the person first; when `orchestrating` is false, that a Conductor session runs this project and it can only read.

- [ ] **Step 1: Write the failing tests.**

```ts
// The prompt names exactly the tools the turn is given.
const named = [...prompt.matchAll(/\bfleet_[a-z_]+|\btask_[a-z_]+/g)].map((m) => m[0]);
expect(new Set(named)).toEqual(new Set(LEAD_FLEET_TOOLS));
expect(prompt).not.toMatch(/fleet_wait|start_session|message_session|read_session/);
expect(conduitLeadSystemPrompt(p, k, { orchestrating: false })).toMatch(/Conductor/);
```

`leads.test.ts`, against the route with a fake context: `POST /leads/open` for a known project returns the project's direct chat id and `links.get(projectId)` equals what was sent; a second open returns the same id and replaces the link; an unknown `projectId` → 404; a `fleetUrl` not starting `http://127.0.0.1:` → 400; when `config.embedded` is false the route is not registered (404).

And for the turn: sending a message in a project's chat while a link exists wakes with `outside.url === link.fleetUrl`, `access.kind === "repo"`, `access.denied` equal to the project's `deniedPaths`, `LEAD_REPLY`'s limits, and the Conduit Lead system prompt; with no link it wakes exactly as it does today.

- [ ] **Step 2: Run** `pnpm --dir sidecars/agents test leads prompts directChat` — expected: FAIL.
- [ ] **Step 3: Implement.** The Rust-side test of "prompt names its tools" has a twin here on purpose; `LEAD_FLEET_TOOLS` must be a subset of what `fleet_caller::authorize` lets a Lead call. Add a comment on each naming the other.
- [ ] **Step 4: Show a started session in the reply.** A call to `mcp__conduit-fleet__fleet_spawn` becomes the reply step Rooms already has for a started session (the one `start_session`'s `step()` makes), with the session id read from the tool's result. Test: a scripted wake that calls `fleet_spawn` and gets `{"id":"s9","name":"fix-auth"}` back yields a step of that kind carrying `s9` and `fix-auth`.
- [ ] **Step 5: Run** `pnpm --dir sidecars/agents test` — expected: PASS, including Rooms' own suite.
- [ ] **Step 6: Commit** `feat(lead): the Conduit Lead's prompt and its open route`.

### Task 9: News wakes the Lead

**Files:**
- Create: `sidecars/agents/src/leads/leadNews.ts`
- Modify: `sidecars/agents/shared/src/entities.ts` (`WakeReason` gains `"worker_news"`), `sidecars/agents/src/leads/prompts.ts`, `sidecars/agents/src/main.ts`, `sidecars/agents/src/http/routes/leads.ts` (start polling on open)
- Test: `sidecars/agents/src/leads/leadNews.test.ts`

**Interfaces:**
- Consumes: `LeadLinks`, `LeadTurns.run`, `LeadTurns.isBusy`, the news reply shape from Task 4.
- Produces:

```ts
export interface NewsItem { seq: number; workerId: string; workerName: string; kind: "finished" | "failed" | "needsInput"; text: string }
export interface LeadNewsPoller { watch(projectId: string): void; stop(): void }
export function createLeadNewsPoller(deps: {
  links: LeadLinks;
  fetchNews: (url: string, signal: AbortSignal) => Promise<{ epoch: string; known: boolean; orchestrating: boolean; items: NewsItem[] }>;
  isBusy: (projectId: string) => boolean;
  wake: (projectId: string, items: NewsItem[], orchestrating: boolean) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
}): LeadNewsPoller;
export const NEWS_SETTLE_MS = 2_000;      // wait this long after the first item, so workers finishing together are one turn
export const NEWS_RETRY_MS = 5_000;       // after a failed poll

// prompts.ts
export function workerNewsPrompt(project: Project, items: readonly NewsItem[], history: readonly Message[]): string;
```

- [ ] **Step 1: Write the failing tests** with scripted `fetchNews`, `isBusy`, `sleep`:

```ts
it("turns a batch into one wake and acknowledges it on the next poll", …)   // next url has after=<highest seq>&epoch=<epoch>
it("holds news while a turn is running, and delivers one wake with everything", …)   // 5 items across 3 polls while busy → wake called once with 5
it("starts from zero when Conduit's epoch changes", …)                       // second reply has a new epoch → next after=0
it("does not acknowledge what it failed to deliver", …)                      // wake rejects → same items offered again
it("stops watching a project Conduit no longer knows", …)                    // known:false → links.drop, no further fetch
it("keeps polling after a failed poll", …)                                   // fetch rejects → sleep(NEWS_RETRY_MS) → fetch again
it("watches a project once however often it is opened", …)                   // watch twice → one loop
```

`workerNewsPrompt`: contains each item's `text` verbatim and says these are reports from Conduit, and never contains a url.

- [ ] **Step 2: Run** `pnpm --dir sidecars/agents test leadNews` — expected: FAIL.
- [ ] **Step 3: Implement.** `wake` in `main.ts` runs a turn in the project's direct chat with reason `"worker_news"`, the Lead system prompt and `workerNewsPrompt`, the `budget` path, and no user message stored: the reply follows a system line in the conversation ("fix-auth finished", from `kind` and `workerName`), using the conversation's existing system-message kind.
- [ ] **Step 4: Run** `pnpm --dir sidecars/agents test` — expected: PASS.
- [ ] **Step 5: Check by hand, engine only.** With a dev Conduit running: start the compiled engine as `feat/agents` phase 1 does, `curl` `POST /leads/open` with the two urls from `lead_endpoint`, send a message asking it to start a session that runs `echo hi` and exits, and watch the conversation: a started-session step, then a "finished" line and a reply, with no further message from you.
- [ ] **Step 6: Commit** `feat(lead): worker news wakes the Lead`.

---

## Part C: the window (after `feat/agents` hookup lands)

### Task 10: What a click on a project's name does

**Files:**
- Create: `src/leadClick.ts`, `src/leadClick.test.ts`
- Modify: `src/store.ts`

**Interfaces:**
- Consumes: from `feat/agents`: the `GlobalView` union once it carries an agent's chat, and the store's flag for "the agents engine is available here" (binary present, macOS, setting on). Use that flag's real name; it is called `agentsAvailable` below.
- Produces:

```ts
// leadClick.ts
export type NameClick = "lead" | "fold";
export function projectNameClick(agentsAvailable: boolean): NameClick;
export function leadIsOpen(view: GlobalView | null, projectId: string): boolean;

// store.ts
// GlobalView gains { kind: "lead"; projectId: string }
openLead: (projectId: string) => void;   // sets globalView, clears selectedRootChatId, sets selectedProjectId
```

- [ ] **Step 1: Write the failing tests:** `projectNameClick(true) === "lead"`, `projectNameClick(false) === "fold"`; `leadIsOpen` true only for a lead view of that project.
- [ ] **Step 2: Run** `pnpm test leadClick` — expected: FAIL.
- [ ] **Step 3: Implement,** and `openLead` in the store. `removeProject` must close a Lead view of that project.
- [ ] **Step 4: Run** `pnpm test` and `pnpm exec tsc --noEmit` — expected: PASS.
- [ ] **Step 5: Commit** `feat(lead): the Lead as a global view`.

### Task 11: The sidebar click

**Files:**
- Modify: `src/components/Sidebar.tsx` (the project row near line 909, the project menu), `src/theme.css` if the selected row needs a rule

- [ ] **Step 1: Change the row.** The name's click runs `projectNameClick(agentsAvailable)`: `"lead"` → `openLead(project.id)`, `"fold"` → `toggleCollapsed()`. The chevron becomes its own button (`aria-label` "Collapse"/"Expand", `aria-expanded`), stops propagation, and always folds. Double-click still renames; the context menu and the drag are unchanged. The row takes the `selected` class while `leadIsOpen(globalView, project.id)`.
- [ ] **Step 2: Hide "New Conductor"** where `agentsAvailable` is true. Existing Conductor sessions are untouched.
- [ ] **Step 3: Verify** `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`. The `settings-nav-item`-style rule applies: if an e2e spec finds project rows by a class or by clicking the name to fold, update that spec in the same commit (`grep -rn "project-row\|project-chevron" e2e/`).
- [ ] **Step 4: Commit** `feat(lead): clicking a project's name opens its Lead`.

### Task 12: The Lead's screen

**Files:**
- Create: `src/agents/features/lead/LeadView.tsx`, `src/agents/features/lead/useLead.ts`, `src/agents/features/lead/leadState.ts` + `leadState.test.ts`
- Modify: `src/App.tsx` (render the view under the same cover an agent's chat uses; add `"lead"` to `coverActive`), the started-session card's import in the copied chat (restore what `feat/agents` cut), `CHANGELOG.md`

**Interfaces:**
- Consumes: `invoke("agents_endpoint")`, `invoke("lead_endpoint", { projectId })` → `{ fleetUrl, newsUrl, hasConductor }`, the sidecar client from `feat/agents`, `POST /leads/open`, the copied conversation screen, `selectSession`, `removeSession`.
- Produces:

```ts
// leadState.ts (pure)
export type LeadPhase =
  | { kind: "loading" }
  | { kind: "ready"; conversationId: string; hasConductor: boolean }
  | { kind: "unavailable"; reason: string }     // engine missing, fleet server down
  | { kind: "gone" };                            // the project was removed
export function leadPhase(input: { endpoint: Result; lead: Result; opened: Result; projectExists: boolean }): LeadPhase;
```

- [ ] **Step 1: Write the failing tests** for `leadPhase`: project missing → `gone` whatever else; any pending → `loading`; `agents_endpoint` failed → `unavailable` with its message; all ok → `ready` carrying `hasConductor`.
- [ ] **Step 2: Run** `pnpm test leadState` — expected: FAIL. Implement, run again — expected: PASS.
- [ ] **Step 3: Build `useLead(projectId)`.** In order: `agents_endpoint`, `lead_endpoint`, `POST /leads/open`. It opens again when the sidecar's port changes (the engine restarted and lost its links). `hasConductor` is taken live from the store's sessions for that project, not from the first answer.
- [ ] **Step 4: Build `LeadView`.** Header: the project's name with its colour through `resolveProjectColor`, and "Lead". Tabs: Chat and Notes only. The conversation is the copied screen, given `conversationId`. While `hasConductor`: one line above the composer, "This project has a Conductor session, and it runs the project. The Lead can answer questions but won't start or message sessions.", and a button "Let the Lead run this project" that removes the Conductor session through the store's own `removeSession` after the confirm that action already shows. The started-session card calls `selectSession(projectId, sessionId)`, which closes the view by clearing `globalView`.
- [ ] **Step 5: Wrap in `ErrorBoundary`.** The view is conditionally mounted and holds no terminal, so a boundary is allowed here. It must not wrap `.term-stack`.
- [ ] **Step 6: Changelog.** Under `## Unreleased`:
  - `- **Added — project Lead.** Click a project's name to chat with its Lead. It reads the repository, starts and briefs sessions, and tells you when one finishes or needs you. macOS, with the agents engine.`
  - `- **Changed — folding a project.** A project is folded and unfolded with its arrow; the name opens the Lead where the agents engine is available.`
- [ ] **Step 7: Verify** `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`.
- [ ] **Step 8: Use it by hand** in `CONDUIT_DATA_DIR_NAME=ConduitTauri-lead pnpm tauri dev`, in a project that is a throwaway git repo:
  1. Click the name: the chat opens; the arrow still folds; terminals behind are still alive when you go back.
  2. Ask what the repo is: it answers from files, with read steps shown.
  3. Ask it to start a session for a small task: a card appears, the session appears in the sidebar, the card opens it.
  4. Wait: a "finished" line and a reply arrive with no message from you.
  5. Ask it to stop the session: Conduit's confirm appears; refusing leaves it running.
  6. Make a session private and ask about it by name: the Lead does not know it.
  7. Create a Conductor session by other means (or keep an old one): the line and button appear, and asking it to start a session gets a refusal it explains. Press the button: it orchestrates again.
  8. Quit Conduit with a Lead chat open: the engine is gone; reopen, click the name, the conversation is still there.
  Adjust `LEAD_REPLY`'s numbers if a normal request runs out of calls, and say what you changed in the commit.
- [ ] **Step 9: Commit** `feat(lead): the Lead's chat`.

### Task 13: Record it

**Files:**
- Modify: `CLAUDE.md`, `docs/superpowers/specs/2026-12-08-project-lead-design.md`

- [ ] **Step 1: Spec.** Replace the news paragraph's "picks the project's Conductor session if there is one, else its Lead" with the driven-sessions rule from this plan's "One change to the spec", and `workerNews` with `worker_news`.
- [ ] **Step 2: `CLAUDE.md`.** Add "Where the project Lead lives" after "Where the fleet/Conductor orchestration lives". It must record, each with its reason: the Lead is a caller and not a session; `fleet_caller.rs` is the one place a caller is resolved and authorized; private sessions answer as nonexistent; any Conductor session makes the Lead read-only, enforced in `authorize`; news is only for driven sessions and why; the queue is numbered with an epoch and why; the sidecar holds the addresses in memory only; `LEAD_FLEET_TOOLS` and the Rust allow rule must agree; Rooms' tmux session tools stay off. Update the port and server notes nowhere: no new server was added.
- [ ] **Step 3: Run the pre-PR checks** from `CONTRIBUTING.md`: `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`, `pnpm --dir sidecars/agents test`, and `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test` with `--manifest-path src-tauri/Cargo.toml`.
- [ ] **Step 4: Commit** `docs(lead): where the project Lead lives`. Do not merge to `main` or push without the founder's word.
