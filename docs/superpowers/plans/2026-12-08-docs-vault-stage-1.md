# Docs Vault, Stage 1 (vault, tree, index, viewer) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Docs stub with a working viewer of the user's Obsidian vault: find or create the vault, browse and manage its files, index links and tags, search, and read notes rendered with Obsidian syntax.

**Architecture:** Rust owns the vault: registry detection, path validation, a line-scanner index, a stat-poll watcher and every file operation, all behind `#[tauri::command(async)]` commands that take vault-relative paths. The frontend holds a mirror of the index in a small standalone zustand store (`src/docs/docsStore.ts`, not `store.ts`) and draws it. One JSON fixture pins Rust's scanner and the frontend's syntax finder together.

**Tech Stack:** Rust (std, serde, serde_yaml, regex: all already dependencies), React 19, TypeScript, zustand, `marked` (already a dependency), vitest. No new dependency in this stage.

**Spec:** `docs/superpowers/specs/2026-12-08-docs-obsidian-vault-design.md`. Read it first. Stages 2 (editor) and 3 (graph) get their own plans after this lands.

## Global Constraints

- Work in the worktree `.claude/worktrees/docs-vault`, branch `feat/docs-vault`. Never merge or push to `main` without the founder's explicit approval.
- Commits: Conventional Commits scoped `docs-vault`, e.g. `feat(docs-vault): …`. **No `Co-Authored-By` or any AI attribution trailer.**
- No new Rust crate. No new npm package in this stage.
- Every vault command is `#[tauri::command(async)]`.
- Nothing is added to `state.json`. The vault path lives in `<dataDir>/docs.json`; per-machine Docs preferences live in `localStorage` key `conduit.docs`.
- Conduit never writes inside `.obsidian/` (sole exception: creating an empty `.obsidian/` in a vault Conduit itself creates) and never writes Obsidian's `obsidian.json`.
- Every command takes a path RELATIVE to the vault root with `/` separators. The frontend never sends an absolute path for a vault file.
- Hidden from tree, index and search: `.obsidian`, `.trash`, `.git`, every other dot folder, and `userIgnoreFilters` matches.
- No test touches a real vault or the real `obsidian.json`: every function that reads them takes the path as a parameter. Tests use temp dirs.
- Rust must compile and pass clippy `-D warnings` on macOS, Windows and Linux. `not(windows)` means macOS AND Linux.
- `src/docs/*.ts` pure modules must not import `src/store.ts` (it throws under node-env vitest).
- No native controls: any dropdown uses `src/components/Dropdown.tsx`.
- Log through `diag::warn/error`, never `eprintln!`. Never log note text.
- Copy says "your computer", never "your Mac".
- Changelog bullets go under `## Unreleased`; the three version files are not touched.
- Pre-PR checks: `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`, `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test` (all with `--manifest-path src-tauri/Cargo.toml` for cargo).

## Review Focus

1. **A vault file that is not valid UTF-8, or is huge (a 200 MB video in the vault).** Expected: listed as an attachment or shown as "can't display", never read whole into memory by the indexer, never a panic. (Task 4, Task 5)
2. **Two notes with the same name in different folders, and names differing only by case.** Expected: both listed, `[[Name]]` resolves to the shortest path deterministically, nothing overwritten on create or rename. (Task 4, Task 6)
3. **The vault folder disappears or becomes unreadable while attached (drive unplugged, iCloud signed out, permission revoked).** Expected: Docs shows the "can't read the vault" state with "Choose another folder"; the watcher keeps running without error spam; the saved path is not erased. (Task 5, Task 9)
4. **A note name with characters that are special somewhere: `#`, `^`, `|`, `[`, `]`, `%`, a trailing space or dot, an emoji, `CON`.** Expected: an existing one is listed and opens; creating or renaming to one that would break links (`# ^ | [ ]`) or the filesystem is refused with a plain message. (Task 1, Task 6)
5. **`obsidian.json` listing a vault whose folder is gone, plus one that exists.** Expected: the gone one is not offered; with exactly one survivor Conduit attaches to it without asking. (Task 2)

## File Structure

Rust, `src-tauri/src/`:

| File | Responsibility |
| --- | --- |
| `vault_paths.rs` | Relative-path validation, hidden-name rules, resolving a relative path inside a root |
| `vault.rs` | Obsidian registry reading, `docs.json`, attach, create, `.obsidian/app.json` + `graph.json` reading |
| `vault_scan.rs` | Line scanner: frontmatter, links, tags, headings from one note's text |
| `vault_index.rs` | `NoteMeta`, building the index, link resolution, diffing two stat passes |
| `vault_ops.rs` | Read, create note/folder, rename, trash, search, asset bytes, iCloud download |
| `vault_watch.rs` | The poll thread and the `vault-changed` event |
| `vault_syntax_cases.json` | Shared fixture for scanner and resolver |
| `lib.rs` | `mod` lines, `VaultState` in managed state, command wrappers, handler registration |

Frontend, `src/docs/`:

| File | Responsibility |
| --- | --- |
| `types.ts` | TS mirrors of the Rust wire types |
| `syntax.ts` (+ test) | Find links and tags in text; tested against the shared fixture |
| `vaultTree.ts` (+ test) | Build the folder tree and tag tree from the index |
| `quickSwitch.ts` (+ test) | Rank notes for a query |
| `reading.ts` (+ test) | `marked` extensions for Obsidian syntax; returns sanitized HTML |
| `docsStore.ts` | Standalone zustand store: status, index, open note, prefs in `conduit.docs` |
| `DocsView.tsx` | The view shell and gate (loading, chooser, create, unreadable, ready) |
| `VaultGate.tsx` | Chooser, create and unreadable screens |
| `VaultSidebar.tsx` | Files / Search / Tags column |
| `VaultTree.tsx` | The file tree with create, rename, move, delete |
| `NoteReader.tsx` | Renders one note in Reading mode, link clicks, embeds |
| `QuickSwitcher.tsx` | ⌘O dialog |
| `docs.css` | Styles, Conduit tokens only |

Also: `src/components/DocsSettings.tsx` (Settings -> Docs), `src/App.tsx` (swap the stub), `e2e/docs-vault.e2e.ts`.

---

### Task 1: Vault paths

**Files:**
- Create: `src-tauri/src/vault_paths.rs`
- Modify: `src-tauri/src/lib.rs` (add `mod vault_paths;`)

