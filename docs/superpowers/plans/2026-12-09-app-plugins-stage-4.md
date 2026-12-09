# App Plugins Stage 4 (Agent Contributions) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A full-access plugin can give the coding agents in Conduit's sessions skills, MCP servers and tools of its own.

**Architecture:** Skills and MCP servers are declared in the manifest and delivered when a session starts, through the same two seams Conduit already uses for its own (`--plugin-dir` and the merged session MCP config). Skill files join the approval hash, and what a session receives is a snapshot taken at approval, so an edit after approval reaches no agent until the person approves again. Tools are JavaScript handlers the plugin registers at runtime; a new in-app MCP server lists them and forwards each call to the main window, which answers.

**Tech Stack:** Rust (Tauri v2, `tiny_http`, `sha2`), TypeScript, vitest, WebdriverIO.

**Spec:** `docs/superpowers/specs/2026-12-09-app-plugins-design.md`, section "Agent contributions (stage 4)". Builds on stages 1-3.

## Global Constraints

- Worktree `.claude/worktrees/plugins`, branch `feat/plugins-agents` (stacked on `feat/plugins-native`). Never commit to `main`.
- Commits are Conventional Commits scoped `plugins`. No `Co-Authored-By` or any AI trailer.
- Do not touch the three version files. Changelog bullets go under `## Unreleased` only.
- Memory constrained machine: ONE heavy command at a time; cargo as `export PATH="$HOME/.cargo/bin:$PATH"; CARGO_BUILD_JOBS=4 cargo ...` after `pgrep -fl "cargo |rustc"`; never `pnpm tauri dev`, `tauri build`, `pnpm build:e2e`, `pnpm test:e2e` inside a task.
- No new crate dependency.
- A command that can wait is an `async fn` using `tauri::async_runtime::spawn_blocking` (a sync fn under `#[tauri::command(async)]` runs on a Tokio worker).
- Rust must compile on macOS, Windows and Linux under clippy `-D warnings`; only macOS is compiled locally. No `#[cfg]` block is expected in this stage; if one is needed, give it both arms.
- New manifest and record fields are `#[serde(default)]` and, on the record, skipped when empty, so an older build still reads `state.json`.
- **Only an approved, enabled app plugin contributes.** Nothing from a plugin reaches an agent unless `plugin_app::may_run` passes for it at the moment a session starts or a tool is called. Never in a no-plugins launch.
- **Private sessions** (`silo || local_only`) receive no plugin MCP servers and cannot call plugin tools; a refused tool call answers exactly as an unknown tool does. They do receive skills (static text Conduit copied at approval).
- **What a session reads is the approved snapshot**, never the live plugin folder. The live folder is never passed as `--plugin-dir`.
- A plugin's MCP servers are not added to a session that has its own MCP allowlist (`--strict-mcp-config`): that list is the person's "only these".
- The plugin-tools server is never added to `--allowedTools`: the agent's own permission prompt for an MCP tool is one of the guards.
- Limits (exact): 32 skills per plugin, each `SKILL.md` at most 256 KiB; 8 MCP servers per plugin; 32 tools per plugin; a tool name matches `^[a-z][a-z0-9_]{0,47}$`; a tool description at most 2 KiB; a tool's input schema at most 16 KiB of JSON; a call's arguments at most 256 KiB; a result at most 256 KiB of text; a call waits at most 120 s.
- Port range for the plugin-tools server: `8580..=8600`; `local_ports::CONDUIT_RESERVED` grows to `8423..=8600`.
- Nothing logs tool arguments, tool results, skill text or MCP server env values.
- Frontend: never write the store fields `selectedProjectId`, `selectedRootChatId`, `globalView`, `canvasOpen`, `centerMode`; `plugin.ts`, `native.ts` and their imports stay free of the store and `@tauri-apps/*`.

## Review Focus

