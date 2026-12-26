# Memory design, addendum 1: private, isolated, and one memory for hired agents

Date: 2026-12-20. Amends `2026-12-19-memory-ledger-and-tiered-vaults-design.md` (called "the design" below).
Where this file and the design disagree, this file wins.

Decided by the owner on 2026-12-20, after the acceptance run of stages 0, 1, 2, 3 and 5:

1. Privacy and isolation are different things, and Conduit must offer both.
2. A private Conductor may read the private workers it started.
3. The first version of isolation works at Conduit's level and is labelled as not being containment. A sandbox
   comes after it.
4. Hired agents' memory moves onto the ledger. There is one memory, not two.

Everything under "Calls made while writing this" is the planner's, not the owner's. The owner can change any of
them.

## Part 1. Private and isolated

### 1.1 Words

Three switches on a session. Each is independent of the others.

| Switch | Meaning | State |
|---|---|---|
| **Private** | Nothing else may read this session or anything it produced. It may read what a shared session in its place could read. | Built: `silo` ("sensitive" on screen). |
| **Isolated** | This session reads nothing but its own work and what is addressed to it. Whether others may read it is the Private switch. | New. |
| **Local only** | Its model must run on this computer. A local-only session is also private. | Built: `local_only`. |

Private and isolated together mean sealed in both directions.

Why two switches. Private protects what a session holds: it may be working with proprietary or sensitive data, and
that must not leak into anything shared. Isolated protects everything else from the session, and the session from
everything else: an agent that should start from nothing, see nothing of other work, and be judged only on what it
was given.

### 1.2 The read rule

This replaces the sentence in section 6.6 of the design that begins "A parent session may read its children's
session scopes when neither is private".

A read is decided by two facts: whether the **reader** is isolated, and whether the **target** is private.

| Reader | Target is shared | Target is private |
|---|---|---|
| Shared session | As the design says: its chain; a parent reads its children. | Never. |
| Private session | The same as a shared session, read-only for shared scopes. | Only the workers it started (1.3). |
| Isolated session, private or not | Never. | Never. |
| Person in the window | As the design says. | As the design says. |
| Root chat, phone, Lead, hired agent | As the design says. | Never, as today. |

