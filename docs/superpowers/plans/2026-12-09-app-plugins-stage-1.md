# App Plugins Stage 1 (Runtime) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A folder in `<dataDir>/plugins/` with `"runtime": "app"` loads inside the app window as trusted code, can add palette commands, listen to events, save its own data and reach the store, and is fully removed when turned off.

**Architecture:** Rust owns what may run: it validates the manifest, pins approval to a SHA-256 of the plugin's files, and hands the source to the window only when that hash still matches. The frontend wraps the CommonJS source in an ES module, loads it from a Blob URL (the CSP forbids `eval`), and gives it a `Plugin` base class whose every registration is a disposer. The existing Web Worker runtime stays as `"runtime": "worker"` and is not changed except to wire its dead `commands` permission.

**Tech Stack:** Rust (Tauri v2 commands, `sha2`), TypeScript, React 19, Zustand, vitest, WebdriverIO.

**Spec:** `docs/superpowers/specs/2026-12-09-app-plugins-design.md`. This plan covers "Stage 1. Runtime" only. Stages 2 to 5 get their own plans.

## Global Constraints

- Worktree: `.claude/worktrees/plugins`, branch `feat/plugins`. Never commit to `main`.
- Commits are Conventional Commits scoped `plugins`. No `Co-Authored-By` or any AI trailer.
- Do not touch the three version files. Add changelog bullets under `## Unreleased` only.
- The machine is memory constrained: run one heavy command at a time, prefix cargo with `CARGO_BUILD_JOBS=4`, and never start `pnpm tauri dev` or a second build while one runs.
- A Tauri command that reads a file is `#[tauri::command(async)]`.
- New `PluginRecord` and `PluginManifest` fields are `#[serde(default)]`; record fields are also skipped when empty, so a `state.json` with no app plugin is byte-for-byte what an older build writes.
- Plugin data never goes in `state.json`.
- No plugin code is ever mounted inside `.term-stack` or `RightColumn`.
- Nothing in this plan writes `selectedProjectId`, `selectedRootChatId`, `globalView`, `canvasOpen` or `centerMode`; `src/store.routeSeam.test.ts` fails on any such write. Reading them is fine. Nothing under `src/router/` is edited.
- New UI on the Plugins settings page uses Tailwind classes with the `tw:` prefix and the app's own `Dropdown`/`Button`/switch components; no native `<select>` or checkbox.
- `require` inside a plugin resolves exactly: `conduit`, `react`, `react-dom`, `react/jsx-runtime`, `zustand`, `@tauri-apps/api/core`, `@tauri-apps/api/event`.
- This build accepts `apiVersion` exactly `1`.
- `onload` is given 10 seconds. Developer-mode reload happens within about 2 seconds.
- Nothing logs plugin data, source or secrets. `app.log` writes through `reportError`/`diag` tagged with the plugin id.
- Rust must compile on macOS, Windows and Linux. No `#[cfg]` block is needed by this plan; do not add one.

## Review Focus

