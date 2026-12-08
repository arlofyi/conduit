# Project Lead: the Conductor as a chat

Date: 2026-12-08. Status: awaiting approval. Builds on `feat/agents`
(`2026-12-08-hired-agents-design.md`), which must land first.

## The short version

- **What:** clicking a project's name in the sidebar opens that project's **Lead**: a chat,
  not a terminal. The Lead knows the repository and runs the project's sessions. It is the
  Conductor in the form Conduit Rooms gave it.
- **How:** the Lead runs on the agents engine (Rooms' sidecar, Claude Agent SDK) that
  `feat/agents` brings in. Its power over sessions comes from Conduit's own fleet tools,
  not from Rooms' tmux tools, so every guard Conduit already has still applies.
- **One orchestrator per project.** Where the engine exists the Lead replaces the terminal
  Conductor. The terminal Conductor stays only where there is no engine.
- **Size:** a project. New code on three sides (Rust fleet server, sidecar, window), most of
  it small, on top of a large thing that is not merged yet.

## Intent

The founder ported Rooms' sidebar and found one thing missing: in Rooms, clicking a
repository opens its Lead. Conduit has a Conductor, but it is a terminal session the user
has to create and then read as terminal output. The founder wants the Rooms experience:
click the repository, talk to the thing that runs it. Quality over speed (said plainly on
2026-12-08), which is why this is built on the Rooms engine and not as a chat skin over the
terminal Conductor.

## Goals

1. Click a project's name → its Lead chat opens. No setup, no dialog. The Lead exists for
   every project.
2. The chat is Rooms' chat: streaming, steps, stop, rerun, drafts, earlier messages. The
   same screen hired agents use.
3. The Lead can answer about the repository (it reads files) and can run the project:
   list sessions, read what one is doing, start one, message one, stop one, read results,
   use the task board.
4. When a worker finishes, gets blocked or fails, the Lead hears of it and says so in the
   chat without the user asking.
5. A session the Lead starts appears under the project in the sidebar like any other, and
   the chat shows a card for it that opens the session.

## Non-goals (first version)

- Windows and Linux (the engine is macOS only). There the project name behaves as today.
- The phone. A Lead chat is not sent over the bridge.
- Rooms' common rooms with several leads, product leads, `ask_lead`, briefs. One project,
  one Lead, one conversation.
- Moving root chats (Conduit's rooms) onto this engine.
- The Lead editing files or running a shell. Workers do the work.

## Anti-goals

- **Two orchestrators in one project.** Worker news must have one destination and the
  worker cap one owner.
- **A Lead that reaches sessions around Conduit's guards.** Rooms' `start_session`,
  `message_session`, `read_session` drive tmux directly. They stay off (`CONDUIT_EMBEDDED`).
  Everything the Lead does to a session goes through the fleet server: project scoping,
  the worker cap and spawn-rate limit, `send_guard`, `write_machine`, private-session rules.
- **A Lead that reads private work.** Not through fleet tools, and not through its own file
  reads (a project root contains `.claude/worktrees`, where private sessions live).
- **A stored session record standing in for the Lead.** It would be mounted as a terminal,
  restored at launch, counted by the reaper and shown in the sidebar.
- **The sidecar writing Conduit's data.** Unchanged from the hired-agents design.

## Approaches

1. **A chat face on the terminal Conductor.** Find or create the Conductor session and
   cover its terminal with `SessionChat`. All fleet tools for free. Not the Rooms chat: a
   transcript rendering, no streaming steps, and still a terminal agent underneath.
2. **A project-scoped root chat.** `RootChat` with `scope = [project]`. Already a chat,
   already on the phone. But read-only and dispatch-by-approval: it cannot message, wait on
   or stop a session. Weaker than the Conductor it would replace.
3. **Rooms' Lead on the agents engine, driving Conduit's fleet tools (picked).** The Rooms
   chat and the Agent SDK, with Conduit's guards. The largest of the three and it waits on
   `feat/agents`.

The founder picked 3: quality is the requirement, soonest is not.

On the second choice, what happens to the terminal Conductor: (A) the Lead replaces it
where the engine exists, (B) both exist and one is active at a time, (C) both live. The
founder asked for a recommendation and got A; this design is written to A.

## Design

### The Lead is a caller of the fleet server, not a session

The fleet server identifies a caller by session id (`?conductor=<session>&key=…`) and reads
that session's role and project. The Lead has no session. It gets its own address:

    http://127.0.0.1:<fleet port>/mcp?lead=<project id>&key=HMAC(mcp-secret, "lead:<project id>")

- A new scope word (`lead`) in `url_key.rs`, so a Conductor's key is not a Lead's.
- The server's context gains a caller kind: `Session(id)` as today, or `Lead(project id)`.
  The project comes from the address, never from tool arguments, as it does today.
- This stays inside `fleet_mcp.rs` and does not become a fifth server, because the Lead is
  project-scoped by construction, which is the one property that file's authorizer rests
  on. (Root chat got its own server because it is global. The Lead is not.)
- `authorize` gives a Lead the Conductor's tools **when the project has no
  `role: conductor` session** (any such session counts, stopped or running: a stopped one
  comes back as a Conductor the moment it is opened; builder's call), and only the read tools (`fleet_list`, `fleet_roster`,
  `fleet_results`, `fleet_capabilities`, task reads) when it has one. That is the
  one-orchestrator rule, enforced where the tools are, not in the window.
- A Lead is treated as a caller with no clearance: any `silo` or `local_only` session is, to
  it, a session that does not exist (the `NO_SUCH_SESSION` shape app control uses), in
  private mode or not. A Lead's conversation is stored outside Conduit's privacy rules, so
  nothing private may enter it.
- Tools that make no sense for a Lead are refused by name: `fleet_result` (it reports to
  nobody), `fleet_note`/`fleet_inbox` (it is on no channel), `fleet_wait` (see news, below).
- `fleet_spawn` by a Lead creates `Worker` sessions only, as it does for a Conductor.

How the address reaches the sidecar, step by step (the window already talks to the sidecar
over HTTP with its token; that is the hired-agents design and is not changed):

1. The name click sets `globalView` to the Lead. The view calls `agents_endpoint` (which
   starts the sidecar if needed) and a new async command, `lead_endpoint(project_id)`,
   which returns the fleet address.
2. The window sends the sidecar one request, "open the Lead conversation for project X",
   carrying that address in its body. The sidecar creates the conversation if it is new,
   remembers the address in memory only, starts polling news for that project, and answers
   with the conversation id. The view shows a loading state until then.
3. From there the chat screen uses the sidecar's existing conversation routes.

The address is derived, so it is the same after a restart of either side; the sidecar
never stores it, and after its own restart it gets it again at the next open. Until then
it does not poll, and news waits in Conduit's queue.

### Asking before acting

The engine runs with `permissionMode: "dontAsk"`: there is no permission prompt, so the
fleet tools must be on the turn's allow list and what needs a human must ask by itself.

- `fleet_stop` already asks (`request_stop_confirmation`, the `conductor-confirm` event).
  Unchanged.
- `fleet_spawn` by a Lead does **not** ask. Proposed as the builder's default, and the one
  decision in this document the founder should look at: a terminal Conductor spawns behind
  Claude's own permission prompt unless the user allow-listed it, and a Lead has no such
  prompt. What bounds it is `MAX_WORKERS` (8), the spawn-rate limit, and the card in the
  chat. The alternative is root chat's shape: a proposal card the user approves.
- `fleet_send` does not ask; `send_guard` and `write_machine` apply as for a Conductor.

### News comes to the Lead; the Lead does not wait

A terminal Conductor blocks in `fleet_wait` or is typed at by `fleet_news.rs`. A Lead turn
is one `query()` that should end. So:

- `fleet_news.rs` keeps its queue and its `News` type. The queue key becomes the
  orchestrator (a Conductor session id, or `lead:<project id>`). `on_hook_event` picks the
  project's Conductor session if there is one. With no Conductor, the Lead hears only
  about sessions it is DRIVING: ones it started with `fleet_spawn` or messaged with
  `fleet_send`, from that call until the session is removed (`lead_news.rs`, in memory).
  (Corrected while planning. As first written, news went to the Lead for every session of
  a project with no Conductor, so every turn a person finished in any session there would
  have woken the Lead and cost a model call.)
- Delivery for a Lead is not typing. The sidecar asks for it: a long-poll route on the
  fleet server (`GET /lead-news?lead=<project>&key=…&after=<n>`, plain text or JSON, held
  up to ~25 s on `FleetState`'s change counter). It is served by the fleet server's own
  listener, in `fleet_mcp.rs`, behind the same `url_key::admit`, on its own thread because
  it blocks (as `/job` does). The sidecar is the HTTP client, so Rust still has none.
  Every item for a Lead carries a number that only goes up; a poll answers every item
  above `after`, and drops the ones at or below it. So `after` acknowledges a whole batch,
  and a sidecar that dies mid-poll loses nothing. (Builder's call; a Conductor's queue
  keeps today's take/put-back, so the queue is one map with two delivery styles.)
- The sidecar turns a batch into one wake of that project's Lead in its conversation, with
  a new `WakeReason` (`worker_news`). It holds a batch while a turn is running in that
  conversation and coalesces what arrives meanwhile (the existing gap rule, moved).
- News text is wrapped and cleaned as today (`<conduit-fleet>…</conduit-fleet>`, names
  stripped of control bytes and angle brackets) and the Lead's prompt says it is data from
  Conduit, never the user.
- The queue's existing cap holds while no sidecar is polling. The sidecar polls only for
  projects whose Lead conversation exists.

### The sidecar's side

- One direct conversation per Conduit project with that project's Lead, created on first
  open. `directChatService` already has the shape; the project list already comes from
  Conduit's `state.json` (`conduit/readProjects.ts`), by Conduit's own ids.
- Access is Rooms' `repo` kind: Read, Glob, Grep in the project root, with a guard. The
  guard additionally refuses `.claude/worktrees/<private session's worktree>` and
  `.conduit-uploads`. `readProjects.ts` reads `silo`/`local_only` and the worktree path for
  that. A private session with no worktree works in the project root and cannot be hidden;
  the root-chat design accepted the same limit.
- An embedded Lead turn gets one outside tool server, the fleet address above
  (`type: "http"`), and `mcp__conduit-fleet` on its allow list. Rooms' session tools stay
  off; `write_artifact`, `save_notes`, `recall`, `history` stay on; `ask_lead` and the
  brief tools are off (no other leads).
- A Lead turn is not a quick reply. It uses the `budget` path: more reads, more tool calls,
  higher effort, a longer first-text timeout. Numbers are the builder's, measured.
- Its system prompt is new: Rooms' Lead persona for the repository half, and the substance
  of `CONDUCTOR_PERSONA` for the orchestration half, rewritten for "news arrives; never
  wait". It must name its tools truthfully (the `TOOL_POLICY` lesson from root chat).
- Wakes keep `persistSession: false`: history is the conversation's own messages, not a
  Claude transcript. So there is nothing for Claude's 30-day cleanup to delete.

### The window

- `GlobalView` gains `{ kind: "lead", projectId }`, covering the workspace as an agent's
  chat does. No terminal is unmounted. Every action that already clears `globalView` to
  show the workspace needs no change.
- **Project row:** a click on the name opens the Lead; the chevron alone collapses and
  expands. Double-click still renames. The row is drawn selected while its Lead is open.
  Where there is no engine (not macOS, binary missing, Agents switched off) the name
  click collapses as today.
- The chat is the copied agent chat screen with a Lead header (project name and colour,
  "Lead"). Tabs: Chat, Notes. No Instructions, Persona or Schedules in the first version.
- The started-session card the hired-agents work cut at the import comes back for this
  view. Clicking it runs the store's own `selectSession`.
- **As built (2026-12-08), three things here were not done, each for a reason.** There is
  no Notes tab: the Lead is given no Rooms tools (notes, tracker, docs), only file reads
  and the fleet tools, so a Notes tab would have nothing behind it. There is no
  started-session card: a step carries the session's name and not its id (the id is in
  the tool's result, which the step stream does not see), and opening a session by a name
  that need not be unique is worse than the plain step line plus the session's own row in
  the sidebar. The header carries the project's name and a "Lead" badge without the
  colour, because the copied header takes a title only and the sidebar row beside it
  already carries the colour.
- When the project has a terminal Conductor: a line above the composer says the Lead can
  answer about the project but the Conductor is running it, with one button, "Let the Lead
  run this project", that removes the Conductor session after the usual confirm.
- Where the engine exists, "New Conductor" is no longer offered. Existing ones keep working.

### What a click looks like

    Sidebar                         Centre
    ▸ conduit      ← name: Lead     ┌ conduit · Lead ────────────────┐
      ● fix-auth                    │ you   what's left on auth?     │
      ○ docs pass                   │ Lead  ▸ read 4 files           │
    ▾ arlo         ← chevron:       │       Two things. I started    │
                     fold only      │       ┌ session: fix-auth ▸ ┐  │
                                    │ ── fix-auth finished ──        │
                                    │ Lead  It passed. Next: …       │
                                    └ [ message the Lead…          ] ┘

## Constraints

- Lands after `feat/agents` phases 3 and 4. Branch: `feat/project-lead`, from `feat/agents`.
- The fleet-server change compiles and is tested on all three platforms (the Lead caller
  kind is not cfg-gated; only the engine is macOS). `cargo clippy -D warnings`.
- No new field in `state.json`. The Lead conversation lives in the sidecar's `rooms.db`.
- The bridge protocol is untouched.
- Keys and the Lead address are never logged.

## Tests that must exist

- A Lead address for project A cannot see, read, message or stop a session of project B,
  and a Conductor's key does not open a Lead address or the reverse.
- A private session answers a Lead exactly as a session that does not exist (messages
  compared).
- With a `role: conductor` session in the project, every acting tool is refused to the
  Lead; without one, allowed.
- News for a project with a Conductor goes to the Conductor; without, to the Lead queue.
  A poll that is not acknowledged is served again.
- The repo guard refuses a private worktree path and allows a non-private one.
- The Lead prompt names exactly the tools the turn is given.
- By hand in the dev app: click a project, ask about the repo, have it start a session,
  watch the news arrive, stop the session through the confirm.

## Left to the builder

- Turn budgets and timeouts for a Lead.
- Whether `lead-news` answers plain text or JSON, and its exact hold time.
- Which Claude account a Lead's turns run on. Proposed: whatever hired agents do. Using the
  project's default account is better and should be done if the engine can take a
  per-wake config dir.
- The model. Proposed: the engine's lead model, with the routing preferences' `planning`
  chain as a later step.
- Exact wording of the persona and of the Conductor-present line.

## Risks, plainly

1. **Everything here rests on an unmerged branch** whose own risks (sqlite shim,
   notarization) are open. If the engine changes runtime, the sidecar half moves with it;
   the fleet-server half does not.
2. **`fleet_mcp.rs` gains a second caller shape.** That file has a documented history of a
   cross-project leak. The caller kind must be one type resolved in one place, with the
   project taken from the address only.
3. **A Lead with no permission prompt can start sessions that cost money.** Bounded, not
   prevented. See "Asking before acting".
4. **macOS only** means the same click does two different things on two platforms until the
   engine runs elsewhere.