So a private Conductor reading a shared worker is correct (the acceptance run's T6 note). A shared session reading
a private one stays impossible.

Refusal and "that does not exist" stay one answer, for the new cases too.

### 1.3 The private group

A private Conductor and the workers it started (`Session.parent_session_id`) are one private group.

- The Conductor may read its workers: `fleet_peek`, `fleet_results`, their session scopes, and the news that one
  finished or needs input. Today it can read none of this, so a private Conductor cannot orchestrate.
- A worker does not read the Conductor or the other workers. It receives what the Conductor sends it.
- Nothing outside the group reads anything inside it. A shared Conductor still cannot read a private worker.
- The Conductor must be private at the moment of the read. The rule is decided on every call.
- A Conductor that has started private workers stays private. Clearing the switch is refused with a sentence that
  says why: its conversation now holds what those workers produced.
- A worker is still created with its Conductor's privacy and can never be less private (unchanged).

### 1.4 What an isolated session gets

Its own work, and what is addressed to it. Nothing else.

| Surface | Isolated session |
|---|---|
| Memory | Its chain is its own session scope only. No project, profile or global memory. `memory_record` and `memory_document` write to its own scope. Its brief holds only its own records, the how-to lines and the closing line. |
| Vault | No vault tools. |
| Folder | Always its own worktree, made by Conduit. It never runs in the shared project folder, which holds every other session's worktree and uncommitted work. |
| Other sessions | It cannot list, read or message them. If it is a fleet worker it still receives its brief and messages from its Conductor, and it can hand back its result. |
| Conduit's other doors | None: no app control, no machines, no connected services, no plugin tools, no user-level MCP servers. |
| The agent's own shared memory | Off, as for a private session: no Continuity plugin, Claude's auto memory off, Codex's memories off. An agent whose own memory Conduit cannot switch off asks first, with the existing start question. |
| Claude's file tools | Refused, by the per-session deny rules: every memory scope but its own, every private compartment, every attached vault, every other session's worktree, transcripts, scrollback and stored conversations. |

What leaves an isolated session is decided by the Private switch alone. An isolated session that is not private is
recorded in its project's work record, its statements are proposed to its project at session end, and its Conductor
and the person can read its result. An isolated and private session is sealed like any private one.

A Conductor cannot be isolated. `fleet_spawn` may ask for an isolated worker. Isolation is not inherited from the
Conductor; privacy still is.

### 1.5 What isolation is not, in this version

- It is not containment. Conduit withholds everything it controls, and Claude's own file tools refuse the denied
  folders. A shell command can still read a file the account can read. Agents other than Claude have no refusal
  rule at all: for them isolation is only what Conduit withholds. The screen says so wherever the switch is shown,
  in the design's words: "kept out of the tools, not out of the files".
- Its worktree is a checkout of the same repository. It can read the repository's history and other branches.
- It runs under the same account and the same sign-in as every other session.
- A session marked isolated after it started keeps what it had already read. The switch takes effect at its next
  start, and the screen says so.

The next step, not in this stage: run an isolated session inside an operating-system sandbox (measurement 3 in
section 8 of the design: Claude's sandbox under bubblewrap, Codex's on Linux). When that is measured, the label
loses its caveat for the agents that pass.

### 1.6 Where it goes in the code

- One new flag beside `silo` and `local_only`, absent from `state.json` when off, so a build from before it still
  reads the file (the orphan-sweep rule).
- `memory_access::decide` and `readable` take the caller's isolation. Every memory and vault tool already goes
  through them, and `memory_search` in stage 4 must too.
- `fleet_caller::authorize` and `store::may_read_session` take the private group.
- The spawn path decides, in one place, which servers, plugins and deny rules a session gets.
- The switch is offered where a session is created and where its trust is set, on the desktop. The phone's frames
  are not changed in this stage.

### 1.7 Stage 3b: isolation and the private group

A new row for the stage table in section 7 of the design. It is built after the acceptance fixes and before stage 4.

Done when, each with a test that failed first:

1. An isolated session's memory and vault tools answer from its own session scope only, in every configuration the
   acceptance run's T1 used. A project, profile or global marker never appears, and a refusal reads as "does not
   exist".
2. Its brief holds no record from a shared scope.
3. It is offered no fleet tool except handing back its result, and none of app control, machines, services or
   plugin tools.
4. It does not start in the shared project folder.
5. It loads no Continuity plugin; Claude's auto memory and Codex's memories are off; an agent with a memory that
   cannot be switched off asks first.
6. Claude's deny list for it holds every other session's worktree and transcript folder, every vault and every
   memory scope but its own.
7. A private Conductor reads the results of the private workers it started and can peek them. A shared session, a
   root chat, a phone and a Lead still cannot. Two workers of one Conductor cannot read each other.
8. A Conductor with private workers cannot be marked not private.
9. With every new switch off, every test of stages 0 to 3 passes unchanged.
10. `main` still parses a `state.json` written by this build.

## Part 2. Hired agents' memory joins the ledger

This settles the question the design left for stage 4 (section 11): the vendored Open Graph Memory does not keep
serving hired agents beside the ledger.

### 2.1 Why

Open Graph Memory is the same idea as the ledger, built a second time: small, sourced, dated claims with
retractions. Kept apart, a purge leaves what a hired agent remembered untouched, the privacy rules and the review
screen do not cover it, and a person has two places to look.

### 2.2 The design

- **A scope per hired agent**: `agent:<id>`, on by default. A hired agent's chain becomes its own scope, then
  global.
- **Who reads it**: the agent itself and the person. No session, no Lead and no other hired agent. It reaches a
  wider scope only by a proposal a person accepts, as today.
- **In**: after a hired agent's reply, what it took in is read into statements in its own scope, each citing the
  text it came from, labelled `class: model`, `integrity: agent`. The rule for what is read stays the engine's: what
  was said to it and what Leads answered, and its own reply only when it reports a scheduled run.
- **Out**: its `recall` and `history` tools keep their names and answer from Conduit's search and ledger, through
  the docs server's engine door. The Memory tab reads the ledger. Marking a claim wrong records a correction by the
  person.
- **One extractor** for sessions and hired agents. Measurement 4 in section 8 of the design applies to both: a pass
  bar is set before the run.
- **Search** is the ledger's (FTS5, section 6.3). Open Graph Memory's embedding search is not carried over in
  stage 4. Before the switch, recall is measured on a fixed set of questions against the imported claims, with a
  pass bar set first.
- **Import**: each agent's existing claims are imported once, with their dates, sources and who said them. A
  retraction becomes a retraction; "the same as" becomes a link. The import can be run twice without doubling
  anything. The old store is left where it is and is never deleted by Conduit.
- **Purge** reaches `agent:<id>` scopes like any other.
- **The engine stays a readable diff from Rooms**: every change is behind `CONDUIT_EMBEDDED=1` and is a row in
  `sidecars/agents/README.md`. The vendored library stays in the repository; it is still needed for the import.

### 2.3 Order and fallback

It is the last task of stage 4, after `memory_search` and purge pass on session memory. If the import or the recall
measurement misses its bar, hired agents stay on Open Graph Memory, nothing is switched, and the State table says
so with the numbers.

### 2.4 Done when

1. A hired agent recalls, through `recall`, a fact from a conversation held before the import and one held after.
2. The Memory tab shows the same claims the ledger holds, and marking one wrong takes it out of recall.
3. A purge of a planted secret removes it from the agent's scope, its blobs and its index.
4. A session, a Lead and a second hired agent cannot read the first agent's scope, and the refusal reads as "does
   not exist".
5. The import, run twice, leaves the same number of records, and the old store's files are byte-identical.

## Calls made while writing this

The planner's, open to the owner:

- An isolated session must have its own worktree. In a project that is not a git repository the switch is refused
  with a sentence saying why.
- An isolated session gets none of app control, machines, connected services, plugin tools or user-level MCP
  servers.
- Isolation is not inherited by a Conductor's workers, and a Conductor cannot be isolated.
- A Conductor that has started private workers cannot be made shared again.
- The isolation switch is desktop only in this stage.
- A hired agent's scope is read by that agent and the person only. It is not tied to a profile, as a hired agent's
  memory is not today.
- The page of notes each hired agent keeps is not moved in stage 4.
- Recall for hired agents moves to keyword search; embeddings may be added to the rebuildable index later.