1. `main.js` edited after approval (by a person or an agent): on next load the plugin must not run and the page must ask again. Pinned in Task 2 (`bundle_refused_when_hash_moved`).
2. A manifest switched from `worker` to `app` while its record is already `enabled`: must need a fresh approval, never run on the old consent. Pinned in Task 2 (`worker_consent_does_not_cover_app`).
3. `onload` throws after it registered commands: every registration must be gone and the plugin shown as errored. Pinned in Task 4 (`failed onload disposes what it registered`).
4. `data.json` is not valid JSON, or `saveData` is given something that cannot be serialised: `loadData` answers `null`, `saveData` rejects, neither takes the window down. Pinned in Task 2 (`unreadable_data_reads_as_none`) and Task 4.
5. A second (profile) window opens: worker plugins must not start twice, app plugins must start in it. Pinned in Task 5 (`boot plan per window`).

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src-tauri/src/plugins.rs` (modify) | New manifest/record fields, validation, content hash |
| `src-tauri/src/plugin_app.rs` (create) | Approval, bundle hand-out, data file, boot state and crash marker |
| `src-tauri/src/lib.rs` (modify) | `mod plugin_app;` and command registration |
| `src/extensions/registry.ts` (create) | The extension registry; `commands` is its only point in this stage |
| `src/plugins/app/requireShim.ts` (create) | `wrapSource`, `makeRequire` |
| `src/plugins/app/events.ts` (create) | `AppEvents` emitter |
| `src/plugins/app/hotkeys.ts` (create) | Hotkey parsing and matching |
| `src/plugins/app/plugin.ts` (create) | `Plugin` base class and its disposer bookkeeping |
| `src/plugins/app/boot.ts` (create) | Pure decisions: what starts in this window, in what order |
| `src/plugins/app/api.ts` (create) | Builds the `app` object from the store, Tauri and the registry |
| `src/plugins/app/host.ts` (create) | `appPluginHost`: load, unload, reload, timeout, crash marker |
| `src/plugins/index.ts`, `src/plugins/host.ts`, `src/plugins/types.ts` (modify) | Split boot by runtime, feed app events, worker `commands` wiring |
| `src/store.ts`, `src/App.tsx` (modify) | Plugin actions for the app runtime; boot in every window |
| `src/components/CommandPalette.tsx` (modify) | Append registry commands |
| `src/components/PluginsPanel.tsx`, `AppPluginConsentDialog.tsx` (modify/create) | Approval, developer switch, safe mode, crash notice |
| `src/plugins/app/conduit.d.ts` (create) | Types a plugin author compiles against |
| `examples/plugins/hello-app/` (create) | Example and e2e fixture |
| `e2e/app-plugin.e2e.ts` (create) | The one end-to-end spec |

---

### Task 1: Manifest fields, validation and content hash (Rust)

**Files:**
- Modify: `src-tauri/src/plugins.rs`

**Interfaces:**
- Produces:
  - `PluginManifest.runtime: String` (serde default `"worker"`), `PluginManifest.api_version: Option<u32>` (JSON `apiVersion`)
  - `PluginRecord.consented_hash: String`, `PluginRecord.dev: bool` (both `#[serde(default, skip_serializing_if = ...)]`)
  - `pub const APP_API_VERSION: u32 = 1;`
  - `pub fn is_app_runtime(m: &PluginManifest) -> bool`
  - `pub fn content_hash(manifest: &[u8], main: &[u8], styles: &[u8]) -> String` (lowercase hex SHA-256)
  - `pub struct Bundle { pub manifest_raw: Vec<u8>, pub source: String, pub styles: String, pub hash: String }`
  - `pub fn read_bundle(dir: &Path) -> Result<Bundle, String>` (reads `manifest.json`, the manifest's `main`, and `styles.css`, absent styles = empty; the hash is over the bytes it returns)
  - `PluginDescriptor.content_hash: String` (JSON `contentHash`; empty when the bundle cannot be read)

- [ ] **Step 1: Write the failing tests** in the existing `mod tests`

```rust
fn app() -> PluginManifest {
    parse_manifest(r#"{"id":"hello","name":"Hello","version":"1.0.0",
        "minAppVersion":"0.14.0","runtime":"app","apiVersion":1}"#).unwrap()
}

#[test]
fn runtime_defaults_to_worker() {
    assert_eq!(good().runtime, "worker");
    assert!(!is_app_runtime(&good()));
    assert!(is_app_runtime(&app()));
}

#[test]
fn app_manifest_is_valid() {
    assert!(validate_manifest(&app(), "hello", "0.14.0").is_empty());
}

#[test]
fn unknown_runtime_is_a_problem() {
    let mut m = app(); m.runtime = "native".into();
    assert!(validate_manifest(&m, "hello", "0.14.0").iter().any(|s| s.contains("runtime")));
}

#[test]
fn app_runtime_needs_api_version_one() {
    let mut m = app(); m.api_version = None;
    assert!(validate_manifest(&m, "hello", "0.14.0").iter().any(|s| s.contains("apiVersion")));
    m.api_version = Some(2);
    assert!(validate_manifest(&m, "hello", "0.14.0").iter().any(|s| s.contains("needs a newer Conduit")));
}

#[test]
fn app_runtime_ignores_permissions_and_hooks() {
    let mut m = app();
    m.permissions = vec!["read:everything".into()];
    m.contributes.hooks = vec!["session.start".into()];
    assert!(validate_manifest(&m, "hello", "0.14.0").is_empty());
}

#[test]
fn hash_moves_with_each_file_and_with_the_split() {
    let h = content_hash(b"m", b"ab", b"c");
    assert_eq!(h.len(), 64);
    assert_ne!(h, content_hash(b"m", b"ab", b"d"));
    assert_ne!(h, content_hash(b"m", b"a", b"bc")); // lengths are hashed, so moving a byte across files changes it
    assert_eq!(content_hash(b"m", b"ab", b""), content_hash(b"m", b"ab", b""));
}

#[test]
fn record_without_app_fields_serializes_as_before() {
    let r = PluginRecord { id: "x".into(), enabled: true, ..Default::default() };
    let json = serde_json::to_string(&r).unwrap();
    assert!(!json.contains("consentedHash") && !json.contains("dev"));
    let old: PluginRecord = serde_json::from_str(r#"{"id":"x","enabled":true}"#).unwrap();
    assert_eq!(old.consented_hash, "");
    assert!(!old.dev);
}

#[test]
fn read_bundle_treats_missing_styles_as_empty() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("manifest.json"), r#"{"id":"hello","name":"H","version":"1.0.0","minAppVersion":"0.1.0","runtime":"app","apiVersion":1}"#).unwrap();
    std::fs::write(dir.path().join("main.js"), "module.exports = {}").unwrap();
    let b = read_bundle(dir.path()).unwrap();
    assert_eq!(b.styles, "");
    assert_eq!(b.hash, content_hash(&b.manifest_raw, b.source.as_bytes(), b""));
}
```

If `tempfile` is not already a dev-dependency (`grep tempfile src-tauri/Cargo.toml`), use the temp-dir helper the other test modules in `src-tauri/src` use instead; do not add a dependency.

- [ ] **Step 2: Run to see them fail**

Run: `CARGO_BUILD_JOBS=4 cargo test --manifest-path src-tauri/Cargo.toml plugins::`
Expected: compile errors for the missing fields and functions.

- [ ] **Step 3: Implement**

Hash input, in order, for each of manifest, main, styles: the length as 8 bytes little-endian, then the bytes. In `validate_manifest`, for an app runtime skip the permission and hook loops; the `apiVersion` problems are worded `"runtime 'app' requires apiVersion"` and `"apiVersion {n} needs a newer Conduit"`; an unknown runtime is `"unknown runtime '{x}'"`. `read_descriptor` fills `content_hash` from `read_bundle`.

- [ ] **Step 4: Run to see them pass**

Run: `CARGO_BUILD_JOBS=4 cargo test --manifest-path src-tauri/Cargo.toml plugins::`
Expected: all `plugins::tests` pass.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/plugins.rs
git commit -m "feat(plugins): app runtime manifest fields and content hash"
```

---

### Task 2: Approval, bundle hand-out, data file and boot state (Rust)

**Files:**
- Create: `src-tauri/src/plugin_app.rs`
- Modify: `src-tauri/src/lib.rs` (add `mod plugin_app;`, register the commands beside the `plugins::` ones)
- Modify: `src-tauri/src/plugins.rs` (`remove_plugin` and `set_plugin_enabled(false)` leave `consented_hash` alone; nothing else)

**Interfaces:**
- Consumes: `plugins::{read_bundle, Bundle, is_app_runtime, parse_manifest, validate_manifest, plugins_dir, is_valid_id, PluginRecord}`, `Store::update_plugin_record`, `Store::list_plugins`.
- Produces (Tauri commands, all `#[tauri::command(async)]`, JSON camelCase):
  - `approve_app_plugin(id) -> Result<(), String>`: reads the bundle, refuses a non-app or invalid manifest, sets `consented_hash`, `consented_version`, `enabled = true`.
  - `read_app_plugin(id) -> Result<AppBundle, String>` where `AppBundle { source, styles, hash }`.
  - `set_plugin_dev(id, dev: bool) -> Result<(), String>`
  - `app_plugin_hash(id) -> Result<String, String>` (current hash on disk, for the developer-mode poll)
  - `plugin_load_data(id) -> Result<Option<String>, String>`, `plugin_save_data(id, json: String) -> Result<(), String>`
  - `plugin_boot_state() -> BootState` where `BootState { safe_mode: bool, crashed: Option<String> }`
  - `plugin_loading_mark(id)`, `plugin_loading_clear()`, `plugin_safe_restart()` (writes `.safe-once`)
- Produces (pure, tested):
  - `pub enum Refusal { NotApp, Invalid, Disabled, NeedsApproval }` with `fn message(&self) -> &'static str`
  - `pub fn may_run(m: &PluginManifest, problems: &[String], rec: Option<&PluginRecord>, hash: &str) -> Result<(), Refusal>`
  - `pub fn boot_decision(env_safe: bool, safe_once: bool, loading_marker: Option<&str>) -> BootState`
  - `pub const MAX_DATA_BYTES: usize = 8 * 1024 * 1024;`

Rules the tests pin: `may_run` is `Ok` only when the manifest is an app runtime with no problems, the record is enabled, and (`rec.dev` or `rec.consented_hash == hash` with a non-empty hash). `read_app_plugin` calls `read_bundle` once and checks `may_run` against that same bundle's hash, so what was checked is what is returned. `plugin_boot_state` is computed once per process (`OnceLock`): it reads `CONDUIT_SAFE_MODE` (anything but empty, `0`, `false`), consumes `<plugins>/.safe-once`, and if `<plugins>/.loading` exists it sets that plugin's record `enabled = false`, deletes the marker and reports the id. The marker file holds one plugin id as plain text; an id that fails `is_valid_id` is ignored and the file deleted. `plugin_save_data` validates that `json` parses, refuses more than `MAX_DATA_BYTES`, and writes `<plugin dir>/data.json` through a temp file and rename. `plugin_load_data` answers `None` for a missing or unparseable file. Both refuse a plugin for which `may_run` fails.

- [ ] **Step 1: Write the failing tests** in `plugin_app.rs`

```rust
fn app_manifest() -> PluginManifest { /* runtime "app", apiVersion 1, id "hello" */ }
fn rec(enabled: bool, hash: &str, dev: bool) -> PluginRecord { /* id "hello" */ }

#[test]
fn approved_matching_hash_may_run() {
    assert!(may_run(&app_manifest(), &[], Some(&rec(true, "abc", false)), "abc").is_ok());
}
#[test]
fn bundle_refused_when_hash_moved() {
    assert!(matches!(may_run(&app_manifest(), &[], Some(&rec(true, "abc", false)), "xyz"), Err(Refusal::NeedsApproval)));
}
#[test]
fn worker_consent_does_not_cover_app() {
    // enabled as a worker plugin earlier: consented_hash is empty
    assert!(matches!(may_run(&app_manifest(), &[], Some(&rec(true, "", false)), "abc"), Err(Refusal::NeedsApproval)));
}
#[test]
fn dev_mode_skips_the_hash_but_not_the_switch() {
    assert!(may_run(&app_manifest(), &[], Some(&rec(true, "abc", true)), "xyz").is_ok());
    assert!(matches!(may_run(&app_manifest(), &[], Some(&rec(false, "abc", true)), "xyz"), Err(Refusal::Disabled)));
}
#[test]
fn no_record_problems_or_worker_runtime_refuse() {
    assert!(matches!(may_run(&app_manifest(), &[], None, "abc"), Err(Refusal::Disabled)));
    assert!(matches!(may_run(&app_manifest(), &["bad".into()], Some(&rec(true, "abc", false)), "abc"), Err(Refusal::Invalid)));
    let mut w = app_manifest(); w.runtime = "worker".into();
    assert!(matches!(may_run(&w, &[], Some(&rec(true, "abc", false)), "abc"), Err(Refusal::NotApp)));
}
#[test]
fn boot_decision_cases() {
    assert_eq!(boot_decision(false, false, None), BootState { safe_mode: false, crashed: None });
    assert!(boot_decision(true, false, None).safe_mode);
    assert!(boot_decision(false, true, None).safe_mode);
    assert_eq!(boot_decision(false, false, Some("hello")).crashed.as_deref(), Some("hello"));
    assert_eq!(boot_decision(false, false, Some("../x")).crashed, None);
}
#[test]
fn unreadable_data_reads_as_none() {
    // write "not json" to a temp plugin dir's data.json, call the inner read fn
    assert_eq!(read_data_file(&dir), None);
}
#[test]
fn data_round_trips_and_refuses_bad_or_oversized_json() {
    assert!(write_data_file(&dir, r#"{"a":1}"#).is_ok());
    assert_eq!(read_data_file(&dir).as_deref(), Some(r#"{"a":1}"#));
    assert!(write_data_file(&dir, "{").is_err());
    assert!(write_data_file(&dir, &format!("\"{}\"", "x".repeat(MAX_DATA_BYTES))).is_err());
}
```

`read_data_file(dir: &Path) -> Option<String>` and `write_data_file(dir: &Path, json: &str) -> Result<(), String>` are the file halves of the two data commands.

- [ ] **Step 2: Run to see them fail**

Run: `CARGO_BUILD_JOBS=4 cargo test --manifest-path src-tauri/Cargo.toml plugin_app::`
Expected: FAIL to compile, module missing.

- [ ] **Step 3: Implement `plugin_app.rs` and register the commands in `lib.rs`**

- [ ] **Step 4: Run to see them pass, then lint**

Run: `CARGO_BUILD_JOBS=4 cargo test --manifest-path src-tauri/Cargo.toml plugin_app:: && cargo fmt --manifest-path src-tauri/Cargo.toml && CARGO_BUILD_JOBS=4 cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings`
Expected: tests pass, clippy clean.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/plugin_app.rs src-tauri/src/lib.rs src-tauri/src/plugins.rs
git commit -m "feat(plugins): approval pinned to contents, data file, boot state"
```

---

### Task 3: Extension registry and palette merge

**Files:**
- Create: `src/extensions/registry.ts`, `src/extensions/registry.test.ts`
- Modify: `src/components/CommandPalette.tsx`

**Interfaces:**
- Produces:

```ts
import type { Command } from "../commands";
export interface CommandEntry extends Omit<Command, "run"> { run: () => void; order?: number; hotkey?: string }
export interface Points { commands: CommandEntry }
export type Point = keyof Points;
export function register<P extends Point>(point: P, entry: Points[P]): () => void;
export function list<P extends Point>(point: P): readonly Points[P][];
export function subscribe(point: Point, onChange: () => void): () => void;
export function resetForTests(): void;
```

- [ ] **Step 1: Write the failing tests**

```ts
it("lists what was registered, in order, then registration order", () => {
  register("commands", { id: "b", label: "B", run() {}, order: 2 });
  register("commands", { id: "a", label: "A", run() {}, order: 1 });
  register("commands", { id: "c", label: "C", run() {} });
  expect(list("commands").map((c) => c.id)).toEqual(["a", "b", "c"]);
});
it("a disposer removes exactly its entry and is safe to call twice", () => {
  const off = register("commands", { id: "a", label: "A", run() {} });
  register("commands", { id: "b", label: "B", run() {} });
  off(); off();
  expect(list("commands").map((c) => c.id)).toEqual(["b"]);
});
it("refuses a duplicate id", () => {
  register("commands", { id: "a", label: "A", run() {} });
  expect(() => register("commands", { id: "a", label: "A2", run() {} })).toThrow(/already registered/);
});
it("keeps the same array until something changes, and tells subscribers", () => {
  const seen = vi.fn(); const off = subscribe("commands", seen);
  const before = list("commands");
  expect(list("commands")).toBe(before);
  register("commands", { id: "a", label: "A", run() {} });
  expect(seen).toHaveBeenCalledTimes(1);
  expect(list("commands")).not.toBe(before);
  off();
});
```

Call `resetForTests()` in `beforeEach`. Entries with no `order` sort after every entry that has one.

- [ ] **Step 2: Run to see them fail**

Run: `pnpm test src/extensions/registry.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `registry.ts`** (no import from `store.ts`).

- [ ] **Step 4: Append registry commands in the palette**

In `CommandPalette.tsx`, after `buildCommands(onClose)` builds the built-in list, append `list("commands")` mapped so each `run` closes the palette first, with `section` defaulting to `"Plugins"`. Built-in commands keep their order and come first. Do not convert the built-ins to registry entries in this stage.

- [ ] **Step 5: Run tests and typecheck**

Run: `pnpm test src/extensions && pnpm exec tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 6: Commit**

```bash
git add src/extensions src/components/CommandPalette.tsx
git commit -m "feat(plugins): extension registry with a commands point"
```

---

### Task 4: The pure runtime pieces

**Files:**
- Create: `src/plugins/app/requireShim.ts`, `events.ts`, `hotkeys.ts`, `plugin.ts`, each with a colocated `.test.ts`

**Interfaces:**
- Consumes: `register` from `src/extensions/registry.ts`.
- Produces:

```ts
// requireShim.ts
export const HOST_MODULES = ["conduit", "react", "react-dom", "react/jsx-runtime", "zustand", "@tauri-apps/api/core", "@tauri-apps/api/event"] as const;
export function makeRequire(modules: Record<string, unknown>): (name: string) => unknown;   // throws `Cannot require "<name>" in a Conduit plugin` for anything not provided
export function wrapSource(source: string, id: string): string;  // an ES module: `export default function (module, exports, require) {\n<source>\n}\n//# sourceURL=conduit-plugin://<id>/main.js`
export function pickExport(moduleExports: unknown): unknown;      // `module.exports.default` when present, else `module.exports`

// events.ts
export type AppEventName = "session.start" | "session.stop" | "session.rename" | "session.status" | "hook" | "fleet.spawn" | "project.change" | "layout.change" | "route.change";
export class AppEvents {
  on(name: AppEventName, fn: (payload: unknown) => void): () => void;
  emit(name: AppEventName, payload: unknown, onError?: (e: unknown) => void): void;  // a throwing listener is reported to onError and the rest still run
}

// hotkeys.ts
export interface Hotkey { mod: boolean; shift: boolean; alt: boolean; key: string }
export function parseHotkey(text: string): Hotkey | null;        // "Mod+Shift+L"; Mod = Cmd on macOS, Ctrl elsewhere; null when there is no non-modifier key or an unknown token
export function matchesHotkey(h: Hotkey, e: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }, isMac: boolean): boolean;

