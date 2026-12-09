# App Plugins Stage 3 (Native Primitives) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A full-access plugin can read and write files, run programs, call the network and keep secrets, the things an Obsidian plugin gets from Node.

**Architecture:** One new Rust module, `plugin_native.rs`, holds every primitive as an async Tauri command that first checks the calling plugin is an approved, running app plugin (`plugin_app::require_runnable`) and that this launch is not in safe mode. Programs run directly (no shell) with the user's login-shell `PATH`, in their own process group, tracked per plugin so they die with the plugin and with the app. HTTP shells out to `curl`. The frontend wraps the commands as `app.fs`, `app.exec`, `app.spawn`, `app.http`, `app.secrets`.

**Tech Stack:** Rust (Tauri v2 commands, `libc`, `base64`, `sha2`), `curl`, macOS `security`, TypeScript, vitest, WebdriverIO.

**Spec:** `docs/superpowers/specs/2026-12-09-app-plugins-design.md`, section "Native primitives (stage 3)". Builds on stages 1 and 2 (on `main` as `eea3d81`).

## Global Constraints

- Worktree `.claude/worktrees/plugins`, branch `feat/plugins-native`. Never commit to `main`.
- Commits are Conventional Commits scoped `plugins`. No `Co-Authored-By` or any AI trailer.
- Do not touch the three version files. Changelog bullets go under `## Unreleased` only.
- Memory constrained machine: ONE heavy command at a time; cargo always `export PATH="$HOME/.cargo/bin:$PATH"; CARGO_BUILD_JOBS=4 cargo ...`; check `pgrep -fl "cargo |rustc"` first. Never `pnpm tauri dev`, `tauri build`, `pnpm build:e2e`, `pnpm test:e2e` inside a task.
- Every new Tauri command is `#[tauri::command(async)]`, takes the plugin `id` first, and calls the gate before doing anything else.
- No new crate dependency. No HTTP client: network goes through `curl`.
- Nothing logs a command line, a path's contents, a request, a response, a header or a secret. `diag` lines carry the plugin id and an operation name only.
- A secret or header value never appears in a process's argv.
- Rust must compile on macOS, Windows and Linux. Unix-only code is `#[cfg(unix)]` with a `#[cfg(windows)]` arm beside it; `not(windows)` code must not assume macOS (no `/Applications`, no zsh). Only macOS is compiled locally: write the other arms with care and say in the report what was not compiled.
- Every spawned process: `env_remove("npm_config_prefix")`; on unix its own process group and `jobs::close_inherited_fds()` in `pre_exec`; on Windows `CREATE_NO_WINDOW` (`NoWindow` trait).
- Limits (exact): text/bytes read and write 16 MiB; exec output 4 MiB per stream, default timeout 60 s, maximum 600 s; spawned processes 8 running per plugin; HTTP response 16 MiB, default timeout 30 s, maximum 300 s, 5 redirects, `http` and `https` only; secret key `^[A-Za-z0-9._-]{1,64}$`, value what one `security -i` line holds (about 1.9 KiB for a short plugin id and key; `MAX_SECRET_BYTES` 64 KiB is only a hard upper bound checked first), not empty.
- A plugin's file writes and removes are refused inside Conduit's own data directory, except inside that plugin's own folder.
- Frontend: `src/plugins/app/plugin.ts` and anything it imports stay free of the store and `@tauri-apps/*`; pure decisions go in store-free modules with vitest tests.

## Review Focus

