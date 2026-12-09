# Artifacts and the In-App Browser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pages an agent writes open in a dock beside its chat, and Rooms' in-app browser runs in the same dock, switched on by an installable driver library.

**Architecture:** The screens are copied from Conduit Rooms (`~/ooozzy/conduit-rooms` at `458078e`) into `src/agents/features/`, and the dock is mounted inside the chat pages only. The engine (`sidecars/agents`) serves each page over loopback behind a per-page key, and decides browser availability on every call from two facts: Chrome is installed, and `playwright-core` is unpacked under the data folder. Rust installs that library with `curl` + checksum and reports the same two facts to the welcome and Settings.

**Tech Stack:** React 19 + Tailwind 4 (`tw:` prefix), Hono on Bun/Node (engine), Rust (Tauri v2 commands, `sha2`), vitest, `cargo test`.

**Spec:** `docs/superpowers/specs/2026-12-09-artifacts-and-browser-design.md`

## Global Constraints

- Work only in `.claude/worktrees/artifacts-browser` on `feat/artifacts-browser`. Never push, never merge to `main`.
- Commits: Conventional Commits, scoped, **no `Co-Authored-By` or any AI trailer**.
- Every copied Tailwind class gets the `tw:` prefix; `@/…` imports become `@agents/…`; custom CSS classes (`prose`, `drag-region`, …) are not prefixed. Any new token goes in `src/agents/tokens.css`.
- The dock is never mounted in `WorkspacePage`, `CanvasPage`, or anywhere under or beside `.term-stack`.
- Nothing of `playwright-core` is compiled into the engine; `assertStandsAlone` in `sidecars/agents/build.ts` is not touched.
- Rust adds no HTTP client: network is `curl`. A command that spawns a process is an `async fn` running its body in `spawn_blocking`.
- No secret, page HTML, or address carrying a key goes to `diag` or any log.
- User-facing copy says "this computer", never "this Mac".
- `frame-src` becomes exactly `http://127.0.0.1:*`. No other CSP directive changes.
- Version files are not touched. Changelog bullets go under `## Unreleased`.
- Memory: one build or test suite at a time. **Ask the founder before any `tauri build` or `tauri dev`.**
- Engine tests must pass twice, from `sidecars/agents`: `pnpm test` and `bunx --bun vitest run --config vitest.bun.config.ts`.
- Every difference from Rooms' sidecar gets a row in `sidecars/agents/README.md`; every difference in the screens a row in `src/agents/README.md`.

## Review Focus

1. A page key of the wrong length or not hex: the page route answers the same 404 as an unknown id, and never throws (`timingSafeEqual` throws on unequal lengths). Test in Task 1.
2. `browser-lib/current` exists but the library under it is broken or half-unpacked: the browser answers the plain "not installed" refusal, and the engine keeps running. Test in Task 6.
3. Install fails midway (offline, no `curl`, checksum mismatch, `tar` fails): the previous library, if any, still loads; the error is one sentence. Test in Task 9.
4. The library or Chrome goes away while the dock is open: the next browser call refuses, and the dock shows the setup panel instead of a dead picture. Test in Task 7.
5. An artifact whose conversation or row is gone (card clicked from a stale list): the dock shows a notice with Close, not a blank frame. Test in Task 3.

---

## Stage 1: the dock and artifacts

### Task 1: The engine serves a sealed page

**Files:**
- Create: `sidecars/agents/src/http/routes/artifactPages.ts`, `sidecars/agents/src/http/routes/artifactPages.test.ts`
- Modify: `sidecars/agents/src/http/server.ts` (mount after `passThroughRoutes`, before the token middleware), `sidecars/agents/src/http/context.ts` (`pageSecret: string`), `sidecars/agents/src/main.ts` (load it), `sidecars/agents/src/http/routes/artifacts.ts`, `sidecars/agents/shared/src/api.ts` (`ArtifactResponse` gains `pageUrl: string`)