// plugin.ts
export interface PluginApp { /* built in Task 5; here only what Plugin calls */
  events: AppEvents;
  loadData(id: string): Promise<unknown>;
  saveData(id: string, value: unknown): Promise<void>;
}
export interface PluginCommand { id: string; label: string; section?: string; hotkey?: string; run: () => void }
export class Plugin {
  constructor(app: PluginApp, manifest: { id: string; name: string; version: string });
  readonly app: PluginApp; readonly manifest: { id: string; name: string; version: string };
  onload(): void | Promise<void>;       // default no-op
  onunload(): void | Promise<void>;     // default no-op
  register(dispose: () => void): void;
  registerEvent(off: () => void): void; // same as register; Obsidian's name
  addCommand(c: PluginCommand): void;   // registry id is `<pluginId>:<c.id>`
  loadData(): Promise<unknown>;
  saveData(value: unknown): Promise<void>;
}
export function disposeAll(p: Plugin): void;                       // runs disposers newest first; one throwing does not stop the rest
export async function runOnload(p: Plugin, timeoutMs: number): Promise<"loaded" | "slow" | { error: unknown }>;
```

`runOnload` answers `"slow"` when `onload` has not settled by `timeoutMs` (the plugin stays loaded) and `{ error }` after calling `disposeAll` when `onload` throws or rejects.

- [ ] **Step 1: Write the failing tests** (one file per module)

```ts
// requireShim.test.ts
it("resolves host modules and refuses others by name", () => {
  const req = makeRequire({ react: 1 });
  expect(req("react")).toBe(1);
  expect(() => req("fs")).toThrow('Cannot require "fs" in a Conduit plugin');
});
it("wraps the source as a default-exported function with a source url", () => {
  const w = wrapSource("module.exports = 1", "hello");
  expect(w.startsWith("export default function (module, exports, require) {\n")).toBe(true);
  expect(w).toContain("//# sourceURL=conduit-plugin://hello/main.js");
});
it("prefers a default export", () => {
  class A {}
  expect(pickExport({ default: A })).toBe(A);
  expect(pickExport(A)).toBe(A);
});

