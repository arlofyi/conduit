# The agent screens

Hired agents in Conduit: their rows in the sidebar, the Hire dialog, each agent's chat, and
its pane (instructions, persona, notes, memory, schedules).

These are **Conduit Rooms' own components**, copied from `conduit-rooms`
`apps/desktop/src` at commit `458078e`, with Rooms' folder structure kept so a later copy
is a readable diff. The engine they talk to is `sidecars/agents` (started by
`src-tauri/src/agents_host.rs`). Design:
`docs/superpowers/specs/2026-12-08-hired-agents-design.md`.

Use only what `index.ts` exports: `AgentsProvider`, `AgentsSection`, `AgentView`,
`useHireAgent`, and for a project's Lead `LeadView` and `useLeadsAvailable`.

## What differs from Rooms

| What | Why |
| --- | --- |
| Every Tailwind class carries `tw:` | Conduit's Tailwind is prefixed (`src/tailwind.css`): its own CSS uses `.hidden`/`.visible` as state classes on live terminals |
| `@/…` imports are `@agents/…` | Conduit has no `@/` alias |
| `api/client.ts` asks Conduit for the engine (`agents_endpoint`), retries once on a new port | No dev proxy here; Conduit starts the engine |
| `features/workspace/AgentsProvider.tsx` replaces Rooms' `WorkspaceProvider` | The app around these screens is Conduit's. It lists hired agents only and hands "open" to Conduit |
| `features/shell/ContactActions.tsx` is the hired-agent third of Rooms' file | No services; Conduit's products are its own |
| `agents.css` is unlayered; derived colours are on `:root` | Conduit's `theme.css` is unlayered and would beat a layer; dialogs are drawn in a portal on `<body>` |
| `tokens.css` holds only the theme tokens Conduit's Tailwind lacked | The rest were already there, under the same names |
| A local `confirm()` is named `carryOut()` in two files | `src/confirm.seam.test.ts` forbids a bare `confirm(` |
| `agents.css` carries the part of Tailwind's base reset the components assume, scoped to `.agents-root` | Conduit runs Tailwind without its reset; unscoped it would restyle the whole app. `.agents-root` is also on `DIALOG_SURFACE` and `POPOVER_SURFACE`, which are drawn in a portal |
| The Hire dialog says what an agent can do HERE | Inside Conduit an agent has no leads to ask and reads no repo (see `sidecars/agents/README.md`) |
| `Avatar` centres its letter with grid, not flex | Conduit's WebKit drew the letter bottom-left in a small flex box (measured) |
| `features/artifact/PageDock.tsx` loads its frame from the engine (`pageUrl`, checked by `pageFrame.ts`) instead of filling it from a string; `lib/sealArtifact.ts` is no longer called by it | A frame filled from a string takes on the window's own policy, and Conduit's allows no inline script. The engine seals and serves the page (`sidecars/agents`, `routes/artifactPages.ts`). `src/iframe.seam.test.ts` keeps this the app's only frame |
| `features/dock/Dock.tsx` has `ChatWithDock`, and the dock is mounted inside `AgentView` and `LeadView`, not in a shell; `dockWidth.ts` holds the drag arithmetic; the width key is `conduit.dock.width` | Beside the workspace or the canvas a dock would change the box every terminal is fitted to |
| `features/browser/`: `BrowserPane.tsx`, `BrowserSetup.tsx`, `setupRows.ts`, `installer.ts`, `BrowserButton.tsx` are new; `BrowserDock` takes `onUnavailable`; `useBrowser(ready)` and `useBrowserAvailability` in `api/queries.ts`; `lib/openOutside.ts` copied back | Conduit ships neither Chrome nor the library that drives it. The dock asks the engine which are here and shows the browser or what to set up; a refused call (`browser_unavailable`) is believed at once. The globe button is in the chat's header because Conduit has no shell bar for it |
| `lib/serial.ts`, `setBrowserShown` in `api/browserLive.ts`, sent from `features/dock/Dock.tsx` | While an agent's chat is on show the engine is told so, in order, and the agent then opens pages in the browser instead of fetching them out of sight |
| `features/dock/toggleEvent.ts`; the key is Option+Command+B (Ctrl+Alt+B elsewhere), decided in `src/browserKey.ts` | Rooms' Shift+Command+B is Conduit's task board |
| `browser-driven` is a `tw:` utility in `tokens.css`, still under reduced motion | It was a utility in Rooms' `app.css`, which is not copied |
| Four DOM tests name `happy-dom` themselves | Rooms' suite runs in happy-dom; Conduit's default is node |

## A project's Lead

`features/lead/` is Conduit's, not copied from Rooms: `LeadView` (the chat, built from the
copied header, message stream and composer), `StartedSessions` (the cards under a reply
that started or messaged a session; Rooms' card, opened by Conduit's id and fed through a
context only `LeadView` provides, so `MessageGroup` draws none anywhere else), `useLead` (asks Conduit for the Lead's two
addresses, hands them to the engine's `POST /api/leads/open`, opens again when the event
stream comes back) and `leadState.ts` (pure, tested). Everything Conduit knows arrives as
props from `src/components/LeadPanel.tsx`; nothing here reads Conduit's store. The two
addresses carry the Lead's key and are kept nowhere in the window.
`useLeadsAvailable` (in `AgentsProvider.tsx`) is what the sidebar asks before a click on a
project's name opens a Lead. See "Where the project Lead lives" in the root `CLAUDE.md`.

## Services

`features/connector/ConnectDialog.tsx` (Rooms' "Connect a service": the catalogue, sign-in,
"Add one by address") is opened from Settings → MCP servers. `useConnectedServices` gives
that page each connected service with the loopback address a coding agent is given for it,
and `src/serviceSync.ts` keeps Conduit's MCP list in step. A service row's address carries
its key and is never shown. Design: `docs/superpowers/specs/2026-12-08-services-design.md`.

## Cut

Not copied, with a comment where each was cut: the services tab in an agent's pane, the product dialog,
started-session cards, task and doc links, rooms,
Rooms' own shell, settings and theme picker.

## Two things that will bite

- **A custom CSS class is not a utility.** `prose`, `mention`, `task-ref`, `cell-mark`,
  `cell-note`, `copy-code`, `is-num`, `is-path` come from `agents.css` and must NOT be
  prefixed. `lib/richTables.test.ts` caught exactly that.
- **A new token goes in `tokens.css`, which `src/tailwind.css` imports LAST.** The
  `--color-*: initial` resets there clear every token defined before them; imported any
  earlier, these tokens silently produce no CSS.