**Interfaces:**
- Produces:
  - `export const ARTIFACT_PAGE_PREFIX = "/api/artifact-pages"`
  - `sealed(html: string): string`
  - `export const PAGE_POLICY: string` (the policy string now in `src/agents/lib/sealArtifact.ts`, same directives)
  - `loadPageSecret(dataDir: string): string` (file `artifact-page-key`, created 0600, same shape as `loadPassThroughSecret`)
  - `pageKey(secret: string, artifactId: string): string` (HMAC-SHA256, hex)
  - `pagePath(secret: string, artifactId: string): string` → `/api/artifact-pages/<id>?key=<key>`
  - `artifactPageRoutes(deps: { secret: string; find: (id: string) => { html: string } | null }): Hono`
  - `GET /api/artifacts/:id` answers `{ artifact, pageUrl }` where `pageUrl` is `http://127.0.0.1:<the engine's port>` + `pagePath(...)`.

- [ ] **Step 1: Write the failing tests** in `artifactPages.test.ts`:

```ts
const secret = "s".repeat(64);
const app = artifactPageRoutes({ secret, find: (id) => (id === "art_1" ? { html: "<!doctype html><p>hi</p>" } : null) });
const get = (path: string, headers = {}) => app.request(path, { headers });

it("serves the page with the policy as a header", async () => {
  const res = await get(pagePath(secret, "art_1"));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(res.headers.get("content-security-policy")).toBe(PAGE_POLICY);
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  // The meta lock is added too, straight after the doctype: two locks, as in Rooms.
  expect(await res.text()).toBe(sealed("<!doctype html><p>hi</p>"));
  expect(sealed("<p>x</p>").startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
});
it("refuses any request with an Origin, before looking at the key", async () => {
  expect((await get(pagePath(secret, "art_1"), { origin: "tauri://localhost" })).status).toBe(403);
  expect((await get("/api/artifact-pages/art_1?key=wrong", { origin: "https://x.example" })).status).toBe(403);
});
it("answers one 404 for a wrong key, a missing key, a short key, a non-hex key and an unknown page", async () => {
  const bodies = await Promise.all(
    ["/api/artifact-pages/art_1?key=" + "0".repeat(64), "/api/artifact-pages/art_1", "/api/artifact-pages/art_1?key=ab",
     "/api/artifact-pages/art_1?key=zz!!", pagePath(secret, "art_nope")].map(async (p) => {
      const res = await get(p);
      expect(res.status).toBe(404);
      return res.text();
    }),
  );
  expect(new Set(bodies).size).toBe(1);
});
it("gives each page its own key", () => expect(pageKey(secret, "a")).not.toBe(pageKey(secret, "b")));
it("names PAGE_POLICY with no network and no forms", () => {
  expect(PAGE_POLICY).toContain("connect-src 'none'");
  expect(PAGE_POLICY).toContain("form-action 'none'");
  expect(PAGE_POLICY).toContain("default-src 'none'");
});
```

- [ ] **Step 2: Run** `pnpm test artifactPages` from `sidecars/agents`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the module. Compare keys only after checking equal length. The route serves `sealed(html)`, where `export function sealed(html: string): string` is a copy of `sealArtifact` from `src/agents/lib/sealArtifact.ts` using `PAGE_POLICY`.
- [ ] **Step 4: Wire** `server.ts`, `context.ts`, `main.ts`, and `pageUrl` in `artifacts.ts`. Add to `server` tests (or `artifactPages.test.ts` with `createApp`): the page route answers 200 with NO engine token header, and `GET /api/artifacts/art_1` still demands the token.
- [ ] **Step 5: Run both engine test runs.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(agents-engine): serve an agent's page over loopback behind its own key`. Add the README row in the same commit.

### Task 2: The dock frame, on chat pages

**Files:**
- Create (copy from Rooms `apps/desktop/src/features/dock/`): `src/agents/features/dock/{DockFrame.tsx,DockProvider.tsx,useDock.ts,Dock.tsx}`; `src/agents/features/dock/dockWidth.ts` + `dockWidth.test.ts`
- Modify: `src/agents/features/conversation/AgentView.tsx`, `src/agents/features/lead/LeadView.tsx`, `src/agents/components/RoomsIcons.tsx` (add `ExpandIcon` and any icon the copies import that is missing; copy from Rooms' `RoomsIcons.tsx`), `src/agents/agents.css` (Rooms' dock lines from `apps/desktop/src/styles/app.css`, commit `458078e`)

