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
| Four DOM tests name `happy-dom` themselves | Rooms' suite runs in happy-dom; Conduit's default is node |
| `lib/useProseClicks.ts` is mounted once in `AgentsProvider`; a link opens through Conduit's `open_external` and is never followed by the window (`lib/proseLink.ts`); Copy goes through `lib/copyText.ts` (`clipboard_write_text`) | Rooms opens links in its in-app browser, which was cut. Conduit's routes live in the address hash, so a followed link would change the page or replace the app |
| `lib/conduitWords.ts` rewords the engine's failure sentences and "its own room" where they are drawn (`MessageGroup`, `HireDialog`, `MemoryTab`) | The engine says "The lead could not start." for a hired agent. Reworded here so the engine stays Rooms' text; a test fails when a sentence is no longer in the engine's source |
| On-screen sentences that named rooms, tags, leads to ask or "this Mac" say what is true in Conduit (`HireDialog`, `InstructionsTab`, `PersonaTab`, `MemoryTab`, `SchedulesPage`, `CadenceField`, `ConnectDialog`) | No rooms and no tagging here; the engine runs on three systems |
| `features/conversation/ConnectionLine.tsx` (+ `connectionWords.ts`) above the composer of an agent's, a service's and a Lead's chat | A reply that stopped because the engine went away said nothing |
| `api/awayReplies.ts`, called from `api/workspaceEvents.ts` when the stream comes back | The unread mark was set only from a live event, so a reply that settled while the stream was down was never marked |
| `useConnectedServices` keeps a service whose check failed, and gives `signInService` / `checkService` | Settings → MCP servers is the only place a service can be signed in to again or disconnected, so it must list every one |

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
started-session cards, artifact cards and the dock, task and doc links, rooms, the in-app
browser, Rooms' own shell, settings and theme picker.

## Two things that will bite

- **A custom CSS class is not a utility.** `prose`, `mention`, `task-ref`, `cell-mark`,
  `cell-note`, `copy-code`, `is-num`, `is-path` come from `agents.css` and must NOT be
  prefixed. `lib/richTables.test.ts` caught exactly that.
- **A new token goes in `tokens.css`, which `src/tailwind.css` imports LAST.** The
  `--color-*: initial` resets there clear every token defined before them; imported any
  earlier, these tokens silently produce no CSS.
