# Artifacts and the in-app browser

Date: 2026-12-09. Status: design, awaiting approval.

## Intent

Conduit Rooms lets an agent write a page that opens beside its chat (an "artifact"), and
has a browser inside the app that the person and an agent both drive. The founder wants
both in Conduit, with the same screens and the same level of detail as Rooms.

Conduit already carries most of Rooms' engine for this and none of its screens:

- `sidecars/agents` has Rooms' artifact store, routes and the `write_artifact` tool,
  byte for byte. A hired agent can write a page today; nothing can open it.
- `sidecars/agents/src/browser/` is Rooms' browser, also byte for byte, but switched
  off: `/api/browser` answers 404 when embedded, hired agents are not given the four
  browser tools, and `playwright-core` is replaced by a stand-in at build time
  (`runtime/noBrowser.ts`), because compiled in it made the binary start only on the
  machine that built it.
- `src/agents` already has `lib/sealArtifact.ts`, `api/browserLive.ts` and the event
  folding for `artifact.created` and `browser.*`. The cards, the dock, the page dock and
  the browser dock were cut (`src/agents/README.md`, "Cut").

Rooms' source for everything below is `conduit-rooms` at commit `458078e`
(`apps/desktop/src/features/{dock,artifact,browser}`, `apps/sidecar/src/browser`,
`apps/sidecar/src/leads/browserTools.ts`, `packages/shared/src/browser.ts`).

## Goals

1. A page an agent wrote shows as a card under its reply and opens in a dock beside the
   chat, exactly as in Rooms: title, the menu of the conversation's other pages, "draw
   again", "whole window", close, a draggable edge with double-click reset.
2. The in-app browser, exactly as in Rooms: the person's installed Chrome run without a
   window on a profile of its own, its picture in the same dock, tabs, back, forward,
   reload, address bar, "open in my own browser", the accent edge and the agent's pointer
   with its word while an agent drives, and the pane opening by itself when an agent
   starts.
3. The browser's driver library is not shipped. Conduit offers to install it during the
   welcome and in Settings, and the browser is on exactly while the library and Chrome
   are both present. No restart is needed after installing.

## Non-goals

- Artifacts or the browser for coding sessions in terminals (Claude Code, Codex and the
  rest). They have no chat to dock beside. A later stage could offer them through an MCP
  server; nothing here should make that harder, and nothing here builds it.
- A browser route of its own, or a dock beside the workspace or the canvas.
- Sharing, exporting or editing a page.
- Shipping Chrome, or installing it for the person.

## Anti-goals

- The dock must never be mounted over, under or beside `.term-stack`, and must never
  change the box of a workspace or canvas page. It lives only on chat pages.
- The engine binary must still run where it was not built. Nothing of the library may be
  compiled in; `assertStandsAlone` stays as it is.
- An agent's page must not be able to reach the app, the engine, or the network.
- A build with no engine binary, and a machine with no Chrome, must behave as today.

## Constraints found in the code

- **Conduit's webview policy has `frame-src 'none'`** and `script-src 'self' blob:`. A
  frame filled through `srcdoc` (how Rooms shows a page) takes on the policy of the
  document that holds it, so an artifact's inline scripts would be refused even if the
  frame were allowed. Rooms' way does not carry over.
- **`tauri dev` does not apply the policy.** Anything about frames is proven only in a
  bundled build (`pnpm tauri build --debug --no-bundle`, then `logs/conduit.log`).
- **Rust has no HTTP client**; network reads shell out to `curl`.
- **The engine reads only under `<dataDir>/agents/`** for its own files.
- **A Lead's turn gets no app tools** (`appTools: []` when `turn.conduit` is set).
- **⇧⌘B is taken** (the task board), so Rooms' browser shortcut cannot be reused.
- Rooms' sidecar runs on Node. Conduit's engine is a Bun-compiled binary. Nobody has run
  `playwright-core`, loaded from disk, inside that binary.

## Approaches

For the driver library:

1. **Install on demand (chosen by the founder).** The library is fetched once into the
   data folder and loaded from disk when the browser is first wanted. The engine's copy
   of `browser.ts` stays Rooms' file. Risk: unproven under Bun. The founder declined a
   spike and will test it.
2. **No library: speak Chrome's protocol directly.** `browser.ts` uses about fifteen
   calls and already uses the protocol for the picture. Nothing to install but Chrome.
   Cost: `browser.ts` becomes Conduit's own and stops being a readable diff from Rooms.
   This is the fallback if approach 1 fails the founder's test; it changes only
   `sidecars/agents/src/browser/browser.ts` and removes the install step, so the rest of
   this design stands.
