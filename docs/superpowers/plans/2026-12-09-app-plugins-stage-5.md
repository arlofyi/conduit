# App Plugins Stage 5 (Background Service, Install From Git) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A full-access plugin can run one supervised background program that outlives every window, what it runs is covered by the approval, and a plugin can be installed and updated from a git address.

**Architecture:** The manifest gains `files` (extra files joined into the approval hash) and `service` (one program). Rust owns the service: a registry and one supervisor thread per running service, reconciled against `plugin_app::may_run` by a single `sync`. Window code talks to it in text lines over an event and two commands. Install clones with the system `git` into a staging folder, checks the tree, and renames it into place switched off and unapproved.

**Tech Stack:** Rust (Tauri v2, `sha2`, std process), TypeScript, vitest, WebdriverIO.

**Spec:** `docs/superpowers/specs/2026-12-09-app-plugins-stage-5-design.md`. Builds on stages 1-4.

## Global Constraints

- Worktree `.claude/worktrees/plugins`, branch `feat/plugins-background` (stacked on `feat/plugins-agents`). Never commit to `main`.
- Commits are Conventional Commits scoped `plugins`. No `Co-Authored-By` or any AI trailer.
- Do not touch the three version files. Changelog bullets go under `## Unreleased` only.
- Memory constrained machine: ONE heavy command at a time; cargo as `export PATH="$HOME/.cargo/bin:$PATH"; CARGO_BUILD_JOBS=4 cargo ...` after `pgrep -fl "[c]argo (build|test|clippy)|[r]ustc "`; never `pnpm tauri dev`, `tauri build`, `pnpm build:e2e`, `pnpm test:e2e` inside a task.
- No new crate dependency. No Rust HTTP client.
- A command that can wait is an `async fn` using `tauri::async_runtime::spawn_blocking`.
- Rust must compile on macOS, Windows and Linux under clippy `-D warnings`; only macOS is compiled locally. Unix-only code is `#[cfg(unix)]` with a `#[cfg(windows)]` arm beside it; `not(windows)` code must not assume macOS.
- `state.json` gains no field. New manifest fields are `#[serde(default)]`.
- A manifest with no `files` hashes exactly as it does before this stage.
- Every spawned process: `env_remove("npm_config_prefix")`; on unix its own process group and `jobs::close_inherited_fds()` in `pre_exec`; on Windows `CREATE_NO_WINDOW`.
- A service runs only while its plugin passes `plugin_app::may_run` and never in a no-plugins launch. It is stopped, with its process group, on quit and before an update.
- Nothing logs a service's lines, its stderr, a manifest's env values, or a repository address.
- Install never runs any of a plugin's code; an installed or updated plugin is switched off or unapproved until the person approves it.
- Limits (exact): `files` 64 entries, 4 MiB each, 16 MiB in all; a service line 1 MiB; recent lines 200 and 256 KiB; stderr tail 64 KiB; restart delay 1 s doubling to 60 s, reset after a 60 s run; 5 exits in 5 minutes is `failed`; stop grace 3 s; re-check every 30 s; git clone 120 s; an installed tree at most 5,000 files and 64 MiB.
- Frontend: never write the store fields `selectedProjectId`, `selectedRootChatId`, `globalView`, `canvasOpen`, `centerMode`; `plugin.ts`, `native.ts`, `tools.ts` and their imports stay free of the store and `@tauri-apps/*`.

## Review Focus