1. A skill file is edited after approval (by a person or an agent): the plugin stops and asks again, and until then sessions still receive the old approved text, never the edited one. Pinned in Task 1.
2. A plugin is turned off, or loses its approval, while sessions are running: new sessions get none of its skills or servers; a tool call to it answers "no such tool". Pinned in Tasks 2 and 3.
3. A private session, a session id that does not exist, a wrong or missing key, a request with `Origin`: the tools server refuses before reading the body or listing anything. Pinned in Task 3.
4. A tool handler throws, never answers, returns something that is not text, or the main window is closed: the agent gets a plain error within the time limit and the server stays up. Pinned in Tasks 3 and 4.
5. A manifest declares an MCP server whose name, command or environment could collide with or shadow Conduit's own servers (`conduit-app`, `conduit-fleet`, …): the delivered name is namespaced and cannot collide. Pinned in Task 2.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src-tauri/src/plugins.rs` (modify) | `contributes.skills` / `contributes.mcpServers` in the manifest, validation, skill files in the content hash |
| `src-tauri/src/plugin_agent.rs` (create) | The approved snapshot, what each session receives (plugin dirs, MCP blocks) |
| `src-tauri/src/plugin_mcp.rs` (create) | The plugin-tools MCP server: registry, auth, list, call round trip |
| `src-tauri/src/plugin_app.rs`, `lib.rs`, `local_ports.rs` (modify) | Snapshot at approval, delivery at session spawn, server start, port range, commands |
| `src/plugins/app/tools.ts` (create) | Pure: tool validation, the call runner |
| `src/plugins/app/plugin.ts`, `api.ts`, `host.ts`, `conduit.d.ts`, `src/plugins/index.ts` (modify) | `addTool`, mirroring to Rust, answering calls |
| `src/components/AppPluginConsentDialog.tsx`, `PluginsPanel.tsx` (modify) | Say what a plugin gives agents before approval |
| `examples/plugins/hello-agents/` (create) | Example and fixture |
| `src-tauri/resources/conduit-plugin/skills/conduit-plugins/SKILL.md`, `src/plugins/app/skill.test.ts` (modify) | Manual |
| `src-tauri/tests/plugin_tools.rs` (create) | The server driven over a real socket |
| `e2e/plugin-agents.e2e.ts` (create) | End-to-end spec |

---

### Task 1: Manifest, hash and snapshot

**Files:**
- Modify: `src-tauri/src/plugins.rs`, `src-tauri/src/plugin_app.rs`, `src-tauri/src/lib.rs`
- Create: `src-tauri/src/plugin_agent.rs`

**Interfaces:**
- Produces (`plugins.rs`):

```rust
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct McpServerContribution {
    #[serde(default)] pub command: String,                 // stdio server: program
    #[serde(default)] pub args: Vec<String>,
    #[serde(default)] pub env: std::collections::BTreeMap<String, String>,
    #[serde(default)] pub url: String,                     // http server: url (then command is empty)
}
// Contributes gains: #[serde(default)] skills: Vec<String>  (folder names under `skills/`)
//                    #[serde(default)] mcp_servers: BTreeMap<String, McpServerContribution>   (JSON key `mcpServers`)
pub const MAX_SKILLS: usize = 32;
pub const MAX_SKILL_BYTES: u64 = 256 * 1024;
pub const MAX_MCP_SERVERS: usize = 8;
pub fn is_skill_name(s: &str) -> bool;        // ^[a-z0-9][a-z0-9-]{0,63}$
pub fn is_mcp_server_name(s: &str) -> bool;   // ^[a-z0-9][a-z0-9-]{0,31}$
/// The skill files the manifest declares, in manifest order: (name, bytes of `skills/<name>/SKILL.md`).
pub fn read_skills(dir: &Path, m: &PluginManifest) -> Result<Vec<(String, Vec<u8>)>, String>;
pub fn content_hash_v2(manifest: &[u8], main: &[u8], styles: &[u8], skills: &[(String, Vec<u8>)]) -> String;
```

- `Bundle` gains `pub skills: Vec<(String, Vec<u8>)>`. `read_bundle` reads them and its `hash` is `content_hash(...)` (unchanged, byte for byte) when the manifest declares no skills, and `content_hash_v2(...)` when it does. `content_hash_v2` hashes the three v1 parts exactly as v1 does, then the ASCII bytes `skills-v2`, then for each skill its name and its bytes, each length-prefixed (8 bytes LE).
- Validation (`validate_manifest`, app runtime only; a worker manifest declaring either is the problem `only a full-access plugin can contribute skills or MCP servers`): at most `MAX_SKILLS` names, each `is_skill_name`, no duplicates; at most `MAX_MCP_SERVERS` servers, each name `is_mcp_server_name`; each server has exactly one of a non-empty `command` or a `url` starting `http://` or `https://`; an env key is non-empty with no `=` or NUL.
- `read_skills`: `skills/<name>/SKILL.md` must be a regular file (not a symlink, checked with `symlink_metadata`) of at most `MAX_SKILL_BYTES`; a missing or oversized file is an error naming the skill, which `read_descriptor` turns into a manifest problem.
- Produces (`plugin_agent.rs`):

