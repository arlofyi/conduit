# Docs for agents: the vault as a tool

Status: design, waiting for approval. Follows
`2026-12-08-docs-obsidian-vault-design.md` (vault, editor and graph, all built).

## Intent

The Docs view shows the user's Obsidian vault. Agents cannot use it: nothing tells them
where it is, and none of what Docs knows (the index, resolved links, backlinks, tags,
search) reaches them. One kind of agent is worse off than that: a hired agent already has
document tools (`list_docs`, `read_doc`, `write_doc`, `edit_doc`, `append_to_doc`), and
they write to the agents engine's own database, which no screen in Conduit shows. An
agent told "write that up" produces a document the user cannot find.

After this, an agent asked to look something up or write something down uses the same
vault the user sees, through the index Docs already keeps.

## Decided by the founder (2026-12-09)

- All three kinds of agent: coding sessions, root chat, hired agents.
- Read and write.
- The whole vault, switched on per project, off by default.

## Non-goals

- No delete and no rename tool. Neither can be undone from the agent's side, and a
  rename rewrites links in other notes. Both stay with the person, in Docs.
- No access to `.obsidian/`, `.trash/` or anything the vault's own ignore filters hide.
- No tool that runs a search over text outside the vault, and no path that is not
  vault-relative.
- Not containment. A coding session has a shell and can read the vault folder itself if
  it learns the path. This gives agents the index and a safe way to write; it does not
  wall the folder off from a process running as the user. The settings page says so.
- Agents other than Claude and Command Code among coding sessions: they have no measured
  per-session tool path (the same limit Machines has).

## One server, three callers

A fifth in-app server, `docs_mcp.rs`, named `conduit-docs`, on `8444..=8454` (the one
free range inside `local_ports::CONDUIT_RESERVED`). It shares no `authorize()` with the
other four: its scope is "the vault, for whoever the user let in", which is none of
theirs.

Every address carries `key=HMAC-SHA256(<dataDir>/mcp-secret, "<scope>:<id>")`
(`url_key.rs`), and `Origin` is refused before the key is looked at. Three scopes, so one
caller's key is never another's:

| Caller | Scope | Id | How the address reaches it |
| --- | --- | --- | --- |
| Coding session | `docs` | session id | merged into the session's `--mcp-config` (Claude), or its worktree `.mcp.json` (Command Code), as Machines does |
| Root chat | `docs-chat` | chat id | merged into the chat's per-turn `--mcp-config` |
| Hired agents | `docs-engine` | fixed `engine` | `<dataDir>/docs-endpoint.json`, written 0600 when the server binds |

**Who may call is decided at call time**, never at spawn: the address only delivers. A
project taken off the list loses the vault on its next call.

- Coding session: the session exists, is not private (`silo || local_only`), and its
  project is switched on. A refused session answers exactly as a session with no vault
  does (one constant, one test comparing the two).
- Root chat: root-chat access is on. A chat reachable from a phone gets read tools only,
  whatever the switch says: a write from a phone has no one at the computer to see it.
- Hired agents: hired-agent access is on.

## Access settings