1. A file a service runs is edited after approval: the plugin stops qualifying, the service is stopped within 30 s even with no window open, and the edited program is never started. Pinned in Tasks 1 and 2.
2. A service that exits at once, forever: restarts back off, it is marked `failed` after 5 exits in 5 minutes, and nothing spins. Pinned in Task 2.
3. Conduit quits, crashes the window, or installs an update while a service and its children run: the whole process group ends. Pinned in Task 2.
4. A repository holding a symlink, a manifest whose id is already installed, an oversized tree, an address that is not `https://`, or one carrying credentials: refused before anything is placed, and no staging folder is left. Pinned in Task 4.
5. A service that floods stdout, writes a line with no newline, or writes invalid UTF-8: memory stays bounded and the window keeps working. Pinned in Task 2.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src-tauri/src/plugins.rs` (modify) | `files`, `service` in the manifest; validation; v3 hash; the covered-program rule (also for stage 4's MCP servers) |
| `src-tauri/src/plugin_service.rs` (create) | Registry, supervisor, backoff, line splitter, rings, `sync`, commands |
| `src-tauri/src/plugin_git.rs` (create) | Address check, git argv, tree walk, install, update |
| `src-tauri/src/plugin_app.rs`, `lib.rs` (modify) | `sync` after approval/enable/remove/dev switch; startup; quit and update paths; command registration |
| `src-tauri/tests/plugin_service.rs`, `tests/plugin_git.rs` (create) | Real processes and a real local repository |
| `src/plugins/app/service.ts` (create) | Pure: status type, the per-window router for service events |
| `src/plugins/app/api.ts`, `plugin.ts`, `conduit.d.ts`, `src/plugins/index.ts`, `src/plugins/types.ts` (modify) | `app.service` |
| `src/components/AppPluginConsentDialog.tsx`, `PluginsPanel.tsx`, `src/components/PluginInstallDialog.tsx` (create), `src/store.ts` (modify) | Consent copy, service row, install and update |
| `examples/plugins/hello-service/` (create) | Example and fixture |
| manual, `skill.test.ts`, `e2e/plugin-service.e2e.ts`, `CHANGELOG.md`, `CLAUDE.md` | Docs and end-to-end |

---

### Task 1: `files`, `service`, the v3 hash, the covered-program rule

**Files:** Modify `src-tauri/src/plugins.rs`, `src-tauri/src/plugin_agent.rs` (only if it must read `Bundle.files`), `src/plugins/types.ts`.

**Interfaces — produces (`plugins.rs`):**

```rust
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServiceSpec {
    #[serde(default)] pub command: String,
    #[serde(default)] pub args: Vec<String>,
    #[serde(default)] pub env: BTreeMap<String, String>,
}
// PluginManifest gains: #[serde(default)] files: Vec<String>, #[serde(default)] service: Option<ServiceSpec>
pub const MAX_FILES: usize = 64;
pub const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
pub const MAX_FILES_TOTAL_BYTES: u64 = 16 * 1024 * 1024;
pub const PLUGIN_DIR_VAR: &str = "${pluginDir}";
/// `/`-separated, each segment ^[A-Za-z0-9._-]+$, no "." or ".." segment, no leading "/", not empty.
pub fn is_plugin_file_path(p: &str) -> bool;
/// The listed files in manifest order: (path, bytes). Every component a real directory, the file regular, read through one handle with a cap.
pub fn read_files(dir: &Path, m: &PluginManifest) -> Result<Vec<(String, Vec<u8>)>, String>;
pub fn content_hash_v3(manifest: &[u8], main: &[u8], styles: &[u8], skills: &[(String, Vec<u8>)], files: &[(String, Vec<u8>)]) -> String;
/// PURE. What a string that may name a plugin file refers to.
pub enum PluginRef { None, Folder, File(String) }   // "${pluginDir}" alone -> Folder; "${pluginDir}/a/b.js" -> File("a/b.js"); no var -> None
pub fn plugin_ref(s: &str) -> Result<PluginRef, String>;   // Err when the var appears any other way (twice, mid-string, bad path)
/// PURE. Problems with a program (a service or a stdio MCP server): its command and every arg/env value that names a file must name a listed one.
pub fn uncovered(what: &str, command: &str, args: &[String], env: &BTreeMap<String, String>, files: &[String]) -> Vec<String>;
```

- `Bundle` gains `pub files: Vec<(String, Vec<u8>)>`. `read_bundle` hash: v1 or v2 exactly as today when `files` is empty; `content_hash_v3` otherwise (v2 parts with whatever skills there are, then ASCII `files-v3`, then each path and bytes, length-prefixed 8 bytes LE). Non-app manifests read no files.
- Validation (app runtime only; a worker manifest with `files` or `service` is the problem `only a full-access plugin can list files or run a service`): at most `MAX_FILES`, each `is_plugin_file_path`, no duplicates; `service.command` non-empty and either a bare name `^[A-Za-z0-9._-]+$` or `${pluginDir}/<listed file>`; env keys as for MCP servers; `uncovered("service", …)` empty; and for every contributed stdio MCP server `uncovered("MCP server <name>", …)` empty. Problem text for an unlisted file: `<what> names ${pluginDir}/<path>, which is not listed in "files"`.
- `read_files` errors name the path; `read_descriptor` turns them into manifest problems. Total size over `MAX_FILES_TOTAL_BYTES` is an error.

- [ ] **Step 1: Failing tests** (`plugins.rs`)

```rust
#[test] fn no_files_keeps_the_earlier_hash() { /* with and without skills: read_bundle hash equals content_hash / content_hash_v2 */ }
#[test] fn files_change_the_hash_and_an_edit_rename_or_reorder_moves_it() {}
#[test] fn v3_is_not_confusable_with_v2() { /* content_hash_v3(.., &[]) != content_hash_v2(..) */ }
#[test] fn file_path_grammar() { /* ok: "a.js", "lib/a-b.js", ".hidden/x"; bad: "", "/a", "a/", "a//b", "./a", "a/../b", "a b", "a\\b", "..": each false */ }
#[test] fn plugin_ref_cases() { /* "node" None; "${pluginDir}" Folder; "${pluginDir}/a/b.js" File; "x${pluginDir}/a" Err; "${pluginDir}/../x" Err; "${pluginDir}/a ${pluginDir}/b" Err */ }
#[test] fn a_service_must_run_a_listed_file() { /* command "${pluginDir}/run.sh" unlisted -> problem; listed -> none; arg "${pluginDir}/svc.js" unlisted -> problem; env value likewise; "${pluginDir}" alone allowed */ }
#[test] fn an_mcp_server_must_run_a_listed_file() { /* stage 4 server with args ["${pluginDir}/server.js"]: unlisted -> problem naming the server; listed -> none */ }
#[test] fn validation_cases() { /* 65 files; duplicate; worker with files; service command "a b"; command "/usr/bin/node" (not bare, not pluginDir) -> problem; clean manifest -> none */ }
#[test] fn a_missing_oversized_symlinked_or_over_total_file_is_refused() { /* incl. a symlinked parent directory (cfg(unix)) */ }
```

- [ ] **Step 2:** run `cargo test --lib plugin` → fails to compile. **Step 3:** implement. **Step 4:** the filter, `cargo fmt`, clippy `--all-targets -D warnings`, `pnpm exec tsc --noEmit` (after adding optional `files`, `service` to the TS manifest type) → clean.
- [ ] **Step 5: Commit** — `feat(plugins): a manifest can list files the approval covers, and name one background program`

---

### Task 2: The service supervisor

**Files:** Create `src-tauri/src/plugin_service.rs`, `src-tauri/tests/plugin_service.rs`. Modify `src-tauri/src/lib.rs`, `plugin_app.rs`, `plugins.rs` (calls to `sync`), `menu.rs` only if quit is wired there.

**Interfaces — consumes:** Task 1; `plugin_app::may_run`, `safe_mode`; `plugins::read_bundle`; `plugin_agent::expand_plugin_dir`; `plugin_proc::user_path`; `jobs::close_inherited_fds`, `jobs::kill_tree` (or the process-group kill `plugin_proc` uses); `plugin_native::gate`.

**Produces:**

```rust
pub const EVENT: &str = "plugin-service";
pub const MAX_LINE_BYTES: usize = 1024 * 1024;
pub const RECENT_LINES: usize = 200;
pub const RECENT_BYTES: usize = 256 * 1024;
pub const STDERR_TAIL_BYTES: usize = 64 * 1024;
pub const BACKOFF_START_MS: u64 = 1_000;
pub const BACKOFF_MAX_MS: u64 = 60_000;
pub const STABLE_RUN_MS: u64 = 60_000;
pub const FAIL_EXITS: usize = 5;
pub const FAIL_WINDOW_MS: u64 = 300_000;
pub const STOP_GRACE_MS: u64 = 3_000;
pub const RECHECK_SECS: u64 = 30;