1. A plugin that is turned off, edited since approval, or run in safe mode calls a native command directly through `invoke`: refused, nothing done. Pinned in Task 1 (`gate` tests).
2. A program a plugin started is still running when the plugin is turned off, or when Conduit quits by any path (menu quit, window close, update): it is killed with its children. Pinned in Task 2 (`kill_all_for` test) and the exit-path wiring.
3. `exec` of a program that prints more than the cap, never exits, or does not exist: bounded memory, returns at the timeout, a clear error. Pinned in Task 2.
4. A relative path, a `~` path, a path into Conduit's data directory, a path through a symlink into it: expanded or refused as specified, never a silent write to `state.json`. Pinned in Task 1.
5. A header or secret with a newline, quote or leading `-`, and a URL that is not http(s) or starts with `-`: cannot inject a curl option or a `security` sub-command. Pinned in Task 3.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src-tauri/src/plugin_native.rs` (create) | Gate, path rules, file commands |
| `src-tauri/src/plugin_proc.rs` (create) | User `PATH`, `exec`, `spawn`, the per-plugin process registry |
| `src-tauri/src/plugin_net.rs` (create) | `curl` request building and parsing, the HTTP command, secrets |
| `src-tauri/src/lib.rs`, `menu.rs` (modify) | Module lines, state, command registration, kill on every exit path |
| `src/plugins/app/native.ts` (create) | Pure helpers: option normalising, the process event router |
| `src/plugins/app/api.ts`, `host.ts`, `conduit.d.ts` (modify) | `app.fs`, `app.exec`, `app.spawn`, `app.http`, `app.secrets`, `app.paths`; kill on stop |
| `examples/plugins/hello-native/` (create) | Example and e2e fixture |
| `src-tauri/resources/conduit-plugin/skills/conduit-plugins/SKILL.md`, `src/plugins/app/skill.test.ts` (modify) | The manual and its tie to the API |
| `e2e/plugin-native.e2e.ts` (create) | End-to-end spec |

---

### Task 1: Gate, path rules, files

**Files:**
- Create: `src-tauri/src/plugin_native.rs`
- Modify: `src-tauri/src/lib.rs` (`mod plugin_native;`, register commands beside the `plugin_app::` ones), `src-tauri/src/plugin_app.rs` (make `require_runnable` and the boot state readable: `pub(crate)`)

**Interfaces:**
- Consumes: `plugin_app::require_runnable(id, store)` (stage 1: refuses unless the plugin is an enabled app plugin whose files match its approval or which is in developer mode), the boot state (`safe_mode`), `plugins::plugins_dir()`, `store::data_dir()`.
- Produces:

```rust
pub const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
/// The one check every native command runs first. Err is a message for the plugin.
pub(crate) fn gate(id: &str, store: &Store) -> Result<PathBuf /* the plugin's own folder */, String>;
/// "~" and "~/x" expand to the home directory; anything else must be absolute.
pub fn expand_path(raw: &str, home: &Path) -> Result<PathBuf, String>;
/// True unless `target` is inside `data_dir` and outside `own_dir`. Compares after resolving
/// the deepest existing ancestor with `canonicalize`, so a symlink into the data dir is seen.
pub fn write_allowed(target: &Path, data_dir: &Path, own_dir: &Path) -> bool;