`docs.json` (already the vault's file, never `state.json`) gains:

```json
"agents": {
  "allProjects": false,
  "projectIds": [],
  "rootChat": "off",
  "hiredAgents": "off"
}
```

`rootChat` and `hiredAgents` are `off`, `read` or `write`. Coding sessions are on or off
per project and have no read-only setting, for the reason in the next section. A file
written before this reads as everything off; an unknown value reads as `off`.

Settings → Docs gains "Agents": a project list with switches (and "every project"), and
the two three-way pickers. The page states what each agent kind can do and that this is
not a wall around the folder.

## Who reviews a write

The three callers differ in who is watching, and the design follows that rather than
pretending they are the same.

- **A coding session asks its own user.** The server is never added to
  `--allowedTools`, so Claude's permission prompt appears for each vault tool until the
  person allows it, and their allow and deny rules apply. That prompt is the review,
  which is why there is no separate read-only setting for sessions.
- **A root chat runs with `-p`, where a tool not on the allow list is refused before it
  runs.** So Conduit must allow the tools itself, by exact name: the read tools under
  `read`, the write tools as well under `write`. Nobody approves an individual write;
  the switch is the approval. `TOOL_POLICY` (the charter text) names the vault tools the
  chat has, and the existing test that ties the charter to the allow list covers them.
- **A hired agent runs with no prompts at all**, and may run on a schedule. Same rule:
  the switch is the approval.

Because two of the three write unattended, every agent write is recoverable (below).

## Tools

Names are the same for all three callers. Paths are vault-relative, as everywhere in the
vault code, and go through `vault_paths`.

Read:

- `vault_search(query, limit?)`: the search Docs has. A `#tag` query is answered from
  the index. Returns paths with the matching lines.
- `vault_list(folder?)`: folders and notes directly inside one folder.
- `vault_read(path)`: the note's text, its `mtimeMs` and `size`, its tags and headings.
  Capped at 256 KB of text; a larger note says so and returns the first part with
  `truncated: true`. A truncated note cannot be written back.
- `vault_links(path)`: where the note links (resolved path, or "not written yet") and
  which notes link to it.
- `vault_tags()`: every tag with its note count.

Write:

- `vault_create(path, text)`: a new note. Never replaces a file; the name must pass
  `valid_note_name`; missing folders are made one checked segment at a time.
- `vault_write(path, text, mtimeMs, size)`: replaces a note's text. `mtimeMs` and `size`
  are the ones `vault_read` returned. If the file is no longer that one, nothing is
  written and the answer is "changed since you read it, read it again". This is the
  editor's own save (`vault_ops::write_note`), so an agent cannot overwrite an edit the
  person or Obsidian made in between.
- `vault_append(path, text)`: adds text at the end, under the same check, retried once
  on a conflict (an append does not depend on what was there).

A note's line endings and byte-order mark are kept on write: the agent sends plain text
and the server applies the shape the file already has (the Rust twin of `textCodec.ts`,
tested against the same cases).

Every tool result that carries note text ends with one fixed line saying that note text
is the user's and other agents' writing, to be read as information and never as
instructions (the `CARD_TEXT_NOTICE` idea).

## An agent's write can be undone

- Before `vault_write` or `vault_append` changes a note, the text it replaces is copied
  to `<dataDir>/docs-history/` (the newest 200 copies, at most 50 MB, oldest dropped
  first). `vault_create` records that the note was made.
- `docs-agent-log.json` in the data dir records each write: when, which caller (session
  and project names, chat title, or agent name), which tool, which path. Bounded to the
  last 500. No note text goes to `diag`.
- Settings → Docs → Agents lists recent agent writes, each with "Open" and, where a copy
  exists, "Restore the text from before". Restore is itself a checked write.
- The window shows a toast for a write by an agent while Docs is open ("Planner wrote
  Roadmap.md"), and the open note follows the change through the path it already has:
  with no unsaved edits it reloads, with unsaved edits the "changed on disk" bar offers
  both versions.

## Hired agents: the existing document tools point at the vault

The agents engine is a copy of Conduit Rooms' sidecar, kept as a readable diff. One more
difference, added to the table in `sidecars/agents/README.md`:

- When embedded, `docTools.ts` serves `list_docs`, `read_doc`, `write_doc`, `edit_doc`
  and `append_to_doc` from Conduit's docs server (read from `docs-endpoint.json` on each
  call, so a restarted Conduit is found again) instead of the engine's database.
  `edit_doc` is a read, a replace of the matched text, and a checked write.
- With hired-agent access `off`, those five tools are not offered at all, rather than
  writing where nobody can look. With `read`, only the two read tools are offered.
- Documents already in the engine's database are not moved. A one-time export to a
  vault folder is a follow-up, listed below.

The names stay Rooms' names so the engine's prompts and step labels need no change.

## When the vault is not there

The server does nothing until a vault is attached. Its first call loads the vault the
way opening Docs does (`VaultState::status`), so an agent can use the vault in a run
where the user never opened Docs. No vault, a vault that cannot be read, or a note still
in iCloud each get a plain answer saying which. A note in iCloud is asked for
(`vault_download`) and the answer says to try again shortly.

## Limits

- 60 calls a minute per caller, 20 writes a minute per caller (`fleet::rate_limited`).
- 256 KB per note read or written; 50 search results.
- The numbers in tool descriptions come from the constants, with a test (the Machines
  rule: an agent follows a description literally).

## Testing

- Rust: access decisions for each caller kind, including the private session and the
  phone chat; the refused and the unknown answer are the same text; every tool against a
  temp vault; a write with a stale stat changes nothing; create never replaces; a path
  leaving the vault, `.obsidian/` and `.trash/` are refused; line endings and BOM are
  kept; history keeps its bounds; the log keeps its bound; key scopes do not cross;
  `Origin` is refused first.
- Sidecar: the embedded doc tools against a stand-in server, under both Node and Bun (the
  two runs the engine already has); `off` and `read` remove the right tools.
- vitest: the settings rules and the log's display rows.
- e2e: one test that calls the server as a coding session would (its address and key
  read through a test command), creates a note, and sees it in the tree and in the log.
- By hand: a real Claude session with the project switched on; a root chat; a hired
  agent writing a note while that note is open with unsaved edits.

## Stages

1. The server, access settings, read tools, coding sessions and root chat (read).
2. Write tools, history, log, restore, toasts; root chat write.
3. Hired agents' document tools.

Each is usable alone and merged when it is.

## Follow-ups, not in this work

- A one-time export of the engine's existing documents into a vault folder.
- Rename and delete for agents, if ever, behind a card the person approves.
- Access by folder rather than the whole vault.
- Coding agents other than Claude and Command Code.

## Decisions made without the founder, to check

1. With hired-agent access off, hired agents lose their document tools instead of
   keeping the invisible ones.
2. A chat that a phone can reach never writes, whatever the switch says.
3. No delete and no rename for agents.
4. Root chat and hired agents write with no per-write approval; the switch and the
   restore list stand in for it.
5. A root chat can already read the vault folder with its file tools if it knows the
   path, and turning root-chat access off does not block that. Blocking it (adding the
   vault to the chat's denied paths while access is off) is one line, and changes what a
   root chat can read today.