#[derive(Serialize, Clone, Debug, PartialEq)] #[serde(rename_all = "camelCase")]
pub struct Status { pub state: String /* off|starting|running|backoff|failed */, pub pid: Option<u32>, pub restarts: u32, pub since_ms: u64, pub last_exit: Option<String>, pub dropped_lines: u64 }

/// PURE. The delay before restart number `n` (1-based) of a run of quick exits.
pub fn backoff_ms(n: u32) -> u64;
/// PURE. Whether these exit times (ms, ascending) mean "failed" at `now`.
pub fn is_failed(exits: &[u64], now: u64) -> bool;
/// PURE. Splits a byte stream into lines; holds a partial line; a line over the limit is dropped whole and counted; invalid UTF-8 is replaced lossily.
pub struct LineSplitter { /* … */ }
impl LineSplitter { pub fn new(max: usize) -> Self; pub fn push(&mut self, bytes: &[u8]) -> Vec<String>; pub fn dropped(&self) -> u64; }
/// PURE. Keeps the newest lines within both limits.
pub struct Recent { /* … */ }
impl Recent { pub fn new(lines: usize, bytes: usize) -> Self; pub fn push(&mut self, line: String); pub fn all(&self) -> Vec<String>; }
/// PURE. Keeps the last `max` bytes, cut on a UTF-8 boundary.
pub struct Tail { /* … */ }