**Interfaces:**
- Produces:
  - `type Docked = { kind: "page"; artifact: ArtifactRef } | { kind: "browser" }`
  - `useDock(): { docked: Docked | null; show(d: Docked): void; close(): void }`
  - `<DockProvider place={string}>`: closes the dock when `place` changes.
  - `<ChatWithDock place={string}>{chat}</ChatWithDock>` exported from `dock/Dock.tsx`: a `tw:flex tw:min-w-0 tw:flex-1 tw:relative` row holding the chat column and `<Dock />` in an `ErrorBoundary name="what is docked here"`.
  - `dockWidth(pointerX: number, shared: { right: number; width: number }): number` with `NARROWEST_PX = 360`, `CONVERSATION_KEEPS_PX = 340`; storage key `conduit.dock.width`.
- In this task `Dock` renders `null` for both kinds; Tasks 3 and 7 fill them.

- [ ] **Step 1: Failing test** `dockWidth.test.ts`:

```ts
expect(dockWidth(700, { right: 1200, width: 1000 })).toBe(500);
expect(dockWidth(1100, { right: 1200, width: 1000 })).toBe(360);   // never narrower
expect(dockWidth(100, { right: 1200, width: 1000 })).toBe(660);    // conversation keeps 340
```

- [ ] **Step 2: Run** `pnpm test dockWidth`. Expected: FAIL.
- [ ] **Step 3: Copy the four files**, extract the arithmetic into `dockWidth.ts`, apply the Global Constraints' renames.
- [ ] **Step 4: Mount.** `AgentView` wraps `DirectChatView` in `<ChatWithDock place={`agent:${agentId}`}>`; `LeadView` wraps the ready `LeadChat` in `<ChatWithDock place={`lead:${projectId}`}>`. The chat column keeps its current classes inside a `tw:flex tw:min-w-0 tw:flex-1 tw:flex-col` child.
- [ ] **Step 5: Run** `pnpm test` and `pnpm exec tsc --noEmit`. Expected: PASS, no errors.
- [ ] **Step 6: Commit** `feat(agents): a dock beside an agent's chat`.

### Task 3: Artifact cards and the page dock

**Files:**
- Create (copy from Rooms `features/artifact/`): `src/agents/features/artifact/{ArtifactCards.tsx,PageDock.tsx}`; `src/agents/features/artifact/pageFrame.test.ts`; `src/iframe.seam.test.ts`
- Modify: `src/agents/features/conversation/MessageGroup.tsx` (restore `{message.authorKind === "lead" && <ArtifactCards message={message} />}` where Rooms has it), `src/agents/features/dock/Dock.tsx` (`page` kind renders `PageDock`), `src/agents/api/queries.ts` (`useArtifact` exposes `pageUrl`), `src-tauri/tauri.conf.json` (`"frame-src": "http://127.0.0.1:*"`), `src/agents/README.md` ("Cut" loses artifact cards and the dock; one row for "a page is loaded from the engine, not `srcdoc`")

**Interfaces:**
- Consumes: `useDock`, `Docked` (Task 2); `ArtifactResponse.pageUrl` (Task 1).
- Produces: `export function frameSrc(pageUrl: string | undefined): string | null` in `PageDock.tsx` (null unless it starts `http://127.0.0.1:` and contains `/api/artifact-pages/`).

- [ ] **Step 1: Failing tests.**

`pageFrame.test.ts`:
```ts
expect(frameSrc("http://127.0.0.1:8559/api/artifact-pages/a?key=k")).toBe("http://127.0.0.1:8559/api/artifact-pages/a?key=k");
expect(frameSrc("https://evil.example/api/artifact-pages/a")).toBeNull();
expect(frameSrc("http://127.0.0.1:8559/api/other")).toBeNull();
expect(frameSrc(undefined)).toBeNull();
```

`src/iframe.seam.test.ts` (model on `src/confirm.seam.test.ts`): walk `src/**/*.tsx`; the only file containing `<iframe` is `src/agents/features/artifact/PageDock.tsx`, and that file contains `sandbox="allow-scripts"` and does not contain `allow-same-origin` or `srcDoc`.