#[derive(Serialize)] #[serde(rename_all = "camelCase")]
pub struct FsEntry { pub name: String, pub is_dir: bool, pub is_file: bool, pub is_symlink: bool }
#[derive(Serialize)] #[serde(rename_all = "camelCase")]
pub struct FsStat { pub is_dir: bool, pub is_file: bool, pub is_symlink: bool, pub size: u64, pub modified_ms: Option<u64> }
#[derive(Serialize)] #[serde(rename_all = "camelCase")]
pub struct PluginPaths { pub plugin: String, pub home: String, pub temp: String }
```

Commands: `plugin_paths(id) -> PluginPaths`; `plugin_fs_read_text(id, path) -> String`; `plugin_fs_read_bytes(id, path) -> String` (base64); `plugin_fs_write_text(id, path, text)`; `plugin_fs_write_bytes(id, path, base64)`; `plugin_fs_list(id, path) -> Vec<FsEntry>` (sorted by name); `plugin_fs_stat(id, path) -> Option<FsStat>` (`None` when nothing is there; uses `symlink_metadata`); `plugin_fs_mkdir(id, path)` (creates parents); `plugin_fs_remove(id, path, recursive: bool)` (a non-empty directory without `recursive` is an error).

Rules: reads refuse a file larger than `MAX_FILE_BYTES` before reading it; `read_text` on invalid UTF-8 is the error `not valid UTF-8 text; use readBytes`; writes go to a uniquely named temp file in the target's directory, then rename (the pattern of `plugin_app::write_data_file`), and the parent directory must exist; write and remove check `write_allowed`; the error for a refused path is `Conduit's own data folder is off limits to plugins, apart from the plugin's own folder`; `gate` in safe mode answers `plugins are off for this launch`.

- [ ] **Step 1: Write the failing tests** (in `plugin_native.rs`; temp dirs as `std::env::temp_dir().join(format!("conduit-native-{}", uuid::Uuid::new_v4()))`, removed at the end)

```rust
#[test] fn expands_home_and_refuses_relative() {
    let home = Path::new("/home/u");
    assert_eq!(expand_path("~", home).unwrap(), PathBuf::from("/home/u"));
    assert_eq!(expand_path("~/notes/a.md", home).unwrap(), PathBuf::from("/home/u/notes/a.md"));
    assert!(expand_path("notes/a.md", home).is_err());
    assert!(expand_path("", home).is_err());
    assert!(expand_path("~other/x", home).is_err());
}
#[test] fn writes_into_the_data_dir_are_refused_except_the_plugins_own_folder() {
    // data/, data/plugins/me/, data/plugins/other/, outside/ created on disk
    assert!(write_allowed(&outside.join("a.txt"), &data, &own));
    assert!(write_allowed(&own.join("cache/a.txt"), &data, &own));          // parent does not exist yet
    assert!(!write_allowed(&data.join("state.json"), &data, &own));
    assert!(!write_allowed(&data.join("plugins/other/main.js"), &data, &own));
    assert!(!write_allowed(&data.join("new/deeper/x"), &data, &own));
}
#[cfg(unix)] #[test] fn a_symlink_into_the_data_dir_is_seen() {
    // outside/link -> data
    assert!(!write_allowed(&outside.join("link/state.json"), &data, &own));
}
#[test] fn text_round_trip_and_size_cap() { /* write_text_file then read_text_file equal; a file of MAX_FILE_BYTES + 1 is refused by read */ }
#[test] fn read_text_rejects_invalid_utf8() { /* bytes [0xff, 0xfe] -> Err containing "readBytes" */ }
#[test] fn list_is_sorted_and_stat_of_nothing_is_none() { /* b.txt, a/, -> ["a","b.txt"]; stat(missing) == None */ }
#[test] fn remove_needs_recursive_for_a_full_directory() { /* Err without, Ok with */ }
#[test] fn write_needs_an_existing_parent_and_leaves_no_temp_file() { /* Err; then after a good write no *.tmp remains */ }
```

Split each command into a thin wrapper (gate, expand, check) over a plain function taking paths (`read_text_file(&Path)`, `write_text_file(&Path, &str)`, …) so the tests need no `Store`. Add `gate` tests through a small pure `gate_decision(safe_mode: bool, runnable: Result<(), String>) -> Result<(), String>`: safe mode refuses even when runnable; a refusal from `require_runnable` is passed through.

- [ ] **Step 2: Run to see them fail** — `CARGO_BUILD_JOBS=4 cargo test --manifest-path src-tauri/Cargo.toml --lib plugin_native::` → compile error (module missing).
- [ ] **Step 3: Implement and register the commands.**
- [ ] **Step 4: Run** the same test filter, then `cargo fmt --manifest-path src-tauri/Cargo.toml` and `CARGO_BUILD_JOBS=4 cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` → all clean.
- [ ] **Step 5: Commit** — `feat(plugins): plugins can read and write files`

---

### Task 2: Programs

**Files:**
- Create: `src-tauri/src/plugin_proc.rs`
- Modify: `src-tauri/src/lib.rs` (module, managed state `Arc<PluginProcs>`, command registration, `ExitRequested`, `quit_app`, `prepare_for_update`), `src-tauri/src/menu.rs` (the quit path that calls `pty.kill_all()` then exits), `src-tauri/src/jobs.rs` (make `kill_tree` `pub(crate)` if it is not)

**Interfaces:**
- Consumes: `plugin_native::gate`, `plugin_native::expand_path`, `jobs::close_inherited_fds`, `jobs::kill_tree`, `pty::login_shell()`, `agent::posix_path_fallback()`, the `UserPath` and `NoWindow` traits.
- Produces:

```rust
pub const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
pub const DEFAULT_TIMEOUT_MS: u64 = 60_000;
pub const MAX_TIMEOUT_MS: u64 = 600_000;
pub const MAX_RUNNING_PER_PLUGIN: usize = 8;
pub const EVENT: &str = "plugin-proc";

#[derive(Deserialize, Default)] #[serde(rename_all = "camelCase", default)]
pub struct RunOpts { pub cwd: Option<String>, pub env: HashMap<String, String>, pub stdin: Option<String>, pub timeout_ms: Option<u64> }
#[derive(Serialize)] #[serde(rename_all = "camelCase")]
pub struct ExecResult { pub code: Option<i32>, pub stdout: String, pub stderr: String, pub timed_out: bool, pub truncated: bool }