/// What should run: one entry per plugin that passes may_run and declares a service.
pub struct Wanted { pub id: String, pub hash: String, pub dir: PathBuf, pub spec: plugins::ServiceSpec }
/// PURE. start / stop / restart decisions from what runs (id -> hash) and what is wanted.
pub fn plan(running: &BTreeMap<String, String>, wanted: &[Wanted]) -> Plan;   // Plan { start: Vec<String>, stop: Vec<String>, restart: Vec<String> }

pub struct Services { /* registry; takes a sink Arc<dyn Fn(serde_json::Value) + Send + Sync>, not an AppHandle */ }
impl Services {
    pub fn new(emit: Arc<dyn Fn(serde_json::Value) + Send + Sync>) -> Self;
    pub fn sync(&self, wanted: Vec<Wanted>);
    pub fn status(&self, id: &str) -> Status;
    pub fn recent(&self, id: &str) -> Vec<String>;
    pub fn log(&self, id: &str) -> String;
    pub fn send(&self, id: &str, line: &str) -> Result<(), String>;   // refused when not running, when the line has a newline, or is over the limit
    pub fn restart(&self, id: &str) -> Result<(), String>;            // also clears `failed`
    pub fn stop_all_now(&self);                                        // SIGKILL the groups; for quit and update
}
pub fn wanted(store: &Store) -> Vec<Wanted>;   // empty in safe mode; reads bundles
pub fn sync_now(app: &AppHandle);              // services.sync(wanted(store)); used by the callers below
```

Events (to every window): `{ id, kind: "line", line }` and `{ id, kind: "status", status }`.

Commands: `plugin_service_status(id)`, `plugin_service_recent(id)`, `plugin_service_log(id)`, `plugin_service_send(id, line)`, `plugin_service_restart(id)` (each gated with `plugin_native::gate` except `status` and `log`, which validate the id only so the Plugins page can show a plugin that stopped qualifying), `plugin_service_sync()`.

Rules: a service is spawned as `spec.command` (bare name resolved on `plugin_proc::user_path()`, else the expanded `${pluginDir}/…` path) with expanded args and env, cwd the plugin folder, env additions `CONDUIT_PLUGIN_ID`, `CONDUIT_PLUGIN_DIR`, `CONDUIT_PLUGIN_DATA`, stdin/stdout/stderr piped. One supervisor thread per service owns the child: it reads stdout through `LineSplitter` into `Recent` and the sink, stderr into `Tail`, waits for exit, records the exit, and sleeps the backoff before the next start unless told to stop (a condition variable or channel, so a stop during backoff returns at once). A start that fails (program not found) counts as an exit with `last_exit` the error text. Stop: SIGTERM to the group, SIGKILL after `STOP_GRACE_MS`; Windows ends the process tree outright. `sync` is called from: app setup after the store loads; `approve_app_plugin`, `set_plugin_enabled`, `remove_plugin` (stop first, before the folder is deleted), `set_plugin_dev`, the all-plugins switch; `plugin_service_sync`; and a `RECHECK_SECS` timer thread. `stop_all_now` is called where stage 3 calls `PluginProcs::kill_all_now` (quit, `ExitRequested`, `prepare_for_update`).

- [ ] **Step 1: Failing tests.** Unit (`plugin_service.rs`): `backoff_ms` (1 → 1000, 2 → 2000, 7 → 60000, 30 → 60000); `is_failed` (5 exits inside the window → true; 5 spread over 6 minutes → false; 4 → false); `LineSplitter` (two lines in one push; a line split across pushes; no trailing newline held; a 1 MiB + 1 line dropped and counted while the next line survives; invalid UTF-8 replaced; `\r\n` trimmed); `Recent` (201 lines keeps 200; byte limit evicts oldest); `Tail` (boundary cut); `plan` (start new; stop gone; restart on a changed hash; nothing for an unchanged one). Integration (`tests/plugin_service.rs`, `#[cfg(unix)]`, one at a time): a stand-in service `sh -c 'echo ready; while read l; do echo "got:$l"; done'` → status reaches `running`, the sink saw `ready`, `send("hi")` yields `got:hi`; a service that exits at once → `restarts` rises and with the test's shortened timings reaches `failed` (the registry takes its timings from a struct so the test passes small ones); `sync(vec![])` stops it and a child it started (`sh -c 'sleep 300 & echo $!; wait'`) is gone (the group died); `stop_all_now` likewise; a stop during backoff returns within 500 ms; a changed hash restarts with a new pid.
- [ ] **Step 2:** run → fail. **Step 3:** implement and wire. **Step 4:** `cargo test --lib plugin`, `cargo test --test plugin_service`, fmt, clippy → clean.
- [ ] **Step 5: Commit** — `feat(plugins): a plugin's background program, supervised by Conduit`

