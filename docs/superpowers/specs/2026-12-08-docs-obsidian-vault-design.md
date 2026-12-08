# Docs: an Obsidian vault inside Conduit

Date: 2026-12-08
Branch: `feat/docs-vault`
Status: design, awaiting approval

## Intent

The sidebar's Docs entry is a stub (`StubView` in `App.tsx`, under
`globalView === "docs"`). Conduit Rooms filled the same slot with a Notion-style block
editor that keeps its pages in its own database.

Conduit's Docs will instead be a window onto the user's Obsidian vault: the same folder of
markdown files Obsidian reads, shown with a folder tree, an editor with Obsidian's three
modes, and Obsidian's graph view. A note edited in Conduit is the same file, byte for
byte, that Obsidian would have written. Nothing is imported, converted or locked in.

Why a vault and not blocks: the notes already exist, they are plain files the user owns,
and every agent Conduit runs can already read and write markdown. A block database is a
second copy of the user's knowledge that only one app can open.

## Goals

1. Find the user's vault with no setup: one registered vault attaches by itself, several
   ask once, none offers to create one.
2. Files and folders: browse, create, rename, move, delete.
3. A full editor: Live Preview (default), Source and Reading modes, on CodeMirror 6, the
   engine Obsidian uses.
4. The graph view, at parity with Obsidian's: global and local, filters, groups, display
   and force settings.
5. Safe to use while Obsidian is open on the same vault.

## Non-goals

- Obsidian plugins, community or core-as-plugin APIs. No plugin is loaded or emulated.
- Obsidian themes and CSS snippets. Docs uses Conduit's theme tokens.
- `.canvas` files, PDF annotation, Dataview-style queries, Obsidian Sync, Publish.
- Math (KaTeX) and Mermaid in the first release. Both are cheap follow-ups and are kept
  out only to bound the first release. A note containing them still opens and edits; the
  block shows as its source.
- Editor splits. Tabs are in; side-by-side panes are not.
- Agent tools for the vault, and the phone. No MCP tool, bridge frame or root-chat scope
  is added. Agents reach a vault only the way they reach any folder today.
- Porting any Conduit Rooms Docs code. Its data model (blocks in a database) does not
  map onto files.

## Anti-goals

These would make the feature a failure even if everything above worked:

- A save from Conduit silently overwriting a change Obsidian just made, or the reverse
  going unnoticed in an open buffer.
- Conduit writing anything inside `.obsidian/`, or to Obsidian's `obsidian.json`.
- A note changing on disk because it was opened (reformatting, normalised line endings,
  a rewritten frontmatter block). Only the user's edits change bytes.
- Indexing or watching the vault making typed text in a terminal appear late.
- A path from the frontend reaching outside the vault.

## Constraints from this repo

- A command that reads more than a small file is `#[tauri::command(async)]`. Every vault
  command is.
- Nothing new goes in `state.json` (the orphan-sweep rule). Docs settings live in their
  own file.
- Lean dependencies on the Rust side. This design adds no Rust crate.
- The Rust job compiles on macOS, Windows and Linux. Vault code must be the same program
  on all three except where a block below says otherwise.
- `store.ts` cannot be imported under the node-env vitest, so pure logic lives in
  standalone modules with colocated tests.
- No native controls: new dropdowns use `Dropdown.tsx`.
- The webview has a content security policy that `tauri dev` does not apply. Images and
  embeds must be checked with `pnpm tauri build --debug --no-bundle`.
- `ErrorBoundary` may wrap the Docs view (it already wraps `global-view`); it is a
  conditionally mounted cover, not a terminal.

## Approaches

**Where the index lives.**

- A (chosen): Rust walks, watches and indexes; CodeMirror renders. File reads never cross
  the UI thread, and a 10,000-note vault costs the same shape of work as a 400-note one.
  Its cost is two opinions about what a link is (Rust for the index, the editor for
  drawing). One shared fixture file, read by both test suites, pins them together, the
  way `transcript_item_kinds.json` already does for transcripts.
- B: everything in TypeScript in a worker. One parser, but every file crosses the bridge
  as a string and the watcher has to be Rust anyway.

**How the graph draws.**

- A (chosen): `d3-force` for physics, Canvas 2D for drawing. Smooth to a few thousand
  nodes.
- B: WebGL, which is what Obsidian uses. It scales further, but WebKit caps live WebGL
  contexts and Conduit already spends one per terminal pane; a graph that takes one can
  push a terminal down to its canvas fallback.