3. **Compile the library in.** Ruled out: it is what broke the binary.

For showing a page:

1. **The engine serves the sealed page over loopback, and the frame loads that address
   (my call).** A page loaded from a network address has its own policy, sent as a
   header, so Conduit's policy stays strict for the app itself and only `frame-src`
   gains `http://127.0.0.1:*`.
2. **`srcdoc`, as Rooms.** Ruled out by the first constraint above: it would need
   Conduit's own `script-src` to allow inline scripts and three library hosts.

## Design

### Stage 1: the dock and artifacts

**Screens.** Copy from Rooms into `src/agents/features/`, with the usual changes
(`tw:` prefix, `@agents/` imports): `dock/{Dock,DockFrame,DockProvider,useDock}`,
`artifact/{ArtifactCards,PageDock}`, and the cut lines in `MessageGroup.tsx` that draw
the cards. Add any icons the copies need. The dock's stored width key becomes
`conduit.dock.width`.

**Where the dock sits.** Inside each chat page, as the right-hand sibling of the
conversation: `AgentView` (hired agents and services) and `LeadView`. Each wraps its
content in `DockProvider` with `place` set to the route, so going elsewhere closes the
dock, as in Rooms. The dock is wrapped in an `ErrorBoundary` of its own, as in Rooms.
`AgentPage` and `LeadPage` hold no terminals, so this breaks no keep-alive rule.

**Serving a page.** A new engine route, mounted before the token check like the service
pass-through, because a frame cannot send the engine's token:

- `GET /api/artifact-pages/<artifact id>?key=<key>`
- `key` is derived per artifact from a secret file in the engine's data folder (same
  scheme as `mcp-key`: HMAC over the artifact id). A wrong or missing key and an unknown
  id answer the same 404.
- Any request carrying `Origin` is refused first. A sandboxed frame's navigation sends
  none; a script's fetch does.
- The answer is the page's HTML with `Content-Security-Policy` as a HEADER carrying the
  policy now in `sealArtifact.ts`, plus `X-Content-Type-Options: nosniff`,
  `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. The meta tag from
  `sealArtifact` is kept as well: two locks, as Rooms' comment says.
- The window gets the address from the artifact's own API answer (`pageUrl` on the
  single-artifact response), never by building it.

`PageDock`'s frame becomes `<iframe src={pageUrl} sandbox="allow-scripts">`, still
without `allow-same-origin`. `tauri.conf.json` `frame-src` becomes
`http://127.0.0.1:*`. That widening is acceptable only because nothing else in the app
creates a frame; a test asserts `PageDock` is the only `<iframe` in `src/`.

**This is the first task of stage 1, before any screen is copied**: a frame loading a
loopback page in a bundled build, on macOS. It has not been verified by anyone.
If WebKit refuses a loopback `http` frame inside `tauri://localhost` in the bundled
build, the builder stops and reports; the fix is a different transport, not a wider
script policy.

**Who can write a page.** Hired agents and services already can. A project's Lead gains
`write_artifact` and nothing else: its turn's tool list becomes that one tool, the tool
is named in the Lead's prompt, and the test that compares the prompt's list with what a
Lead is offered is extended. The Lead still gets no browser tools.
In code: `leadTurns.ts` passes `appTools: []` for a turn with `conduit` set; it passes
instead the one `write_artifact` tool, built by the same `writeArtifact(speaker, reply)`
in `appTools.ts` (exposed for this), so a Lead's page is stored and announced exactly
as any other.

### Stage 2: the browser

**Screens.** Copy `browser/{BrowserDock,BrowserView,AgentCursor,useAgentAtTheBrowser}`.
Copy is by Rooms' wording except "this Mac" becomes "this computer".

**Opening it.** A globe button in the chat header of `AgentView` and `LeadView`, and
⌥⌘B on macOS / Ctrl+Alt+B elsewhere while one of those pages shows (my call; ⇧⌘B is the
task board). Both are drawn only while agents are switched on.

**Availability.** One engine route, `GET /api/browser/availability`, answers
`{ chrome: boolean, library: boolean }`, decided fresh on every call:

- `library`: `<Conduit data dir>/agents/browser-lib/current/package.json` exists.
- `chrome`: Chrome found where the library's `chrome` channel looks on this platform
  (macOS: `/Applications` and `~/Applications`; Windows: the two Program Files folders
  and the per-user one; Linux: `google-chrome` / `google-chrome-stable` on the usual
  paths).