---

### Task 3: `app.service`, the consent copy, the Plugins row

**Files:** Create `src/plugins/app/service.ts`, `service.test.ts`. Modify `src/plugins/app/api.ts`, `plugin.ts`, `conduit.d.ts`, `src/plugins/index.ts`, `src/plugins/types.ts`, `src/plugins/app/tools.ts` (`agentGifts` untouched; a sibling `serviceLine`), `src/components/AppPluginConsentDialog.tsx`, `PluginsPanel.tsx`, the manual (a minimal entry so `skill.test.ts` passes; the full section is Task 5).

**Interfaces — consumes:** Task 2's event and commands.

**Produces (`service.ts`, pure):**

```ts
export interface ServiceStatus { state: "off" | "starting" | "running" | "backoff" | "failed"; pid?: number; restarts: number; sinceMs: number; lastExit?: string; droppedLines: number }
export interface ServiceApi {
  status(): Promise<ServiceStatus>;
  recent(): Promise<string[]>;
  send(line: string): Promise<void>;
  restart(): Promise<void>;
  onMessage(cb: (line: string) => void): () => void;
  onStatus(cb: (s: ServiceStatus) => void): () => void;
}
/// One per window: fans `plugin-service` events out to the plugins' listeners. A listener that throws is reported and does not stop the others.
export function serviceRouter(onError: (id: string, e: unknown) => void): { deliver(ev: { id: string; kind: "line" | "status"; line?: string; status?: ServiceStatus }): void; onLine(id, cb): () => void; onStatus(id, cb): () => void; dropPlugin(id: string): void };
/// The command line as the consent dialog shows it: command and args joined by spaces, `${pluginDir}` left as written.
export function serviceLine(svc: { command: string; args?: string[] } | undefined): string | null;
export function checkLine(line: unknown): string;   // TypeError naming `service.send` unless a string with no newline, at most 1 MiB
```