pub struct PluginProcs { /* plugin id -> running processes */ }
impl PluginProcs {
    pub fn new() -> Self;
    pub fn kill_all_for(&self, plugin: &str);   // every exec and spawn of that plugin, with children
    pub fn kill_all(&self);                     // every plugin's
    pub fn running(&self, plugin: &str) -> usize;
}
/// The user's login-shell PATH, resolved once and cached for 5 minutes. Unix only; Windows uses `UserPath`.
#[cfg(unix)] pub fn user_path() -> Option<String>;
pub fn clamp_timeout(ms: Option<u64>) -> u64;                // default 60 000, capped at 600 000, minimum 100
pub fn valid_env_key(k: &str) -> bool;                       // non-empty, no '=' and no NUL
```

Commands: `plugin_exec(id, command, args: Vec<String>, opts: RunOpts) -> ExecResult`; `plugin_spawn(id, command, args, opts) -> String` (a process id `p1`, `p2`, … unique per run of Conduit); `plugin_proc_write(id, proc, data: String)`; `plugin_proc_kill(id, proc)`; `plugin_kill_all(id)`.

Rules:
- The program is run directly (`Command::new(command).args(args)`), never through a shell. `command` must not be empty. `cwd` goes through `expand_path`; absent means the plugin's own folder.
- `PATH` for the child: the plugin's `env.PATH` if given, else `user_path()` on unix (`<login shell> -i -l -c '<posix_path_fallback>printf "%s" "$PATH"'`, stdout taken after `agent::strip_job_control_noise`, the last line; fall back to the process `PATH` on failure), `.user_path()` on Windows.
- `exec`: stdin written then closed (or `Stdio::null()`); stdout and stderr each read on their own thread into a buffer that stops storing at `MAX_OUTPUT_BYTES` but keeps draining (so the child never blocks) and sets `truncated`; output is returned as lossy UTF-8; at the timeout the tree is killed and `timed_out` is true with whatever was read; a program that cannot be started is `Err("could not start <command>: <os error>")`.
- `spawn`: refused with `too many running processes (8)` at the limit; stdout and stderr chunks (at most 64 KiB each, lossy UTF-8) and the exit are emitted as the `plugin-proc` event with payload `{ plugin, proc, kind: "stdout" | "stderr" | "exit", data?: string, code?: number | null }`; the registry entry is removed on exit.
- Both register the child in `PluginProcs` for its lifetime, so `kill_all_for` reaches an `exec` in flight too.
- `plugin_proc_write` and `plugin_proc_kill` refuse a `proc` that does not belong to `id`.
- Exit paths: `PluginProcs::kill_all()` is called beside every existing `Jobs::kill_all` call (`ExitRequested`, `quit_app`, `prepare_for_update`) and on the `menu.rs` quit path.

- [ ] **Step 1: Write the failing tests** (`#[cfg(unix)]` for those that run programs; they use absolute `/bin/echo`, `/bin/cat`, `/bin/sleep`, `/bin/sh` so no `PATH` is needed; split the work into plain functions taking an `emit: &dyn Fn(Value)` so no `AppHandle` is needed; run them one at a time behind a module `static ONE_AT_A_TIME: Mutex<()>` as `tests/cli_jobs.rs` does, for the same fork race)