```rust
/// `<dataDir>/plugin-agent/<id>/`: a generated Claude plugin holding the approved skills.
pub fn snapshot_dir(id: &str) -> PathBuf;
/// Writes `.claude-plugin/plugin.json` ({"name": "conduit-plugin-<id>", "version": <manifest version>, "description": ...})
/// and `skills/<name>/SKILL.md` for each approved skill into a fresh sibling directory, then swaps it into place.
/// With no skills the snapshot directory is removed.
pub fn write_snapshot(id: &str, m: &PluginManifest, skills: &[(String, Vec<u8>)]) -> Result<(), String>;
pub fn remove_snapshot(id: &str);
```

- `approve_app_plugin` writes the snapshot from the bundle it just approved (the same bytes it hashed). `remove_plugin` removes it. In developer mode `read_app_plugin` rewrites the snapshot from the bundle it returns.

- [ ] **Step 1: Write the failing tests** (`plugins.rs` and `plugin_agent.rs`; temp dirs as elsewhere in this crate)

```rust
#[test] fn no_skills_keeps_the_v1_hash() { /* a manifest with no skills: read_bundle(dir).hash == content_hash(manifest, main, styles) */ }
#[test] fn skills_change_the_hash_and_an_edit_moves_it() { /* declare "notes"; hash != v1; rewrite skills/notes/SKILL.md -> hash differs again */ }
#[test] fn v2_is_not_confusable_with_v1() { /* content_hash_v2(m, main, styles, &[]) != content_hash(m, main, styles) */ }
#[test] fn skill_order_and_names_matter() { /* [("a",x),("b",y)] vs [("b",y),("a",x)] vs [("a",y),("b",x)] all differ */ }
#[test] fn validation_cases() { /* 33 skills; a name "Notes"; a duplicate; 9 servers; a server with both command and url; neither; url "file:///x"; env key "A=B"; a worker manifest with skills -> each a problem; a clean app manifest with one skill and one server -> no problems */ }
#[test] fn a_missing_oversized_or_symlinked_skill_is_refused() { /* three cases, error names the skill */ }
#[test] fn snapshot_holds_exactly_the_approved_skills() { /* write_snapshot with two skills -> plugin.json parses with name "conduit-plugin-hello"; both SKILL.md equal the bytes given; nothing else in the tree */ }
#[test] fn a_new_snapshot_replaces_the_old_one_whole() { /* first with skills a,b; then only a -> skills/b is gone */ }
#[test] fn no_skills_removes_the_snapshot() { /* write then write with [] -> snapshot_dir does not exist */ }
```

Give `write_snapshot` and `snapshot_dir` inner forms taking the base directory so tests do not touch the real data dir.

- [ ] **Step 2: Run to see them fail** — `CARGO_BUILD_JOBS=4 cargo test --manifest-path src-tauri/Cargo.toml --lib plugin` → compile errors.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the filter, `cargo fmt`, clippy `--all-targets -D warnings` → clean.
- [ ] **Step 5: Commit** — `feat(plugins): a plugin can declare skills and MCP servers; skills join the approval`

---

### Task 2: What a session receives

**Files:**
- Modify: `src-tauri/src/plugin_agent.rs`, `src-tauri/src/lib.rs` (`pty_spawn`, where `extra_plugin_dirs` and the machines/app/docs MCP blocks are built)

**Interfaces:**
- Consumes: Task 1; `plugin_app::may_run`, `plugin_app::safe_mode`, `plugins::read_bundle`, `agent::add_mcp_block`, `bridge_view::session_is_private` (or the `silo || local_only` test `pty_spawn` already has in hand).
- Produces (`plugin_agent.rs`, pure where marked):

