# CLAUDE.md

Guidance for Claude Code (and other AI agents) working in this repo. For human-facing
setup and architecture, see [README.md](./README.md) and
[CONTRIBUTING.md](./CONTRIBUTING.md) — this file captures the agent-specific workflow
and the gotchas that bite.

## What this is

Conduit — a Tauri v2 desktop app that runs multiple real `claude` CLI sessions side by
side. **Frontend:** React 19 + TypeScript in `src/` (state in `src/store.ts`, Zustand,
no Redux). **Backend:** Rust in `src-tauri/src/` (Tauri commands registered in
`lib.rs`). The README's "How it works" table is the file map — read it first.

## Commands

```bash
pnpm install
pnpm tauri dev                                       # run the app (dev)
pnpm exec tsc --noEmit                               # typecheck the frontend
pnpm build                                           # tsc + vite production build
cargo test   --manifest-path src-tauri/Cargo.toml    # Rust unit tests
cargo fmt    --manifest-path src-tauri/Cargo.toml    # format Rust
cargo clippy --manifest-path src-tauri/Cargo.toml    # lint Rust
```

Run the same pre-PR checks listed in CONTRIBUTING.md before claiming work is done.

### Running the dev app SAFELY (important)

A Conduit build reads/writes `~/Library/Application Support/ConduitTauri/state.json`. If
the **installed** Conduit.app is also running, a plain `pnpm tauri dev` shares that file
and **clobbers its project/session state**. Always isolate the dev build with the data-dir
override (read in `src-tauri/src/store.rs`):

```bash
CONDUIT_DATA_DIR_NAME=ConduitTauri-dev pnpm tauri dev
```

This writes to `…/ConduitTauri-dev/state.json`, so dev and the installed app coexist.
(On Linux the base is `~/.local/share/` — `$XDG_DATA_HOME` — and the same rule applies.)

## Testing reality

- **Rust** has `#[cfg(test)]` unit tests. Add tests for any new pure logic (parsers,
  helpers) and run `cargo test`. Prefer testing pure functions over wiring.
- **The frontend has a vitest suite** (`pnpm test`, `vitest.config.ts`, node env).
  Convention is **colocated**: `src/foo.ts` is tested by `src/foo.test.ts`. Add tests for
  new pure logic here the same way you would in Rust.
- **`.github/workflows/ci.yml` runs all of it** on every PR and push to `main` —
  typecheck + `pnpm test` + `pnpm build` on one job, `cargo fmt --check` + `cargo clippy
  -D warnings` + `cargo test` on another. Clippy is strict; fix the lint rather than
  weakening the gate.
- **The Rust job is a matrix: macOS, Windows AND Linux.** The three compile different
  programs (`tmux`/`session_budget` are cfg-gated; spawn, PTY, path and process-kill each
  have a Windows arm; memory, `ss`, hostname and the Tailscale paths each have a Linux arm),
  so a green macOS leg proves nothing about the other two. It was macOS-only for 76
  commits and the Windows build was broken that whole time. If you add a `#[cfg(windows)]`
  or `target_os = "linux"` block, that leg is the only thing that will ever compile or lint
  it. Note `not(windows)` means macOS AND Linux: a macOS-only assumption there (a path under
  `/Applications`, `open`, zsh) is a Linux bug. See "Where Linux lives".
- **From Linux, `scripts/check-other-systems.sh` answers for the other systems before a push**: it
  type-checks the desktop app and its tests for macOS and Windows (with stand-in C tools, so
  nothing is run) and bundles the phone app for iOS and Android. It proves they compile, not
  that they work: the tests run on real macOS and Windows machines in CI, and the Release
  workflow, started by hand, builds the iOS app on a Mac and publishes nothing. `phone-build.yml`
  builds both phone apps for a pull request that touches `mobile/`.
- **Component tests are deliberately absent.** Testing `Terminal.tsx` needs a mounted
  xterm, a PTY, and the Tauri bridge, and a shallow render would assert nothing worth
  maintaining. Verify UI changes with `pnpm exec tsc --noEmit` / `pnpm build` **and by
  launching the app** — never claim a UI change "works" from a typecheck alone.
- **There IS a GUI end-to-end harness, and it is not a PR gate.** `pnpm build:e2e &&
  pnpm test:e2e` builds the app with `--features wdio` and drives the real window with
  WebdriverIO (`wdio.conf.ts`, `e2e/`); `.github/workflows/e2e.yml` runs it on
  `workflow_dispatch` and pushes to `main`, not on pull requests, because it costs a
  full app build per run. It does not replace launching the app by hand for UI work —
  it covers three specific CLI-launcher assertions plus the conversation-continuity,
  Continuity-view and IDE-review specs. Every spec runs with `CONTINUITY_DB_PATH` pointed at a hermetic
  fixture DB, but that covers **Conduit's own READS only**: the vendored continuity
  plugin's `hooks.json`/`.mcp.json` set `CONTINUITY_DB_PATH` from `${user_config.dbPath}`
  (falling back to `~/.continuity`), so a `claude` a spec spawns inside a GIT repo writes
  the developer's REAL continuity DB. The Continuity-view spec is safe only because its
  project is a fresh non-git `mkdtemp` dir — keep any new spec that spawns an agent out of
  a git checkout, or it will. The fixture needs the `sqlite3` CLI; without it `onPrepare`
  warns and the Continuity-view spec skips itself. See "Where the `conduit` CLI lives" and
  "Where the Continuity view lives".
- **Two things in `wdio.conf.ts`'s `before` keep the suite honest** (found 2026-12-31, after it
  had been red on every system for weeks). It leaves the welcome (`e2e/welcome.ts`), which
  covers a fresh app and swallows its menus and keys. And it chooses the window once
  (`switchToWindow`): until then `@wdio/tauri-service` looks for the focused window before
  every element command, through a plugin this app does not carry, and waits 5 s each time,
  longer than most of the specs' own waits. A spec that clicks a sidebar row calls
  `showSessionRow` or `unfoldSessionRow` first. The run takes about 2 minutes; much more means
  one of these is back.
- **The e2e app is its own app, per checkout, and three things keep it that way**
  (`wdio.conf.ts`, `src-tauri/tauri.wdio.conf.json`, `e2e/sidebar.ts`). (1) Its bundle
  identifier is `com.conduit.tauri.e2e`. WebKit keeps `localStorage` by identifier, not by
  data directory, so with the app's own identifier every run wrote the INSTALLED app's
  `conduit.lastRoute`, `conduit.canvas` and the rest (found 2026-12-09, after a run had
  already pruned a live board). `CONDUIT_DATA_DIR_NAME` does not cover `localStorage`.
  (2) The data directory, temp directories and WebDriver port carry a tag made from the
  checkout's path, because two checkouts with an agent each ran the suite at once on one
  shared name: each wiped the other's data, and a run could drive the other's window. A
  `before` hook refuses a window whose data directory is not this run's. (3) A locked
  screen or sleeping display leaves the page `hidden`: no animation frame fires, a shell
  shown for the first time does not start and a dialog never finishes closing. Tests that
  need a painting window call `skipUnlessPainting`; run the suite with the screen awake
  (`caffeinate -d -u` is not enough when it is locked) before reading a skip as a pass.
  The sidebar folds a project with nothing running into Quiet, so a spec reaches a stopped
  session's row through `showSessionRow`, and a hook post that must set a session's
  conversation carries `hookKey`. `e2e/*.manual.ts` (the screenshot tour) is not in the
  suite.
- **`src/store.seam.test.ts` guards the session-directory seam** — it fails if anything
  outside the sanctioned consumers references `workingDirOf`. If you add a consumer that
  genuinely needs intent rather than reality, add it to that test's allowlist with a
  reason.

## Bumping the version

The version lives in **three** files and they must stay in lockstep:

| File | Field |
| --- | --- |
| `package.json` | `"version"` |
| `src-tauri/Cargo.toml` | `version` (the `[package]` one on line 3 — not a dependency) |
| `src-tauri/tauri.conf.json` | `"version"` |

After editing `Cargo.toml`, run `cargo build --manifest-path src-tauri/Cargo.toml` once so
`Cargo.lock` updates too. Quick sanity check that all three agree:

```bash
grep -E '"?version"?\s*[:=]\s*"[0-9]' package.json src-tauri/tauri.conf.json; sed -n '3p' src-tauri/Cargo.toml
```

### When to bump (SemVer, pre-1.0)

**A version marks an INSTALLABLE ARTIFACT, never a commit.** The trigger is building an
installer someone will actually run — not finishing a feature, not passing the gate, not
landing a branch. Work that is merged but never built is not a release and must not consume
a number.

This is the rule most easily broken while working fast. On 2026-09-19 six versions
(`0.37.1` → `0.41.0`) were cut in one day, one per feature batch, and at least two of them
were never installed by anyone — numbers spent on artifacts that never existed. The fix is
mechanical and lives below: **features accumulate under `## Unreleased`, and the number is
stamped at build time.**

Conduit is `0.MINOR.PATCH` until its first stable public release. Size is decided by the
*largest* change in the release:

- **MINOR** (`0.X.0`) — the release contains any user-facing **new capability**. Reset PATCH
  to `0`. One MINOR covers every change in that release, however many features it carries.
- **PATCH** (`0.x.Y`) — bug fixes, polish, perf, refactors, docs: **no** new user-facing
  capability anywhere in the release.
- **MAJOR** stays `0` until the first stable public release, which is `1.0.0`; after that,
  breaking changes bump MAJOR.

**Never number a feature as a PATCH to keep the minor number small.** Pre-1.0 the
MINOR-vs-PATCH split is the only signal the scheme carries, and a feature filed as a patch
is invisible to anyone scanning for what is new. There is no such thing as too many minors;
a high minor number costs nothing, a dishonest one costs the reader. (The `0.x.y` =
"x breaking / y everything else" convention some pre-1.0 *libraries* use does not apply
here: it exists to warn downstream code about API breakage, and Conduit has no API
consumers — only users asking "what can I do now that I couldn't before".)

A `-N` build suffix (e.g. `0.5.0-3`) is only for iterating installers of the *same* target
during testing — a real feature release gets a clean `0.x.0`.

### Keeping the changelog

`CHANGELOG.md` is the source of truth for what shipped when. It is written in TWO steps, and
separating them is what stops a version being spent on an artifact nobody installs.

**1. Every change lands under `## Unreleased`, immediately.** A feature is not done until its
bullets are there. No version number is chosen, and the three version files are NOT touched.

**2. At installer build time, stamp it.** Rename `## Unreleased` to `## X.Y.Z — YYYY-MM-DD`,
bump the three version files to match, run `cargo build` so `Cargo.lock` follows, and build.
That single commit is the release. Then add a fresh empty `## Unreleased` above it.

A version bump with no matching changelog entry — or a stamped entry whose version disagrees
with the three files — is incomplete work.

- **Bullets stay granular; the RELEASE does not.** Each user-facing feature gets its own
  bullet, and unrelated features are never merged into one vague line. But many bullets
  belong under one version — that is what a release *is*. (This used to read "one entry per
  increment", which was about keeping bullets distinct and was misread as "one version per
  feature". That misreading is what produced six versions in a day.)
- **Header format:** `## X.Y.Z — YYYY-MM-DD`, newest first. **No contributor names**, no
  author attribution — describe the change, not who made it.
- **Bullets:** `- **Added|Changed|Fixed — short title.** user-facing description.` Write for
  someone using the app, not reading the diff.
- **Reconstructing history:** when commits landed without changelog updates, derive each
  release's contents from the git range between version-bump commits (`git log
  <prev-bump>..<next-bump>`), **not** from commit dates — feature branches merge after their
  commit dates, so a commit can belong to a later release than its date suggests.

## Conventions

- **Commits:** Conventional Commits (`feat`, `fix`, `docs`, `spike`, `chore`), scoped —
  e.g. `feat(usage): …`. **Never add a `Co-Authored-By: Claude` (or any AI
  attribution) trailer** — it makes GitHub display "claude committed" on every
  commit. The full history was scrubbed of these on 2026-07-10; don't reintroduce
  them.
- **Branches:** one `feat/<topic>` branch per change; integrate to `main` with a merge
  commit: `git merge --no-ff feat/<topic> -m "Merge feat/<topic> into main"`.
- **Never push or merge to `main` without explicit human approval.**
- **Design workflow:** non-trivial features get a spec then a plan under
  `docs/superpowers/specs/` and `docs/superpowers/plans/` before implementation. Keep
  those docs as the record of *why*.

## Architecture gotchas (don't reintroduce)

- **A terminal view may unmount; the process may not die with it.** The PTY belongs to Rust,
  never to a mounted `xterm`. Unmounting a `TerminalView` disposes its xterm and sends
  `pty_detach { sessionId, attachment }`; the process keeps running and the next mount
  re-attaches to it (under tmux only a cold-start snapshot a headless spawn held back is
  replayed, and tmux redraws after the size nudge; without tmux `attach_frame` replays the
  snapshot, then the output ring). So a page change, a closed tab or a removed canvas card
  is safe. Killing is only `pty_kill` / retire. **All spawning goes through `ensureSpawned`
  (`src/sessionSpawn.ts`)**, the one caller of `pty_spawn`: it queues per session
  (`spawnSequence.ts`) and answers `"spawned" | "attached" | "skipped"`. Never call
  `pty_spawn` anywhere else, or two starts race and one drops the first prompt. `pty_detach`
  clears the sink only when the attachment id matches, so a late detach from an old mount
  cannot cut off a newer one. **Inside a page the old rule still holds:** terminals are
  placed by CSS in stable id order; never reorder or reparent them, because that now costs a
  detach and re-attach (a repaint, and xterm-side state such as scroll position and
  selection is lost) on every visible agent. See "Where routing lives".
  **`pty_spawn` for a live session runs NONE of the spawn setup**: right after `SPAWN_GATE`
  it calls `PtyManager::reattach` (with a channel) or returns at once (headless). That path
  now runs on every return to a page, once per mounted terminal, and the setup is not
  idempotent (it appends fleet blocks to `AGENTS.md`, re-baselines agy's conversation
  capture, shells out, rewrites hook/MCP files). Put new spawn-time work below that check.
  A re-attach to a session whose program has exited (its entry stays in the map off Windows)
  gets the `[process exited]` notice at the end of its first frame (`SinkState::exited`).
- **Lean dependencies.** The Rust side intentionally has no outbound HTTP client; network
  calls shell out to `curl` (see `claude_status.rs` / `claude_usage.rs`). Don't pull in
  `reqwest`/`tokio` for a couple of GETs without a real reason. The one exception is the
  official `tauri-plugin-updater`, which brings its own HTTP+TLS stack (streaming download
  + minisign verify + self-replace) — that's not a violation of the curl rule, which
  targets hand-rolling a client for a couple of GETs.
- **`claude` spawns must scrub `npm_config_prefix`.** Launching Conduit via a package
  manager leaks `npm_config_prefix` into the env; nvm then refuses to initialize in the
  login shell and `claude` falls off `PATH`. Both spawn sites — `pty.rs` and the
  `claude -p` titler in `lib.rs` — call `env_remove("npm_config_prefix")`. Keep that when
  editing spawn code.
- **A command that spawns a process or reads more than a small file must be
  `#[tauri::command(async)]`.** A plain sync Tauri command runs on the main (UI) thread on
  every platform, and that thread also carries `pty_write` and every terminal-output
  `Channel` delivery — so a polled `git` call there makes typed text appear late, and a
  slow repo (seconds, e.g. cloud-synced) makes the whole app stall. `(async)` on a sync fn
  runs it on the thread pool with no signature change. `pty_write` / `pty_resize` stay sync
  on purpose: they are cheap, and their ORDER is the keystroke order. `pty_spawn` is
  off-thread under two locks — `SPAWN_GATE` (lib.rs) keeps spawns one-at-a-time because
  their setup read-modify-writes files sessions share, and `PtyManager`'s `lifecycle` keeps
  a spawn and a teardown of the same session from interleaving — and `Terminal.tsx` holds
  keystrokes until its spawn resolves.
- **Terminal output is coalesced, not sent per read** (`pty::next_output_batch`,
  `OUTPUT_FRAME`). Each send is one script evaluation on the UI thread, and TUI agents repaint
  in many small writes. The first chunk after a quiet spell is never held, so keystroke echo
  stays immediate; only a stream is merged into ≤ one frame per `OUTPUT_FRAME`.
- **Secrets.** The plan-usage path reads Claude Code's OAuth token from the macOS Keychain
  (`security find-generic-password`) only on explicit user action, holds it in memory, and
  never writes it to disk. Don't log the token or persist it.

## Where Tailwind lives

`src/tailwind.css` (Tailwind 4 through `@tailwindcss/vite`), imported in `main.tsx` AFTER
`theme.css`. Settings (`Settings.tsx`, `SettingRow` in `ui.tsx`) is the first surface
written in it; everything else is still `theme.css`. Four rules hold it together:

- **Every class has the `tw:` prefix** (`tw:flex`, `tw:hover:bg-hover`). Tailwind makes a
  rule for any utility NAME it finds in `src/`, used as a class or not, and `theme.css`
  already uses `hidden` and `visible` as state classes on the keep-alive terminals
  (`.term-host.hidden` is `visibility`, never `display`). Unprefixed, a `.hidden
  { display: none }` lands on every hidden terminal host. Code copied from Conduit Rooms
  (unprefixed) must have the prefix added.
- **No preflight.** Only `tailwindcss/theme.css` and `tailwindcss/utilities.css` are
  imported. The base reset would restyle the whole app, which is written on browser
  defaults plus `theme.css`'s own small reset. So a utility cannot assume a reset: give a
  border its colour, a heading its size.
- **Utilities are in no cascade layer.** `theme.css` is unlayered, and unlayered CSS beats
  every layer whatever the specificity: a layered `p-3` loses to `* { padding: 0 }`.
- **The theme starts empty** (`--color-*: initial` and friends) and exposes Conduit's own
  variables (`bg-panel`, `text-mid`, `border-line`), so a utility follows all three themes
  and `bg-red-500` does not exist. A theme variable is renamed by the prefix
  (`--tw-text-heading`): do not reference one by its unprefixed name inside `@theme`.
- The Settings section list and its search live in `src/settingsNav.ts` (pure, tested). A
  new Settings page needs an entry there with keywords, or search cannot find it. The
  `settings-nav-item` class on a nav row has no style; the e2e specs find rows by it.

## Where the Claude status/usage feature lives

Service status + subscription/local usage (distinct from per-session hook status):

- Rust: `src-tauri/src/claude_status.rs` (status.claude.com), `src-tauri/src/claude_usage.rs`
  (local consumption + best-effort plan limits via `/api/oauth/usage`; returns usage per
  account -- `Vec<ClaudeAccountUsage>`), `src-tauri/src/agy_usage.rs` (agy quota per account).
- UI: `src/components/Claude{StatusPill,Popover,StatusWarning}.tsx` for service status;
  the usage meter itself is the unified `src/components/UsagePanel.tsx` (all accounts, both
  agents, driven by `usagePrefs`; configured in `UsagePrefsPanel.tsx` under Settings ->
  Usage display). Polled by `src/hooks/useClaudeAmbient.ts`; state in `src/store.ts`
  (`claudeUsage` array + `agyUsageByAccount` map + `usagePrefs`).

## Where cross-project panes live

A layout is keyed by project, so for years "which project is this tab's session in" was
answered by "the layout it is in" and nothing stored it. `WsTab.projectId` is the whole
feature: set ONLY on a BORROWED tab -- a session lent from another project into this
layout's panes.

- **Absent means the host project**, and every tab written before this feature is absent.
  That is what makes existing `state.json` files and the Rust struct forward-compatible;
  two Rust tests pin it (an old tab must not deserialize as an orphan, a borrowed one must
  survive a round trip, a local one must not grow a `projectId` key). Read it through
  `tabProjectId` (`src/layout.ts`), never off the object, so the absent case is handled once.
- **`repairLayout` must validate a foreign tab against its OWN project.** It moved out of
  `store.ts` into `layout.ts` precisely so this is testable: a repair runs on EVERY layout
  write, so checking a borrowed tab against the host would prune it the instant it was
  created and the feature would look broken rather than absent. `store.ts` keeps a thin
  `validateLayout` wrapper that supplies `uid()`.
- **Removal repairs EVERY layout, not the owner's.** `revalidateAllLayouts` runs on
  `removeSession`/`removeProject` because a dead session may be sitting in someone else's
  panes. It skips persisting layouts that did not change.
- **Placement has no ownership gate.** `TerminalStack` (`src/components/TerminalStack.tsx`)
  places every session the page shows, whichever project it belongs to, with CSS alone
  (`src/placement.ts`), so a borrowed tab needed no remounting -- only dropping the
  ownership gate in pane placement. Canvas placement never regains that gate either, now
  that the board is global (see "Where the orchestration board lives" below): membership is
  the node list, which spans every project by design, so a borrowed tab and a canvas node
  answer "whose is this" the same way.
- **Differentiation is all-or-nothing per layout.** `isMixedLayout` decides; when true
  EVERY tab is badged, not just the visitors, because badging only the foreign ones makes
  "no badge" mean "the host", which is the knowledge the badge exists to supply. When
  false, the strip renders exactly as it did before.
- **The sidebar-to-pane drag crosses component trees, so it travels as a MIME type.**
  `SESSION_DRAG_MIME` + `hasSessionDrag`/`readSessionDrag` (`layout.ts`). `dataTransfer.getData`
  is blocked during `dragover` and only `types` is readable, so advertising a custom type is
  the ONLY way a drop target can know a drag is droppable before it lands -- which is what
  the pane overlay needs in order to render at all. A module-level variable could not do it:
  the overlay is gated on React state in a different tree. `.group-chrome` sits above
  `.term-stack`, so the tab strip must accept the drop itself; the pane overlay never sees a
  pointer over a strip. `insertTabAt` dedupes by ref because a session is ONE mounted
  terminal placed by the first group holding it -- a duplicate ref leaves the second pane
  permanently blank.
- **Project colours resolve through ONE function: `resolveProjectColor` (layout.ts).**
  Precedence: a user-CHOSEN colour (`Project.color` in state.json, set via the project's
  right-click swatch row) > the derived `projectAccent` while the per-machine
  `autoProjectColors` pref (Settings → General, default on) is on > null, which every
  `--proj-accent` consumer renders through its neutral CSS fallback. The original rule
  survives in halves: a colour the user did NOT choose is still never stored (derived
  accents stay derived, now mapped onto the curated `PROJECT_PALETTE` instead of the raw
  HSL wheel), and only an explicit pick becomes state. Never call `projectAccent`
  directly from UI — go through the resolver or the sidebar/tab colours disagree.
- Design: `docs/superpowers/specs/2026-08-23-cross-project-panes-design.md`, which also
  records why this ships BORROWED TABS rather than the single global `workspaceLayout` the
  July spike proposed, and which of that spike's risks do and do not apply.

## Where the orchestration board lives

The canvas used to be per-project and auto-placed every live session in a grid, so
position carried no information. It is now one global board across every project, and
membership is curated by hand: it starts empty, and a session arrives only by being
dragged in from the sidebar.

- **`pruneCanvas` only prunes.** It drops a node whose session is gone; it never adds one
  for a session that exists. That asymmetry is the whole feature — a session existing is
  not a reason for it to be on screen, which is what makes a position on the board mean
  something instead of being wherever the last auto-layout put it.
- **`CanvasNode.projectId` is required** — the opposite of `WsTab.projectId`, which is
  absent for a tab in its own project's layout and present only when borrowed. A layout
  always has a host project for absence to mean; a global board has none, and a session id
  alone does not locate its project without scanning every one of them. Don't make this
  field optional to "match" the borrowed-tab convention — the two are answering different
  questions.
- **Z-order is derived, never stored.** `sectionsByZ` sorts sections back-to-front by area
  (largest first, so a nested section paints over its parent) and cards paint in plain
  document order after them. There is no z field to maintain and must never be one:
  reordering an array reorders the DOM nodes React renders from it, React reorders DOM to
  match list order, and a reorder is a reparent — which detaches and re-attaches the
  terminal under it (a repaint, and the xterm's scroll and selection are lost; see the
  terminal-lifetime rule at the top of this file). If a future "bring to front" needs stored
  order, it has to be a *separate* sort key read only for paint order, never the array
  itself.
- **The stack carries `translate()` only; the underlay keeps `scale()`.** `.canvas-underlay`
  is DOM and SVG, which a `transform: scale()` renders as vectors — cheap and always crisp.
  `.term-stack` holds real terminals, which under a CSS scale would resample a rasterized
  glyph atlas into blur. So canvas terminals are placed in **screen pixels** (`node.x * zoom
  + pan.x`, in `placeCanvasSession`, `src/placement.ts`) and rasterize natively via
  `fontForZoom` (`src/terminalZoom.ts`), which quantizes zoom to a ladder of integer font
  sizes — a fractional font size gives a fractional cell width whose rounding error
  accumulates visibly across a row. **A terminal must never be refit for a zoom change** —
  only a real change in the logical box or the base font may call `fit()`
  (`fitInputsChanged` in `Terminal.tsx` gates every fit path on this, including the
  font-zoom effect's own). Refitting on zoom is what used to rewrap a running agent's output
  every frame of a pinch gesture; the gate is what stops it. Below the legibility floor
  (`LIVE_ZOOM_MIN`) terminals drop to cards instead — DOM, crisp at any scale, no rasterizer
  needed — and return crisp on settle once the zoom rung is chosen.
- **`.canvas-underlay` and `.term-stack` are siblings, not ancestor/descendant** — the
  stack paints above at a higher z-index, and each *visible* terminal takes
  `pointer-events` back individually so its own content is interactive. This means a
  listener bound to the underlay never sees a pointer or drag that is currently over a
  placed card's terminal body — it bubbles straight past the underlay to whatever the next
  real ancestor's handler is. **This hazard bit the build five separate times**: the
  wheel handler (pan/zoom), the sidebar-to-board drop handler, marquee selection
  drag-tracking, and — worst, because there's no capture-phase workaround for CSS
  stacking — the attention rail and edge pips, which cannot paint above a terminal at all
  if mounted inside `.canvas-underlay`'s own stacking context, no matter what z-index they
  declare (`CanvasRail.tsx`'s own doc comment calls this out by count). The fix is always
  the same shape: bind at the common ancestor (capture phase, for input) or mount as a
  sibling *after* `.term-stack` in `CanvasPage` (for paint). Don't add a new
  interactive or visible layer as a JSX prop on `.canvas-underlay` or a child of it —
  check whether it needs to win against a terminal first.
- **Section membership is geometric and captured once, at drag start** (`membersOf` in
  `onPointerDown`), never recomputed on `pointermove`. Recomputing mid-drag would mean a
  card could fall out of (or into) a moving section as it crosses the boundary, so
  "drag a section" would sometimes not drag everything the user saw inside it when they
  grabbed it. A resize is deliberately excluded from capture — it changes what the section
  contains rather than moving anything, so it has no members to move.
- **Canvas state lives in `localStorage`, not `state.json`, on purpose.** `state.json` is
  the Rust-owned store, and an unparseable value there is an empty `Store` — which the
  startup orphan sweep (see "Where session persistence's safety net lives") reads as
  every live tmux session being orphaned, and kills them all. A corrupt canvas blob must
  never be able to do that to a running fleet, so it stays in its own key
  (`conduit.canvas`), read defensively (`readCanvas` falls back to `emptyCanvas()` on a
  parse failure, and takes a one-time `.bak` snapshot of the unreadable value on the next
  write rather than silently overwriting it).
- Design: `docs/superpowers/specs/2026-09-08-canvas-orchestration-board-design.md`.
- **Nothing is pruned before the store has loaded** (`boardFor` in `canvas.ts`): with no
  projects yet every card's session reads as gone, and the prune then wrote an empty board
  over the saved one. Only the main window persists a prune; other windows may not have a
  session yet.
- **`readCanvas` repairs the shape** (`parseCanvas`): a blob that parses but has a
  non-finite pan or zoom, or a node with no `projectId`, must not reach placement.
- **Another window's board is adopted through the `storage` event** (`adoptBoard`: their
  nodes and sections, this window's pan and zoom). Each window used to write its whole
  copy, so the last writer erased the other's cards.
- **Board input is gated on `overBoard`** (CanvasView): plain-wheel pan, dragover and drop
  act only when the pointer is over the board, because the handlers are bound at the
  common ancestor, which also holds the tab row and the rail. Board keys (undo, redo,
  delete, Escape) do nothing while a dialog is open (`modalOpen`, `keyboardGuards.ts`).
- **Fit and 100% land on the zoom ladder** (`fitSnapped`, `resetZoom` in
  `terminalZoom.ts`). A zoom off the ladder is a fractional font size.
- **A card whose terminal is not mounted in this window draws a summary body**
  (`mountedInWindow`), never an empty frame.

## Where memory lives

Stage 1 of `docs/superpowers/specs/2026-12-19-memory-ledger-and-tiered-vaults-design.md`.
Rust: `memory_scope.rs` (scopes, folder names, the read chain; pure), `memory_settings.rs`
(`memory.json`), `memory_store.rs` (one ledger), `memory_access.rs` (`decide`, `readable`;
pure), `memory_record.rs` (hook verb to event; pure), `memory.rs` (the managed `Memory`, the
work record, the "What changed" commands). Window: `src/docs/changes.ts`, `lineDiff.ts`,
`WhatChanged.tsx`.

- **Files.** `<dataDir>/memory.json`; `<dataDir>/memory/scopes/<scope dir>/ledger.db` and
  `blobs/<aa>/<sha256>`; a private session's compartment is
  `<dataDir>/memory/private/session-<id>/`, never anywhere else. Files 0600, folders 0700
  (`files_are_private`). A scope id names a folder only when it is 1 to 128 of
  `[A-Za-z0-9_-]` (`keys_round_trip_and_bad_ids_name_no_folder`).
- **The ledger is append only, by trigger.** `UPDATE` on `record`, `source`, `cite`, `link`
  aborts, and so does `DELETE` unless a `tombstone` names the record
  (`the_database_refuses_update_and_delete`). `Ledger::purge` is the only removal: tombstone
  first, then the row, its cites and links, and each blob no other record names
  (`purge_removes_the_row_and_its_uncited_blob_and_leaves_a_tombstone`). A correction is a
  new record with `supersedes`. Appends from two threads both land
  (`two_threads_appending_lose_nothing`).
- **`memory.json` follows the `mobile-devices.json` rules** (set aside as `.bak.<secs>-<8 hex>`;
  unreadable refuses every write). With no file, it is built from `docs.json`: today's vault
  becomes the global scope, on, and its project switches become the projects that may read
  it (`todays_vault_becomes_the_global_scope_with_its_project_switches`). Session and project
  scopes are on by default, profile and global off.
- **Events are written only for a hook post `hook_post_admitted` let in**, from the hook
  worker (`memory.on_hook` after `fleet_news`), never the accept loop; git runs on its own
  thread. A file edit records only a path relative to the worktree or project folder; an
  edit anywhere else records nothing (`an_edit_outside_the_project_records_nothing`). A
  commit is recorded once per ledger, with the files it changed
  (`a_commit_seen_by_two_sessions_is_recorded_once`, `two_commits_in_a_turn_are_two_commit_records`).
- **A private session writes only to its sealed ledger.** Its project's ledger gets
  `private.worked` with a start (and, at `sessionend`, a superseding start and end) and
  nothing else: no path, no session id, no agent
  (`a_private_sessions_edit_lands_only_in_its_sealed_ledger`).
- **Every write through the docs tools is `vault.wrote` in the global ledger**, with both
  texts kept as blobs up to 1 MiB (`docs_mcp::Log`,
  `every_agent_write_is_recorded_in_the_global_ledger_with_both_texts`). "What changed"
  reads it, with no cap. Undo writes the earlier text through `vault_ops::write_note` with
  the stat just read, only when the note's SHA-256 is still what the write left
  (`undo_refuses_when_the_note_changed_again_and_leaves_it_untouched`), and records
  `review.undone`; it never writes `vault.wrote`.
- **The docs tools use one rule** (`docs_mcp::access_for`): a caller's folders are its
  `memory_access::readable` scopes (a session: its session, project, profile and global;
  global only when the project is a reader). A root chat and a hired agent still need their
  level in Settings → Docs. A private session reads (its session folder is its sealed one)
  and is never offered a write tool. Reads take an optional `scope` and name it in answers
  when there is more than one folder (`search_names_the_scope_of_each_hit`). `memory_history`
  (`HISTORY_MAX` lines) reads the caller's project ledger. The server reaches a session at
  spawn when it can read anything (`session_has_docs`).
- **Scope folders** (`memory_vault.rs`): a scope with no `vault_path` has
  `<dataDir>/memory/scopes/<dir>/vault/`; `_conduit/` pages go into it, or into an attached
  folder only once "Write Conduit's pages into this vault" is on, else into the scope's own
  `pages/`. `safe_name` makes every page name from a record (`safe_name_never_leaves_the_folder`).
- **Agents record; they do not write notes (D3).** `memory_record`/`memory_document`
  (`memory_statement.rs`) land in the caller's own session ledger (sealed when private), or,
  for a root chat, as a proposal in the nearest scope it may propose to; a phone or peeked
  chat gets `NO_VAULT`. The four vault write tools file a `note` proposal in the global
  ledger and touch nothing (`each_write_tool_proposes_and_leaves_the_note_untouched`); an
  agent may not name `_conduit/`. With global memory off they are refused. Accepting writes
  the note only if it still hashes to what the agent saw
  (`accepting_after_the_note_changed_refuses_and_writes_nothing`), then records
  `vault.wrote` as kept. The memory-less `dispatch` path writes directly; only older tests
  use it.
- **Proposals** (`memory_propose.rs`): `promotion.proposed`/`correction.proposed` with
  copies of the items, `carries` links to their sources, blobs copied in; answered by
  `promotion.accepted`/`promotion.rejected` with `settles`. A shared session's statements and
  documents go to its project as one bundle at `sessionend` and when it is stopped in the app
  (`retire_session` → `memory.session_stopped`); `auto_accept` accepts at once. A private
  session never bundles; a person promotes its records by hand with their own text, which
  names no session (`hand_promotion_carries_only_the_persons_text`).
- **Pages** (`memory_render.rs`): Home, Decisions (and one page each), Documents,
  Timeline (UTC days), Sessions, every stated line linked to its record and date. Written
  only over a file that still hashes to what Conduit wrote (`render-state.json` in the
  scope's own folder); a person's edit becomes one correction and is left alone
  (`an_edited_page_becomes_one_correction_and_is_not_overwritten`); accepting makes a `ruling`
  in the person's words that replaces what it corrects, without looping. Renders run one at a time, on a thread
  (`after_change`), and never under `cfg(test)`.
- **Docs can show any memory folder for the run** (`VaultState::show`, `vault_show_scope`)
  without writing `docs.json`; the journal's restore and What changed's Undo always use the
  saved vault (`saved_root`, memory's global vault). Session scopes are never shown.
- **Every note property is in the index** (`NoteMeta.properties`, capped at
  `vault_scan::MAX_PROPERTIES` and `MAX_PROPERTY_BYTES`). A property whose value is exactly
  one wikilink is a link with `via` set, on the frontmatter line that holds it, so a rename
  rewrites it (`a_rename_rewrites_a_link_stored_as_a_property`). Cases are under
  `properties` in `vault_syntax_cases.json`.
- **`memory.json` owns every scope, the global one included.** Docs keeps it in step:
  `vault_attach`/`vault_create` call `set_global_vault`, `vault_status` adopting a
  registered vault calls `adopt_global_vault`, and `vault_set_agent_access` calls
  `set_global_readers`; a `memory.json` naming no global vault adopts `docs.json`'s at start
  (`a_vault_attached_after_memory_json_exists_is_recorded`,
  `attaching_the_docs_vault_points_the_global_scope_at_it`). `docs.json` keeps being written
  for older builds. An explicit `on: false` for global survives a re-attach.
- **A shared session records no commits when a private session of the project runs in the
  same folder** (`SessionFacts::private_shares_checkout`): its branch head would carry the
  private session's subjects and file names into the project ledger.
- **The last head seen per session is kept in `memory/heads.json`**, and every turn end,
  failure, session end and session start looks for new commits (`scans_for_commits`);
  Antigravity's idle status ticks look too, throttled (`scan_soon`).
- **A hook post that did not prove the session's key is recorded as the agent's claim**
  (`integrity: agent`, `data.unproved`), and strings from a hook body are clamped to one
  line of `HOOK_TEXT_MAX`.
- Two access rulings stage 2 must keep in mind: a caller with no project (a root chat, a
  hired agent) is not held to a global or profile scope's project list, which names
  projects only; and `decide` lets a `Person` read any usable scope, so the window must
  pass only the active profile's scopes.
- Stage-2 APIs that nothing calls yet carry `#[allow(dead_code)]` with a note; remove the
  attribute when the caller lands.
- **Stage 3: every agent** (`docs/superpowers/plans/2026-12-20-memory-stage-3-every-agent.md`).
  The docs server reaches a session that can read anything (`docs_block`) by agent: Claude
  `--mcp-config`; Codex `-c mcp_servers.conduit-docs.url=<url without key>` plus
  `bearer_token_env_var=CONDUIT_DOCS_KEY` (`agent::codex_memory_overrides`; the server takes
  a session's key as `Authorization: Bearer`, `admit_with`); OpenCode `mcp."conduit-docs"`
  in `OPENCODE_CONFIG_CONTENT` (`agent::inject_docs`, merged with fleet, never replaced);
  Hermes `mcp_servers.conduit-docs` in its 0600 overlay (not yet seen working: owner's live
  check); Command Code its Conduit-made worktree's `.mcp.json` and an `AGENTS.md` line.
  Antigravity, Gemini and Conduit Code get nothing: no measured way (`src/memoryAgents.ts`).
- **The brief** (`memory_brief.rs`, pure; `Memory::brief_for`; `docs_mcp::brief_for_session`):
  at most `BRIEF_MAX_BYTES`, dated, decisions in force, what changed since the session last
  ended (else the last 3 days), how to use memory, then the quoting line and
  `MEMORY_PRECEDENCE`. Decisions are listed by `memory_render::decision_title`. Shared records only, plus a private session's own sealed ones
  (`a_shared_sessions_brief_holds_nothing_sealed`). Claude gets it after its persona in its
  one `--append-system-prompt-file` (`fleet::write_prompt_file`, 0600); OpenCode as an
  `instructions` file (`brief-<id>.md`); every agent with the server as `memory_brief`.
- **A private session waits for the person's yes** when it is local only on an agent with no
  local endpoint, or its agent keeps a memory Conduit cannot switch off (Hermes, Gemini,
  Antigravity, Command Code): `store::private_start_reasons`, `lib.rs spawn_start_reasons`.
  `pty_spawn` marks it stopped and returns `CLOUD_CONSENT_NEEDED`; the window asks
  (`src/cloudConsent.ts`, `CloudConsentDialog`); the yes is `Session.cloud_consent`, cleared
  when the session is marked private again. A process kept alive in tmux is not gated. The
  headless starter does not retry it (`sessionStart.retriesAfter`).
- **Stage 4: the memory engine** (`2026-12-20-memory-stage-4-engine.md`). Each ledger owns
  an FTS5 index (`memory_index.rs`, `index.db`, rebuildable, `secure_delete`), kept in step
  by `append` and `purge`; on open it drops tombstoned ids and rebuilds when behind. Rank is
  `memory_rank::rank` (computed, never stored; closed last). `Memory::search` asks
  `memory_access::readable` first; `memory_search` on the docs server (every session caller,
  isolated included). `memory_propose::contradicts` flags a proposed decision against those
  in force (`conflicts`: shared content words, stop words out); a flagged or extracted bundle
  is never auto-accepted; `accept_replacing` lets it supersede. `memory_mirror.rs` keeps a
  0600 copy of each Claude session's transcript (cursor per conversation, never shrinks;
  never into a shared folder for a session that was ever private). `memory_extract.rs` is
  the one extractor (`claude -p --model <chosen> --tools '' --setting-sources '' ...`, probed:
  no tools; measured 8/8); `Memory::consolidate` runs on its own thread at a session's end
  before the bundle (`end_of_session`), per-project switch `ScopeSettings.consolidate`, absent
  means OFF (it spends the person's plan). The model is `MemorySettings::reader_model`, one
  for all three callers (ended sessions, documents, hired agents), and only ever a name from
  `reader_models`, because it reaches a shell command line.
  `Memory::purge` purges a record and every copy (proposals carrying it, identical accepted
  copies) and renders again; tombstones keep `closes`. Hired agents: `Scope::Agent(id)`
  (`agent:<id>`, read by that agent and the person only, never a vault), the engine names
  it (`?agentId=`), Open Graph Memory imported once from a copy (`memory_import.rs`,
  `import_hired_agents_once`, `memory.json` `hiredAgents`), the engine's door answers
  `memory_recall`/`memory_subject`/`memory_claims`/`memory_mark_wrong`/`memory_ingest`, and
  the engine switches on `hiredMemory` in the endpoint file (`sidecars/agents` README row).
- **Stage 6: ingestion** (`2026-12-20-memory-stage-6-ingestion.md`). `memory_ingest.rs`
  walks each on scope's vault root (global, profiles, projects; never session or `agent:`)
  every `INGEST_EVERY_SECS` from `setup` (`start_loop`; never under test): PDF, DOCX,
  XLSX/XLS/ODS only (`memory_text::ingest_kind`), never `_conduit` at any depth, dot
  folders, another scope's vault inside it, Conduit's data folder or a private worktree
  (`excludes`, `walkable`). A file unchanged `SETTLE_SECS` is hashed; a new hash is one
  `document` of type `source` (pages' excerpts in data, the page texts as one blob, at most
  `BLOB_MAX_BYTES`), indexed `<id>#<n>` per page (`index_pages`, `search_pages`; purge and
  the rebuild take the page rows). `source.moved` / `source.gone` link to it; an edit
  supersedes. A purged hash is never read in again (`ingest-state.json` in the scope's state
  folder). Text comes out in a CHILD process (`--extract-text`, `main.rs`): 1 GiB address
  space (unix), `CHILD_SECS`, zip entries capped by bytes actually inflated. Pages:
  `_conduit/Sources.md` and `Sources/<name>.md`; sources stay off Documents, Home and the
  Timeline. Enrichment is off by default (`ScopeSettings.enrich_since`): documents read in
  after the switch, `ENRICH_PER_PASS` per pass, cited `page:<n>` with `source_id`, filed as a
  proposal that carries the document.
- **Stage 3b: isolation and the private group** (`2026-12-20-memory-stage-3b-isolation.md`,
  addendum 1). `Session.isolated` (absent when off) reads nothing but its own work; privacy
  (`silo || local_only`, `store::is_private`) stays who may read IT. One rule for a session
  reading a session: `store::session_reads` / `session_reads_board` (itself; an isolated
  reader nothing else; a private Conductor its own workers, `in_private_group`; a private
  target nobody else), used by `fleet_peek`, `readable_by`, `fleet_wait` and worker news
  (`fleet_news::conductor_hears`). Root chat keeps `may_read_session`. Memory:
  `memory_access::Caller.isolated` (own session scope only) and `children` (readable child
  scopes, `store::readable_children`, sealed per child: `sealed_for`); one builder,
  `docs_mcp::memory_caller`; an isolated session has no vault (`access_for` None) and gets
  `memory_brief` through `brief_offered`. Doors at spawn: `session_doors::doors` (pure) — an
  isolated session gets no app control, machines, services, plugin skills or servers,
  `conduit-plugin`, user MCP servers (a strict config), Continuity, and its own memory is
  off; `may_start` refuses one without `use_worktree`. `pty::spawn`'s `own_memory_off` is not
  privacy. Fleet: an isolated caller may call only `fleet_result` and is listed only that
  (`fleet_caller::ISOLATED_ALLOWED`); its brief is `fleet::ISOLATED_WORKER_BRIEF`.
  `set_session_trust` returns `Result`: `ISOLATED_CONDUCTOR`, `ISOLATED_NEEDS_WORKTREE`,
  `KEEPS_PRIVATE` (`Session.kept_private`, set when a Conductor starts a private worker).
  Claude's denies for an isolated session cover every other session (`sessions_to_deny`) and
  the Codex and Hermes stores, and every Claude transcript store whole
  (`isolated_transcript_trees`). Known limits: the list is written at its spawn, so the
  worktree of a session started after it is not on it; and the project folder holds its own
  worktree, so a session that runs in the project root cannot be denied to it.
- **Acceptance fixes (2026-12-20,** `2026-12-20-memory-acceptance-fixes.md`**).** Terminal
  snapshots (`scrollback/`) are 0600 in a 0700 folder and the whole folder is denied to every
  Claude session and every root chat (`root_chat::conduit_private_dirs`, which also denies
  `memory/private`). A person's correction on `Decisions.md` pairs each changed decision line
  with a new line in "In force": the ruling `supersedes` it, in the person's words
  (`memory_render::person_text`; raw diff in `data.diff`); a removed line alone is withdrawn
  (`retracts`); on a decision's own page a changed body, or a changed heading alone, replaces
  that decision. Ledgers checkpoint (`wal_autocheckpoint` 200 pages, `journal_size_limit`
  256 KB), TRUNCATE when opened, at a session's end and on every quit path
  (`Memory::checkpoint_all`). Pages Conduit writes inside the data folder are tightened to
  0600/0700 on every render (`memory_render::tighten`). One `session.ended` per end
  (`Memory::ended`, cleared by new work or `session_spawned`).
- **Claude's read denies** (`memory_access::read_denies`, pure; `lib.rs claude_read_denies`
  reads the folder lists from disk): other scopes' memory, every private compartment but its
  own (all of `memory/private` for a shared session), attached vaults it may not read,
  other private sessions' worktrees and Claude transcript folders, `history.jsonl`,
  `room-transcripts`, agy conversations, Codex and Hermes session stores when such a private
  session exists. Written as `Read(//path/**)` only into `session-settings-<id>.json`
  (`hooks::write_session_settings`): measured, Claude ignores `Glob(path)`/`Grep(path)` deny
  rules and matches `Read` rules against a shell command's paths. Not containment.
- **Edits for agents other than Claude and Command Code are read from the session's folder**
  (`Memory::scan_files`, after each commit scan; baseline at spawn): `file.edited` with
  `data.observed: "worktree"`, `sharedCheckout` without a worktree, Conduit's own folders
  and `.claude/worktrees` left out (`memory_record::IGNORED_DIRS`).
- **Per-session agent settings ride a 0600 env file** (`pty::agent_secret_env`,
  `session-env-<id>.sh`), sourced then removed by the script: the docs key, OpenCode's
  config and key, Hermes' overlay folder and keys. `cmd.env` carries them only without
  tmux: a value set on the tmux client stayed on the server for every later session.

## Where Docs lives

The Docs view is a window onto the user's Obsidian vault: a folder of markdown files. Rust
owns the vault (`vault.rs` registry + `docs.json`, `vault_paths.rs`, `vault_scan.rs`,
`vault_index.rs`, `vault_ops.rs`, `vault_links.rs`, `vault_watch.rs` state + poller,
`vault_commands.rs`); the frontend under `src/docs/` mirrors the index and draws it, and
`src/docs/editor/` is the CodeMirror 6 editor. The graph (stage 3) is specced, not built.

- **Conduit never writes inside `.obsidian/` and never writes Obsidian's `obsidian.json`.**
  Both are read (the registry finds the vault; `app.json` says where a new note goes and
  what to ignore). The one exception is an empty `.obsidian/` in a vault Conduit itself
  creates. A vault Conduit creates is NOT added to the registry: Obsidian rewrites that
  file while it runs.
- **Every vault file is named by a vault-RELATIVE path** and resolved by `vault_paths`
  (per segment, walked with `symlink_metadata`, a link followed only when its target stays
  inside). Only `vault_attach`/`vault_create` take an absolute path. `check_rel` (what may
  be listed) is looser than `valid_note_name` (what Conduit will create): a real vault
  holds names with `#` or a trailing dot, but making one breaks links or a filesystem.
- **`docs.json`, never `state.json`** (the orphan-sweep rule), under the
  `mobile-devices.json` rules. It holds the vault path only; per-machine Docs preferences
  are `localStorage` `conduit.docs`, keyed by vault path.
- **The watcher is a stat poll, on purpose** (`POLL_VISIBLE` 2 s while Docs shows,
  `POLL_HIDDEN` 30 s otherwise, and at once on window focus or `vault_refresh`). No
  file-watching crate: one program on three platforms and no inotify limit. It does
  nothing until Docs is first opened (`status()` is what sets the root). A pass holds no
  state lock while it reads files, and `generation` drops a pass that an attach overtook.
- **An unreadable vault keeps its saved path and its last index.** An unplugged drive or a
  refused permission is `VaultStatus::Unreadable`, never "you have no vault, make one"
  and never a reason to adopt another registered vault: the registry is offered only to a
  user with NO saved vault. It is logged once (`warn_once`), and the flip either way is
  sent once as `vault-status` (`take_status_change`), which makes the view ask again.
- **A move never replaces what is at its destination** (`vault_ops::move_no_replace`:
  link the new name, then remove the old). `fs::rename` replaces, and Obsidian or a sync
  client can write the destination between a check and the rename. Rename and trash both
  go through it.
- **An iCloud placeholder name is only believed for a FILE whose real name is ordinary.**
  A folder named `....icloud` would otherwise index its notes as `../x.md`, outside the
  vault, and `..obsidian.icloud` would un-hide a dot folder.
- **One link resolver per index, on both sides** (`Resolver` in Rust, `createResolver` in
  `syntax.ts`, kept per file list by `reading.ts`). A resolver built per link made drawing
  a note O(links x files) on the thread that carries terminal keystrokes. For the same
  reason `refreshIndex` runs one fetch at a time and a text search is not re-run on every
  vault change; a `#tag` query is answered from the index (`notesWithTag`), which is what
  the Tags pane counted.
- **`vault_syntax_cases.json` ties Rust to TypeScript.** `vault_scan.rs` (what the index
  thinks a link or tag is) and `src/docs/syntax.ts` (what the screen draws) are both tested
  against it, and so are the two link resolvers. A new syntax case goes there FIRST. The
  rules worth knowing: a tag needs line start or whitespace before `#` and one letter;
  percent-decoding is all-or-nothing so Rust matches `decodeURIComponent`; resolution is
  root path, then the linking note's folder, then file name anywhere (shortest path, then
  path order), then alias, ignoring case; a note may drop `.md`, any other file may not.
- **Reading never changes a file, and never reads lossily.** `read_note` returns the bytes
  as they are (BOM and CRLF included) with the stat they were read at, which the editor's
  save will check. A note that is not UTF-8 is `NotText`, not a lossy string.
- **`renderNote` output passes the whitelist sanitizer** (`markdown.ts sanitizeHtml`, with
  the reader's own policy passed in, so the table every other view uses is not widened). A
  note may have been written by an agent. Links carry `data-vault-target` and NO `href`;
  images carry `data-vault-asset` and NO `src`; `NoteReader` fills them through Rust.
- **`src/docs/docsStore.ts` is its own zustand store, not a slice of `store.ts`**, so the
  pure modules beside it stay importable under the node-env vitest. The tree component is
  `VaultFiles.tsx`, because `VaultTree.tsx` would differ from `vaultTree.ts` only by case.
- **A save is stat-checked and never forced by the machine** (`vault_ops::write_note`).
  The editor sends the stat it read; a file that is no longer that one is `Conflict` and is
  left alone, a missing one is `Missing` and is NOT re-created. Only the user's "Keep mine"
  writes without an expectation. Autosave (`AUTOSAVE_MS` 2 s), tab switch, window blur,
  leaving Docs and ⌘S all go through it.
- **An unedited note is never written, and line endings are the file's** (`editor/buffer.ts`,
  `editor/textCodec.ts`). CodeMirror holds LF and no BOM; the shape is taken off on load
  and put back on save, and `isDirty` is plain text inequality with what was loaded. Do
  not add a "normalise on open": opening a note must not change it.
- **The editor's own save comes back as `vault-changed`** and must be ignored
  (`onDiskChange` -> `"ours"`, by stat). Without that every autosave reloaded the buffer.
  A clean buffer reloads on an outside change; a dirty one raises the conflict bar.
- **What Live Preview draws is decided in `editor/preview.ts` (pure, tested in node against
  CodeMirror's own markdown tree)**; `previewPlugin.ts` only turns marks into decorations.
  Two rules: a construct shows its SOURCE while the selection touches it, and only the
  visible range is scanned. Vault links, embeds and tags come from `syntax.ts`
  (`findInline`), the index's own scanner, never from the markdown parser, so screen and
  index cannot disagree. Block widgets (images) must come from a `StateField`, which has no
  viewport; it recomputes only when an edit touches a line containing `![`.
- **A search hit opens at its line** (`open(path, null, { line })`, `openLine`, 0-based as
  `vault_search` gives it; `src/docs/lineTarget.ts`, pure). The editor selects the line;
  Reading mode has no line numbers, so it finds the drawn block holding the line's words,
  else the heading above. Every place that clears `openHeading` clears `openLine` too.
- **One editor per TAB, kept mounted and hidden by CSS** (`NotePane.tsx`), and one tab per
  note (`tabs.ts openInTab` focuses a tab already showing it). Two editors on one file
  would each read the other's save as an outside change.
- **Rename rewrites links in Rust** (`vault_links::update_links`), from the index taken
  BEFORE the move. A link is rewritten only if it pointed at what moved AND no longer
  resolves there as written, so alias links and still-unique names are left alone. Each
  note is saved against the stat the index read; one that changed is `skipped`, never
  overwritten. The view saves every open buffer first (`flushAll`) and holds its tabs on
  the moving path (`protect`), because the vault reports the old path gone before the
  view can follow.
- Live Preview leaves tables, embedded notes and the properties table as source (they are
  drawn in Reading mode). Widget editing for those is not built.
- **Deleting moves into the vault's `.trash/`**, whatever Obsidian's own trash setting
  says: the system trash would need a new dependency on three platforms.
- iCloud: a note not on this computer is `.Name.md.icloud` on disk; the walk lists it
  under its real name with `downloaded: false`, and `vault_download` asks `brctl` for it
  (macOS only).
- **The graph (`src/docs/graph/`) is a pure function of the index plus a layout in a
  worker.** `build.ts` makes nodes and edges; `sim.ts` (d3-force, stepped by hand) runs
  only inside `sim.worker.ts`, never on the main thread, which carries terminal
  keystrokes. Positions are kept BY NODE ID, so a vault change, a filter or a replay step
  is a `set` that moves nothing already placed. `GraphView` applies a new graph to the
  canvas only when positions in ITS order arrive (`rev`), or one frame would draw the new
  nodes at the old ones' places.
- **A graph tab is a tab whose path is `conduit:graph` (or `conduit:graph:<note>`)**
  (`tabs.ts graphOf`). Anything that takes a tab's path as a vault file must ask `graphOf`
  first: it is not a recent note, not in the tree, and must never reach a `vault_*`
  command. `tabPathExists` is what keeps it through `dropMissing`.
- **`.obsidian/graph.json` is read (`ObsidianSettings.graph`, `settings.ts fromObsidian`)
  and never written.** Graph settings changed in Conduit live in `conduit.docs`; `null`
  there means "the vault's own". The slider-to-force constants in `forceParams` are
  Conduit's, chosen for feel, not Obsidian's numbers.
- `NoteMeta.created_ms` exists for the graph's replay; where the filesystem keeps no
  creation time it is the modified time.
- Design: `docs/superpowers/specs/2026-12-08-docs-obsidian-vault-design.md`.

### Viewers (memory stage 5)

`src/docs/fileKind.ts` routes a file by extension (`src-tauri/src/file_kinds.json`, shared
with Rust); viewers live in `src/docs/viewers/` with their rules beside them.

- **A file nobody edited is never written.** CSV and Canvas edit through the tab's own
  `NoteEditor`: the viewer writes its whole text into the hidden CodeMirror document, so the
  note's save, autosave, flushes, conflict bar and outside-change verdicts apply unchanged.
  Opening never touches the document. A file that would not come back byte for byte
  (`csv.canEdit`, `canvas.canEdit`), one over the size caps, or one under `_conduit/`
  opens read-only (`viewers/editable.ts`), and so does one whose line endings the editor
  would change (`survivesEditor`: a lone CR, CRLF mixed with LF). `commitPending` commits a cell or card
  being typed in before any save, because closing a tab fires no
  blur. A reload bumps `viewerKey` so the viewer redraws from disk. A canvas is written in
  the layout it was read in (Obsidian's own, or indented JSON), and its fields are drawn
  through `shownText`. Tests: `round_trips_byte_for_byte`, `unknown_fields_survive_an_edit`.
- **Binary files are read through `vault_asset` (25 MB) and never written.** PDF.js 4.10.38
  (legacy build) runs in its worker, `isEvalSupported: false`, with character maps and
  standard fonts served from the app (`/pdfjs/`, an inline Vite plugin): no network. Its
  worker carries a WebAssembly JPEG 2000 decoder; `'wasm-unsafe-eval'` is NOT in the CSP, so
  such images may not draw (unmeasured: the worker's own response sets its policy; owner's
  live check). PDF.js loads lazily, with its view. Word files go through docx-preview into a
  detached element, then `docxPages` keeps `class` and a filtered `style` through
  `sanitizeHtml` (remote images parked), rebuilds the stylesheet from allowed rules, and the
  pages go into a SHADOW ROOT so that stylesheet cannot reach the app (never an iframe: see
  the frame seam test). `PAGE_TAGS` must keep `div` and `span`: every rule hangs off them.
  Excel is `xlsx.ts` (`fflate` + `DOMParser`, unpacked size capped first) and `numFmt.ts`.
  All load lazily. PDF, Word and Excel scroll themselves inside a `docs-reader-fill` reader.
- **A canvas is the parsed file, and React Flow only draws it.** Every edit is a pure function
  from one `CanvasFile` to the next (`canvas.ts`, `canvasFlow.ts`); React Flow's nodes are
  derived and never saved. Fields outside JSON Canvas 1.0 are Conduit's own and optional:
  `conduitShape`, `conduitLine`, `conduitDashed`. An unknown value draws as the plain card or
  line and is kept. A side the file does not give is chosen for drawing, never written.
- **CSV and Excel share `SheetGrid`; only CSV is given `editing`.** One textarea always holds
  the active cell's text, selected, so copy, paste and input methods are the system's own;
  typing turns it into the editor. A viewer's `text` prop does not follow its own edits
  (`CsvView` `given`), so a different one means the file was reloaded.
- **`ScopeSettings.documents` says whether a memory folder's documents are read.** Absent
  means yes for a folder Conduit made and no for one the person attached. The "already here"
  list for "Send new documents to Claude" is written when that switch turns on, never at the end of a pass.
- **"Open in default app" is allow-listed** (`opensInSystemApp`, `vault_open_in_system_app`):
  the kinds Docs knows plus Office files, never a script, launcher or web page. The name of
  what a link leads to is checked too (`system_app_target`).
- **The CSP has `media-src 'self' blob: data:`** for audio and video from bytes Rust read
  (`media_src_names_nothing_remote`).
- **Links in a viewer never navigate the window** (Word, Canvas text, a Mermaid diagram's
  `click … href`, which `readerClick.ts` treats as a link before a diagram): http(s) goes
  through `open_external`, a vault link through `followLink`. A CSV or canvas the editor
  could not open as text reaches the reader as "other" (`readerView`): a sentence and the
  button.
- **The note beside a file** (`sidecar.ts`) is `<name> (notes).md` with `annotates:
  "[[name]]"`; made by `vault_create_note_with` (never replaces, never in `_conduit/`); a PDF
  page's section goes through that note's own tab (`docsStore.pendingInsert`).

### Agents and the vault

`docs_mcp.rs` (the `conduit-docs` MCP server) + `docs_access.rs` (who is let in, pure) +
`src/docs/agentAccess.ts` and the Agents section of `DocsSettings.tsx`.

- **A FIFTH server (`8444..=8454`, between the hook server's range and the mobile
  bridge's, inside `CONDUIT_RESERVED`), sharing no `authorize()` with the other four.** Three kinds of caller, each with its own
  `url_key` scope so one's key is never another's: `docs` (`?session=`), `docs-chat`
  (`?chat=`), `docs-engine` (`?engine=`). `Origin` is refused first.
- **The address delivers; `docs_mcp::access_for` decides, on every call** (memory's rule,
  see "Where memory lives"). A session's reach comes from `memory.json` (the global scope's
  readers mirror `docs.json`'s project switches); a chat's and a hired agent's level stay in
  `docs.json` (`agents`), everything off by default, and every `DocsConfig` write must carry
  them over (`..config.clone()`).
- **Refused and "no vault" are ONE sentence (`NO_VAULT`).** A caller that was not let in
  must not learn that a vault exists.
- **Never add it to a coding session's `--allowedTools`**: that session's own permission
  prompt is the review. **A root chat is the opposite** (`-p` refuses what is not
  allowed), so `root_chat.rs` allows the tools BY NAME at the chat's level
  (`docs_mcp::allowed_tool_names`), never `mcp__conduit-docs` as a whole, which would
  hand a read-only chat the write tools. A chat a phone can reach never gets above read, and
  nor does one that has read a private session (`RootChat.peeked_private`): what it wrote
  into the shared vault could carry that session's content out (`docs_access::chat_caller`,
  which both the server's per-call check and the allow list read).
- **An agent may not name a path with a dot segment or under `_conduit/`** (`agent_path`):
  `.obsidian`, `.trash`, Conduit's pages. Every path still goes through `vault_paths`.
- **Agents propose; they never write a note** (memory D3): the four write tools answer
  `Proposed: …` and emit `docs-agent-proposed` (the toast with "Open What changed"). A
  person's accept writes the note and refreshes the index (`vault-changed`); it emits no
  `docs-agent-wrote`, which only the memory-less test path still sends. Nothing writes the
  old journal any more; its list and restore stay in Settings.
- **There is no delete and no rename tool, and a test says so.**
- Every answer carrying note text ends with `NOTE_TEXT_NOTICE`; tool text takes its
  numbers from the constants and a test pins them.
- The first call loads the saved vault (`root_or_load`), so an agent can use the vault in
  a run where Docs was never opened.
- **An agent's proposal is checked like the editor's save**: `vault_write` still needs the
  stat the agent's `vault_read` returned (`CHANGED_SINCE` otherwise); `vault_create` is
  refused when the note exists; the person's accept writes only while the note still
  hashes to what the agent saw. A note longer than `READ_MAX_BYTES` cannot be rewritten:
  the agent saw only part of it.
- **The agent sends plain text; the server puts the note's own shape back**
  (`vault_ops::text_shape` / `in_shape`, the Rust twin of `textCodec.ts`, same cases).
- **Before stage 2, every agent write was journalled** (`docs_journal.rs`); the files stay:
  `docs-agent-log.json` (last 500) and the replaced text in `<dataDir>/docs-history/`
  (200 copies, 50 MB), both 0600, never in the vault, never in `diag`. Two of the three
  caller kinds write with nobody watching; the journal and `restore` are what stand in
  for an approval. A restore is itself journalled, so it can be undone, and never brings
  back a note that was deleted. A copy is found by an id that must be hex: the id names
  a file. The memory ledger records the same writes with both texts and no cap
  (`docs_mcp::Log`, "Where memory lives"); Docs → What changed reads the ledger, and
  Settings → Docs keeps the journal's list ("Earlier agent changes") so writes from before
  the ledger can still be restored (`journalList.seam.test.ts`).
- **`docs-agent-proposed` (and, on the test-only direct path, `docs-agent-wrote`) is
  heard in `App.tsx`, main window only, never on the Docs page.**
  An agent mostly writes while the person is elsewhere. The toast's Open goes through
  `docsStore.openFromOutside`, which loads the vault first: the first `load` puts the saved
  tabs in place and would replace a note opened before it. Settings → Docs listens for the
  same event to refresh its list (`lastDiff` only moves while Docs is open).
- **Hired agents reach it from the sidecar, by file.** The server writes
  `<dataDir>/docs-endpoint.json` (0600: the engine's address with its key, and the
  `hiredAgents` level) when it binds and whenever the switches change
  (`publish_endpoint`). `sidecars/agents/src/conduit/vaultDocs.ts` reads it on EVERY call
  and serves Rooms' five doc tools (`list_docs` … `append_to_doc`, names unchanged) from
  the vault; `off` offers none of them, rather than the engine's own docs, which no
  Conduit screen shows. The level in the file only decides what is offered; the server
  decides again. It accepts a loopback address only. `write_doc` on an existing note is
  a read plus `vault_write` with that read's stat; `edit_doc` is `vault_edit`, done in
  Rust under the same check.
- The engine's binary is built, not committed: a change under `sidecars/agents` reaches
  a running app only after `bun run build.ts` there.
- Design: `docs/superpowers/specs/2026-12-09-docs-for-agents-design.md`.

## Where the agents engine lives

Hired agents (their own chats, with schedules) run on **Conduit Rooms' sidecar**, copied
into `sidecars/agents/` and compiled to ONE binary with Bun. `agents_host.rs` starts and
stops it; the window talks to it over loopback HTTP. Chosen over porting onto
`root_chat.rs` because the founder wanted Rooms' chat itself.

- **`sidecars/agents/README.md` lists every difference from Rooms' sidecar** (six small
  ones, all behind `CONDUIT_EMBEDDED=1`). Keep it that way: add a difference to that
  table, or do not make it. The copy must stay a readable diff from Rooms.
- **Bun has no `node:sqlite`.** `build.ts` points that import at `runtime/sqlite.ts`, for
  the sidecar's code and for `open-graph-memory`'s. The one behaviour relied on that
  differs: a missing row is `undefined` in Node and `null` in Bun. Two test runs must both
  be green: `pnpm test` (Node, real module) and
  `bunx --bun vitest run --config vitest.bun.config.ts` (Bun, the stand-in).
- **Embedded, nothing reaches a session or a terminal**: the tools
  (`appTools.ts` `embedded`), the routes (`isBlockedWhenEmbedded`) and their timers. (The
  in-app browser is open here, behind its own gate: see "Where artifacts and the in-app
  browser live".) Rooms'
  agents drive tmux on Conduit's own socket; that does not pass the input gate or the
  private-session rules. To give an agent one of these back, route it through Conduit's own
  doors (`write_machine`, `session_is_private`), not around them. A project's Lead came back
  that way: it reaches sessions only through Conduit's fleet server (see "Where the project
  Lead lives"). Rooms' own session tools stay off for everyone.
- **Every repo read by the engine leaves private worktrees out, in ONE place**
  (`leads/access.ts` `guardedAccess`, fed by `DeniedIn` from `main.ts`, which reads
  Conduit's state afresh each time). A reply, an answer to another agent (`ask_lead`), a
  brief and a persona all go through it; when Conduit's state cannot be read the repo is
  not read at all. That guard is what let `ask_lead`, `read_brief` and `write_briefs` be
  offered to a hired agent inside Conduit: without them it knew project names and nothing
  else. A new wake that reads a repo must take its access from `guardedAccess` or
  `createAccessOf`, never build `{ kind: "repo" }` by hand. A private session with no
  worktree runs in the project root and cannot be kept out (same limit as root chat).
- **The engine writes only under `<dataDir>/agents/`.** It reads `state.json` and must
  never write there or beside it (the orphan-sweep rule).
- **Started by the window, not by Rust at launch**: the Agents section's first read calls
  `agents_endpoint`. The sidebar shows that section, so in practice the engine starts with
  the first window on macOS when the binary exists; it has to be up for schedules to fire.
  `agentsEnabled` (Settings → General, default on) is the switch: off, `setEngineEnabled`
  makes every read fail at once with `AGENTS_OFF` WITHOUT calling `agents_endpoint`, the
  event stream is not opened, the two sidebar sections are not drawn, and `agents_stop`
  is called. `AgentsProvider` stays mounted either way (it sits above the page; see below).
  **Stopped by two
  independent paths**: `AgentsHost::stop` (quit, `prepare_for_update`, `agents_stop`) and
  the engine watching `CONDUIT_PARENT_PID`. A scheduled agent spends the user's Claude
  plan; it must not keep running behind an app that is gone.
- **`parse_runtime_file` believes a runtime file only for the pid we started** and a port
  in `agents_host::PORTS` (8559..=8579, inside `CONDUIT_RESERVED`). `Endpoint` hand-writes
  `Debug`; the token goes to the window and nowhere else.
- **`connect-src` allows `http://127.0.0.1:*`** for this: the port is not known at build
  time. The engine still demands its token and refuses a foreign `Origin`.
- **macOS, Linux and Windows**, one engine binary per system (`agents_host::target_triple`,
  `binary_names`; `.exe` after the triple on Windows). The binary is built, never committed
  (`src-tauri/binaries/`), and a build without it must still run: `find_binary` returning
  `None` is an ordinary answer. Verified by running it: macOS (here), Windows 11 on ARM
  under x64 emulation (a VM, 2026-12-09, twelve checks), Ubuntu 26.04 ARM64 under
  Wayland (a VM, same day, fourteen checks, incl. 0600 secrets and a clean stop on SIGTERM).
  The x86_64 Linux binary, the one the `.deb` ships, has only been compiled;
  `.github/workflows/agents-engine.yml` builds and BOOTS it on all three (`smoke.ts`).
- **The binary must run where it was not built, and the build refuses one that would not.**
  `playwright-core` finds its files through `__dirname`, which Bun fixes to the BUILD
  machine's folder; the engine then stopped at start on every other machine, and every
  test passed because every test ran where it was built (CI too: it runs what it just
  built). `build.ts` now leaves the library out (`runtime/browserLib.ts`, which loads it
  from the data folder instead) and
  `assertStandsAlone` fails the build if the output contains the build folder's path.
  Never "fix" that check by excluding a path: leave the offending library out instead.
- **Windows blocks an unsigned engine.** Smart App Control refused the `.exe` ("An
  Application Control policy has blocked this file") until it was turned off in the VM.
  The Windows installer is unsigned today, so agents on Windows work only where that
  protection is off, until the release is Authenticode-signed. Conduit's own `.exe` has
  the same exposure.
- **Windows details:** the engine is a console program, so it is spawned with
  `CREATE_NO_WINDOW`; there is no signal to ask it to stop, so it is ended outright and
  its runtime file stays (harmless: believed only for the pid we started, deleted before
  the next start); the built app's origin is `http://tauri.localhost`, which
  `allowed_origins` names beside macOS and Linux's `tauri://localhost`; a browser is opened
  through `rundll32 url.dll,FileProtocolHandler`, never `cmd /c start` (a sign-in address
  carries `&`).
- **It ships through the release configs (`tauri.release-{macos,linux,windows}.conf.json`),
  never `tauri.conf.json`.** An
  `externalBin` in the shared config must exist for EVERY build (dev, CI, Windows, Linux).
  The release workflow's macOS leg builds `conduit-agents-universal-apple-darwin`
  (`bun run build.ts --universal`, two halves joined with lipo) and passes that config,
  which also adds `entitlements.release.plist`. Three tests in `agents_host.rs` pin it.
- **`allow-jit` and nothing wider.** Under the hardened runtime the Bun-compiled engine
  stops at `SharedArrayBuffer is not defined` without it and starts with it alone
  (measured on an ad-hoc signed copy). Tauri signs app and engine with one entitlements
  file, so Conduit carries it too. A real notarized release has NOT been run yet.
- **`port_is_free` connects as well as binds.** `std` binds with SO_REUSEADDR and the bind
  succeeds on macOS while another engine listens on the wildcard address; a second
  Conduit (a dev build beside the installed app) was handed 8559 and its engine died.
- `open-graph-memory` is VENDORED (`sidecars/agents/vendor/open-graph-memory`, unmodified,
  Apache-2.0, `NOTICE.md` names the commit). It used to be a git dependency on a private
  repository, which no CI and no outside contributor could install. The engine must build
  from this repository alone; a test in `agents_host.rs` refuses a git dependency.
- **The screens are `src/agents/`** (Rooms' components; `src/agents/README.md` lists what
  differs). Import them as `./agents/index`: plain `./agents` is `src/agents.ts`, the agent
  CLI list. `AgentsProvider` wraps everything inside `.app-root` and must stay mounted
  unconditionally: it sits above the page, and mounting it on a condition would remount
  the page under it (every visible terminal detaches and re-attaches) and reset the
  agents' own caches. An agent's chat is the route `/agents/:agentId` (`AgentPage`); the
  mirrored `globalView` spells it `agent:<id>`, which is what the provider highlights.
  `resolveRoute` knows only whether the engine is on (`Exists.agentsEnabled`): which
  agents exist arrives later from the engine, so an unknown id is `AgentView`'s to say.
- **Agent classes are `tw:`-prefixed utilities; `prose`, `mention`, `task-ref`, `cell-*`,
  `copy-code`, `is-*` are plain CSS from `src/agents/agents.css` and are NOT.** And
  `src/agents/tokens.css` is imported LAST in `src/tailwind.css`: the `initial` resets
  there clear any token defined before them, which then silently makes no CSS.
- **What a hired agent is told follows the tools it is offered.** `prompts.ts` has an
  embedded text (`setPromptsHost`, called once in `main.ts`) and `EMBEDDED_HIRED_TOOLS`;
  `embeddedPrompts.test.ts` and one test in `appTools.test.ts` hold the two together in
  both directions. Giving an embedded agent a tool, or taking one away, means changing
  that list and the text in the same commit. `write_artifact` is not offered embedded:
  no screen shows a page.
- **The engine's own sentences are reworded where they are drawn** (`src/agents/lib/
  conduitWords.ts`: "The lead could not start." reads "The agent could not start."), so
  the engine stays Rooms' text. Its test reads the engine's source and fails when a
  sentence on the left is gone. Words the engine itself puts on a screen or a browser
  page come from `sidecars/agents/src/conduit/hostWords.ts`.
- **A link in a reply never navigates the window.** `useProseClicks` (mounted once in
  `AgentsProvider`) prevents every anchor click under `.agents-root` and opens http(s)
  through `open_external` (`lib/proseLink.ts`). Conduit's routes are in the address
  hash, so a followed `#heading` link would change the page.
- Design: `docs/superpowers/specs/2026-12-08-hired-agents-design.md`.

## Where artifacts and the in-app browser live

Two things from Rooms that open in a dock at the right of a chat: a page an agent wrote
(an artifact), and a browser the person and a hired agent share. Engine:
`routes/artifactPages.ts`, `browser/availability.ts`, `runtime/browserLib.ts`. Window:
`src/agents/features/{dock,artifact,browser}/`, `src/browserKey.ts`, `src/browserSetup.ts`.
Rust: `browser_lib.rs`.

- **The dock belongs to a chat page and to nothing else** (`ChatWithDock` in `AgentView`
  and `LeadView`). Never mount it beside the workspace or the canvas: it would change the
  box every terminal is fitted to. The key is Option+Command+B (Ctrl+Alt+B elsewhere),
  decided in `browserKey.ts`; Rooms' Shift+Command+B is the task board here. `App.tsx`
  sends a window event only on an `agent` or `lead` route.
- **A page is loaded from the engine, never from a string.** Rooms fills the frame with
  `srcdoc`; such a frame takes on the window's own policy, and Conduit's allows no inline
  script, so every page's scripts would be blocked. The engine serves the page at
  `/api/artifact-pages/<id>?key=…` with the sealing policy as a HEADER (`PAGE_POLICY`:
  no connections, forms or images from the network; scripts only inline or from three
  CDNs, styles and fonts from Google's) and as a meta tag first in the document. A page's
  script can still navigate its own frame to another port on this computer (a blind GET;
  the window's `frame-src` cannot name one port).
- **That route is mounted BEFORE the engine's token check** (a frame cannot send a
  header) and has its own door: a key derived per artifact from
  `<engine data dir>/artifact-page-key`, any `Origin` refused first, and one answer for
  a wrong key and an unknown id. The keyed address (`pageUrl`) is never logged.
- **`frame-src` is `http://127.0.0.1:*`, and `PageDock.tsx` holds the app's only frame.**
  `src/iframe.seam.test.ts` fails on a second `<iframe` anywhere in `src/`, on a frame
  that is not `sandbox="allow-scripts"` alone, and on any other `frame-src`. `frameSrc`
  (`pageFrame.ts`) accepts only the engine's own page route on 127.0.0.1.
- **A project's Lead may write a page and nothing else of the app's own**
  (`appTools.artifactOnly`, `LEAD_APP_TOOLS`; its prompt test names exactly that). The
  browser's four tools go to hired agents only.
- **Conduit ships neither Chrome nor the library that drives it.** `playwright-core`
  cannot be compiled into the engine (see "Where the agents engine lives"), so
  `browser_lib.rs` downloads the registry's tarball for ONE pinned version with `curl`,
  refuses it unless it hashes to `SHA512_HEX`, and unpacks it with the system `tar` into
  `<dataDir>/agents/browser-lib/<version>/package`. The file `current` names the version;
  it is written LAST and removed FIRST, so the engine never loads half a library. No npm,
  no Node. Tests hold the hash to the engine lockfile's `integrity` and the version to
  `WANTED_VERSION` and `package.json`: bumping one means bumping all four.
- **The browser is on exactly while Chrome and the wanted library are both here, asked
  on every call** (`availability.ts`; never cached, so installing needs no restart).
  Otherwise the browser's routes answer `browser_unavailable` (404) and a hired agent is
  not offered the tools. `GET /api/browser/availability` always answers. The dock believes
  a refusal at once, over an answer from a moment ago (`browserDockShows`).
- **An agent with the browser is told to use it, in three places, because one was not
  enough.** A line in `browser_open`'s description went unread twice (2026-12-09): an
  agent that knows WebFetch reaches for it by habit. So `withBrowser` (`prompts.ts`,
  applied in `leadTurns.ts`, the one place a turn's prompt and tools meet) adds a "Your
  browser" section to the system prompt of any turn given the browser's tools; and while
  an agent's chat is on show (`POST /api/browser/shown`, sent in order by
  `setBrowserShown` from `Dock.tsx`), `preferring` (`repoGuard.ts`) answers the turn's
  FIRST WebFetch with "open it with browser_open". Only the first: a deny with no way
  through would strand the agent on a page headless Chrome cannot open.
- **`chromePaths.json` is read by the engine and by Rust** (`include_str!`), so the
  welcome, Settings and the engine agree on where Chrome is looked for. Chrome is found,
  never installed. A place under an unset Windows variable is left out, never looked for
  without its root.
- **`current` is a name, never a path**, on both sides (`installedVersion`,
  `installed_version`): the loader `require`s what it names.
- **Three places say what is missing, from two modules.** The welcome row and Settings →
  General use `src/browserSetup.ts` / `welcome/setupRows.ts`; the dock uses
  `agents/features/browser/setupRows.ts`, because `src/agents` imports nothing of
  Conduit's. Change the wording in both.
- **Verified by running a debug build on macOS (2026-12-09):** the driver's download and
  install, `playwright-core` loaded from disk inside the Bun-compiled engine driving
  Chrome, and `assertStandsAlone` with the loader. **NOT verified:** an artifact page
  drawing in its frame under the real policy (`tauri dev` applies none); `tar` and
  everything else on Windows and Linux.
- Design: `docs/superpowers/specs/2026-12-09-artifacts-and-browser-design.md`.

## Where services live

A service (Sentry, Linear, ...) is connected and signed in to by the agents engine, which
already carried Rooms' catalogue (48 vendor-run MCP servers) and its OAuth sign-in. What
Conduit adds is making a connected service usable by the coding agents.

- **An agent is never given a token.** OAuth access tokens last about an hour, so one
  written into an agent's config is stale almost at once and sits on disk as a live
  secret. The engine serves each service again at `/api/mcp/<connector id>?key=…`
  (`sidecars/agents/src/connectors/passThrough.ts`), adds the current sign-in and forwards
  without buffering; the agent is registered with that loopback address through the
  ordinary `mcp_apply`.
- **The pass-through is mounted BEFORE the engine's token check** and has its own door: a
  key derived per connector from `<engine data dir>/mcp-key`, and any `Origin` refused
  first. Only MCP's own headers cross it in either direction.
- **A service row in the MCP list carries `serviceId`, and its `url` holds the key.** Never
  render that url (`McpMatrix.tsx` shows a status line instead), and remove a service by
  disconnecting it in the engine, not by dropping its row: `serviceSync` (pure, tested)
  would list it again.
- **`serviceSync(registry, null)` changes nothing.** `null` is "the engine did not answer",
  not "nothing is connected"; treating it as empty would unregister every service from
  every agent whenever the engine is slow to start.
- **An address is only handed out while the engine is on its home port** (8559): agents
  store it, and one given out on another port breaks at the next start.
- **A private Claude session may not CALL a service** (`agent::service_denies` ->
  `--disallowedTools mcp__<name>` in `build_script`/`build_script_win`). The servers are
  registered user-scope, so every session lists them; a private one (`silo || local_only`)
  is denied their tools rather than not told they exist. The frontend names which rows
  are services (`mcpServices` on `pty_spawn`); Rust decides whether the session is private.
  Claude only: no other agent has a measured way to deny a server, so a private Codex,
  Gemini, Command Code or Hermes session CAN still call a service switched on for it.
- **A connected service is also a chat** (`ServicesSection`, the same `agent:<id>` view as
  a hired agent; `AgentsProvider` lists both kinds and each section takes its own). A
  service row has no menu and its chat has no Schedules/Persona buttons: those ask the
  engine for a hired agent's, and disconnecting lives in ONE place, the MCP page.
- **The sync is `useServiceSync` (`src/hooks/useServiceSync.ts`), mounted in `App.tsx`
  beside `AgentsProvider`, not on the Settings page.** It used to run only while
  Settings → MCP servers was open, so a service connected from the sidebar reached no
  coding agent until that page was visited. It does nothing while the engine is off.
- **A service that cannot work keeps its row and gets no NEW one** (`ConnectedService.usable`
  in `serviceSync`; the row's words and button are `src/serviceRows.ts`, pure, tested). A
  failed check or an expired sign-in must stay listed: that page holds the only Sign in,
  Check again and Disconnect. A service with no row at all is drawn from the engine's list
  (`unlistedServices`), without switches. Disconnect asks first (`disconnectQuestion`).
- NOT done yet: the live check of streaming against a real service; the private rule for
  agents other than Claude; the service-details tab in the pane.
- Design: `docs/superpowers/specs/2026-12-08-services-design.md`.

## Where the sidebar's order and products live

`src/sidebarArrange.ts` (pure, tested) decides what the project list shows; `Sidebar.tsx`
only draws it. Products are stored in Rust (`Store.products`, `Project.product_id`).

- **The arrangement is a VIEW, and status never moves a row.** Products come first, then
  loose repos below a line (`openReposStart`); the two never mix, and each keeps the stored
  project order. Status is the label on the row. Sorting by status (it once did: needs you > done >
  working > idle) reordered the list on every turn, because every turn flips a session
  between working and done. Only folding into or out of Quiet moves a row. Nothing here may
  call `reorderProject`; that order is the user's, and `project_reorder` (app control) must
  keep meaning it.
- **The project status is a rollup of the same `live` entries the session dots read**, so
  the label and the dots cannot disagree. A `stopped` session is idle whatever a stale
  `live` entry says. `done` outranks `working`: it is waiting on the user.
- **Quiet = nothing running** (no session with a `live` entry that is not stopped). The
  selected project is never quiet. A product's idle members fold into ITS `quietRepos`,
  never the top-level Quiet, and a product is always drawn, even empty.
- **A product has no stored position.** It is drawn where its first member sits in
  `projects`; dragging one calls `move_projects_block` with all its members. Do not add an
  order field to `Product`: two orders will disagree.
- **`product_id` is skipped when `None`** and both new fields are `#[serde(default)]`, so a
  state.json with no products in use is what an older build writes (the orphan-sweep
  rule). A project whose product is gone is drawn loose, never hidden.
- **Sessions fold the same way, one level down** (`quietSessionIds`): stopped, parked or
  never-started sessions sit behind an "N quiet sessions" row, per project
  (`conduit.project.<id>.quietSessions`). A session with a status, one started this run,
  or the one in front of the user (`globalSelectedSessionId`) is never folded.
- **Removing a product only ungroups.** `remove_product` clears `product_id` on its
  members; a test pins that the projects survive.
- **Now / Work / Docs are routes** (`/now`, `/work`, `/docs`), each its own page
  (`NowPage`, `WorkPage`, `DocsPage`) that replaces the workspace instead of covering it.
  `globalView` is only the store's mirror of the route. Leaving one is a navigation, via
  `coverExit` (see "Where routing lives"). Work is the task tracker (see "Where Work
  lives"); Docs is the vault view (see "Where Docs lives").
- `useVisibleProjects` is the one profile filter for the sidebar, the Now view and the
  number beside Now. Products are not sent to the phone and have no agent tools.
- Design: `docs/superpowers/specs/2026-12-08-sidebar-attention-design.md`,
  `2026-12-08-sidebar-products-design.md`.

## Where Work lives

The `/work` page is Conduit Rooms' task tracker. The screens are `src/agents/features/work/`
(copied; `src/agents/README.md` lists what differs), the engine side is
`sidecars/agents/src/work` with its routes under `/api/tasks`, and Conduit's half is
`src/components/WorkPanel.tsx`, `WorkSessionBridge.tsx` and `src/workSessions.ts`.

- **Everything Conduit tells the tracker goes through ONE context** (`WorkHostContext`,
  `features/work/host.ts`), built by `WorkPanel`: the projects this window shows, what a
  session is doing, the open task, starting a session, every navigation. Nothing under
  `src/agents` reads the store. A new Conduit fact the tracker needs is a field there.
- **The open task is the route** (`/work/t/<taskId>`, `Route` `work.taskId`). Opening a task
  pushes; J and K replace (`openTask(id, { step: true })`), so Back leaves the task instead
  of walking back through every one stepped over. The mirror ignores `taskId`. `WorkPage`
  is not keyed by it: a key would remount the board on every step. A task id that is not
  in the list draws the board with a notice; `resolveRoute` cannot check it, the list
  arrives from the engine.
- **`/work` is never resolved away with agents off**, unlike `agent` and `lead` routes. The
  sidebar entry stays and the page says why it is empty (`conduitWork.ts workGate`: off >
  tasks in hand > failed > loading). Off is named before a failed read on purpose: with the
  switch off every read fails at once, and "could not be loaded" is the wrong sentence for
  a choice the person made.
- **Work has its own people list; `contacts` is not widened** (`conduitWork.ts peopleFrom`).
  `AgentsProvider`'s contacts list only hired agents and services because the sidebar's two
  sections are drawn from it. Work reads the engine's whole project list and shows a
  Conduit project under CONDUIT's name and colour from the host, so a rename or recolour
  shows at once. A project the profile hides is not offered, its tasks are not listed or
  counted (`tasksInProfile`), and its Lead reads "A Lead in another profile".
- **The engine mirrors Conduit's projects only when `GET /api/projects` is read.** A project
  added since is unknown to it and it refuses that id, so `usePeople` reads the list again
  when the host shows a project the engine lacks (once per set of projects, never a loop).
- **The window starts a task's session, not the engine** (`WorkProvider` `act.startSession`):
  `GET /api/tasks/:id/brief`, then the store's own `addSession` with the brief as the
  prompt, then `POST /api/tasks/:id/attach-session` with the new id (read back by diffing
  the project's sessions, `newSessionId`, because `addSession` answers nothing). Rooms'
  `POST /tasks/:id/session` goes through the CLI door and learns no id, so the task was
  never tied to its session. `addSession` navigates to the session, so the page unmounts
  mid-action; the attach still runs because it holds nothing of the page.
- **A session on a card is `known`, `private` or `gone`** (`workSessions.ts workSessionOf`).
  Private (`silo || localOnly`), or in a project the profile hides: no name, no state, no
  link. Gone is an ordinary answer, not an error: removing a session must not break the
  task that points at it. The status words are the sidebar's.
- **`WorkSessionBridge` reports a finished turn, and is mounted in `App.tsx`, never in a
  page.** Rooms' watcher that calls `work.sessionFinished` is off when embedded. The bridge
  compares two snapshots of `live` and posts `POST /api/tasks/session-finished` for a
  running-to-done change of a session an open task points at (`finishedToReport`): a
  re-render reports nothing, a session already done at launch is not a finish, never a
  private session, never with agents off, main window only. A turn that flips done,
  running, done reports twice; the engine acts only on a task still In progress.
- **A hand-off to a project goes to its Lead, and needs the Lead's link.** The engine
  refuses it in words until Conduit has posted that project's addresses (`work.ts`
  `conduitLead.linked`), so the window calls `openLeadLink` first (`useLead.ts`). The
  Lead's turn has the fleet server and NO tracker tools (`conduitLeadTaskPrompt` says so
  to the Lead, `TaskActions` says so to the person). Do not word either as if the Lead
  moves the task.
- **The three embedded-only routes are in `tasks.ts` behind `ctx.config.embedded`** and are
  rows in `sidecars/agents/README.md`'s table. `session-finished` is registered after
  `/tasks/:taskId`; Hono matches it because the methods and segment counts differ, and a
  test covers both the embedded and the plain case.
- **Work's keys take no modifier and Conduit's all do**, so the two sets cannot meet. The
  view's handler also stands down under Conduit's covers, which are plain divs:
  `useWorkKeys.ts OVERLAYS` names them by class (`.dialog-overlay`, `.modal-backdrop`,
  `.diff-review-overlay`, `.welcome`, and Settings by `.settings-nav-item`), and
  `overlays.test.ts` pins the list against the markup. A new Conduit overlay needs a
  selector there, or typing C behind it opens quick add.
- **`useMyOpenTasks(hiddenProjectIds)`** (`features/work/outside.ts`, exported from
  `src/agents/index.ts`) is the one answer to "what is with me": overdue, then due, then by
  priority. The sidebar's number and the Now page read it. It answers an empty list while
  a read is failing (agents off, no engine), never a stale one and never a throw.
- "Work: new task" in the palette sends the `new-task` app command and navigates; the Work
  page consumes it, and drops it when there is no tracker to add to.
- Not copied: task threads and @mentions in comments (later than the pinned Rooms commit).
- E2E: `e2e/work.e2e.ts` runs the real flow when the app has an engine binary and asserts
  the "no engine" page when it has none.

## Where the usage meter's semantics live

Every quota meter in the app answers the same question, and `src/usageRows.ts` is the ONE
place that decides how.

- **`UWindow.used` is the only quantity stored** -- the fraction CONSUMED, 0..1, whatever
  the agent reported. Claude and Command Code give `pctUsed`; agy gives `remainingFraction`
  and is flipped at its row builder. It used to be a `mode` + a `value` that meant remaining
  for some windows and used for others, the panel branched on the mode in three places, and
  one of them was backwards: the label read "62% left" over a bar filled to 38%.
- **`meterView(w, metric)` returns the label number and the bar fraction together**, which is
  what makes that class of bug unrepresentable. It also returns `severity`, which is ALWAYS
  consumption: the colour ramp, the low-alert and the sort key off danger, not off the
  direction the user happens to read. A meter showing "8% left" must be red.
- **`metric` defaults to `"used"`** (`UsagePrefs.metric`, Settings -> Usage display) because
  that is what the agents' own views show -- `claude /usage` prints
  `Current session ████░░░░░░ 18% · resets 3:50pm`. `"remaining"` is a supported preference,
  not a fallback.
- **`windowLabel(kind, pool?)` names the window, not the vendor.** Each CLI names its own
  windows differently; stacked in one panel those read as different KINDS of limit. Only agy
  keeps a pool prefix, because its pools are genuinely separate quotas.
- **The PANEL and the ROUTER ask different questions of the same rows.** `summaryRemaining`
  answers 1 for "nothing readable" so a router never treats an unmeasurable agent as spent;
  the panel drew that same 1 as a healthy green dot, so a rate-limited poll read as good
  news. `rowHealth` returns `remaining: null` for unknown, and the dot/sort/low-alert use it.
  Keep `URow.minRemaining` unfiltered (routing truth) and derive anything the panel SHOWS
  from `visibleWindows` -- the summary number reporting a window the user has filtered out
  is the other half of "the views disagree".
- **The collapsed summary must NAME its window** (`worstWindow`). A bare "79%" over meters
  reading 18, 3 and 79 reads as a contradiction rather than a worst-case.
- **`/api/oauth/usage` rate-limits, and Conduit was a big part of why.** It polled per
  account every 60 s while the real `claude` CLI competed for the same budget; a 429 made
  `parse_plan` return None and blanked the account. `ClaudeAuth.last_plan` now serves the
  last good read as `planSource: "stale"` (max 1 h old), and `useClaudeAmbient` splits the
  fast status tick (60 s) from the quota fetch (5 min, and not re-fired on every alt-tab).
  Both windows it reports are measured in hours -- 60 s was never resolution, only load.
- **`usageRows.ts` must stay importable without `store.ts`** -- that is why `accountKey`
  lives here and the store re-exports it. Importing the store under the node-env vitest
  touches `localStorage` at module scope and throws (same reason `startup.ts` exists), and
  `usageRows.test.ts` is what holds the label/bar agreement in place.
- Design: `docs/superpowers/specs/2026-08-23-usage-meter-semantics-design.md`.

## Where the agent glyph lives

`src/components/AgentGlyph.tsx` owns both the agent's identity and the session's liveness.

- **`AGENT_MARKS` holds each agent's real brand mark**, one path per agent in its SOURCE
  viewBox (they disagree -- 24 vs 144 -- and rescaling path data by hand is a silent
  transcription error nobody catches in review). An agent with no mark falls back to
  `AgentMeta.letter` rather than shipping a guessed logo, which is why that field still
  exists.
- **The tint is bent toward `--text-bright`** (`--glyph-ink`). The tints are fixed constants
  in `agents.ts` but Conduit ships a light theme, and `#e0b341` on cream is ~1.5:1. One
  `color-mix` brightens on dark and darkens on light, clearing the 3:1 WCAG 1.4.11 asks of a
  graphic.
- **`glyphStateFor(status, loaded, compacting)` is the only place status becomes a ring.**
  `loaded` is "a `live` entry exists", i.e. the session has emitted a hook -- there is no PTY
  registry in the store. A never-started session gets NO ring on purpose: if every row had
  one, an idle ring would be wallpaper.
- The running/needs-you pulse animates `opacity` + `transform` only (compositor-only, so a
  dozen live sessions cost nothing), runs at 2.4s/1.6s -- far under WCAG 2.3.1's 3Hz -- and
  is dropped under `prefers-reduced-motion`. The ring still distinguishes the states without
  it, and the meaning is in the tooltip so it never rests on hue alone.

## Where Linux lives

Linux (x86_64, `.deb`) shares macOS's POSIX code almost everywhere — the same PTY spawn
through a login shell, the same tmux keep-alive, the same hook commands. What is its own:

- **`/bin/sh` is dash, not bash.** Claude Code runs hooks through `sh`, and dash is stricter:
  a syntax error in a `.`-sourced file kills the whole shell (exit 2), and exit 2 from a
  `UserPromptSubmit` hook BLOCKS the prompt. `hooks::ENDPOINT_PRELUDE` sources the endpoint
  file in a subshell first for that reason; `..._under_every_posix_shell` runs the generated
  commands under dash and bash. Any new POSIX hook text must stay POSIX — test it on dash.
- **Never fall back to zsh.** Every `<shell> -i -l -c` spawn takes `pty::login_shell()`:
  `$SHELL`, else the account's `/etc/passwd` shell (by the uid in `/proc/self/status`), else
  bash. A stock Ubuntu has no zsh, and a GUI launch may have no `$SHELL`.
- **The login shell's PATH is not trusted to find agents.** Claude's installer writes
  `~/.local/bin/claude`, and Ubuntu adds that folder in `~/.profile`, which bash skips when
  a `~/.bash_profile` exists. `agent::posix_path_fallback()` APPENDS the usual install
  folders that exist (`~/.local/bin`, `~/.claude/local`, nvm, bun, volta, ...) and is
  prefixed to detection, install, `mcp_apply` AND the session spawn. All four, or detection
  finds an agent that a session then cannot start. Claude's one-click install on macOS and
  Linux is Anthropic's `install.sh` (no Node.js needed; a stock Ubuntu has no `npm`).
- **A GUI-launched app has no `$HOSTNAME`** (bash never exports it), so `bridge::system_name`
  reads `/proc/sys/kernel/hostname`.
- **Tailscale is a daemon plus CLI, with no app.** `find_cli` looks in `/usr/bin`,
  `/usr/local/bin`, `/snap/bin`; `status --json`/`whois` need no root. `tailscale_open_app`
  returns an explicit error naming `sudo tailscale up` — Conduit still never runs `up`.
- **Packaging is `tauri.linux.conf.json`**, merged over `tauri.conf.json` only on a Linux
  build: `.deb` target, `Depends: curl` (every hook posts through it; a stock Ubuntu desktop
  lacks it), `Recommends: tmux, git`. `createUpdaterArtifacts` is off there so a local build
  needs no signing key; `release.yml` passes `tauri.release-linux.conf.json` to turn them back
  on. The installed app's bundle type is baked in at bundling time, so a `.deb` install asks
  `latest.json` for `linux-x86_64-deb` (installed with `pkexec dpkg -i`) and an AppImage for
  `linux-x86_64`. A release with neither gives the plugin's "fallback platforms" error, which
  `updateMessages.ts` turns into plain words.
- **Release builds run on `ubuntu-22.04`, the oldest Ubuntu with WebKitGTK 4.1.** The binary
  links the build host's glibc: built on 24.04 (glibc 2.39) it will not start on 22.04. Do not
  move that leg to `ubuntu-latest`. After publishing, the leg installs its own `.deb` through
  apt and requires the app to still be running 20 s after start under xvfb.
- **The GUI e2e runs on Linux too** (`e2e.yml`, under `xvfb-run`). The embedded WebDriver
  provider lives inside the app, so no WebKitWebDriver is needed; the `WebKitWebDriver not
  found` warning the service prints is harmless.
- **Not supported on Linux, on purpose:** the Tailscale app button (above), file selection in
  the file manager (`xdg-open` opens the containing folder; the label says so via
  `platform.ts revealLabel`), and macOS's overlay title bar (native decorations instead).
- **Unverified on hardware until noted otherwise:** WebKitGTK under Wayland can open a blank
  window on some GPU drivers (`WEBKIT_DISABLE_DMABUF_RENDERER=1` is the known workaround; it
  is documented in the README, deliberately NOT set by Conduit until a machine needs it), and
  the WebGL terminal renderer and image paste under Wayland.

## Where sudo for sessions lives

Linux only. `sudo_helper.rs` (the root helper + the `sudo` client; both are THIS binary run
with `--sudo-helper` / `--sudo-client`, dispatched in `main.rs` before any GUI),
`sudo_relay.rs` (cards, unlock, grants, the `/sudo` route), `SudoDock.tsx` + `src/sudo.ts`,
the phone's `SudoPrompt.tsx` + `logic/sudo.ts`. Design:
`docs/superpowers/specs/2026-12-01-linux-sudo-relay-design.md`.

- **The password is never kept.** It goes once into the stdin of
  `sudo -k -S -p '' -- <exe> --sudo-helper <socket> <app pid> <app start>` and the buffer is
  zeroed. What persists is the helper PROCESS. Never cache the password to "skip a card",
  never log it, and keep `ClientMsg::SudoUnlock`'s hand-written `Debug`.
- **The helper decides who may run, from the kernel, not the request.** `SO_PEERCRED` gives
  the caller's pid; it must descend (`/proc/<pid>/status` PPid) from a pane the app GRANTed,
  and the pane's start time must still match (pid reuse). The session id in a request is
  for the log only. Grants are made per request (`handle_sudo` -> `session_root_pid`), so a
  session started after the unlock needs no wiring. The client in turn refuses a helper
  whose peer uid is not 0: a same-user process that bound the path first would otherwise
  receive the caller's terminal fds.
- **The helper must never outlive the app, by two independent paths**: the control pipe
  (EOF or a `quit` line) AND polling the app's pid + start time. The pipe alone is not
  enough: Ubuntu sets `use_pty`, and if sudo ever has a terminal it relays stdin through a
  pty where EOF may never arrive. That is also why sudo is spawned under `setsid`.
- **Running jobs finish when the helper closes; a job whose CALLER dies is killed** (SIGTERM,
  then SIGKILL after `KILL_GRACE`). An agent's shell tool timing out must not leave a root
  process behind.
- **The socket is `/run/user/<uid>/conduit-sudo-<data dir name>.sock`**, created 0600 via
  umask and `lchown`ed (never `chown`: the directory is the user's, and a root `chown`
  through a planted symlink would hand them any file). Per data dir, so a dev build and the
  installed app never share a helper.
- **The shim (`<dataDir>/bin/sudo`) serves `sudo [-H] [-n] [-u root] [--] cmd` and
  `sudo [-n] -v`** (clusters like `-nv` too); every other form (`-i`, `-s`, `-e`, `-l`,
  `-k`, `-S`, `-A`, `-E`, another user) goes to the real `/usr/bin/sudo` unchanged. `-n`
  and `-v` MUST stay served: agents probe with `sudo -n true` first, and under the user's
  always-ask policy the real sudo fails that probe, so the agent decides sudo is unusable
  even in an unlocked project (measured, 2026-12-01). `-n` never raises a card; locked, it
  prints how to get asked and fails as `sudo -n` does. It rides `build_script`'s export line AND the
  companion shell's, which also gets `CONDUIT_SESSION_ID` there for that reason.
- **sudo travels in its OWN bridge frames** (`sudoPending`/`sudoAdded`/`sudoResolved`/
  `sudoResult`, client `sudounlock`), never as a new `kind` in `pending`: a released phone
  maps an unknown kind to a question card but ignores an unknown frame type. A private
  session's request is never pushed, and `sudounlock` for one is refused.
- **Android's background watcher notifies sudo requests too** (kind `"sudo"` in
  `WatchRules.kt` / `watch.ts`, under the permission switch). `sudoPending` is a snapshot of
  the sudo FAMILY only: `onSnapshot(list, sudo = true)` must never drop asks/permissions, and
  a `pending` snapshot must never drop sudo items -- the two arrive in separate frames.
- Tests run the real helper unprivileged (fd passing, refusal, caller death, both shutdown
  paths); nothing in the suite runs sudo. The uid switch itself is only exercised by hand.

## Where the Windows spawn command lives

`pty.rs` spawns Windows sessions as `cmd.exe /K <one argument>`, and that argument **must
never contain a double quote**. `portable_pty` builds the child command line with MSVCRT
`ArgvQuote` rules, which escape an embedded `"` as `\"`; cmd.exe has no such escape, so it
strips the outer quote pair and hands the child literal backslash-quotes, whose CRT then
splits the contents on spaces. A 16-word initial prompt reached the agent as 16 arguments --
`error: too many arguments. Expected 1 argument but got 16.` It hit EVERY adapter that puts
a prompt (or a spaced path) on the command line, not one of them.

- **The invocation travels in a generated script**, `data_dir()/spawn-<session_id>.cmd`
  (`write_spawn_script`), and the only token left on the command line is that file's path,
  caret-escaped (`cmd_caret_escape`). `^` is the one escape that survives `ArgvQuote`
  untouched, which is why the path is caret-escaped rather than quoted.
- **The body is one line prefixed with `@`, never `@echo off`** -- `/K` leaves the user in an
  interactive shell afterwards, and `echo off` would hide its prompt.
- Inside the script ordinary cmd quoting applies, so `win_quote` and every adapter's
  `build_invocation` are correct as written and needed no change.
- `hooks::write_codex_result_script` predates this and works around the same re-parse
  locally; it is still needed for its own reasons, but new code should not hand-roll another
  one -- put it in the spawn script.

## Where the Windows hook relay lives

Claude Code runs hook commands through **Git Bash** on Windows, not cmd.exe. Bash never
expands `%VAR%` and turns `>NUL` into a FILE, so the old inline cmd-syntax hook sent
`session=%CONDUIT_SESSION_ID%` (every event dropped by the provenance gate) and left
`NUL` files in agents' working dirs.

- `hooks::command` emits only `"<dataDir>/conduit-hook.cmd" <event> <port>`, and
  `ask_command` / `permission_command` only `"<dataDir>/conduit-ask.cmd" <port> <max secs>` /
  `"<dataDir>/conduit-permission.cmd" <port> <max secs>` (forward slashes: they survive a
  shell that drops quotes, backslashes do not). The relays (`HOOK_RELAY_CMD`, `ASK_RELAY_CMD`,
  `PERMISSION_RELAY_CMD`, written by `write_hook_relays`) run under cmd's own rules, prefer
  the session's `CONDUIT_HOOK_PORT`, post nothing without `CONDUIT_SESSION_ID`, and keep the
  reply off stdout (`-o NUL`) except for `/ask` and `/permission`, whose reply IS the
  hook's answer.
- **Never put `%VAR%`, a redirect or `||` back into a Windows hook command string.** A
  test (`windows_hook_commands_are_shell_neutral`) pins it.
- `session_files::remove_stray_nul_files` cleans up the old files; it needs `\\?\`
  paths because `NUL` is a device name.

## Where the session lifecycle lives

`src/sessionLifecycle.ts` (pure, tested) decides which sessions start and stop by
themselves; prefs are Settings → Sessions (`SessionSettings.tsx`, stored as
`conduit.sessionLifecycle`).

- **Launch:** `store.load` applies the rule once per run. Default `working`: only a session
  whose persisted `Session.agentState` is `running` resumes by itself; every other session
  is PARKED (`parkedSessions`) and its reveal path shows a hint instead of spawning. Opening
  it (selectSession/openTab/setActiveTab/openToSide), a click or a key in the pane unparks
  it. Sessions created during the run (incl. fleet workers) are never parked.
- **`agentState` is written by the Rust hook listener on every status change**
  (`store.set_session_agent_state`), not at quit -- a crash, End task or a Windows update
  install runs no cleanup, so the last write must already be right. Stop paths and the
  stale sweep write `idle`.
- **Idle auto-stop** (`useAutoStopIdle`) calls the normal `stopSession` (RETIRE). Never a
  `running` agent, a Conductor, or a session pinned "keep running" (`Session.keep_running`
  in the Rust store, so the phone and the sidebar agree; `store.ts` migrates the old
  `keepRunning` localStorage pins once). **A hook `done` means the TURN ended, not the agent**: one that started a
  background command waits after `Stop`, and stopping it killed that work (it killed the
  agent that wrote this feature, mid CI-watch). So every candidate is checked first with
  `busy_sessions` (`agent_activity.rs`): a shell at depth >= 2 under the session root is a
  running command. MCP servers are spawned directly, never through a shell, so they never
  count. **A command in one of the session's SHELLS counts too** (`has_running_command`
  over `PtyManager::shell_root_pids`): stopping a session retires every shell with it, so
  a dev server there died five minutes after the agent's turn ended. A shell's root IS the
  interactive shell, so any PROGRAM below it is a command. Prompt helpers
  (`is_shell_helper`: gitstatusd, conhost) and forks of a shell are not: powerlevel10k and
  zsh-async keep those alive as long as the shell, and counting them would make every such
  session impossible to auto-stop. A shell fork is looked through, so `sh -c "npm run dev"`
  is busy because of the node under it; a script of pure shell builtins reads as idle. **Subagents are invisible to that check** -- background ones run inside the
  `claude` process -- so `busy_sessions` also asks `subagents::has_running_subagent`: a
  `subagents/agent-*.meta.json` without `"finished": true` whose files moved in the last
  30 min. The bound matters: a subagent killed with its process never gets `finished`, and
  without it that session would never auto-stop again. If the check fails, nothing is
  stopped.
- **A turn parked on a question is waiting, not stuck.** `idle_prompt` fires once a question
  has gone a minute unanswered (`AskUserQuestion`, `ExitPlanMode`, a permission prompt), and
  the old rescue read that as a stuck turn and made it `idle` -- which auto-stop retires.
  `status_rules::awaits_user` / `statusRules.awaitsUser` name those tools; the rescue
  answers `needsInput` for them and the 20-min stale sweep skips them.
- **A session starts with no terminal mounted** (`src/hooks/useSessionStarter.ts`, rule in
  `src/sessionStart.ts`): launch-resumed, created this run in ANY project of this window,
  or, in the `project` launch mode, a session of the current project. It goes through
  `ensureSpawned` headless, at most 3 attempts 10 s apart (`MAX_START_ATTEMPTS`,
  `START_RETRY_MS`), the first failure and the give-up logged. Arriving at a URL never
  starts or unparks a session. A mounted terminal attaches to the process; unmounting
  detaches it (see the terminal-lifetime rule under "Architecture gotchas").
- **Updates:** `installUpdate` is `download()` → `prepare_for_update` (kill_all) →
  `install()`, because on Windows `install()` exits the process with no quit path.
- Design: `docs/superpowers/specs/2026-10-16-session-lifecycle-and-hygiene-design.md`.
- **"The person sends text to this session" is `sendToSession(sessionId, text)`**
  (`src/sessionSend.ts`; the decision is `planSend` in `sessionSendRule.ts`, pure, tested).
  It never throws and answers `{ ok: true }` or `{ ok: false, reason, message }`; on a
  failure the caller keeps the text and shows `message`. A stopped, parked or not-started
  session is started through the store's `startSession`/`unparkSession` and
  `ensureSpawned`; the message then rides the start's first prompt, or is typed once the
  process exists. `pty_kept_alive` (Rust) says whether a process survives in tmux from an
  earlier run, in which case the start is an attach and the text is typed. A new surface
  with a composer and no terminal must call this, never `pty_write` by itself: a write to a
  session with no process was dropped in silence.
- **Idle auto-stop spares only what is on screen** (`sessionsOnScreen` in `inFront.ts`,
  fed the current route): a pane's active tab on its project's panes page, or a card on
  the canvas page. It used to spare every layout's active tab on any page.
- **`restartSession` is stop plus start with focus left alone.** `stopSession` moves focus
  off the stopped tab (`refocusAwayFromStopped`), which a restart must not do. Anything
  that restarts (the Session tab's Apply, the phone's restart) uses `restartSession`.

## Where the terminal renderer choice lives

Panes draw through WebGL by default, canvas on request (Settings → Terminal). The tier ladder
is `src/terminalRenderer.ts` (`attachRenderer`: WebGL → canvas → xterm's DOM renderer), with
the concrete addons injected from `src/terminalRendererAddons.ts` — they are UMD bundles that
touch `self` on import, so a static import would break the Node-env vitest. Two rules:

- **The preference is intent; `handle.active` is reality.** WebGL costs one GPU context per
  pane and WebKit caps how many are live; a pane that loses its context drops to canvas *in
  place* and the stored preference is NOT rewritten. Same split as `workingDirOf` vs
  `effectiveDirOf`.
- **Switching must never recreate the xterm** — that would drop it and re-attach (see the
  terminal-lifetime rule under "Architecture gotchas"), losing its scroll and selection.
  `Terminal.tsx` keeps the renderer in its own effect keyed on the pref, so a change
  disposes one addon and loads another on the live instance; the create effect stays `[]`.

## Where the terminal's mouse ownership lives

`src/terminalMouse.ts` (pure) + the `shellOnly` block in `Terminal.tsx`. tmux is launched
with `set -g mouse on`, which the WHEEL needs and the BUTTONS must not have.

- **`mouse on` is load-bearing and must not be turned off.** tmux is a screen painter, so
  xterm's own scrollback under it is repaint fragments; tmux's history is the only coherent
  copy, and tmux only reads mouse input while this is on.
- **The cost is that tmux also answers the buttons.** In a pane whose program wants no
  mouse -- a bare login shell -- tmux's root bindings fire: `MouseDrag1Pane` -> `copy-mode -M`
  (the yellow `[0/27]` badge plus a second cursor) and `MouseDown3Pane` -> its own
  `display-menu` (Horizontal Split / Vertical Split / Kill). Agent panes never see this:
  Claude Code turns tracking on itself, so every one of those bindings falls through to
  `send-keys -M` and the program gets the event -- which IS the native answer.
- **So the shell pane refuses to enter mouse REPORTING at all.** Two
  `term.parser.registerCsiHandler({prefix:"?"}, ...)` handlers swallow the tracking DECSETs
  (1000/1001/1002/1003 only -- the 1005/1006/1015 ENCODINGS are inert once nothing reports,
  and a combined `CSI ? 1002;2004 h` replays its surviving half). xterm then owns selection,
  word/line click and the right-click, exactly as it does for any non-mouse program.
- **The wheel is re-encoded by hand** (`attachCustomWheelEventHandler` -> `sgrWheelReport`),
  one report per whole line moved, carrying the sub-line remainder so a trackpad neither
  stalls nor bolts. It never scrolls xterm's own buffer. If the swallow ever stops taking
  (an xterm upgrade moving the parser registry) the handler checks `term.modes.mouseTrackingMode`
  and hands the wheel back rather than leaving the pane unscrollable.
- **Never test `term.buffer.active.type === "alternate"` to learn what the inner program is
  doing.** tmux is itself a full-screen program to xterm, so the buffer is ALWAYS alternate
  under it. The wheel handler once bailed out on that check, so every wheel fell to xterm's
  arrow-key fallback and walked the shell's history. Only tmux knows (`#{alternate_on}`).
- **An agent pane whose agent exited is a bare shell too, and is not `shellOnly`.** tmux
  answers its buttons, so `tmux::MOUSE_BINDINGS` makes those answers sane: right-click does
  nothing unless the program asked for the mouse (no Split/Kill menu), and the wheel sends
  arrows to a full-screen program that did not. The drag stays tmux's copy-mode; releasing
  copies through OSC 52.
- **Scrollback is tmux copy-mode, stripped of its mode.** The same `MOUSE_BINDINGS` empty
  the `copy-mode` key table down to the mouse, blank `copy-mode-position-format` (the yellow
  `[14/24]` badge) and bind `Any` to `send-keys -X cancel ; send-keys`, which leaves the mode
  and re-sends the key. Without it a scrolled-back pane swallows typing and paste until `q`.
  A key added to that table is a key that stops reaching the shell while scrolled.
- **OSC 52 is handled by hand** (`parseOsc52` + `registerOscHandler(52)`), for every pane.
  xterm has no built-in handler, so `set-clipboard on` was copying into nothing. Writes only:
  a `?` read request is never answered. The write goes through Rust (`clipboard_write_text`)
  because WebKit refuses a clipboard write outside a user gesture and the sequence arrives
  after the mouse-up.
- Trade, accepted deliberately: a mouse-aware TUI run INSIDE the companion shell (vim
  `set mouse=a`) does not get the mouse there. Selection is the commoner need in a scratch
  shell; agent panes are untouched.

## Where the `conduit` CLI lives

`conduit .` opens a project the way `code .` does; `--agent <id>` also starts one new
session. Three parts: `cli_open.rs` (the `/open` route), `cli_shim.rs` (the shim's text
plus install/remove/status), and one listener in `App.tsx`.

- **`/open` is the one route on the hook server that ACTS**, so it is authenticated
  where `/hook` is explicitly trusted-as-display-data. Three layers: a per-boot 256-bit
  token in `<dataDir>/cli-token` (0600, minted where the port is published), refusal of
  any request carrying `Origin` — checked FIRST, so the route is not a token oracle —
  and never answering a CORS preflight, which falls out of the loop's non-POST early
  return. Do not add a route beside it that skips these.
- **The handler takes a SINK, not an `AppHandle`.** That is the only reason
  `src-tauri/tests/cli_open.rs` can run the real shim as a process against the real
  handler over a real socket. Keep it that way.
- **The shim is generated, not bundled** — the resource bundler does not reliably keep
  the executable bit, and Windows needs different text. It resolves its data dir exactly
  as `store::data_dir` does, and **refuses to cold-launch when `CONDUIT_DATA_DIR_NAME`
  is set**: a dev build has no bundle, and launching the installed app there is the
  `state.json` clobber. Install and remove both refuse to touch a `conduit` that lacks
  `SHIM_MARKER`, so they can never destroy a user's own binary. The Windows installer
  does NOT edit `PATH` — `setx` truncates a `PATH` over 1024 characters — it reports the
  directory instead.
- **`Store::add_project` does not dedupe by path**, so `matchProjectByPath`
  (`src/cliOpen.ts`) is load-bearing rather than an optimization: without it every
  `conduit .` on an open project adds a duplicate. Pure and standalone because `store.ts`
  cannot be imported under the node-env vitest.
- **The `wdio` cargo feature must never reach a release build.** It registers a
  WebDriver server INSIDE the app. The gate is the feature, not `debug_assertions` (the
  vendor's advice), because the harness launches a bundled app and bundling is a release
  profile — under `debug_assertions` the plugin would be missing from the very binary
  under test. `build.rs` generates `capabilities/wdio.json` only under the feature, since
  a capability naming an absent plugin's permission fails codegen. Three tests in
  `cli_shim.rs` pin all of it, including that `release.yml` passes no `--features`.
- Design: `docs/superpowers/specs/2026-09-04-conduit-cli-launcher-design.md`.

## Where jobs (`conduit run`) live

`jobs.rs` (engine + the `/job` route), the job subcommands in `cli_shim.rs`'s POSIX shim,
`src/jobs.ts` + `JobsPanel.tsx` + `hooks/useJobs.ts`. An agent hands a slow command to
Conduit instead of holding its own shell tool: `conduit run --bg -- cargo build`, then
`conduit wait <job>` / `read` / `jobs` / `kill`.

- **A CLI, not an MCP tool, on purpose.** The agent calls `conduit` through its own shell
  tool, so the user's allow and deny rules for commands still apply. One MCP tool that runs
  commands would be a single switch that skips all of them. Do not add `fleet_run`.
- **`/job` passes the same two checks as `/open`** (`cli_open::authenticate`: Origin
  refused first, then the per-boot token). It is handled on its own thread because `wait`
  blocks, and it answers PLAIN TEXT so a POSIX shell needs no JSON parser.
- **The shim sends its own `PATH` and directory.** Conduit is a GUI app; its PATH has none
  of the user's tools. The job runs `/bin/sh -c` with the caller's PATH in the caller's
  directory. One argument is a shell command as written; several are quoted word by word
  (`sh_quote`, which keeps an argument's trailing newline -- a printf format ends in one).
- **A job never cold-starts Conduit**, unlike `conduit <path>`: with nothing running there
  is nowhere for it to run.
- **`close_inherited_fds` runs in every job before exec, and is not optional.** On macOS a
  pipe or accepted socket is created first and marked close-on-exec second, so a fork in
  between hands the child someone else's descriptor. A job lives for minutes, and whoever
  reads that pipe waits for EOF until the job exits -- in the app that reader is a `git`
  call. A test pins it with a pipe deliberately left inheritable.
- **`tests/cli_jobs.rs` runs one test at a time** (`ONE_AT_A_TIME`). Its tests spawn
  long-lived shim processes from the same process that forks jobs, which is that same race
  in the harness: 1 failure in 12 runs, then 7 in 15, before it was serialized.
- **A job is its own process group** (`process_group(0)`); `kill_tree` signals the group, so
  a pipeline dies with its shell. Jobs are killed with their owning session
  (`remove_session`), on quit, and before an update.
- **`busy_sessions` counts `Jobs::busy_owners`.** A job is a child of Conduit, not of the
  agent, so the process-tree check cannot see it; without this, idle auto-stop would stop
  an agent that is waiting on its own build.
- **Limits:** 16 running, 64 kept (oldest finished dropped first, a running job never),
  256 KB of output per job (the tail), ids `j1, j2, …` never reused in a run.
- **The Jobs segment of the Activity tab exists only while the project has jobs** (`jobsForProject`): owner's
  project first, then the directory, and a job that belongs to no project shows in every
  project so it is never running unseen. The list is event-driven (`jobs-changed`); only a
  RUNNING job's output is polled.
- **Windows:** the engine compiles and is tested there, but `conduit.cmd` refuses the job
  subcommands by name (falling through would try to open a folder called `run`).
- The shim marker went to `conduit-cli-shim-v4`; an installed v3 reads as outdated.

## Where the shared `conduit` name lives

Conduit Code (npm `@conduitcode/cli`) installs a command called `conduit` too. Both keep
the name, so both follow ONE rule and the answer cannot depend on `PATH` order: the FIRST
argument decides who answers. The contract text is in the conduit-code repo
(`docs/conduit-bin-contract.md`, version 1); this side pins it in `cli_shim.rs`
(`BIN_CONTRACT_VERSION`, `APP_FIRST_FLAGS`, `CODE_BIN`, `HANDOFF_ENV`).

- **Ours:** the six verbs, `--skill`, the open form's own leading flags (`-a`, `--agent`,
  `--worktree`, `--name`, `--prompt-file`, `--provider`), and a path (`.`, `..`, `~`,
  anything starting `/`, `./`, `../`, `~/`, or the name of an existing directory). A verb
  wins over a folder of the same name. **Everything else is Conduit Code's**, including
  no argument at all, `-h`/`--help`, and `--model`/`--effort` when they LEAD a call (both
  products have those two, so the open form must start with the path or `--agent`).
- **The hand-off is `exec conduit-code "$@"`**, never `conduit`: that is the name being
  shared, and `conduit-code` never hands anything back. `CONDUIT_BIN_HANDOFF=1` marks a
  call that was already handed over; a shim that sees it answers the call itself, so two
  `conduit`s cannot pass one call back and forth.
- **Without Conduit Code installed the old behaviour stands:** no argument opens the
  current folder and `-h` prints the app's usage. Any other Conduit Code command exits
  127 with one line naming the npm package. A user with only the app sees no change.
- **`install_dir` skips `/usr/local/bin` when the `conduit` there is not ours**
  (`use_shared_dir`). npm's global bin directory is `/usr/local/bin` on some machines,
  and `install` rightly refuses to replace a file Conduit did not write -- which used to
  leave no way to install the command at all. `~/.local/bin` is where Conduit Code looks.
- The verbs in the rule are read from the shim's own dispatch by a test, so a new
  subcommand cannot ship without being claimed from Conduit Code; adding one (or a
  leading flag) bumps the contract version in BOTH repos.
- `tests/cli_open.rs`'s `shared_name` module runs the real shim against a stand-in
  `conduit-code`. Tests that need "not installed" set `PATH` to the system's own
  directories, because a developer machine may really have `conduit-code`.
- The Windows half (`conduit.cmd`) follows the same rule but has only been compiled and
  text-checked, never run. The marker went to `conduit-cli-shim-v5`, then `v6` when the
  token left curl's arguments (see "Where the local trust boundary lives").

## Where the agent manual lives

`cli_shim::SKILL`, printed by `conduit --skill`. It is the one place an agent learns the
`conduit` command; both fleet briefs point at it.

- **Three tests tie it to the shim**: every subcommand the shim dispatches on is taught,
  every `conduit <word>` and flag the manual shows is one the shim parses, and every number
  in it (16 jobs, 256 KB, 180 s, 64 KB) is compared with the constant that enforces it. An
  agent follows a manual literally, so a manual that drifts is worse than none.
- It is embedded in a QUOTED here-document; the shim test compares the printed text with
  the constant byte for byte, because the manual contains `$CONDUIT_SESSION_ID`.
- This is the small half of Herdr's "shape the app by asking your agent". The large half
  (agents editing layouts and panels as plain files) needs the plugin system and belongs to
  that spec, not here.

## Where screen rules live

`screen_rules/` (engine + vendored rule files) and `screen_watch.rs` (the poller). An
agent sitting on a dialog its hooks cannot report -- Antigravity fires none, and a
folder-trust prompt runs before any exist -- is read off its own screen.

- **The rule files are Herdr's, copied UNMODIFIED** (`manifests/antigravity.toml`,
  `gemini.toml`, `opencode.toml`; Apache-2.0; `NOTICE.md` + `LICENSE-APACHE-2.0` beside
  them; commit `ee5bfb5`). Their authors measured the patterns against live agents, which
  is the reason to adopt rather than write our own. A test pins each file's bytes and
  `.gitattributes` marks them `-text`, so "unmodified" stays true on a Windows checkout.
  Editing one means recording the change in `NOTICE.md` (the license requires it).
- **The engine is ours and implements only what those files use**: regions `whole_recent`
  and `bottom_non_empty_lines(N)`. A file naming any other region (Herdr has `osc_title`,
  prompt-marker regions...) fails to load WHOLE. To adopt another agent's file, add its
  regions first; never map an unknown region onto the whole screen.
- **Only Antigravity, Gemini and OpenCode get rules.** Claude, Codex, Command Code and
  Hermes report through hooks Conduit installs and measured itself; a second opinion from
  the screen would only be a way for the two to disagree.
- **No match means no opinion, never idle.** Herdr falls back to idle for an unknown
  screen, and its own docs list that as the hole that lets automation type into a dialog.
- **The watcher fills ONE gap**: it reports `blocked` once when a dialog appears and the
  hooks have not said so, then hands the session back (`working` if the screen shows work,
  `idle` after two empty looks in a row). It never raises over a status hooks set and lets
  go as soon as hooks move the session on (`Tracker`).
- **It reports through `report.rs`'s door** (a `report` event POSTed to our own hook
  server, `source: "screen"`), so no consumer has a "screen" case. `seq_key` gives each
  reporter its own counter per session: the watcher uses the clock, a script counts 1, 2, 3.
- **The screen is `tmux capture-pane`, never the PTY ring.** The ring is a history of
  repaints; an "esc to cancel" from a turn that ended a minute ago is still in it. So no
  tmux means no screen status, and both modules are `#[cfg(not(windows))]`.

## Where `conduit report` lives

`report.rs` + the `report` subcommand in the POSIX shim. A program in a session says what
it is doing, with no hook installer: wrappers, custom agents, agents with thin hooks.

- **`translate` rewrites a report into the lifecycle event it stands for, in `hooks.rs`,
  before anything reads the event.** `working` → `prompt`, `idle`/`done` → `stop`,
  `blocked` → `notification` (with `--kind permission|question` mapped onto Claude's own
  `notification_type` words), `error` → `stopfailure`. Nothing downstream, Rust or
  frontend, has a "report" case, so a reported status and a hooked one cannot mean
  different things. An unknown state moves nothing.
- **It posts to `/hook`, not a token-gated route.** A report is display data like every
  other hook event, and the provenance gate (`store.has_session`) applies to it unchanged.
- **`SeqGate` drops late reports.** A reporter fires and forgets, so `working` can land
  after the `idle` that followed it. With `--seq`, a report is taken only if its number is
  higher than the last accepted for that session; without one it is always taken. This is
  the principled version of the 3 s done-holdoff, which stays for agents that send no seq.
- **The shim prefers the session's own `CONDUIT_HOOK_PORT`** over the published endpoint
  file (the dev-build-inside-installed-app case, same as the hook relays), does nothing
  without `CONDUIT_SESSION_ID`, and exits 0 whatever happens after argument checking: a
  status report must never break the work it reports.

## Where the mobile bridge lives

`bridge.rs` (WebSocket server + `BridgeController`), `tailscale.rs`, `mobile_devices.rs`,
`pairing.rs`; UI in `MobilePanel.tsx` (Settings -> Mobile) and the `pair-request` prompt.

- **Where it listens is the whole security story.** Loopback always (a loopback peer must
  prove the local token; see "Where the local trust boundary lives") plus the Tailscale IPv4
  ONLY while mobile access
  is on and Tailscale is `Running`. Never `0.0.0.0`/`::`. `plan_listeners` (pure) decides it
  and is re-run every 30 s and on the toggle, so a restart or new address re-binds within a
  tick. Only an address inside the tailnet range (`tailscale::is_tailnet_addr`) is ever
  bound. A Tailscale `Unknown` read keeps the current binding (one CLI timeout is not
  "stopped"); `Stopped`/`NeedsLogin` closes it even if stale addresses are reported.
- **`tailscale.rs` only reads** (`status`/`whois --json`). Never add `up`/`down`/`set`/
  `serve`/`funnel`/`login`; the CLI call has a 3 s deadline.
- **Peers and handshake.** A peer outside loopback and the tailnet ranges is dropped before
  the handshake; an upgrade whose `Origin` is not the bridge itself gets 403 (a web page on
  the Mac must never reach the bridge). `origin_allowed` admits only the listener's own
  origin (the arrival IP -- `127.0.0.1` on loopback -- or this Mac's MagicDNS name on the
  tailnet address, with the bridge port), because iOS's WebSocket ALWAYS sends `Origin:
  http://<dialled host>:<port>` and JS cannot remove it -- a blanket "no Origin" rule
  refused every phone. `localhost` is NOT admitted: any local web page has that origin, and
  the Simulator dials the literal IP. Never compare it to `Host` (DNS rebinding).
  Every peer gets `hello`; a peer must `auth` within 5 s -- a phone with its device token
  (or `pair`/`discover`), a loopback peer with the local token; the WebSocket upgrade itself has ONE 5 s overall deadline
  (a watchdog shuts the socket down, so a byte-dribbling peer cannot hold the thread).
  Pre-auth frames are capped at 4 KiB and the cap is
  lifted on auth. Success is acked with an `authOk` frame; a pair request waiting on the Mac
  sends `pairPending`. Failures answer one generic `unauthorized` (no oracle) and are
  rate-limited 5 per 60 s per IP -- except an `auth` refused by the rate limit or the access
  switch, which is decided BEFORE the token is checked and answers `unavailable`
  (`auth_outcome`), because the phone forgets a Mac on `unauthorized`.
- **`mobile-devices.json`, never `state.json`** (the orphan-sweep rule). It holds the switch,
  the port and SHA-256 token hashes; plaintext is returned once. An unparseable file is moved
  to `.bak.<secs>-<8 hex>` (a uuid fragment, so names never collide) and defaults load; if it cannot be
  read or set aside, defaults stay in memory and EVERY write is refused so the original
  survives. `Device` carries the hash and never leaves Rust; the UI gets `DeviceView`.
- **Pairing** (`pairing.rs`): a QR secret is >= 128-bit, single-use, 5 min, and a new QR
  replaces it; the desktop card calls `pair_cancel(secret)` (clears only a matching, current secret, so another window's newer QR survives) on Cancel, expiry and unmount. A phone
  that found this Mac via another can instead send a `request`. Either way the Mac shows a
  4-digit-code prompt (`pair-request`, mirroring `ask-request`) and the human approves; a
  request waits 120 s, one per peer IP (newer replaces older). Turning access off first drops every authenticated phone
  (`disconnect_all_devices`, `live` lock only, so a slow Tailscale CLI cannot delay it), then calls
  `Pairing::clear`: drops the secret and resolves every waiter `off`, and the waiter
  re-checks the switch before persisting a device. Pair PROMPTS are budgeted 5 per 10 min per
  peer, separate from the auth-failure limit: a hang-up still put a prompt in front of the
  human. `discover` answers only a phone on the same Tailscale user as this Mac.
- **Port range 8455..=8474**, persisted if free. It ends at 8474 because fleet MCP starts at
  8475 (see the root-chat section for the full carve-up of 8423..=8600).
- Secrets rule applies: no token, nonce or QR secret is logged; types holding a plaintext secret or
  token (`ClientMsg`) hand-write `Debug` and print them as `<redacted>`; the rest never derive it.
- **What leaves the Mac is a whitelist.** The `projects` frame is built by `bridge_view.rs`
  (`projects_view`) field by field, never by serializing `Project`/`Session` (those carry
  account ids, paths). Add a field there deliberately, and to the key-list test.
- **Accounts reach the phone as opaque refs, never ids** (`phone_accounts.rs`). The `projects`
  frame carries `accounts` (ref = one-way hash, label, agents, per-agent usage key), each
  session's `accountRef` (its own pin) + `accountLabel` (what it runs on), and each project's
  `defaultAccounts`; `spawn` and `sessionset` take `account` (a ref, `""` = default) and an
  unknown ref is refused, never guessed. **Moving a Claude session between accounts copies its
  conversation's transcript** into the new account's `projects` dir first
  (`move_session_account`, also behind the desktop's `set_session_account`, hence `async`):
  without it the restart finds nothing to `--resume` and starts over. It never overwrites.
- **The phone ships inside the Conduit release** (`.github/workflows/release.yml`): one `v*` tag
  carries the `.dmg`, the `.msi`, `conduit-mobile-<v>-b<build>.apk` and an unsigned
  `conduit-mobile-<v>-unsigned.ipa`. `<build>` is derived from the version (0.51.0 -> 510009),
  so it only goes up; `mobile/src/logic/update.ts` reads it from the APK's name and never offers
  a prerelease. There are no phone-only releases any more (`mobile-b100`/`b101` predate this and
  are still parsed). The APK is signed with the private key from the `MOBILE_*` secrets
  (`mobile/plugins/withReleaseSigning.js`); the template's debug key is public, and in-app
  updates install whatever APK the release carries, so a debug-signed APK fails the job.
- **Private sessions are refused, not just hidden.** `bridge_view::session_is_private`
  (`silo || local_only`) gates every session-scoped message (`session_scope`: attach, input,
  resize, git, kill, interrupt) from ANY peer, loopback included, with `{error: "private
  session"}` -- BEFORE `wake_session`, so not even the PTY is started. The list still names
  them (no preview, activity or question text).
- **Frames carry `sessionId`** (`chat`, `history`, `status`); the phone drops one that is
  not the open chat's and accepts untagged ones from older desktops. A failed or refused
  `attach` clears the old subscription and tail (`clear_attachment`) so the left chat never
  streams into the new one. The tail re-resolves the attached Claude session's transcript at
  most once a second, scanning only when the conversation id moved or none was found
  (`needs_resolve`/`should_switch_tail`), and re-sends `history` on a switch -- that is how a
  `/clear` and a just-spawned chat are followed. Don't move that back to the phone.
  **The tail is a BYTE cursor** (`TailCursor`, `read_new_lines`): one stat per loop pass and
  a read of only the appended bytes, holding a partial last line; a shorter file resets it.
  It used to re-read the whole JSONL every 20 ms pass (54 MB transcripts exist), pinning a
  core per attached phone. `history` frames keep the newest `HISTORY_CAP` (4000 = 2x the
  phone's `FEED_CAP`, so the phone's "earlier messages" divider still appears), and a socket
  skips a `projects` frame identical to the last one it sent (`frame_changed`).
- **Phones can start sessions** (`spawn`, the "+" new chat). The agent is read STRICTLY
  (`AgentId::from_wire`; the lenient deserialize would start Claude under an invented id),
  the name comes from the first message's first line (<= 40 chars, else "Mobile"), and each
  phone gets 10 per hour (`take_spawn_slot`, keyed by device id, or peer IP on loopback).
  The phone offers Claude and Antigravity, the agents whose chat it can show.
- **Questions and permissions are held for whoever can see a card** (`hooks::holder_for`,
  shared by `/ask` and `/permission`): the desktop gate, OR a connected REMOTE phone when
  the session is not private. Loopback (the Simulator) never counts as a phone -- only an
  authenticated tailnet socket is in `live`. An item held only for phones
  (`held_for_phone`) is handed back to the terminal the moment the last phone leaves
  (`last_phone_left`); a remote socket is pinged every 15 s and dropped after 35 s of
  silence (`has_remote_phone` stops counting it at once). **Every bridge write is bounded
  (`WRITE_STALL`, 10 s)**: a frozen phone keeps its socket open at zero window, and an
  unbounded write blocked the loop before the staleness check -- measured, 70 s frozen and
  the question still held. The app's own socket closes when it is backgrounded; on Android
  the bg-watch service's socket (see "Where the phone's background notifications live")
  then takes over and counts as a phone, so questions keep waiting for the phone.
  **Any send that fails with an I/O error ends the connection** (`send_text` /
  `send_failure_is_fatal`): never `let _ = ws.send(..)` and carry on -- on Windows a
  timed-out send leaves the socket indeterminate, and tungstenite would retry the
  half-written frame into a corrupt stream.
- **Raw PTY `output` frames go to LOOPBACK only** (`streams_raw_output`: the matrix sidecar
  and the Simulator). A remote phone renders the transcript and never used them; a TUI
  spinner repaints at ~19 KB/s (~70 MB per working hour of cellular data), and that stream
  is what filled a frozen phone's window. The subscription is still taken (it is how
  `attach` wakes the PTY) and drained.
- **A phone-spawned Claude chat that never starts is reported** (`SpawnWatch`,
  `TRUST_STALL` 20 s): no `sessionstart` hook within 20 s of a spawn means Claude is on its
  "trust this folder?" prompt, which runs before any hook and which only the Mac can answer.
  The spawning socket gets ONE `{type:"error", sessionId, message: TRUST_STALL_MESSAGE}`;
  the phone (`logic/frames.ts trustStallNotice`) shows it as a notice in that chat, and the
  `history` re-sent when Claude does start replaces it. Claude only -- other agents have no
  such prompt and some fire no `sessionstart` at all.
- **Pushes and `by`.** Each socket diffs `Asks::pending()` + `Broker::pending()` every
  250 ms (`push_frames`): `pending` once, then `pendingAdded` / `resolved{by}`, `by` from a
  64-entry ring (`phone|desktop|terminal|timeout|cancelled`; unknown reads `cancelled`).
  `cancelled` = remove silently. `terminal` means a hand-off for an ask ("Moved to the
  terminal") but "Handled in the terminal" for a permission -- the event cannot tell a
  terminal "No" from the last phone leaving. A private item is pushed as exactly
  `{kind,id,sessionId,private}`; privacy is decided once, when the item is first pushed to
  a socket, so a session made private later is not redacted retroactively.
- **Cancellation** (`turn_moved_on`): `stop`/`prompt`/`sessionend` cancel both registries;
  `tooluse` too, EXCEPT a body with a non-empty `agent_id` -- measured (2.1.312): a
  background subagent's PreToolUse/PostToolUse carry `agent_id` + `agent_type`, the main
  thread's never do, so a subagent finishing a tool cannot kill the main turn's question.
  Never `pretool` (it fires for AskUserQuestion itself). A PERMISSION is narrower
  (`permission_moved_on`): a finished tool cancels it only when its `tool_name` is the
  permission's own tool (its PostToolUse after a terminal "Yes"), so a sibling tool in the
  same batch finishing first leaves the card up. Two pending permissions for the same tool
  name in one session can still clear each other; that fails open (Claude's dialog stays).
- **A dead hook is noticed by writing to it** (`hook_wait.rs`): tiny_http exposes no socket,
  so while waiting the handler writes `102 Processing` every 500 ms on
  `request.into_writer()`; a failed write = Esc/"No" in the terminal killed curl ->
  `by: terminal` (measured: Esc -> phone card cleared in 1.15 s; terminal "No" -> 0.7 s).
  After `into_writer`, NEVER call `request.respond` -- write the reply with
  `write_json_response`.
- **PermissionRequest facts** (spike: `docs/superpowers/specs/2026-10-30-permission-request-hook-findings.md`).
  No `tool_use_id`, so permission cards are standalone (keyed `perm-N` + session).
  AskUserQuestion and ExitPlanMode also fire it and are answered `{}` at once. Ceilings
  300 s < curl 330 < hook 340 (a `const` assert). Only `allow`/`deny` replies act; `{}`
  falls through to the TUI dialog, which runs in parallel. A terminal "Yes" leaves the
  hook alive and is invisible until PostToolUse, so "ok" from `approve`/`permission_respond`
  means "reached the hook", never "stopped the tool" -- copy must stay honest ("Denied --
  if you'd already allowed it in the terminal, it keeps running").
- **Desktop side**: `askResolvedPlan` (asks.ts) decides hold/note/toast for `ask-resolved`;
  `askHandoff.ts` remembers this window's own hand-offs; permission cards live in
  `.hold-dock` above AskDock, filtered by `permissionsToShow` (no card over the terminal
  you are watching), listeners registered before the `permission_pending` catch-up, and
  `resolvedPermissions` stops a stale catch-up resurrecting one. **Phone side**:
  `logic/pending.ts` -- the Mac is the truth (a snapshot or `added` replaces a settled
  entry: ids restart per Mac boot), a send that did not go out stays live, and an answer
  the Mac REFUSED (`answerResult ok:false` with no `resolved` naming a winner -- e.g. over
  `MAX_ANSWER_BYTES`) is not a settlement: the card goes back to live with "Couldn't send
  that answer" (`rejected`), and a later `resolved` still settles it honestly.
- **The phone app is `mobile/`** (Expo SDK 56 dev build; run/pairing steps in
  `mobile/README.md`). Pure logic lives in `mobile/src/logic` + `src/bridge` with jest tests;
  `LiveProvider` owns the one socket. Messages go through the outbox (see "Where phone messages
  live"); `promptInput`, the bracketed paste a phone types itself, is only for a computer too old
  to take them and for slash commands from the session sheet. To drive it end to end, run the desktop as
  `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev CONDUIT_BRIDGE_TRUST_LOOPBACK=1 pnpm tauri dev`
  and pick ITS port in the Simulator's loopback scan. Without that variable (and in every
  release build, whatever the environment) loopback wants the local token, which the
  Simulator cannot read; such a Conduit says `loopbackAuth` in its `hello` and the scan
  leaves it out -- so the installed Conduit no longer shows up there.
  A dev build launched from a terminal inside the installed Conduit inherits that app's
  `CONDUIT_HOOK_*` env; `build_script` now exports `CONDUIT_HOOK_ENDPOINT` so its sessions'
  hooks still reach the dev build, not the installed one.
- **A phone send answers whether it went out, and the screen must act on it.**
  `BridgeClient.send` is false unless the socket is open; `prompt`, `interrupt`, `spawn` and
  `wake` in `LiveProvider` pass that on. Never write a local result ("Interrupted by you"),
  clear a draft or close a sheet for a frame that was not sent; a row that sends is off with
  the reason while not connected (`logic/sessionSheet.ts controlRow`). Polls (`list`,
  `ports`) and frames re-sent on every connect (`attach`, the root chat open) may ignore it.
- **Opening a chat is `attach` with `read: true`** and starts nothing: the history comes at once
  and the stream is picked up when a process appears (`STREAM_CHECK`). **The session sheet's Start
  is `attach` without it** (`attach_plan`): for a paired phone the chat is read meanwhile
  (`WakeAndRead`); only a helper on this computer waits up to 5 s for the process, on its own
  socket's loop. Restart is `sessionaction stop`, then `attach` once the list shows it
  stopped (`lifecycleStep`). There is no phone `start` or `restart` frame. Delete is
  `sessionaction delete`.
- **A sudo request is on the phone's screen only while connected** (`logic/sudo.ts
  sudoOnScreen`): the list is cleared when the socket leaves ready and the next
  `sudoPending` snapshot restores it. Android back and "Not now" set a request aside;
  neither may ever send Deny.
- **The phone app runs on Android too.** Icons go through `androidSymbols.ts` (SF Symbol ->
  Material Symbol); its keys are the only type `Icon`/`GlassCircle`/`SheetRow` accept, so an
  icon with no Android equivalent fails `tsc` instead of rendering blank. The chat applies
  the keyboard height BY HAND on Android (edge-to-edge: the window no longer resizes, and
  RN reports the IME inset minus the nav bar, so add the bottom safe-area inset). Copy says
  "your computer", never "your Mac" -- the desktop runs on Windows and Linux too.
- **Uploads** (`uploads.rs`, `upload` -> `uploadResult`): the file is written into the
  SESSION's own directory under `.conduit-uploads/` (self-ignoring `.gitignore`, pruned
  after 7 days) because inside it the agent reads with no permission prompt; the phone then
  sends `@.conduit-uploads/<file>`, which Claude resolves as an attachment. The stored name
  is built by Conduit, never joined from the phone's string. Session-scoped, so a private
  session is refused by the same gate as `input`.
- **Session actions** (`sessionaction` stop|delete -> `mobile-session-action` event): the
  desktop's MAIN window runs its own `stopSession`/`removeSession`, so a phone action and a
  sidebar click end in the same state, and a broadcast never runs a delete twice. A phone
  delete keeps the worktree -- the desktop asks before removing one; a remote tap cannot.

### The bridge protocol is frozen against installed phones

`bridge_protocol.rs` (tests only) + `bridge_protocol_released.json`. A phone updates on its
own schedule, so the desktop must keep parsing every frame a released phone sends and keep
sending every frame type it reads.

- **ADD, never edit.** `clientFrames` records example frames with the value each must
  still parse to (`Debug` text, secrets redacted). A new message or field gets NEW entries
  with `"parsed": ""`, filled by `CONDUIT_BLESS_BRIDGE_PROTOCOL=1 cargo test
  bridge_protocol`, which never rewrites an entry that already has a value.
- **It records values, not just "it parsed"**, because the silent break is a renamed
  OPTIONAL field: serde reads it as the default and the phone's setting is ignored.
- **`wire_type` has no wildcard arm.** A new `ClientMsg` variant fails to compile there,
  and `the_type_list_matches_the_enum` then demands a frozen frame for it.
- `serverFrameTypes` is checked by scanning `src/*.rs` for `"type": "<word>"` literals,
  since server frames are built with `json!` where they are sent. A frame type built any
  other way would not be seen; keep building them as literals.

## Where the phone's files, Antigravity chats and general chat live

Design: `docs/superpowers/specs/2026-10-31-phone-sessions-files-general-chat-design.md`.

- **Files** (`phone_fs.rs`, `fs*` messages): session-scoped, so `session_scope` is the
  privacy gate -- a new fs message must be added there (a test pins it). A phone path is
  validated per segment and WALKED with `symlink_metadata`; never join it onto the root as a
  string, and never follow a link. Secrets read only with `confirm` and are never written.
  A save carries the stat the phone read; a mismatch is `conflict`, never an overwrite.
  Hidden names (`.git`, `.conduit-uploads`, `.claude/worktrees` at any depth) are compared
  case-INSENSITIVELY -- NTFS and APFS resolve `.GIT` to `.git` -- and on Windows a segment
  with `~<digit>` (an 8.3 short name) is refused. `.claude/worktrees` is hidden because a
  session with no worktree is rooted at the project root, which CONTAINS every other
  session's worktree, private ones included; a worktree session's own root is its worktree.
- **Antigravity chat** (`agy_transcript.rs`): each step is rewritten as a Claude JSONL line
  and parsed by `transcript::parse_line`, so phone and desktop renderers need no agy case.
  Never open agy's db plainly read-only when there is no `-wal`: that CREATES sidecar files
  next to agy's (`immutable=1` then). The protobuf field numbers are internal to agy and
  pinned in the findings doc; an agy update can move them.
- **agy permission prompts** (`agy_prompts.rs`): agy fires no permission hook, but holds a
  tool step at `steps.status = 9` while its menu is up. A watcher registers those in the SAME
  `Broker` as Claude's `/permission` (gated by `hooks::card_holder`), so no surface needs an
  agy case. Answers are KEYSTROKES, measured: Allow = `1`, Deny = Esc. Never send a digit for
  "No" -- option counts differ per tool and a digit can land on "Yes, always". The step is
  re-read before sending; a step that leaves 9 by itself was answered in the TUI (`by:
  terminal`). **Only the OLDEST waiting step gets a card, and a waiter presses only while its
  step is still the oldest** (`is_oldest_waiting`): the keys go to whichever menu is on
  screen, so a card for a later step would answer an earlier command. A step is settled only
  when a key was sent (or it timed out / was cancelled); a hand-back to the terminal with no
  key leaves it eligible to be raised again (`outcome_for`). **Auto-approve** (`Session.auto_approve`, agy only) presses Allow itself, ONE
  step per tick: parallel calls show their menus one after another, and a key sent before the
  next menu draws lands in agy's input box as text. agy's own `--mode auto` still prompts
  for every command (measured), which is why Conduit answers instead. Measuring agy from a Claude session needs the REAL `HOME`/`USERPROFILE`: a
  redirected home shows agy's first-run onboarding (ToS with data sharing pre-ticked).
- **The project list is pushed**: `Store::save_generation` moves on every persisted write
  and the bridge re-sends `projects` (step 2d). Don't add a second builder for that frame.
- **General chat = root chat.** `root_chat::send_turn` runs a turn for the desktop command
  and the bridge alike; `RootChatState::subscribe` is how a socket follows turns.
  `RootChat.scope` filters the charter roster and every root-MCP tool through
  `store.projects_for_chat`. File reads are narrowed by DENY rules on out-of-scope project
  paths -- an allow list cannot narrow Read/Glob/Grep (measured). `RootChat.phone` is sticky
  and makes `chat_may_peek` refuse private sessions regardless of private mode. A siloed
  session is never readable by any root chat, private mode or not (`peek_allowed` goes
  through `store::may_read_session`).
  **`RootChat.peeked_private` is the other half**: a desktop chat MAY peek a local-only session,
  and once it has (`session_peek` on a silo/local-only session, reading a marked chat, or a
  fork seeded from one) it is marked for good and a REMOTE peer never sees it -- not listed
  in `rootchats`, refused for history/send/settings, its live events dropped. Loopback is
  unchanged. Without it every desktop chat's transcript was a way round `session_is_private`.
- **Every root chat, scoped or not, also carries `root_chat::private_read_denies`**:
  private (`silo || local_only`) session worktrees, `<cfg>/{projects,file-history,todos}/**`
  and `Read(<cfg>/history.jsonl)` for every Claude config root (ambient, `~/.claude`, each
  account), and each agy home's `.gemini/antigravity-cli/conversations`. Without them Read/
  Glob/Grep (allowed with no path limit) read private work straight from disk, bypassing both
  `chat_may_peek` and `peeked_private`. It never denies a config root itself (skills live
  there) or a path that contains an in-scope project. A private session with NO worktree runs
  in the shared project root and cannot be denied without breaking the project.
- **A chat's `--mcp-config` file is per TURN** (`rootchat-mcp-<chat>-<uuid>.json`) and is
  deleted when the child exits, with the chat, and at startup: it carries the user's MCP
  env/headers. stderr is drained on its own thread from spawn -- read after stdout's EOF, a
  chatty child filled the pipe and the turn hung.
- **The charter's `TOOL_POLICY` must match `build_command`'s allow list** (a test pins both).
  `-p` refuses an unallowed call before it runs, and a model never told it had no shell kept
  trying `Bash` with `$var`, PowerShell and `pwsh -File` (measured: every one a refusal). Do
  not "fix" that by widening the allow list -- `fd -x`, `rg --pre`, `git -c` are exec vectors.
- **Chat options** (`root_chat_options.rs`): `RootChat.agent/model/effort/research/mcps`.
  User MCP servers are read from the chat profile's `.claude.json` (`claude_profile_paths`
  mirrors the spawn redirect), merged into the ONE `--mcp-config` file (written 0600 where the
  OS allows; Conduit's `conduit-root` entry always wins its name) and each added to
  `--allowedTools` as `mcp__<name>` -- under `-p` an unallowed MCP tool is denied. The phone
  only ever gets server NAMES, never definitions (env/headers carry secrets).
- **Antigravity chats** (`root_chat_agy.rs`; findings in
  `docs/superpowers/specs/2026-11-01-agy-print-mode-findings.md`). The prompt goes on STDIN as
  one `--input-format stream-json` line, never the command line (`-p` takes the prompt as its
  own value). The conversation id comes from the stream's `init` line. The charter is an
  `AGENTS.md` in the chat's scratch dir (its cwd) -- agy has no system-prompt flag. Print mode
  auto-denies unallowed tools without hanging, BUT the user's own `permissions.allow` still
  applies, so `--settings` DENIES `command(*)`, `write_file(*)`, `execute_url(*)`, `mcp(*)` and
  `read_file(<out-of-scope project>)`; `--add-dir` does not scope reads. Never emit an empty
  `read_file()` rule: it denies the cwd.

## Where the phone's background notifications live

Android only: `mobile/modules/bg-watch` is a foreground service that keeps ONE authenticated
socket (`Link.kt`, `auth` + `list` + `rootchats`) while the app is in the background, and posts
system notifications. iOS has in-app banners only.

- **`WatchRules.kt` is a line-for-line port of `mobile/src/logic/watch.ts`** (and the bits of
  `banner.ts` it uses). jest (`watch.test.ts`) and JUnit (`WatchRulesTest.kt`) mirror each other
  case for case; change one side, change both tests. The TS state machine runs only in tests --
  the Kotlin is what ships -- which is why the JUnit suite exists.
- **The computer decides when a turn is finished** (`turn_end.rs`, the session field `ended`:
  null | `done` | `background`), because it is awake, knows what is still running
  (`busy_among`, shared with idle auto-stop) and its frame is what wakes the phone. Quiet for
  `SETTLE_MS` (20 s), nothing held, nothing it started still running; after `BACKGROUND_MS`
  (2 min) it is told anyway as `background`, or a dev server left running would hide it for
  ever. The look runs on its own thread, every 5 s, only while a socket has asked for the list
  and only about undecided quiet turns; a changed answer re-sends the list. A private session
  never says `background`.
- **"Finished" settles on the phone only for an older computer** (a frame with no `ended`; absent
  and null are different). A running -> done/idle flip then only starts `FINISH_SETTLE_MS`
  (20 s); it becomes a notification if the session stays quiet, and
  running/needs/failed/stopped or a held item cancels it. A turn flips many times: the 3 s done-holdoff, an agy permission menu (agy's
  `agent_state` reads as `idle`, not `needsInput`), a compaction, a background-task wake. Posting
  on the first flip notified once per tool step. In-app banners use the same rule.
- **Failed** comes from Claude's `StopFailure` hook (verb `stopfailure`): `fleet.rs` sets `done`
  plus `failed` (a short sanitized kind, `rate_limit` etc.; a private session gets just "error")
  and the next turn clears it. agy has no failure signal and a crashed agent process has none
  either -- don't invent one.
- **Stopped** and **computer unreachable** (10 min, shown only while a VPN is up, so turning
  Tailscale off on purpose never triggers it) are off by default and post on `agent_status`.
- **A channel's importance, sound and vibration are fixed at creation**, so changing any of them
  needs a NEW id with the old one in `AlertChannels.RETIRED`. Vibration must be asked for:
  Android's default for a channel is none, which is why alerts used to be still.
- **Alerts in a burst are turned down by Android, not by Conduit** ("Notification cooldown", 15
  and later: 30% within a minute, muted within 10 s after that, and everything for two minutes
  after a boot). Only posts that sounded count; the silent group summary does not (measured).
  Its state outlives an uninstall, so a test must start from a settled phone.
- **A held item the app had already shown is posted `quiet`** (listed, no sound), not skipped.
- `alertHealth()` reads what the system will really do (muted channel, silent mode, Do Not
  Disturb); `logic/alertHealth.ts` words it for Settings. Notifications group per computer with a
  silent summary; lock-screen versions are content-free; private sessions use fixed wording.
- **The watcher counts as a phone** (it is in `live`), so questions keep waiting for the phone
  while it runs. Its ongoing notification's Stop pauses it (in memory) until a Notify switch changes, the user resumes it in Settings, or the app restarts.
- **Opening a chat from a notification carries a per-process nonce** (`EXTRA_NONCE`): the
  launcher activity is exported, and without it any app could open Conduit on a session of its
  choosing with a spoofed header.

## Where phone messages live

A message from the phone is written down on both sides before either says it has it, carries an
id the phone made, and is handed to the agent by one worker thread. Computer: `phone_inbox.rs`
(what is remembered, `<dataDir>/phone-inbox.json`), `phone_delivery.rs` (who is typed into and
when, pure rules plus the worker), `phone_world.rs` (its view of the real Conduit),
`src/phoneDeliver.ts` (the window's half: starting a session). Phone: `logic/outbox.ts`,
`outboxSync.ts`, `outboxStore.ts`, `bridge/OutboxProvider.tsx`, `components/MessageState.tsx`.

- **An id is delivered once.** A frame whose id is known is answered with its state and does
  nothing else; ids are kept 30 days. On every connection the phone asks first (`messagesknown`)
  and sends only what comes back `unknown`. An `unknown` for a message the computer had already
  acknowledged is shown as unsure, never sent again by itself.
- **Nothing that may have been typed is typed again.** `Typing` is saved before the first byte. An
  entry found in `Typing` at start is Unsure, and only the person can send it again.
- **`With` needs proof**: the agent's own record holds the words (`found`, matched on the text and
  the computer's `typedAt`, each record used once). A message sent while Claude is busy is
  recorded ONLY as an `attachment` of type `queued_command`; `transcript.rs` reads both, and each
  user bubble carries its record's id (`rec`), which is how the phone puts a message in its own
  place without ever comparing its clock with the computer's.
- **The Enter is separate when files or a slash command are in the text**, and is not sent if the
  agent left in between (`World::pane`): at a shell prompt it would run the text. "Not known"
  (tmux did not answer) is not "gone": nothing is typed and nothing is restarted on it.
- **Settled is settled** (`Entry::enter`): his "It's fine" or "Send again" and the worker can
  answer the same message at once, so his goes through `decide` (only from Unsure) and the
  worker's through `set_from` (only from the state it saw).
- **An agent that left is replaced, its shells are not.** A session reported ended with a program
  still in its pane is `busy` and waits (an agent that runs `claude -p` as a tool reports an end
  too). A restart for a message stops the session with `keep_shells`, so a dev server beside it
  goes on. `MAX_STARTS` starts that never took the message make it Failed, never a loop.
- **One phone's unsure message holds another phone's back**, and says so (`other`); a phone that is
  unpaired takes its open messages with it, or they would hold the others for ever.
- **The window never types a phone's message** (`sendToSession`'s `neverType`): only a start may
  carry it. A start that failed takes the prompt back out, or the session starter's own retry
  would deliver what the phone was told was not sent.
- **A lone word is not a prompt to a CLI**: `claude 'mcp'` runs its subcommand, `update` updates it.
  `first_prompt` puts a space before one, as before a dash.
- **Nothing is typed before the terminal can take it** (`PtyManager::listening`): until tmux's
  client has put the terminal in raw mode an Enter arrives as a new line (measured, tmux 3.6), and
  the text joins the next message. `write_machine` waits for it, so `fleet_send` does too.
- **Rust starts no session.** It asks the main window (`phone-deliver`), and only once that window
  has said it listens with its sessions loaded (`phone_deliver_ready`): a phone reconnects sooner
  than a window draws, and an event nobody hears is gone.
- **A start command gives its first message once** (`pty::prompt_once`). The `||` retry is for a
  start that was refused; after a kill (status over 128) or a run of 30 s it brings the agent back
  without the message. POSIX only: Windows still repeats it.
- **The conversation can change under a message** (`/clear`, a crash). `phone_world::follow` drops
  the old file at once, even before the new one exists.
- **A private session is refused before anything is stored**, and one made private later loses its
  waiting messages on both sides. No message text goes to a log: `ClientMsg::Message` prints it as
  `<redacted>`, and the inbox drops the text once a message is settled.
- **A session started with no first message is not a message** (`type_it`, `answered`,
  `mergeOutbox`): it is `with` once the session runs, never typed (a bare Enter could answer a
  menu) and never drawn as a bubble unless the start went wrong.
- **Every message that needs him is drawn somewhere.** In its chat; above the list when it is a new
  session still to start; and, when its chat was deleted or turned private, in the same place with
  Copy and Delete (`withoutAPlace`, `MessagesWithNoChat`). "Send again" and Edit go to the session
  a new one became (`targetNow`), never to a second one. An action that cannot be done says why.
- **`mobile/scripts/delivery-check.mjs` is the proof** (Linux; see `mobile/README.md`): a real
  Conduit, a stand-in agent, a link cut at every step. Run it after any change here. It found seven
  faults the unit tests could not see. When it is changed, break something on purpose (send a
  message again under a new id) and see it fail.

## Where the phone's offline copy lives

`mobile/src/logic/offlineCache.ts` (pure rules), `offlineStore.ts` (debounced writer, takes the
file system as a parameter so jest runs it), `data/offlineFs.ts` (expo-file-system backend):
`conduit-offline/<computer>/` (Android: the document dir, kept out of Google backup only because expo-secure-store's backup rules include just sharedprefs; iOS: the CACHE dir, because Documents goes to iCloud and expo-file-system cannot exclude it) holds the projects list, root chats and per-chat feeds as versioned
JSON. Bounded (500 items and 1 MB per chat, 50 chats, 12 MB per computer, LRU), written at most
every 2.5-15 s and on background/disconnect, never per frame. **The computer's `history` always
replaces the saved copy**; saved data is shown only until live data arrives. Private sessions are
never written (and are deleted when a session turns private or a refusal names it); forgetting or
being revoked by a computer deletes its folder. Large inline images are stored as placeholders.
`logic/catchUp.ts` diffs the saved list against the first fresh one after a gap of 3+ minutes for
the "Since 2:05 PM: ..." line.

## Where port mirroring lives

A paired phone opens this computer's local web apps at the SAME `http://localhost:<port>`
(`local_ports.rs` finds them, `port_tunnel.rs` moves the bytes, `bridge.rs` `tunnel`/`ports`;
phone: `mobile/modules/port-mirror`, an Android foreground service). Same host and port is
the point -- a frontend calling `localhost:8000`, Vite's host check and the secure-context
rule all keep working, which browsing to the computer's tailnet name breaks.

- **The scan IS the tunnel's allowlist.** A tunnel reaches only a port the scan found, on the
  loopback address it was found on -- never a host or another address. Excluded: Conduit's
  own pid and `CONDUIT_RESERVED`, Windows pid 0/4, the OS's ephemeral range (IPC servers
  with their own tokens), `DEBUGGER_PORTS` and `CONTROL_PORTS` (Docker 2375/2376, Ollama
  11434): while mirroring, ANY app or web page on the phone can reach a mirrored port, with
  no token, and it arrives on this computer from loopback. Kept only if it answers a
  `HEAD /` with an `HTTP/` status line, AND `classify()` passes: a `GET /json/version` reply
  with `webSocketDebuggerUrl`/`Protocol-Version` (a debugger on any port) or Docker headers
  on either reply drops it. A web port is cached per (port, pid) for the process's life;
  "not a web port" is re-probed after 30 s (a dev server compiling its first page misses the
  400 ms probe). Scans are single-flight, and `target_for` never trusts a scan older than
  `SCAN_EVERY`. On Windows `tasklist` (~0.7 s) runs only for pids not seen before.
- netstat rows are matched by foreign port `:0`, never by `LISTENING` (Windows localizes it).
- **A tunnel is not a phone.** It never registers in `live` (it would hold questions for a
  phone nobody is looking at); it registers in `tunnels`, which revoke, access-off and
  mirroring-off stop. A remote CONTROL socket may not become a tunnel.
- `mirrorOff` in `mobile-devices.json` is inverted on purpose: absent reads as "on".
- The tunnel's read wait adapts (10 ms for 1 s after traffic, then 50, then 200 ms): a fixed
  10 ms poll woke every idle browser keep-alive tunnel 100 times a second.
- Design: `docs/superpowers/specs/2026-10-31-port-mirroring-design.md`.

## Where the telemetry preview lives

`telemetry.rs` (`telemetry_preview`, `telemetry_forget`) + `TelemetryPreview.tsx` under
Settings → Privacy. The page shows the request itself, not a description of it.

- **The preview is built by `build_payload`**, the function that builds the real request,
  so the page cannot list fewer fields than are sent. A test pins the key counts.
- **`not_sending_reason` takes the same four inputs as `should_send_policy`** and a test
  walks all sixteen combinations: the page saying "sending" while the gate is shut (or the
  reverse) is worse than no page. The user's own choice is named first.
- **Looking never creates the id.** The preview reads `telemetry_client_id` if it exists
  and shows a placeholder otherwise; only a real send creates it.
- **Opting out deletes the id** (`store.setTelemetryOptOut` → `telemetry_forget`).
- `DO_NOT_TRACK` (anything but empty, `0`, `false`) joins `CONDUIT_DISABLE_TELEMETRY`.
- The opt-out itself still lives in the frontend (`useTelemetry` stops pinging); Rust's
  `is_opted_out()` is the old belt-and-braces stub and the preview is told the choice.

## Where diagnostics live

Local only -- `diag.rs` shares nothing with the opt-out PostHog ping in `telemetry.rs`, and
nothing it records leaves the machine. Rust logs through `diag::error/warn/info(source,
msg)` (`warn_once(key, ..)` inside poll loops), never a bare `eprintln!` on an error path:
lines go to `data_dir()/logs/conduit.log` (2 MB x 3 files, UTC timestamps) and to stderr.
The file is opened only by `diag::init()`, which only `run()` calls, so tests never write
the real data dir. `init` also chains a panic hook (thread, location, backtrace; `try_lock`
so a panic under the log lock cannot deadlock) and an hourly stats line; the same line is
written at `RunEvent::Exit` and in `prepare_for_update`, because the Windows updater exits
with no Exit event. Counters (`diag::bump(Counter::..)`) are per-run, in memory. `redact` is
a SECOND line of defence, not a licence: never pass a token, QR secret, nonce, prompt/chat
text, MCP env or file contents (root chat logs the exit status, never the stderr tail). The
frontend forwards through `src/reportError.ts` -> `log_frontend_error` (capped, 20/min,
deduped for 5 s in TS). `ErrorBoundary` panels remount their children on "Reload panel",
which would drop and re-attach every terminal under one, so a boundary must NEVER wrap
`.term-stack` or `RightColumn`: only overlays and conditionally mounted views. `PageSwitch`
wraps every page except the two that hold terminals (workspace and canvas) for the same
reason. UI: Settings -> About -> Diagnostics (`diagnostics` command; its `report` is
pre-redacted). The phone keeps its own local log (see `mobile/README.md`); the two never
exchange logs.

## Where toasts with a button live

`Toast.action` (`{ label, run }`, third argument of `pushToast`), drawn by `Toasts.tsx`.
A toast with one stays 9 s, not 4 (`src/toastLife.ts`). `run` is called after the toast is
dismissed and is not caught: keep it to a navigation or a store call. One action only; a
toast is not a dialog.

## Where failure wording lives

`src/plainError.ts` (pure, tested) words a failure; `src/tell.ts` performs it (toast +
local log). A failed click is told IN THE WINDOW.

- **Never `notify_user` for an error.** It is an operating-system notification posted
  outside the window (`osascript` on macOS), dropped unseen when notifications are off or a
  Focus mode is on. It is for "an agent finished" (`App.tsx`) and for plugins. A failure is
  `tellError` / `tellCouldNot` (a toast), or an inline line built with `explain`.
- **The system's text is never shown.** `plainReason` knows the ordinary causes (name
  taken, not allowed, gone, disk full, in use) and says each in words; `sayFailure` keeps a
  sentence Rust wrote for a person and replaces anything that `looksTechnical` (an error
  number, a parser position, a type path) with "Could not <what>. Try again; the reason is
  in Settings, About, Diagnostics." That last sentence is only true if the raw reason was
  logged: `tell.ts`'s helpers call `reportError`; a caller using `plainError.ts` directly
  (the store, which `tell.ts` imports and so cannot import back) must call it too.
- **Two places keep the raw text on purpose**: importing an orchestration policy and a
  search's regular expression, where the parser's position is the answer the person needs.
- **A link's address is never printed whole** (`hostOf`): it can carry a sign-in code.
- **Clipboard writes go through Rust** (`copyText` -> `clipboard_write_text`). WebKit
  refuses `navigator.clipboard` once the click's gesture is over, which a menu item that
  closes its menu first, or anything after an `await`, already is.
- **An inline name row closes only on success** (`FileTree.tsx` `InlineRow`: `onCommit`
  resolves false on a refusal and the row keeps the typed name).

## Where file links and viewers live

Clicking/tapping a file an agent names, formatted Markdown, and the image/diagram viewers,
on the desktop and the phone. Design: `docs/superpowers/specs/2026-12-06-file-links-and-viewers-design.md`.

- **Finding paths in text is one module, twice**: `src/fileLinks.ts` and its line-for-line twin
  `mobile/src/logic/fileLinks.ts` (Metro cannot bundle outside `mobile/`); the vitest and jest
  cases mirror each other. A span is only a CANDIDATE -- nothing stats it up front; a click
  resolves it and a miss says "not found".
- **Resolving is Rust's**: `fsops::resolve_terminal_path` falls back to `find_by_suffix` (bounded
  walk, shallowest match, skips dot-dirs/`node_modules`/`target`, refused from `~` or `/`). The
  phone's `fsresolve` (`phone_fs::locate`) maps an agent's absolute/relative/loose path to the
  phone's relative path and then checks it with `resolve` -- the walker only suggests. It is
  session-scoped (`session_scope`), frozen in `bridge_protocol_released.json`; an older desktop
  ignores it and the phone falls back to plain relative paths after 6 s.
- **Desktop rendering**: `richContent.ts` (linkify, `data-local-src` images, mermaid, one click
  handler) serves `MarkdownPreview` and `SessionChat`. Every anchor click is intercepted --
  an `<a href>` that reaches the webview navigates the whole app away. `markdown.ts`'s
  sanitizer parks a relative image in `data-local-src`; only `loadLocalImages` reads it, and
  only image extensions. `mermaidRender.ts` is a lazy chunk with `securityLevel: "strict"` and
  `htmlLabels: false`: WebKit taints a canvas that drew a `foreignObject`, so PNG export would
  fail on macOS and Linux with HTML labels. `Lightbox.tsx` saves through the dialog plugin's
  `save()` + `write_file_base64`.
- **A remote image waits for a click** (`src/remoteImage.ts`, pure, tested). "Remote" is
  decided by exclusion after control characters and spaces are dropped, as the browser drops
  them (`isRemoteImageSrc`: any scheme but `data:`/`blob:`, or `//`); a test on the raw text
  let `ht<TAB>tps:` load on draw. A Mermaid diagram with an image node (`A@{ img: ... }`)
  naming another site is not drawn (`mermaidGuard.ts`): Mermaid fetches it while rendering,
  whatever `securityLevel` says. Both sanitisers
  (`markdown.ts` and the hired agents' own copy, `src/agents/lib/markdown.ts`) park an
  `http(s)` `src`, in any letter case, in `data-remote-src` with the class `remote-image`,
  AFTER the allow-list pass so neither is filtered away; the `alt` names the host and the
  original `alt` waits in `title`. Raw HTML `<img>` goes through the same pass as markdown
  images. `handleRichClick` and `NoteReader`'s click handler call `revealClicked` FIRST, so
  a parked image inside a link loads instead of following the link. Opening a note must
  never contact a server the note chose: its address can carry what the note says.
  `src/agents/lib/remoteImage.ts` is a copy (`src/agents` imports nothing of Conduit's);
  those screens hide every image (`.prose img`), so there is no click to load one there,
  but the sanitiser still parks it because a hidden `<img>` is still fetched. Live
  Preview draws only images that resolve in the vault (`preview.ts`), and a test says so.
- **Phone documents are a WebView** (`DocView.tsx`, page from `logic/docHtml.ts`): markdown-it
  with `html: false`, CSP `default-src 'none'` (no network, `data:` images only), no navigation
  (`onShouldStartLoadWithRequest`), no file access. Remote images are never fetched. The page
  posts taps; RN decides. Mermaid is `mobile/assets/vendor/mermaid.min.js.txt`, copied from
  node_modules by `metro.config.js` on every bundle (gitignored) and inlined only for a
  document with a mermaid fence.
- **Saving pictures asks for no photo permission on either OS.** `expo-media-library` was
  rejected: its Android plugin adds storage/photo-read permissions `app.json` blocks. iOS saves
  via the share sheet's "Save Image" (needs `NSPhotoLibraryAddUsageDescription`), Android via
  the SAF folder picker (`saveFolder.ts`) or Share.
- `ZoomableImage` drives RN `Animated` from gesture-handler with `runOnJS(true)`: there is no
  reanimated in this app. Its arithmetic is `logic/zoom.ts`.

## Where the IDE integration lives

Conduit announces itself to the `claude` CLI as an IDE (the VS Code/JetBrains protocol):
`src-tauri/src/ide_host.rs` (lock files, per-session WS/MCP servers, the tool surface),
spawn/teardown wiring in `pty.rs`/`lib.rs`, `src/ideBridge.ts` (pure context/queue
helpers), `DiffReviewOverlay.tsx`, and the context push in `CodeEditorPane.tsx`. The
protocol is UNDOCUMENTED and was pinned empirically against claude 2.1.267 — the spec's
"Empirical findings" section is the authority, not intuition or claudecode.nvim's docs.

- **One server per SESSION, and the port is the identity.** The wire carries no client
  identity, and under tmux Conduit is never the claude process's ancestor, so pid
  forensics are impossible. Each Claude session gets its own listener (ephemeral port),
  lock file, and auth token; a connection on that port IS that session. Don't "optimize"
  this into one shared server — that reintroduces the unanswerable "whose openDiff is
  this" question. Cost is a couple of threads and KBs per session.
- **`openDiff` accept is a TWO-item reply**: `[{text:"FILE_SAVED"},{text:<final
  contents>}]`. A single-item `FILE_SAVED` is *silently ignored* (the binary checks
  `e[1].text` is a string) and the terminal prompt just stays up — we watched it happen.
  **claude writes the file itself** from the returned contents; Conduit must never write
  it. Reject is single-item `DIFF_REJECTED`. The second item is how user edits made in
  the diff view reach the file.
- **The IDE env rides `build_script`'s export line, never `cmd.env`** (POSIX). The tmux
  server keeps its own environment for every session after the one that started it, so
  `cmd.env` reaches only the tmux client. Windows has no tmux and uses `cmd.env`
  natively. `CLAUDE_CODE_SSE_PORT` is the auto-connect trigger in 2.1.267
  (`ENABLE_IDE_INTEGRATION` is dead there; still set for older CLIs).
- **`close_tab` must prune the pending diff without a verdict.** When the user answers
  the TERMINAL prompt instead of the overlay, claude resolves its side and closes the
  tab; the parked entry would otherwise wait forever for a click nobody will make.
- **The token is never persisted or logged** (Secrets rule): fresh per start via
  `uuid` v4 (CSPRNG on every platform — an early draft read /dev/urandom, which
  silently degrades to guessable on Windows). Only `Session.ide_port` persists, so a
  warm re-attach re-binds the SAME port and a still-running claude's env stays valid;
  claude re-reads the token from the rewritten lock file.
- **Retire keeps the listener; only destroy stops it** (`tear_down` gates on
  `keeps_snapshot()`, same asymmetry as the scrollback snapshot). `kill_all` removes
  lock files on quit; the startup sweep removes Conduit-named locks whose port no longer
  answers — never other IDEs' locks.
- **The lock dir follows the account redirect** (`ide_host::lock_dir` mirrors
  `agent::claude_profile_env`): an account-pinned session's claude reads
  `<profile>/.claude/ide`, not the real `~/.claude/ide` — writing to the wrong one
  announces to a claude that can never see it.
- **External `/ide` discovery is best-effort by design**: for a lock whose port doesn't
  match `CLAUDE_CODE_SSE_PORT`, claude validates the lock pid against its ancestors or a
  hardcoded known-IDE `ps` grep that Conduit will never match. Conduit-spawned sessions
  bypass that via the env port match; don't chase external-discovery bugs.
- Design: `docs/superpowers/specs/2026-09-23-ide-integration-design.md`.
- **What claude 2.1.312 actually USES** (audited from the binary, then live): `openDiff`,
  `close_tab`/`closeAllDiffTabs`, `openFile`, `getDiagnostics`, `selection_changed`,
  `at_mentioned`. Only `mcp__ide__getDiagnostics`/`executeCode` reach the MODEL; the other
  read tools are served for older CLIs and never called -- don't invest in them.
- **Never reply `TAB_CLOSED` to an `openDiff` to "hand it back".** claude reads it as
  "closed with the proposed contents" and ACCEPTS the edit. "Answer in terminal" sends
  NOTHING: the terminal prompt runs in parallel and its answer makes claude `close_tab`.
  Keep with every change reverted is a reject (zero edits) -- the button says so.
- **Diagnostics come from a checker cache, never Monaco** (`ide_diagnostics.rs`; Monaco has
  no language service). One cache per session dir, filled by the project's own
  `tsc --noEmit --incremental` (opt-in `cargo check`, which takes the agent's target-dir
  lock). claude's baseline (`{uri}`, 500 ms budget) is the "edit imminent" signal that
  schedules a run (`EDIT_SETTLE` 300 ms); its workspace fetch (`{}`, 2 s) waits up to
  `WORKSPACE_WAIT` 1.8 s. A file whose baseline was taken COLD is withheld from workspace
  replies -- against an empty baseline every pre-existing error reads as new. Monaco
  markers are drawn FROM the cache (`useIdeBridge.ts`) and must never be pushed back up.
- **`selection_changed` goes to ONE session** (`route_selection`, pure): claude keeps the
  last one for the life of the connection and attaches it to every prompt. A clear is
  `{text: "", selection: {start,end}}` with NO `filePath` (zod rejects null) -- verified
  live. Target = `ideTargetSession(layout)`, the same rule as "Send selection to Claude".
- **Parked diffs die with their connection**: diff ids restart at `d0` per connection, so
  a survivor collided with the next one (answered with a dead rpc id, or deduped away in
  the frontend). `hiddenDiffs` is pruned on every queue change for the same reason.
- **`claude -p` never connects to an IDE.** An end-to-end check of this protocol must drive
  an INTERACTIVE claude (tmux), and must pass `CLAUDE_CONFIG_DIR` explicitly -- a tmux
  server keeps its own environment.
- **Review last turn** (`turn_review.rs`, `TurnReviewOverlay.tsx`) rebuilds the turn from the
  transcript: last human prompt, then every Edit/Write result; the before-state is the first
  `originalFile`, else the patches reverse-applied to disk, else honestly unknown. Read-only.
- Design (this round): `docs/superpowers/specs/2026-11-03-ide-coverage-design.md`.

## Where root chat's orchestration lives

Root chat (HQ) reaches Conduit through a SECOND in-app MCP server, `root_mcp.rs`, on
`/mcp?rootchat=<chat-id>` (`start` binds the first free port in 8496..=8516, clear of the
hook server's 8423..=8443, docs 8444..=8454, the mobile bridge's 8455..=8474, and fleet's own 8475..=8495;
the machines server takes 8517..=8537, app control 8538..=8558, the agents engine 8559..=8579, plugin tools 8580..=8600).
It is deliberately not part of `fleet_mcp.rs`: every fleet tool is project-scoped by
construction, root chat is global, and teaching one authorizer both shapes is what
produced the earlier cross-project leak. The two surfaces share no `authorize()` — only
the spawn path underneath.

- **Dispatch never spawns.** `dispatch_work` records a `proposals.rs` entry and returns;
  the human approves a card, and `approve_root_proposal` creates the session and emits
  `fleet-spawn` for the frontend to mount (Rust cannot mint a terminal Channel — the same
  wall `bridge.rs` hit). Dispatched sessions are ALWAYS `SessionRole::Worker`
  (`lib.rs`'s `DISPATCH_ROLE` constant) — a Conductor would hand root chat fleet's whole
  orchestration surface.
- **A lost claim race rolls back its session.** `Proposals::resolve` is the only
  check-and-set against a proposal (first responder wins), and `Store::add_session` has
  no way to join that atomically — so `approve_root_proposal_inner` creates the session
  *before* claiming, and if `resolve` reports the proposal was already answered (a phone
  and a desktop approving at once), it deletes the session it just created rather than
  leaving a live, untasked worker sitting in its own worktree that nothing ever spawned.
- **`dispatch_status` sweeps before reading.** `dispatch_status_inner` and
  `approve_root_proposal_inner` both call `Proposals::sweep` first — `get` alone never
  expires anything, only `register`/`pending` do — so a proposal past `EXPIRY_SECS` can
  neither be reported as pending nor approved late.
- **`proposals.rs` is not `broker.rs`.** The broker is the PermissionRequest registry: it
  hands the blocked `/permission` hook a receiver (300 s `PERMISSION_CEILING`) and drops an
  answered entry, keeping only a short `(id, by)` ring for the push diff. A proposal is
  non-blocking, lives 24 h, and must stay readable after the answer so `dispatch_status`
  can report it. The UI merges the two queues; the registries stay separate.
- **The agent is resolved at APPROVE time, in TypeScript.** `routing.rs` owns the
  preferences, `routing.ts`'s `pickTarget` owns which target has quota left — only the
  frontend holds the live usage snapshot already in the store. The proposal therefore
  stores the task KIND, never a resolved agent; `pendingDecisionRouting.ts` calls
  `pickTarget` and hands the resolved agent id to `approve_root_proposal`.
- **A card is routed by ITS OWN project.** `decisionRoute` takes the whole
  `decisionRoutes` map (project id → `RoutesView`, filled per card by
  `loadDecisionRouting`) and looks up `d.projectId`. It must NEVER read the shared
  `routes` slot: that slot is globals-only when loaded with `null` (so a project-level
  override silently never applied) and it is also written by `NewSessionDialog` and
  `RoutingPanel` (so a card for project Y was routed by whichever project was opened
  last). An unloaded project yields `routesPending`, not "no agent available" — the two
  are both disabled, but only one is a verdict.
- **Approving navigates to the work.** `approveDecision` applies `rootProposals.ts`'s
  `approvalFocus` — select the CARD's project, drop the chat layer, toast which project.
  Root chat is global, so the approved project is routinely not the selected one, and the
  jump keeps "Start it" landing where the person can see the work. The session itself no
  longer needs it: `useSessionStarter` starts a session created this run in ANY project, so
  the brief is not lost for want of a mounted terminal. The session's own tab is opened by
  `mergeSpawnedSession` off `fleet-spawn`, not here — opening it here would race
  `repairLayout`, which prunes a tab whose session is not in the store yet.
- **A model-invented id must never render as a promise.** `dispatch_work` refuses a `kind`
  outside `routing::task_kinds()` and an `agent` outside `agent::all_adapters()`, and
  `decisionRoute` re-checks the agent against `AGENTS`. All three are needed: `pickTarget`
  treats an agent absent from the availability map as USABLE, so an unchecked id produced
  an ENABLED "as gpt5-turbo (chosen by the chat)" button, and `AgentId`'s deliberately
  lenient `Deserialize` then spawned Claude under it — hence `approve_root_proposal_inner`
  reads the id through `PersistedEnum::from_wire` (strict), never `from_value`.
- **The `pending-decision` payload has ONE builder**, `proposals::proposal_json`, used by
  both producers — `root_mcp`'s live emit and `lib.rs`'s `list_pending_decisions` catch-up
  fetch. Hand-built twice they drifted silently: a live card missing `kind` routes as
  "implementation" and one missing `agent` drops the chat's explicit choice, while the same
  card after a reload carries both. A test pins all nine fields *and* the key count.
- **`chat_fork` is capped per chat per minute** (`MAX_FORKS_PER_MINUTE_PER_CHAT`, via
  `fleet::rate_limited`). A fork is itself a root chat, so `known_chat` admits it and it
  gets the whole tool surface *including `chat_fork`*, and a seeded fork is auto-sent by
  `App.tsx` — one real `claude -p` child per fork. The charter's "fork sparingly" is advice,
  not a bound.
- **No root MCP server means no tools, not a half-state — and a server means ALLOWED
  tools.** `write_mcp_config` returns `None` when the port is 0, `build_command` omits
  `--mcp-config` entirely, and `--strict-mcp-config` leaves the chat with exactly its
  Phase 2 surface. When there IS a config, `build_command` must also widen
  `--allowedTools` by `root_mcp::TOOL_NAMESPACE` (`mcp__conduit-root`): under `-p` an MCP
  tool absent from the allow list is DENIED before the server is reached, and the result
  carries `permission_denials`. It appeared to work only on machines whose
  `~/.claude/settings.json` sets `"defaultMode": "auto"` — a per-user setting Conduit does
  not control, and a chat pinned to another account reads a different settings tree.
- Design: `docs/superpowers/specs/2026-09-08-root-chat-orchestrator-design.md`.

## Where a root chat's own transcript copy lives

`room_transcripts.rs` + four call sites in `root_chat.rs`/`lib.rs`. Claude Code deletes a
transcript after 30 days by default (`cleanupPeriodDays`), and a root chat's history AND its
`--resume` both read that file; an older chat opened empty and restarted silently.

- **`<dataDir>/room-transcripts/<chat-id>.jsonl`, never under `<dataDir>/rootchat/`.** That
  folder rides every chat's `--add-dir`. `send_turn` also pushes the mirror directory onto
  `denied_paths`: a chat may have peeked a private session, and Read/Glob/Grep have no path
  limit. A new place that holds chat text needs the same deny.
- **`save` never shrinks a mirror.** A transcript only grows, so a SHORTER source is a
  conversation that started over under the same id, and the mirror is then the only copy
  of the old one. It runs after each Claude turn's child exits and once at startup
  (`backfill_room_transcripts`).
- **`restore` runs before `resume` is decided** and writes with create-new under
  `claude_slug(cwd)`, the folder Claude looks in. It does nothing while Claude has the
  transcript ANYWHERE under the projects dir.
- **`history_items` reads through `room_transcripts::readable`** (Claude's file, else the
  mirror). Its callers' privacy checks (`peeked_private`, `chat_may_peek`) are unchanged
  and are what guard the mirror from a phone.
- Claude chats only: an Antigravity chat's history is agy's database. Project SESSIONS have
  the same 30-day hazard and are not covered.
- Design: `docs/superpowers/specs/2026-12-08-room-transcript-mirror-design.md`.

## Where routing lives

A typed route in hash history is the truth about which page shows. No router library: the
whole thing is `src/router/routes.ts` (pure: `Route`, `parseRoute`, `formatRoute`,
`sameRoute`, `resolveRoute`, `Exists`), `src/router/history.ts` (`createRouter(env, { alive
})` and the lazy `router`) and `src/router/useRoute.ts`. **`src/router/*` must not import
the store**; the store tells it what exists through `Exists` and `router.setAlive`.

- **The table.** `/` home; `/project/:pid` panes; `/project/:pid/s/:sid`;
  `/project/:pid/board`; `/project/:pid/continuity`; `/canvas`; `/rooms/:chatId`; `/now`;
  `/work` and `/work/t/:taskId` (the tracker, with one task open); `/docs`; `/agents/:agentId` (a hired agent's or a service's chat);
  `/lead/:projectId` (a project's Lead); `/plugin/:pluginId/:viewId` (a running plugin's
  page). Strict: an unknown path or a trailing slash is
  home. `resolveRoute` degrades a route whose project, room or session is gone, or whose
  view is switched off (agents off ends both of the last two), to what still exists.
- **The store MIRRORS the route.** `selectedProjectId`, `selectedRootChatId`, `globalView`,
  `canvasOpen` and `centerMode` are written ONLY between `// route-mirror:begin` and
  `// route-mirror:end` in `src/store.ts`, and `src/store.routeSeam.test.ts` fails on any
  other write. An action that changes the page calls `router.navigate`, never `set`. The
  fields still exist because many readers use them; do not remove them or add a writer.
  Pure decisions live in `src/routeMirror.ts` (`mirrorOf`, `projectRoute`, `coverExit`,
  `followActiveTab`). On `canvas`, `room`, `now`/`work`/`docs` and `agent` the mirrored
  `selectedProjectId` stays "the last project", which is what a cover returns to; on
  `lead` it is the Lead's project, as `openLead` always set it. `openGlobalView(view)`
  takes every `GlobalView` spelling and navigates (`routeOfGlobalView`).
- **Push vs replace, and the two traps.** An action that goes somewhere PUSHES, naming the
  tab (`/project/p/s/x`), BEFORE it changes the layout. The URL's session id then follows
  the layout's active tab by REPLACE (`followActiveTab`, called after `applyLayout`
  commits). That order is what keeps it safe: a replace can only land on the entry the push
  just made, and because it runs on a layout change and never on a route change, a push is
  not "corrected" back to the old tab in between. Do not call it from the route subscriber.
- **Cover exit.** Leaving a room, Now/Work/Docs, an agent's chat or a Lead goes back to
  the workspace route that was under it (`lastWorkspace`: canvas, a project in its mode, or
  home), with a panes route carrying the layout's CURRENT active session. If that no longer
  resolves, or the profile hides its project, the mirrored last project, else home
  (`coverExit`). Never a hidden project.
- **Launch.** `initialRoute` (`src/startup.ts`) decides; only PROJECT routes are saved
  (`conduit.lastRoute`, main window only; `conduit.lastProject` is read once as a
  migration). A non-home route already in the address bar (a dev reload) wins over the
  memory.
- **"In front" vs "selected" are different questions.** `sessionInFront(route, layout,
  focused)` (`src/inFront.ts`) and `globalSelectedSessionId(state)` mean the session the
  person is LOOKING AT: only a project's panes page, window focused. Null on the board, the
  Continuity view, the canvas, a room, Now/Work/Docs, an agent's chat, a Lead and home. Use it for question and
  permission hand-offs, the hold dock, done-seen, notification and needs-you suppression,
  the focus-return clear and the highlighted sidebar row. `selectedSessionId(state)` is the
  active session of the last project whatever page shows: use it for what an action applies
  to (a new session's `--effort`, the usage bar's layout, the sidebar's ambient agent).
  Picking the wrong one is how a session nobody can see stopped counting as watched.
- **One page is mounted.** `src/pages/PageSwitch.tsx` is an exhaustive switch over the
  route; `App.tsx` no longer keeps a workspace under `display: none`. Pages: `HomePage`,
  `WorkspacePage` (keyed by `projectId`), `CanvasPage`, `RoomPage`, `NowPage`, `WorkPage`,
  `DocsPage` (main's `DocsView`), `AgentPage` (`AgentView`), `LeadPage` (`LeadPanel`), `PluginPage`. The pieces `WorkspaceCenter` used to hold are
  `src/components/workspaceParts.tsx`, `TerminalStack.tsx`, `src/placement.ts` and
  `PageRightColumn.tsx`. Pages without terminals sit in an `ErrorBoundary` keyed by route;
  the two terminal pages do not (see "Where diagnostics live").
- **Adding a page** is one `Route` member, its `parseRoute`/`formatRoute`/`sameRoute` cases
  in `routes.ts`, and one `case` in `PageSwitch`; the switch is exhaustive, so `tsc` finds
  the rest. Decide what `mirrorOf` does with it and whether it is a workspace route
  (`isWorkspaceRoute`).
- **Terminal lifetime across pages** is the rule under "Architecture gotchas". The process
  exists in Rust; "it exists" is `src/sessionRuntime.ts`, "this mount is attached" is
  component-local. Drafts that must outlive an unmount live in `src/drafts.ts`: edits in a
  pending IDE diff review (per `diffKey`, pruned with the queue) and the rich session view's
  composer (per session).
- **Back / forward.** `router.back()`/`forward()` jump to the nearest entry `alive` accepts
  with ONE `history.go` (the store's `alive` is `resolveRoute(r, exists) === r` plus project
  visibility), using the index kept in `history.state`. A `go` the router started that has
  not landed sets a pending flag, and further presses are dropped until the popstate or
  `PENDING_MS` (500 ms): `go` is relative to wherever the browser is when it runs, so a
  second press computed from a stale index could overshoot onto a dead entry. Keys are
  `navKey` (`src/navKey.ts`, pure): macOS Cmd+[ / Cmd+] (fire in a terminal, not in a Monaco
  editor or a text field), Windows/Linux Alt+Left / Alt+Right (not in a terminal, an editor
  or a text field), plus mouse buttons 3 and 4, and the View menu items `nav-back` /
  `nav-forward` (`menu.rs`, deliberately no accelerator).
- **Deliberately not done.** No router library. No `conduit://` scheme. Settings and the
  palettes are still modals, not routes. The mirror fields were not deleted.
- Design: `docs/superpowers/specs/2026-12-08-routing-design.md`.

## Where the unified session directory lives

Every panel (Files/Changes/History, tab-strip path, Open in VS Code) binds to ONE
per-session directory, and the right-panel shells bind to a second, calmer one.
**Never wire a new consumer to `workingDirOf`** (intent only; used solely by the
agent-terminal spawn) — use `effectiveDirOf(project, session, sessionDirs)` from
`src/store.ts`. Both maps are filled by the one resolver `src/hooks/useSessionDirs.ts`
(1 s poll, ~5 s deletion sweep via the Rust `dir_exists` in `fsops.rs`); nothing else
writes them, which is also why it may prune them.

- **Two maps, one writer.** `shellBaseDirs` is the confirmed base: the worktree once it
  exists on disk, else the project root. A pending worktree keeps NO entry there, and that
  absence holds a shell's `dirReady` gate closed. `sessionDirs` is the same plus drift,
  which is what the panels show. The pure decision is `sessionDirRule.ts decideDirs`.
- **Drift is the agent's observed cwd.** Hooks carry `cwd`; `App.tsx` stores it per session
  (`observedCwd`, runtime only, never written to `Session.worktreePath`), so Files, Changes
  and History follow `EnterWorktree`/`ExitWorktree`. After a restart the map is empty until
  the first hook; the base rule applies meanwhile.
- **Shells never follow drift.** `Terminal.tsx` kills and respawns a `shellOnly` pane when
  its directory changes; a drift-aware directory there would kill a dev server the person
  left running. A shell's directory comes from `shellBaseDirs` only; `TerminalsTab` reads
  `sessionDirs` too, but only to word the "agent moved" hint. No test pins this.
- **Same-repository rule.** `worktree::root_for` (the `worktree_root` command, async)
  returns git's toplevel of the cwd only when its `--git-common-dir` canonicalizes to the
  project's; an unrelated repository, a submodule or any git failure is `None`, so a `cd`
  elsewhere is not drift. There is NO timeout on that git call: a hung git stalls the
  resolver's tick for every session.
- **A subagent's cwd is ignored** (`hookCwd`): its hook bodies carry a non-empty `agent_id`,
  and a subagent can wander or run in its own isolated worktree. Following it would move
  the panels off the session's real work.
- **Compare roots in git's coordinates, never path strings.** Comparing the project path
  with git's toplevel read a project in a repo subfolder, or behind a symlink, as "the agent
  moved" and sent the panels to the repo root. Drift is `observedRoot` != the BASE
  directory's own toplevel, both from git. A project that is a repo subfolder maps into the
  followed worktree (`relativeSub`, `joinDir`) when that subfolder exists there; the branch
  bar label takes the same `sub`. With NO drift the observed root's existence is not checked
  at all: it decides nothing, and checking it ran `dir_exists` every second for every
  session whose project path is not git's own spelling (Windows, symlinks, subfolders).
  With drift, "already showing it" is `observedConfirmed`, which also knows the mapped
  subfolder, so a confirmed directory falls back to the sweep cadence.
- Design: `docs/superpowers/specs/2026-07-18-unified-session-directory-design.md`,
  `2026-12-08-right-column-design.md`.

## Where the right column lives

Two panels, six tabs, grouped by subject. `src/rightTabs.ts` (pure, tested) owns the tab
types and the Activity rules; `RightColumn.tsx` is the frame and the git poll.

- **Top: what is in this checkout.** `files` · `changes` · `history` (`TopTab`; History is
  the old Git tab, beside Changes because both read the same poll). They show
  `effectiveDirOf`, so they follow a worktree the agent enters (see the session directory).
- **Bottom: `terminals` · `session` · `activity`** (`BottomTab`). Both are runtime state;
  nothing persists them.
- **Session** (`SessionTab.tsx`) is one scroll of collapsible sections: Model, Subagents,
  Agent profile. Collapsed state is per machine (`conduit.sessionSections`, read through
  `readCollapsed`, which drops unknown names). All three sections always render, each with
  a one-line caption saying what it is; only `AgentPanel` omits its own empty sub-sections.
  The captions are the point: these were the tabs nobody could explain.
- **Activity** (`ActivityTab.tsx`) is a segmented control: Jobs, Decisions, Messages. A
  segment exists only when it has content (`activitySegments`: jobs for the project;
  continuity reachable), and the tab exists only while it has a segment. When the selected
  segment goes, `pickSegment` takes the first that remains; when the tab goes while selected,
  the column falls back to Terminals. Its label carries the running-job count. The chosen
  segment is kept while the tab stays open and resets when the tab is left (the component
  unmounts). Do not give a segment back its own tab to "make it findable": an
  always-empty tab is the noise this regroup removed.
- **The Fleet segment is the person's view of the fleet board** (`fleet_board` command over
  `BoardState::recent`, `src/fleetBoard.ts`, `FleetPanel.tsx`, polled by `useFleetBoard`):
  briefs, `fleet_result`s and `fleet_note`s. It exists only once a record exists. Payloads
  are agent-written, so `fleetRow` reads every field defensively. It is not trust-filtered
  because the reader is the person at the desktop; do not reuse the command for a phone or
  an agent.
- **No tab is called "Agents".** That word belongs to the sidebar's hired agents.
- **Several shells per session** (`TerminalsTab.tsx`, `hooks/useShells.ts`, pure model in
  `src/shells.ts`). The first shell keeps `<session>::term`, so app control and sudo
  still address it; others are `<session>::term-<k>`, `k` in `[a-z0-9]{1,16}`. Rust
  recognises exactly that shape (`shell_ids.rs`) and `shells.ts` refuses to produce any
  other. The list is `localStorage` `conduit.shells`, never `state.json` (the orphan-sweep
  rule: a new field there is one more way an older build fails to parse it). A corrupt blob
  reads as one shell per session and is backed up once on the next write; extra shells that
  were running stay alive, unlisted, until their session is stopped, deleted or reaped.
- **Shells live in Rust; their rows live with the page.** `RightColumn` is rendered once
  per page visit (`PageRightColumn`), and `TerminalsTab` draws rows only for that page's
  sessions (`scope`: the project's own and the ones borrowed into its layout). A row's
  `TerminalView shellOnly` mounts the first time the row is shown during the visit and is
  then kept until the page unmounts, in stable id order, never reparented; the accordion
  only changes CSS. Leaving the page unmounts them, which only DETACHES (`pty_detach`):
  the shells keep running and the next visit re-attaches. A session's first row is
  expanded by default; expansion, "New shell there" directories and "created this run" are
  runtime only, kept per window across visits (`kept` in `TerminalsTab.tsx`): a lost
  override would hand the row the base directory, and the mount would then kill and
  respawn the shell there (`terminalMount`'s `respawn-shell`). "+" adds a shell already
  expanded and focused, so it spawns at once; a shell listed from a previous run, or left
  by an earlier visit, re-attaches when first expanded.
- **A shell spawns where its row says.** `ensureSpawned` parses every shell id with
  `shells.ts shellOwner` (Rust's `shell_ids::owner` grammar) and spawns a shell in the
  directory the row passed (`spawnArgs.ts shellSpawnDir`), so the respawn check and the
  spawn agree. `sessionRuntime` keys shells by their full id; a stop ends them
  (`endShellsOf`, from `useSessionStarter`) and a removal forgets them (`forgetShellsOf`);
  closing one forgets it. `useSessionStarter` never starts a shell.
- **Closing asks unless the shell is provably empty** (`closeNeedsConfirm`, `shellRows.ts`):
  no prompt ONLY when this window created the shell during this run and `pty_is_running` is
  false. Every other shell asks, even one never spawned here, because it may be alive in
  tmux from a previous run and one click would kill a dev server. Closing the last shell
  leaves a fresh, collapsed, unspawned `::term`, remounted through its generation key.
- **A row's key changes in exactly two cases** (`gens`): its shell was closed, or its
  session was started again after a stop (`shellsToRemount`, on the stopped -> started
  transition only, seen during one visit). A stop retires every shell and `Terminal.tsx`
  never respawns a `shellOnly` pane by itself, so without the remount the rows stay dead.
  Any other key, order or parent change for a mounted shell within a visit is a bug: it
  costs a detach and re-attach (scroll position and selection lost).
- **Every change to `conduit.shells` is read-modify-write** (`applyToStored`), and other
  windows' writes are adopted through the `storage` event. Each window used to write its
  whole in-memory list, so one window's add erased another's. Only the MAIN window prunes:
  a window that has not yet received a session created elsewhere would prune its entry, and
  the sync would then drop that session's rows in the window showing them.
- **Shells never follow worktree drift.** A row running in the base directory says "agent
  moved to X" and offers "New shell there"; that shell's directory is runtime only.
- **The short prompt** (`shell_prompt.rs`, Settings -> Terminal, default on) shortens only
  the operating system's STOCK prompt (`%n@%m %1~ %# ` from macOS's `/etc/zshrc`, bash's two
  defaults), compared exactly; anything else is someone's own and is left alone. An
  environment variable cannot do it: `/etc/zshrc` assigns the prompt after the environment
  is read. So zsh starts with `ZDOTDIR` at `<dataDir>/shell-init/zsh`, whose files source the
  person's own and whose `.zshrc` restores `ZDOTDIR` and repairs `HISTFILE` (which
  `/etc/zshrc` derived from the redirect) BEFORE running theirs; bash gets a one-shot
  `PROMPT_COMMAND`. The assignments sit directly before the `exec` so the wrapper reads the
  person's `ZDOTDIR` at the last moment. Companion shells only, never an agent's spawn. A
  `.zshenv` that sets its own `ZDOTDIR` bypasses it; the prompt then just stays long.
- **`shell_type`/`shell_read` address the first shell only.** Widening them is a decision
  about what an agent may type into, not a naming change.
- **There is no To-dos panel, and `CLAUDE_CODE_ENABLE_TASKS=0` must not come back.** The
  panel was fed by `TodoWrite`, which Claude only fires with its Task tools switched off, so
  Conduit forced that on every session. Removing the panel removed the reason; putting the
  override back withholds Claude's own task tools from everyone. The `todos` hook verb and
  fleet's todo counters stay (other agents emit them; `fleet_list` reports them).
- Design: `docs/superpowers/specs/2026-12-08-right-column-design.md`.
- **The tab lists are `TOP_TABS` and `BOTTOM_TABS` in `rightTabs.ts`, and nothing else
  lists a tab.** The types, the strip, the stored-tab check (`activeTabOr`) and the tests
  all read them. Search was once in the strip and the type but not in the list the stored
  tab was checked against, so the tab and Find in Files fell back to Files every time. A
  test fails if a tab the strip draws is not accepted as a stored tab.
- **The Activity segment on screen is kept** (`ActivityTab`'s `showing`): `pickSegment`
  runs only when the shown segment has gone. A first job appearing must not move a person
  off Decisions.
- **Changes is kept with the folder it was read in** (`changeRead` in `RightColumn.tsx`).
  Rows from the last session's folder must never be clickable in the new one: a click or
  Discard acts on a relative path. Until a read for the folder on screen lands the view
  says "Reading changes…", never "No changes".
- **`gitChanges.ts` turns git's spellings into paths** (`realChanges`): a quoted name and
  `old -> new` are not file paths. Rust still sends the raw porcelain line.
- **The file tree relists from the Changes read** (`dirsToRelist` -> `bumpDir`): a path
  that entered or left the list relists the folders above it, so files an agent makes show
  without Refresh and open folders stay open. Do not bump `refreshKey` for this: that
  remounts the tree and folds it shut. Files git ignores still need Refresh.
- **File-tree paths go through `src/paths.ts`** (`joinPath`, `isUnder`, `canMoveInto`,
  `atOrUnder`, `movedPath`), never a hand-written "/". Windows lists backslashes, and a
  "/"-joined twin keys a second tab for one file.
- **Renaming or deleting a FOLDER asks about every unsaved file under it**
  (`renamePath`/`deletePath` in the store), and open tabs under a renamed folder follow it.

## Where the pane header lives

`GroupTabStrip` (`workspaceParts.tsx`) draws two rows; the rules are `src/sessionHeader.ts`
(pure, tested).

- **`--tabstrip-h` is the sum of `--tabrow-h` and `--sessionrow-h`**, and every layer under
  the header (`.term-stack`, the board, the overlays) reads it. Change a row's height
  through its own variable, never `--tabstrip-h`.
- **Row 1 is tabs only, and it scrolls.** Nothing else may share that row: the buttons that
  used to are what squeezed the tabs. An effect keeps the active tab in view by setting
  `scrollLeft` by hand (`scrollIntoView` may move an ancestor).
- **A stopped session's tab is hidden, not removed** (`tabShown`). The map still walks
  `group.tabs` with the LAYOUT's index, because the drop caret and `moveTab` count in it.
  The active tab is always shown: opening a stopped session makes it active before
  `startSession` clears `stopped` (it awaits Rust first), and hiding it in between would
  leave the pane with no tab.
- **Focus leaves a session when it is stopped, in the store** (`refocusAwayFromStopped`,
  after `stopSession` and `stopIdleSessions`, across every layout). Not an effect in the
  strip: that would also fire in the gap above and pull focus off a session being opened.
  It writes the layout only, so it never unparks or starts the tab it lands on.
- **The terminal has no button.** It is the pane's view. Chat is a single toggle, shown
  only with the rich session view switched on. A Terminal/Changes switch was built and
  removed on the founder's word (2026-12-09): Changes already has its tab in the right
  column.
- **The second row is `.pane-session-row`, never `.session-row`.** That name is the
  sidebar's session row; the first cut reused it and the header's flex, padding and
  background landed on every sidebar row. Check a new class against `theme.css` first: it
  is one unlayered file with no scoping.
- The pill beside the status is the session's agent. Rooms shows "in Conduit" there, which
  says nothing inside Conduit.
- **The tab keys walk the tabs the row draws** (`shownTabs`, `cycleShownRef`, `shownTabAt`
  in `sessionHeader.ts`, with the same `offTabs` test as the row). Ctrl+Tab and the digit
  keys once counted hidden stopped tabs, so the third tab on screen was not key 3 and
  Ctrl+Tab landed on, and started, a session the row did not show.

## Where editor saving lives

`fsops::write_file_checked` + `src/autoSave.ts` (pure, tested) + `hooks/useAutoSave.ts`;
the buffers themselves are `src/monaco/registry.ts`.

- **Every save carries the stat the buffer was read at** (`registry.baseline`), and Rust
  refuses a file that is no longer that one (`SAVE_CONFLICT`, `SAVE_MISSING`; a vitest
  compares the strings with `fsops.rs`). The watcher polls every 1.5 s, so without the
  check a save inside that window replaced an agent's write. A refusal is not an error: the
  store raises the same banner the watcher would. "Keep mine" moves the baseline, which is
  the only way a save replaces a changed file; there is no force flag. Both zero means
  "kept the buffer of a deleted file", and a save then recreates it.
- **The mtime comparison has slack (`MTIME_SLACK_MS`, 0.01 ms), and it is not optional.**
  The stat goes to the window and back as JSON, and `serde_json` without `float_roundtrip`
  parses some floats one unit in the last place off. Compared exactly, a file whose mtime
  was one of those was refused on EVERY save (the same number mis-parses the same way each
  time). A test runs 200 real saves through JSON.
- **The diff overlay hides with `display: none`**, not `visibility`: Monaco sets
  `visibility` on the diff editor's own parts, which beats a hidden parent, and the centre
  sash stayed drawn over the plain editor.
- **The whole save is one try/finally around `registry.saving`.** Anything that throws
  between adding the path and the `finally` used to leave it set, and every later save of
  that file returned at the guard in silence.
- **Autosave is `saveFile(path, { auto: true })`**: no whitespace cleanup and no formatter
  (they move text under someone still typing), and no toast on a refusal. It never runs
  over an open conflict (`mayAutoSave`). An unknown stored mode reads as off.
- **`registry.onEdit` fires per edit; the store's `dirty` map only on the first.** Edits
  made inside a `saving` window (a save's cleanup, a reload from disk) are not reported.
- **Crash recovery is hot exit** (`hotexit.rs`, `useHotExit`), not a second store. Do not
  add one: `editor-backups` was written beside it by mistake and removed.
- **Large-file options are set on every model attach, both ways** (`isLargeFile`): one
  editor instance swaps models, so reduced options would stick to the next small file.
- **A remembered first read is reused only while its buffer exists** (`fileReadCache.ts`).
  A read that made no buffer (an error, a binary file) is never reused, and closing a
  file's last tab means the next open reads it again. The cache once kept an error for the
  whole run.

## Where search and replace live

`text_search.rs` (engine) + `src/searchModel.ts` (the tab's rules, pure) +
`SearchPanel.tsx` (the right column's Search tab).

- **One engine finds, previews and replaces.** The old `search.rs` shelled out to rg, git
  grep or grep, three dialects; a replace computed by a fourth could not match what any of
  them listed. A test rebuilds the replaced text from the hits' own `replaced` strings and
  compares it with `replace_text`. Do not add a second matcher (Monaco's `findMatches`
  included) for open files: they go through `text_replace_in_text`.
- **A plain-text replacement is never expanded.** Only a regular expression search reads
  `$1`; otherwise "$1.00" is typed text.
- **A disk replace carries the stat the SEARCH read** and goes through
  `write_file_checked`; a file that changed since is `SKIP_CHANGED`, never overwritten.
  A target path with `..` or an absolute path is refused: it must be one this module listed.
- **An open file is replaced through its buffer** (one undo step). One that was clean is
  then saved; one with unsaved edits is left dirty. Edited buffers are sent to the search
  as `overrides`, so the list shows the text the person sees.
- **Cancellation is per window** (`claim`/`is_current`, keyed by window label). One id for
  the whole app let a search in one window end another's.
- **Never searched, so never rewritten:** not UTF-8, a NUL in the first 8 KB, over
  `MAX_FILE_BYTES`. Files come from `git ls-files` (gitignore honoured), else the bounded
  walk Quick Open uses.
- **"Replace All" is off when the list was cut short** (`canReplaceAll`): it acts on the
  listed files, and a truncated list is not "all".
- The tab unmounts when another top tab shows; its query and results are kept per project
  for the run (`kept` in `SearchPanel.tsx`).
- Measured on this repository (debug build, 1,397 files): 45 to 110 ms a search.

## Where the editor's outline and change tools live

`src/symbols.ts` and `src/editorChanges.ts` (both pure, tested); `CodeEditorPane.tsx`
draws them; `git.rs` supplies hunks and blame.

- **The outline is a line scan, not a parser** (`symbolsOf`): one pattern list per
  language, nesting by indentation. It feeds the breadcrumb and, through
  `registerDocumentSymbolProvider` in `monaco/setup.ts`, Monaco's own Go to Symbol. A
  language with no patterns gets nothing, and a file over `LARGE_FILE_LINES` is not
  scanned. A language server (stage 5) replaces it per language; do not grow the patterns
  toward a parser.
- **Hunks describe the SAVED file** (`git diff -U0 HEAD`, read when the buffer is clean).
  So the change tools refuse a dirty buffer: line numbers would be off. `Hunk.removed`
  carries HEAD's lines; `revertEdit` turns one hunk into one buffer edit, and a test
  applies each edit to text rather than checking its numbers.
- **A revert is an edit plus `saveFile(path, { auto: true })`**: the auto flag skips
  format-on-save, which would change lines the person did not ask about. The save is what
  makes the stripes read again.
- **The before-text is a Monaco view zone and takes no clicks** (zones sit under the text
  layer), so the buttons are in `.change-bar` above the editor.
- **Blame is one line, asked for** (`git blame --porcelain -L n,n` through `git::command`).
  Never on a timer, and never for a dirty buffer.

## Where language servers live

`lsp_host.rs` (the host) + `src/lsp/lspModel.ts` (rules, pure, tested) +
`src/lsp/lspClient.ts` (Monaco's providers). TypeScript, JavaScript and Rust.

- **A server runs code the repository names** (tsconfig plugins, build scripts), which is
  more than `git::hardened_args` allows a git read. So nothing starts one except the
  person: `lspDecision` (the per-machine pref `conduit.languageServers`, default `ask`,
  and a yes per project in `conduit.lspProjects`) must say `start` before the window
  calls `lsp_open`. Opening or reading a file never starts a server. A cancel at the
  question stores nothing: a stored "no" would hide the only way back.
- **Servers are never bundled or installed.** `find_server` looks in the project's
  `node_modules/.bin` (root up to the project folder), then the PATH plus
  `agent::fallback_dirs`. A missing one is `Status { state: "missing" }` with the install
  line, shown as a chip. The child gets that same PATH: a server written in JavaScript
  starts through `env node`, and a GUI app's PATH has no node.
- **TypeScript 7 is its own server** (`tsc --lsp --stdio`) and ships no `tsserver.js`;
  `typescript-language-server` exits at `initialize` with it (measured, 7.0.2). A project
  whose TypeScript has no `tsserver.js` is served by its own `tsc`.
- **That server only answers when asked for errors** (`textDocument/diagnostic`); others
  push `publishDiagnostics`. `Status.pull_diagnostics` says which, and the client does
  both. A change adding a server must check which it does.
- **One server per (kind, root)**, root = nearest folder with a marker file between the
  file and the project folder, never above it. Started under `starting` (one start at a
  time), stopped when its last file closes, killed on quit and before an update
  (`kill_all` beside jobs').
- **The framing is by hand** (`frame`, `Framer`), no client library. Reading a server is
  its own thread; every command is `(async)`. `close_inherited_fds` runs before exec for
  the reason in "Where jobs live".
- **`lsp_request` takes a list** (`ALLOWED_METHODS`): it is a pass-through to a program.
  The window never builds or parses a file address: Rust sets `textDocument.uri` and
  `localize` adds `path` beside every `uri` in an answer.
- **The host takes a sink, not an `AppHandle`**, so its test runs a stand-in server (a
  shell script) through start, a request, a pushed diagnostic and stop.
- **An answer for older text is dropped** (`ask` compares the model's version), and
  pending edits are sent before any request (`flush`). The whole text is sent on a
  change: always valid, whatever sync kind the server prefers.
- **One source of errors per file.** Where a server runs, its markers (`conduit-lsp`) are
  drawn and `useIdeBridge` draws none (`lspOwns`). Claude's `getDiagnostics` still reads
  the checker cache: its baseline rules were measured against that.
- **Word-based suggestions are off** (`wordBasedSuggestions: "off"`): the completion list
  exists only to show a server's answers, so a file without a server types as before.
- NOT built: rename, find references, code actions, formatting through the server,
  workspace symbols. Windows and Linux compile the host; nothing there has run a server.
  rust-analyzer has not been run here (the rustup component is not installed).
- **A stop is matched to its files by identity, never by path** (`stoppedOwns` in
  `lspModel.ts`): the `kind`, `root` and `pid` that `Status` carries against the
  `lsp-stopped` payload. Roots nest, so "the file is under the stopped root" also forgot
  the files of a server still running. The root is the string Rust made both times, so the
  separator does not matter. The pid keeps a late stop from an old server off its
  replacement's files.
- **The chip follows `lsp-stopped`** (state `stopped`, with Restart), and a missing server's
  install line is drawn as text with a Copy button (`.lsp-install-line`), not a hover title.
- **`completionItem/resolve` goes to the server that made the item** (kept on the item),
  never the first running one.

## Where the pane grid lives

A project's panes are a tree of splits (`src/grid.ts`, pure, tested), so a pane can be split
left, right, up or down to any depth. `layout.ts` and the store only call it.

- **Absent `grid` means one row of `groups` with `weights`**, which is every layout written
  before the grid. Read a layout's tree through `treeOf`, never off the object, and write
  it only through `withTree`, the one writer of `groups` order, `weights` and `grid`.
- **`groups` is always in leaf order and `weights` is each group's share of the width.** A
  build from before the grid ignores `grid` and draws every pane as a column: it loses the
  vertical arrangement and nothing else.
- **A flat layout stores no `grid`** (a single pane, or one row). In Rust the field is
  `Option<serde_json::Value>`, skipped when `None`, and deliberately untyped: only the
  frontend walks the tree, and a typed recursive enum would be one more way for
  `state.json` to fail to parse (the orphan-sweep rule). Two Rust tests pin it: an old
  layout loads and grows no key, and ANY value under `grid` loads.
- **`normalizeGrid` is the repair and runs on every layout write** (inside `repairLayout`):
  a dead leaf goes, a one-child split becomes its child, a row inside a row is absorbed, a
  group in no leaf is appended to the root. A `grid` that is not a tree is ignored, never
  an error: a bad tree must not cost the tabs.
- **`layout.ts`'s `clone` carries `grid`.** It once copied three fields by name; a tab move
  would then have flattened the grid.
- **Placement is still CSS on mounted elements.** `placement.ts paneRects` gives each group
  a box in percent of the workspace; `chromeStyle` puts the header at its top and
  `bodyStyle` puts the terminal, editor or placeholder under it. The workspace's stack is
  `.term-stack.panes` (`top: 0`): headers are no longer one band, so the header's height is
  taken off per pane. Nothing is reparented or reordered when the grid changes.
- **Dividers come from the tree** (`dividers`): one per boundary of every split, bounded by
  that split. A drag is measured against the split's own length (`span`), with a minimum
  in pixels, and changes only the two panes beside the bar (`movedBoundary`).
- **The drop layer is one invisible target per pane and one preview.** `dropZoneAt` picks
  left, right, top, bottom or center from where the pointer is; `zonePreview` is the box
  drawn, and it must agree with `splitLeaf`'s even halves. Headers sit above the stack, so
  a pointer over a tab row reaches the tab row (insert at the caret), not the drop layer.
- **The drop layer covers a pane's BODY, never its header** (`bodyStyle`). The stack starts
  at the top of the workspace now and the layer's z-index is above the headers'. Covering
  them put a new element under the pointer the instant a tab drag began, which cancels the
  drag, and hid the tab rows from reordering. A tab drag whose `dragend` never arrives is
  cleared by the next mouse press (`usePaneDrag`), or the layer would sit over every pane.
- **A split is undone by `joinGroup`** (layout.ts): the pane's tabs move to the pane beside
  it and the repair prunes the empty group. There is no stored "previous layout".
- **Under the board or the Continuity view only the top headers are drawn** and the
  dividers are hidden: both sit above the view in z-order and a lower pane's would paint
  through it.
- **Pane shortcuts are `paneKey.ts`** (pure, tested). Never Ctrl+\ alone on Windows or
  Linux: that is SIGQUIT to the program in the terminal.
- Design: `docs/superpowers/specs/2026-12-09-ide-grid-and-editor-design.md` (stage 1 of 5).

## Where app plugins live

A plugin folder in `<dataDir>/plugins/<id>/` runs in one of two runtimes, named by
`"runtime"` in its manifest: `worker` (the default; a sandboxed Worker holding only the
permissions the user granted) or `app` (trusted CommonJS evaluated inside the app window).
Code: `src/plugins/app/` (`api.ts` builds the `app` object, `plugin.ts` is the `Plugin`
base class, `host.ts` the loader, `boot.ts` the pure boot rules), wired in
`src/plugins/index.ts`; Rust gate in `plugin_app.rs` and `plugins.rs`; UI in
`PluginsPanel.tsx` + `AppPluginConsentDialog.tsx`. Author types: `src/plugins/app/conduit.d.ts`
(mirror `api.ts`/`plugin.ts` when either changes); example: `examples/plugins/hello-app`.

- **Approval is pinned to `consentedHash` and computed ONLY in Rust**
  (`plugin_app::may_run`, `content_hash`). The plugins folder is writable by every agent
  session, so an agent could edit a plugin the user already approved; trusting a hash the
  frontend sends (or a flag) would let it. The frontend passes the hash it showed
  (`expectedHash`) and Rust refuses if the files moved during review. Developer mode is the
  one deliberate bypass, per plugin, and is visibly badged.
  **What the pin does not stop:** `consentedHash` and `dev` live in `state.json`, in the
  same data directory, and a process running as this user can rewrite them while Conduit is
  closed. The pin catches an edit made by something that only writes the plugin folder (and
  accidental edits), not a hostile process that also rewrites `state.json` -- the same limit
  as "Where the local trust boundary lives".
- **The loader imports a Blob URL** (`wrapSource` makes an ES module that exports a
  CommonJS-shaped function; `makeRequire` reaches only `HOST_MODULES`, the app's own
  React, zustand and Tauri instances). That is a CSP-sensitive path and **`tauri dev` does
  not apply the CSP**: a loader change is proven only by the bundled e2e build
  (`e2e/app-plugin.e2e.ts` reads `logs/conduit.log` for a violation), never by dev.
- **Everything a plugin adds goes through a disposer** (`Plugin.register`, `addCommand`,
  `registerEvent`). Stopping runs them all, and one that throws must not strand the rest. A
  new extension point that does not return a disposer cannot be unloaded.
- **Crash marker and safe mode.** `plugins/.loading` holds the id of the plugin being
  started and is removed when it finishes; one left over at the next launch means Conduit
  died while loading it, so that plugin is turned off and named on the page. The marker is
  written by the MAIN window only (other windows start plugins with `marker: false`), and a
  normal exit removes it (`plugin_app::clear_loading_marker`, on `RunEvent::Exit` and in
  `prepare_for_update`); only a crash leaves it. `.safe-once`
  (written by "Restart without plugins") and the env switch start a launch with no plugins;
  nothing may be approved in safe mode (`canApprove`).
- **Worker plugins start in the main window only; app plugins in every window**, because an
  app plugin adds to the window it is in. A window re-syncs when another announces
  `PLUGINS_CHANGED` (`syncAppPlugins`). The Plugins page re-lists AND reconciles this window
  (`refreshAndSyncPlugins`, on mount and Rescan): it stops a running plugin whose files no
  longer match its approval and announces the change if the running set changed.
  `approveAppPlugin` stops, then starts, so a re-approval reloads the new files.
- **Plugin data is `data.json` in the plugin's own folder** (`loadData`/`saveData`, a plugin
  may only name its own id), never `state.json`: an unparseable `state.json` is an empty
  store and the startup orphan sweep kills every live session.
- **No plugin view may be mounted under `.term-stack`** (the keep-alive rule): remounting
  or reparenting a terminal kills its PTY. Plugin views (pages, tabs, status items,
  Settings pages) mount beside `.term-stack`, never under it.
- **Plugin arguments are validated at the `add…` call** (`plugin.ts`), so a malformed value
  (a missing label, a non-function component, a non-string CSS variable) fails the plugin's
  `onload` with a `TypeError` instead of throwing later in a core surface with no boundary.
- **Seven points add UI, and the built-ins are not registry entries.** Beside `commands`,
  `src/extensions/points.ts` has `pages`, `sidebarItems`, `rightTabs`, `settingsPages`,
  `statusItems`, `contextMenuItems` and `themes`, each with a `Plugin.add…` method that
  returns its disposer to `register`. Every surface draws its own built-ins first, exactly as
  before (Now/Work/Docs, Files/Changes/History, Terminals/Session/Activity, the three
  built-in themes, each menu's own items), then the plugin entries after them; Settings
  inserts plugin pages right after its Plugins section (`withPluginSections`). Converting the
  built-ins into entries is a later stage, left out so every built-in keeps its order and
  behaviour exactly. `points.ts`, `registry.ts` and `select.ts` must not import the
  store or Tauri; registry ids are `<pluginId>:<localId>`.
- **Every plugin component renders inside `PluginSlot`** (`src/plugins/app/PluginSlot.tsx`:
  the sidebar icon, a status item, a right-column tab, a Settings page) or, for a page, the
  `ErrorBoundary` `PageSwitch` keys by route. A throw hides that one component and is
  reported once per `pluginId:what` (`reportPluginError`); the slot clears when its key
  changes. A menu entry's `run` is caught the same way (`menuItems.tsx`), and a `when` that
  throws reads as false (`menuItemsFor`). **Never put `PluginSlot` (or any boundary) around
  `TerminalsTab`, `WorkspacePage` or `CanvasPage`**: a failed boundary renders null, which
  unmounts the terminals under it and kills their PTYs (the keep-alive rule).
- **A plugin page is the `plugin` route, `/plugin/:pluginId/:viewId`**, a cover like Now:
  `mirrorOf` keeps the last project for the way back. Whether it exists is
  `Exists.pluginPage`, which the store answers from the registry (`src/router/*` never reads
  it). A NAVIGATION to an unregistered page goes home. A store change under a plugin page
  already showing does not re-resolve it: `applyRoute(reapply)` answers `pluginPage` true for
  the current plugin route, because the registry is not watched and an unrelated change (a
  project added, a pref flipped) would otherwise send the person home at a random later
  moment. So a plugin turned off while its page shows leaves the route standing and
  `PluginPage` says "This page's plugin is not running." with Go back.
- **A stored tab naming a plugin entry falls back through `activeTabOr`** (`select.ts`,
  pure): `plugin:<registry id>` is kept only while that entry is registered, else the
  surface default -- Files (right column top), Terminals (bottom), Agents (Settings). The
  right column writes the fallback back to the store, so a tab never renders headless.
- **A plugin theme is composed over a built-in** (`composeTheme`, `src/themes.ts`): only the
  variables its base defines are taken, so an unknown variable is dropped and applying any
  other theme afterwards resets everything it set. `data-theme` on the root stays the BASE
  id (CSS keyed on it, such as the warm-light rule, keeps working) and `data-plugin-theme`
  carries `plugin:<registry id>` beside it. The stored pref (`plugin:<registry id>`) is
  never rewritten when its plugin is missing: `resolveActiveTheme` shows the default, and
  the `subscribeExtensions("themes")` listener applies the plugin theme again once it
  registers (at boot no plugin is loaded yet, so the default shows until then).
- **The manual agents follow is `conduit-plugin`'s `skills/conduit-plugins/SKILL.md`**,
  shipped with every real Claude session's bundled plugin; `examples/plugins/hello-views`
  is its model and uses every UI point but `commands` (pages, sidebarItems, rightTabs,
  settingsPages, statusItems -- one of them broken on purpose -- contextMenuItems, themes). `src/plugins/app/skill.test.ts` ties it to
  `conduit.d.ts`: every API name it shows must be declared there, and every `add…` method and
  every `AppEventName` must be taught. An agent follows a manual literally, so a change to
  `conduit.d.ts` updates the manual in the same commit. `e2e/plugin-views.e2e.ts` drives the
  example in the real window.
- Design: `docs/superpowers/specs/2026-12-09-app-plugins-design.md`.

## Where plugin native access lives

An approved app plugin gets the computer through `this.app`: `paths`, `fs.*`, `exec`,
`spawn`, `http.fetch`, `secrets.*`. Rust: `plugin_native.rs` (the gate, paths, files),
`plugin_proc.rs` (programs), `plugin_net.rs` (curl and the Keychain). Frontend: `api.ts`
wires them, `native.ts` (pure, no store, no Tauri) checks arguments and routes process
output; `conduit.d.ts` is the author's mirror. Example: `examples/plugins/hello-native`;
`e2e/plugin-native.e2e.ts` drives it. The manual (`conduit-plugins` SKILL.md, "Your
computer") is tied to `conduit.d.ts` and to the Rust constants by `skill.test.ts`.

- **Every command runs `plugin_native::gate` before anything else.** Safe mode
  refuses before the plugin's files are read; then `plugin_app::require_runnable` re-reads
  the bundle and refuses a plugin that is off, edited since approval (unless in developer
  mode) or invalid. The frontend cannot be trusted to have stopped a plugin in time: another
  window may have turned it off, an agent may have edited its files, and a stopped plugin's
  late promise still reaches Rust. The gate's Ok is the plugin's own folder.
- **The kill commands are NOT gated: `plugin_proc_kill`, `plugin_kill_all` and
  `plugin_kill_window`** (all check only `is_valid_id`; a kill still has to name a process,
  or a window's processes, of that plugin). A window stops a
  plugin precisely when it stopped being runnable (files moved, approval lost, turned off
  elsewhere); a gated kill would be refused exactly then and leave its programs running.
  Ending a process is always safe. `plugin_proc_close_stdin` and `plugin_proc_write` ARE
  gated.
- **Every native command that can wait is an `async fn` that runs its body in
  `spawn_blocking`** (`plugin_paths`, every `plugin_fs_*`, `plugin_exec`, `plugin_spawn`,
  `plugin_proc_write`, the three kills, `plugin_http`, the three secrets commands). A sync
  fn under `#[tauri::command(async)]` runs on a Tokio WORKER thread, one per core, and an
  exec may wait 10 minutes, a file call reads or writes 16 MiB, removes a tree or re-hashes
  the bundle in `gate`: a few at once would stall every async command and event in the app.
  Only `plugin_proc_close_stdin` stays an `(async)` sync fn. The gate runs first INSIDE the
  closure; a `JoinError` becomes the `Err` string.
- **`plugin_exec` and `plugin_spawn` run the gate twice**: first, and again right before the
  child starts, once the login-shell `PATH` is resolved (up to 10 s on a cold cache). A
  plugin turned off in that window has already had `plugin_kill_all` run, so a child started
  after it would never be killed. The frontend closes the rest of the gap: when
  `plugin_spawn` resolves for a plugin copy the host has stopped meanwhile
  (`PluginLife.stopped`, set by `stop`/`fail`, captured by `buildApp`), `api.ts` kills the
  process at once and rejects with `the plugin was stopped`.
- **Programs run without a shell** (`Command::new(command).args(args)`), so an argument is
  never re-read as shell syntax; a plugin that wants a pipe runs `sh -c` itself. The child
  gets the login shell's `PATH` (`plugin_proc::user_path`: `<login_shell> -i -l -c` with
  `posix_path_fallback`, at most 10 s), cached 5 min, a failure retried after 30 s while
  the LAST GOOD value is kept. The cache lock is never held across the shell, and one
  caller resolves while the others take the stale value. A plugin's own `PATH` in `env`
  wins. Windows takes `UserPath`. Every child: `env_remove("npm_config_prefix")` unless the
  plugin set it, `no_window()`, and on unix `process_group(0)` + `close_inherited_fds`.
- **`PluginProcs` is the registry of every running exec and spawn** (`pN` ids for the run).
  `start` spawns AND registers under the registry lock, so a concurrent `kill_all_for` either
  sees the child or ran before it existed. One limit of 8 counts exec and spawn together
  (`too many running processes (8)`); an exec holds a thread for its whole run.
- **Pid reuse: a child is reaped ONLY under the registry lock, and its entry is removed in
  the same critical section; every signal is sent under that lock to an entry still
  present.** So a signal can never reach a pid that was reaped and handed to another
  process. Unix sends SIGTERM to the group, then SIGKILL after 3 s only if the entry is
  still registered. That is why `jobs::kill_tree` is not used on unix: it forks `/bin/kill`
  (a process spawn under the lock) and its delayed SIGKILL goes to a bare pid nobody
  checks. Windows records the pid and runs `taskkill /T /F` after the lock is released
  (`Deferred`), a millisecond window accepted to keep a spawn off the lock.
- **`jobs::close_inherited_fds` skips descriptors already marked close-on-exec.** It used
  to close them too, which closed std's own close-on-exec pipe that carries a failed
  `exec` back to `spawn()`: running a program that does not exist "succeeded" and the
  child aborted (measured with plugin `exec`). `exec` closes those itself, so nothing
  changes for the new program.
- **Every quit path kills plugin programs with `PluginProcs::kill_all_now`**: SIGKILL to
  each registered group under the lock, no grace (Windows: `taskkill /T /F`, as always).
  The four paths: `RunEvent::ExitRequested`, `quit_app` and `prepare_for_update` (lib.rs),
  beside `Jobs::kill_all`, and the clean-quit branch of `menu.rs`'s quit. TERM-then-KILL is
  no use there: the 3 s KILL thread dies with the app, so a program ignoring TERM outlived
  Conduit. `kill_all_for(id)` behind `plugin_kill_all`, which the store calls from
  `stopPluginById` (`killPluginProcesses`) when a plugin is disabled or removed app-wide.
  Accepted: a child a FINISHED program left in the background (`sh -c 'x &'`) is untracked
  once its parent is reaped, and is not killed.
- **Processes are owned per window, in the Rust registry.** An app plugin runs in every
  window, and each `PluginProcs` entry records the label of the window that started it
  (`plugin_exec`/`plugin_spawn` take the calling `tauri::Window`). A window that stops its
  copy of a plugin (files changed, re-sync, a failed start) calls `plugin_kill_window`
  (`AppPluginHost.killOwnProcesses`, once; `kill_for_window(id, label)`), which ends that
  window's processes of that plugin and leaves other windows' copies alone. A DESTROYED
  window's processes are killed (`kill_window(label)` from `WindowEvent::Destroyed` in
  lib.rs, on its own thread). Disable and remove call `plugin_kill_all`, which ends the
  plugin's programs in every window. `procRouter` (`api.ts`, a `ProcRouter`) only routes
  output to the handles THIS window holds: the `plugin-proc` event reaches every window; one
  for an unknown process is held (`HOLD_OUTPUT_MS` 2 s, an exit `HOLD_EXIT_MS` 60 s, at most
  256 per plugin) so a handle that registers after its first output still gets it.
- **curl's argument list is fixed** (`curl_args`); nothing a plugin supplies becomes an
  option. `-q` comes FIRST (curl honours it nowhere else), so `~/.curlrc` cannot add
  `--location-trusted`, `-k` or `--trace` to a request carrying secrets. `--globoff` stops
  `{a,b}`/`[1-3]` expanding into several requests. `--proto =http,https`, and
  `--proto-redir =https` for an https request: curl drops `Authorization`/`Cookie` on a
  cross-host redirect but re-sends every other header, and a downgrade would send them in
  the clear. No `-X` for GET-without-body or POST-with-body, so a POST redirected by
  301/302/303 becomes a GET as in browsers; HEAD is `--head`. The URL comes last, after
  `--`. Headers and the body travel in 0600 files (`-H @file`, `--data-binary @file`,
  never argv) in a fresh 0700 `<dataDir>/plugin-tmp/<uuid>/`, removed on every path by
  `TmpDir`'s `Drop` and swept at startup (`plugin_net::sweep_tmp` in `setup`). curl's
  stderr is drained and dropped: it can echo a URL with credentials.
- **Secrets are macOS only**: `/usr/bin/security -i`, the value hex-encoded on stdin
  (never argv), service `Conduit plugin <id>`; other platforms answer an error. **A secret
  is limited to one `security -i` line**: it reads a line into a ~4096-byte buffer and RUNS
  WHAT IS PAST IT AS FURTHER COMMANDS (measured), so a line is kept at or under `LINE_MAX`
  (4000), about 1.9 KiB of value for a short id and key (`max_secret_bytes`).
  `MAX_SECRET_BYTES` (64 KiB) is only the hard bound checked first on every platform; never
  teach it as the limit. An empty value is refused (`-w` with nothing prompts). Each
  Keychain call has a 20 s deadline: a locked Keychain can prompt nobody answers.
- **Conduit's data folder cannot be written, except the plugin's own folder**
  (`write_allowed`, run by both writes, `mkdir` and `remove`): the deepest existing ancestor
  is canonicalized, components compare case-insensitively (APFS, NTFS), both where the name
  lives and what it leads to are checked (a link in the data dir), and a `..` component
  is refused. **A write follows a symlink to its target** (`write_checked`): the target must
  pass `write_allowed` too, and the atomic temp file is made beside the target, so the link
  survives instead of being replaced by a regular file (a dotfiles-managed `~/.zshrc`).
  `remove_allowed` adds floors: the home folder, a filesystem root, any folder
  that CONTAINS the data folder. Reads go anywhere. **These are guards against accidents,
  not containment**: a plugin is trusted code with `invoke` (any command, any id, its own
  or another plugin's) and the user's rights. Do not cite them as a boundary.
- Limits (the manual's limits list is pinned to these by `skill.test.ts`):

  | What | Limit | Constant |
  | --- | --- | --- |
  | file read or write | 16 MiB | `plugin_native::MAX_FILE_BYTES` |
  | `exec` output | 4 MiB per stream | `plugin_proc::MAX_OUTPUT_BYTES` |
  | program timeout | 60 s default, 600 s max | `DEFAULT_TIMEOUT_MS`, `MAX_TIMEOUT_MS` |
  | running programs | 8 per plugin, exec + spawn | `MAX_RUNNING_PER_PLUGIN` |
  | HTTP body (response and request) | 16 MiB | `plugin_net::MAX_RESPONSE_BYTES` |
  | HTTP timeout | 30 s default, 300 s max | `DEFAULT_HTTP_TIMEOUT_MS`, `MAX_HTTP_TIMEOUT_MS` |
  | redirects | 5 | `MAX_REDIRECTS` |
  | secret value | ~1.9 KiB (one `security -i` line) | `max_secret_bytes` (computed) |

- **Tests that fork real programs are `#[cfg(unix)]`, use absolute `/bin/...` paths and run
  one at a time** behind a module-level `ONE_AT_A_TIME` (`plugin_proc.rs`, `plugin_net.rs`):
  the fork/descriptor race `tests/cli_jobs.rs` documents. No `tempfile` crate: temp dirs
  under `std::env::temp_dir()` with a uuid, removed at the end.
- **The Windows and Linux arms were never compiled locally** (only macOS was): the
  `taskkill`/`Deferred` path, `UserPath`, the `not(unix)` temp-dir and curl-kill arms, and
  the `not(target_os = "macos")` `keychain` stub that Linux and Windows both build. CI's
  matrix is the first thing that compiles and lints them.
- Design: `docs/superpowers/specs/2026-12-09-app-plugins-design.md`; the stage's plan is
  `docs/superpowers/plans/2026-12-09-app-plugins-stage-3.md`.

## Where plugin agent contributions live

An approved `app` plugin can give the coding agents in sessions skills, MCP servers and
tools. Rust: `plugins.rs` (manifest, hash), `plugin_agent.rs` (snapshot, delivery rules),
`plugin_mcp.rs` (the tools server); frontend: `src/plugins/app/tools.ts` (`checkTool`,
`fullToolName`, `agentGifts`, `toolMirror`). Example: `examples/plugins/hello-agents`;
manual: the "Giving agents skills, servers and tools" section of the plugin skill, tied to
the constants by `skill.test.ts`.

- **Manifest keys:** `contributes.skills` (folder names under `skills/`, each a `SKILL.md`;
  `MAX_SKILLS` 32, `MAX_SKILL_BYTES` 256 KiB) and `contributes.mcpServers`
  (`MAX_MCP_SERVERS` 8; stdio `command`/`args`/`env` or http `url`). App plugins only.
- **Skills are in the approval hash (`content_hash_v2`), used whenever the manifest
  declares skills OR `mcpServers`; a manifest with neither keeps v1 byte for byte.**
  Approval pins what Rust hashes, and a skill is instructions an agent obeys, so an edit
  must stop the plugin and ask again. Servers move a plugin to v2 too, so one approved
  before it declared servers is asked again. Changing the hash of every existing plugin
  would have re-asked everyone for nothing: a plugin that gives agents nothing still hashes
  as v1, and v2 is not confusable with it (a test). A skill folder that is a symbolic link is refused
  (`read_skills`): a link would pull a file from outside the folder into the approval.
- **Sessions read a snapshot, never the live folder, and the snapshot is
  content-addressed:** `<dataDir>/plugin-agent/<id>/<bundle hash>/`
  (`.claude-plugin/plugin.json` named `conduit-plugin-<id with "." as "-">`,
  `skills/<name>/SKILL.md`, and `files/<path>` for every path in the manifest's `files`,
  mode 0o700 on unix). The live folder is writable by every agent, so reading it at
  session start would hand them an unapproved skill. Approval writes `<id>/<consented hash>`;
  developer mode (`read_app_plugin`) writes `<id>/<live hash>`, the deliberate bypass
  developer mode is everywhere else. `contributors` returns, per plugin with skills or
  files, the folder for the hash `may_run` just accepted (`snapshot` only when it has skills:
  only that becomes a `--plugin-dir`; `files` when it lists files), and writes it from the
  bundle bytes in hand if it is missing (a cleaned data dir heals; a folder written before
  files were copied gets its `files/` added, the one addition ever made to an existing one). Why a hash folder and not one folder per
  plugin: with one folder, a dev reload wrote an agent's edited skill into it, the agent put
  the file back, developer mode went off, the hash matched again and every new session got
  the UNAPPROVED skill. A folder is built in a `.new-<uuid>` sibling and renamed in only
  while the target does not exist; an existing one is never renamed over or changed (one
  hash, one set of bytes). Every write and removal holds one process-wide lock. After an
  approval or a developer-mode write the plugin keeps the current hash folder plus the
  `KEEP_OLD_SNAPSHOTS` (8) most recently modified others and removes the rest, best effort
  (Windows may hold one open; `snapshots_to_remove` decides, pure and tested; non-hash names
  are the staging sweep's): a session, which can outlive an app restart in tmux, keeps the
  folder it started with as its `--plugin-dir` and may read a skill's body later, and the
  bound stops developer mode, one folder per edit, from growing without end. A running
  service's folder is always the current hash (a service restarts when the hash changes),
  so the sweep never takes it. Uninstall removes the whole `<id>/`; an approval with no
  skills and no files removes it too. The
  snapshot protects against edits in the plugins folder, NOT against a process that writes
  Conduit's own data directory: the same limit as `consentedHash` in `state.json`.
- **Which plugins may run is memoized for 2 s** (`contributors_cached`, one memo shared by
  `pty_spawn` and the tools server's `allowed`), because the answer reads every enabled app
  plugin's bundle. `plugin_agent::invalidate()` drops it at once from `approve_app_plugin`,
  `set_plugin_enabled`, `set_plugin_grants`, `remove_plugin`, `set_plugin_dev`,
  `plugin_boot_state` and `plugin_safe_restart`, so turning a plugin off counts at once. A
  new command that changes what may run must call it too.
- **Delivery is at `pty_spawn`, BELOW the re-attach check** (`PtyManager::reattach` returns
  first for a live session): it is spawn setup and is not idempotent. Claude sessions, and Command Code only
  where its worktree `.mcp.json` is written (never the shared project root); a running session never gains or loses
  a contribution. Private sessions (`silo || local_only`) get skills but NO servers and not
  the tools server; a session with its own MCP list (strict) gets neither. The tools server is added only when
  some plugin contributes at spawn and the session is one `app_control::caller_for` admits.
  The decision is `plugin_agent::spawn_plugins` (pure, tested); `pty_spawn` only gathers
  its inputs.
- **A delivered server is named `plugin-<id with every "." as "_">_<name>`.** A server name
  has no `_` (its grammar is `[a-z0-9-]`), so the last `_` splits id from name and two
  plugins cannot share a key; the prefix keeps it off every Conduit server name. It may be
  at most `MAX_SERVER_KEY_CHARS` (40) characters: `validate_manifest` refuses a longer one,
  naming it. A plugin whose id contains `..` offers none (two ids could otherwise collide;
  a `diag::warn_once` names the plugin and server). A stdio server's `command` is a bare
  program name or `${pluginDir}/<a file in "files">`, and `${pluginDir}` in
  `command`/`args`/`env` (only at the START of a value; not in a `url`) expands to the
  snapshot's `files/` folder, absolute: the APPROVED copy, never the live folder. The server
  gets `CONDUIT_PLUGIN_FILES` (that folder) and `CONDUIT_PLUGIN_DIR` (the live folder) unless
  its manifest `env` names them. A server that names `${pluginDir}` while the copy is missing
  is left out of the block (`warn_once`), never pointed at the live folder.
- **What a server runs is the approved bytes** (stage 5). Its script must be listed in
  `files` (the manifest is refused otherwise), and the agent's CLI launches the copy in the
  snapshot, on every start and reconnect for the life of the session, so an edit of the
  live folder after the hash check never runs. The limit: only LISTED files are copied and
  covered; what a listed program reads at run time (unlisted data through
  `CONDUIT_PLUGIN_DIR`, its `node_modules`, a program it starts) is not; do not claim it is.
- **The `conduit-plugins` server (`plugin_mcp.rs`) is the SIXTH.** Ports `8580..=8600`
  (the end of `CONDUIT_RESERVED`), key scope `plugins` (`url_key`), `Origin` refused first
  and then the key, before any body byte. It takes a sink, not an `AppHandle`, so
  `tests/plugin_tools.rs` runs it over a real socket. A tool the caller may not use answers
  exactly as one that does not exist (`NO_SUCH_TOOL`; a test compares them): private
  session, plugin not approved, plugin stopped.
- **Tools are served by the MAIN window.** The call goes out as the `plugin-tool-call` event
  to `main` and comes back through `plugin_tool_result`; with no main window, or the plugin
  not running there, it answers `NOT_RUNNING`. Registrations die with the page that made
  them: the main window calls `plugin_tools_reset` (ungated, `Tools::clear_all`) once at
  plugin boot before starting any plugin, and `WindowEvent::Destroyed` for `main` clears
  them too; either fails every waiting call with `NO_SUCH_TOOL`. The window mirrors its registrations with
  `toolMirror` (`tools.ts`): ONE send at a time, and a close is sent BEFORE a clear, or a
  late set would resurrect the tools of a plugin that was just stopped.
- **Never add it to `--allowedTools`.** The agent's own permission prompt for an MCP tool is
  the review, as for machines and app control.
- **Caps:** 32 tools a plugin, arguments and result 256 KiB, 110 s for a handler
  (`TOOL_TIMEOUT_MS`, frontend) inside the 120 s an agent's call waits (`CALL_SECS`), 8
  waiting calls per session and 64 overall. The name agents see is
  `mcp__conduit-plugins__<id with "." and "-" as "_">__<tool>` and must be at most 64
  characters (`MAX_FULL_TOOL_NAME`); a tool name may not contain `__` (it splits plugin from
  tool), and a description may not carry control characters other than newline and tab.
  `addTool` applies the same rules (including the 32-tool cap and C1 controls), so a bad
  definition fails in `onload`; Rust decides again on its side.
- **A change to the tool list reaches a RUNNING agent only when it next lists its tools**;
  nothing is pushed to it.
- **Unverified:** a live `claude` accepting these server and tool names and loading the
  snapshot's skills (the spawn text and the protocol are tested, no agent was run); Windows
  and Linux compile the new Rust under CI only.
- Design: `docs/superpowers/specs/2026-12-09-app-plugins-design.md` (stage 4).

## Where plugin services and git install live

Stage 5 of the plugin system: an approved `app` plugin can list extra `files` the approval
covers, keep ONE supervised background program (a "service"), and be installed or updated
from a git address. Rust: `plugin_files.rs` (the `files` grammar, the covered-program
rule), `plugins.rs` (manifest, `read_bundle`, hash), `plugin_service.rs` (registry,
supervisor, line protocol), `plugin_git.rs` (install/update); frontend: `src/plugins/app/
service.ts` (`app.service`), `PluginInstallDialog.tsx`, `sourceLabel.ts`, the Service row in
`PluginsPanel.tsx`. Example: `examples/plugins/hello-service`; spec:
`e2e/plugin-service.e2e.ts`; manual: three sections of the plugin skill, tied to the
constants by `skill.test.ts`.

- **`files` and the v3 hash.** `files` (at most `MAX_FILES` 64, 4 MiB each, 16 MiB total) is
  read through real folders only (no symlink in any component). A manifest with `files`
  hashes with `content_hash_v3` (v2's parts, then `files-v3`, then each path and its bytes,
  length-prefixed, in manifest order); one without keeps v1/v2 byte for byte, so no
  existing approval is lost. `data.json`, `.conduit-source.json` and `manifest.json` cannot
  be listed (Conduit writes the first two, and the manifest is hashed anyway); duplicates
  compare case-insensitively; a path segment may not end with `.` (Windows drops it, so two
  names would be one file). NOT hashed: `.conduit-source.json`, `data.json`, anything a
  listed program reads later.
- **The covered-program rule** (`plugin_files::program_problems`, pure; services AND stdio
  MCP servers). `command` is a bare program name found on PATH or `${pluginDir}/<a listed
  file>`; an absolute or relative path as the command is refused (it would run an unlisted
  file). `${pluginDir}` may appear only at the START of a value; `${pluginDir}` ALONE (the
  folder) is refused in args and env values, because `node ${pluginDir}` runs an unlisted
  `index.js` and `NODE_PATH=${pluginDir}` loads unlisted files; `env` may not set `PATH`.
  `${pluginDir}/<listed file>` EXPANDS to the snapshot's copy (`<dataDir>/plugin-agent/<id>/
  <hash>/files/<path>`, see "Where plugin agent contributions live"), for a service and a
  stdio server alike: what runs is the approved bytes. A program reads the copy's folder as
  `CONDUIT_PLUGIN_FILES` and the LIVE plugin folder (data, unlisted assets) as
  `CONDUIT_PLUGIN_DIR`. Trap: `--config=${pluginDir}/x` is refused with a hint to write two
  values. Not covered: a literal absolute path typed into an argument, unlisted files (a
  sibling a listed script loads must be listed too, or it is missing from the copy), and
  anything a covered program opens at run time.
- **A service is Rust's, not a window's**: it belongs to no single window, because stage 3's
  `spawn` belongs to the window that started it. It runs exactly while the plugin passes
  `plugin_app::may_run`, the launch is not a no-plugins one, and Conduit is open: closing a
  window does not stop it, closing the LAST window is the quit path, which does. Its working
  directory is the user's HOME (an empty `<dataDir>/plugin-service-cwd` when there is none),
  never the plugin folder; its PATH is the login shell's (`build` drops any manifest PATH);
  it gets `CONDUIT_PLUGIN_ID`, `CONDUIT_PLUGIN_FILES` (when it lists files),
  `CONDUIT_PLUGIN_DIR`, `CONDUIT_PLUGIN_DATA` and `CONDUIT_PARENT_PID`, which win over the
  manifest's `env`. `wanted`/`still_runnable` hand it the snapshot for the hash they just
  checked (written from the bundle bytes in hand if missing), and `build` expands
  `${pluginDir}` against it. It gets no Conduit token or address and is not an MCP server:
  a plugin that wants agents to reach it registers a tool whose handler talks to it.
- **What the person approves is shown as written, values included.** The approval dialog
  and the Plugins row show the service's command line and each stdio server's (with
  `${pluginDir}` unexpanded) and their environment as `NAME=value` (`envPairs` in
  `service.ts`, values cut at `ENV_VALUE_MAX` 80 characters, React text only). The listed
  descriptor's manifest is parsed from the bundle's own `manifest_raw` (`descriptor_from`),
  so the dialog cannot show one manifest while approving another's hash.
- **`sync` makes the registry match the rule**, and every caller must reach it: startup
  (not in safe mode), `approve_app_plugin`, `set_plugin_enabled` (via `reset_and_sync_soon`
  when enabling, so a `failed` service gets a fresh start), `set_plugin_dev`,
  `remove_plugin`, the crash-marker disable in `plugin_boot_state`, `plugin_update_git`,
  `plugin_service_sync` (the Rescan button) and the 30 s supervisor tick. Commands call
  `sync_soon` (own thread, coalesced) so none waits on a stop. A new command that changes
  what may run must call it. `restart` of a plugin with no registered service starts it if
  it qualifies (`Services::lookup`), else answers `NOT_QUALIFIED` or `NO_SERVICE`.
- **Before EVERY start, including a restart after a crash, the plugin is re-checked**
  (`still_wanted`): enabled, approved or developer mode, files unchanged, same hash the
  service was started for. The 30 s re-check is what notices an edit that no window's
  plugin code would notice (developer mode's reload runs in a window; a service does not);
  it reads and hashes every enabled plugin that declares a service, so it is skipped
  (`recheck_needed`) only when nothing is registered, the enabled set is what the last pass
  saw, and none of them declared a service. An edited plugin's old program may run up to
  30 s longer; the edited one never runs. There is no window between hashing and exec for
  listed files: the program runs the snapshot written from the hashed bytes, in Conduit's
  data directory, which agents do not write.
- **Restarts:** after 1 s, 2, 4 ... capped at 60 s (`BACKOFF_*`); a run of `STABLE_RUN_MS`
  60 s resets it; `FAIL_EXITS` 5 exits inside `FAIL_WINDOW_MS` 300 s mark it `failed` and it
  stays so until a `sync` with a reason (turning off and on, re-approval, Restart). Exit
  code 0 is still an exit.
- **Quit guarantees.** `stop_all_for_quit` / `stop_all_now` (every quit path and
  `prepare_for_update`) sets `closed` and SIGKILLs every process group, including a
  service that is mid-stop (kept in `Registry::stopping` until its stop returns). `closed`
  is checked by `start_service` under the `entries` lock, by the supervisor before every
  start, and again under `ctl` right after a spawn, so nothing starts once it is set.
  A normal stop is SIGTERM then SIGKILL after `STOP_GRACE_MS` 3 s; the child is reaped only
  under `ctl` after the rest of its group is killed, so a signal never reaches a recycled
  pid. `remove_plugin` is: disable the record (so no sync restarts it), stop and WAIT, then
  delete the folder, on the blocking pool.
- **If Conduit crashes or is force-killed, a service is not stopped at that moment.** The
  service's stdin is a pipe only Conduit held, so a service that exits on end of input is
  gone; `CONDUIT_PARENT_PID` is there to watch; Linux also asks the kernel
  (`PR_SET_PDEATHSIG`, which signals the service's MAIN process only). The manual tells
  authors to write it that way. **A survivor is killed at the next launch of the same data
  dir, not before (unix):** every spawn records `<dataDir>/plugin-services/<id>.json`
  (`{ pid, startTime }`, 0600 via `machines::write_private`; deleted when the child is
  reaped, only if it still names that pid, and by `stop_all_now`), and `start` runs
  `sweep_survivors` before the first sync: SIGKILL to the group of a recorded pid that is
  alive with the SAME start time and leads its own group (`survivor_to_kill`, pure), then
  the record goes. The start time is `ps -o pgid=,lstart=` (`observe_process`), the way
  `agent_activity` reads processes, on macOS and Linux alike. Windows records and sweeps
  nothing (no process group, no start-time reader there): a survivor runs until it exits.
- **Test seam: the supervisor takes a sink, not an `AppHandle`**, and `Timings` (defaults
  are the constants) so a test can run a stand-in shell script through start, a line each
  way, a crash and restart, stop and "the group dies with it" in milliseconds.
- **Lines and rings.** Stdout lines (`MAX_LINE_BYTES` 1 MiB; longer dropped and counted)
  go to windows as `plugin-service` events capped at `MAX_LINES_PER_SEC` 200 (extra lines
  are counted in `droppedLines` and still kept); `Recent` keeps `RECENT_LINES` 200 /
  `RECENT_BYTES` 256 KiB; stderr's last `STDERR_TAIL_BYTES` 64 KiB is the log the Plugins
  row shows (React text only). `send` queues at most `MAX_QUEUED_LINES`/`MAX_QUEUED_BYTES`
  and answers "not reading" past it. NEVER logged: a line, stderr, an argument, an env value;
  `diag` lines carry the plugin id and a state.
- **Install** (`plugin_install_git`, `plugin_update_git`; refused in safe mode). The system
  `git` clones into `plugins/.staging-<uuid>/tree`. Address: https only (any case), no
  user info (`@` before the host), no whitespace, at most 2,048 characters, and this
  computer's own addresses are refused with `That address is this computer.` (`localhost`,
  names ending `.localhost`, `127.x`, `0.0.0.0`, `::1`, `::`), and odd numeric spellings
  (`127.1`, `2130706433`, `0x7f.1`) with `Write a numeric host as four numbers, like
  192.0.2.1.`; a trailing dot is ignored). The check reads the address as TYPED: a redirect
  or a DNS name that points at this computer is not caught. Local-network addresses (`10.x`,
  `192.168.x`) are NOT refused. Argv: `-c core.hooksPath=<empty folder>` (a clone would run
  post-checkout), `-c protocol.allow=never -c protocol.https.allow=always` (git's own
  allow list, so it also holds on a REDIRECT to ssh/git/file), `-c credential.helper=` and
  `GIT_TERMINAL_PROMPT=0`/`GIT_ASKPASS=` (a repository needing a sign-in fails with a
  plain sentence, never a prompt), `core.fsmonitor=false`, `core.symlinks=false` (a link
  arrives as a text file; the real list is read from `ls-tree`), `submodule.recurse=false`,
  `core.autocrlf=false` (the hash is over these bytes), LFS filters off; then `clone --depth
  1 --single-branch --no-tags --no-recurse-submodules [--branch <ref>] -- <url> <dir>`, one
  argv entry after `--` so the address never reaches a shell. The environment is cleaned of
  every `GIT_*` variable and given an empty HOME for the clone, with `GIT_CONFIG_GLOBAL`
  an empty file and `GIT_CONFIG_NOSYSTEM`, so neither the user's config nor Conduit's own
  env steers git (`scrub_env`, tested through `Command::get_envs`, never by planting
  variables with `std::env::set_var`, which would reach every test in the binary). `CLONE_SECS` 120 limit; while git writes, more than
  twice `MAX_TREE_BYTES` or twice `MAX_TREE_FILES` entries kills it (`TOO_LARGE`). git's
  last stderr line is shown only after `scrub_addresses` and `clean_text`.
- **Tree checks before anything is put in place:** `.git` removed; refused if it holds a
  symlink, a non-file/folder, more than `MAX_TREE_FILES` 5,000 entries or
  `MAX_TREE_BYTES` 64 MiB; `manifest.json` at the root must parse and validate; its id
  must not belong to an installed plugin. **Install never replaces** (`place` checks, then
  renames, then re-reads the manifest). `.conduit-source.json` (url, ref, commit,
  installedAt; shown as `source` on the descriptor) is written into the folder and is not
  hashed or executed.
- **The plugin arrives OFF and unapproved** (no record), and install runs nothing of it. A
  record whose folder is gone is stale and is DROPPED before the install, never reused
  (`install_for_store`): an old approval must not cover new files under the same id.
  **An update changes nothing until the files are about to be replaced**: a failure in the
  download or the checks leaves the plugin as it was, on if it was on. Only then
  (`update_for_store`, the `before` step) it turns the plugin OFF, clears developer mode and
  stops its service, for every kind of plugin, so the new code needs the approval dialog
  again; it keeps `data.json`. A failure after that point puts the old folder back and leaves
  it off, and the error ends with `TURNED_OFF` ("The plugin was turned off; turn it on
  again to keep using the old version."). `updatePluginFromGit` stops the plugin's window code in
  the calling window first. Leftover `.staging-*` and `.old-*` folders are swept at startup
  (an `.old-*` whose plugin is missing is put back). There is no agent tool for installing.
- **Unverified:** the Windows and Linux arms of the service and git code compile under CI
  only and nothing there has run a service; no real remote has been tried (redirects, slow
  hosts, huge repositories; only local repositories); nothing was tried against a live
  `claude` with a plugin service's MCP-style pieces, nor a live `claude` launching a stdio
  server from the snapshot's `files/`; the 30 s re-check's cost with many plugins is
  unmeasured; the startup sweep on Linux (`ps -o lstart=` from procps) has only CI behind
  it. `e2e/plugin-service.e2e.ts` passed 6 of 6 for its author after the in-page script fix;
  its assertion that the service runs the approved copy, not the live folder, was added
  later and has not been run.
- Design: `docs/superpowers/specs/2026-12-09-app-plugins-stage-5-design.md`.

## Where the continuity panels live

Two READ-ONLY Activity segments (Decisions, Messages) mirror continuity's running memory
for the active project. Conduit never writes that database — continuity owns every write.

- Rust: `continuity_read.rs` owns the path + read-only open (board presence/handoffs);
  `continuity_feed.rs` reuses both for the panels (decisions + messages).
  `feed_for_project` degrades to `available: false` on a missing DB, a drifted schema, or a
  continuity install that has never run — the tabs then do not render at all.
- Scoping is two allowlist arms, never a prefix or wildcard: `agent_label IN (this
  project's Conduit session ids)` — exact, because `pty.rs` sets `CONTINUITY_AGENT_ID` to
  the session id, and it rides `build_script`'s export line (`continuity_env`), because
  `cmd.env` alone dies at the tmux server and the rows were attributed through the checkout
  fallback — plus `cwd_hash IN (sha256(git toplevel)[..16])` for sessions started
  outside Conduit in the same checkout. Do NOT canonicalize the toplevel: continuity hashes
  git's raw output, and `/tmp` vs `/private/tmp` would break the match.
- **Continuity's coordination surface is global; only authorship is project-bound.**
  `message_send` fans out to EVERY live session and `decision_write` fans out as a message,
  so another repo's traffic legitimately lands in this project's inbox (scoped by recipient)
  while its decisions do not (scoped by author). That asymmetry is intended: `FeedMessage.foreign`
  is set in `read_messages` when the SENDER is outside the scope set, and the panel dims and
  badges those rows. The projection decides it — the UI never re-derives scope.
- UI: `ContinuityPanels.tsx` (rows + detail modal), segments in `ActivityTab.tsx`, state in
  `store.ts` (`continuityFeed`), polled at 4 s by `hooks/useContinuityFeed.ts` —
  deliberately separate from `useBoard`'s 1.5 s poll and its `board_enabled` gate.
- **The bundled plugin dir must lose its `\\?\` prefix before it reaches `--plugin-dir`.**
  Tauri's resource resolver canonicalizes, and on Windows that yields a verbatim path; it
  becomes `CLAUDE_PLUGIN_ROOT`, and the plugin's own `hooks.json`/`.mcp.json` join it as
  `${CLAUDE_PLUGIN_ROOT}/scripts/<x>.mjs`. Node cannot resolve a main module under a verbatim
  root — `realpathSync` splits the root as `C:` and lstats it — so every hook and the MCP
  server died with `EISDIR … lstat 'C:'` before running a line, and only the `Stop` hook was
  visible. `continuity::strip_verbatim_prefix` is the fix; it is deliberately not
  `#[cfg(windows)]` so both CI legs test it. Dev builds never reproduce this: the
  `CARGO_MANIFEST_DIR` fallback is not canonicalized. A debug build takes that source tree FIRST
  (`continuity::pick_plugin_dir`): unbundled, the resource folder can resolve to the installed
  app's, and a dev build's sessions then got the installed version's skills.
- **A private session never gets Continuity** (`continuity::continuity_enabled` takes
  `private`, `silo || local_only`, and `lib.rs` skips the Node probe for one). Continuity's
  database is shared by every session that loads the plugin, so what a private session wrote
  there would be readable by the others. A session marked private after it started keeps
  the plugin until its next start.
- **A private Claude session runs with Claude's auto memory off** (`pty::private_session_env`,
  `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`), because that memory is per repository and shared by
  every session in it. It rides the export line; `cmd.env` gets it only when the spawn is
  NOT under tmux (`private_client_env`), because a tmux server keeps the environment of the
  client that started it and would hand the switch to every later session. Not yet checked
  in a running session (owner's live check, memory build run file). A private Codex session
  runs with Codex's memories off (`agent::codex_memory_overrides`).
- Design: `docs/superpowers/specs/2026-08-14-continuity-panels-design.md`.

## Where the Continuity view lives

A per-project center overlay (`CenterMode` `"continuity"`, ⇧⌘K) drawing sessions as derived
animal avatars linked by the Continuity messages they exchange, plus Claude Code
`AskUserQuestion` prompts answered from a card. Conduit still never writes continuity.

- **Questions ride a BLOCKING hook, and every failure is `{}`.** `hooks.rs`'s `/ask` route +
  `asks.rs`. The protocol was pinned empirically (claude 2.1.293): `allow` + `updatedInput`
  with `answers` answers the question; an empty object makes the TUI menu appear. The three
  ceilings are ordered and a test pins it: `ASK_CEILING` 600 s < curl `-m 650` < hook
  `timeout: 660` — the default hook timeout is 60 s, so dropping the entry's `timeout` would
  silently kill every card after a minute.
- **The gate is closed unless a card can be seen** (`set_ask_gate`, `asks.ts askGateOpen`):
  the Continuity view enabled AND (view open or a Conduit window focused). A connected,
  authenticated remote phone also holds a non-private session's questions and permissions
  (`hooks::holder_for`; see "Where the mobile bridge lives"), gate closed or not. The same
  `settings.local.json` is read by a `claude`
  the user runs by hand in that checkout; it posts `session=unknown` and is answered `{}` at once.
- **Hand-off is to the session's own terminal** (`askShouldHandOff`), and `ask_answer`
  returning `false` means "already answered there" — not an error.
- **The card's answer model is Claude's, not ours.** Answers are numbered (keys 1–N); a
  `(Recommended)` label suffix becomes a tag; multi-select is checkboxes with "Send K";
  "Something else…" is a free-text answer. The card opens on whichever side of the avatar is
  clear, and a sent answer shows a short "Sent to <name>" before it goes. Keys that belong to
  the graph stay with the graph while a card is open.
- **Identity must cross tmux.** `CONTINUITY_SESSION_ID`/`CONTINUITY_AGENT_ID` ride
  `build_script`'s export line (`continuity_env` in `pty.rs`), never `cmd.env` — the tmux
  server keeps its own environment. Without it every Conduit session appeared TWICE in the
  graph (once as itself, once as a checkout-hash stranger). Rows written before that fix carry
  the unsalted worktree `cwd_hash`; `continuity_graph.rs` folds them into the owning session
  by worktree path, unless two sessions share the path (then it cannot tell and leaves them).
- **`continuity_watch.rs` polls `PRAGMA data_version`**, which moves only on another
  connection's commit; only `messages` has a cursor because only a new message is a pulse.
- **Avatars are derived** (`avatarId.ts sessionAnimal`), never stored — same rule as
  `projectAccent`.
- Canvas and Board are opt-in (`canvasEnabled`/`boardEnabled`, default off);
  `centerViews.ts` owns the gating and the three-way exclusion — callers no longer close
  the canvas themselves.
- E2E: `e2e/continuity-view.e2e.ts` (+ `continuityFixture.ts`) drives the real window; the
  harness gives every spec its own `CONTINUITY_DB_PATH` so none READS the developer's real
  DB. It does not stop one WRITING it: the vendored plugin's hooks/MCP server take their DB
  path from `${user_config.dbPath}` (default `~/.continuity`), not from Conduit's env, so a
  spawned `claude` in a git repo records into the real DB. This spec is safe only because
  its project is a fresh non-git `mkdtemp` dir. No `sqlite3` CLI → the spec skips itself.
- **`continuity_watch.rs` re-opens a replaced DB.** An open connection pins the old inode
  and `data_version` keeps answering from it, so the watcher compares the path's
  (dev, ino) every ~10 s on unix and blindly re-opens every ~30 s on Windows. The cursor
  survives a re-open (no history storm, no lost pulse).
- **`continuity_graph`/`continuity_tables` are async commands on the blocking pool**, and
  `project_toplevels` is memoized 30 s per (project, dir list) — one `continuity-changed`
  fans out into several reads, each forking `git rev-parse` per worktree. The frontend
  refetches are debounced with a 3 s ceiling (`debounce.ts`) so a steady stream still refreshes.
- **An ask for the terminal already in front of the user never becomes a card**: `App.tsx`
  `admitAsk` hands it off before `addAsk`. Listeners are registered before the
  `ask_pending` catch-up, and the "moved to the terminal" toast is for timeouts only.
- **Tables read through `continuity_tables.rs`, scoped by the same `resolve_session_ids` as the
  map, and refetch on `continuity-changed`.** Task "open" means status is not `completed` or
  `released` AND the claim is not past `expires_at`; continuity has no `expired` status, so
  expiry is computed on read and shown as expired, never written back.
- Design: `docs/superpowers/specs/2026-10-12-continuity-view-design.md`.

## Where Command Code lives

A sixth agent (`npm i -g command-code`), fronting ~58 models from one subscription.

- **The binary is `cmd`, which is unusable on Windows.** Use `agent::COMMAND_CODE_BIN`,
  never a literal: it is `cmdc` on Windows and `cmd` elsewhere, matching Command Code's own
  `getBinaryCommand()`. A bare `cmd` on Windows resolves to System32's shell, and Conduit
  spawns sessions as `cmd.exe /K "cd /d <dir> && <agent>"` -- so it would open a nested
  command interpreter instead of the agent.
- **Hooks:** `hooks::command_code_profile()` -> `.commandcode/settings.local.json`. Command
  Code implements Claude's hook SCHEMA, so the generic installer carries over, but it fires
  only FOUR events (`PreToolUse`/`PostToolUse`/`Stop`/`SessionStart`). Do not add Claude's
  others -- they would be dead keys in a file Conduit does not own. Consequence: no `prompt`
  verb, so a session reads `running` from its first tool call, not the keystroke.
- **Resume:** there is no `--session-id` to pin Conduit's id, so Command Code's own
  `session_id` is captured from the `SessionStart` hook body into
  `Session.agent_conversation_id` and replayed as `--session <id>`. This looks like agy's
  problem and is NOT: the payload and the hook URL carry both halves of the mapping in one
  request, so no baseline or filesystem scan is involved. `source != "resume"` is what lets a
  stale id be replaced instead of pinned forever.
- **Usage:** `commandcode_usage.rs` reads `api.commandcode.ai/alpha/billing/credits` with
  the key from `~/.commandcode/auth.json`. **Not `/alpha/usage/summary`** — that answers
  200 with a billing-period COST report (`totalCost`/`totalTokens`, no caps), so reading the
  quota from it misses on every poll and empties the meter. The caps are nested under
  `windowLimits` (`fiveHour`/`weekly`, each `used`/`cap`/`resetAt`); the parser accepts a
  bare top-level pair too, so the next move of this `/alpha/` surface degrades rather than
  blanks. `/alpha/` is an internal surface and WILL move, so
  every field is optional and an unknown shape degrades to `source: "unavailable"`.
- **Accounts:** an account's `config_dir` is `.claude`-rooted (see `default_profile_dir`),
  so a Command Code-tagged account hands the adapter a path Command Code cannot use — it
  has no config-dir override variable. `agent::command_code_profile_dir` is the ONE place
  that decides which profile such an account resolves to (its own `.commandcode`, else the
  ambient one), and both `command_code_profile_env` (spawn) and `commandcode_usage::auth_dir`
  (the meter) derive from it. They disagreed once: the session ran ambient while the meter
  looked inside `.claude`, found no `auth.json`, and dropped the account from the usage bar.
  Consequence worth knowing: tagging an account for Command Code does NOT yet give it a
  separate login — it inherits the ambient one.
- **Orchestration:** Command Code is a Tier-1 fleet agent, and the thing that makes it one is
  `ProviderAdapter::project_mcp_config_rel_path` -> `.mcp.json`. It has no `--mcp-config`
  flag, but it loads MCP servers from its CWD, and a fleet worker's CWD is its own worktree
  -- so `fleet::write_project_mcp_config` drops the same session-scoped fleet MCP server a
  Claude worker gets as a FILE instead of a flag, and that is what buys `fleet_result` +
  the mailbox. Two constraints hold it together: it is written ONLY on the Conduit-driven
  worktree path (the shared project root would hand every session in the project the same
  session-scoped URL, and drop an untracked file into the user's checkout), and the worker
  must be TOLD it has the tools -- `hooks::write_worker_brief_context` appends the brief to
  `AGENTS.md`, because there is no `--append-system-prompt-file` here. The capability card's
  `structuredResult`/`mailbox` claim is pinned to that seam by a test; if the seam goes, the
  card must go back to Tier 2 rather than lie to the router.
- **Models:** `model_for_tier` covers Command Code, and its ids are copied from
  `routing::default_routes` -- one opinion per agent, and a test fails if the two drift.
  `cheap` is `deepseek/deepseek-v4-flash` (its own default), NOT a Claude model: routing a
  fleet's mechanical work through Claude-on-Command-Code spends a frontier budget on exactly
  the work the capability card says not to. `fleet_spawn` also takes an exact `model`, which
  wins over the tier -- three tiers cannot name a 58-model catalogue. It is applied via
  `store.set_session_model`, not `set_session_trust`, which carries no `model` field.
- **Config GUI:** `commandcode_config.rs` + `CommandCodePanel.tsx` patch
  `~/.commandcode/config.json` behind a Rust-side allowlist, preserving unknown keys, backing
  up once, merging `featureModels` key-by-key, and refusing a file that does not parse.
  It never writes `settings.json` (team-committed, and its `hooks` key belongs to the hook
  installer).
- Design: `docs/superpowers/specs/2026-08-23-command-code-agent-design.md`.

## Where Hermes Agent lives

A seventh adapter (Nous Research, `hermes`), and the first one that arrived with a SUPERSET
of what Conduit needs rather than a subset. Every flag below was verified against the
installed CLI (`hermes --help`, `hermes chat --help`) and its own source, not from docs.

- **Resume is PINNED, not captured.** `hermes chat -c <session-id> --create-if-missing`
  means "resume the session titled `<id>`, creating it if absent", so the first spawn and
  every later one are the SAME command. agy and Command Code both need their chosen id
  scraped back after the fact; Hermes needs nothing, so **`Session.agent_conversation_id`
  is deliberately unused by this adapter**. Do not wire it in later "for consistency" --
  having nothing to capture is the feature.
- **Its config arrives as a MANAGED-SCOPE OVERLAY, never by editing the user's files.**
  Hermes has no project-scoped config; `hooks:` is read only from the profile's
  `config.yaml`, which is machine-wide -- writing there is the exact failure
  `hook_target_is_user_level` prevents for Claude. `HERMES_MANAGED_DIR` names a directory
  whose `config.yaml` is deep-merged PER LEAF on top of the user's, is read from the
  PROCESS env (so it is per-spawn), and is fail-open. `hermes.rs` writes
  `<dataDir>/hermes/<session_id>/config.yaml`; `remove_managed_config` reaps it with the
  session.
- **`on_session_end` is NOT the end of the session.** It is fired by
  `agent/turn_finalizer.py` ("run_conversation() runs once per message") and is the analogue
  of Claude's `Stop` -> verb `stop`. The real session boundary is `on_session_finalize`
  (`cli_session_mixin.py`) -> verb `sessionend`. Hermes' own telemetry agrees
  (`finish_task` vs `close_session`). Swapping them leaves every session reading `running`
  until the 20-minute stale watchdog, and fires `sessionend` after every turn.
- **Hooks run with `shell=False`** (`shlex.split`), so the POSIX and cmd.exe hook command
  forms are both wrong here -- no `${VAR}`, no redirection, no `|| true`. It is bare argv,
  and the session id is BAKED IN rather than read from the env. Consequence: no equivalent
  of Claude's endpoint-file layer that re-reads the live port at hook time.
- **The API key MUST ride the provider's OWN env var**, never a Conduit-private one.
  `hermes::key_env_var` maps preset -> `OPENROUTER_API_KEY` / `LM_API_KEY` /
  `OPENAI_API_KEY`. The first cut wrote `api_key: "${CONDUIT_HERMES_APIKEY}"` into the
  overlay, trusting its documented `${VAR}` expansion. The overlay IS applied (provider and
  base URL resolve from it), but Hermes' credential resolver never reads `model.api_key`
  from process env, so `resolve_runtime_provider` returned `api_key: ''` and the interactive
  startup gate offered its "no inference provider is configured" wizard over a fully
  configured endpoint. Measured: `CONDUIT_HERMES_APIKEY` -> `READY: False`,
  `OPENROUTER_API_KEY` -> `READY: True`. Do NOT set `OPENAI_BASE_URL` alongside it --
  `hermes_cli/main.py` reclassifies a resolved `openrouter` as `custom` when it is present.
- **A key is handed over ONLY when an endpoint is configured.** Hermes INGESTS an env key
  into its credential pool (`auth.json`), so a key passed to a session with no endpoint
  would register a credential for a provider the user never picked. It stores a
  `secret_fingerprint` + `source: env:<VAR>`, never the secret itself.
- **`pre_approval_request` is what buys the `needsInput` badge** Command Code never got:
  its payload carries no `notification_type`, and `status_rules::notification_status` reads
  an absent type as the legacy `needsInput`. `post_approval_response` -> `pretool` clears it.
- **`hooks_auto_accept: true` lives in the overlay, not in a flag.** Hermes prompts for
  consent per `(event, command)` and a spawn has no TTY to answer. `--accept-hooks` /
  `HERMES_ACCEPT_HOOKS=1` would auto-approve every hook in the MERGED config, including the
  user's own; scoping it to the overlay keeps the widening in a file Conduit owns.
- **Effort is spelled `--reasoning`.** That is why `ProviderAdapter::effort_flag` exists --
  an unknown flag does not degrade, it makes argparse exit and the session fall through to
  its bare `|| hermes chat` with the effort silently lost.
- **Accounts redirect `HERMES_HOME` only**, not `HOME` -- Hermes documents a config-root
  override, so the blast radius is one variable instead of the whole home. `hermes_home_dir`
  is the ONE place a `.claude`-rooted account resolves to a Hermes home (the Command Code
  trap: spawn and meter disagreed once and silently emptied the usage bar).
- Tier 2 on arrival, and the card says so: `hermes mcp add` works, but nothing has verified
  a Hermes worker against Conduit's fleet MCP server the way OpenCode's spike did, so
  `structuredResult`/`mailbox` stay false rather than lying to the router.
- Design: `docs/superpowers/specs/2026-09-19-hermes-agent-and-provider-routing-design.md`.

## Where Conduit Code lives

An eighth adapter (`npm install -g @conduitcode/cli`, binary `conduit-code`), and the first
agent that reports to Conduit by itself instead of through a hook file Conduit installs.
Flags were read from `conduit-code --help` and its argument parser (0.1.1), which is
STRICT: an unknown flag or a stray positional makes it exit.

- **Conduit writes no file for it.** No `hooks_profile`, no `plugin_profile`, nothing under
  `~/.conduit` (machine-wide, and the CLI never reads `~/.claude`). The CLI finds the hook
  server from the env every session already gets (`CONDUIT_SESSION_ID`, `CONDUIT_HOOK_PORT`,
  `CONDUIT_HOOK_ENDPOINT`) and POSTs the lifecycle verbs to `/hook` itself.
- **Resume is CAPTURED, like Command Code.** There is no `--session-id`; the id arrives in
  the CLI's own `sessionstart` body and lands in `Session.agent_conversation_id`.
  `hooks::captures_conversation_from_sessionstart` is the one predicate for both agents.
  The id is the PROVIDER's session id, announced only once the first turn is under way,
  so a session quit before its first prompt has nothing to resume; and `--resume` continues
  Claude-backed sessions only (another target warns and starts fresh).
  There is deliberately NO scan of `~/.conduit/sessions`: a CLI too old to report starts
  fresh every launch and shows no status ring, and nothing errors.
- **`supports_worktree` is false and must stay false.** That flag means "takes Claude's
  `--worktree`", which `pty.rs` then appends; the strict parser rejects it. A fleet worker
  still gets a Conduit-made worktree as its cwd.
- **No prompt reaches it at spawn.** The CLI takes no prompt argument, so `build_invocation`
  drops `prompt_arg`. A dispatched brief has to be sent afterwards; the capability card
  says so, and that is one reason it is Tier 2.
- **`--trust` is never passed.** Trusting a repository is the user's call. Until they do,
  the CLI ignores the repo's `.mcp.json`, which is the other reason for Tier 2.
- **The npm package also installs a bin named `conduit`**, the name of Conduit's own CLI
  shim. Both keep it and route by first argument; see "Where the shared `conduit` name
  lives". The adapter only ever names `conduit-code`, which never hands a call on.
- Design: `docs/superpowers/specs/2026-11-20-conduit-code-agent-design.md`.

## Where per-agent model endpoints live

One agent, one endpoint: `ProviderSettings` (`store.rs`), stored as
`agent_providers: HashMap<AgentId, ProviderSettings>`. This generalizes the single
`OpenCodeSettings` slot, and OpenRouter joins the local servers as just another preset --
the same `@ai-sdk/openai-compatible` provider serves `https://openrouter.ai/api/v1` exactly
as it serves Ollama.

- **`PersistState.opencode` is KEPT and mirrors `agent_providers[OpenCode]`**, the same
  contract `default_account` has with `default_accounts[Claude]`. On load an
  `agent_providers` with no OpenCode entry adopts the legacy block. This is not tidiness:
  an unreadable `state.json` costs every running session (see the orphan sweep), so a
  downgrade must still find OpenCode's endpoint where it left it.
- **`pin_local` kept its wire name and lost its guarantee.** It emits
  `enabled_providers: ["conduit"]` -- "use only this endpoint", which under a local preset
  also means "nothing leaves the machine" and under OpenRouter does not. So it is NO LONGER
  the trust-boundary test: `ProviderSettings::is_local()` is, and a `local_only` session
  (private mode on or off) with a non-local endpoint has its routing DROPPED rather than
  honoured (both the Hermes and OpenCode spawn branches in `lib.rs`). Renaming the key
  would have silently reset the setting for everyone who had it on.
- The same rules exist in TypeScript in `src/providers.ts` -- standalone because `store.ts`
  cannot be imported under the node-env vitest, re-exported from the store so call sites
  keep one import path. `providers.test.ts` pins them. They must not fork from Rust's.
- **An agent reads its endpoint ONCE, at process start**, so "apply without restarting"
  can only mean Conduit restarts the session for you. `ModelPanel` does that when the
  session is IDLE and waits when it is mid-turn -- restarting a running agent throws away
  the work in flight, which is a worse surprise than a button.
- **`key_for_endpoint` is scoped by AGENT first, then URL.** Two agents may legitimately sit
  behind the same base URL (OpenRouter on both OpenCode and Hermes) with different keys; a
  URL-only match returned whichever the hash map yielded, which surfaces as an
  unexplainable invalid-credentials error.
- **`parse_openai_models` speaks three dialects**: vLLM's `max_model_len`, OpenRouter's
  `context_length`, and neither. Reading only vLLM's left all 400+ OpenRouter models with no
  context, price or tool flag -- exactly what the picker ranks on. `tools` comes from
  `supported_parameters`; its ABSENCE stays `None` ("unknown"), never `Some(false)`, because
  `pickable` treats an explicit false as disqualifying.
- **UI: one editor, two scopes.** `EndpointEditor.tsx` is the per-AGENT form, used by both
  Settings -> Model endpoints (`EndpointsPanel.tsx`) and the per-SESSION Model section of the Session tab
  (`ModelPanel.tsx`), so the two cannot drift. That section is session-scoped by
  construction and renders only controls the selected agent actually supports; with no
  session selected it shows a placeholder, never the global defaults -- it answers "what is
  THIS session running", and defaults there would make the answer a guess.
- `key_for_endpoint` (`local_llm.rs`) now searches every configured agent endpoint instead
  of only OpenCode's. The anti-oracle property is unchanged (an unrecognized URL still gets
  no key); hard-coding OpenCode's slot would have sent no key at all once a second agent
  had an endpoint.

## Where the money meter lives

`openrouter_usage.rs` + `usageRows::openRouterRow`. Every other meter measures a
SUBSCRIPTION -- a rolling window with a cap, where the number is "what fraction have I
burned". OpenRouter is prepaid credit, and that difference is structural, not cosmetic.

- **`UWindow.money` exists because a fraction cannot express it.** `GET /api/v1/key` reports
  `usage` plus a `limit`/`limit_remaining` that are **null for an uncapped key -- the normal
  state on a funded account**. With no cap there is no denominator, so the row sets
  `used: 0`, the panel draws NO bar, and the label reads "$12.40 spent". Never invent a
  ceiling to get a percentage: the provider explicitly declined to give one.
- **`quota` is `limit != null`.** An uncapped key gates nothing, so `rowHealth` reports
  `remaining: null` (unknown) rather than a confident 100% -- the same rule agents with no
  usage API already follow. Treating it as full would route work at an account with no
  money in it; treating it as empty would stop routing at one that has.
- **Keyed per AGENT** (`openrouter:<agent>`), not per account: two agents may hold two
  different keys against the same provider, and one account key would collapse them.
- Polled on the SLOW (5 min) tick with the other network reads. Prepaid credit only moves
  when a turn completes; a per-minute poll would spend requests watching a static number.
- **`visibleWindows` reads `show[kind] !== false`, not a truthy test.** Prefs persist per
  machine, so a prefs object written before a window kind existed has `undefined` for it --
  a truthy test hides a newly added meter from exactly the people already using the app,
  who never learn there is a switch to turn on.

## Where live model switching lives

`ProviderAdapter::model_switch_command` + `lib.rs`'s `switch_session_model`.

- **A restart is the FALLBACK, not the mechanism.** Model, endpoint and credentials are read
  once at process start, so Conduit cannot push a change into a running agent -- but every
  mature TUI here already solves that for itself with a slash command, and driving the
  agent's OWN command preserves the conversation by construction. Restarting applies the
  same model and throws away the context that motivated the change, which is exactly wrong
  for a task-driven "drop to a cheap model".
- **Returning `None` is a real answer.** OpenCode's `/models` opens an interactive picker
  and takes no argument, so its adapter reports None and the caller restarts. Do NOT invent
  a command: an unrecognized slash command is pasted into the composer as literal text and
  sits there, which reads to the user as "nothing happened".
- Claude gets `/model <name>` ONLY -- no provider (it has none) and no effort (a launch
  flag). Appending either hands its slash parser flags it rejects. Hermes takes all three in
  one command (`/model <m> --provider <p> --reasoning <e>`), session-scoped by default;
  `--global` is deliberately never sent, because a task-driven switch must not rewrite the
  user's `config.yaml` default.
- The choice is PERSISTED before it is sent, so a later restart or a `session_budget` reap
  comes back on the model the user picked rather than the one the session launched with.
- **Every configured endpoint is written into the agent's config, not just the active one.**
  `/model --provider` can only reach providers ALREADY in the config, so one endpoint per
  agent left the provider half of a live switch unreachable. See "Where the endpoint pool
  lives" below.
- **What Apply does is `applyPlan`** (`modelApply.ts`, pure, tested): a stopped or parked
  session only stores the choice for its next start (Apply once started it), a busy agent
  waits, an idle one restarts through `restartSession`.

## Where the endpoint pool lives

An agent has a LIST of endpoints (`PersistState.agent_endpoints`) and one of them is ACTIVE
(`agent_providers`, unchanged). The pool exists for one reason: an agent's own
`/model --provider` only reaches providers already present in its config, so a session that
launched against Ollama could never be moved to OpenRouter without a restart -- which throws
away the context live switching exists to preserve.

- **`#[serde(default)]` and seeded on load** (`seed_endpoint_pool`, pure/tested). A
  `state.json` written before the pool has an active endpoint and no pool; without the seed
  the list renders empty beside a session demonstrably talking to something, and the first
  write drops the endpoint in use. An agent that already HAS a pool is left alone -- newer
  state wins, the same rule `adopt_legacy_opencode` beside it follows.
- **`set_provider_settings` rewrites the pool entry that WAS active** rather than appending.
  Appending forks the endpoint: the pool keeps the old values and `endpoint_pool` adds the new
  ones beside them, so one endpoint appears twice and the stale copy is still offered as
  somewhere to switch to. Matching on the NEW url instead leaves a renamed endpoint as a ghost.
- **Keys are per (agent, BASE URL)**, not per agent (`key_slot`). A pool routinely holds a
  keyed cloud endpoint beside a keyless local one, and may hold two cloud endpoints with two
  keys; collapsing them onto the agent hands one endpoint's key to another, which surfaces as
  an unexplainable 401. The one exception is `promote_unbound_key`: a key typed BEFORE any URL
  exists lands in the agent's empty slot and is moved onto the first endpoint it gets. That is
  deliberately NOT a general "follow the active endpoint" rule -- that would carry a cloud key
  onto a local server the moment the user switched preset.
- **Hermes reaches them through a `providers:` MAP in the managed overlay**, one entry per
  pooled endpoint keyed `conduit-<preset>`, each naming its own `key_env`. Verified against the
  installed CLI, not docs: `providers:` merges per leaf, `get_compatible_custom_providers`
  normalizes the entries, and `custom_provider_slug` derives a stable `custom:<key>` slug from
  the entry KEY -- which is what `/model --provider` takes. A Conduit-private variable is
  CORRECT here and does NOT contradict `key_env_var`'s warning: that failure was
  `model.api_key: "${VAR}"`, a mechanism the credential resolver never consults, whereas a
  `providers:` entry NAMES its variable and is read with `get_secret_str`. A test pins the slug
  and env-var format, because a drift makes `/model --provider` silently reach nothing -- the
  switch is accepted and the endpoint does not change.
- **The silo filters the POOL, not just the launch endpoint.** A local-only session (private
  mode on or off) gets only local endpoints written into its config; otherwise the launch-time
  `is_local()` check is decoration, because the agent is one slash command away from routing
  siloed work through OpenRouter.
- **A live switch persists `Session.provider`.** `/model --provider` moves the running
  process, but the next start reads the AGENT's active endpoint -- so without the pin a
  restart silently moves the session back, with a model pinned that the original endpoint may
  not serve. `session_endpoint` resolves it, falling back to the active endpoint when the
  pinned slug names nothing (a deleted endpoint must degrade to "the normal one", never to
  "no endpoint at all").
- **`add_session` takes `provider`, resolved by `resolve_provider_slug`.** A caller types what
  it knows (`openrouter`); the stored pin must be the slug `pooled_provider_slugs` produces or
  `session_endpoint` never matches it. Both spellings resolve, and an unknown name passes
  through rather than being dropped. It rides the CREATE call for the same reason `model` does
  -- set afterwards, the terminal has already spawned.
- **`ProviderAdapter::pooled_provider_slugs` is the seam**, and all-`None` is a real answer:
  OpenCode's `/models` takes no argument, and every other agent reads its endpoint once at
  process start. An invented slug would render an enabled chip that silently does nothing.
- UI: the pool list in `EndpointsPanel.tsx` (clicking a row makes it active, which is also
  what points the editor below at it -- two ways to edit one endpoint is how the two end up
  disagreeing), and the endpoint chip row in `ModelPanel.tsx`, which carries the endpoint's
  OWN pinned model across: a model id served by Ollama is not one OpenRouter serves.

## Where spawn conditions live

`OpenRequest` gained `provider`/`model`/`effort` (`cli_open.rs`), carried by both shims, so
ONE agent can launch another under conditions it chose -- a Hermes session on a local model
starting a worker on OpenRouter.

- All three are `#[serde(default)]`: the shim is GENERATED and an older installed one sends
  only `path`+`agent`. Without that, every `conduit .` from a stale shim would 400. A test
  pins it.
- `parse_open` stays purely the security boundary (token, origin, body size) and does NOT
  validate them -- whether "gpt-9" is a real model is a question only the agent can answer.
  The FRONTEND re-checks the agent id against `AGENTS` before spawning, the same rule
  `decisionRoute` follows: `AgentId`'s lenient deserialize would otherwise spawn Claude
  under an invented name.
- The model rides in `addSession` rather than being set afterwards, so the session is
  created WITH it instead of being corrected after its terminal has already spawned.

## Where the agent profile panel lives

`agent_profile.rs` + `AgentPanel.tsx` -- the Agent profile section of the Session tab. The Model section answers "what is this
running on"; this answers "what does it know and what can it reach".

- **Adaptive, and an empty section is OMITTED rather than drawn empty.** Agents expose very
  different things, and a blank "Memory" heading reads as "this agent forgot everything"
  rather than "this agent has no such concept". Rust returns only sections it could fill.
- **Sections come from whoever holds the data.** Hermes' memory/skills/MCP are files, so
  Rust reads them; Claude's MCP registry is localStorage, so the frontend composes that
  section itself. The frontend skips its own MCP section when Rust already supplied one, so
  an agent is never listed twice under two sources.
- Hermes' three memory documents are listed SEPARATELY (`SOUL.md` = what you told it,
  `USER.md` = what it inferred about you, `MEMORY.md` = what it remembered). Merging them
  would hide the inferred one, which is the one worth checking.
- **MCP is read from `config.yaml`, not `hermes mcp list`** -- the CLI costs a Python
  process start (seconds) and this panel refreshes while open.
- `serde_yaml` parses what OTHERS wrote (skill frontmatter, Hermes' config); `hermes.rs`
  still hand-emits its overlay, because that file carries an explanatory header comment a
  serializer would drop and its values are three known scalars.
- **Memory documents and SKILL.md files are EDITABLE; everything else is read-only.** An
  unreadable file costs that section, never the panel. A truncated preview is never written
  back -- the UI refuses to save one, which is why the caps (`MEMORY_PREVIEW_BYTES`,
  `SKILL_PREVIEW_BYTES`) are generous enough that truncation is rare.
- **A skill is located by ENUMERATION, never by joining its key onto a path.**
  `hermes_skill_dirs` walks the tree and the frontend's key is compared against the directory
  names it found; a key matching nothing is refused. Same shape as `MEMORY_DOCS`, and for the
  same reason: "sanitize the path" is a guess about what the OS does with `..`, a symlink, an
  ADS or a UNC prefix, whereas a path Conduit produced has nothing to sanitize. The key is
  the DIRECTORY name because Hermes' own predicate (`prompt_builder.hides`) accepts either it
  or the frontmatter name, and only the directory name always exists -- a skill with
  unparseable frontmatter still lists.
- Editing a SKILL.md takes effect on its own: Hermes' snapshot manifest
  (`_build_skills_manifest`) is a file signature of every SKILL.md, so a write invalidates the
  cached prompt rather than being masked by it.
- **Skill enable/disable is SHOWN but not editable, and that is a measured limit rather than
  a gap in the UI.** `skills.disabled` is read by the agent side straight out of
  `HERMES_HOME/config.yaml` (`agent/skill_utils.py::_load_raw_config`, whose docstring says
  "no hermes_cli.config import"), so the managed-scope overlay -- a `hermes_cli.config`
  feature -- never reaches it. Measured: an overlay carrying `skills.disabled: [findmy]`
  leaves `get_disabled_skill_names()` empty, while `hermes_cli`'s own
  `get_disabled_skills(cfg)` sees it. `get_config_path()` is strictly
  `HERMES_HOME/config.yaml` with no override, so the only ways to change what the AGENT sees
  are writing the user's own config (machine-wide) or redirecting `HERMES_HOME` (moves
  memory, skills, sessions and auth too). Both are the user's call, not a side effect of
  opening a panel -- so the panel dims a disabled skill and says where it was turned off.
  `ESSENTIAL_SKILLS` is kept for whatever surface eventually does offer the switch:
  `save_disabled_skills` drops those SILENTLY, so a control offered for one would flip, save,
  and come back on with no error anywhere.
- **A save re-reads the file first** (`saveVerdict` in `agentDoc.ts`): if it changed since
  the reader opened (the agent writes its own memory), nothing is written and the person
  is offered "Save mine anyway". Rust's writers have no stat check, so this narrows the
  window and does not close it. The backdrop closes the reader only when the press began
  there and nothing is unsaved.
- **A service row's address is never drawn here either** (`mcpRowDetail`): it carries the
  key. The row reads "connected service".

## Where agent routing lives

Task-shaped preferences: a task kind (planning / implementation / review / research /
bulk) maps to an ORDERED chain of targets (agent + optional model). The order IS the
fallback, so one list covers preference, a missing CLI, and a spent quota.

**The work is split across two languages and must not become a fork.** Rust
(`routing.rs`) owns WHAT the preferences are -- built-in defaults, overlaid by global,
overlaid by project, all sparse so an override of one kind keeps inheriting the rest.
TypeScript (`src/routing.ts`, `pickTarget`) owns WHICH target is usable right now, because
that needs the live usage snapshot already in the store. Neither re-implements the other.

- **Defaults derive from `agent::capability_card`**, so an opinion about an agent lives in
  one place. A default chain must reach a SECOND AGENT, not just a second model -- one
  agent's windows all close together, so a Claude-only chain is not a fallback. A test
  enforces it.
- **Unknown quota is not exhausted quota.** Agents with no usage API carry
  `remaining: null` and stay routable; treating null as 0 would silently make "no meter"
  mean "never route here".
- `usageRows.ts` holds the shared "how full is this account" arithmetic so the usage bar
  and the router cannot disagree. `--model`/`--effort` are gated by
  `ProviderAdapter::supports_model_flags`, not by naming Claude.
- Design: `docs/superpowers/specs/2026-08-23-agent-routing-preferences-design.md`.

## Where the rich session view lives

An opt-in pane (`SessionChat.tsx`, Settings -> General) that renders a session's
conversation instead of its terminal output, fed by `transcript::session_transcript` over
the JSONL Claude already writes. No model generates it and none summarizes it -- it is a
renderer over a file, and costs nothing.

**It covers the terminal; it never replaces it.** The pane is an absolutely positioned
sibling inside `.term-host`, so the xterm stays mounted and attached (it must not be
unmounted for the toggle: that is a detach and re-attach). Two consequences worth keeping: a
session revealed with the pane open must not pull terminal focus, or the caret lands behind
the pane -- and that check reads a REF, since adding it to the reveal effect's deps would
re-run a fit and its spawn branch on every toggle. Claude-only, enforced in
`session_transcript` rather than assumed in the view.

## Where session hibernate + the per-session MCP allowlist live

Stopping a session's processes without deleting it, and letting a session declare which MCP
servers it loads. Both are driven by two `#[serde(default)]` fields on `Session`
(`store.rs`): `stopped` and `mcp_servers`.

- **Hibernate.** `stop_session` / `start_session` / `stop_idle_sessions` in `lib.rs` (bulk
  selection is the pure, tested `idle_stop_targets`). They call **`PtyManager::retire`,
  never `kill`** — the two share one `tear_down` and differ only in
  `Teardown::keeps_snapshot()`. `kill` is DESTROY and deletes the scrollback snapshot; a
  retired session must keep it, so it comes back like one `session_budget` reaped or one
  that lost its tmux server to a reboot. **Do not "simplify" a retire into a kill.** The
  frontend must not tear down either: the `stopped` effect in `Terminal.tsx` only manages
  the pane, because a stray `pty_kill` there would destroy the snapshot the command just
  preserved. Tab switches, layout changes and directory changes must still never kill an
  agent's process. The effect fires on *transitions* only (`prevStoppedRef`); the pane is
  cleared at the NEXT spawn (`resetOnSpawnRef`), not at the stop, because a resume is a cold
  spawn whose first frame is the snapshot replay — clearing late is what stops the same
  screen printing twice. Opening a stopped session resumes it (`selectSession` /
  `openToSide` clear the flag); the headless starter (`useSessionStarter`) skips it, which
  is why `stopped` is persisted rather than component state.
- **MCP allowlist (Claude only).** `agent::session_mcp_config_json` builds a per-session
  `--mcp-config` file (merging the fleet block when the session has one); `pty_spawn` writes
  it and sets `strict_mcp`, which appends `--strict-mcp-config` in `build_script` /
  `build_script_win`. The **store** owns which names apply; the frontend only sends the
  registry definitions to resolve them against (the registry lives in localStorage). `None`
  and `Some(<every server>)` are NOT equivalent — strict mode also suppresses a repo's own
  `.mcp.json` — so "every box checked" must serialize to `None`. UI: `NewSessionDialog`.
  **`--strict-mcp-config` also suppresses PLUGIN-provided MCP servers** (measured against
  Claude Code v2.1.222; `--mcp-config` alone does not, so the Conductor path is unaffected).
  Continuity arrives that way, and the failure is silent — its skills and prompt still load,
  so the session believes it has tools it cannot call. `agent::plugin_mcp_servers` therefore
  folds the plugin's own `.mcp.json` into the generated config. If another plugin ever ships
  MCP tools, it needs the same treatment.

Design: `docs/superpowers/specs/2026-08-13-session-hibernate-and-mcp-allowlist-design.md`.

## Where multi-account assignment lives

Accounts are per-agent profile pointers (`Account { agents, configDir }`, `store.rs`), assigned
per session (`Session.account_id`) or per project (`Project.default_accounts`), resolved at
spawn by `session_account_config_dir` (session -> project default -> global default -> env).
The account->env redirect is the `ProviderAdapter::account_env` seam (`agent.rs`) -- Claude +
agy override it; a future agent implements only that method. UI: `AccountList.tsx` (registry,
agent tags, per-agent + per-project defaults), the new-session dialog picker, and the
right-click "Account" submenu in `Sidebar.tsx`. Design:
`docs/superpowers/specs/2026-07-12-multi-account-orchestration-design.md`.

- **Any change that moves sessions between accounts goes through
  `phone_accounts::carrying_conversations`** (remove an account, change a global or
  project default): it copies each moved Claude session's transcript to where the session
  now resolves, as the explicit move always did. Without it the next start finds nothing
  to `--resume`.
- **A registered account whose folder is gone gets no redirect**, so its sessions run on
  the normal login. `accounts_missing` reports them; `src/accountHealth.ts` words it, the
  pickers refuse to newly choose one, and the store warns once per account in use.

## Where the shell's shared rules live

Small pure modules the app shell reads, each with a colocated test. Added by the 2026-12-09
shell sweep; every one exists because the same decision was being made in two places.

- **`src/shortcutScope.ts` decides what a key or menu item does on each page**
  (`pageKindOf`, `shortcutAction`). The menu listener and the keyboard handler in `App.tsx`
  and the store's `cycleTab` / `activateTabAt` all ask it. A key that acts on "the tab in
  front" does nothing unless a project's panes page shows; Cmd+W on a cover leaves it
  (`leavePage`, through `coverExit`). `menuAllowedUnderWelcome` is what lets a menu item
  through while the welcome covers the app. A new menu id that acts on a session must be
  added there, or it acts on the hidden last project.
- **The View menu's page items are `view-now`, `view-work`, `view-docs`, `view-canvas`,
  `view-board`, `view-continuity`** (`menu.rs` `ViewPageItems`, no accelerators). The window
  calls `set_view_menu` whenever canvas, board or Continuity is switched or the project
  changes, which enables or disables the last three.
- **`agentForNewSession` (`src/agents.ts`)** is the one place "which agent does a new
  session get" is answered. Do not write `agent ?? "claude"` at a creation site.
- **A room's options have ONE validator, `root_chat_options::apply_settings`**, behind both
  the phone's `rootchatset` and the desktop's `set_root_chat_settings` command. The lists
  the desktop offers come from `root_chat_options_list` (Rust's own lists; MCP server NAMES
  only). `src/rootChatOptions.ts` words the chip and the lists. A room's agent can only be
  chosen while it has no messages: the dialog replaces the empty room with a new one.
- **A session move has ONE body, `app_mcp::move_with_conversation`**, behind the agent
  tool `session_move` and the sidebar's `move_session_to_project`. `src/sessionMove.ts`
  repeats Rust's refusals (stopped, no worktree, not a Conductor) only to word the disabled
  menu item; Rust decides.
- **Profiles:** `rename_profile` and `remove_profile`; `src/profiles.ts`
  (`profileRemovalPrompt`, `profileNameProblem`) words the confirm. The Default profile is
  never offered for deletion.
- **`paletteSettingsRows()` (`src/settingsNav.ts`) is the palette's list of Settings
  pages**, built from the same sections the Settings nav draws; a test fails if a page is
  missing. A control added to a page needs its words in that page's `keywords`.
- **`src/newSessionOptions.ts`** decides which of model, effort and endpoint the New
  Session dialog offers for an agent. Effort and "sensitive" are written by `addSession`
  BEFORE the session is listed, because its terminal spawns once it is and reads both once.
  A session that could not be marked sensitive is removed, never started unmarked.
- **`sessionsOnScreen` (`src/inFront.ts`)** is "the session on screen" for idle
  auto-stop, taken from the route. The store's last project is not the page showing.
- **`aboutUpdateStatus` (`src/updateMessages.ts`)** words About's update line from
  `lastUpdateCheck`; never print "up to date" without a check that said so.
- All Rust added by this sweep (`rename_profile`, `set_root_chat_settings`,
  `set_root_chat_scope`, `root_chat_options_list`, `move_session_to_project`,
  `set_view_menu`, the `add_root_chat` agent argument) was written without compiling.

## Where the launch selection lives

Which project a cold start lands on. `store.load()` used to take `projects[0]`, so the
TOPMOST project opened (and, under `restoreSessionsOnOpen`, every one of its sessions
spawned) no matter what the user was last in — and a sidebar drag-reorder silently changed
which project launched.

- The decision is `initialRoute` in `src/startup.ts` (it returns a ROUTE; only a project
  route is ever restored), kept pure because
  `store.ts` cannot be imported under the node-env vitest (it touches `localStorage` and
  the Tauri bridge at module scope). `src/startup.test.ts` covers it.
- **A stale or absent memory resolves to home, never to `projects[0]`.** Falling back to
  the first project is the exact bug; a fallback would reproduce it once on every machine's
  first launch after the change and then hide it. Home is also free — no selected project
  means no session is started for the `project` launch mode, and `HomePage` renders the
  empty state for it.
- **The memory is `conduit.lastRoute`, written from the route itself** (`lastRouteWrite` in
  `startup.ts`), not by each action: a project route stores its path, home forgets it, a
  cover (room, Now, canvas) leaves it alone. Main window only. `conduit.lastProject` is read
  once as a migration (`savedRoutePath`). A memory every action had to remember to update
  is worse than none.
- User-facing switch: `openBehavior` (`"last"` default | `"none"`), Settings → General.

## Where the Now page lives

`/now` is the page for acting on every session without opening it. Rules: `src/nowList.ts`
(pure, tested, imports no store). Views: `src/now/`. Rust: `transcript_tail.rs`.

- **Every decision is in `nowList.ts`**: which section a session is in and in what order
  (`nowBoard`), the sidebar number (`needsYouCount`), the words for durations, the summary
  and tally, who draws a held item (`heldOwner`), what a reply does (`replyPlan`), what a
  key means (`nowKeyAction`). The views only draw.
- **A session holding a question or permission is "Needs you" whatever its status.** A
  held question leaves its session at `running` for about a minute (until `idle_prompt`).
  `heldSessions` feeds both `nowBoard` and the sidebar's `needsYouCount`, so the number
  beside Now equals the SESSION cards in that section. Proposals are cards there too and
  are NOT in the number.
- **One surface owns a held item** (`heldOwner`, asked through `now/useNowListed.ts`): on
  the `now` route, a question, permission or proposal whose session or project Now lists
  is drawn on its card and left out of `AskDock`, `PermissionDock` and `PendingDecisions`;
  on every other route the docks are unchanged. Sudo, machine asks and pairing stay in
  their docks on every route. The ask gate is untouched: `askGateOpen` already counts a
  focused window.
- **The cards embed `AskCard` / `PermissionCard` (`embedded`) and `DecisionCard`**, so the
  answer model and its honest wording exist once. `embedded` drops the card's own name,
  clock and 1 s timer; `.now-held` drops its frame.
- **`LiveState.since` is when the status was ENTERED; `updatedAt` is re-stamped by every
  tool call.** "Waiting 4 min" and "running 12 min" read `since`. `failed` (from
  `stopfailure`, `failureKind`) and `ended` (from `sessionend`) are window-only and are
  cleared by the next status.
- **A reply goes through `now/nowActions.ts sendToSession`, the one place that types into
  a session from this page.** Running: `pty_write` + `pasteAndSubmit`. No process and
  Claude: the text becomes the session's first prompt (`restorePendingPrompt` +
  `requestSessionStart`). Anything else is refused with the reason and the box keeps the
  text. Never sent: to a session whose agent exited (`ended`: its tmux pane is a bare
  shell and the text would run as a command), or to one showing a menu Conduit does not
  hold (`needsWhat(...).canReply` false: text plus Enter answers a menu).
- **`session_tail` reads the last 512 KB of a transcript, never the whole file**
  (`session_transcript` reads all of it and SessionChat polls that). Last words are read
  once per (session, status stamp) and cached (`useLastWords`); the peek panel reads on
  open and on that session's hook events, never on a timer. Claude only, resolved through
  `claude_conversation_id`.
- **Peek mounts no terminal.** It draws `ChatRows`, the rich session view's own rows.
- **Being on Now is not "in front" of any session**, so `done` stays until Open or
  "Mark seen". Mark seen waits out `DONE_HOLDOFF_MS` (`markSeenAfterHoldoff`) so a late
  tool hook cannot turn a seen session into a working one.
- **Nothing on the page starts a session by itself.** Start, "Start and send" and Open are
  clicks. One clock (`useClock`, 20 s) drives every duration; cards are memoized on their
  own row's fields because the page re-renders on every hook event.
- **"Up next" reads `/api/schedules` only** (`useAgentSchedules`), after the engine has
  answered. Never `/api/now` or `/api/timeline`: those read every session's transcript.
- **"Your tasks" is `NowTasksContext` (`now/tasks.ts`)**; with nothing provided the panel
  and its tally cell are not drawn. `NowPage.tsx` is where a provider goes.
- **The keys press the card's own buttons** (`data-now-action`), so a key cannot do what a
  button cannot. Bare keys only, on the window in the bubble phase, never while typing.

## Where the welcome lives

`src/welcome/` (the five steps, `FirstSteps.tsx` on Now, one stylesheet) + `setup_facts.rs`.
Ported from Conduit Rooms' welcome; its files there are the visual reference.

- **The welcome COVERS the app; it never wraps it.** `App.tsx` renders `<Welcome />` as a
  fixed sibling layer (z-index 950, under dialogs), so the page under it stays mounted and
  "Show it again" mid-work detaches no terminal.
- **State is two `localStorage` keys** (`conduit.welcomedAt`, `conduit.firstStepsHidden`),
  never `state.json` (the orphan-sweep rule). `welcomeState.ts` decides and returns the
  writes; the store performs them. **The migration from `conduit.agentSetupComplete` must
  stay**: without it everyone who set Conduit up before the welcome sees it after updating.
- **`setup_facts` reads no secret.** The Claude sign-in probe asks the Keychain whether an
  entry EXISTS (`find-generic-password`, no `-w`): nothing is read and no prompt is raised.
  It looks at the default account only, and a login that has expired still reads as found,
  which is why the row says "signed in" and never "working".
- **Each probe has its own 4 s deadline, and a child that overruns is killed and reaped**
  (`run_bounded`). A slow `claude --version` (a cold nvm shell) costs that row, never the
  page. The page rechecks on every window focus, so an abandoned shell per check would
  pile up without bound. `detect_agents` owns its own children and cannot be killed from
  here; `AGENTS_PROBE_RUNNING` keeps a second one from starting on top of a hung first.
- **Apple's `/usr/bin/git` stub is never run** (`apple_git_stub`). Without the developer
  tools it raises the system's install dialog, and dismissing that refocuses the window,
  which rechecks. Unverified on a Mac without the tools.
- **The keyboard stays in the welcome while it covers the app.** Tab cycles inside it
  (`welcomeRules.tabTarget`) and `App.tsx`'s shortcut handler returns early while
  `welcomedAt` is unset: the page's terminals are mounted underneath, and a key that
  reached one would be typed to an agent nobody can see.
- **Only a project this window shows is opened or acted on** (`welcomeRules.projectToOpen`,
  fed by `useVisibleProjects`): added on this run, else the one already selected, else the
  first visible. `projects[0]` may belong to another profile, and "Show it again" must not
  move the person off the project they are in.
- **The project step adds only through the system's folder window**, and stays on the
  step so the list grows as folders are chosen. No typed path: `Store::add_project` keeps
  any string it is given and never fails, so free text made projects that point nowhere.
  A folder that is already a project is matched (`matchProjectByPath`), never added twice.
- **"More agents" opens inside the computer check**, drawn from the store's own agent scan
  with the store's `installAgent`. It must not leave the welcome for Settings.
- **Rust owns the install lines** (`AgentInfo.install_command`, `tmux::install_hint_here`,
  `git_install_hint`); `setupRows.ts` only words them. tmux is absent from the facts on
  Windows and curl is present only on Linux, and the rows follow.
- **The copy must not promise what the release lacks.** Tests in `setupRows.test.ts`,
  `stepList.test.ts` and `notifyPermission.test.ts` fail on the word "lead"; the hero scene
  (`FleetPreview.tsx`) shows a Conductor and two sessions, which Conduit does.
- **First steps tick from what exists**, never from a button press, and draw nothing until
  `stateLoaded` (a list that flashed every step undone would be untrue). `agents: null` in
  `StartProgress` leaves the "Hire an agent" step out; the hired-agents work passes a count.
- **`pendingCommand` is how Now reaches a dialog the sidebar owns** (the add-project picker,
  a project's New Session dialog). Runtime only; the owner clears it as it consumes it. A
  first-steps button un-collapses the sidebar first, or the command would sit unconsumed
  and fire whenever the sidebar next mounted.
- **Notifications use no JS package.** `LookStep.tsx` makes the two calls the plugin's
  package makes (`window.Notification`, `plugin:notification|is_permission_granted`);
  anything that throws reads as "unavailable" (`notifyPermission.ts`, tested).
- The e2e specs drive the page through `browser.execute`, so the covering layer does not
  block them, exactly as the old setup dialog did not.
- Design: `docs/superpowers/specs/2026-12-08-welcome-design.md`.

## Where session restore + safe shutdown lives

VSCode-style "reopen where I left off" + a running-agent quit guard (Claude + agy; others
deferred). Sessions start without a mounted terminal (`useSessionStarter`, which reads the
launch mode, Settings -> Sessions; `restoreSessionsOnOpen` is the older switch). Resume:
Claude via `claude --resume <conversation>` (see "Where conversation continuity lives" -- it
is NOT always the session id), agy via `agy --conversation=<uuid>` threaded as
`resume_token` through `spawn` -> `build_invocation`. agy won't let us pin our own id, so
the `agyusage` hook captures the id agy chose from
`~/.gemini/antigravity-cli/conversations/<uuid>.db`, disambiguated by a spawn-time baseline
(`agy_usage::AgyResumeState`) so two sessions sharing an agy home don't cross-capture
(`Session.agent_conversation_id`). Shutdown: `lib.rs` `live_running_agent` (fleet
`running_sessions` cross-checked against a live PTY) gates `CloseRequested`/`menu.rs` quit;
`App.tsx` shows the confirm. agy activity reaches the guard via its status-line
`agent_state` (`agy_usage::agent_state_is_active` -> `FleetState::set_running`), since agy
fires no Claude-style lifecycle hooks. Design:
`docs/superpowers/specs/2026-07-12-session-restore-and-safe-shutdown-design.md`.

## Where the session status rules live

The per-session status (`idle`/`running`/`needsInput`/`done`) is derived TWICE from the same
hook stream — `fleet.rs`'s `apply_event` (what `fleet_list` and the Conductor read) and the
`switch` in `App.tsx` (what the sidebar dot renders). The time-aware rules that govern both
live in **one module per side and must not fork**: `src-tauri/src/status_rules.rs` and
`src/statusRules.ts`. They own three things — the 20-minute stale-`running` watchdog (swept by
`FleetState::sweep_stale_working`, broadcast as the `session-stale` event so the frontend map
agrees), the 3-second done-holdoff against out-of-order tool hooks, and the classification of
`notification` by `notification_type` (`idle_prompt` only ever retires a stuck turn; unknown
types are a no-op). Design:
`docs/superpowers/specs/2026-08-10-nodeterm-lessons-round-2-design.md`.

### `done` is "finished unseen", and only in the frontend

`statusRules.doneSeenIn` + `hooks/useDoneSeen.ts` + `store.markSeen`. A `done` session that
has been in front of the user (the same test `askShouldHandOff` uses, so a card and a dot
cannot disagree about what is being watched) becomes `idle`.

- **Never sooner than `DONE_HOLDOFF_MS`.** `holdsOffWorking` needs the status to still read
  `done` while a late tool hook from the finished turn can arrive.
- **`markSeen` keeps `updatedAt`**, unlike `setStatus`. Idle auto-stop counts from it, and
  looking at a session must not restart that clock.
- **Rust keeps `done`.** `fleet_list` answers "did the worker finish", not "did a person
  glance at it". This is the one status rule that deliberately has no Rust twin.
- `LiveState.needsKind` (`statusRules.needsKind`, from `notification_type`) says what a
  `needsInput` session waits for; `setStatus` clears it, so it never outlives its block.

## Where the transcript readers live

Four separate consumers read Claude's transcript store, and all of them resolve it per
session (`pty::session_projects_dir`: `<account cfg>/projects`, else `pty::claude_projects_dir`)
because a session on a non-default account writes elsewhere. The per-session readers look up
`store.claude_conversation_id(session)`, **never `Session.id`** — after a `/clear` the session's
own id names a conversation it has left (see "Where conversation continuity lives"):
`transcript.rs` (mobile chat items), `context_window.rs` (the per-tab context meter — scans
BACKWARDS with a substring pre-filter and reads only the trailing 1 MB; the window is resolved
by model FAMILY because Claude Code runs opus/sonnet at 1M while the id stays bare), `subagents.rs` (the Session tab's
Subagents section), and `transcript_index.rs` (palette search over past conversations). All are
read-only and degrade to "show less" rather than erroring. Tool results arrive as separate `result` items paired to their call by `toolUseId` in each renderer's grouping function, and the quiet-fold rule (and the running/unknown rule for a call with no result) must stay identical in `src/chatItems.ts` and `mobile/src/logic/feed.ts`.

**User/system lines are classified in one place:** `transcript_user.rs` decides whether a
`user` record is a real prompt or a notice/command/skill/etc. Its item kinds are pinned by
`src-tauri/src/transcript_item_kinds.json`, checked by Rust, desktop (vitest) and mobile
(jest) tests -- the phone keeps a literal list because Metro cannot bundle files outside
`mobile/`. `origin.kind == "human"` is always a user bubble, whatever the text looks like.

## Where conversation continuity lives

A Claude session's FIRST conversation is pinned to `Session.id` (`--session-id`), but it does
not stay there: `/clear`, a plan accepted with "clear context", an in-TUI `/resume`, and a
failed `--resume` that falls through to the bare `|| claude` all continue under a NEW id.
Conduit used to resume the pinned id forever, so every restart reopened the conversation from
before the last clear and the work since looked lost.

- **Capture:** the `sessionstart` hook body carries Claude's `session_id`;
  `hooks::claude_conversation_update` (pure, tested) decides Keep / Reset / Adopt and the
  result lands in `Session.agent_conversation_id` — the same field agy and Command Code use —
  and is saved at once. It is deliberately NOT keyed on `source`: every source that changes
  the id must be followed, and the ones that don't report the id already held. Refused when
  another session owns the id (`claude_conversation_claimed_elsewhere`, which counts PINNED
  ids too). `startup` with a new id while the previous transcript exists means the resume
  failed; the `conversation-restarted` event makes `App.tsx` say so.
- **Resume:** `ClaudeAdapter::build_invocation` resumes `resume_token` when its transcript
  exists, else falls back to the old pinned-id logic unchanged.
- **Readers:** everything that opens a session's transcript goes through
  `store.claude_conversation_id`; `search_transcripts` maps a hit back with
  `session_for_conversation`.
- **Repair for sessions that drifted before the capture existed:** `conversation_repair.rs`.
  The link is exact: Claude's `<cfg>/history.jsonl` records `/clear` WITH the id it was typed
  in, and the conversation it starts opens with a `SessionStart:clear` record within
  milliseconds. Pre-fix restarts resumed the pinned conversation and users cleared it again, so
  the clear history FORKS — the newest branch is offered first, older branches (often the
  "lost" work) as alternatives. `ConversationRepairNotice.tsx` offers them once per launch;
  switching is explicit (`adopt_claude_conversation` validates, then stop + start restarts the
  agent). Root chats (`root_chat.rs`) still resume their pinned id.
- **state.json hardening:** `save` fsyncs the temp file before the rename and keeps a rolling
  `state.json.bak` (refreshed at most every 5 min, never from an unparseable file); `load_state`
  falls back to it when state.json exists but will not parse — an empty store is what makes
  the orphan sweep kill every live session.
- E2E: `e2e/conversation-continuity.e2e.ts` (hermetic: the session runs under a temp account).

## Where session persistence's safety net lives

`tmux.rs` wraps spawns; two modules keep that honest. `scrollback.rs` persists 256 KB of each
terminal's recent output (cut on a UTF-8 boundary) and replays it into the FIRST frame of a
COLD spawn only — warmth is decided by `tmux::has_session` BEFORE the wrap, since
`new-session -A` erases the difference afterwards. `session_budget.rs` retires abandoned
sessions under memory pressure. Its safety contract is load-bearing: a reap kills the tmux
session and **nothing else** — never the snapshot, never the session record — so a reaped
session is indistinguishable from one that lost its tmux server to a reboot. `pty::kill` (a
destroy) is the only place a snapshot is deleted; `pty::retire` is the same teardown with the
snapshot kept, and is what user-initiated hibernation uses (see "Where session hibernate …"
above). Automatic reaping and a deliberate stop end in the same state on purpose — one
restore path, not two.

Two things about the budget are easy to get wrong and are now pinned by tests:

- **It counts SESSIONS, not tmux sessions.** Conduit creates one tmux session per Conduit
  session for the agent plus one per shell (`__term`, `__term-<k>`), so counting tmux
  sessions made `max_detached: 24` really mean twelve or fewer. Worse, a shell is a login
  shell that goes quiet the moment you stop typing, so it dominates the least-recently-active
  sort — a batch could spend itself killing ~1 MB shells while the ~300 MB agents beside them
  survived. `group_sessions` collapses them (`split_name`): a group is attached if ANY member
  is, its activity is the LATEST of them, and a reap takes every name.
- **A new PTY id shape must be taught to the startup sweeps**, or "kept on stop" becomes
  "deleted on restart". They are keyed on live SESSION ids and treat an unknown id as an
  orphan: `tmux::orphans` (kills the tmux session) and `scrollback::sweep`/`keeps` (deletes
  the snapshot). The third, `session_files::sweep`, needed nothing: a shell spawn writes no
  per-session file. Check all three for the next id shape anyway.
  `shell_ids.rs` owns the naming (`first`, `owner`, `owner_of_tmux_rest`, `collect`) and
  both sweeps ask it; `PtyManager::shell_ids`/`kill_shells`/`retire_shells` enumerate a session's
  shells by prefix from the registry and tmux, so no caller formats `{id}::term` to tear
  down. Retire keeps every shell's snapshot, as for the agent. Extra shells are not in
  `state.json` (see the right column), so their owner being live is what keeps them.
- **The macOS pressure reading asks the kernel, not `vm_stat` arithmetic.**
  `free + inactive + speculative` is a Linux-shaped stand-in and it reported 7.4 GB
  "available" on a 24 GB Mac at 20.7 GB used with 7.8 GB of swap, because on a
  compressed-memory system "inactive" is not "free". `kern.memorystatus_vm_pressure_level`
  (`MemInfo.kernel_warned`) is the same verdict Activity Monitor's graph shows. The
  watermark still applies; the kernel's warning is an additional trigger, and an
  unrecognized level is NOT read as pressure — same principle as an unreadable figure.

**The orphan sweep is why `state.json` must never fail to parse.** A `Store` that fails to
load is an EMPTY store, every live tmux session is then an orphan, and the startup sweep kills
every running agent — so a single unreadable value costs the sidebar AND every session.
serde aborts the whole document on one bad value and `#[serde(default)]` does not help (it
covers an ABSENT field, not an unknown VALUE). `store::PersistedEnum` +
`deserialize_lenient` make the persisted string enums (`AgentId`, `SessionRole`, `Clearance`)
degrade to their default instead; a downgrade past a newly added agent is all it takes to
produce the bad value. The lenient read lives on the TYPE, not on a field's
`deserialize_with`, because `AgentId` is also a map key (`default_accounts`). New persisted
string enums must implement it, and a round-trip test pins the hand-written `from_wire`
against the derived `Serialize`.

**Name a tmux session with `tmux::exactly` / `exactly_pane`, never by its bare name.** tmux takes the
start of a name for the name, and a session's shells are named after it (`cdt-<id>__term`): with
the agent's session gone, `has-session -t cdt-<id>` said yes because a shell was there, and
closing a first shell that had already exited closed another one
(`a_shell_never_answers_for_its_session_in_a_real_tmux`).

A reap is logged unconditionally (`[reap] retired …`). It is rare, and after the fact a
reaped session is indistinguishable from one that lost its tmux server — so without a line
in the log there is no way to tell "the budget acted" from "the budget never ran", which is
exactly the question a host hoarding agents raises. `grace_sec` and `interval_sec` join
`disabled` / `min_available_mb` / `max_detached` as env overrides
(`CONDUIT_SESSION_REAP_*`), because this policy is only observable by watching it act and a
six-hour grace makes that untestable against a real socket without waiting six hours.

One tmux rule outranks the rest: **`wrap_command` must `cd /` before `exec`ing tmux.** The
client that happens to start the server donates its cwd for the server's whole life, and
Conduit spawns from session directories — so the donor is routinely a worktree. Once that
worktree is deleted the server holds a dead inode and every pane it later forks inherits it
*in preference to `-c`* (tmux 3.7b), which is why new terminals greeted users with
`shell-init: error retrieving current directory: getcwd`. An already-poisoned server keeps
the bad cwd until it is killed — the fix only prevents new ones.

## Where Machines lives

`machines.rs` (registry, ssh runner, Keychain, ask-first, run log), `machines_mcp.rs` (the
tools server), `src/machines.ts` + `MachinesPanel.tsx` + `MachineAskDock.tsx` +
`hooks/useMachines.ts`, and two bundled skill plugins under `src-tauri/resources/`. An
agent names a machine and a command; Conduit signs in over SSH and hands back the output.
The agent never holds a key or a password.

- **This is not session hosting.** One command at a time, from this computer. Hosting a
  session on another machine was declined on 2026-11-17 and is still not built.
- **It is not containment either, and the page says so.** Every agent has a shell here and
  can type `ssh` itself. Machines adds the machines it could not reach, a record, and
  ask-first.
- **`machines.json`, never `state.json`** (the orphan-sweep rule), with the
  `mobile-devices.json` rules: an unparseable file is set aside as `.bak.<secs>-<8 hex>`,
  one that cannot be read refuses every write. `SignIn` reads an unknown value as `own`
  (`#[serde(from = "String")]`), so a downgrade cannot break the file. The run log is
  `machine-runs.json`; one that will not parse is simply started again.
- **The system `ssh`, no library.** Tailnet names, Tailscale SSH, jump hosts, the agent and
  `known_hosts` then behave as in the user's terminal. The command is ONE argument after
  `--` and the host, so no local shell reads it; `is_machine_host`/`is_machine_user` keep a
  host or user from ever being an option. `StrictHostKeyChecking=accept-new`: a changed host
  key is refused and never worked around.
- **The control socket is `~/.ssh/conduit-%C`**, not the data dir: a socket path may not
  pass 104 characters. Windows OpenSSH has no ControlMaster, so those options are left out
  there (`control_path` returns `None`).
- **A password is written and never read by Conduit.** `security -i` takes it on stdin as
  hex; only the generated `machine-askpass.sh` reads it back, and that script answers only
  a prompt containing `assword`, so it cannot answer "continue connecting?". macOS only:
  a `password` machine is refused elsewhere. The frontend gets `hasPassword`, nothing more.
  No command text, output, password or key goes to `diag`.
- **"Forget password" answers with what the Keychain says afterwards** (`forget_password`
  re-reads `keychain::has`), never an assumed `false`: the form shows "removed" only from
  that answer, and the list follows Rust's change event.
- **Access is by project, checked at CALL time** (`caller_for` + `usable_by`). A private
  session (`silo || local_only`) is no caller. A machine the project was not given answers
  exactly as one that does not exist; a test compares the two messages. `allProjects`
  (the default for a new machine) admits every project, including ones added later, and
  leaves `projectIds` stored but unread; a file written before the field reads it as false.
- **Delivery is decided at spawn, and only for Claude and Command Code.** `pty_spawn`
  merges the machines block into the session's `--mcp-config` (`agent::add_mcp_block`)
  without making it strict; Command Code gets it in its worktree `.mcp.json`, never the
  shared project root. Other agents have no measured per-session MCP path and get nothing.
  A project added to a machine reaches a session at its next start.
- **The server is a THIRD one** (`8517..=8537`, inside `local_ports::CONDUIT_RESERVED`),
  sharing no `authorize()` with fleet or root chat. Its address carries
  `HMAC-SHA256(<dataDir>/machines-secret, session id)`: derived, so a still-running agent
  keeps a valid address across a Conduit restart. `Origin` is refused FIRST (`admit`), so
  the route is not a key oracle. HMAC is hand-written over `sha2` and pinned by RFC 4231
  vectors.
- **Never add this server to `--allowedTools`.** The agent's own permission prompt for an
  MCP tool is one of the guards, and the user's allow and deny rules apply to it. (This is
  why an MCP tool was acceptable here when `conduit run` had to be a CLI.)
- **Ask-first has its own card, not a permission card.** The broker's cards need the ask
  gate (Continuity view on) and are hidden for the terminal in front of the user, because
  Claude's dialog asks there. Nothing else asks about a machine command, so either rule
  would leave a command nobody can approve. After the wait the machine is read AGAIN:
  removed, or taken from the project, means nothing is sent. Desktop only; a phone card
  needs a new frame in the frozen bridge protocol.
- **The numbers in the tool text come from the constants** (`run_description`), and a test
  pins them. An agent follows a tool description literally.
- **Skills are two plugins so the machines one costs nothing where there are no machines**:
  `conduit-plugin` on every real Claude session, `conduit-machines-plugin` only beside the
  server. The `conduit` skill points at `conduit --skill` and copies none of it, so
  `cli_shim::SKILL` stays the one tested manual. `--plugin-dir` is repeatable; `pty.rs`
  takes the extra dirs as a list beside continuity's own `plugin_dir`, whose `is_some()`
  still means "continuity is on".
- The ssh tests fork a stand-in script and run one at a time (the `tests/cli_jobs.rs`
  race). The e2e spec uses the stand-in `ssh` that `wdio.conf.ts` puts first on PATH.
- Design: `docs/superpowers/specs/2026-11-28-machines-design.md`.

## Where app control lives

`app_mcp.rs` (the `conduit-app` MCP server) + `app_control.rs` (its rules, pure) +
`src/appControl.ts` and three listeners in `App.tsx` + the `conduit-app` skill in
`conduit-plugin`. Any real Claude or Command Code session can operate Conduit itself:
list, stop, start, move and reorder sessions, create, update and reorder projects, type
into and read a session's companion shell.

- **A FOURTH server (`8538..=8558`), sharing no `authorize()` with the other three.** Its
  scope is the whole app. Fleet's is one project; putting both in one authorizer is what
  produced the earlier cross-project leak. Key scope `app` (`url_key`), Origin refused first.
- **Never add it to `--allowedTools`.** `shell_type` runs a command in another session's
  folder; the agent's permission prompt and the person's allow and deny rules are the only
  review. `conduit run` stays a CLI for the same reason it always was -- a person who
  allow-lists `mcp__conduit-app__shell_type` has made the single switch that note warns of.
- **Private sessions answer as sessions that do not exist** (`NO_SUCH_SESSION`, one
  constant, and a test compares the two answers). They are no caller either, decided at
  call time.
- **There is no delete tool, and a test says so.** Not reversible, and not asked for.
- **`file_open` shows a file; it is not the IDE protocol's `openFile`.** That one
  (`ide_host.rs`) is called by Claude's own editor integration, not chosen by the agent.
  This one is a tool the agent picks when the person should look at a file. The path must
  be a regular file inside the project's folder after links are followed
  (`file_to_open`), and it is handed to the editor as project folder + relative path, the
  Files panel's spelling, so one file never gets two tabs. `app-open-file` has the main
  window call the store's own `openFile`. Not a change: no toast, no rate limit.
- **Stop is done in Rust, then the window is told.** `retire_session` (lib.rs) is the one
  body behind the sidebar's `stop_session` and the tool; the `mobile-session-action` event
  that follows makes the window run its own `stopSession`, which is idempotent and is what
  clears its `live` map.
- **Start is the window's.** Rust cannot mint a terminal channel. `requestSessionStart`
  sets `launchResume[id]`, the one flag `useSessionStarter` reads for a session in ANY
  project, so it starts without the
  selection or focus moving. The tool waits 10 s for a live PTY and says what it saw.
- **A move carries the record, then the conversation.** Only a stopped session with no
  worktree that is not a Conductor. Claude keeps transcripts under a folder named for the
  working directory (`claude_slug`: every non-alphanumeric becomes `-`), so
  `carry_conversation` copies the transcript to the DESTINATION folder's slug, never over
  a file; if the copy fails the record is moved back. The projects dir is resolved before
  and after, because the destination project may put the session on another account.
  `session-moved` then has the window repair every layout and rewrite the session's board
  card (`CanvasNode.projectId` is required, so it would otherwise point at the old project).
- **`project_create` dedupes by folder itself** (`project_at`, canonicalized):
  `Store::add_project` does not.
- **A colour is a palette NAME, never a CSS string.** `project_palette.json` is embedded by
  Rust and compared with `PROJECT_PALETTE` by a vitest test.
- **Shell text goes through `write_machine`** on `<session>::term`, so it waits for the
  person; control bytes other than newline and tab are refused. `shell_read` is
  `tmux capture-pane` with history, so it does not exist on Windows.
- **Names are flattened (`one_line`) wherever they are shown**: they are the person's text
  and other sessions' text, and they appear in tool output and in toasts.
- The skill is tied to `tool_specs()` by two tests; tool text takes its numbers from the
  constants and a test pins each.
- Design: `docs/superpowers/specs/2026-12-01-app-control-mcp-design.md`.

## Where the local trust boundary lives

Being on this computer is not a credential. Every user account and every sandboxed app can
dial `127.0.0.1`, and a session id is not a secret (the bridge lists them, `state.json`
holds them). A 2026-11-29 review found three listeners that trusted one or the other; each
now wants proof that the caller can read this user's data directory.

- **The phone bridge on loopback wants `<dataDir>/bridge-token`** (0600, minted per boot by
  `BridgeController::publish_local_token`, sent as the ordinary `auth` frame, acked with
  `authOk` and `deviceId: "local"`). It is checked BEFORE the device path, so a stranger
  filling the per-IP failure limit on 127.0.0.1 cannot lock the sidecar out. It used to be
  `authed = loopback`: any local process could type into any session's terminal and send
  `approve` for any `perm-N`. The matrix sidecar reads the file on every connect
  (`readLocalToken`), never caching it.
- **`CONDUIT_BRIDGE_TRUST_LOOPBACK=1` restores the old trust, in a DEBUG build only**
  (`loopback_trust(debug, env)`; a test pins that a release build ignores it). It exists for
  the phone app in the Simulator. Do not widen it to release builds or add a setting for it.
- **Fleet and root-chat addresses carry a key** (`url_key.rs`):
  `&key=HMAC-SHA256(<dataDir>/mcp-secret, "<scope>:<id>")`, the machines server's scheme.
  `fleet::mcp_url` and `root_mcp::mcp_url` are the ONLY builders -- the OpenCode config and
  Command Code's worktree `.mcp.json` call them too -- and both servers run
  `url_key::admit` (Origin first, then the key) before reading a byte of the body. The
  scope is in the message, so a Conductor's key is not a chat's. Derived, so a running
  agent's address survives a Conduit restart; the config files that hold one are written
  0600. An agent started by a build from before this has an address with no key and loses
  its fleet tools until its session is restarted.
- **`/hook` refuses any request with `Origin`** like every other route on that server, and
  a session proves its posts with a key: `CONDUIT_HOOK_KEY` =
  `url_key::key(HOOK, session id)`, delivered in the session's 0600 env file
  (`pty::agent_secret_env`, sourced then removed by the script; `cmd.env` only without tmux),
  never on the export line, which `ps` shows to every account, and sent as `&key=`. Known
  limit: each hook post passes the key to `curl` in its address, so it is in that `curl`'s
  arguments for the moment of the post (acceptance review, 2026-12-20; a header from a
  0600 file would close it, and needs every relay changed). A session id is not a secret (it is in the agent's
  command line, which every user can list). The rule is `hooks::hook_post_admitted`: a keyed
  post is taken; an unkeyed one never carries `result` or `note` and never sets the
  conversation a session resumes; and once a session has shown its key in this run, an
  unkeyed post for it is dropped. A post carrying a well-formed key that is not the session's is
  refused at once (`hooks::wrong_key`): nothing Conduit started sends one. An empty value or a
  relay's unexpanded `%CONDUIT_HOOK_KEY%` still counts as no key. The middle state exists because a session started by an
  older build lives on in tmux with no key, and Conduit Code posts from its own binary. A
  NEW sender of hook posts must add `&key=`, or its posts stop counting the moment the
  session's own hooks fire. Conduit's screen watcher uses its own scope (`HOOK_INTERNAL`),
  which is admitted but proves nothing about the session's environment. `/ask` and
  `/permission` are not keyed.
- **The hook server's accept loop never reads a request body.** tiny_http reads a body
  over 1024 bytes on demand with no deadline, so one client that sent headers and stopped
  froze every route (measured). The loop only routes: `/open`, `/job`, `/sudo`, `/ask`,
  `/permission` and `/lead-news` each run on their own thread, and a hook post goes through
  `hand_over_post` to ONE worker thread that keeps hook handling in order. Do not add
  `as_reader()` to the loop, and authenticate before reading (`handle_open` and
  `handle_job` do). Not bounded: threads held by stalled `/open` or `/job` connections.
- **A token never rides a command's arguments.** The shim gives curl its
  `X-Conduit-Token` header through `-K -` (standard input). `tests/cli_jobs.rs` watches the
  process list during a `conduit wait`. The Windows shim still uses `-H`; Windows does not
  show one user's command lines to another.
- **A secret file is CREATED 0600, never written and then narrowed**: `machines::write_private`
  (temp file opened with the mode, then renamed). `cli-token` used to be `fs::write` then
  `set_permissions`.
- **What none of this stops: a process running as this user that reads the token files.**
  It can also run `tmux send-keys` against any session. Agents share the user's account;
  only an OS sandbox separates them, and Conduit does not provide one. These checks are for
  other users, sandboxed apps, and anything that only has a port number.
- **The webview has a content security policy** (`tauri.conf.json`). No inline or remote
  script; frames only from this computer's loopback, for the one frame the app has (see
  "Where artifacts and the in-app browser live"); `blob:` is allowed for scripts and workers because the plugin sandbox builds its
  worker that way. `dangerousDisableAssetCspModification: ["style-src"]` is required: Tauri
  otherwise adds a nonce to `style-src`, which makes browsers ignore `'unsafe-inline'`, and
  React, Monaco and xterm all set inline styles. A blocked load is logged locally
  (`securitypolicyviolation` -> `cspViolationMessage`, directive and origin only). `tauri dev`
  loads Vite's own server and does NOT apply the policy: test a change to it with
  `pnpm tauri build --debug --no-bundle` and read `logs/conduit.log`.
- **Git reads cannot run a program the repository's config names** (`git::command`,
  `git::hardened_args`). Conduit runs `status`/`diff` on a timer in whatever folder was
  opened; `core.fsmonitor`, `diff.external` and textconv would run there. A boolean
  `core.fsmonitor` (git's built-in daemon) is left on -- it is what keeps `status` fast in a
  large repository -- so the value is probed (`git config --get`, cached 60 s per folder)
  and overridden only when it names a program. Every `Command::new("git")` in a user's
  folder goes through `git::command`. Not closed: clean/smudge filters.
- **Task-board replies carry `notice`** (`fleet_mcp::CARD_TEXT_NOTICE`): card text is written
  by the user and by other sessions, and is read by agents as work. Same idea as the
  `<conduit-fleet>` wrapper on a fleet note.

## Where machine-typed input lives

A session's PTY has one input stream and several writers. `input_gate.rs` (pure) decides
when a MACHINE may type; design in
`docs/superpowers/specs/2026-11-16-herdr-lessons-roadmap-design.md`.

- **Three write paths on `PtyManager`, and picking the wrong one is the bug.**
  `write_human` is a person (the desktop's `pty_write`, a phone's `input`): written at
  once, and shown to the session's `Gate`. `write_machine` pastes and submits for an agent
  (`fleet_send`): it waits until the person has sent or cleared their draft (60 s from
  their last key), or 3 s of no keys, and answers `Held` without writing if they never
  stop. Plain `write` is for keys that answer a menu already on screen (agy auto-approve,
  the bridge's interrupt Esc) and must NOT wait. A new caller that pastes text must use
  `write_machine`; `write_machine` blocks, so never call it from a sync Tauri command.
- **`pty_write` also carries the terminal's own replies** (cursor reports, focus in/out,
  mouse reports, OSC/DCS answers): xterm sends them through the same `onData`. The gate
  parses and ignores them. Without that a pane merely gaining focus read as typing and
  held every machine write for 3 s.
- **Worker news is queued, never written on arrival** (`fleet_news.rs`). The old nudge was
  dropped when the Conductor was mid-turn, and was typed into a Conductor on a permission
  prompt (text plus Enter answers a menu). `decide` holds for `needsInput` and `running`;
  the Conductor's own `stop`/`notification`/`sessionstart` and the stale sweep `kick` a
  new pass. One pass per Conductor at a time (`begin`/`end`), and a pass re-reads the
  status every loop because a dialog can open while it waits on typing.
- **The note is `<conduit-fleet>…</conduit-fleet>`**, bracketed-pasted, and the persona
  tells the Conductor it is data from Conduit, never its user. Session names are the
  user's text: `clean` strips control bytes and `<`/`>` so a name cannot close the tag.
- **`fleet_send` refuses a target at `needsInput`** unless `force: true` (`send_guard`).
- **`fleet_send` to a stopped or process-less session starts it and sends NOTHING**
  (`needs_wake`, `wake_answer`): it emits `mobile-session-action {action: "start"}`, waits
  `WAKE_WAIT` for a process and answers `worker-was-stopped`. Never type into a session
  that is still starting: the text is lost or answers a start-up prompt. The orchestrator
  sends again once it is up.
- **An approved `fleet_stop` is `retire_session`, never `pty.kill`**, followed by the same
  `mobile-session-action {action: "stop"}` the phone's stop uses, so the window's `live`
  map and the stored `stopped` flag agree with a stop made by hand.
- **`fleet_wait` sleeps on `FleetState`'s change counter** (`fleet_wait.rs`). Read
  `change_count` BEFORE the state you wait on. Anything a waiter could be waiting for must
  call `notify_changed`: `record`, `set_running`, the stale sweep, and the `fleet_result`
  arm do. A worker with a terminal that has never reported counts as `starting` for 30 s,
  or a wait right after `fleet_spawn` would return at once.

## Where stored-setting reads live

`src/storedShape.ts` (pure, tested, importable without `store.ts`): `readJson(raw, guard,
fallback)`, `likeDefaults`, `mcpStateFrom`; `canvas.ts canvasFromStored`.

- **A `localStorage` value is someone else's text.** Valid JSON of the wrong shape (`null`,
  a number, an array, a field of the wrong type) once threw inside the store's initializer
  and blanked the window. A reader that runs at module scope or in an initializer must
  check the SHAPE, not only catch a parse error: `JSON.parse("null")` does not throw.
- `conduit.mcp` that cannot be read is copied once to `conduit.mcp.bak` before defaults load.
- `likeDefaults` keeps a stored field only when its type matches the default's, so a field
  added later reads as its default (the same rule `visibleWindows` follows).

## Where the task board lives

A per-project Kanban in `.conduit/board/` (one YAML per card, `columns.yaml`, claims in a
gitignored `.claims/` sidecar). Rust: `tasks/mod.rs` (`TaskBoard`), the `board_*` commands
in `lib.rs`, the fleet `task_*` tools in `fleet_mcp.rs`. Window: `src/board.ts` (every rule,
pure, tested), `BoardView.tsx`, `BoardCardDetail.tsx`, `BoardColumnsPanel.tsx`.

- **Nothing is optimistic.** Every action awaits its command, then `reload`, and draws the
  snapshot Rust returned. `board_delete_card` and `board_release_card` answer ok even when
  the file could not be removed, so the window checks the reloaded board before saying so.
- **Rust validates almost nothing; the rules are `board.ts`'s.** `board_set_columns` writes
  any list and `move_card` takes any column string. So: at least one column, names present
  and different, a removed column's cards are moved FIRST (one `board_move_card` each, to
  the end of the chosen column) and the list is saved only if every move worked.
- **A column's id never changes on rename**, and a new one is made from its name
  (`newColumnId`). Agents address columns by id, and `task_add` defaults to `backlog`.
- **A card whose column is not on the board is drawn under "No column"** (`NO_COLUMN`,
  never written). Without it a typo in an agent's `task_move` made a card vanish.
- **An edit sends only the fields the person changed** (`editPatch`), and
  `editConflicts` names a field that changed on the board since the edit began:
  `board_edit_card` has no check of its own and the board is polled every 1.5 s.
- **The add-card input reads its "closed" and "sending" flags from a ref** (`addIntent`).
  WebKit fires `blur` on an input as it is removed, which added a card twice after Enter.
- **Gate buttons exist only for the two stages `board_resolve_gate` takes**
  (`canResolveGate`). `blocked` waits on the person too but has no answer in Rust.
- **Two switches, two meanings.** `conduit.boardEnabled` (Settings, per computer) is
  whether the VIEW is offered. `Project.board_enabled` (Rust, per project) is set by
  `list_board` the first time a board is opened and decides whether sessions started in
  that project get the fleet server (`task_*`) and, for Claude, the Continuity plugin. Only
  `set_board_enabled(false)` clears it, from the board's toolbar or Settings -> General
  (`BoardSessionAccess.tsx`). `useBoard` must be paused BEFORE that call: its poll is
  `list_board`, which would switch the flag straight back on.
- **A person cannot comment.** `comment_card` is reachable only through `task_comment`;
  there is no Tauri command, so the panel shows comments read-only.
- A person's actions are human overrides: `board_move_card` and `board_release_card` do
  not check the claim, where `task_move` and `task_release` do.

## Where the fleet/Conductor orchestration lives

A per-project **Conductor** (a Claude session flagged `role: Conductor`) observes and
commands the fleet through five MCP tools (`fleet_list`/`fleet_peek`/`fleet_spawn`/
`fleet_send`/`fleet_stop`) served by an in-app HTTP MCP server. As shipped (v0.3.0):

- Rust: `src-tauri/src/fleet.rs` (status mirror, `CONDUCTOR_PERSONA`, worker cap, human
  confirm handshake), `src-tauri/src/fleet_mcp.rs` (the MCP server + tool dispatch),
  `Session.role`/`SessionRole` in `store.rs`.
- The Conductor is currently **Claude-only, spawns only Claude workers**, and hands back
  nothing structured — only a lossy terminal scrape via `fleet_peek`. See
  `docs/superpowers/specs/2026-06-30-conductor-design.md` for how it actually works today.

**A follow-on redesign is planned but NOT implemented** (as of this writing): heterogeneous
(5-adapter, tiered) workers, a project-scoped result/mailbox blackboard, and a per-agent
usage bar. Read `docs/superpowers/specs/2026-07-04-orchestration-v2-design.md` and its
`2026-07-05-orchestration-v2-scope-expansion-design.md` companion (+ matching plan docs)
before touching `fleet.rs`/`fleet_mcp.rs`/`agent.rs`'s adapter dispatch — there's a
confirmed, not-yet-fixed cross-project security leak in `fleet_peek`/`fleet_send`
documented there (SPEC-0), and a caller-role guardrail gap in `dispatch_tool` that any
change granting a worker MCP access must close (design doc §2.0). Short index:
`claude_docs/feature-6-orchestration-v2.md` (gitignored, not committed).

- **A worker is never less private than its Conductor.** `fleet_spawn` writes
  `store::inherited_trust` onto every new worker (the calling session's clearance, silo and
  local-only flags, plus the requested tier and effort) and records the Conductor in
  `Session.parent_session_id` (skipped when absent, so older builds read the file). A
  Lead's worker has no parent and starts at the defaults. The read rule is addendum 1's
  (`2026-12-20-memory-addendum-isolation-and-hired-agent-memory.md`, 1.2 and 1.3, which
  replaced the memory spec's "a parent reads a child only when neither is private"): a
  private Conductor and the private workers it started are one private group, and the
  Conductor may read its workers (`fleet_peek`, `fleet_results`, their session scopes, their
  news); a worker does not read the Conductor or another worker, and nothing outside the
  group reads inside it (`store::session_reads`, stage 3b).
- **Silo and local-only apply with private mode on or off.** `store::session_reads` is the
  read rule for one session reading another (`fleet_peek`; board reads through
  `session_reads_board`), `store::may_read_session` for root chat's peek: a siloed session is never readable by
  another, and private mode switches only the clearance ceiling. A siloed session's phone
  stream is always suppressed. Board reads keep the clearance ceiling in both modes.

## Where the project Lead lives

Clicking a project's name opens its Lead: an orchestrator for that project that runs on
the agents engine (the Claude Agent SDK) and is shown as a chat, not a terminal. Rust:
`fleet_caller.rs`, `lead_news.rs`, the `lead_endpoint` command, the Lead arms of
`fleet_mcp.rs` and `fleet_news.rs`. Engine: `sidecars/agents/src/leads/conduitLead.ts`,
`leadNews.ts`, `http/routes/leads.ts`. Window: `src/leadClick.ts`,
`src/components/LeadPanel.tsx`, `src/agents/features/lead/`.

- **The Lead is a CALLER of the fleet server, not a session and not a new server.** It has
  no PTY, no `state.json` record and no port of its own. It dials the fleet server as
  `/mcp?lead=<project id>&key=HMAC(mcp-secret, "lead:<project id>")` (`fleet::lead_url`).
  The scope is in the message, so a Lead's key is not a Conductor's. A fifth server would
  have been a fifth `authorize()` to keep in step; the Lead's scope is one project, which
  is fleet's own scope.
- **`fleet_caller.rs` is the ONE place a caller is resolved and authorized** (`Caller`,
  `snapshot`, `authorize`). Every tool arm in `fleet_mcp.rs` takes the caller from it. Do
  not read `?lead=` or decide what a Lead may do anywhere else: two places deciding is
  what produced the earlier cross-project leak.
- **A private session does not exist for a Lead.** `fleet_caller::snapshot` leaves
  `silo || local_only` sessions out of what a Lead sees, so every tool answers
  `session-not-found` for one, the same words as for an id that was never real. A test
  compares the two answers. The engine's file guard is the other half:
  `readProjects.ts` hands it private sessions' worktrees as `deniedPaths`, and
  `repoGuard.ts` refuses a Glob or Grep whose start folder CONTAINS one, because a search
  reads everything under where it starts. A private session with no worktree runs in the
  project root and cannot be kept out without breaking the project (same limit as root
  chat's `private_read_denies`).
- **One orchestrator per project.** Any session with `role: conductor`, running or
  stopped, private or not, leaves the Lead with the read tools only (`LEAD_READ`); the
  rest answer `CONDUCTOR_PRESENT`. It is enforced in `authorize`, at call time, and not
  in the prompt or the window: the prompt is told (`orchestrating`) so the Lead can
  explain itself, and the chat shows a line with a button that removes the Conductor,
  but neither is the rule. `fleet_result`, `fleet_note`, `fleet_inbox` and `fleet_wait`
  are never a Lead's (`LEAD_REFUSED`): the first three are a worker's, and a Lead turn is
  one `query()` that must end, so it never waits.
- **News reaches the Lead only for sessions it is DRIVING**: ones it started
  (`fleet_spawn`) or messaged (`fleet_send`), until the session is removed
  (`LeadNews::drive`, in memory). Sending every session's news would wake the Lead, and
  spend a model call, each time the person finished a turn in any session of the project.
  A session made private after the Lead began driving it sends nothing
  (`fleet_news::for_lead`).
- **The queue is numbered, with an epoch.** The engine long-polls
  `GET /lead-news?...&after=<n>&epoch=<e>` (held `LEAD_NEWS_HOLD`, 25 s, on `FleetState`'s
  change counter; its own thread, because it blocks). `after` acknowledges everything at
  or below it, so an engine that dies mid-poll loses nothing. The numbers restart when
  Conduit does; the epoch is how the engine notices and starts again from zero instead
  of waiting for a number that will never come. Rust still has no HTTP client: the engine
  is the client.
- **A removed project or session is forgotten in both places** (`forget_project`,
  `forget_session`, then `notify_changed` so a held poll returns and the engine stops
  polling for it).
- **News is data, never the user.** It is written into the chat as system lines and the
  Lead is woken ONCE for a batch (`worker_news`), after `NEWS_SETTLE_MS`, and never while
  a turn is running in that conversation. Session names are cleaned as in `fleet_news.rs`.
- **The two addresses carry the Lead's key and are held in memory only**: the window
  passes them from `lead_endpoint` straight to `POST /api/leads/open` (`useLead.ts` keeps
  neither), and the engine keeps them in a closure (`createLeadLinks`), never in its
  database or a log. The engine accepts only an address of Conduit on this computer
  (`isConduitAddress`). An engine that restarted has lost them; the window opens the Lead
  again when the event stream comes back (`shouldReopen`).
- **`LEAD_FLEET_TOOLS` (`prompts.ts`) and Rust's rule must agree.** The prompt names
  exactly those tools and a test compares the two lists on the engine side; nothing ties
  that list to `fleet_caller.rs` across the two languages. Changing `LEAD_REFUSED` or
  adding a fleet tool means reading `LEAD_FLEET_TOOLS` again by hand.
- **A Lead turn gets the tracker's tools and no other app tool** (`appTools.forConduitLead`,
  budget `LEAD_REPLY.trackerCalls`): `list_tasks`, `read_task`, `create_task`,
  `update_task`, `comment_on_task`, the Work page's tasks. No notes, no docs, none of Rooms'
  tmux session tools; that is why the chat has no Notes tab. Its prompt tells it the tracker
  is not the project's task board (`task_list`/`task_get` on the fleet server): the names
  are close and the two are different stores.
- **The fleet server is in the Lead's allowed tools**, unlike machines and app control.
  The engine runs `permissionMode: "dontAsk"` with no terminal to ask in, so a tool not
  allowed is a tool refused. What bounds it instead is the server's own rules: the worker
  cap, the rate limits (counted per `lead:<project>`), `fleet_stop`'s human confirm, and
  a call budget per turn (`LEAD_REPLY`).
- **The name's click is decided in `leadClick.ts`** (pure, tested): the Lead where
  `useLeadsAvailable()` says the engine answered, a fold everywhere else, which is what
  the name did before. The arrow is its own button (`.project-fold`) and always folds;
  e2e specs that fold a project click it, not the name. A Lead is the route
  `/lead/:projectId` (`LeadPage`, keyed by project); the mirrored `globalView` spells it
  `lead:<project id>` (`leadView`), which the sidebar's highlighted row reads. It is a
  cover like Now: leaving it is a navigation through `coverExit`. Removing the project
  navigates off it first (to the first project left, as before), and switching agents off
  leaves it through `coverExit` before the flag flips; a stale history entry resolves home.
- **`openLead` selects the project as well as showing the view.** The mirror sets
  `selectedProjectId` to the Lead's project on a `lead` route (other covers keep the last
  project), so the sidebar, the usage bar and the palettes follow the project the Lead
  talks about. It is no longer what starts a session the Lead spawns: `useSessionStarter`
  starts a session created this run in any project, with no terminal mounted, and its
  terminal attaches when the person opens it.
- **The Lead now follows the engine onto Windows and Linux**, because the name's click asks
  only whether the engine answered. Nobody has opened a Lead there yet.
- **The Conductor is not gone.** It is the orchestrator in a build
  without the engine binary, and in any project that already has one. The New Session
  dialog stops offering it only where a Lead can be opened (`offersConductor`).
- **A reply's session cards open by Conduit's id, never by name.** Rooms finds a started
  session by the name the step carries; names are not unique, and a card that opened the
  wrong terminal is worse than none. The id exists only in `fleet_spawn`'s RESULT, so the
  engine pairs each tool call with its result (`resultsIn`, `stepAfterResult` in
  `stepOf.ts`) and sends `step_changed` / `message.step_changed`, which replaces the step
  in place. A step with no `sessionId` (call refused, not yet answered, an older reply)
  draws no card (`touchedSessions`). `fleet_send`'s id is in the call itself. The cards
  get Conduit's sessions through `SessionCardsContext`, provided only by `LeadView`, so a
  hired agent's chat draws none and `src/agents` still reads no Conduit store.
- **A brief has two parts, and the person owns one of them.** The Lead's brief (`briefs`,
  versioned, `writtenBy` lead or user) and "From you" (`brief_notes`, versioned, only the
  person writes it). Every prompt that shows a brief shows "From you" right after it and says
  it wins (`toldSection`), including the Conduit Lead's, an asked Lead's, `read_brief` and the
  digests hired agents and product Leads get. A rewrite is handed both and copies neither
  part: never let a refresh write into `brief_notes`. The window edits both through
  `BriefDialog` (the Lead header's Brief button).
- **A project brief goes stale by commits, not by time** (`STALE_AFTER_COMMITS`, counted
  with `git rev-list --since` one second after `writtenAt`). A Lead's turn checks at most
  every `STALE_CHECK_MS` and refreshes in the BACKGROUND (`refreshIfStale`): the turn answers
  from the brief as it stands, because a rewrite is a minute of model time nobody asked to
  wait for. A product keeps its own rule (its repo list changed). `briefs.lastFailure` is how
  a failed rewrite reaches the dialog.
- NOT done: the Notes tab; the Windows and Linux legs of the Rust changes have only CI
  behind them.
- Design: `docs/superpowers/specs/2026-12-08-project-lead-design.md`; plan beside it in
  `docs/superpowers/plans/`.
