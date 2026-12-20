# Conduit's agents engine

The program behind the Agents section: hired agents, their chats, their schedules.

It is **Conduit Rooms' sidecar**, copied from `conduit-rooms` at commit `458078e`
(`apps/sidecar` → here, `packages/shared` → `shared/`), and compiled to one executable so
Conduit can ship it with no Node and no `node_modules`. Design:
`docs/superpowers/specs/2026-12-08-hired-agents-design.md`.

This is its own project, like `sidecars/matrix-adapter`: Conduit's root `pnpm install`
does not install it.

```bash
pnpm install
pnpm typecheck
pnpm test           # on Node, with the real node:sqlite
bunx --bun vitest run --config vitest.bun.config.ts   # on Bun, with runtime/sqlite.ts
bun run build.ts              # → src-tauri/binaries/conduit-agents-<this machine's triple>
bun run build.ts --universal  # → …/conduit-agents-universal-apple-darwin (both Macs, joined with lipo)
```

## How it ships

Only the macOS release carries it (`.github/workflows/release.yml`, the macOS leg):
the workflow builds the universal binary and passes
`src-tauri/tauri.release-macos.conf.json`, which names it as an external binary and adds
`entitlements.release.plist`. Tauri signs and notarizes it with the app, and it lands
beside Conduit's own executable, where `agents_host::find_binary` looks.

- **Not in `tauri.conf.json`, on purpose.** An external binary named there must exist for
  every build: dev, CI, Windows, Linux. A build without the engine is an ordinary build
  whose Agents section says so.
- **`allow-jit` is required and is all that is required** (measured 2026-12-08 on an
  ad-hoc hardened copy: without it the engine stops at `SharedArrayBuffer is not
  defined`; with it alone it starts).
- **The join survives.** Both halves of the universal binary were run after `lipo`
  (the x86_64 half under Rosetta).