```rust
/// One approved, enabled app plugin as a session sees it.
pub struct Contributor { pub id: String, pub has_skills: bool, pub servers: BTreeMap<String, McpServerContribution> }
/// Every plugin that passes `may_run` right now (none in a no-plugins launch). Reads the plugins folder.
pub fn contributors(store: &Store) -> Vec<Contributor>;
/// PURE. The snapshot directories to pass as extra `--plugin-dir`s: one per contributor with skills whose snapshot exists.
pub fn plugin_dirs(contributors: &[Contributor], exists: impl Fn(&Path) -> bool, base: &Path) -> Vec<PathBuf>;
/// PURE. `plugin-<id with . as _>_<name>`.
pub fn server_key(plugin_id: &str, name: &str) -> String;
/// PURE. The `{"mcpServers": {...}}` block for a session, or None when there is nothing to add.
pub fn mcp_block(contributors: &[Contributor], private: bool, strict: bool) -> Option<String>;
```

Rules: `mcp_block` is `None` for a private session and for a strict one; a stdio server becomes `{"command", "args", "env"}`, an http server `{"type": "http", "url"}`; keys are `server_key` so they can never equal `conduit-app`, `conduit-fleet`, `conduit-root`, `conduit-machines`, `conduit-docs` or another plugin's. In `pty_spawn`, for a real (non-shell) Claude session: push `plugin_dirs` onto `extra_plugin_dirs`, and merge `mcp_block` into the session's MCP config with `agent::add_mcp_block` exactly as the app-control block is merged (without making the config strict). For Command Code the block goes into the worktree `.mcp.json` only on the same path the app-control block uses. Other agents get nothing.

- [ ] **Step 1: Write the failing tests**

```rust
#[test] fn server_keys_are_namespaced() { assert_eq!(server_key("linear", "api"), "plugin-linear_api"); }
#[test] fn private_and_strict_sessions_get_no_servers() { /* Some for (false,false); None for (true,false) and (false,true) */ }
#[test] fn the_block_has_both_shapes_and_no_empty_fields() { /* stdio and http server; parse the JSON; compare exactly */ }
#[test] fn no_servers_is_none() { /* contributors with skills only */ }
#[test] fn only_contributors_with_a_snapshot_give_a_dir() { /* two with skills, one snapshot missing -> one dir */ }
#[test] fn a_disabled_edited_or_worker_plugin_is_not_a_contributor() { /* build three plugin folders + records in a temp data dir; contributors_in(dir, records, safe_mode=false) lists only the approved one; safe_mode=true lists none */ }
```

`contributors` gets an inner `contributors_in(plugins_dir, records, safe_mode)` for the last test.

- [ ] **Step 2: Run to see them fail**, **Step 3: implement and wire `pty_spawn`**, **Step 4:** the `plugin` test filter, fmt, clippy → clean.
- [ ] **Step 5: Commit** — `feat(plugins): sessions receive approved plugins' skills and MCP servers`

---

### Task 3: The plugin-tools server

**Files:**
- Create: `src-tauri/src/plugin_mcp.rs`, `src-tauri/tests/plugin_tools.rs`
- Modify: `src-tauri/src/lib.rs` (module, managed state, `start`, command registration, the MCP block at `pty_spawn`), `src-tauri/src/local_ports.rs` (`CONDUIT_RESERVED`), `src-tauri/src/url_key.rs` only if a scope constant belongs there

**Interfaces:**
- Consumes: `url_key::admit`, `fleet_mcp::result_envelope` / `error_envelope` (or the same shapes), the caller rule `app_control::caller_for` uses for private sessions, `plugin_agent::contributors`.
- Produces:

```rust
pub const SERVER_NAME: &str = "conduit-plugins";
pub const PORTS: RangeInclusive<u16> = 8580..=8600;
pub const KEY_SCOPE: &str = "plugins";
pub const MAX_TOOLS_PER_PLUGIN: usize = 32;
pub const MAX_ARG_BYTES: usize = 256 * 1024;
pub const MAX_RESULT_BYTES: usize = 256 * 1024;
pub const CALL_SECS: u64 = 120;
pub const EVENT: &str = "plugin-tool-call";

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)] #[serde(rename_all = "camelCase")]
pub struct ToolSpec { pub name: String, pub description: String, pub input_schema: serde_json::Value }
pub fn valid_tool(t: &ToolSpec) -> Result<(), String>;                 // the name, description and schema limits
pub fn wire_name(plugin_id: &str, tool: &str) -> String;                // "<plugin id with . and - as _>__<tool>"

pub struct Tools { /* plugin id -> tools; pending calls */ }
impl Tools {
    pub fn new() -> Self;
    pub fn set(&self, plugin: &str, tools: Vec<ToolSpec>) -> Result<(), String>;   // replaces that plugin's list
    pub fn clear(&self, plugin: &str);
    pub fn listed(&self, allowed: &[String]) -> Vec<serde_json::Value>;             // MCP tool objects, only for plugins in `allowed`
    /// Registers a pending call and returns (call id, receiver). None when no such tool or its plugin is not allowed.
    pub fn begin(&self, wire: &str, allowed: &[String]) -> Option<(String, String /*plugin*/, String /*tool*/, mpsc::Receiver<Result<String, String>>)>;
    pub fn finish(&self, call_id: &str, outcome: Result<String, String>) -> bool;   // false when unknown or already answered
}
/// The handler takes a sink, not an AppHandle, so `tests/plugin_tools.rs` can drive it over a real socket.
pub struct Ctx { pub tools: Arc<Tools>, pub allowed: Arc<dyn Fn() -> Vec<String> + Send + Sync>, pub is_caller: Arc<dyn Fn(&str) -> bool + Send + Sync>, pub emit: Arc<dyn Fn(serde_json::Value) + Send + Sync> }
pub fn start(ctx: Ctx);
pub fn port() -> u16;
pub fn mcp_config_json(session_id: &str) -> Option<String>;
```

Commands: `plugin_tools_set(id, tools: Vec<ToolSpec>)` (gated with `plugin_native::gate`; refuses a list over the limit or any invalid tool); `plugin_tools_clear(id)` (ungated, validates the id: a stopped plugin must be able to withdraw its tools); `plugin_tool_result(callId, ok: bool, text: String)`.

Rules:
- Request handling mirrors `app_mcp.rs`: non-POST is 405; `url_key::admit(has_origin, KEY_SCOPE, session, key)` runs before the body is read; body capped at 1 MiB; `initialize`, `tools/list`, `tools/call`, `notifications/*`.
- `allowed()` is the ids of plugins that pass `may_run` now (`plugin_agent::contributors`); `is_caller(session)` is false for an unknown or private session.
- `tools/list` for a non-caller is an empty list. `tools/call` for a non-caller, an unknown tool, or a tool whose plugin is not allowed answers the SAME error result: `No such tool.` (a test compares them).
- A call: arguments serialised; over `MAX_ARG_BYTES` is the error result `The arguments are too large.`; `emit({ "callId", "plugin", "tool", "args", "session" })`; wait `CALL_SECS`; a timeout is `The plugin did not answer in time.`; an `Err` from the plugin is an error result with that text; an `Ok` text is the result, truncated to `MAX_RESULT_BYTES` on a UTF-8 boundary with `\n[truncated]` appended.
- Each request is handled on its own thread (a call blocks up to 120 s).
- In `lib.rs` the emit sends the event to the MAIN window only; the server's block is merged into a session's MCP config for a non-private real Claude session (and Command Code worktree) whenever `allowed()` is non-empty at spawn, like the app-control block.
- The tool text in `tools/list` is the plugin's own description prefixed with `[<plugin name or id>] `.

- [ ] **Step 1: Write the failing tests** — unit tests in `plugin_mcp.rs` for `valid_tool` (each limit), `wire_name` (`"my.plug-in"`, `"say_hi"` → `"my_plug_in__say_hi"`), `Tools::set` replacing, `listed` filtered by `allowed`, `begin`/`finish` (a second `finish` is false), truncation on a boundary. Integration tests in `tests/plugin_tools.rs` (one at a time, as `tests/cli_jobs.rs`): start the handler on an ephemeral port with a sink; a missing key is 401 and a request with `Origin` is 403, both before the body is read; `tools/list` shows only allowed plugins' tools; a call whose sink answers `Ok("hi")` returns `hi`; a call the sink never answers returns the timeout text (use a `Ctx` with a short timeout parameter for the test); a non-caller session, an unknown tool and a not-allowed plugin's tool return byte-identical bodies; oversize arguments are refused.
- [ ] **Step 2: Run to see them fail**, **Step 3: implement**, **Step 4:** `cargo test --lib plugin_mcp::` and `cargo test --test plugin_tools`, fmt, clippy → clean.
- [ ] **Step 5: Commit** — `feat(plugins): a tools server agents can call plugins through`