- [ ] **Step 2: Run** `pnpm test pageFrame iframe.seam`. Expected: FAIL.
- [ ] **Step 3: Copy the two components.** In `PageDock`, `ArtifactPage` renders `<iframe src={frameSrc(data.pageUrl)} sandbox="allow-scripts" title={artifact.title} className="tw:min-h-0 tw:flex-1 tw:border-0 tw:bg-white" />`; while loading it keeps Rooms' skeleton; on an error or a null `frameSrc` it renders Rooms' `Notice` reading "This page is no longer here." with a Close button (Review Focus 5). Remove the `sealArtifact` call from the window path (the engine seals); keep `lib/sealArtifact.ts` and its test until Task 11 decides.
- [ ] **Step 4: CSP and MessageGroup.** Change `frame-src`; restore the cards line.
- [ ] **Step 5: Run** `pnpm test`, `pnpm exec tsc --noEmit`, and `cargo test --manifest-path src-tauri/Cargo.toml csp` (if a test pins the CSP, update its expected `frame-src`). Expected: PASS.
- [ ] **Step 6: Commit** `feat(agents): pages an agent writes open beside its chat`.

### Task 4: GATE — a page in a bundled build (by hand)

No code. **Ask the founder before building.**

- [ ] **Step 1:** From `sidecars/agents`: `bun run build.ts`. Then `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev pnpm tauri build --debug --no-bundle`, and run the built binary with the same variable.
- [ ] **Step 2:** Ask a hired agent: "Write a page titled Frame proof with an inline script that sets the body text to OK, loads `https://cdn.jsdelivr.net/npm/canvas-confetti` and tries `fetch('https://example.com')`, printing whether the fetch failed."
- [ ] **Step 3: Expected:** the card appears; the dock opens; the page shows OK and "fetch failed"; `…/ConduitTauri-dev/logs/conduit.log` has no `securitypolicyviolation` line from the app itself.
- [ ] **Step 4:** If the frame stays blank, STOP. Record the log line in the spec's "Unverified" section and report; do not widen `script-src`.

### Task 5: A Lead may write a page

**Files:**
- Modify: `sidecars/agents/src/leads/appTools.ts` (add `artifactOnly(speaker, reply)` to the returned object: `reply ? [writeArtifact(speaker, reply)].map(answeringRefusals) : []`), `sidecars/agents/src/chat/leadTurns.ts:237` (`turn.conduit ? appTools.artifactOnly(project, replyBeingWritten) : …`), `sidecars/agents/src/leads/prompts.ts` (new `export const LEAD_APP_TOOLS = ["write_artifact"] as const`; the Conduit Lead system prompt gains one sentence naming `write_artifact`: "To show the person something better seen than read, write a page with write_artifact; they open it beside this chat."), `sidecars/agents/src/leads/conduitLeadPrompt.test.ts`, `sidecars/agents/src/leads/appTools.test.ts`

**Interfaces:**
- Produces: `AppTools.artifactOnly(speaker: Project, reply: ReplyBeingWritten | null): AppTool[]`; `LEAD_APP_TOOLS`.

- [ ] **Step 1: Failing tests.** In `conduitLeadPrompt.test.ts`, both existing assertions become `toEqual(new Set([...LEAD_FLEET_TOOLS, ...LEAD_APP_TOOLS]))`. In `appTools.test.ts`: `artifactOnly(lead, reply).map(t => t.name)` equals `["write_artifact"]`, and `artifactOnly(lead, null)` equals `[]`.
- [ ] **Step 2: Run** `pnpm test conduitLeadPrompt appTools`. Expected: FAIL.
- [ ] **Step 3: Implement.** Check `toolsNamedIn` in the prompt test recognises `write_artifact` (extend its pattern if it only matches `fleet_`).
- [ ] **Step 4: Run both engine test runs.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(agents-engine): a project's Lead can write a page`, with the README row.

---

## Stage 2: the browser

### Task 6: Availability and the loader (engine)

**Files:**
- Create: `sidecars/agents/src/browser/chromePaths.json`, `sidecars/agents/src/browser/availability.ts` + `availability.test.ts`, `sidecars/agents/runtime/browserLib.ts` + `browserLib.test.ts`
- Delete: `sidecars/agents/runtime/noBrowser.ts`
- Modify: `sidecars/agents/build.ts` (resolve `playwright-core` to `runtime/browserLib.ts`), `sidecars/agents/src/config.ts` (remove `"/api/browser"` from `EMBEDDED_BLOCKED_PATHS`; add `browserLibDir: string` = `<dataDir>/browser-lib`), `sidecars/agents/src/http/routes/browser.ts` (availability route + gate), `sidecars/agents/src/main.ts` (`browser` passed to `createAppTools` always; `available` passed too), `sidecars/agents/src/leads/appTools.ts:558` (`browser && available()` ), `sidecars/agents/shared/src/browser.ts`