**Interfaces:**
- Consumes: `phone_fs::segments(rel) -> Result<Vec<&str>, FsError>` for per-segment validation (already refuses empty, `.`/`..`, NUL, Windows-reserved and 8.3 names). If its hidden-name refusal blocks a legitimate vault path, copy the segment check rather than weakening `phone_fs`.
- Produces:
  - `pub enum PathError { Invalid, Hidden, NotFound, Outside, Io(String) }` with `pub fn message(&self) -> String`
  - `pub fn is_hidden_name(name: &str) -> bool` — true for any name starting with `.`
  - `pub fn check_rel(rel: &str) -> Result<Vec<String>, PathError>` — `""` is the root and returns an empty vec
  - `pub fn resolve_existing(root: &Path, rel: &str) -> Result<PathBuf, PathError>` — every segment walked with `symlink_metadata`; a symlink is followed only if its canonical target starts with the canonical root, else `Outside`
  - `pub fn resolve_new(root: &Path, rel: &str) -> Result<PathBuf, PathError>` — parent must resolve via `resolve_existing`; the final segment must pass `valid_note_name`
  - `pub fn valid_note_name(name: &str) -> bool` — false if it contains any of `# ^ | [ ] : \ /`, starts with `.`, ends with a space or `.`, is empty, or is longer than 255 bytes

- [ ] **Step 1: Write failing tests** in `vault_paths.rs` `#[cfg(test)]`:

```rust
#[test] fn root_is_empty_rel() { assert_eq!(check_rel("").unwrap(), Vec::<String>::new()); }
#[test] fn refuses_traversal_and_absolute() {
    for bad in ["..", "a/../b", "/etc", "a//b", "a/./b", "a\0b"] {
        assert!(matches!(check_rel(bad), Err(PathError::Invalid)), "{bad}");
    }
}
#[test] fn refuses_hidden_segments() {
    for bad in [".obsidian/app.json", "a/.trash/x.md", ".git"] {
        assert!(matches!(check_rel(bad), Err(PathError::Hidden)), "{bad}");
    }
}
#[test] fn note_names() {
    for ok in ["Roadmap.md", "Q1 plan.md", "日本語.md", "a🙂.md", "100%.md"] { assert!(valid_note_name(ok), "{ok}"); }
    for bad in ["a#b.md", "a^b.md", "a|b.md", "a[b.md", "a]b.md", "a:b.md", ".hidden.md", "trail .", "trail ", ""] {
        assert!(!valid_note_name(bad), "{bad}");
    }
}
#[cfg(unix)] #[test] fn symlink_inside_is_followed_outside_is_refused() {
    // temp root with real/a.md, link_in -> real, link_out -> a second temp dir
    // resolve_existing(root, "link_in/a.md") is Ok; resolve_existing(root, "link_out/x.md") is Err(Outside)
}
#[test] fn resolve_new_refuses_missing_parent_and_bad_name() { /* NotFound, Invalid */ }
```

- [ ] **Step 2:** Run `cargo test --manifest-path src-tauri/Cargo.toml vault_paths` — expect compile failure.
- [ ] **Step 3:** Implement the functions above.
- [ ] **Step 4:** Run the same command — expect all pass.
- [ ] **Step 5:** Commit `feat(docs-vault): vault-relative path rules`.

---

### Task 2: Registry, docs.json, attach and create

**Files:**
- Create: `src-tauri/src/vault.rs`
- Modify: `src-tauri/src/lib.rs` (`mod vault;`)

**Interfaces:**
- Consumes: `store::data_dir()`, the set-aside pattern at `mobile_devices.rs:98-115`, `machines::write_private` is NOT used (nothing here is secret; plain temp-file-then-rename).
- Produces:

```rust
#[derive(Serialize, Clone, Debug, PartialEq)] #[serde(rename_all = "camelCase")]
pub struct RegisteredVault { pub id: String, pub path: String, pub name: String, pub open: bool, pub last_opened: f64 }

pub fn registry_candidates() -> Vec<PathBuf>;                 // per-OS list from the spec's table, in that order
pub fn read_registry(file: &Path) -> Vec<RegisteredVault>;    // only entries whose folder exists; sorted by last_opened desc; any failure -> empty
pub fn registered_vaults() -> Vec<RegisteredVault>;           // first candidate file that exists

#[derive(Serialize, Deserialize, Default, Clone)] #[serde(rename_all = "camelCase", default)]
pub struct DocsConfig { pub vault_path: Option<String>, pub created: bool }

pub struct DocsFile { /* path, config, writable */ }
impl DocsFile {
    pub fn load(path: PathBuf) -> Self;                       // unparseable -> moved to `.bak.<secs>-<8 hex>`, defaults; unreadable -> defaults, writes refused
    pub fn config(&self) -> &DocsConfig;
    pub fn set(&mut self, cfg: DocsConfig) -> Result<(), String>;
}

#[derive(Serialize, Clone, Debug, PartialEq)] #[serde(tag = "state", rename_all = "camelCase")]
pub enum VaultStatus {
    Attached { path: String, name: String },
    Choose { vaults: Vec<RegisteredVault> },
    None { suggested_path: String },                          // "<Documents>/Conduit Vault"
    Unreadable { path: String, reason: String },
}
pub fn decide(saved: Option<&str>, registered: &[RegisteredVault], documents: &Path) -> (VaultStatus, Option<String> /* path to save */);
pub fn create_vault(path: &Path) -> Result<(), String>;       // refuses a non-empty existing folder; makes the folder, `.obsidian/`, `Welcome.md`

#[derive(Serialize, Default, Clone, Debug, PartialEq)] #[serde(rename_all = "camelCase")]
pub struct ObsidianSettings {
    pub new_file_location: Option<String>, pub new_file_folder_path: Option<String>,
    pub attachment_folder_path: Option<String>, pub use_markdown_links: Option<bool>,
    pub new_link_format: Option<String>, pub always_update_links: Option<bool>,
    pub user_ignore_filters: Vec<String>, pub graph: Option<serde_json::Value>,
}
pub fn read_obsidian_settings(vault: &Path) -> ObsidianSettings;   // every key optional; bad JSON -> default
```

`decide` rules: a saved path that is a listable directory -> `Attached`; a saved path that exists but cannot be listed -> `Unreadable` (path kept); saved path gone or absent -> look at `registered`: exactly one -> `Attached` + save it; several -> `Choose`; none -> `None`.

`Welcome.md` content (exact):

```markdown
# Welcome

This folder is your vault. Every note here is a plain markdown file you own.

- Link notes with `[[Note name]]`.
- Open this folder in Obsidian with "Open folder as vault" to use both apps on it.
```

- [ ] **Step 1: Write failing tests:**