```rust
#[test] fn clamp_timeout_cases() { assert_eq!(clamp_timeout(None), 60_000); assert_eq!(clamp_timeout(Some(1)), 100); assert_eq!(clamp_timeout(Some(10_000_000)), 600_000); }
#[test] fn env_keys() { assert!(valid_env_key("FOO")); assert!(!valid_env_key("")); assert!(!valid_env_key("A=B")); assert!(!valid_env_key("A\0")); }
#[cfg(unix)] #[test] fn exec_returns_output_and_code() { /* /bin/sh -c 'printf out; printf err >&2; exit 3' -> code Some(3), "out", "err", !timed_out, !truncated */ }
#[cfg(unix)] #[test] fn exec_passes_stdin_and_args_verbatim() { /* /bin/cat with stdin "a b\n" -> "a b\n"; /bin/echo with args ["$HOME", "; rm -rf /"] prints them literally */ }
#[cfg(unix)] #[test] fn exec_times_out_and_kills_the_tree() { /* /bin/sh -c 'sleep 30 & sleep 30' with 300 ms -> timed_out within 3 s; the child pid no longer exists afterwards */ }
#[cfg(unix)] #[test] fn exec_caps_output_without_blocking() { /* /bin/sh -c 'head -c 6000000 /dev/zero' -> truncated, stdout.len() == MAX_OUTPUT_BYTES, returns */ }
#[test] fn exec_of_a_missing_program_is_an_error() { /* Err containing "could not start" */ }
#[cfg(unix)] #[test] fn spawn_streams_then_reports_exit_and_frees_the_slot() { /* /bin/sh -c 'echo one; echo two' -> events stdout…, then exit code 0; running("p") == 0 */ }
#[cfg(unix)] #[test] fn the_ninth_spawn_is_refused_and_kill_all_for_clears_them() { /* 8 x /bin/sleep 30 ok, 9th Err "too many"; kill_all_for -> running == 0 within 5 s, and another plugin's process survives */ }
#[cfg(unix)] #[test] fn write_reaches_stdin_and_a_foreign_proc_is_refused() { /* spawn /bin/cat; write "hi\n" -> stdout "hi\n"; write with another plugin id -> Err */ }
```

- [ ] **Step 2: Run to see them fail** — `CARGO_BUILD_JOBS=4 cargo test --manifest-path src-tauri/Cargo.toml --lib plugin_proc::` → compile error.
- [ ] **Step 3: Implement**, register, wire the exit paths.
- [ ] **Step 4: Run** the filter, then fmt and clippy as in Task 1 → clean.
- [ ] **Step 5: Commit** — `feat(plugins): plugins can run programs`

---

### Task 3: Network and secrets

**Files:**
- Create: `src-tauri/src/plugin_net.rs`
- Modify: `src-tauri/src/lib.rs` (module, command registration)

**Interfaces:**
- Consumes: `plugin_native::gate`, `store::data_dir()`, `machines::write_private`, the `NoWindow` trait.
- Produces:

```rust
pub const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;
pub const DEFAULT_HTTP_TIMEOUT_MS: u64 = 30_000;
pub const MAX_HTTP_TIMEOUT_MS: u64 = 300_000;
pub const MAX_REDIRECTS: u32 = 5;
pub const MAX_SECRET_BYTES: usize = 64 * 1024;

#[derive(Deserialize)] #[serde(rename_all = "camelCase")]
pub struct HttpRequest { pub url: String, #[serde(default)] pub method: Option<String>, #[serde(default)] pub headers: HashMap<String, String>,
                         #[serde(default)] pub body: Option<String>, #[serde(default)] pub timeout_ms: Option<u64>, #[serde(default)] pub response_type: Option<String> }
#[derive(Serialize)] #[serde(rename_all = "camelCase")]
pub struct HttpResponse { pub status: u16, pub headers: HashMap<String, String>, pub body: String, pub base64: bool }

pub fn check_url(url: &str) -> Result<(), String>;                   // http:// or https:// only, no whitespace or control characters
pub fn check_method(m: Option<&str>) -> Result<String, String>;      // default GET; letters only, upper-cased, at most 16
pub fn header_lines(headers: &HashMap<String, String>) -> Result<String, String>;   // "Name: value\n" per header; a name must be a token, a value has no CR/LF/NUL
pub fn curl_args(method: &str, url: &str, timeout_ms: u64, header_file: &Path, body_file: Option<&Path>, out_headers: &Path, out_body: &Path) -> Vec<String>;
pub fn parse_response_headers(raw: &str) -> (u16, HashMap<String, String>);   // the LAST header block (after redirects); names lower-cased
pub fn valid_secret_key(k: &str) -> bool;                            // ^[A-Za-z0-9._-]{1,64}$
pub fn secret_service(plugin_id: &str) -> String;                    // "Conduit plugin <id>"
```

Commands: `plugin_http(id, request: HttpRequest) -> HttpResponse`; `plugin_secret_set(id, key, value)`; `plugin_secret_get(id, key) -> Option<String>`; `plugin_secret_delete(id, key)`.