**Interfaces:**
- Produces:
  - `chromePaths.json`: `{ "darwin": ["/Applications/Google Chrome.app", "~/Applications/Google Chrome.app"], "win32": ["%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe", "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe", "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe"], "linux": ["/opt/google/chrome/chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"] }`
  - `interface BrowserAvailability { chrome: boolean; library: boolean; libraryVersion: string | null; wantedVersion: string }` in `shared/src/browser.ts`; `browserRoutes.availability = () => "/api/browser/availability"`.
  - `export const WANTED_VERSION: string` (the exact `playwright-core` version, read from `package.json` at build time via import).
  - `availability(deps: { libDir: string; platform: string; env: Record<string, string | undefined>; home: string; exists: (p: string) => boolean; read: (p: string) => string | null }): BrowserAvailability`. `library` is true only when `<libDir>/current` names a version equal to `WANTED_VERSION` and `<libDir>/<version>/package/package.json` exists.
  - `export const BROWSER_NOT_SET_UP = "The browser is not set up on this computer. Set it up in Settings, under General."`
  - Routes: every `/api/browser/*` route except `availability` answers `HttpError("not_found", BROWSER_NOT_SET_UP)` with code `browser_unavailable` when `!(chrome && library)`.
  - `runtime/browserLib.ts`: `export const chromium` whose `launchPersistentContext(...args)` `require`s `<CONDUIT_BROWSER_LIB or <dataDir>/browser-lib>/<current>/package` and forwards; any failure to load throws `new Error(BROWSER_NOT_SET_UP)`.

- [ ] **Step 1: Failing tests.**

`availability.test.ts` (fake `exists`/`read`):
```ts
const base = { libDir: "/d/browser-lib", env: {}, home: "/Users/u" };
it("is ready with Chrome and the wanted library", …  // exists: Chrome.app + package.json; read(current) = WANTED_VERSION
  expect(a).toEqual({ chrome: true, library: true, libraryVersion: WANTED_VERSION, wantedVersion: WANTED_VERSION }));
it("finds Chrome in the home Applications folder on macOS", …);
it("expands %ProgramFiles% on Windows and reports false when unset", …);
it("reports library false, with the old version, when current names another version", … libraryVersion: "1.0.0", library: false);
it("reports library false when current exists but the package folder does not", …);
it("reports library false when current holds a path with a slash or ..", …);  // read(current) = "../x"
it("has a list for every platform in chromePaths.json", () => expect(Object.keys(paths).sort()).toEqual(["darwin", "linux", "win32"]));
```

`browserLib.test.ts`: with `CONDUIT_BROWSER_LIB` pointing at an empty temp dir, `chromium.launchPersistentContext("x", {})` rejects with `BROWSER_NOT_SET_UP`; with `current` naming a folder whose `package/index.js` is `throw new Error("boom")`, it rejects with `BROWSER_NOT_SET_UP` and the process is alive (Review Focus 2); with `package/index.js` exporting `{ chromium: { launchPersistentContext: async () => "ok" } }`, it resolves `"ok"`.

Route test (in `browser.test.ts` or new `routes/browser.test.ts`): unavailable → `GET /api/browser` is 404 with code `browser_unavailable`, `GET /api/browser/availability` is 200; with `config.embedded = true` and available → `GET /api/browser` is 200.

`appTools.test.ts`: a hired agent's tools include `browser_open` when `available()` is true and none of the four when false.

- [ ] **Step 2: Run** the four test files. Expected: FAIL.
- [ ] **Step 3: Implement.** In `browser.ts` change only the refusal sentence: "this Mac" → "this computer".
- [ ] **Step 4: Run both engine test runs,** then `bun run build.ts` (ask first; one build). Expected: PASS, and the build's `assertStandsAlone` passes.
- [ ] **Step 5: Commit** `feat(agents-engine): the browser is on while Chrome and its driver are present`, rewriting the two README rows.

### Task 7: The browser screens