```rust
#[test] fn registry_reads_obsidians_shape() {
    // file: {"vaults":{"a":{"path":"<tmp1>","ts":2,"open":true},"b":{"path":"<tmp2>","ts":5},"gone":{"path":"/nope","ts":9}}}
    // -> 2 entries, tmp2 first (ts 5), name = folder name, tmp2.open == false, "gone" absent
}
#[test] fn registry_tolerates_garbage() {
    for body in ["", "not json", "[]", r#"{"vaults":[]}"#, r#"{"vaults":{"a":{}}}"#, r#"{"vaults":{"a":{"path":7}}}"#] { /* read_registry -> empty, no panic */ }
}
#[test] fn decide_one_survivor_attaches_and_saves() { /* Review Focus 5 */ }
#[test] fn decide_several_asks() { /* Choose, nothing saved */ }
#[test] fn decide_none_suggests_documents_conduit_vault() { /* suggested_path ends with "Conduit Vault" */ }
#[test] fn decide_saved_path_wins_over_registry() {}
#[test] fn decide_saved_path_gone_falls_back_to_registry() {}
#[cfg(unix)] #[test] fn decide_unlistable_saved_path_is_unreadable_and_kept() { /* chmod 000; returns Unreadable, save == None */ }
#[test] fn create_vault_makes_folder_obsidian_dir_and_welcome() {}
#[test] fn create_vault_refuses_non_empty_folder() {}
#[test] fn docs_file_sets_aside_unparseable_and_loads_defaults() { /* a `.bak.` sibling exists afterwards */ }
#[test] fn docs_file_round_trips() {}
#[test] fn obsidian_settings_reads_known_keys_and_survives_bad_json() {
    // app.json {"alwaysUpdateLinks":true,"attachmentFolderPath":"Attachments","userIgnoreFilters":["Archive/"]}
}
```

- [ ] **Step 2:** `cargo test --manifest-path src-tauri/Cargo.toml vault::` — expect failure.
- [ ] **Step 3:** Implement. Documents dir: `$HOME/Documents` on macOS/Linux (fall back to `$HOME` if absent), `%USERPROFILE%\Documents` on Windows.
- [ ] **Step 4:** Run — expect pass.
- [ ] **Step 5:** Commit `feat(docs-vault): find, attach and create a vault`.

---

### Task 3: The shared fixture and the Rust scanner

**Files:**
- Create: `src-tauri/src/vault_syntax_cases.json`, `src-tauri/src/vault_scan.rs`
- Modify: `src-tauri/src/lib.rs` (`mod vault_scan;`)

**Interfaces:**
- Produces:

```rust
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)] #[serde(rename_all = "camelCase")]
pub struct Link { pub raw: String, pub target: String, pub heading: Option<String>, pub block: Option<String>,
                  pub alias: Option<String>, pub embed: bool, pub line: u32 }   // line is 0-based
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Heading { pub level: u8, pub text: String, pub line: u32 }
#[derive(Default, Debug, PartialEq)]
pub struct Scan { pub aliases: Vec<String>, pub tags: Vec<String>, pub links: Vec<Link>, pub headings: Vec<Heading> }
pub fn scan(text: &str) -> Scan;
```

Fixture shape:

```json
{
  "scan": [
    { "name": "wikilink with alias and heading", "text": "See [[Roadmap#Q1|the plan]].",
      "links": [{ "raw": "[[Roadmap#Q1|the plan]]", "target": "Roadmap", "heading": "Q1", "block": null, "alias": "the plan", "embed": false, "line": 0 }],
      "tags": [] }
  ],
  "resolve": [
    { "name": "shortest path wins", "files": ["a/Note.md", "a/b/Note.md"], "from": "x.md", "target": "Note", "expect": "a/Note.md" }
  ]
}
```

The `scan` array must contain at least these cases (one each): plain wikilink; alias; heading; block ref (`[[N#^abc]]`); same-note `[[#H]]` (target `""`); embed `![[a.png]]`; embed with width `![[a.png|300]]` (alias `"300"`); markdown link to a note `[t](Folder/My%20Note.md)` (target decoded, `.md` kept); markdown link with `<angle path.md>`; a URL link `[t](https://x.y)` (no link); image `![a](img.png)` (embed true); link inside inline code (none); link inside a fenced block with ``` and with `~~~` (none); link inside `<!-- -->` (none); two links on one line; `#tag`; nested `#a/b`; `#123` (not a tag); `a#b` (not a tag); `#tag` in a heading line `# Title #tag` (heading text `Title #tag`, tag `tag`); frontmatter `tags: [x, y]`; frontmatter `tags: x` ; frontmatter `aliases:` as list and as string; frontmatter that is invalid YAML followed by a body link (link found, no aliases); `---` not at byte 0 (not frontmatter); CRLF line endings; a tag immediately after frontmatter. Tags are returned without `#`, de-duplicated, in first-seen order. A case whose tags come partly from frontmatter also carries `"inlineTags"`: the subset found in the body, which is what the frontend's `findTags` (Task 7) is compared with.

The `resolve` array must contain: exact root path; relative to the linking note's folder; basename match; shortest-path tie (above); equal-depth tie broken by path order; case-insensitive match (`[[roadmap]]` -> `Roadmap.md`); alias match (case needs an `"aliases": {"path": ["alt"]}` field); attachment needs its extension (`[[pic]]` does not match `pic.png`, `[[pic.png]]` does); explicit `.md` (`[[Note.md]]`); unresolved -> `null`; empty target -> the `from` path.

- [ ] **Step 1:** Write the fixture with all cases above.
- [ ] **Step 2:** Write the failing test:

```rust
#[test] fn scanner_matches_the_shared_fixture() {
    let cases: serde_json::Value = serde_json::from_str(include_str!("vault_syntax_cases.json")).unwrap();
    for c in cases["scan"].as_array().unwrap() {
        let got = scan(c["text"].as_str().unwrap());
        let want_links: Vec<Link> = serde_json::from_value(c["links"].clone()).unwrap();
        assert_eq!(got.links, want_links, "{}", c["name"]);
        // tags compared the same way; headings and aliases when the case carries those keys
    }
}
#[test] fn scan_never_panics_on_odd_input() {
    for s in ["[[", "[[]]", "![[", "](", "---\n", "---\n: :\n---\n", "#", "\u{feff}# T", &"[".repeat(10_000)] { let _ = scan(s); }
}
```

- [ ] **Step 3:** Run `cargo test --manifest-path src-tauri/Cargo.toml vault_scan` — expect failure.
- [ ] **Step 4:** Implement `scan` as a single pass over lines tracking: in-frontmatter (only when line 0 is `---`), in-fence (opening marker and length remembered, closed by the same marker of at least that length), in-HTML-comment. Within a text line, blank out inline-code spans before matching. A leading BOM is skipped. Frontmatter goes to `serde_yaml::from_str::<serde_yaml::Value>`; read `tags`/`tag` and `aliases`/`alias`, each as string (split on commas and whitespace for tags) or list.
- [ ] **Step 5:** Run — expect pass.
- [ ] **Step 6:** Commit `feat(docs-vault): note scanner and shared syntax fixture`.

