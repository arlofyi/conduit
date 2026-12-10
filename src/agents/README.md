# The agent screens

Hired agents in Conduit: their rows in the sidebar, the Hire dialog, each agent's chat, and
its pane (instructions, persona, notes, memory, schedules).

These are **Conduit Rooms' own components**, copied from `conduit-rooms`
`apps/desktop/src` at commit `458078e`, with Rooms' folder structure kept so a later copy
is a readable diff. The engine they talk to is `sidecars/agents` (started by
`src-tauri/src/agents_host.rs`). Design:
`docs/superpowers/specs/2026-12-08-hired-agents-design.md`.

Use only what `index.ts` exports: `AgentsProvider`, `AgentsSection`, `AgentView`,
`useHireAgent`, for a project's Lead `LeadView` and `useLeadsAvailable`, and for the task
tracker `WorkView`, `WorkHostContext`, `useMyOpenTasks` and `useTaskSessions`.
`useHireAgent`, `useHiredAgents` (the count and the Hire function for the first-steps list on
Now; null with no engine), and for a project's Lead `LeadView` and `useLeadsAvailable`.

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
| `features/work/host.ts` (new): one `WorkHostContext`, provided by `src/components/WorkPanel.tsx` | The Work view's projects, sessions, open task and every "go there" are Conduit's, and nothing here may read Conduit's store |
| `features/work/people.ts` reads the engine's whole project list (`useProjects`) and dresses it with the host's projects; the rule is `conduitWork.ts peopleFrom` | Rooms reads the workspace's contacts, which here list only hired agents and services. A task can be with you, a hired agent or a project's Lead, and about any project this window's profile shows, under Conduit's name and colour |
| `features/work/WorkProvider.tsx`: the open task comes from the host (the route `/work/t/<id>`), not `useWorkspace().view`; sessions come from the host, not `useActivity` | Back, Forward and a reload keep the open task. Conduit's own store knows its sessions live; the engine's poll of `state.json` is not needed |
| `act.startSession` asks the engine for the brief, has the host start the session, then attaches it (`api/taskMutations.ts sessionBrief`, `attachSession`; Rooms' `startSession` is gone) | Rooms asks Conduit through its CLI and gets no id back, so a task was never tied to its session |
| `act.handOff` opens the Lead's link first when the task is with a project (`features/lead/useLead.ts openLeadLink`); after it, "Open <name>'s chat" | The engine can run a Lead's turn only once Conduit has handed over that project's addresses |
| `features/work/TaskActions.tsx`: a session is known, private or gone; "Start a session" is disabled with its reason; a Lead's hand-off says the task stays yours to move | A private session gets no name and no link. A Lead has Conduit's fleet tools and none of the tracker's |
| `features/work/WorkView.tsx`: agents off, could not load, loading, a task id that is not there (`conduitWork.ts workGate`); tasks about a project the profile hides are left out | Never an endless skeleton; the profile filter is the sidebar's |
| `features/work/useWorkKeys.ts` `OVERLAYS` also names Conduit's covers; a key already taken (`defaultPrevented`) is left alone | Conduit's palette, Settings, dialogs and welcome are plain divs with no `role="dialog"` |
| `WorkToolbar` and `WorkView` use the `drag-region` strip, not `--titlebar-h` padding | Conduit's title-bar inset, as in `ConversationHeader` |
| `features/work/outside.ts` (new): `useMyOpenTasks`, `useTaskSessions` | The sidebar's count, the Now page, and the bridge that reports a finished session read the tracker without showing it |
| Work's `localStorage` keys are `conduit.work.*` | Rooms' are `rooms.work.*` |
| `components/Markdown.tsx` is Rooms' file at the pinned commit | A task's description is drawn with it; nothing else here needed it before |
| `lib/useProseClicks.ts` is mounted once in `AgentsProvider`; a link opens through Conduit's `open_external` and is never followed by the window (`lib/proseLink.ts`); Copy goes through `lib/copyText.ts` (`clipboard_write_text`); a browser that could not be opened is handed to the host (`AgentsProvider`'s `onLinkFailed`), which says so in a toast | Rooms opens links in its in-app browser, which was cut. Conduit's routes live in the address hash, so a followed link would change the page or replace the app |
| `lib/conduitWords.ts` rewords the engine's failure sentences and "its own room" where they are drawn (`MessageGroup`, `HireDialog`, `MemoryTab`) | The engine says "The lead could not start." for a hired agent. Reworded here so the engine stays Rooms' text; a test fails when a sentence is no longer in the engine's source |
| `features/schedule/scheduleWords.ts` `STARTERS`: the three starter schedules ask for tasks in Work, notes and docs | Rooms' starters say "every project", "sessions that ran", "the board" and "ask the lead": tools a hired agent does not have inside Conduit. A test keeps those words out |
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

`BriefDialog` (the header's Brief button) shows and edits the Lead's brief and what the
person told it ("From you"), and asks the Lead to write it again. It uses three engine
routes Rooms does not have (`useSaveBrief`, `useSaveBriefNotes`, `useRefreshBrief` in
`api/mutations.ts`), and `useBrief` polls while `refreshing`. Rooms' read-only `BriefTab`
is still not mounted anywhere.

## Work

`features/work/` is Rooms' task tracker (board, list, the open task, quick add with the
one-line syntax, the keyboard), copied at the pinned commit; the rows above say what
differs. `conduitWork.ts` (pure, tested) holds the rules that are Conduit's: who a task can
be with, which tasks a profile shows, what the page draws when there are none to show, and
the order of "your tasks". The engine side is `sidecars/agents/src/work` and its routes
under `/api/tasks`. See "Where Work lives" in the root `CLAUDE.md`.

## Services

`features/connector/ConnectDialog.tsx` (Rooms' "Connect a service": the catalogue, sign-in,
"Add one by address") is opened from Settings → MCP servers. `useConnectedServices` gives
that page each connected service with the loopback address a coding agent is given for it,
and `src/serviceSync.ts` keeps Conduit's MCP list in step. A service row's address carries
its key and is never shown. Design: `docs/superpowers/specs/2026-12-08-services-design.md`.

## Cut

Not copied, with a comment where each was cut: the services tab in an agent's pane, the product dialog,
started-session cards, task and doc links, rooms,
Rooms' own shell, settings and theme picker. From the Work view: Rooms' own
"start a session" call and its session list (`useActivity`), both replaced as the table
says. The Work files at the pinned commit hold no room, browser or doc link, so nothing
else was cut from them; task threads and @mentions in comments are later than that commit
and are not here.

## Two things that will bite

- **A custom CSS class is not a utility.** `prose`, `mention`, `task-ref`, `cell-mark`,
  `cell-note`, `copy-code`, `is-num`, `is-path` come from `agents.css` and must NOT be
  prefixed. `lib/richTables.test.ts` caught exactly that.
- **A new token goes in `tokens.css`, which `src/tailwind.css` imports LAST.** The
  `--color-*: initial` resets there clear every token defined before them; imported any
  earlier, these tokens silently produce no CSS.