---

### Task 4: `addTool` and the consent copy

**Files:**
- Create: `src/plugins/app/tools.ts`, `src/plugins/app/tools.test.ts`
- Modify: `src/plugins/app/plugin.ts`, `plugin.test.ts`, `api.ts`, `host.ts`, `conduit.d.ts`, `src/plugins/index.ts`, `src/plugins/types.ts`, `src/components/AppPluginConsentDialog.tsx`, `src/components/PluginsPanel.tsx`

**Interfaces:**
- Consumes: Task 3's commands and the `plugin-tool-call` event `{ callId, plugin, tool, args, session }`.
- Produces (`tools.ts`, pure):

```ts
export interface ToolDef { name: string; description: string; inputSchema?: object; run: (args: unknown, ctx: { sessionId: string }) => unknown | Promise<unknown> }
export function checkTool(t: unknown): ToolDef;                  // TypeError naming `addTool` and the field; the limits of Task 3
export function toSpec(t: ToolDef): { name: string; description: string; inputSchema: object };   // schema defaults to { type: "object" }
/// Runs a handler and turns whatever happens into what Rust expects. Never throws.
export async function answer(run: ToolDef["run"], args: unknown, ctx: { sessionId: string }, timeoutMs: number): Promise<{ ok: boolean; text: string }>;
/// What the consent dialog lists.
export function agentGifts(manifest: { contributes?: { skills?: string[]; mcpServers?: Record<string, unknown> } }): string[];
```

- `answer`: a string result is returned as it is; any other value is `JSON.stringify`'d (2-space indent); `undefined` is `""`; a throw or rejection is `{ ok: false, text: <message> }`; no answer within `timeoutMs` (110 000 in production, under Rust's 120 s) is `{ ok: false, text: "The tool did not finish in time." }`.
- `Plugin.addTool(def)`: validates with `checkTool`, records the tool on the instance, calls `app.setTools(specs)` (a new `PluginApp` member; `api.ts` implements it with `invoke("plugin_tools_set", { id, tools })` ONLY in the main window and does nothing elsewhere), and registers a disposer that removes it and re-sends the list. A duplicate name throws.
- `host.ts` `stop`/`fail`: `invoke("plugin_tools_clear", { id })` in the main window.
- `index.ts`: one `listen("plugin-tool-call")` in `wireOnce`; in the main window it finds the running plugin instance and tool, runs `answer`, and invokes `plugin_tool_result`; an unknown plugin or tool answers `{ ok: false, text: "No such tool." }`.
- `agentGifts`: `["2 skills: notes, review", "1 MCP server: api"]`-style lines, empty when none. The consent dialog shows, under the existing warning and only when non-empty: `It also gives the coding agents in your sessions:` followed by those lines and, always for an app plugin, the sentence `It can add tools for them while it runs.` The Plugins row shows the same lines dimmed.

- [ ] **Step 1: Write the failing tests** (`tools.test.ts`, `plugin.test.ts`)

```ts
it("checkTool enforces the name, description and schema limits", () => { /* good; name "Bad", "", 49 chars; description missing or > 2 KiB; schema > 16 KiB; run not a function -> TypeError containing "addTool" and the field */ });
it("answer turns every outcome into ok/text", async () => { /* string; object -> pretty JSON; undefined -> ""; throw -> ok false with the message; never-resolving with timeout 5 -> the timeout text */ });
it("agentGifts lists skills and servers", () => { /* both; one; none -> [] */ });
it("addTool sends the list and removes the tool on dispose", () => { /* fakeApp.setTools spy: called with one spec, then with [] after disposeAll */ });
it("a duplicate tool name throws and leaves the first", () => { /* second addTool throws /already/ ; setTools last called with one spec */ });
```