Rules:
- `curl_args` is exactly: `-sS`, `--proto`, `=http,https`, `--proto-redir`, `=http,https`, `-L`, `--max-redirs`, `5`, `--max-time`, `<seconds, rounded up>`, `--max-filesize`, `16777216`, `-X`, `<METHOD>`, `-H`, `@<header_file>`, [`--data-binary`, `@<body_file>`], `-D`, `<out_headers>`, `-o`, `<out_body>`, `--`, `<url>`. No value from the plugin is an argument on its own except the URL after `--`.
- The four files live in a fresh directory `data_dir()/plugin-tmp/<uuid>/`, created 0700 where the OS allows, written with `machines::write_private` (0600), and the directory is removed when the request ends, on every path.
- curl's exit code 63 (too large) is the error `the response is larger than 16 MiB`; 28 is `the request timed out`; any other failure is `request failed (curl <code>)`, with curl's stderr NOT included (it can echo the URL with credentials).
- `response_type` `"base64"` returns the body base64-encoded with `base64: true`; anything else returns lossy UTF-8 text.
- Secrets, macOS: `/usr/bin/security -i` with the sub-command written on stdin, as `machines.rs`'s keychain module does; the value is stored hex-encoded; service `secret_service(id)`, account = the key; `get` runs `find-generic-password -a <key> -s <service> -w` and hex-decodes; a missing item is `Ok(None)`. Because the key and service go into a `security -i` line, the key must pass `valid_secret_key` and the plugin id is already restricted to `[a-z0-9.-]`. Other platforms: every secrets command is `Err("Secrets are not available on this platform yet.")`.

- [ ] **Step 1: Write the failing tests** (no network, no keychain)

```rust
#[test] fn urls() { assert!(check_url("https://a.example/x?y=1").is_ok()); assert!(check_url("http://127.0.0.1:8080/").is_ok());
    for bad in ["file:///etc/passwd", "ftp://x", "-K/etc/passwd", "https://a b", "https://a\n-o/tmp/x", ""] { assert!(check_url(bad).is_err(), "{bad}"); } }
#[test] fn methods() { assert_eq!(check_method(None).unwrap(), "GET"); assert_eq!(check_method(Some("post")).unwrap(), "POST"); assert!(check_method(Some("GET -o x")).is_err()); assert!(check_method(Some("")).is_err()); }
#[test] fn headers_cannot_inject() { /* {"X-A": "1"} -> "X-A: 1\n"; a value with "\n", a name with ":" or a space, an empty name -> Err */ }
#[test] fn curl_args_are_fixed_and_the_url_follows_a_double_dash() { /* compare the whole vector for GET without a body and POST with one; args[len-2] == "--" */ }
#[test] fn takes_the_last_header_block() { /* "HTTP/1.1 301 Moved\r\nLocation: /b\r\n\r\nHTTP/2 200\r\nContent-Type: text/plain\r\nX-A: 1\r\n\r\n" -> (200, {"content-type": "text/plain", "x-a": "1"}) */ }
#[test] fn no_headers_is_status_zero() { assert_eq!(parse_response_headers("").0, 0); }
#[test] fn secret_keys() { assert!(valid_secret_key("api.token-1")); for bad in ["", "a b", "a\"b", "-s x", &"k".repeat(65)] { assert!(!valid_secret_key(bad)); } }
#[test] fn the_service_names_the_plugin() { assert_eq!(secret_service("linear"), "Conduit plugin linear"); }
#[cfg(not(target_os = "macos"))] #[test] fn secrets_are_unavailable_off_macos() { /* the inner set/get/delete fns return the exact message */ }
```

- [ ] **Step 2: Run to see them fail** — `CARGO_BUILD_JOBS=4 cargo test --manifest-path src-tauri/Cargo.toml --lib plugin_net::` → compile error.
- [ ] **Step 3: Implement** and register.
- [ ] **Step 4: Run** the filter, fmt, clippy → clean.
- [ ] **Step 5: Commit** — `feat(plugins): plugins can call the network and keep secrets`

---

### Task 4: The plugin-facing API

**Files:**
- Create: `src/plugins/app/native.ts`, `src/plugins/app/native.test.ts`
- Modify: `src/plugins/app/api.ts`, `src/plugins/app/host.ts`, `src/plugins/app/conduit.d.ts`, `src/plugins/index.ts` (one listener for the `plugin-proc` event)