// events.test.ts
it("a throwing listener does not stop the others", () => {
  const ev = new AppEvents(); const seen: unknown[] = []; const errs: unknown[] = [];
  ev.on("hook", () => { throw new Error("x"); });
  ev.on("hook", (p) => seen.push(p));
  ev.emit("hook", 1, (e) => errs.push(e));
  expect(seen).toEqual([1]); expect(errs).toHaveLength(1);
});
it("off removes the listener", () => {
  const ev = new AppEvents(); const fn = vi.fn(); const off = ev.on("hook", fn); off();
  ev.emit("hook", 1); expect(fn).not.toHaveBeenCalled();
});

// hotkeys.test.ts
it("parses and matches per platform", () => {
  const h = parseHotkey("Mod+Shift+L")!;
  expect(h).toEqual({ mod: true, shift: true, alt: false, key: "l" });
  expect(matchesHotkey(h, { key: "L", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, true)).toBe(true);
  expect(matchesHotkey(h, { key: "L", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, false)).toBe(false);
  expect(matchesHotkey(h, { key: "l", metaKey: false, ctrlKey: true, shiftKey: true, altKey: false }, false)).toBe(true);
  expect(matchesHotkey(h, { key: "l", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, true)).toBe(false);
});
it("rejects a hotkey with no key or an unknown word", () => {
  expect(parseHotkey("Mod+Shift")).toBeNull();
  expect(parseHotkey("Hyper+L")).toBeNull();
  expect(parseHotkey("")).toBeNull();
});

// plugin.test.ts  (resetForTests() the registry in beforeEach; fakeApp() has an AppEvents and in-memory loadData/saveData)
it("namespaces command ids and removes them on dispose", () => {
  const p = new Plugin(fakeApp(), { id: "hello", name: "Hello", version: "1.0.0" });
  p.addCommand({ id: "open", label: "Open", run() {} });
  expect(list("commands").map((c) => c.id)).toEqual(["hello:open"]);
  disposeAll(p);
  expect(list("commands")).toEqual([]);
});
it("failed onload disposes what it registered", async () => {
  class Bad extends Plugin { onload() { this.addCommand({ id: "a", label: "A", run() {} }); throw new Error("boom"); } }
  const r = await runOnload(new Bad(fakeApp(), m), 10_000);
  expect(r).toMatchObject({ error: expect.any(Error) });
  expect(list("commands")).toEqual([]);
});
it("a slow onload is reported and keeps its registrations", async () => {
  class Slow extends Plugin { onload() { this.addCommand({ id: "a", label: "A", run() {} }); return new Promise<void>(() => {}); } }
  expect(await runOnload(new Slow(fakeApp(), m), 5)).toBe("slow");
  expect(list("commands")).toHaveLength(1);
});
it("one throwing disposer does not strand the rest", () => {
  const p = new Plugin(fakeApp(), m); const ran: number[] = [];
  p.register(() => ran.push(1)); p.register(() => { throw new Error("x"); }); p.register(() => ran.push(3));
  disposeAll(p);
  expect(ran).toEqual([3, 1]);
});
it("saveData rejects a value that cannot be serialised", async () => {
  const p = new Plugin(fakeApp(), m); const loop: Record<string, unknown> = {}; loop.self = loop;
  await expect(p.saveData(loop)).rejects.toThrow();
});
it("events registered through registerEvent stop on dispose", () => {
  const app = fakeApp(); const p = new Plugin(app, m); const fn = vi.fn();
  p.registerEvent(app.events.on("hook", fn)); disposeAll(p);
  app.events.emit("hook", 1); expect(fn).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run to see them fail**

Run: `pnpm test src/plugins/app`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement the four modules.** None may import `store.ts` or `@tauri-apps/*`. `Plugin.saveData` serialises with `JSON.stringify` itself (so a cycle rejects before anything is sent) and passes the parsed-back value on.

- [ ] **Step 4: Run to see them pass**

Run: `pnpm test src/plugins/app && pnpm exec tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/plugins/app
git commit -m "feat(plugins): require shim, events, hotkeys and the Plugin base class"
```

---

### Task 5: Host, boot and wiring

**Files:**
- Create: `src/plugins/app/boot.ts`, `boot.test.ts`, `api.ts`, `host.ts`
- Modify: `src/plugins/types.ts`, `src/plugins/index.ts`, `src/store.ts`, `src/App.tsx`

**Interfaces:**
- Consumes: Task 2's commands; Task 4's `wrapSource`, `makeRequire`, `pickExport`, `Plugin`, `runOnload`, `disposeAll`, `AppEvents`, `parseHotkey`, `matchesHotkey`; Task 3's `list`.
- Produces:

```ts
// types.ts additions
export type PluginRuntime = "worker" | "app";
// PluginManifest gains: runtime?: PluginRuntime; apiVersion?: number
// PluginRecord gains: consentedHash?: string; dev?: boolean
// PluginDescriptor gains: contentHash: string
// PluginRuntimeStatus gains: "needs-approval"
export function runtimeOf(d: PluginDescriptor): PluginRuntime;   // "worker" unless the manifest says "app"

// boot.ts (pure)
export interface BootState { safeMode: boolean; crashed: string | null }
export interface BootPlan { worker: string[]; app: string[]; needsApproval: string[] }
export function bootPlan(descs: PluginDescriptor[], boot: BootState, isMainWindow: boolean): BootPlan;
export function approvalState(d: PluginDescriptor): "ok" | "needs-approval" | "off";

// host.ts
export const appPluginHost: {
  start(desc: PluginDescriptor, opts: { marker: boolean }): Promise<void>;
  stop(id: string): Promise<void>;
  stopAll(): Promise<void>;
  status(id: string): "running" | "errored" | "stopped";
  errorOf(id: string): string | null;
  subscribe(fn: () => void): () => void;
};

// index.ts
export async function initPlugins(isMainWindow: boolean): Promise<BootState>;
export const appEvents: AppEvents;
```

`bootPlan` rules: safe mode starts nothing. Otherwise `worker` holds enabled, problem-free worker plugins and only when `isMainWindow`; `app` holds enabled, problem-free app plugins whose `approvalState` is `"ok"`, in every window; `needsApproval` holds enabled app plugins whose hash moved. Both lists are sorted by id. `approvalState`: `"off"` when not enabled; `"ok"` when `record.dev` or `record.consentedHash` is non-empty and equals `contentHash`; else `"needs-approval"`.

`host.start`: when `opts.marker`, `invoke("plugin_loading_mark", { id })`; `invoke("read_app_plugin", { id })` (a refusal marks the plugin stopped, never errored); add `<style data-plugin="<id>">`; `import()` a Blob URL of `wrapSource`, then revoke it; call the default export with `module`, `exports`, `makeRequire(...)`; `pickExport`; the export must be a class extending `Plugin` (anything else is the error `"main.js must export a class that extends Plugin"`); `runOnload(instance, 10_000)`; clear the marker when it settles, including on `"slow"` and on error. Plugins start one at a time, awaited in list order. `stop` awaits `onunload` (errors logged), then `disposeAll`, then removes the style element. An error in `onload` is kept for `errorOf` and logged through `reportError` with the plugin id.

`api.ts` builds one `app` per plugin: `store` (`useStore`), `invoke`, `router` (the lazy `router` from `src/router/history.ts`), `events` (`appEvents`), `toast` (the store's existing toast action), `notify` (`invoke("notify_user", ...)`), `log(message)`, `window: { isMain }`, `loadData`/`saveData` over Task 2's commands (`loadData` parses and answers `null` for nothing). `require("conduit")` returns `{ Plugin }`.

- [ ] **Step 1: Write the failing tests** (`boot.test.ts`)

```ts
const d = (id: string, runtime: "worker" | "app", rec: Partial<PluginRecord> | null, hash = "h", problems: string[] = []) => /* a PluginDescriptor */;

it("boot plan per window", () => {
  const descs = [d("w", "worker", { enabled: true }), d("a", "app", { enabled: true, consentedHash: "h" })];
  expect(bootPlan(descs, { safeMode: false, crashed: null }, true)).toEqual({ worker: ["w"], app: ["a"], needsApproval: [] });
  expect(bootPlan(descs, { safeMode: false, crashed: null }, false)).toEqual({ worker: [], app: ["a"], needsApproval: [] });
});
it("safe mode starts nothing", () => {
  expect(bootPlan([d("a", "app", { enabled: true, consentedHash: "h" })], { safeMode: true, crashed: null }, true)).toEqual({ worker: [], app: [], needsApproval: [] });
});
it("a moved hash needs approval, developer mode does not", () => {
  expect(bootPlan([d("a", "app", { enabled: true, consentedHash: "old" })], ok, true).needsApproval).toEqual(["a"]);
  expect(bootPlan([d("a", "app", { enabled: true, consentedHash: "old", dev: true })], ok, true).app).toEqual(["a"]);
});
it("an enabled record with no consented hash is not approval", () => {
  expect(approvalState(d("a", "app", { enabled: true }))).toBe("needs-approval");
  expect(approvalState(d("a", "app", { enabled: true }, ""))).toBe("needs-approval");
});
it("disabled, missing record, or problems start nothing", () => {
  const plan = bootPlan([d("a", "app", { enabled: false, consentedHash: "h" }), d("b", "app", null), d("c", "app", { enabled: true, consentedHash: "h" }, "h", ["bad"])], ok, true);
  expect(plan).toEqual({ worker: [], app: [], needsApproval: [] });
});
```

- [ ] **Step 2: Run to see them fail**

Run: `pnpm test src/plugins/app/boot.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `boot.ts`, the `types.ts` additions, `api.ts` and `host.ts`.**

- [ ] **Step 4: Wire it**

- `index.ts`: `initPlugins(isMainWindow)` refreshes plugins, calls `plugin_boot_state`, computes `bootPlan`, starts worker plugins through the existing `pluginHost` and app plugins through `appPluginHost` (marker only when `isMainWindow`), and returns the boot state. `feedHook` also emits `appEvents.emit("hook", p)` with the payload as received, before sanitising; `feedSession` and `feedFleet` also emit their app event. Add one `useStore.subscribe` that emits `session.status` `{ id, status }` when a `live[id].status` changes, `project.change` `{ projectId }` when `selectedProjectId` changes, and `layout.change` `{ projectId }` when a `layouts[projectId]` object changes identity. Add one subscription to the router in `src/router/history.ts` that emits `route.change` `{ route }` with the current `Route` whenever it changes.
- `index.ts` also installs one `window` `keydown` listener in the capture phase (so it runs before xterm's) that runs the first registry command whose `hotkey` matches and calls `preventDefault` and `stopPropagation` for it.
- `App.tsx` (the `initPlugins()` call after `load()`, line 217 at the time of writing): call `initPlugins(isMain)` in every window and keep the returned state in the store (`pluginBoot`). The `feedHook` and `feedFleet` call sites stay where they are; worker delivery is unaffected because worker plugins are only started in the main window.
- `store.ts`: add `pluginBoot: BootState | null`; `approveAppPlugin(id)` (`approve_app_plugin`, refresh, `appPluginHost.start`); `setPluginDev(id, dev)`; make `disablePlugin`, `removePlugin` and the all-plugins switch stop through whichever host `runtimeOf` names. The existing `enablePlugin` stays for worker plugins.
- Developer mode: in `index.ts`, one 1500 ms interval that, for each running plugin whose record has `dev`, calls `app_plugin_hash` and on a change runs `stop` then `start`. The interval is not created when no plugin has `dev`.

- [ ] **Step 5: Run everything that can run without the app**

Run: `pnpm test && pnpm exec tsc --noEmit && pnpm build`
Expected: all pass. `store.seam.test.ts` must still pass.

- [ ] **Step 6: Commit**

```bash
git add src/plugins src/store.ts src/App.tsx
git commit -m "feat(plugins): load app plugins in the window"
```

---

### Task 6: The Plugins page

**Files:**
- Create: `src/components/AppPluginConsentDialog.tsx`
- Modify: `src/components/PluginsPanel.tsx`, `src/settingsNav.ts` (keywords for the plugins section: add `safe mode developer trusted`)

**Interfaces:**
- Consumes: `approvalState`, `runtimeOf`, `appPluginHost.status/errorOf/subscribe`, store `approveAppPlugin`, `setPluginDev`, `pluginBoot`, `invoke("plugin_safe_restart")` then `relaunch()` from `@tauri-apps/plugin-process`.

Exact copy (fixed by the spec's "must not imply containment"):

- Page intro: `Plugins extend Conduit. A sandboxed plugin gets only the access you grant. A full-access plugin runs as part of Conduit.`
- Dialog title: `Turn on <name>?`
- Dialog body: `This plugin runs with full access to Conduit and to this computer as you. It can read every session, including private ones, and any file you can. Only turn on code you trust.`
- Dialog buttons: `Turn on`, `Cancel`
- Changed since approval: `This plugin's files changed since you approved it. It is not running.` with button `Review and approve`
- Developer switch label: `Developer mode`, caption `Reloads when its files change and skips the changed-files check.` Badge on the row: `Developer`
- Runtime badge on an app plugin's row: `Full access`
- Safe mode banner: `Plugins are off for this launch.`
- Crash notice: `<name> was turned off because Conduit closed while it was starting.`
- Errored row: `Could not start: <message>`
- Button: `Restart without plugins`

- [ ] **Step 1: Build the dialog and the row states.** The Enable switch on an app plugin opens `AppPluginConsentDialog`; on a worker plugin it behaves as today. A row re-renders on `appPluginHost.subscribe`. The permission list is not shown for an app plugin.

- [ ] **Step 2: Typecheck and build**

Run: `pnpm exec tsc --noEmit && pnpm build && pnpm test src/settingsNav.test.ts`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/components/AppPluginConsentDialog.tsx src/components/PluginsPanel.tsx src/settingsNav.ts
git commit -m "feat(plugins): approve, developer mode and safe mode on the Plugins page"
```

---

### Task 7: Wire the worker runtime's `commands` permission

**Files:**
- Modify: `src/plugins/host.ts`, `src/plugins/worker-runtime.ts`
- Test: `src/plugins/workerCommands.ts` + `workerCommands.test.ts` (create)

**Interfaces:**
- Produces: `export function workerCommandEntry(pluginId: string, declared: CommandContribution[], id: string, run: () => void): CommandEntry | null`: answers `null` unless `id` is declared in the manifest's `contributes.commands`; the entry's id is `<pluginId>:<id>`, its label the declared `title`, its hotkey the declared `hotkey`.

- [ ] **Step 1: Write the failing test**

```ts
it("only a declared command becomes an entry, with the manifest's title", () => {
  const declared = [{ id: "ping", title: "Ping", hotkey: "Mod+P" }];
  const e = workerCommandEntry("logger", declared, "ping", () => {})!;
  expect(e).toMatchObject({ id: "logger:ping", label: "Ping", hotkey: "Mod+P" });
  expect(workerCommandEntry("logger", declared, "other", () => {})).toBeNull();
});
```

- [ ] **Step 2: Run to see it fail**

Run: `pnpm test src/plugins/workerCommands.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement.** In `host.ts`, `commands.register` registers the entry in the registry (its `run` sends `{ type: "event", event: "command.run", payload: { id } }` to that plugin's worker) and keeps the disposer on `Loaded`; an undeclared id rejects with `command not declared in manifest: <id>`; `commands.unregister` and `stop` dispose. In `worker-runtime.ts`, a `command.run` event calls the handler in `commandHandlers`. `command.run` is delivered only to the plugin that owns the command and needs no entry in `ALL_EVENTS`.

- [ ] **Step 4: Run to see it pass**

Run: `pnpm test src/plugins && pnpm exec tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/plugins
git commit -m "fix(plugins): sandboxed plugins' palette commands now run"
```

---

### Task 8: Example plugin, author types, end-to-end spec and docs

**Files:**
- Create: `src/plugins/app/conduit.d.ts`, `examples/plugins/hello-app/manifest.json`, `main.js`, `styles.css`, `README.md`
- Create: `e2e/app-plugin.e2e.ts`
- Modify: `CHANGELOG.md`, `CLAUDE.md`

**Interfaces:**
- Consumes: everything above.

`hello-app` (`id: "hello-app"`, `minAppVersion` = the current version in `package.json`, `runtime: "app"`, `apiVersion: 1`): on load it reads its saved count with `loadData`, adds the command `{ id: "count", label: "Hello: count" }` which increments the count, saves it, and shows the toast `Hello from a plugin (<n>)`. Plain CommonJS, no build step.

`conduit.d.ts` declares module `"conduit"` with `Plugin`, `PluginCommand`, `App` (every member built in `api.ts`, with `store`, `invoke` and `router` documented as unstable) and `AppEventName`.

- [ ] **Step 1: Write the e2e spec** modelled on `e2e/telemetry-preview.e2e.ts`. Before the app starts it copies `examples/plugins/hello-app` into `<e2eDataDir>/plugins/hello-app`. Assertions, in order:
  1. Settings, Plugins lists `Hello` with the badge `Full access`, switched off.
  2. Switching it on shows the dialog whose body contains `full access to Conduit and to this computer`; `Turn on` closes it and the row is on.
  3. The command palette, searched for `Hello`, has a row `Hello: count`; running it shows a toast containing `Hello from a plugin (1)`.
  4. `<e2eDataDir>/plugins/hello-app/data.json` exists and parses to an object with count `1`.
  5. Appending a comment line to the copied `main.js` and reopening the Plugins page shows `This plugin's files changed since you approved it. It is not running.` and the palette no longer has `Hello: count`.
  6. Switching the plugin off after re-approving removes `Hello: count` from the palette.

- [ ] **Step 2: Run the spec** (one heavy command; nothing else running)

Run: `pnpm build:e2e && pnpm test:e2e --spec e2e/app-plugin.e2e.ts`
Expected: 1 spec, all assertions pass.

- [ ] **Step 3: Check the loader under the real CSP by hand.** `tauri dev` does not apply the policy.

Run: `CONDUIT_DATA_DIR_NAME=ConduitTauri-plugins-check pnpm tauri build --debug --no-bundle`, copy `hello-app` into that data dir's `plugins/`, launch the built binary with the same variable, approve the plugin, run `Hello: count`.
Expected: the toast appears and `logs/conduit.log` in that data dir has no `securitypolicyviolation` line. If the Blob import is blocked, stop and report: the spec's loader design has to change before this stage can ship. Delete the `ConduitTauri-plugins-check` data dir afterwards.

- [ ] **Step 4: Docs.** In `CHANGELOG.md` under `## Unreleased`:

```
- **Added — full-access plugins.** A plugin folder can now ask to run as part of Conduit
  instead of in the sandbox. It can add commands to the palette, react to what sessions do
  and keep its own data. Conduit asks before turning one on, and asks again if its files
  change afterwards. Settings -> Plugins has a developer mode that reloads a plugin as you
  edit it, and "Restart without plugins" for when one misbehaves.
- **Fixed — sandboxed plugins' commands.** A sandboxed plugin's commands now appear in the
  palette and run. They were accepted and then ignored.
```

In `CLAUDE.md` add a section `## Where app plugins live` covering: the two runtimes and that `worker` is the default; that approval is pinned to `consentedHash` and computed only in Rust (`plugin_app::may_run`), and why (the plugins folder is writable by every agent session); the Blob-URL CommonJS loader and that `tauri dev` does not exercise the CSP; that everything a plugin adds goes through a disposer; the crash marker and safe mode; that worker plugins start in the main window only and app plugins in every window; that plugin data is `data.json` in the plugin folder, never `state.json`; that no plugin view may be mounted under `.term-stack`; the design path.

- [ ] **Step 5: Full gate**

Run, one at a time: `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`, `cargo fmt --manifest-path src-tauri/Cargo.toml --check`, `CARGO_BUILD_JOBS=4 cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings`, `CARGO_BUILD_JOBS=4 cargo test --manifest-path src-tauri/Cargo.toml`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add src/plugins/app/conduit.d.ts examples/plugins/hello-app e2e/app-plugin.e2e.ts CHANGELOG.md CLAUDE.md
git commit -m "feat(plugins): example app plugin, author types, e2e and docs"
```

---

## Not in this plan

Views and the other seven extension points, the `conduit-plugin-dev` skill, native primitives, agent contributions, and the background process are stages 2 to 5 of the spec. The Windows and Linux legs are compiled only by CI.