- [ ] **Step 2: Run to see them fail**, **Step 3: implement**, **Step 4:** `pnpm test && pnpm exec tsc --noEmit && pnpm build` → PASS.
- [ ] **Step 5: Commit** — `feat(plugins): addTool, and the approval dialog says what agents get`

---

### Task 5: Example, manual, end-to-end, docs

**Files:**
- Create: `examples/plugins/hello-agents/manifest.json`, `main.js`, `skills/hello/SKILL.md`, `README.md`; `e2e/plugin-agents.e2e.ts`
- Modify: the manual and `src/plugins/app/skill.test.ts`, `CHANGELOG.md`, `CLAUDE.md`

`hello-agents` (`id: "hello-agents"`, `name: "Hello agents"`, `runtime: "app"`, `apiVersion: 1`, `minAppVersion` = `package.json`'s version): `contributes.skills: ["hello"]` with a short `SKILL.md` (frontmatter `name: hello`, `description`); `contributes.mcpServers: {}` (none: a real server needs a program the e2e cannot assume); one tool `greet` (`{ name: { type: "string" } }`) returning `Hello, <name>, from a plugin`.

The manual gains "Giving agents skills, servers and tools": the manifest keys, the skill folder layout, that skills are part of what the person approves and reach sessions only after approval and only in sessions started afterwards, the MCP server shapes and the delivered name `plugin-<id with . as _>_<name>`, that servers do not reach private sessions or sessions with their own server list, `addTool` with a sample, that a tool's name is seen by agents as `<plugin id>__<tool>`, the limits as a list, and that a tool must not assume the person is watching. `skill.test.ts` gains: `addTool` and the manifest keys named in the manual exist in `conduit.d.ts` / are accepted by the manifest type; the limits in the manual equal the Rust constants (`MAX_SKILLS`, `MAX_SKILL_BYTES`, `MAX_MCP_SERVERS`, `MAX_TOOLS_PER_PLUGIN`, `MAX_ARG_BYTES`, `MAX_RESULT_BYTES`, `CALL_SECS`).

E2E (`e2e/plugin-agents.e2e.ts`, modelled on `e2e/app-plugin.e2e.ts`): the consent dialog for `Hello agents` contains `It also gives the coding agents in your sessions:` and `1 skill: hello`; after approval `<e2eDataDir>/plugin-agent/hello-agents/skills/hello/SKILL.md` exists with the example's text and `.claude-plugin/plugin.json` parses; editing the plugin's `skills/hello/SKILL.md` and reopening the Plugins page shows the changed-files notice, and the snapshot still holds the ORIGINAL text; turning the plugin off; the log has no CSP violation line. The tool round trip is covered by `tests/plugin_tools.rs` and is not repeated here (no agent runs in e2e).

- [ ] **Step 1:** extend `skill.test.ts`, see it fail, write the manual section until it passes.
- [ ] **Step 2:** write the example and the e2e spec.
- [ ] **Step 3:** docs. `CHANGELOG.md` under `## Unreleased`:

```
- **Added — plugins can equip your agents.** A full-access plugin can now give the coding
  agents in your sessions skills, MCP servers and tools of its own. The approval dialog
  lists what it gives them. Skills are part of what you approve: if they change, the plugin
  stops and asks again. Private sessions get no plugin servers or tools.
```

`CLAUDE.md`: a section `## Where plugin agent contributions live` after "Where plugin native access lives": the manifest keys; the v2 hash and why v1 is kept for plugins without skills; the snapshot and why sessions read it and never the live folder; delivery at `pty_spawn` (which agents, private and strict rules, the namespaced key); the plugin-tools server (port range, key scope, sink-not-AppHandle, the same-answer rule, main-window-only handling, never in `--allowedTools`); limits; that a tool list change reaches a running agent only when it next lists tools.
- [ ] **Step 4: Light gate** — `pnpm test && pnpm exec tsc --noEmit && pnpm build` → PASS. The controller runs the Rust gate and the e2e.
- [ ] **Step 5: Commit** — `feat(plugins): example agents plugin, manual section, e2e and docs`

---

## Not in this plan

Agent adapters and usage meters from plugins, a plugin's own long-running process, install from a git URL (stage 5). Skills for agents other than Claude. Pushing a tool-list change to a running agent.