**Interfaces:**
- Consumes: Tasks 1-3's commands and the `plugin-proc` event payload.
- Produces (`native.ts`, pure, no store or Tauri imports):

```ts
export interface ProcEvent { plugin: string; proc: string; kind: "stdout" | "stderr" | "exit"; data?: string; code?: number | null }
export interface ProcHandlers { stdout?: (chunk: string) => void; stderr?: (chunk: string) => void; exit?: (code: number | null) => void }
export class ProcRouter {
  add(plugin: string, proc: string, handlers: ProcHandlers): void;
  dispatch(e: ProcEvent, onError: (plugin: string, e: unknown) => void): void;   // a throwing handler is reported, never propagated; "exit" removes the entry
  dropPlugin(plugin: string): void;
  size(): number;
}
export function runOpts(o: unknown): { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: number };   // copies only those four keys, with their types checked; throws TypeError naming the bad field
```

- On the app object (`api.ts`), each call passing the plugin's own id:
  - `paths(): Promise<{ plugin: string; home: string; temp: string }>`
  - `fs: { readText(path), readBytes(path): Promise<Uint8Array>, writeText(path, text), writeBytes(path, bytes: Uint8Array), list(path), stat(path), mkdir(path), remove(path, opts?: { recursive?: boolean }) }`
  - `exec(command: string, args?: string[], opts?): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }>`
  - `spawn(command, args?, opts?): Promise<{ id: string; onStdout(fn): void; onStderr(fn): void; onExit(fn): void; write(data: string): Promise<void>; kill(): Promise<void> }>`
  - `http: { fetch(url: string, init?: { method?, headers?: Record<string,string>, body?: string, timeoutMs?: number, responseType?: "text" | "base64" }): Promise<{ status: number; headers: Record<string,string>; body: string; base64: boolean }> }`
  - `secrets: { get(key): Promise<string | null>; set(key, value): Promise<void>; delete(key): Promise<void> }`
- `host.ts` `stop(id)`: after `onunload` and `disposeAll`, `invoke("plugin_kill_all", { id })` and `procRouter.dropPlugin(id)`; errors reported, never thrown.
- `index.ts`: one `listen("plugin-proc", ...)` registered in `wireOnce` that calls `procRouter.dispatch`.
- `spawn` registers its handlers in the router BEFORE invoking `plugin_spawn`'s result is awaited is not possible (the id comes back from Rust): buffer events for an unknown `proc` of a known plugin for up to 2 s and replay them when the handle registers, so output printed immediately is not lost. Put that buffering in `ProcRouter` and test it.

- [ ] **Step 1: Write the failing tests** (`native.test.ts`)

```ts
it("routes chunks to the right process and forgets it on exit", () => { /* add a:p1; stdout "x" -> handler; exit 0 -> exit handler, size() 0 */ });
it("replays output that arrived before the handle registered", () => { /* dispatch stdout for a:p1; add a:p1 -> handler called with it */ });
it("a throwing handler is reported and does not stop the next event", () => { /* onError called once with "a" */ });
it("dropPlugin forgets only that plugin's processes and its buffered output", () => { /* a and ab both present; dropPlugin("a") leaves ab */ });
it("runOpts keeps the four keys and rejects wrong types", () => {
  expect(runOpts({ cwd: "/x", env: { A: "1" }, stdin: "s", timeoutMs: 5, extra: 1 })).toEqual({ cwd: "/x", env: { A: "1" }, stdin: "s", timeoutMs: 5 });
  expect(runOpts(undefined)).toEqual({});
  expect(() => runOpts({ cwd: 3 })).toThrow(/cwd/);
  expect(() => runOpts({ env: { A: 1 } })).toThrow(/env/);
  expect(() => runOpts({ timeoutMs: "5" })).toThrow(/timeoutMs/);
});
```

- [ ] **Step 2: Run to see them fail** — `pnpm test src/plugins/app/native.test.ts` → FAIL.
- [ ] **Step 3: Implement**; update `api.ts`, `host.ts`, `index.ts`, `conduit.d.ts`.
- [ ] **Step 4: Run** `pnpm test && pnpm exec tsc --noEmit && pnpm build` → PASS.
- [ ] **Step 5: Commit** — `feat(plugins): app.fs, app.exec, app.spawn, app.http and app.secrets`

---