- It builds from this repository alone. `open-graph-memory` (an agent's long memory) is
  copied into `vendor/open-graph-memory`, unmodified, Apache-2.0; `vendor/…/NOTICE.md`
  says from which commit and why. A test fails if a dependency fetched from a git
  repository is added.
- About 160 MB is added to the universal app (two runtimes of about 80 MB each).
- NOT yet done by anyone: a real notarized release run. The entitlement was tested with
  an ad-hoc signature, not Apple's notary service.

## What differs from Rooms' sidecar

Kept small and in few places on purpose, so a later copy from Rooms is a readable diff.

| Where | What | Why |
| --- | --- | --- |
| `runtime/sqlite.ts`, `build.ts` | `node:sqlite` is replaced by a stand-in over `bun:sqlite` at build time | Bun has no `node:sqlite`; the compiled binary stopped at boot without it |
| `src/config.ts` | `CONDUIT_EMBEDDED`, `ROOMS_ALLOWED_ORIGINS`, `CONDUIT_PARENT_PID`, `CONDUIT_CLAUDE_PATH` | What Conduit hands it |
| `src/leads/agentSdkRuntime.ts` | `pathToClaudeCodeExecutable` when a path is given | The Agent SDK's own Claude runtime lives in its package folder, which a single binary does not have |
| `src/leads/appTools.ts` | `embedded`: no tool that reaches a session (`ask_lead`, `read_brief`, `write_briefs` stay); `forConduitLead` gives a project's Lead the tracker's tools and `artifactOnly` writing a page | Conduit decides who may read or type into a session; these tools do not go through its rules |
| `src/http/server.ts` | `/api/sessions` and `/api/session-tools` answer 404 when embedded | The same, for the routes. The browser's routes are open here, behind the availability gate below: it has a profile of its own and reaches no session, terminal or repo |
| `src/config.ts` `EMBEDDED_BLOCKED_PATHS` | `/api/now` and `/api/timeline` answer 404 when embedded too | Rooms' Now page and timeline read every session's transcript, history and (when one waits on you) terminal screen, private sessions included, without passing Conduit's private-session rule. Conduit's Now page is built from its own state and reads upcoming runs from `/api/schedules`, so nothing calls either |
| `src/connectors/passThrough.ts`, mounted in `src/http/server.ts` before the token check; `target` on `Connectors`; `GET /api/connectors/:id/mcp-address` | A connected service is served again at `/api/mcp/<connector id>?key=…` for Conduit's own coding sessions, with the sign-in added on the way through | An agent cannot hold a sign-in that expires hourly, and a token must not sit in an agent's config. The key is derived per connector; any `Origin` is refused first |
| `src/leads/agentSdkRuntime.ts` `failureFromError` | Logs the runtime's own error when a wake cannot start, and turns "Claude Code is too old" into a sentence naming both versions | Inside Conduit the `claude` is the user's own install. A service's reply failed with only "The lead could not start." while the cause was a Claude Code one version short (2026-12-08) |
| `src/ledger/*`, `src/store/migrations.ts` (`brief_notes`), `src/leads/{briefs,firstBrief,knowledge,prompts,appTools}.ts`, `src/chat/leadTurns.ts`, `src/http/routes/projects.ts` (`PUT /projects/:id/brief`, `PUT /projects/:id/brief-notes`, `POST /projects/:id/brief/refresh`), `shared/src/{entities,api}.ts` | A person can edit a lead's brief and tell it things beside it ("From you", never touched by a rewrite, outranking the brief); a project brief is rewritten in the background once `STALE_AFTER_COMMITS` commits have landed since it was written, and `write_briefs` rewrites stale ones; the embedded schedule prompt names `ask_lead`, `read_brief`, `write_briefs` | Briefs were written once and never again, nobody could see or change one in Conduit, and a Project Manager on a schedule reported it could not reach the Leads while holding the tools (2026-12-10). Not behind `CONDUIT_EMBEDDED`: nothing here is Conduit-specific except the schedule wording |
| `src/http/routes/artifactPages.ts` (new file), mounted in `src/http/server.ts` before the token check; `pageSecret` on the context; `pageUrl` on `GET /api/artifacts/:id` (`shared/src/api.ts`) | An agent's page is served at `/api/artifact-pages/<artifact id>?key=…` with its content policy as a header | Rooms fills its frame from a string. Conduit's window allows no inline script and a frame filled that way takes on the window's policy, so a page would not run. Served from here it has its own. The key is derived per page; any `Origin` is refused first; a wrong key and an unknown page answer alike |
| `runtime/browserLib.ts`, `build.ts` | `playwright-core` is left out of the compiled binary and replaced by a loader that reads it from `<data dir>/browser-lib/<version>/package` when a browser is first wanted; the build refuses a binary that contains the path of the folder it was built in | The library finds its files through `__dirname`, which the compiler fixes to the BUILD machine's folder, so the binary only started where it was built (found when the Windows build first ran on Windows, 2026-12-09). Conduit installs it on request instead (`src-tauri/src/browser_lib.rs`). NOT yet run by anyone: the library loaded this way inside the Bun binary |
| `watched()` on the in-app browser (`src/browser/browser.ts`), read by `src/leads/browserTools.ts` | While a window shows a page of the browser, `browser_open`'s description tells the agent to use it and not WebFetch | The person has it open to see where the agent goes. Decided as each turn begins. `POST /api/browser/shown` (new) is the window saying an agent's chat is on show, so it counts before the browser is opened. `withBrowser` (`src/leads/prompts.ts`, applied in `src/chat/leadTurns.ts`) adds the browser's rules to the system prompt of any turn given its tools. `AppTool.instead` and `preferring` (`src/leads/repoGuard.ts`) answer the turn's first WebFetch with that request, once, because the description alone went unread (seen 2026-12-09) |
| `src/browser/availability.ts`, `src/browser/chromePaths.json` (new files); `GET /api/browser/availability`, the gate in `src/http/routes/browser.ts`, `browser_unavailable` in `shared/src/api.ts`, `browserAvailable` on `createAppTools`; `playwright-core` pinned exactly in `package.json`; `resolveJsonModule` in `tsconfig.json` | The browser is on exactly while Google Chrome and the wanted version of the library are both on this computer, asked on every call. Otherwise its routes answer `browser_unavailable` and a hired agent is not offered the four tools | Conduit ships neither. Installing either needs no restart. `chromePaths.json` is also read by Conduit's Rust, so the two agree on where Chrome is looked for |
| `src/conduit/ledgerMemory.ts` (new file), `memoryCaller` and `hiredMemory` in `src/conduit/vaultDocs.ts`, `elsewhere` in `src/memory/agentMemory.ts` (`history` may answer a promise), wired in `src/main.ts` | Hired agents' memory: once Conduit has imported an agent's Open Graph Memory into its ledger (`hiredMemory: "ledger"` in Conduit's endpoint file), `recall`, `history`, the Memory tab and "mark as wrong" answer from Conduit's docs server by the agent's id, and each exchange is handed to Conduit to read in instead of Open Graph Memory | One memory, not two: Conduit's search, review, privacy rules and purge reach what a hired agent remembers (Conduit's memory addendum, Part 2). Until the import, or if it missed its bar, nothing changes. Behind `CONDUIT_EMBEDDED`; Open Graph Memory stays vendored for the import |
| `src/openInBrowser.ts` | The system's own opener per platform; on Windows the shell's URL handler, never `cmd /c start` | A sign-in address carries `&` |
| `src/main.ts` | When embedded: no session watcher, no idle check, no gate warm-up; exits when Conduit's process is gone | Nothing to watch; no call to Ollama at boot; never outlive the app |
| `src/leads/conduitLead.ts`, `src/leads/leadNews.ts`, `src/http/routes/leads.ts` (new files); wired in `src/main.ts`, `src/http/server.ts`, `src/http/context.ts` | A Conduit project's Lead: `POST /api/leads/open` links the project's chat to Conduit's fleet server, a Lead turn is given that server, and a poller asks Conduit for news of the sessions the Lead drives | Conduit's own orchestrator for a project, on this engine instead of a terminal session. The route exists only when embedded. The two addresses carry the Lead's key and are held in memory only |
| `src/leads/runtime.ts`, `src/leads/agentSdkRuntime.ts` | A wake may name one outside MCP server (`outside`: name, address, call budget); it is added to the session's servers and allowed tools | How a Lead turn reaches Conduit's fleet server. Nothing else passes one |
| `src/chat/leadTurns.ts`, `src/chat/directChatService.ts`, `artifactOnly` in `src/leads/appTools.ts`, `LEAD_APP_TOOLS` in `src/leads/prompts.ts` | A turn may carry `conduit` (the outside server and folders to keep out of); such a turn gets one app tool, `write_artifact`, and its prompt names it. `isBusy` and `report` on the service; `WakeReason` gains `worker_news` | A Lead's turn uses Conduit's fleet tools and file reads only. News is written as system lines and wakes the Lead once per batch |
| `src/leads/repoGuard.ts` | Takes folders to refuse (private sessions' worktrees) and refuses a Glob or Grep whose start folder contains one; refuses direct reads under `.conduit-uploads`; resolves a path through its deepest existing ancestor | A Lead must not read private work. A search reads everything under its start folder, so refusing only the private path was not enough. The last one closes a gap Rooms has too: a link to elsewhere passed when the file under it did not exist yet |
| `src/conduit/readProjects.ts` | Reads `silo`, `localOnly`, `worktreePath` and each session's role; a project carries `deniedPaths` and `hasConductor` | What the guard above refuses, and whether the Lead is told it may only read |
| `src/leads/prompts.ts`, `src/leads/stepOf.ts` | `LEAD_FLEET_TOOLS`, the Conduit Lead's system prompt, the news prompt; steps for the fleet tools | The prompt names exactly the tools Conduit's fleet server allows a Lead, and the chat shows them as steps |
| `shared/src/steps.ts` `sessionId`, `shared/src/api.ts` `message.step_changed`, `src/leads/runtime.ts` `step_changed`, `src/leads/agentSdkRuntime.ts` (pairs a tool call with its result), `src/chat/leadTurns.ts` | A step for a session a Lead started gains Conduit's id for it once Conduit has answered the call | Conduit's session card opens by id. Rooms finds a session by name, which need not be unique. Only `fleet_spawn`'s result is read; every other step is as before |
| `src/conduit/vaultDocs.ts` (new file); `vault` on `createAppTools`, wired in `src/main.ts` | When embedded, `list_docs`, `read_doc`, `write_doc`, `edit_doc` and `append_to_doc` read and write the person's Obsidian vault through Conduit's docs server (found in `<Conduit data dir>/docs-endpoint.json`, read on every call). With hired-agent access off in Conduit they are not offered; with read, only the first two | Rooms' docs live in its own database and Conduit has no screen for them: an agent told to write something up made a doc nobody could open. The tool names are unchanged, so prompts and step labels are too. A doc is named by its vault path, not a title |
| `src/http/routes/tasks.ts` (three routes, only when embedded), `shared/src/work.ts` (`taskBrief`, `taskAttachSession`, `sessionFinished`), `src/work/work.ts` `sessionBriefOf`, `sessionNameOf` | `GET /api/tasks/:id/brief` gives what a session started on the task is called and told; `POST /api/tasks/:id/attach-session` ties the task to a session; `POST /api/tasks/session-finished` says a session finished its turn | Conduit's window starts the session with its own action, which knows the session's id; Rooms' `POST /tasks/:id/session` asks through the CLI and never learns it. The watcher that calls `sessionFinished` is off when embedded, so Conduit reports it |
| `src/work/work.ts` `conduitLead` on `createWork` (wired in `src/main.ts`), `leadTurn`; `src/leads/prompts.ts` `conduitLeadTaskPrompt` | A task handed to a project is handed to its Lead: the Lead's own system prompt, Conduit's fleet server, no app tools. Refused in words while Conduit has not opened that Lead | A project's agent inside Conduit is its Lead, which works through the fleet server and has none of the tracker's tools. The ordinary hand-off turn would have promised tools it lacks |
| `src/conduit/hostWords.ts` (new file); `words` on `createConnectors`, read in `src/http/routes/connectors.ts` | The app's name and where a sign-in is done come from one place: "Conduit" and "Settings, under MCP servers" when embedded, Rooms' own words otherwise | The browser page after a sign-in said "go back to Conduit Rooms", and "needs you to sign in again" pointed at the sidebar, where Conduit has no sign-in |
| `src/leads/prompts.ts` `setPromptsHost`, `EMBEDDED_HIRED_TOOLS` and the `…_IN_CONDUIT` texts; called once in `src/main.ts` | When embedded, a hired agent and a connected service are told where they are and what they have in Conduit's words: no sessions, briefs, leads to ask, rooms, tags or pages; the tracker; the person's notes through the doc tools, by path, only if Conduit lets hired agents in. The titles of this engine's own docs are not handed over, and a schedule's or a task's rules lose their session lines | Rooms' text told an agent inside Conduit to start sessions and ask leads with tools it is not offered there, and that it was in "Conduit Rooms". Two tests hold the text to the tools: `embeddedPrompts.test.ts` (every tool named is offered, every tool offered is named) and one in `appTools.test.ts` (what is offered embedded is exactly `EMBEDDED_HIRED_TOOLS`). Outside Conduit every prompt is Rooms' own, unchanged |
| `src/leads/access.ts` `guardedAccess`, `DeniedIn`; passed to `createAccessOf`, `createBriefs`, `createPersonas` in `src/main.ts`; `denied` on `writeFirstBrief` | When embedded, every repo read leaves out the worktrees of Conduit's private sessions, and reads nothing when Conduit's state cannot be read | A brief, a persona and an answer to another agent read the repo with no such rule; only the Lead's own reply had one |
| `src/leads/appTools.ts` | When embedded, `write_artifact` is offered to nobody | Conduit has no screen that shows a page an agent wrote (the artifact card was cut from `src/agents`), so an agent that used it told the person about a card that never appeared |
| `src/connectors/signIn.ts` `appName` | The name a service shows on its own "allow access" page comes from `hostWords`: "Conduit" when embedded | It said "Conduit Rooms" to someone signing in from Conduit. A service already registered keeps the name it was registered under |

Everything else is Rooms' code unchanged, including what Conduit does not show (rooms,
leads, the tracker, docs). The sidecar is one program and an agent's turn imports most of
it; switching families off at one flag is smaller and truer than carving them out.

## Rules

- **It writes only inside its own data directory** (`ROOMS_DATA_DIR`). It READS Conduit's
  `state.json` and must never write there or beside it: an unreadable `state.json` is an
  empty store, and Conduit's startup sweep then ends every running session.
- **Two test runs, both green, before a build is trusted.** Node says the program is
  right; the Bun run says the stand-in behaves the same under it. `runtime/sqlite.test.ts`
  holds the behaviours relied on (a missing row is `undefined`, not `null`).
- **`CONDUIT_EMBEDDED` is the exact value `1`.** Anything else is Rooms' own sidecar.

## Checked by hand on 2026-12-08 (macOS arm64)

With the compiled binary alone in an empty folder: it listens, refuses a missing token and
a foreign `Origin`, answers 404 for a closed route, hires an agent, the agent replies to a
message, a schedule runs and its report lands in the chat, it stops within two seconds of
its parent process ending, and it left Conduit's data directory empty.