- `app.service` exists on every app plugin; with no `service` in the manifest, `status()` resolves `{ state: "off", … }` and `send`/`restart` reject with `This plugin has no service.`.
- `onMessage`/`onStatus` return a disposer AND are registered with the plugin instance (`Plugin.register`), so stopping the plugin removes them; `host.ts` calls `router.dropPlugin(id)` on stop and fail.
- `index.ts`: one `listen("plugin-service")` in `wireOnce`, every window, feeding the router.
- Consent dialog, when the manifest has a service: the sentence `It runs a program in the background for as long as it is on, even with every window closed:` then the `serviceLine` in a monospace box. Plugins row for an app plugin with a service: state text (`Service: running`, `Service: restarting`, `Service: failed`, `Service: off`), a Restart button (calls `plugin_service_restart`, then refreshes), and a "Show log" disclosure reading `plugin_service_log`. The row listens for status events; it does not poll.

- [ ] **Step 1: Failing tests** (`service.test.ts`): router delivers a line only to that plugin's listeners; a throwing listener is reported and the next still runs; a disposer removes one listener; `dropPlugin` removes all; `serviceLine` (with args, without, undefined → null); `checkLine` (ok; newline; over 1 MiB; not a string). `plugin.test.ts`: stopping the plugin disposes its service listeners.
- [ ] **Step 2:** fail. **Step 3:** implement. **Step 4:** `pnpm test && pnpm exec tsc --noEmit && pnpm build` → PASS.
- [ ] **Step 5: Commit** — `feat(plugins): app.service, and the approval dialog shows the program it runs`

---

### Task 4: Install and update from git (Rust)

**Files:** Create `src-tauri/src/plugin_git.rs`, `src-tauri/tests/plugin_git.rs`. Modify `src-tauri/src/lib.rs` (module, commands, startup sweep), `plugins.rs` (descriptor gains `source: Option<Source>` read from `.conduit-source.json`).

**Produces:**

```rust
pub const CLONE_SECS: u64 = 120;
pub const MAX_TREE_FILES: usize = 5_000;
pub const MAX_TREE_BYTES: u64 = 64 * 1024 * 1024;
pub const SOURCE_FILE: &str = ".conduit-source.json";
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)] #[serde(rename_all = "camelCase")]
pub struct Source { pub url: String, #[serde(default)] pub r#ref: String, #[serde(default)] pub commit: String, #[serde(default)] pub installed_at: u64 }
/// PURE. https only, a host, no userinfo ("@" before the host), no whitespace or control characters, at most 2,048 characters.
pub fn check_url(url: &str, allow_file: bool) -> Result<(), String>;
/// PURE. A branch or tag: ^[A-Za-z0-9._/-]{1,128}$, not starting with "-".
pub fn check_ref(r: &str) -> bool;
/// PURE. The whole git argv (after "git").
pub fn clone_args(url: &str, git_ref: Option<&str>, dest: &Path, hooks_dir: &Path, allow_file: bool) -> Vec<String>;
/// Walks a tree: Err on a symlink, on more than MAX_TREE_FILES files or MAX_TREE_BYTES bytes.
pub fn check_tree(dir: &Path) -> Result<(), String>;
/// Installs into `plugins_dir`. Returns the new plugin's id.
pub fn install_in(plugins_dir: &Path, url: &str, git_ref: Option<&str>, installed: &dyn Fn(&str) -> bool, allow_file: bool) -> Result<String, String>;
/// Replaces an installed plugin's folder with a fresh clone of its recorded source; carries data.json over; restores the old folder on any failure.
pub fn update_in(plugins_dir: &Path, id: &str, allow_file: bool) -> Result<(), String>;
/// Removes leftover ".staging-*" and ".old-*" folders.
pub fn sweep(plugins_dir: &Path);
```

