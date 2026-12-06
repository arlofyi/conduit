# File links and viewers (desktop + phone)

Date: 2026-12-06. Branch `feat/file-viewer`, from origin/main 1d9380a (0.59.0 + Unreleased).

## Ask

1. Opening and editing files must be easier, on the phone above all.
2. A file name an agent mentions is clickable/tappable and opens that file.
3. Markdown opens as a formatted preview, with zoom/text-size on the phone.
4. Images and diagrams (Mermaid) open on their own, zoom, and save as an image.

Every desktop (macOS, Windows, Linux) and both phones (iOS, Android).

## What existed

- Desktop: `openFile` opens a file as an editor tab; Ctrl/Cmd-click in the terminal opens a
  path (`resolve_terminal_path`). Markdown preview (`MarkdownPreview.tsx`) is a toggle that
  starts on Source; relative images are stripped; no Mermaid; `ImagePreview` has no zoom or
  save. The rich chat view (`SessionChat.tsx`) links nothing, and an `<a href>` in it
  navigated the whole webview away from the app.
- Phone: `FilesScreen` + `FileViewScreen` (monospace list, fixed 13pt; markdown preview is
  the chat renderer with images as `[alt]`; images are a non-zoomable `<Image>`). Chat text
  links nothing but http(s). The phone never learns a filesystem path (bridge whitelist), so
  it cannot map an agent's absolute `file_path` to a file on its own.

## Design

### One resolver for "the file the agent meant" (Rust)

`fsops::find_by_suffix(root, rel)` walks the session's folder (skipping dot-dirs,
`node_modules`, `target`, `dist`, `build`, `.venv`, links; capped at 50 000 entries and depth
16) for a file whose path ENDS with the token, shortest path first. Agents routinely write
`store.ts` or `components/Foo.tsx` for `src/components/Foo.tsx`.

- Desktop: `resolve_terminal_path` falls back to it when the direct join misses, so the
  terminal, the chat view and markdown links all gain it.
- Phone: new bridge message `fsresolve {sessionId, requestId, path}` ->
  `fsResolveResult {path, dir, line?, col?}`. `phone_fs::locate` accepts an absolute path
  (stripped of the session root, lexically then canonically), a relative one, or a bare
  name, with `:line[:col]` / `#L12`, and validates the result through the existing
  `resolve` (hidden names, links, 8.3 aliases) -- the walker can only ever SUGGEST a path.
  Session-scoped, so `session_scope` refuses a private session. An older desktop ignores the
  unknown frame; the phone times out after 6 s, falls back to `fsread` for a plain relative
  path, and otherwise says the computer needs an update.

### Finding paths in text (TypeScript, desktop + phone twin)

`fileLinks.ts` (`src/` and `mobile/src/logic/`, same cases in vitest and jest):
`findFileRefs(text)` returns path-like spans: a token with a `/` (or `\`) whose last segment
has an extension, or a bare `name.ext` with a known source/doc extension, plus `:line[:col]`
or `#L<n>`. URLs, `e.g.`, version numbers and domains are not paths. Inline code that is
wholly a path is a link; prose is scanned too. Nothing is validated up front: a click that
resolves to nothing shows "not found", which beats a stat per token per render.

### Desktop

- Chat view: assistant markdown, tool lines (`Read`, `Edit`, ...) and diff headers carry
  file links; one delegated click handler resolves against the session's directory
  (`effectiveDirOf`, then the project root) and calls `openFile` with `reveal`. Every
  anchor click is now intercepted (http(s) -> `open_external`).
- Markdown preview: opens in Preview by default for `.md` (Settings -> General, "Open
  Markdown as preview"; per-file toggle remembered in the pane). Relative images are loaded
  with `read_file_base64` and inlined as `data:` (16 MB cap, as before); relative links to
  files open them; `#anchor` scrolls. Mermaid fences render with `mermaid` (lazy chunk,
  `securityLevel: "strict"`, `htmlLabels: false` -- WebKit taints a canvas that draws a
  `foreignObject`, which would make "save as PNG" fail on macOS and Linux).
- Lightbox: clicking an image or diagram (in preview, chat, or an image file) opens a
  viewer with wheel/pinch zoom, drag pan, fit/1:1, and Save as PNG (and SVG for diagrams)
  through the dialog plugin's `save()` and a new async `write_file_base64` command.
- Worktree fix: the agent terminal's Ctrl/Cmd-click resolved against the project root for a
  worktree session; it now tries the session's real directory first.

### Phone

- Chat: tool lines, diff headers, inline code and prose paths are tappable (a
  `FileLinkContext` supplies the handler, so `AssistantMarkdown` stays memoized on text).
  Tap -> `fsresolve` -> `FileView` (or `Files` for a directory). A Files button sits in the
  chat header, not only in the session sheet.
- `DocView` (react-native-webview, no network, no navigation, no file access): markdown is
  rendered by markdown-it in RN (`html: false`), shown in the WebView with the app theme,
  native pinch-zoom plus A-/A+ text size (persisted). Mermaid is a vendored IIFE
  (`mermaid.min.js`, copied from node_modules by `metro.config.js` into a gitignored asset,
  injected only when a document has a `mermaid` fence). Relative images arrive through
  `fsDownload` and are injected as `data:`. Links post a message: files open in the app,
  http(s) goes through the existing confirm.
- Image viewer screen: pinch/pan/double-tap zoom with gesture-handler (no reanimated),
  Save to Photos (`expo-media-library` `Asset.create`, write-only), Share, and on Android
  Save to folder (the existing SAF picker). Diagrams are rasterized to PNG in the WebView
  at 3x before they reach it.
- Code view: text size A-/A+ and pinch, persisted per device; find-in-file.

### Not done, on purpose

- No http(s) images in previews: a remote image is a tracking beacon in an agent-written
  file. Shown as their alt text, as chat already does.
- No WebView editing of markdown; editing stays the plain editor.