---

### Task 4: The index

**Files:**
- Create: `src-tauri/src/vault_index.rs`
- Modify: `src-tauri/src/lib.rs` (`mod vault_index;`)

**Interfaces:**
- Consumes: `vault_scan::{scan, Link, Heading}`, `vault_paths::is_hidden_name`, `fsops::mtime_ms_of`.
- Produces:

```rust
pub const MAX_NOTE_BYTES: u64 = 5 * 1024 * 1024;   // a larger .md is listed but not scanned

#[derive(Serialize, Clone, Debug, PartialEq)] #[serde(rename_all = "camelCase")]
pub struct NoteMeta { pub path: String, pub name: String, pub mtime_ms: f64, pub size: u64, pub downloaded: bool,
                      pub scanned: bool, pub aliases: Vec<String>, pub tags: Vec<String>,
                      pub links: Vec<ResolvedLink>, pub headings: Vec<Heading> }
#[derive(Serialize, Clone, Debug, PartialEq)] #[serde(rename_all = "camelCase")]
pub struct ResolvedLink { #[serde(flatten)] pub link: Link, pub resolved: Option<String> }
#[derive(Serialize, Clone, Debug, PartialEq)] #[serde(rename_all = "camelCase")]
pub struct FileMeta { pub path: String, pub mtime_ms: f64, pub size: u64 }
#[derive(Serialize, Clone, Debug, Default, PartialEq)] #[serde(rename_all = "camelCase")]
pub struct VaultIndex { pub notes: Vec<NoteMeta>, pub files: Vec<FileMeta>, pub folders: Vec<String> }  // each sorted by path

#[derive(Clone, Debug, PartialEq)] pub struct Stat { pub path: String, pub mtime_ms: f64, pub size: u64, pub is_note: bool, pub downloaded: bool }
pub fn walk(root: &Path, ignore: &[String]) -> (Vec<Stat>, Vec<String> /* folders */);
pub fn resolve(target: &str, from: &str, files: &[String], aliases: &HashMap<String, Vec<String>>) -> Option<String>;
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Diff { pub added: Vec<String>, pub changed: Vec<String>, pub removed: Vec<String> }
pub fn diff(old: &[Stat], new: &[Stat]) -> Diff;
pub fn build(root: &Path, stats: &[Stat], folders: Vec<String>, previous: Option<&VaultIndex>, changed: &HashSet<String>) -> VaultIndex;
```