The engine owns that answer for its routes and tools. Rust's `setup_facts` answers the
same two questions itself for the welcome and Settings, because those must work with
the engine off or absent. So the two cannot disagree, the Chrome locations per platform
live in one JSON file that both sides read in a test (the `vault_syntax_cases.json`
pattern).

`/api/browser` leaves the embedded block list. Instead every browser route, and the
offer of the four tools at the start of a hired agent's turn, asks availability first.
Unavailable, the routes answer one refusal the window understands and the tools are not
offered. The globe button then opens a small setup panel in the dock in place of the
browser: one row per missing thing, "Install" for the library, a link to Chrome's
download page for Chrome.

**Loading the library.** `build.ts` keeps pointing `playwright-core` at a stand-in, now
`runtime/browserLib.ts`: its `chromium` object loads the real library from
`browser-lib/current` on first use (a `require` of an absolute path) and throws
`BrowserRefused` with a sentence naming Settings when it is missing. In `pnpm test` and
dev runs under Node the real package still resolves from `node_modules`.
`assertStandsAlone` is unchanged.

**Order of work in stage 2.** The loader comes first, with the library unpacked into
`browser-lib` by hand, so the founder can test the one unproven thing (the library
under the Bun binary) before the installer, the welcome row and Settings are built. If
that test fails, the installer is not built and approach 2 replaces the loader.

**Installing the library.** A Rust command, `browser_lib_install` (async, on the
blocking pool), and its twin `browser_lib_remove`:

1. `curl` the pinned npm tarball (`playwright-core`, the exact version in
   `sidecars/agents/package.json`) from `registry.npmjs.org` into a temp file under the
   data folder. No user data is in the request.
2. Compare its SHA-512 with a constant in Rust. A mismatch deletes the file and fails.
   A test compares the pinned version with `package.json`, so the two cannot drift.
3. Unpack with the system `tar` into `browser-lib/.new-<uuid>`, then rename to
   `browser-lib/<version>` and write `current` (a small text file naming the version,
   not a symlink: Windows). Older versions are removed.
4. Failure at any step leaves the previous state.

An app update that pins a new version makes `library` false again until the person
clicks Install once more; the setup panel says "needs an update".

**Onboarding.** `setup_facts` gains `browser: { chrome, library }`. The welcome's
computer check shows one OPTIONAL row, "Browser for agents", with an Install button
when the library is missing and a plain line when Chrome is. The same row is in
Settings → General under the agents switch, with Remove beside it once installed, and
an entry in `settingsNav.ts`. It never blocks finishing the welcome.

**What the browser may reach.** Unchanged from Rooms: web addresses only, no downloads,
an agent may not open an address on this computer or the local network. Known and
accepted, as in Rooms: that check reads the address as typed, so a redirect is not
caught; and the person's own typing in the address bar is not restricted.

**Stopping.** `browser.stop()` already runs when the engine stops. The engine stops on
quit, before an update, and when agents are switched off, so Chrome goes with it.

### Housekeeping

- `sidecars/agents/README.md`: the two rows about the browser are rewritten, one row
  added for the page route. `src/agents/README.md`: "Cut" loses the three items.
- Root `CLAUDE.md`: a section "Where artifacts and the in-app browser live"; the
  embedded rule's sentence about the browser is corrected.
- `CHANGELOG.md`: bullets under `## Unreleased`. No version files are touched.
- Work happens on `feat/artifacts-browser` in `.claude/worktrees/artifacts-browser`.

## Testing

- Pure and tested: the page key and its refusals, availability per platform, the
  checksum and version pin, the stand-in's missing-library sentence, the "one iframe"
  seam, the Lead tool-list comparison. Rooms' own tests for the copied files come with
  them.
- By hand in a bundled build, because dev proves nothing about frames: a page with an
  inline script and a CDN script opens; a page that tries `fetch` gets nowhere;
  `logs/conduit.log` shows no policy violation from the app itself.
- By the founder: the library loaded from disk under the Bun binary opens a page.

## Unverified until someone runs it

- `playwright-core` under the Bun-compiled engine (the reason approach 2 is kept ready).
- A loopback `http` frame under WebKit on macOS and WebKitGTK on Linux, and WebView2 on
  Windows, inside the built app's origin.
- Everything about the browser on Windows and Linux.

## Left to the builder

- The exact component placement inside `AgentView` / `LeadView` and the icons.
- The setup panel's layout, within Rooms' existing dock frame and components.
- File names for new engine and Rust modules, and the order of work inside each stage.
