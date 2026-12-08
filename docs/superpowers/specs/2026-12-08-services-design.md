# Services: connect an MCP service once, with sign-in, and use it everywhere

Date: 2026-12-08. Status: awaiting approval. Builds on
`2026-12-08-hired-agents-design.md` (the agents engine).

## Intent

Conduit's MCP page is a bare form: name, transport, command or URL, env lines. It cannot
sign in to anything, so a service that needs OAuth (most hosted ones) cannot be added at
all, and each agent is left to prompt for itself. Conduit Rooms has a "Connect a service"
catalogue: pick Sentry, press Connect, sign in in the browser, done. The founder wants
that in Conduit, with OAuth, and then wants a connected service to be a chat participant
as it is in Rooms. In that order.

## What was found (2026-12-08)

- The engine Conduit now carries (`sidecars/agents`, Rooms' sidecar) **already has all of
  Rooms' service code, unchanged and reachable**: a catalogue of 48 vendor-run MCP servers
  in six categories (`connectors/catalog.ts`), sign-in through the MCP SDK (discovery,
  dynamic client registration, PKCE), token refresh, and the routes
  (`/api/connectors…`). The embedded switch does not close them.
- Tokens are kept in `<engine data dir>/connector-secrets.json`, mode 0600. No Keychain.
- Conduit's own MCP list is `localStorage` (`conduit.mcp`) plus `mcp_apply`, which runs
  each agent's own `mcp add` command. An HTTP server is registered as a bare URL: no
  header can be passed, and nothing handles a token.
- OAuth access tokens are short-lived. A token written into an agent's config is stale
  within the hour, so "sign in, then hand the agent a header" does not work.

## Goals

1. **Part 1.** Settings → MCP servers gains Rooms' catalogue: search, Connect, sign in in
   the browser, "Add one by address". A connected service can be switched on per agent in
   the existing grid, and then works in that agent's sessions with no prompt and no token
   in the agent's config.
2. **Part 2.** A connected service appears under Services in the sidebar and can be
   talked to, as an agent can.
3. Servers already in the list (stdio commands, plain URLs) keep working unchanged.

## Non-goals

- Windows and Linux (the engine is macOS only for now). There the page is as it is today.
- Moving existing `conduit.mcp` entries into the engine.
- Keychain storage (recorded as a follow-up; today's file is 0600 in Conduit's data dir).
- Services in multi-lead rooms, which Conduit does not have.

## Anti-goals

- **A service's token must never be written into an agent's config, a session's
  `--mcp-config` file, `state.json`, `localStorage`, or a log.**
- **The pass-through must not be reachable by anything that only knows a port number**
  (the local trust boundary rule): it wants a key, and refuses any `Origin`.
- A private session (`silo || local_only`) must not get a hosted service by default: its
  work would leave the machine through it.
- Removing a service must take it out of every agent it was switched on for.

## Approaches

1. **Pass-through in the engine (picked).** The engine holds the sign-in and serves each
   connected service at a loopback address. An agent is given that address; the engine
   adds the current `Authorization` header and forwards. One mechanism for every agent,
   refresh is invisible, and no secret leaves the engine.
2. Hand each agent a header. Rejected: the token expires, and every agent's config would
   have to be rewritten on each refresh, while holding a live secret.
3. Let each agent sign in by itself. Rejected: that is today, and it is per agent, per
   service, and impossible for agents with no sign-in of their own.

## Design

### Part 1

**Engine (`sidecars/agents`, each a row in its README's table of differences):**

- `GET|POST|DELETE /api/mcp/:connectorId` — a pass-through for MCP's HTTP transport. It
  forwards the request to the service's address with `headersFor(connector)` (which
  refreshes), streams the answer back, and passes `Mcp-Session-Id` both ways. Nothing
  else is added or read.
- It is admitted by a **key in the address**, not the engine's token (agents cannot send
  a header): `?key=HMAC-SHA256(<engine data dir>/mcp-key, connectorId)`, compared in
  constant time, `Origin` refused first. Derived, so an address stays valid across engine
  restarts.
- `GET /api/connectors` also returns each connector's pass-through path with its key, for
  Conduit to register.
- A service that needs sign-in again answers the agent with a plain MCP error naming
  Conduit's MCP page; it never opens a browser by itself.
- **A fixed port for this.** Agents store the address, so it cannot move between starts:
  the engine takes the first port of its range and, if that is taken, the pass-through is
  reported unavailable rather than registered at an address that will change.

**Conduit:**

- The engine must be running for a session to use a service, so it is started when any
  agent has a service switched on (it is already started by the sidebar).
- Settings → MCP servers: Rooms' Connect dialog (`features/connector/ConnectDialog.tsx`
  and `catalogSections.ts`, copied into `src/agents/`, `tw:`-prefixed) is opened from a
  "Connect a service" button above the grid. The old form stays under "Add a local
  server" for stdio commands.
- A connected service is a row in the same grid, marked as a service with its state
  (Connected / Sign in). Switching it on for an agent runs the existing `mcp_apply add`
  with the pass-through address as an HTTP server; switching off, or removing the
  service, runs `remove` for every agent it was on.
- Private sessions: the per-session MCP allowlist leaves services out unless the user
  ticks one for that session.

### Part 2

Small, because the engine already makes a connector a chat participant when it connects:

- Services in the sidebar lists the engine's connectors (as Agents lists hired agents),
  and one opens in the same chat view.
- The engine's `ConnectorTab` (service details, sign in again, disconnect) comes back
  into the agent pane; it was cut in the first port.

## Risks

- **Streaming through the pass-through.** MCP's HTTP transport uses long-lived event
  streams; the forwarder must not buffer. Tested against a real catalogue service
  (Context7, which needs no sign-in) before anything is built on it.
- **Sign-in needs a browser round trip to the engine's port.** Already how Rooms works.
- **48 third-party addresses, checked on 2026-11-22.** They will rot; the catalogue is
  data in one file.
- **macOS only**, with the engine.
- The engine, and so every connected service, stops when Conduit quits.

## Left to the builder

- The forwarder's internals; how the grid marks a service row.
- Whether the catalogue dialog is a modal over Settings or a page of it.