Rules: `walk` skips hidden names at any depth and any path matching an `ignore` entry (an entry ending in `/` is a folder prefix; otherwise a substring of the path, Obsidian's behaviour); it does not follow symlinked directories. A file named `.<Name>.md.icloud` is reported as path `<Name>.md`, `downloaded: false`, `is_note: true`, and is the one dot-file not skipped. `build` re-reads only paths in `changed` (or all when `previous` is `None`), reuses the previous `NoteMeta` otherwise, then re-resolves every link (resolution depends on the whole file list). A note over `MAX_NOTE_BYTES`, not downloaded, or not valid UTF-8 gets `scanned: false` and empty links/tags. Reading uses `fs::read` then `String::from_utf8`; no lossy conversion.

- [ ] **Step 1: Write failing tests:**

```rust
#[test] fn resolver_matches_the_shared_fixture() { /* iterate cases["resolve"], incl. the aliases field */ }
#[test] fn walk_skips_hidden_and_ignored() {
    // tmp: a.md, .obsidian/app.json, .trash/x.md, .git/HEAD, Archive/old.md, sub/b.md, sub/pic.png
    // ignore ["Archive/"] -> stats paths == ["a.md","sub/b.md","sub/pic.png"], folders == ["sub"]
}
#[test] fn walk_reports_icloud_placeholder_under_real_name() { /* ".Note.md.icloud" -> path "Note.md", downloaded false */ }
#[test] fn build_resolves_links_and_marks_unresolved() { /* a.md "[[b]] [[nope]]", b.md -> a.links[0].resolved == Some("b.md"), [1] == None */ }
#[test] fn build_survives_non_utf8_and_oversized_notes() {            // Review Focus 1
    // bad.md = [0xff, 0xfe, 0x00]; big.md = MAX_NOTE_BYTES + 1 bytes
    // both present in notes with scanned == false; no panic
}
#[test] fn build_keeps_same_named_notes_apart_and_resolves_shortest() { // Review Focus 2
    // "x/Note.md", "x/y/Note.md", and on a case-sensitive fs "note.md" -> all listed; [[Note]] -> shortest
}
#[test] fn incremental_build_rereads_only_changed_but_reresolves_all() {
    // build once; add "c.md"; build with changed={"c.md"}; a.md's previously unresolved [[c]] now resolves
}
#[test] fn diff_reports_added_changed_removed() { /* mtime or size moved = changed */ }
```

- [ ] **Step 2:** `cargo test --manifest-path src-tauri/Cargo.toml vault_index` — expect failure.
- [ ] **Step 3:** Implement. `resolve` lowercases for comparison and returns the stored (original-case) path.
- [ ] **Step 4:** Run — expect pass.
- [ ] **Step 5:** Commit `feat(docs-vault): vault index and link resolution`.

---

### Task 5: File operations and search

**Files:**
- Create: `src-tauri/src/vault_ops.rs`
- Modify: `src-tauri/src/lib.rs` (`mod vault_ops;`)

**Interfaces:**
- Consumes: `vault_paths::{resolve_existing, resolve_new, valid_note_name, PathError}`, `vault::ObsidianSettings`, `fsops::mtime_ms_of`.
- Produces:

```rust
pub const MAX_READ_BYTES: u64 = 5 * 1024 * 1024;
pub const MAX_ASSET_BYTES: u64 = 25 * 1024 * 1024;
pub const SEARCH_MAX_NOTES: usize = 200;      // notes returned
pub const SEARCH_MAX_LINES: usize = 5;        // matching lines kept per note

#[derive(Serialize, Debug, PartialEq)] #[serde(tag = "kind", rename_all = "camelCase")]
pub enum NoteRead {
    Text { text: String, mtime_ms: f64, size: u64 },
    NotDownloaded, TooLarge { size: u64 }, NotText,
}
pub fn read_note(root: &Path, rel: &str) -> Result<NoteRead, PathError>;
pub fn create_note(root: &Path, folder_rel: &str, settings: &ObsidianSettings, active_note: Option<&str>) -> Result<String, PathError>; // returns new rel path
pub fn create_folder(root: &Path, rel: &str) -> Result<(), PathError>;
pub fn rename(root: &Path, from: &str, to: &str) -> Result<(), PathError>;      // refuses an existing destination, incl. case-only clash on a case-insensitive fs unless from==to ignoring case
pub fn trash(root: &Path, rel: &str) -> Result<String, PathError>;              // returns the rel path inside .trash/
pub fn asset(root: &Path, rel: &str) -> Result<(Vec<u8>, &'static str /* mime */), PathError>;
#[derive(Serialize, Debug, PartialEq)] #[serde(rename_all = "camelCase")]
pub struct SearchHit { pub path: String, pub name_match: bool, pub lines: Vec<SearchLine> }
#[derive(Serialize, Debug, PartialEq)] pub struct SearchLine { pub line: u32, pub text: String }   // text trimmed to 200 chars around the match
pub fn search(root: &Path, notes: &[String], query: &str) -> Vec<SearchHit>;
pub fn request_download(root: &Path, rel: &str) -> Result<(), String>;          // macOS: `brctl download <abs path>`; elsewhere Err("not available")
```

Rules: `create_note` with `folder_rel` given uses it; otherwise `newFileLocation` (`"current"` -> the active note's folder, `"folder"` -> `newFileFolderPath`, anything else -> root). Name is `Untitled.md`, then `Untitled 1.md`, `Untitled 2.md`… — first free, compared case-insensitively. `rename` is a plain `fs::rename`; **it does not rewrite links in this stage** (stage 2). `trash` moves to `.trash/<same relative path>`, creating parents, appending ` 1`, ` 2`… before the extension on a clash. `search` is case-insensitive substring; every whitespace-separated word must appear somewhere in the note (name or body); name matches sort first, then by path; files over `MAX_READ_BYTES` or not UTF-8 are skipped. `asset` mime by extension: png, jpg/jpeg, gif, webp, svg, bmp, avif; anything else `application/octet-stream`. `request_download` passes the path as one argument, no shell.

- [ ] **Step 1: Write failing tests:**

```rust
#[test] fn read_returns_text_exactly_including_crlf_and_bom() { /* bytes "\u{feff}a\r\nb" round-trip unchanged */ }
#[test] fn read_reports_not_text_too_large_and_not_downloaded() {}       // Review Focus 1
#[test] fn create_note_numbers_untitled_and_ignores_case() { /* existing "untitled.md" -> "Untitled 1.md" */ }
#[test] fn create_note_honours_new_file_location() { /* "folder"+"Inbox" -> "Inbox/Untitled.md"; "current"+active "a/b.md" -> "a/Untitled.md" */ }
#[test] fn rename_refuses_existing_destination_and_bad_names() {         // Review Focus 2, 4
    // to "b.md" existing -> Err; to "a#b.md" -> Err(Invalid); to "CON.md" -> Err(Invalid); case-only "a.md"->"A.md" -> Ok
}
#[test] fn rename_moves_a_folder_with_its_contents() {}
#[test] fn trash_keeps_relative_path_and_suffixes_on_clash() { /* twice trashing "a/x.md" -> ".trash/a/x.md", ".trash/a/x 1.md" */ }
#[test] fn every_op_refuses_paths_outside_or_hidden() { /* "../x", ".obsidian/app.json" for read, rename (both ends), trash, asset */ }
#[test] fn search_requires_every_word_and_sorts_name_matches_first() {}
#[test] fn search_caps_notes_and_lines() { /* 300 matching notes -> 200; 20 matching lines -> 5 */ }
#[test] fn asset_refuses_oversized() {}
```

- [ ] **Step 2:** `cargo test --manifest-path src-tauri/Cargo.toml vault_ops` — expect failure.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run — expect pass.
- [ ] **Step 5:** Commit `feat(docs-vault): vault file operations and search`.

---

### Task 6: State, watcher and commands

**Files:**
- Create: `src-tauri/src/vault_watch.rs`
- Modify: `src-tauri/src/lib.rs` (managed state near the other `.manage(` calls; command wrappers near the `fsops` wrappers at ~3249; names added to `generate_handler!` at ~4140)

**Interfaces:**
- Consumes: everything from Tasks 1-5.
- Produces (Rust):

```rust
pub struct VaultState { /* Mutex<Inner { docs: DocsFile, root: Option<PathBuf>, stats: Vec<Stat>, index: VaultIndex, settings: ObsidianSettings, visible: bool, generation: u64 }> */ }
impl VaultState {
    pub fn new(docs_path: PathBuf) -> Self;
    pub fn status(&self) -> VaultStatus;                               // runs vault::decide, persists a newly chosen path
    pub fn attach(&self, path: &str) -> Result<VaultStatus, String>;   // must be a listable directory
    pub fn refresh(&self) -> Option<Diff>;                             // one poll pass; None when nothing moved or no vault
}
pub const POLL_VISIBLE: Duration = Duration::from_secs(2);
pub const POLL_HIDDEN: Duration = Duration::from_secs(30);
pub fn next_delay(visible: bool) -> Duration;
pub fn start(app: AppHandle, state: Arc<VaultState>);                  // one thread; emits "vault-changed" with Diff
```

`refresh` must not hold the mutex while reading files: take root + previous stats, drop the lock, walk and build, then re-lock and store only if `generation` is unchanged (an attach in between bumps it). The poll thread sleeps on a `Condvar` so `vault_set_visible(true)` and `vault_refresh` wake it at once. When the root cannot be listed the pass is skipped, one `diag::warn_once("vault-unreadable", …)` is written, and the saved path is kept (Review Focus 3).

Commands (all `#[tauri::command(async)]`, all returning `Result<_, String>` with `PathError::message()` text unless noted):

| Command | Args | Returns |
| --- | --- | --- |
| `vault_status` | | `VaultStatus` |
| `vault_registered` | | `Vec<RegisteredVault>` |
| `vault_attach` | `path: String` (absolute; the only absolute-path command besides create) | `VaultStatus` |
| `vault_create` | `path: String` | `VaultStatus` |
| `vault_detach` | | `VaultStatus` (clears `vaultPath`; used by Settings "Change vault") |
| `vault_index` | | `VaultIndex` |
| `vault_settings` | | `ObsidianSettings` |
| `vault_set_visible` | `visible: bool` | `()` |
| `vault_refresh` | | `()` (wakes the poller) |
| `vault_read` | `path` | `NoteRead` |
| `vault_create_note` | `folder: Option<String>, activeNote: Option<String>` | `String` |
| `vault_create_folder` | `path` | `()` |
| `vault_rename` | `from, to` | `()` |
| `vault_trash` | `path` | `String` |
| `vault_search` | `query` | `Vec<SearchHit>` |
| `vault_asset` | `path` | `{ base64: String, mime: String }` |
| `vault_download` | `path` | `()` |

Every mutating command calls `refresh` before returning and emits `vault-changed`, so the UI never waits a poll for its own action.

- [ ] **Step 1: Write failing tests** in `vault_watch.rs`:

```rust
#[test] fn delays() { assert_eq!(next_delay(true), POLL_VISIBLE); assert_eq!(next_delay(false), POLL_HIDDEN); }
#[test] fn refresh_reports_an_outside_change() { /* attach tmp vault; write a new file; refresh() -> Some(diff) with it in added; second refresh() -> None */ }
#[test] fn refresh_on_vanished_root_keeps_the_saved_path() {             // Review Focus 3
    // attach; remove_dir_all(root); refresh() is None and does not panic; status() is Unreadable or falls back per decide; DocsFile still holds the path until the user chooses
}
#[test] fn attach_during_a_pass_wins() { /* bump generation between walk and store: stale result discarded */ }
#[test] fn attach_refuses_a_file_and_a_missing_path() {}
```

- [ ] **Step 2:** `cargo test --manifest-path src-tauri/Cargo.toml vault_watch` — expect failure.
- [ ] **Step 3:** Implement `VaultState`, the watcher and the command wrappers; `.manage(Arc<VaultState>)` with `store::data_dir().join("docs.json")`; call `vault_watch::start` from setup. Register all seventeen commands.
- [ ] **Step 4:** Run `cargo test --manifest-path src-tauri/Cargo.toml` (whole suite), `cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings`, `cargo fmt --manifest-path src-tauri/Cargo.toml --check` — expect clean.
- [ ] **Step 5:** Commit `feat(docs-vault): vault state, poll watcher and commands`.

---

### Task 7: Frontend pure logic

**Files:**
- Create: `src/docs/types.ts`, `src/docs/syntax.ts`, `src/docs/syntax.test.ts`, `src/docs/vaultTree.ts`, `src/docs/vaultTree.test.ts`, `src/docs/quickSwitch.ts`, `src/docs/quickSwitch.test.ts`

**Interfaces:**
- Consumes: the JSON shapes from Tasks 2-6 (camelCase), `src-tauri/src/vault_syntax_cases.json` imported directly in tests (as `transcript_item_kinds.json` is).
- Produces:

```ts
// types.ts — mirrors of RegisteredVault, VaultStatus (discriminated on `state`), NoteMeta, ResolvedLink, Heading,
// FileMeta, VaultIndex, NoteRead (discriminated on `kind`), SearchHit, ObsidianSettings, VaultDiff.

// syntax.ts
export interface FoundLink { raw: string; target: string; heading: string | null; block: string | null;
                             alias: string | null; embed: boolean; line: number; from: number; to: number }  // from/to = offsets in the text
export interface FoundTag { tag: string; from: number; to: number }
export function findLinks(text: string): FoundLink[];
export function findTags(text: string): FoundTag[];          // inline tags only, with '#' excluded from `tag`
export function resolveLink(target: string, from: string, files: string[], aliases: Record<string, string[]>): string | null;

// vaultTree.ts
export interface TreeNode { path: string; name: string; kind: "folder" | "note" | "file"; downloaded: boolean; children: TreeNode[] }
export function buildTree(index: VaultIndex): TreeNode[];     // folders first, then notes and files; each group sorted with localeCompare(numeric)
export interface TagNode { tag: string; label: string; count: number; children: TagNode[] }
export function buildTagTree(notes: NoteMeta[]): TagNode[];   // "a/b" nests under "a"; a parent's count includes its children; sorted by label
export function backlinks(index: VaultIndex, path: string): { from: string; line: number }[];
export function displayName(path: string): string;           // file name without ".md"; other extensions kept

// quickSwitch.ts
export interface SwitchHit { path: string; label: string; via: "name" | "alias" | "path" }
export function rankNotes(notes: NoteMeta[], query: string, recent: string[], limit?: number /* 50 */): SwitchHit[];
```

`rankNotes`: empty query returns `recent` order then the rest by name. Otherwise case-insensitive subsequence match; rank exact name > name prefix > name word-start > name subsequence > alias (same tiers) > path subsequence; ties by shorter name, then path.

- [ ] **Step 1: Write failing tests.** `syntax.test.ts`:

```ts
import cases from "../../src-tauri/src/vault_syntax_cases.json";
describe("shared fixture", () => {
  for (const c of cases.scan) it(`scan: ${c.name}`, () => {
    expect(findLinks(c.text).map(({ from, to, ...l }) => l)).toEqual(c.links);
    // inline tags only: compare against c.inlineTags when the case has that key, else c.tags
  });
  for (const c of cases.resolve) it(`resolve: ${c.name}`, () => {
    expect(resolveLink(c.target, c.from, c.files, c.aliases ?? {})).toBe(c.expect);
  });
});
it("offsets slice back to raw", () => { /* text.slice(l.from, l.to) === l.raw for every link in every case */ });
```

(Frontmatter-tag cases in the fixture carry an extra `"inlineTags"` key — add it to those cases in Task 3's file.)

`vaultTree.test.ts`: folders before notes; numeric sort (`Note 2` before `Note 10`); an empty folder from `index.folders` appears; tag counts roll up (`a/b` x2, `a` x1 -> `a` count 3); `backlinks` excludes self-links and lists one entry per linking line; `displayName("a/B.md") === "B"`, `displayName("a/p.png") === "p.png"`.

`quickSwitch.test.ts`: the tier order above with one note per tier; alias hit reports `via: "alias"` and labels with the alias; empty query puts `recent` first; limit respected.

- [ ] **Step 2:** `pnpm test src/docs` — expect failure.
- [ ] **Step 3:** Implement. `findLinks` mirrors the Rust scanner's skip rules (frontmatter, fences, inline code, comments).
- [ ] **Step 4:** `pnpm test src/docs` and `pnpm exec tsc --noEmit` — expect pass.
- [ ] **Step 5:** Commit `feat(docs-vault): frontend syntax, tree and quick-switch logic`.

---

### Task 8: Reading renderer

**Files:**
- Create: `src/docs/reading.ts`, `src/docs/reading.test.ts`
- Read first: `src/markdown.ts` (`renderMarkdown`, `sanitizeHtml`, `ALLOWED`, `isSafeLinkHref`)

**Interfaces:**
- Consumes: `findLinks`, `resolveLink` (Task 7); `sanitizeHtml` from `src/markdown.ts`.
- Produces:

```ts
export interface ReadingContext { path: string; files: string[]; aliases: Record<string, string[]> }
export function renderNote(text: string, ctx: ReadingContext): string;   // sanitized HTML
export const CALLOUT_TYPES: Record<string, { icon: string; tone: string }>;  // Obsidian's built-in types and aliases
```

Output contract (the reader component depends on these exact attributes):

- A wikilink or internal markdown link -> `<a class="docs-link" data-vault-target="<resolved path or raw target>" data-heading="…" data-unresolved="true|false">label</a>`. Label is the alias, else the target's display name (with `> Heading` appended when a heading is given). No `href`.
- An image embed -> `<img class="docs-embed-img" data-vault-asset="<resolved path>" width="<n>">` with no `src` (the component fills it). Unresolved -> `<span class="docs-embed-missing">name</span>`.
- A note embed -> `<div class="docs-embed-note" data-vault-embed="<resolved path>" data-heading="…" data-block="…"></div>` (the component fills it).
- `#tag` -> `<a class="docs-tag" data-tag="tag">#tag</a>`.
- `==x==` -> `<mark>x</mark>`. `%%comment%%` removed.
- Callout `> [!type]± Title` -> `<details class="docs-callout" data-callout="type" open>` (no `open` for `-`; a plain `<div>` with the same class when no fold mark) containing `<summary>` title (default: the type, capitalised) and the body rendered as markdown.
- Frontmatter -> `<table class="docs-props">` of key/value rows before the body; unparseable frontmatter -> a `<pre>`.
- Task items -> `<input type="checkbox" disabled checked?>`.
- External links keep `href` and get `target="_blank" rel="noreferrer"` (opened by the component through the existing external-open path).

`sanitizeHtml`'s allow list must admit the new `data-*` attributes, `mark`, `details`, `summary`, and `input[type=checkbox][disabled][checked]`. Pass an extended allow list to it (add an optional parameter) rather than widening the default used by the rest of the app.

- [ ] **Step 1: Write failing tests** in `reading.test.ts` — one assertion per contract line above using `toContain` on the exact attribute strings, plus:

```ts
it("never emits a script or an event handler", () => {
  const html = renderNote(`<script>x</script><img src=x onerror=alert(1)>[[a|<b onclick=x>y</b>]]`, ctx);
  expect(html).not.toMatch(/<script|onerror|onclick/i);
});
it("does not link inside code", () => { expect(renderNote("`[[a]]`", ctx)).not.toContain("data-vault-target"); });
it("escapes link labels", () => { expect(renderNote("[[a|<i>x</i>]]", ctx)).toContain("&lt;i&gt;"); });
it("renders a note with odd name characters", () => {                    // Review Focus 4
  expect(renderNote("[[100% done 🙂]]", { ...ctx, files: ["100% done 🙂.md"] })).toContain('data-unresolved="false"');
});
```

- [ ] **Step 2:** `pnpm test src/docs/reading` — expect failure.
- [ ] **Step 3:** Implement with a private `Marked` instance (`new Marked()`), so the app-wide `marked` configuration is untouched; add inline extensions for wikilink/embed/tag/highlight/comment and a blockquote walk for callouts; strip frontmatter before parsing.
- [ ] **Step 4:** `pnpm test` (whole suite, to prove `markdown.test.ts` still passes) and `pnpm exec tsc --noEmit`.
- [ ] **Step 5:** Commit `feat(docs-vault): reading-mode renderer for Obsidian syntax`.

---

### Task 9: The Docs view

**Files:**
- Create: `src/docs/docsStore.ts`, `src/docs/DocsView.tsx`, `src/docs/VaultGate.tsx`, `src/docs/VaultSidebar.tsx`, `src/docs/VaultTree.tsx`, `src/docs/NoteReader.tsx`, `src/docs/QuickSwitcher.tsx`, `src/docs/docs.css`, `src/components/DocsSettings.tsx`
- Modify: `src/App.tsx:1296-1300` (render `<DocsView />` when `globalView === "docs"`; `StubView` stays for Work), `src/components/Settings.tsx` (add a "Docs" section following how `SessionSettings` is registered)
- Read first: `src/components/FileTree.tsx` (row, inline rename and keyboard behaviour to model), `src/components/NowView.tsx` (how a global view is laid out), `src/components/CommandPalette.tsx` (dialog pattern for the switcher), how an existing component opens a folder picker (`grep -rn "plugin-dialog" src`).

**Interfaces:**
- Consumes: all commands from Task 6; `buildTree`, `buildTagTree`, `backlinks`, `rankNotes`, `renderNote`.
- Produces: `export function DocsView(): JSX.Element`; `useDocsStore` with

```ts
interface DocsState {
  status: VaultStatus | null; index: VaultIndex | null; settings: ObsidianSettings | null;
  openPath: string | null; history: string[]; historyAt: number;       // back/forward for the single pane (tabs arrive in stage 2)
  leftTab: "files" | "search" | "tags"; expanded: Record<string, boolean>; recent: string[];
  load(): Promise<void>; attach(path: string): Promise<void>; create(path: string): Promise<void>;
  open(path: string): void; back(): void; forward(): void; refreshIndex(): Promise<void>;
}
```

`expanded`, `recent` (max 20), `leftTab` and `openPath` persist in `localStorage["conduit.docs"]` as `{ [vaultPath]: {...} }`, every read and write in try/catch.

Behaviour:

- **Mount:** `load()` (status, then index + settings when attached), `vault_set_visible(true)`, listen for `vault-changed` -> `refreshIndex()` and re-read the open note if its path is in `changed`. **Unmount:** `vault_set_visible(false)`, unlisten.
- **Gate (`VaultGate`)** by `status.state`:
  - `choose`: heading "Which vault?", one row per vault (name, path, "open in Obsidian" tag when `open`), newest first, and "Choose another folder…". No row is preselected.
  - `none`: heading "Create your vault", the line "Conduit keeps your notes as plain markdown files in a folder you own.", the path (`suggestedPath`) with "Change…", button "Create vault", and the line "Obsidian can open this folder later with Open folder as vault."
  - `unreadable`: "Conduit can't read this folder", the path, the reason, "Choose another folder…", and on macOS "Open Privacy settings" (`x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders` via the existing external-open command). No automatic retry.
- **Ready layout:** left column (`VaultSidebar`, resizable, 260 px default) and the reader. No right column in this stage; backlinks render as a section under the note.
- **`VaultTree`:** click a note opens it; folders expand; right-click and a row menu offer New note, New folder, Rename, Delete; inline rename (Enter commits, Esc cancels; the `.md` extension is not shown or editable for notes); drag a row onto a folder calls `vault_rename` with the new parent; footer buttons "+ note" and "+ folder". Errors from Rust show as a toast with the message as given. A not-downloaded note shows a cloud mark. Delete confirms once: "Move “<name>” to the vault's trash?".
- **Search tab:** input debounced 200 ms -> `vault_search`; results grouped by note with matching lines; click opens the note. **Tags tab:** `buildTagTree`; click a tag runs a search for `#tag`.
- **`NoteReader`:** `vault_read(openPath)`; `text` -> `renderNote`; `notDownloaded` -> "This note is in iCloud" + "Download" (`vault_download`, then poll `vault_read` every 1 s up to 60 s); `tooLarge` / `notText` -> a plain notice with "Open in default app". After render: fill `img[data-vault-asset]` from `vault_asset` as blob URLs (revoked on change/unmount); fill `[data-vault-embed]` by reading and rendering the target, depth limit 3 and a visited set to stop cycles; one delegated click handler: `.docs-link` resolved -> `open(path)` and scroll to `data-heading` if set; unresolved -> toast "Note doesn't exist yet" (creating from a link arrives with the editor in stage 2); `.docs-tag` -> search; external `a[href]` -> system browser. Header shows back/forward, breadcrumb, and a menu: Open in Obsidian (`obsidian://open?path=<encoded absolute path>`), Reveal in file manager, Copy path. Below the note: "Backlinks" list from `backlinks(index, openPath)`.
- **`QuickSwitcher`:** ⌘O (Ctrl+O elsewhere) while Docs is showing and no input outside Docs has focus; `rankNotes(index.notes, query, recent)`; arrows + Enter; Esc closes. Check the binding is free in Conduit's keymap first; if taken, scope the listener to the Docs root element's capture phase.
- **`DocsSettings`:** shows the attached vault's name and path, "Change vault…" (`vault_detach`, then the gate shows the chooser/creator next time Docs opens) and "Reveal in file manager".
- **Styling:** `docs.css` uses only existing CSS variables; reading typography max-width 760 px centred; callout tones map to existing semantic colours.

- [ ] **Step 1:** Build `docsStore.ts` and `DocsView` with the gate only; swap the stub in `App.tsx`. Run `pnpm exec tsc --noEmit`.
- [ ] **Step 2:** Build `VaultSidebar` + `VaultTree` with file operations.
- [ ] **Step 3:** Build `NoteReader` (render, images, embeds, links, iCloud state, backlinks).
- [ ] **Step 4:** Build Search and Tags tabs, `QuickSwitcher`, `DocsSettings`.
- [ ] **Step 5:** `pnpm exec tsc --noEmit && pnpm test && pnpm build` — expect clean.
- [ ] **Step 6:** Verify by hand in an isolated dev build: `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev pnpm tauri dev`. **Do not run a plain `pnpm tauri dev`.** Check each: (a) with no `docs.json` and one registered vault, Docs attaches by itself; (b) with `docs.json` pointing at a temp folder, tree, create, rename, drag-move, delete-to-`.trash` all work and appear in Finder; (c) editing a note in another editor updates the open reader within ~2 s; (d) wikilink click, heading link, image embed, note embed, callout, tag click; (e) ⌘O; (f) switching to a project and back keeps the open note; (g) typing in a terminal while a large vault indexes shows no lag; (h) rename the vault folder away while Docs is open -> the unreadable state, no error spam in `logs/conduit.log`.
- [ ] **Step 7:** CSP check, because `tauri dev` does not apply the policy: `pnpm tauri build --debug --no-bundle`, run the binary with `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev`, open a note with an image embed, confirm it draws and `logs/conduit.log` has no `securitypolicyviolation` line. If blob images are blocked, add `blob:` to `img-src` in `src-tauri/tauri.conf.json` and repeat.
- [ ] **Step 8:** Commit `feat(docs-vault): Docs view with tree, reader, search and quick switcher`.

---

### Task 10: End-to-end spec, changelog, agent notes

**Files:**
- Create: `e2e/docs-vault.e2e.ts`
- Modify: `CHANGELOG.md` (under `## Unreleased`), `CLAUDE.md` (new section "Where Docs lives")
- Read first: `e2e/continuity-view.e2e.ts` and `wdio.conf.ts` (how a spec gets its own data dir and reaches a sidebar entry)

- [ ] **Step 1:** Write the spec: before launch, create a temp vault (`a.md` containing `# A\n\nSee [[b]].`, `b.md` containing `# B`, an empty `.obsidian/`) and write `<dataDir>/docs.json` `{"vaultPath":"<tmp>","created":false}`. Assert: clicking Docs shows the tree with `a` and `b`; opening `a` shows heading "A" and a `.docs-link`; clicking it shows heading "B"; creating a note through "+ note" makes `Untitled.md` exist on disk. The temp vault is a fresh non-git `mkdtemp` dir.
- [ ] **Step 2:** Run `pnpm build:e2e && pnpm test:e2e -- --spec e2e/docs-vault.e2e.ts` — expect pass. (Not a PR gate; record the result in the PR text either way.)
- [ ] **Step 3:** Add changelog bullets under `## Unreleased`:

```markdown
- **Added — Docs opens your Obsidian vault.** The Docs view finds the vault Obsidian already uses, asks which one when there are several, and offers to create one when there is none. Notes stay plain markdown files in your own folder.
- **Added — Vault files and folders.** Browse the vault as a tree; create, rename, move and delete notes and folders. Deleted items go to the vault's own trash folder.
- **Added — Notes rendered with Obsidian syntax.** Wikilinks, embeds, callouts, tags, highlights, task lists and properties are drawn as in Obsidian, and links open the note they point to.
- **Added — Vault search, tags and quick switcher.** Search every note, browse by tag, and jump to a note by name with ⌘O.
```

- [ ] **Step 4:** Add "Where Docs lives" to `CLAUDE.md`, in that file's existing style, covering: the file map; never write `.obsidian/` or `obsidian.json`; vault-relative paths and `vault_paths`; `docs.json` not `state.json`; the poll watcher and why no library; `vault_syntax_cases.json` as the tie between Rust and TS; `docsStore.ts` is standalone on purpose; rename does not rewrite links until stage 2.
- [ ] **Step 5:** Run the full pre-PR checks from Global Constraints — expect all clean.
- [ ] **Step 6:** Commit `docs(docs-vault): changelog, agent notes and e2e for stage 1`.

---

## Not in this plan

Stage 2 (CodeMirror editor, Live Preview, autosave and conflict bar, tabs, right column, rename that rewrites links, attachments) and stage 3 (graph). Each gets its own plan against the interfaces this one lands.