Drawing sits behind a small interface (`GraphRenderer`: `resize`, `draw(frame)`,
`hitTest(x, y)`, `dispose`) so B can replace A if a very large vault needs it.

**The editor engine.** CodeMirror 6, added beside Monaco. Monaco stays for code files and
is not touched. Monaco was rejected for notes: fixed line heights and no cheap way to
replace a span of text with a rendered widget, which is what Live Preview is made of.

## The vault

### Finding one

`vault::registered_vaults()` reads Obsidian's registry and returns `{ id, path, name,
open, lastOpened }` for each entry whose folder still exists:

| OS | Registry file |
| --- | --- |
| macOS | `~/Library/Application Support/obsidian/obsidian.json` |
| Windows | `%APPDATA%\obsidian\obsidian.json` |
| Linux | `$XDG_CONFIG_HOME/obsidian/obsidian.json`, else `~/.config/obsidian/`, then the Flatpak (`~/.var/app/md.obsidian.Obsidian/config/obsidian/`) and Snap (`~/snap/obsidian/current/.config/obsidian/`) locations |

Shape: `{"vaults": {"<id>": {"path": "...", "ts": <ms>, "open": true}}}`. Every field is
optional when read; a file that is missing, unreadable or a different shape means "no
registered vaults", never an error. The file is only ever read.

### Attaching

Conduit keeps its choice in `<dataDir>/docs.json`:

```json
{ "vaultPath": "/abs/path", "created": false }
```

It follows the `mobile-devices.json` rules: an unparseable file is set aside as
`.bak.<secs>-<8 hex>` and defaults load; one that cannot be read refuses every write.

On opening Docs:

1. `docs.json` names a folder that exists: attach to it.
2. Otherwise read the registry. One vault: attach and save. Several: show the chooser.
   None: show the create screen.

The chooser lists each vault by folder name and path, newest `ts` first, plus "Choose
another folder" (any folder can be a vault; that is Obsidian's own rule). The choice can
be changed later under Settings -> Docs.

One vault is attached per machine. It is not per project and not per profile.

### Creating one

Shown only when no vault is registered and none is saved. The screen names the folder it
will make, default `<Documents>/Conduit Vault`, with a way to pick another place, and one
button. On confirm Conduit creates the folder, an empty `.obsidian/` inside it and a
`Welcome.md`, then attaches. Nothing is created at app launch or without the click.

Conduit does not add the new vault to Obsidian's registry: Obsidian rewrites that file
while it runs and would drop the entry or lose its own. The create screen says, in one
line, that Obsidian can open the folder with "Open folder as vault". The empty
`.obsidian/` is the one exception to "never write inside `.obsidian/`", and it happens
only at creation of a vault Conduit itself made.

### What Conduit reads from `.obsidian/`

Read-only, every key optional, re-read when the file's mtime moves:

- `app.json`: `newFileLocation` + `newFileFolderPath` (where a new note goes),
  `attachmentFolderPath` (where a pasted image goes), `useMarkdownLinks` and
  `newLinkFormat` (how an inserted link is written), `alwaysUpdateLinks` (whether a
  rename rewrites links without asking; absent means ask), `userIgnoreFilters`
  (excluded from index and graph).
- `graph.json`: the starting values for the graph's settings (see The graph).

Conduit's own Docs preferences (graph settings once changed, open tabs, tree expansion,
editor mode) are per machine in `localStorage` under `conduit.docs`, keyed by vault path.

### Paths

Every vault command takes a path RELATIVE to the vault root, with `/` separators. Rust
validates it per segment (no empty segment, no `.` or `..`, no NUL, no leading
separator, and on Windows no `:` and no 8.3 `~<digit>` segment) and walks it with
`symlink_metadata`. A symlink is listed and may be read when its target stays inside the
vault after canonicalisation; it is never written through and never followed out. This
is `phone_fs.rs`'s rule and should share its helpers where they fit.

Hidden from tree, index and graph: `.obsidian`, `.trash`, `.git`, any other dot folder,
and `userIgnoreFilters` matches.

### iCloud and folder access (macOS)

A vault under `~/Library/Mobile Documents` can hold notes that are not on this computer:
a note `Name.md` appears on disk as `.Name.md.icloud`. The index lists such a note under
its real name with `downloaded: false`; the tree marks it; opening it runs
`brctl download <path>` and waits for the real file to appear, showing "Downloading from
iCloud" meanwhile. Its links are unknown until then, so it sits in the graph with none.

If the vault folder cannot be listed at all (macOS folder permission refused), Docs
shows why and offers "Choose another folder" and a button that opens the Privacy
settings pane. It does not retry in a loop.

## The index

`vault_index.rs`, pure functions plus one owner struct held in Tauri state.

### Per note

```
NoteMeta {
  path,            // vault-relative
  name,            // file name without .md
  mtimeMs, size, downloaded,
  aliases,         // frontmatter `aliases` (string or list)
  tags,            // inline #tags and frontmatter `tags`, without '#', nested kept as a/b
  links: [ { raw, target, heading, block, alias, embed, line } ],
  headings: [ { level, text, line } ],
}
```

Non-markdown files (attachments) are listed with path, size and mtime only.

### What counts as a link, a tag, a heading

Extraction is a line scanner, not a full markdown parser. It skips frontmatter, fenced
code blocks, inline code and HTML comments, then finds:

- Wikilinks `[[target]]`, `[[target|alias]]`, `[[target#Heading]]`, `[[target#^block]]`,
  `[[#Heading]]` (same note), and the same with a leading `!` (embed).
- Markdown links `[text](target)` and `![alt](target)` whose target is not a URL with a
  scheme; the target is percent-decoded and a `<...>` wrapper removed.
- Tags: `#` followed by letters, digits, `_`, `-`, `/`, with at least one non-digit,
  not preceded by a word character.
- ATX headings (`#` to `######`).

Frontmatter is the first block between `---` lines at byte 0, parsed with `serde_yaml`
(already a dependency). YAML that does not parse costs that note its aliases and
frontmatter tags, nothing else.

### Resolving a link target

Obsidian's rules, in order; comparison is case-insensitive; `.md` may be omitted for
notes and must be present for other files:

1. The target, as a vault-root path, is a file.
2. The target, relative to the linking note's folder, is a file.
3. The target's last segment matches a file name (or, for notes, an alias). One match:
   that file. Several: the one whose path is shortest; ties broken by path order.
4. No match: the link is unresolved and names a note that does not exist yet.

The resolver is one pure function, `resolve(target, from, files) -> Option<path>`.

A same-note link (`[[#Heading]]`, empty target) is recorded by the scanner from stage 1
and is in the fixture, but resolves to the note itself and makes no graph edge. With
several registered vaults the chooser always asks; newest-first is only the list order,
never a default taken for the user.

### The fixture

`src-tauri/src/vault_syntax_cases.json` holds cases of the form
`{ "text": "...", "links": [...], "tags": [...] }` and resolution cases. Rust's scanner
and the editor's decoration finder (`src/docs/syntax.ts`) are both tested against it, so
the index and the screen cannot disagree about what is a link. A new syntax case is
added there first.

### Keeping it current

No watcher library. `vault_watch.rs` re-stats the vault on a thread: every 2 s while the
Docs view is showing, every 30 s while it is not, and at once when Conduit's window
gains focus. It compares `(path, mtime, size)` with the index, re-reads only files that
changed, and emits one `vault-changed` event carrying the changed, added and removed
paths. This matches how the rest of Conduit follows files (`useSessionDirs`,
`continuity_watch`), is one program on all three platforms, and has no inotify limit to
hit. A full stat pass over 10,000 files is tens of milliseconds, off the UI thread.

The first index of a vault reads every note once. It runs on the blocking pool and the
view shows the tree as soon as the walk is done, with links and graph filling in after.

Conduit's own writes update the index directly, so the editor never waits a poll to see
its own save.

### Commands

All `#[tauri::command(async)]`, all taking vault-relative paths:

`vault_status`, `vault_registered`, `vault_attach(path)`, `vault_create(path)`,
`vault_tree`, `vault_index` (all `NoteMeta` + attachments), `vault_read(path)`,
`vault_write(path, content, expect)`, `vault_create_note(path)`,
`vault_create_folder(path)`, `vault_rename(from, to, updateLinks)`,
`vault_trash(path)`, `vault_search(query)`, `vault_asset(path)` (bytes for an image),
`vault_save_attachment(name, bytes, forNote)`, `vault_obsidian_settings`.

## Reading and writing notes

- **Read** returns the text exactly as on disk, with the `(mtimeMs, size)` it was read
  at. Line endings and a BOM are kept and written back as found.
- **Write** carries that pair as `expect`. If the file on disk no longer matches, the
  write is refused with `conflict` and nothing is written. Otherwise it is a temp file
  in the same folder, fsynced and renamed over the note (the existing `write_file`
  does this and keeps the unix mode; reuse it).
- **Autosave** fires 2 s after the last edit, on tab switch, on leaving the Docs view,
  on window blur and before quit. There is no save button; ⌘S saves now.
- **A change from outside** (the watcher reports the open note changed): a buffer with
  no unsaved edits reloads in place, keeping the cursor line where it can. A buffer with
  unsaved edits is left alone and a bar appears: "This note changed on disk" with
  "Keep mine" (write, replacing) and "Load theirs" (discard edits). Never chosen for
  the user.
- **Rename and move** go through `vault_rename`. With `updateLinks`, Rust rewrites every
  link that resolved to the old path, in every note, keeping each link's own style
  (wikilink or markdown, alias, heading, embed mark) and using the shortest form that
  still resolves. Each rewritten file uses the same stat-checked atomic write; a file
  that changed underneath is skipped and reported. The frontend flushes open buffers
  first and reloads the ones that were rewritten. The result says how many links in how
  many notes changed. Renaming a folder does the same for everything under it.
- **Delete** moves the item into the vault's `.trash/` folder, keeping its relative
  path and adding a numeric suffix on a name clash. This is Obsidian's own "Obsidian
  trash" option and is recoverable from both apps. It is used whatever `trashOption`
  says, because the system trash would need a new dependency on three platforms.
  Links to a deleted note become unresolved; they are not rewritten.
- **New note** goes where `app.json` says (vault root when unset), named "Untitled",
  "Untitled 1", and so on, and opens with its title selected for renaming.
- **Pasting or dropping an image** saves it where `attachmentFolderPath` says (vault
  root when unset) as `Pasted image <yyyyMMddHHmmss>.png` and inserts an embed.

## The Docs view

Replaces `StubView` for `globalView === "docs"`. It is conditionally mounted, as now; on
unmount it flushes unsaved buffers. Open tabs and the active note are restored from
`conduit.docs` when it mounts again.

```
+----------------+---------------------------------------------+------------------+
| Files  Search  | [ Roadmap ] [ Daily/2026-12-08 ] [ Graph ]  | Backlinks        |
|  Tags          |---------------------------------------------|  Projects/Conduit|
|----------------| < >  Projects / Roadmap        Live v  ...  |   "...see        |
| v Projects     |                                             |   [[Roadmap]]"   |
|     Conduit    |  # Roadmap                                  |------------------|
|     Roadmap    |                                             | Outline          |
| > Daily        |  Shipping the sidebar next. See             |  Roadmap         |
| > Attachments  |  [[Conduit]] and #planning.                 |   Q1             |
|   Inbox        |                                             |------------------|
|                |  - [x] Sidebar                              | Local graph      |
|                |  - [ ] Docs                                 |    o---o         |
| + note  + dir  |                                             |     \  |         |
+----------------+---------------------------------------------+------------------+
```

- **Left column**: Files (the tree), Search (full text across the vault, done in Rust,
  results grouped by note with the matching lines), Tags (every tag with its count,
  nested tags as a tree; clicking one searches for it). The tree supports create,
  rename in place, drag to move, delete, and reveal-active-note. It is a new component:
  `FileTree.tsx` is bound to a session directory and git status and is not reused, but
  its row and keyboard behaviour is the model.
- **Centre**: tabs (a note, or the graph, per tab), back and forward through the notes
  visited in that tab, the breadcrumb path, the mode switch, and a menu (rename, move,
  delete, open in Obsidian via `obsidian://open?path=`, reveal in file manager, copy
  path).
- **Right column**, collapsible: Backlinks (linked mentions with a line of context;
  unlinked mentions are deferred), Outline (headings; click to jump), Local graph.
- **Quick switcher**, ⌘O while Docs is showing: fuzzy match over note names and
  aliases; Enter opens, ⌘Enter opens in a new tab, and a name with no match offers to
  create it.
- **Non-markdown files**: images open in a viewer tab; anything else shows its name,
  size and "Open in default app". Code files in a vault are not edited here.

Clicking a link opens its note in the same tab; ⌘-click opens a new tab. Clicking an
unresolved link creates the note (in the new-note location) and opens it. `[[#Heading]]`
and `[[Note#Heading]]` scroll to the heading.

## The editor

`src/docs/editor/`, CodeMirror 6 with `@codemirror/lang-markdown` (GFM on) and the
language-data package for fenced code highlighting.

One CodeMirror instance per open tab, kept mounted and hidden with CSS while its tab is
in the background, so undo history and scroll position survive a tab switch.

### Three modes

- **Source**: plain markdown with syntax colouring. No text is hidden.
- **Live Preview** (default): the document is still the markdown text; decorations
  change how ranges draw. A construct shows its rendered form unless the selection
  touches it, in which case its source shows.
- **Reading**: a rendered, non-editable view of the buffer. It uses `marked` (already a
  dependency, through `src/markdown.ts`) with extensions for the Obsidian syntax below,
  so embeds, callouts and wikilinks read the same as in Live Preview.

The mode is per tab, default from `conduit.docs`, switched with ⌘E (Live Preview and
Reading) as in Obsidian.

### Live Preview covers

| Construct | Unfocused | Notes |
| --- | --- | --- |
| Headings | marks hidden, sized by level | |
| Bold, italic, strikethrough, `==highlight==` | marks hidden, styled | |
| Inline code | backticks hidden, code style | |
| Fenced code | fence lines dimmed, highlighted by language | language label shown |
| Wikilinks, markdown links | shown as the alias or name, link style | unresolved ones dimmed; ⌘-click or click follows |
| Bare URLs | link style | opened in the system browser |
| Tags | pill style | click searches the tag |
| Lists, task lists | bullets drawn; `[ ]` and `[x]` as clickable checkboxes | clicking toggles the character in the text |
| Blockquotes | bar and indent | |
| Callouts (`> [!note] Title`) | boxed, icon and colour by type, foldable (`+`/`-`) | Obsidian's built-in type names and aliases |
| Image embeds `![[a.png]]`, `![](a.png)` | the image, with `\|width` honoured | |
| Note embeds `![[Note]]`, `![[Note#Heading]]`, `![[Note#^block]]` | the target rendered read-only inline, with a link to open it | nesting stops at depth 3 and at a cycle |
| Tables | rendered grid; click enters the source | cell-by-cell table editing is deferred |
| Frontmatter | a Properties block of key and value rows | editing a row rewrites that YAML line only; a block that does not parse shows as source |
| Horizontal rule, footnote refs, comments `%%...%%` | drawn / superscript / hidden | |

### Editing behaviour

Typing `[[` opens note-name completion (names, aliases, then `#` for headings of the
chosen note); `#` at a word start completes tags. Enter continues a list or task item
and ends it on an empty one; Tab and Shift-Tab indent. ⌘B, ⌘I, ⌘K (link) wrap the
selection. Pasting a URL over a selection makes a link. Find and replace in the note is
CodeMirror's own search panel.

An inserted link follows `useMarkdownLinks` and `newLinkFormat` from `app.json`
(wikilink, shortest path, when unset).

### The rule that keeps both apps safe

The editor never normalises. The buffer is the file's text; a save writes the buffer.
No trailing-whitespace trim, no final-newline fix, no reflow, no frontmatter reorder. A
test opens each fixture note, makes no edit, saves, and compares bytes.

## The graph

`src/docs/graph/`. Built from the index: one node per note, one per unresolved target,
optionally one per tag and per attachment; one edge per resolved or unresolved link
(and note-to-tag when tags are shown).

- **Physics**: `d3-force` (`forceLink`, `forceManyBody`, `forceCenter`, plus collide),
  run in a Web Worker so a large vault's simulation never blocks typing. The worker
  posts positions as a `Float32Array`; the main thread only draws.
- **Drawing**: Canvas 2D, device-pixel-ratio aware, behind `GraphRenderer`.
- **Interaction**: pan by drag on empty space, zoom by wheel and pinch about the
  pointer, drag a node (pinned while held, released after), hover highlights the node,
  its neighbours and their edges and fades the rest, click opens the note, ⌘-click opens
  it in a new tab, right-click offers open and reveal in tree.
- **Labels** fade in with zoom, by Obsidian's text-fade setting. Node radius grows with
  link count, scaled by the node-size setting.

Settings panel, the same four groups Obsidian has:

- **Filters**: search (the same query syntax as vault search, at least `tag:`, `path:`,
  `file:` and plain words), Tags, Attachments, Existing files only, Orphans.
- **Groups**: a list of (query, colour); a node takes the first matching group's colour.
- **Display**: Arrows, Text fade threshold, Node size, Link thickness, and Animate
  (replays the graph growing by note creation time).
- **Forces**: Centre force, Repel force, Link force, Link distance.

Starting values come from the vault's `.obsidian/graph.json`
(`showTags`, `showAttachments`, `hideUnresolved`, `showOrphans`, `colorGroups`,
`showArrow`, `textFadeMultiplier`, `nodeSizeMultiplier`, `lineSizeMultiplier`,
`centerStrength`, `repelStrength`, `linkStrength`, `linkDistance`), so the first graph
looks like the user's own. Changes are saved to `conduit.docs`, never back to that file.
The mapping from Obsidian's slider numbers to `d3-force` parameters is tuned by eye
against Obsidian on the same vault and written down as constants with a comment each;
exact numeric equality of layouts is not a goal, the same feel is.

**Local graph** (right column, and openable as a tab): the active note's neighbourhood
to a Depth setting (1 to 5), with its own Incoming links, Outgoing links and Neighbour
links switches, and the same display and force groups.

The graph opens from a button in the left column and as a tab like any note. It follows
`vault-changed` without restarting the layout: new nodes enter near a neighbour, removed
ones leave, the rest keep their positions.

## Stages

One design, three stages, each merged only when usable by itself.

1. **Vault.** Registry, attach, chooser, create, `docs.json`, path rules, index, watcher,
   tree with file operations, search, tags, quick switcher, Reading-mode rendering of a
   note (so stage 1 is already a working viewer), iCloud and permission states.
2. **Editor.** CodeMirror, Source and Live Preview, autosave and the conflict bar,
   completion, tabs and history, backlinks and outline, rename with link updates,
   attachments.
3. **Graph.** Global graph, settings panel and `graph.json` import, local graph.

## Testing

- **Rust unit tests**: registry parsing per OS path and for every malformed shape; path
  validation (every refusal, symlink out of vault); the scanner and resolver against
  `vault_syntax_cases.json`; the watcher's diff (added, changed, removed, renamed);
  write conflict; rename rewriting links in each link style; trash name clashes;
  `docs.json` corruption handling. Temp-dir vaults only; no test touches a real vault
  or the real `obsidian.json` (the registry path is a parameter).
- **vitest**: `src/docs/syntax.ts` against the same fixture; graph building and
  filtering from an index; the group-colour and local-graph-depth rules; quick-switcher
  ranking; the `graph.json` mapping; the Reading-mode `marked` extensions.
- **The byte-identity test** described under The editor.
- **By hand, in the built app** (component tests are deliberately absent in this repo):
  attach to a real vault with Obsidian open on it and edit the same note from both
  sides; an iCloud-evicted note; a 5,000-note generated vault for index time, typing
  latency in a terminal during indexing, and graph frame rate; the CSP check for images.
- **e2e**: one spec that points `docs.json` at a fixture vault in a temp dir, opens
  Docs, opens a note, edits it and reads the file back.

## What is left to the builder

- Module and file layout under `src/docs/` and the split of Rust into files.
- Exact CSS, within Conduit's existing tokens; the sketch above fixes regions, not
  pixels.
- Keyboard shortcuts beyond ⌘O, ⌘E, ⌘S, ⌘B, ⌘I, ⌘K, checked against Conduit's existing
  keymap so none collides; Docs shortcuts apply only while the Docs view is showing.
- The search query grammar beyond the four operators named, and result ranking.
- Graph constants (the slider-to-force mapping), tuned as described.
- Whether note embeds in Live Preview render through the Reading-mode renderer or a
  nested read-only editor.
- `CHANGELOG.md` bullets under `## Unreleased` per stage, and a "Where Docs lives"
  section in `CLAUDE.md` once stage 1 lands.

## Decisions made without the founder, to check

- Delete always uses the vault's `.trash/`, not the system trash.
- The watcher is a stat poll (2 s showing, 30 s hidden), not a file-watching library.
- One vault per machine, not per project or profile.
- Tabs yes, splits no.
- Unlinked mentions, table cell editing, math and Mermaid are deferred.
- Docs preferences are per machine in `localStorage`; only the vault path is in
  `docs.json`.
- A created vault is not registered with Obsidian.