**Files:**
- Create (copy from Rooms `features/browser/`): `src/agents/features/browser/{BrowserDock.tsx,BrowserView.tsx,AgentCursor.tsx,useAgentAtTheBrowser.ts}`; `src/agents/features/browser/BrowserSetup.tsx`; `src/agents/features/browser/setupRows.ts` + `setupRows.test.ts`; `src/agents/lib/openOutside.ts` (move the function out of `useProseClicks.ts`); `src/browserKey.ts` + `src/browserKey.test.ts`
- Modify: `src/agents/features/dock/Dock.tsx` (`browser` kind; call `useAgentAtTheBrowser()`), `src/agents/api/queries.ts` (`useBrowserAvailability()`, refetched on window focus and after install), `src/agents/features/conversation/DirectChatView.tsx` and `src/agents/features/lead/LeadView.tsx` (globe `IconButton label="Open the browser"` in `ConversationHeader`'s `actions`), `src/agents/components/RoomsIcons.tsx` (`GlobeIcon`, `ArrowLeftIcon`, `ArrowRightIcon`, `ExternalIcon` if missing), `src/App.tsx` (shortcut), `src/agents/index.ts` (export `toggleBrowserDock` event name), `src/agents/README.md`

**Interfaces:**
- Consumes: `BrowserAvailability`, `browserRoutes.availability` (Task 6); `useDock` (Task 2).
- Produces:
  - `browserSetupRows(a: BrowserAvailability): { id: "chrome" | "library"; title: string; line: string; action: "install" | "update" | "download-chrome" | null }[]`: only the missing things. Copy: library missing → title "Browser driver", line "A small download Conduit needs to run Chrome for your agents.", action `install`; `libraryVersion` set but not wanted → line "Needs an update for this version of Conduit.", action `update`; Chrome missing → title "Google Chrome", line "The browser uses the Chrome installed on this computer.", action `download-chrome` (opens `https://www.google.com/chrome/` outside).
  - `<BrowserSetup availability onInstall />`: rendered inside `DockFrame` (label "Browser", thing "the browser") in place of `BrowserDock` whenever `!(chrome && library)`. `onInstall` is a prop; with no `onInstall` given the Install button is not drawn (Task 9 supplies it).
  - `browserKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }, mac: boolean): boolean`: ⌥⌘B on macOS, Ctrl+Alt+B elsewhere, never with Shift.
  - Window event `conduit:toggle-browser-dock`, which `ChatWithDock` listens for and toggles `{ kind: "browser" }`.

- [ ] **Step 1: Failing tests.**

`setupRows.test.ts`:
```ts
expect(browserSetupRows({ chrome: true, library: true, libraryVersion: "1", wantedVersion: "1" })).toEqual([]);
expect(browserSetupRows({ chrome: false, library: false, libraryVersion: null, wantedVersion: "1" }).map(r => [r.id, r.action]))
  .toEqual([["library", "install"], ["chrome", "download-chrome"]]);
expect(browserSetupRows({ chrome: true, library: false, libraryVersion: "0.9", wantedVersion: "1" })[0].action).toBe("update");
// no row's text says "Mac"
```
`browserKey.test.ts`: true for ⌥⌘B on mac and Ctrl+Alt+B off mac; false for ⇧⌘B (the task board's), for ⌘B, and for Ctrl+Alt+B on mac.

Dock test (happy-dom, name the environment in the file as the four existing DOM tests do): with availability `{chrome:true, library:false}` and `docked = {kind:"browser"}`, the dock renders the text "Browser driver" and no `img`; when availability flips to ready the browser's tab strip renders (Review Focus 4, in reverse and forward).

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Copy and adapt.** `BrowserDock`'s queries treat a `browser_unavailable` answer as "refetch availability", so a library removed mid-use swaps to `BrowserSetup`. The shortcut in `App.tsx` fires only when the route is `agent` or `lead`, agents are on, and the welcome is not covering; it dispatches the window event.
- [ ] **Step 4: Run** `pnpm test` and `pnpm exec tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(agents): the in-app browser beside an agent's chat`.

### Task 8: GATE — the founder's test of the library under Bun (by hand)

No code. **Ask the founder before building.**

- [ ] **Step 1:** Unpack by hand: `mkdir -p "$D/agents/browser-lib/$V" && curl -sL https://registry.npmjs.org/playwright-core/-/playwright-core-$V.tgz | tar -xz -C "$D/agents/browser-lib/$V" && printf %s "$V" > "$D/agents/browser-lib/current"` with `D=~/Library/Application\ Support/ConduitTauri-dev` and `V` = `WANTED_VERSION`.
- [ ] **Step 2:** Build the engine and run the dev app isolated (`CONDUIT_DATA_DIR_NAME=ConduitTauri-dev`). Open a hired agent's chat, press the globe, open `example.com`, click a link, type in a field. Then ask the agent to "open example.com in the browser and tell me the heading".
- [ ] **Step 3: Expected:** the picture appears and follows input; the agent's pointer and word show while it drives; the pane opens by itself when the agent starts.
- [ ] **Step 4:** If the library will not load or Chrome will not launch under the Bun binary, STOP and report the first error line. The fallback is the spec's approach 2 (rewrite `browser.ts` over Chrome's protocol; Tasks 9 and 10's library half are then dropped). That is a new plan, not a step here.

### Task 9: Installing the library (Rust)

**Files:**
- Create: `src-tauri/src/browser_lib.rs`
- Modify: `src-tauri/src/lib.rs` (register `browser_lib_install`, `browser_lib_remove`, `browser_facts`), `src/agents/features/browser/BrowserSetup.tsx` caller wiring in `Dock.tsx` (`onInstall` → `invoke("browser_lib_install")`, then refetch availability)

**Interfaces:**
- Produces (all pure unless noted):
  - `pub const VERSION: &str` and `pub const SHA512_HEX: &str` (from `npm view playwright-core@<VERSION> dist.integrity`, base64 decoded to hex; record the command in a comment).
  - `pub fn tarball_url(version: &str) -> String` → `https://registry.npmjs.org/playwright-core/-/playwright-core-<version>.tgz`
  - `pub fn curl_args(url: &str, out: &Path) -> Vec<OsString>`: `-q` first, `--fail`, `--silent`, `--show-error`, `--location`, `--proto =https`, `--proto-redir =https`, `--max-time 120`, `--max-filesize 67108864`, `-o <out>`, `--`, url last.
  - `pub fn checksum_ok(bytes: &[u8], want_hex: &str) -> bool`
  - `pub fn lib_dir(data_dir: &Path) -> PathBuf` → `<data_dir>/agents/browser-lib`
  - `pub fn install_from(tarball: &Path, lib: &Path, version: &str, want_hex: &str) -> Result<(), String>` (checksum, `tar -xzf` into `.new-<uuid>`, rename to `<version>`, write `current`, remove other version folders; any failure removes the staging folder and leaves `current` as it was).
  - `pub fn installed_version(lib: &Path) -> Option<String>` (refuses a `current` with `/`, `\` or `..`).
  - Commands: `async fn browser_lib_install() -> Result<(), String>`, `async fn browser_lib_remove() -> Result<(), String>`, both `spawn_blocking`; errors are one sentence: "Could not download the browser driver. Check your connection and try again." / "The download did not match what Conduit expected, so it was not installed."

- [ ] **Step 1: Failing tests** in `browser_lib.rs` (`#[cfg(test)]`, temp dirs under `std::env::temp_dir()` with a uuid, tar tests `#[cfg(unix)]` behind a module `ONE_AT_A_TIME` mutex):

```rust
#[test] fn the_pinned_version_is_the_engines() {
    let pkg = include_str!("../../sidecars/agents/package.json");
    assert!(pkg.contains(&format!("\"playwright-core\": \"{VERSION}\"")));   // exact pin, no caret: change package.json in this task
}
#[test] fn curl_takes_no_option_from_its_caller() { /* args[0] == "-q"; last == url; second-last == "--"; contains "--proto", "=https" */ }
#[test] fn checksum_refuses_one_changed_byte() { … }
#[test] fn checksum_is_not_case_or_length_fooled() { /* uppercase hex ok; truncated hex false; empty false */ }
#[test] fn a_good_tarball_installs_and_names_itself_current() { /* build a .tgz holding package/package.json; install_from; installed_version == Some(v) */ }
#[test] fn a_bad_checksum_leaves_the_old_library() { /* install v1 good, then v2 with wrong hex: Err, installed_version == Some(v1), no .new-* left */ }
#[test] fn a_broken_tarball_leaves_the_old_library() { /* tarball = b"not a tarball" with ITS correct hash: Err, v1 still current, no .new-* left */ }
#[test] fn installing_removes_older_versions() { … }
#[test] fn current_with_a_path_in_it_is_not_believed() { /* write "../x" → None */ }
```

- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml browser_lib -- --test-threads=1`. Expected: FAIL to compile.
- [ ] **Step 3: Implement.** Pin `playwright-core` exactly in `sidecars/agents/package.json` (drop the caret) and update the lockfile. Use `no_window()` and `close_inherited_fds` on the `curl` and `tar` children as other spawns in the crate do. Log with `diag::info("browser_lib", "installed <version>")` and failures without the URL's query (there is none) or any path under the user's home beyond the data dir.
- [ ] **Step 4: Run** the test filter, then `cargo fmt` and `cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings`. Expected: PASS, clean.
- [ ] **Step 5: Commit** `feat(browser): install the browser driver on request, checked against a pinned hash`.

### Task 10: The welcome row and Settings

**Files:**
- Modify: `src-tauri/src/setup_facts.rs` (`pub browser: BrowserFact { chrome: bool, library: bool, needs_update: bool }`), `src-tauri/src/browser_lib.rs` (`pub fn chrome_installed(platform, env, home, exists) -> bool` reading `include_str!("../../sidecars/agents/src/browser/chromePaths.json")`), `src/welcome/setupRows.ts` + `setupRows.test.ts` (optional row id `"browser"`), the welcome step component that draws rows (an Install button for `install: "browser"`), `src/components/GeneralSettings.tsx` (a `SettingRow` "Browser for agents" under the agents switch: status line, Install / Update / Remove), `src/settingsNav.ts` + its test (keywords: browser, chrome, playwright, web)

**Interfaces:**
- Consumes: `browser_lib_install`, `browser_lib_remove`, `installed_version`, `VERSION` (Task 9); `chromePaths.json` (Task 6).
- Produces: `SetupFacts.browser`; `SetupRow` with `id: "browser"`, `install?: "browser"`.

- [ ] **Step 1: Failing tests.**

Rust: `chrome_paths_are_the_engines_file` (the JSON parses and has exactly `darwin`, `linux`, `win32`); `chrome_is_found_in_the_home_applications_folder`; `an_unset_windows_variable_is_not_a_root_path` (`%ProgramFiles%` unset → that entry is skipped, never `\Google\Chrome…`).

`setupRows.test.ts`: with `browser: {chrome:true, library:true, needsUpdate:false}` the optional rows contain a `browser` row with state done and no install; `{chrome:true, library:false}` → `install: "browser"`; `{chrome:false, library:true}` → line mentions "Google Chrome" and no install; the existing "lead" word test still passes; the row is in `optional`, never `needed`.

`settingsNav` test: searching "chrome" and "browser" both find General.

- [ ] **Step 2: Run** `pnpm test setupRows settingsNav` and the cargo filter `setup_facts browser_lib`. Expected: FAIL.
- [ ] **Step 3: Implement.** The row is drawn only while `agentsEnabled` is on and the engine binary exists (`find_binary` is Some); otherwise it is absent, as tmux is on Windows.
- [ ] **Step 4: Run** `pnpm test`, `pnpm exec tsc --noEmit`, `cargo test --manifest-path src-tauri/Cargo.toml`, `cargo clippy … -D warnings`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(welcome): offer the browser for agents during setup and in Settings`.

### Task 11: The record

**Files:**
- Modify: `CLAUDE.md` (new section "Where artifacts and the in-app browser live": the page route and its door, why not `srcdoc`, the one-iframe seam, dock only on chat pages, availability decided per call in the engine and again in Rust from one JSON, the loader stand-in and why nothing is compiled in, install steps and the pin test, what is unverified; correct the embedded rule's sentence that nothing reaches the browser), `CHANGELOG.md` (`## Unreleased`: `Added — Pages beside a chat.`, `Added — A browser inside Conduit for agents.`, `Added — Browser setup in the welcome and Settings.`, `Changed — A project's Lead can write a page.`), `sidecars/agents/README.md`, `src/agents/README.md`, the spec's "Unverified" section (what the two gates showed)
- Delete if now unused: `src/agents/lib/sealArtifact.ts` + test (the engine seals); keep them if anything still imports them.

- [ ] **Step 1:** Write the sections. State only what was run; list the rest under "Unverified".
- [ ] **Step 2: Run the pre-PR checks** from `CONTRIBUTING.md`: `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`, both engine test runs, `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test`. One at a time. Expected: all PASS.
- [ ] **Step 3: Commit** `docs(agents): where artifacts and the in-app browser live`.