### Task 5: Example, manual, end-to-end, docs

**Files:**
- Create: `examples/plugins/hello-native/manifest.json`, `main.js`, `README.md`; `e2e/plugin-native.e2e.ts`
- Modify: `src-tauri/resources/conduit-plugin/skills/conduit-plugins/SKILL.md`, `src/plugins/app/skill.test.ts`, `CHANGELOG.md`, `CLAUDE.md`

`hello-native` (`id: "hello-native"`, `name: "Hello native"`, `runtime: "app"`, `apiVersion: 1`, `minAppVersion` = the version in `package.json`): one command `Hello native: run` that (1) takes `await this.app.paths()`, (2) writes `hello.txt` with the text `written by a plugin` into its own folder with `fs.writeText` and reads it back, (3) runs `exec("/bin/echo", ["hello from exec"])` (on Windows `exec("cmd", ["/C", "echo hello from exec"])`, chosen by `navigator.platform`), (4) toasts `Native ok: <trimmed stdout> / <text read back>`. A second command `Hello native: off limits` builds the absolute path of `state.json` two folders above its own folder (`<paths.plugin>/../../state.json`, joined by hand into one absolute path), tries `fs.writeText` there, and toasts the error message it gets.

The manual gains a section per primitive with a short sample each, the limits from Global Constraints as plain numbers, and these rules: paths are absolute or start `~`; programs run without a shell, so no pipes or globs unless the plugin runs `sh -c` itself; a spawned process is killed when the plugin is turned off; never put a token in a command line, use `app.secrets` and an `Authorization` header; secrets work on macOS only for now; Conduit's own data folder cannot be written. `skill.test.ts` gains: every member of `fs`, `http`, `secrets` and `exec`/`spawn`/`paths` named in the manual exists in `conduit.d.ts`, each of those members is named in the manual, and each number in the manual's limits list equals the constant in the Rust source (read the `.rs` files as text and parse the `pub const` lines).

E2E (`e2e/plugin-native.e2e.ts`, modelled on `e2e/app-plugin.e2e.ts`; POSIX only, skip itself on Windows): approve `Hello native`; run `Hello native: run` from the palette and expect a toast containing `Native ok: hello from exec / written by a plugin`; `<e2eDataDir>/plugins/hello-native/hello.txt` exists with that text; run `Hello native: off limits` and expect a toast containing `off limits`; `<e2eDataDir>/state.json` was not modified by it (compare its bytes before and after); turn the plugin off; the log has no CSP violation line.

- [ ] **Step 1:** extend `skill.test.ts`, see it fail, write the manual sections until it passes.
- [ ] **Step 2:** write the example and the e2e spec.
- [ ] **Step 3:** docs. `CHANGELOG.md` under `## Unreleased`:

```
- **Added — plugins can use your computer.** A full-access plugin can now read and write
  files, run programs, call web services and keep secrets in the macOS Keychain. Programs
  it starts stop when the plugin is turned off or Conduit quits. Conduit's own settings
  folder stays off limits to it.
```

`CLAUDE.md`: a section `## Where plugin native access lives` covering the gate and why every command runs it; that programs run without a shell with the login-shell `PATH` resolved once and cached; the process registry and every exit path that kills it (name them); the fork-race rule for the tests; curl argument rules and the temp files; that secrets are macOS only and hex-stored; the data-folder write rule and that it is a guard against accidents, not containment (a plugin still has `invoke`); the limits table; that nothing here was compiled on Windows or Linux locally.
- [ ] **Step 4: Light gate** — `pnpm test && pnpm exec tsc --noEmit && pnpm build` → PASS. The controller runs the Rust gate, the e2e build and the three plugin specs.
- [ ] **Step 5: Commit** — `feat(plugins): example native plugin, manual sections, e2e and docs`

---

## Not in this plan

File watching (no watcher dependency; a plugin can poll `stat`), Linux and Windows secret stores, agent contributions (stage 4), the background process and install from a git URL (stage 5).

Changed at review, after this plan was written: `exec` and `spawn` share one limit of 8 running processes per plugin; a spawn handle has `end()` to close stdin; an `https` request follows only `https` redirects; curl runs with `-q` first so `~/.curlrc` is ignored; `plugin_proc_kill` and `plugin_kill_all` are not gated, so a plugin that stopped being runnable still has its programs ended.