Commands (async, blocking pool; refused in safe mode with `Plugins are off for this launch.`): `plugin_install_git(url, gitRef?) -> String` (the id), `plugin_update_git(id) -> ()`. `allow_file` is `cfg!(test)`-only inside the library and a parameter in the inner functions the integration test calls; the commands always pass `false`.

Rules: `clone_args` is exactly `-c core.hooksPath=<hooks_dir> -c protocol.allow=never -c protocol.https.allow=always [-c protocol.file.allow=always when allow_file] -c credential.helper= clone --depth 1 --single-branch --no-tags [--branch <ref>] -- <url> <dest>`; env `GIT_TERMINAL_PROMPT=0`, `GIT_ASKPASS=` (empty), `GIT_CONFIG_NOSYSTEM=1`; killed after `CLONE_SECS`. After the clone: read the commit (`git -C <dest> rev-parse HEAD`), remove `.git`, `check_tree`, read and validate the manifest at the root (`plugins::read_descriptor`-level validation; any problem fails the install with the first problem's text), the id must satisfy `!installed(id)` and the folder `plugins/<id>` must not exist, write `SOURCE_FILE`, rename staging to `plugins/<id>` (never replacing). Every failure path deletes the staging folder. `update_in`: reads `SOURCE_FILE`; clones to staging; same checks, and the manifest id must equal `id`; renames `plugins/<id>` to `.old-<uuid>`, staging to `plugins/<id>`, copies `data.json` from the old folder if present, deletes the old folder; on a failure after the first rename, renames the old folder back. The command stops the plugin's service first (`plugin_service` sync after the record is untouched: the hash changed, so `may_run` fails and the service stays down). Git failure text shown to the person is git's last stderr line, with the address removed.

- [ ] **Step 1: Failing tests.** Unit: `check_url` (ok `https://github.com/a/b.git`; refused `http://…`, `ssh://…`, `git@github.com:a/b`, `file:///x` unless `allow_file`, `https://user:pw@host/x`, `https://token@host/x`, a space, a newline, 2,049 chars, empty host); `check_ref` (ok `main`, `v1.2`, `feat/x`; bad `-x`, `a b`, `` ` ``); `clone_args` exact vector with and without a ref and with `allow_file`; `check_tree` (a symlink; file count with a tiny injected limit via an inner fn; byte total). Integration (`tests/plugin_git.rs`, `#[cfg(unix)]`, needs `git` on PATH or skips with a printed notice): build a local repository with a valid app-plugin manifest and `main.js`, commit; `install_in(.., "file://…", .., allow_file = true)` → folder `plugins/<id>` exists, has no `.git`, has `SOURCE_FILE` with the commit, no `.staging-*` left; a second install of the same id fails and leaves no staging; a repository with a symlink fails; one with an invalid manifest fails with the problem text; commit a change, `update_in` → new `main.js`, `data.json` carried over, no `.old-*` left; an update whose manifest id changed fails and the old folder is intact.
- [ ] **Step 2:** fail. **Step 3:** implement. **Step 4:** `cargo test --lib plugin`, `cargo test --test plugin_git`, fmt, clippy → clean.
- [ ] **Step 5: Commit** — `feat(plugins): install and update a plugin from a git address`

---

### Task 5: Install UI, example, manual, end-to-end, docs

**Files:** Create `src/components/PluginInstallDialog.tsx`, `examples/plugins/hello-service/{manifest.json,main.js,service.sh,README.md}`, `e2e/plugin-service.e2e.ts`. Modify `src/components/PluginsPanel.tsx`, `src/store.ts` (`installPluginFromGit(url, ref?)`, `updatePluginFromGit(id)`: invoke, refresh, announce; an update stops the plugin in this window first through the existing stop path), `src/plugins/types.ts` (`source?`), the manual and `skill.test.ts`, `CHANGELOG.md`, `CLAUDE.md`.

- Plugins page: an **Install from Git…** button opens the dialog (address field, optional branch or tag, Install; the error from Rust shown in place; disabled in safe mode). Use the app's own `Dropdown`/input components, no native controls. A row with a `source` shows `From <host>/<path>` dimmed and an **Update** button; after an update the row shows the changed-files notice as for any edited plugin.
- `hello-service` (`id: "hello-service"`, app runtime, `files: ["service.sh"]`, `service: { "command": "sh", "args": ["${pluginDir}/service.sh"] }`): `service.sh` prints `ready`, then answers each line `X` with `echo:X`. `main.js` adds a palette command `Hello service: ping` that sends `ping` and toasts the next line, and a command `Hello service: state` that toasts the state. README says it needs `sh` (macOS, Linux).
- Manual section "A background program" and "Listing files the approval covers" and "Installing from git": the manifest keys, the covered-program rule (also for MCP servers), the lifecycle (runs while on and approved, even with no window; restarts with backoff; `failed`), the line protocol and limits, `app.service` with a sample, that the service gets no Conduit token and is not an MCP server, that install needs `https`, runs nothing, and arrives off. `skill.test.ts`: `app.service` members in `conduit.d.ts` are taught; the manual's numbers equal the Rust constants (`MAX_FILES`, `MAX_FILE_BYTES`, `MAX_FILES_TOTAL_BYTES`, `MAX_LINE_BYTES`, `RECENT_LINES`, `STDERR_TAIL_BYTES`, `BACKOFF_MAX_MS`, `FAIL_EXITS`, `RECHECK_SECS`, `CLONE_SECS`, `MAX_TREE_FILES`, `MAX_TREE_BYTES`).
- E2E (`e2e/plugin-service.e2e.ts`, modelled on `e2e/plugin-agents.e2e.ts`; unix only, skip itself on Windows): the consent dialog contains the background-program sentence and `sh ${pluginDir}/service.sh`; after approval the row reads `Service: running`; `Hello service: ping` shows a toast containing `echo:ping` (register a `MutationObserver` for `.toast` before running the command, assert from what it recorded); turning the plugin off makes the row read `Service: off`; no CSP violation in the log. The install dialog is asserted only to open and to show Rust's refusal for `http://example.com/x` (no network in e2e).
- `CHANGELOG.md` under `## Unreleased`:

```
- **Added — plugins can run in the background.** A full-access plugin can keep one program
  of its own running for as long as it is on, even with every window closed. The approval
  dialog shows the program, the files it runs are part of what you approve, and the Plugins
  page shows its state and log.
- **Added — install a plugin from Git.** Settings → Plugins → Install from Git takes an
  https address. Nothing of the plugin runs until you turn it on and approve it; an update
  asks for approval again.
```

- `CLAUDE.md`: a section `## Where plugin services and git install live` after "Where plugin agent contributions live": `files` and the v3 hash; the covered-program rule and what it does not cover; who owns a service and why not a window; `sync` and every caller; the 30 s re-check and why; backoff and `failed`; the two stop paths at quit; the sink-not-AppHandle test seam; lines, rings and what is never logged; no token for a service; install: the argv and why each option, the tree checks, never replacing, off and unapproved on arrival, update restores on failure; what is unverified.

- [ ] **Step 1:** extend `skill.test.ts`, see it fail, write the manual until it passes. **Step 2:** the UI, the example, the spec. **Step 3:** docs. **Step 4:** `pnpm test && pnpm exec tsc --noEmit && pnpm build` → PASS. The controller runs the Rust gate and the e2e.
- [ ] **Step 5: Commit** — `feat(plugins): install from Git in the Plugins page, an example service, manual, e2e and docs`

---

## Not in this plan

Agent adapters and usage meters from plugins. A door from a service into Conduit's own commands. ssh or private repositories, signatures, automatic updates, a registry. Windows service signals beyond ending the process tree.
