# Docs Vault, Stage 2 (the editor) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make notes editable in Docs: a CodeMirror 6 editor with Live Preview, Source and Reading modes, autosave that never overwrites an outside change, tabs, backlinks and outline, link completion, pasted images, and a rename that updates links.

**Architecture:** Rust gains three things: a stat-checked write, link rewriting on rename, and attachment saving. Everything else is frontend. Editor logic that can be pure is pure and tested in node (text encoding, the buffer's save/reload/conflict rules, and which ranges Live Preview decorates, computed from CodeMirror's own markdown syntax tree); `NoteEditor.tsx` only wires those into a CodeMirror view.

**Tech Stack:** `@codemirror/state`, `view`, `commands`, `language`, `lang-markdown`, `autocomplete`, `search`, `language-data`, `@lezer/highlight` (new, frontend only). No new Rust crate.

**Spec:** `docs/superpowers/specs/2026-12-08-docs-obsidian-vault-design.md` (sections "Reading and writing notes", "The Docs view", "The editor"). Stage 1 plan and "Where Docs lives" in `CLAUDE.md` describe what exists.

## Global Constraints

- Branch `feat/docs-editor`, worktree `.claude/worktrees/docs-vault`. Never merge or push to `main` without the founder's approval.
- Commits: Conventional Commits scoped `docs-editor`. **No AI attribution trailer.**
- **Memory: one build at a time.** `cargo test -j 2 --lib <filter>` only, never while another session's `rustc` is running, never in the background beside another build. No cross-compile, no `pnpm build:e2e`, without asking. Prefer vitest.
- The editor never normalises a file. A buffer that was not edited is never written. Only the user's edits change bytes.
- A save is refused, never forced, when the file on disk is not the one that was read. Forcing is the user's click ("Keep mine").
- Conduit never writes inside `.obsidian/`. Every path is vault-relative and goes through `vault_paths`.
- Every new command is `#[tauri::command(async)]`.
- New Tailwind is not required; Docs keeps `src/docs/docs.css` with Conduit's tokens. If a `tw:` class is used it must carry the prefix.
- `src/docs/**/*.ts` pure modules must not import `src/store.ts`.
- Changelog bullets under `## Unreleased`; version files untouched.

## Scope of Live Preview in this stage

Decorated in place: headings, bold, italic, strikethrough, `==highlight==`, inline code, fenced code (highlighted, fences dimmed), wikilinks and markdown links (drawn as their label), bare URLs, tags, list bullets, task checkboxes (clickable), blockquotes, callouts (tinted lines with a styled title line), image embeds (the image, under its line), horizontal rules, `%%comments%%` (dimmed), frontmatter (dimmed block).

Shown as source in Live Preview, fully drawn in Reading mode (⌘E): tables, embedded notes, and frontmatter as a properties table. Editing those as widgets (the spec's Properties block, table grid, inline note embeds) is deferred to a later stage and said so in the changelog.

## Review Focus

1. **A file with CRLF line endings or a BOM, opened and edited.** Expected: the saved file keeps CRLF and the BOM; opened and not edited, it is never written.
2. **Obsidian saves the open note while Conduit has unsaved edits.** Expected: the conflict bar; nothing written until the user picks; "Load theirs" discards, "Keep mine" writes.
3. **Conduit's own autosave arriving back as a `vault-changed`.** Expected: ignored (no reload, no cursor jump, no conflict).
4. **Renaming a note that is linked in several styles** (`[[N]]`, `[[N|a]]`, `[[N#H]]`, `![[N]]`, `[t](N.md)`, a link through its alias). Expected: each keeps its style; alias links are left alone; a note that changed underneath is skipped and reported, not overwritten.
5. **Typing in a 5,000-line note.** Expected: decorations are computed for the visible range only; no full-document scan per keystroke.

## File Structure

| File | Responsibility |
| --- | --- |
| `src-tauri/src/vault_ops.rs` (extend) | `write_note`, `create_named_note`, `save_attachment` |
| `src-tauri/src/vault_links.rs` (new) | Rewriting links after a move: pure text rewrite + the vault pass |
| `src-tauri/src/vault_commands.rs` (extend) | `vault_write`, `vault_create_named`, `vault_save_attachment`, `vault_rename` gains `updateLinks` |
| `src/docs/editor/textCodec.ts` | BOM and line endings: file text <-> editor text |
| `src/docs/editor/buffer.ts` | A buffer's rules: dirty, what to do when the disk changes, when to save |
| `src/docs/editor/preview.ts` | Which ranges Live Preview decorates, from a syntax tree + selection (pure) |
| `src/docs/editor/previewPlugin.ts` | Turns those into CodeMirror decorations and widgets |
| `src/docs/editor/commands.ts` | Wrap selection (bold, italic, link), paste rules, link text for insertion |
| `src/docs/editor/complete.ts` | `[[` and `#` completion sources (pure ranking + CodeMirror adapter) |
| `src/docs/NoteEditor.tsx` | The CodeMirror view for one tab: load, save, conflict bar, modes |
| `src/docs/NotePane.tsx` | Tab strip, header, the kept-mounted editors, right column |
| `src/docs/NoteSide.tsx` | Backlinks and outline |
| `src/docs/docsStore.ts` (extend) | Tabs (path, mode, history per tab) replacing the single open note |

---

### Task 1: Stat-checked write, named create, attachments (Rust)

**Files:** `src-tauri/src/vault_ops.rs`, `src-tauri/src/vault_commands.rs`, `src-tauri/src/lib.rs` (handler names).

**Produces:**

```rust
#[derive(Serialize, Debug, PartialEq)] #[serde(tag = "kind", rename_all = "camelCase")]
pub enum WriteOutcome {
    #[serde(rename_all = "camelCase")] Saved { mtime_ms: f64, size: u64 },
    /// The file on disk is not the one that was read. Nothing was written.
    #[serde(rename_all = "camelCase")] Conflict { mtime_ms: f64, size: u64 },
    /// The note is gone (deleted or moved by another app). Nothing was written.
    Missing,
}
pub struct Expect { pub mtime_ms: f64, pub size: u64 }
pub fn write_note(root: &Path, rel: &str, content: &str, expect: Option<&Expect>) -> Result<WriteOutcome, PathError>;
pub fn create_named_note(root: &Path, name: &str, settings: &ObsidianSettings, active_note: Option<&str>) -> Result<String, PathError>;
pub const ATTACHMENT_MAX_BYTES: usize = 25 * 1024 * 1024;
pub fn attachment_folder(settings: &ObsidianSettings, for_note: &str) -> String;   // "" root; "./" beside the note; "./x" under the note's folder; else a vault folder
pub fn save_attachment(root: &Path, settings: &ObsidianSettings, for_note: &str, ext: &str, bytes: &[u8], stamp: &str) -> Result<String, PathError>;
```

Rules: `expect: None` is "Keep mine" (write whatever is there, still refusing a missing file's parent). A stat matches when size is equal and mtime differs by less than 1 ms. `write_note` only writes an existing regular file inside the vault (`Missing` otherwise) and uses `fsops::write_file` on the resolved path, so it is atomic and keeps the unix mode. `create_named_note` adds `.md`, checks `valid_note_name`, creates with create-new in the default new-note folder, and returns the existing path (no error) if a note of that name is already there, compared without case. `save_attachment` names the file `Pasted image <stamp>.<ext>` (then ` 1`, ` 2`… on a clash), accepts only `png jpg jpeg gif webp svg bmp avif`, creates the attachment folder if it is missing and its path validates, and writes create-new.

Commands: `vault_write(path, content, expectMtimeMs: Option<f64>, expectSize: Option<u64>)`, `vault_create_named(name, activeNote)`, `vault_save_attachment(forNote, ext, base64)` (stamp from the local clock, `%Y%m%d%H%M%S`). Each mutating command calls `changed`.

- [ ] Tests first: write with a matching stat saves and returns the new stat; a stale stat is `Conflict` and the file is untouched; `None` overwrites; a missing note is `Missing` and is NOT created; bytes round-trip exactly (CRLF, BOM, no trailing newline); hidden and outside paths refused; a directory refused; `create_named_note` makes `Name.md`, returns the existing one for `name` vs `Name`, refuses `a#b`; `attachment_folder` for `None`, `"/"`, `"./"`, `"./assets"`, `"Attachments"`; `save_attachment` creates the folder, suffixes on clash, refuses `exe` and oversized.
- [ ] `cargo test -j 2 --manifest-path src-tauri/Cargo.toml --lib vault_ops` fails, implement, passes.
- [ ] Commit `feat(docs-editor): stat-checked note write, named create, attachments`.

### Task 2: Rename that rewrites links (Rust)

**Files:** `src-tauri/src/vault_links.rs` (new), `vault_commands.rs`, `lib.rs` (`mod`).

**Produces:**

```rust
/// One link to rewrite: where it is and what it should now point at.
pub struct Rewrite<'a> { pub link: &'a Link, pub new_target: String }
pub fn rewrite_text(text: &str, rewrites: &[Rewrite]) -> (String, usize /* links changed */);
pub fn link_text(link: &Link, new_target: &str) -> String;
pub fn shortest_target(new_path: &str, files: &[String]) -> String;
#[derive(Serialize, Default, Debug, PartialEq)] #[serde(rename_all = "camelCase")]
pub struct RenameReport { pub links: usize, pub notes: usize, pub skipped: Vec<String> }
pub fn update_links(root: &Path, before: &VaultIndex, after_files: &[String], from: &str, to: &str) -> RenameReport;
```

Rules: a link is rewritten when, in the index from BEFORE the move, it resolved to `from` (or to a path under `from/`), AND with the file list from AFTER the move its target no longer resolves to the moved path. So a link through an alias, or by a name that still resolves, is left alone. `link_text` keeps the link's own style: wikilink `[[target#heading|alias]]` / `[[target#^block]]`, with its leading `!`; markdown link `[alias](target#heading)` with the target percent-encoded (space, `(`, `)`, `#`, `%`) and its `!`. A wikilink's new target is `shortest_target`: the name without `.md` when that name is unique in the vault ignoring case, else the vault path without `.md`; a non-note keeps its extension. A markdown link's new target is the vault path (with `.md`). `rewrite_text` replaces each link's `raw` on its own `line`, left to right, keeping the line ending. `update_links` reads each affected note, rewrites, and saves through `write_note` with the stat it just read; a note that changed in between is added to `skipped`, never overwritten. The renamed note's own outgoing relative links are not rewritten.

`vault_rename(from, to, updateLinks: bool)` returns `RenameReport` (zeros when `updateLinks` is false). It takes the index before moving, moves, refreshes, then updates links and refreshes again.

- [ ] Tests first: `link_text` for each style in Review Focus 4 plus an embed and a block ref; `shortest_target` unique vs clashing names and for an attachment; `rewrite_text` with two links on one line, a CRLF file, and a link whose `raw` also appears earlier inside inline code on the same line (only the real one changes); `update_links` on a temp vault: wikilink, alias form, heading form, embed, markdown link all follow a rename, an alias-text link (`[[The Alias]]`) is untouched, a folder rename follows notes under it, a note modified after the index was built is skipped and listed.
- [ ] `cargo test -j 2 --manifest-path src-tauri/Cargo.toml --lib vault_links` fails, implement, passes; then `--lib vault` once.
- [ ] Commit `feat(docs-editor): rename updates links that pointed at the note`.

### Task 3: Text encoding and buffer rules (frontend, pure)

**Files:** `src/docs/editor/textCodec.ts`, `buffer.ts`, tests beside them.

```ts
export interface TextShape { bom: boolean; eol: "\n" | "\r\n" }
export function decodeText(fileText: string): { doc: string; shape: TextShape };   // doc has no BOM and only "\n"
export function encodeText(doc: string, shape: TextShape): string;

export interface Stat { mtimeMs: number; size: number }
export interface Buffer { path: string; shape: TextShape; savedDoc: string; savedStat: Stat; conflict: Stat | null }
export function isDirty(b: Buffer, doc: string): boolean;                                  // doc !== savedDoc
export type DiskVerdict = "ours" | "reload" | "conflict";
export function onDiskChange(b: Buffer, doc: string, disk: Stat): DiskVerdict;
export function afterSave(b: Buffer, doc: string, stat: Stat): Buffer;
export const AUTOSAVE_MS = 2000;
```

Rules: `eol` is `"\r\n"` when the file has at least as many CRLF as bare LF line ends and at least one CRLF. `encodeText(decodeText(t).doc, shape) === t` for any text whose line endings are uniform; a mixed file is normalised to its dominant ending ONLY when saved after an edit (an unedited buffer is never written). `onDiskChange`: a disk stat equal to `savedStat` is `"ours"`; otherwise `"reload"` when the buffer is clean and `"conflict"` when it is dirty.

- [ ] Tests first, including: round trips for LF, CRLF, BOM+CRLF, no trailing newline, empty; mixed endings normalise to the dominant one; the three verdicts; `afterSave` clears a conflict and makes the buffer clean.
- [ ] `pnpm vitest run src/docs/editor` fails, implement, passes. Commit `feat(docs-editor): text encoding and buffer rules`.

### Task 4: What Live Preview decorates (frontend, pure)

**Files:** `package.json` (the CodeMirror packages), `src/docs/editor/preview.ts`, `preview.test.ts`.

```ts
export type Mark =
  | { kind: "hide"; from: number; to: number }                       // syntax characters not shown
  | { kind: "style"; from: number; to: number; cls: string }         // inline class
  | { kind: "line"; at: number; cls: string }                        // class on the line starting at `at`
  | { kind: "link"; from: number; to: number; target: string; heading: string | null; unresolved: boolean; external: string | null }
  | { kind: "tag"; from: number; to: number; tag: string }
  | { kind: "checkbox"; from: number; to: number; checked: boolean } // replaces "[ ]" / "[x]"
  | { kind: "bullet"; from: number; to: number }                     // replaces "-", "*", "+"
  | { kind: "image"; at: number; path: string; width: number | null }; // widget after the line ending at `at`
export interface PreviewInput {
  doc: string; tree: Tree;                       // from markdownLanguage (GFM)
  from: number; to: number;                      // visible range
  selection: { from: number; to: number }[];
  resolve(target: string): string | null;
}
export function previewMarks(input: PreviewInput): Mark[];
```

Rules: only nodes intersecting `[from, to]` are visited (`tree.iterate({from, to})`), so cost follows the viewport. A construct is left as source when a selection range touches it: for line-level constructs (heading, quote, list item marker, callout title, hr) "touches" means the cursor is on that line; for inline ones (emphasis, code span, link, highlight) it means the selection intersects the node. Wikilinks, embeds and tags come from `findLinks` / `findTags` run on the visible lines only, and are skipped inside code and frontmatter by the same rules as the index. Line classes: `cm-docs-h1`…`h6`, `cm-docs-quote`, `cm-docs-callout` + `cm-docs-callout-<tone>` (from `CALLOUT_TYPES`), `cm-docs-callout-title`, `cm-docs-code`, `cm-docs-frontmatter`, `cm-docs-hr`. Image embeds (`![[x.png]]`, `![](x.png)` resolving to an image) produce an `image` mark and their source is hidden unless touched.

- [ ] Add the packages (`pnpm add`), exact versions pinned by the lockfile.
- [ ] Tests first, parsing with `markdownLanguage.parser` in node: heading marks hidden with the cursor elsewhere and shown with it on the line; `**bold**` hides four characters and styles the middle; a code span; `==hi==`; a wikilink with alias hides everything but the alias and reports target and `unresolved`; a link under the cursor is not hidden; a tag; `- [ ] x` gives a checkbox and no bullet, `- x` a bullet; quote and callout lines with tone; a fenced block marks its lines and hides nothing inside; frontmatter lines; an image embed gives an `image` mark with its width; nothing is produced outside `[from, to]` (Review Focus 5: a 5,000-line doc with a 40-line window returns marks only within it).
- [ ] `pnpm vitest run src/docs/editor/preview` fails, implement, passes. Commit `feat(docs-editor): live preview decoration rules`.

### Task 5: The editor (frontend)

**Files:** `src/docs/editor/previewPlugin.ts`, `commands.ts` (+ test), `complete.ts` (+ test), `src/docs/NoteEditor.tsx`, `src/docs/docs.css`.

- `commands.ts` (pure, tested): `wrapSelection(doc, sel, before, after)` toggling an existing wrap; `linkTextFor(path, files, settings)` (wikilink with `shortest` name by default, markdown link when `useMarkdownLinks`); `pasteAsLink(selectionText, clipboard)` returning `[sel](url)` only when the clipboard is one `http(s)` URL and the selection is non-empty.
- `complete.ts` (pure ranking tested): after `[[` offer notes by `rankNotes`, inserting the shortest name and closing `]]`; after `[[Name#` offer that note's headings; after `#` at a word start offer tags by count.
- `previewPlugin.ts`: a `ViewPlugin` building a `DecorationSet` from `previewMarks` for `view.visibleRanges` on doc, selection and viewport changes. `hide` -> `Decoration.replace({})`; `checkbox` -> a widget whose click dispatches the one-character change; `image` -> a block widget (via a `StateField`, as CodeMirror requires for block decorations) that loads through `vault_asset`; link and tag marks carry data attributes and a `mousedown` handler: click follows (⌘-click opens a new tab), and only when the cursor is not being placed inside revealed source.
- `NoteEditor.tsx`: one `EditorView` per tab, created once and kept. Extensions: `markdown({ base: markdownLanguage, codeLanguages: languages })`, history, `markdownKeymap`, default keymap, `indentWithTab`, search, `EditorView.lineWrapping`, the completion sources, a compartment for mode (`live` = preview plugin; `source` = none), and an update listener that schedules autosave (`AUTOSAVE_MS`). Reading mode shows the existing reader over the editor (the editor stays mounted). Save: `encodeText` -> `vault_write` with the buffer's stat; `saved` -> `afterSave`; `conflict` -> conflict bar; `missing` -> a bar offering "Save as a new note". Also saves on blur of the window, on tab switch, on unmount, and on ⌘S. On `vault-changed` naming this note: `onDiskChange` decides; `reload` replaces the document in one transaction keeping the cursor's line. Conflict bar: "This note changed on disk" · "Keep mine" (write with no expectation) · "Load theirs". Paste: an image on the clipboard -> `vault_save_attachment` then insert an embed; a URL over a selection -> a link.
- [ ] Tests first for `commands.ts` and `complete.ts`; then build the plugin and the component.
- [ ] `pnpm exec tsc --noEmit && pnpm test`. Commit `feat(docs-editor): CodeMirror editor with live preview and autosave`.

### Task 6: Tabs, side column, link-aware rename (frontend)

**Files:** `src/docs/docsStore.ts`, `NotePane.tsx`, `NoteSide.tsx`, `DocsView.tsx`, `VaultFiles.tsx`, `NoteReader.tsx` (becomes the Reading surface inside a tab), `docs.css`; `src/docs/tabs.ts` (+ test) for the pure tab rules.

- `tabs.ts` (pure, tested): `openInTab(state, path, {newTab})`, `closeTab`, `back`/`forward` per tab, `followMove(state, from, to)`, `dropMissing(state, paths)`. Opening a note already open in another tab focuses that tab. The store keeps `tabs`, `activeTab`, and per-tab `mode` (`live` default) persisted in `conduit.docs`.
- `NotePane`: tab strip (close button, middle-click closes, ⌘W closes while Docs shows), header (back, forward, breadcrumb, mode menu Live Preview / Source / Reading, ⌘E toggles Live Preview and Reading), all tabs' editors mounted and hidden with CSS.
- `NoteSide` (collapsible, 260 px): Backlinks grouped by note with the linking line's text (read lazily through `vault_read`, cached per index), and Outline from the index headings; clicking an outline row scrolls the editor to that line.
- Clicking an unresolved link creates the note (`vault_create_named`) and opens it.
- Rename and drag in the tree: when the note has backlinks, `alwaysUpdateLinks === true` updates without asking, otherwise ask once ("Update N links to this note?"). Open buffers are saved first. The result toasts "Updated N links in M notes" and lists skipped notes.
- [ ] Tests first for `tabs.ts`; then the components.
- [ ] `pnpm exec tsc --noEmit && pnpm test && pnpm build`. Commit `feat(docs-editor): tabs, backlinks and outline, link-aware rename`.

### Task 7: Check in the app, changelog, notes

- [ ] Start the isolated dev build once (`CONDUIT_DATA_DIR_NAME=ConduitTauri-docs CARGO_BUILD_JOBS=2 pnpm tauri dev`) when no other build is running, pointed at a throwaway vault folder, and check by hand: type, autosave lands on disk byte-for-byte; edit the same note in another editor with and without unsaved changes (reload vs conflict bar); CRLF file keeps CRLF; checkbox click; link click and ⌘-click; `[[` completion; paste image; rename with links; tabs survive leaving Docs and coming back; typing in a terminal stays immediate while a note autosaves.
- [ ] `CHANGELOG.md` bullets under `## Unreleased` (editor, modes, autosave and conflict, tabs, backlinks/outline, completion, pasted images, link-updating rename, and what Live Preview leaves to Reading mode). Update "Where Docs lives" in `CLAUDE.md`. Extend `e2e/docs-vault.e2e.ts` with one edit-and-read-back test (not run here unless asked: it needs a full app build).
- [ ] Full gate, one command at a time: `cargo fmt --check`, `cargo clippy -j 2 --all-targets -- -D warnings`, `cargo test -j 2 --lib`, `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`.
- [ ] Commit `docs(docs-editor): changelog and agent notes for the editor`.
