# Memory: a ledger under tiered vaults

Date: 19 December 2026. Status: design agreed in conversation with the owner; build not started.

Amended by addendum 1 (2026-12-20), `2026-12-20-memory-addendum-isolation-and-hired-agent-memory.md`: private and
isolated sessions, the private group, and hired agents' memory on the ledger. Where the two disagree, the addendum wins.

Research behind it (nineteen papers, two rounds, nothing run):
`Arlo.fyi/docs/reports/2026-12-19-conduit-memory/README.md` and `round2-conduit-graph/README.md` in the workspace
that holds this repository. Report numbers below (R01 to R10, S01 to S09) refer to those files.

## 1. Intent

Conduit runs many coding agents for one person. Today each agent forgets, the one shared vault has no scopes, only
Claude can reach it, agents write notes straight into it, and nothing keeps a record of the work. The owner wants
memory that works across sessions, projects and agents, that people can review, and that never lets a private
session's content reach anyone else.

The owner's words for the bar: "basic memory functionalities and capabilities to work as expected and to give value."

## 2. What was decided

| # | Decision | Who |
|---|---|---|
| D1 | **The ledger is the truth; vault pages are views.** Every piece of memory is a record first. Old versions are closed, never deleted. Weight is computed when read. | Owner (chose approach C) |
| D2 | **Each vault has two zones.** The person's zone (raw documents and notes they write) is never written by Conduit or an agent, and is read in as sources. The generated zone holds pages Conduit renders from the ledger. | Owner agreed the playback |
| D3 | **Agents record; they do not free-write notes.** An agent records a decision, a fact, a question or a log line, or files a document in its own session scope. | Owner agreed the playback |
| D4 | **Separate from the Arlo brain.** No dependency on `arlo-memory` or its architecture. It stays basic: no ontology, no trust model per data point, no organisation rules, no sync. | Owner |
| D5 | **Four scopes: session, project, profile, global. Every scope's memory is optional, set in Settings.** Session and project are on by default. Profile and global are off until set up. | Owner |
| D6 | **Nothing crosses profiles except through the global scope.** | Owner |
| D7 | **A session reads its chain (session, project, profile, global) and writes only to its own session scope.** Moving anything wider is a promotion a person approves. | Owner agreed the playback |
| D8 | **Private sessions** (`silo` or `local_only`) keep a sealed compartment outside every vault. Shared scopes learn only that work happened. A person promotes and redacts by hand. | Owner ("go with recommendations") |
| D9 | **No Obsidian plugin code in Conduit.** Conduit reads and draws the vault formats natively; Obsidian can run beside it on the same folder. | Owner ("go with recommendations") |
| D10 | **Office files are viewed in Conduit and edited in the system app.** Text, CSV and Canvas are edited in Conduit. PDFs are annotated in a note beside the file. | Owner ("go with recommendations") |
| D11 | **No Graphify, no code-graph engine.** Skipped by the owner. File-level history comes from the work record. | Owner |

Calls made by the lead, for the owner to overrule: the generated zone is a folder named `_conduit/`; vault folders
default to Conduit's data directory, outside any repository (a vault inside a repository would exist once per git
worktree and drift); the store is SQLite in the Rust core; today's single vault becomes the global vault; a
per-project switch can accept routine promotions without asking (off by default); what agents may write to today's
vault is unchanged in stage 1 and becomes "propose" in stage 2 (D3); Conduit writes `_conduit/` into a folder the
person attached only after they switch that on; from stage 2 a private session may read its chain (today it is
refused the vault entirely); a hired agent reads the global scope only, because it belongs to no profile.

## 3. Goals, non-goals, anti-goals

**Goals**
1. A durable record of work that Conduit writes by itself: which session did what, to which files, with which commits.
2. Memory at four scopes with one access rule, enforced on every call.
3. A review screen where a person sees what changed, with a diff and an undo.
4. Every agent Conduit runs can read its chain and record to its scope, not only Claude.
5. Private sessions leak nothing: not through Continuity, the vault, child sessions, an agent's own memory or a rendered note.
6. People can read the memory as pages: an overview, a decision log, a timeline, session digests.
7. Documents people drop in stay where they put them and become searchable, cited knowledge.

**Non-goals**
- Running Obsidian community plugins. Editing docx or xlsx in Conduit. A code or knowledge graph engine.
- Any link to the Arlo brain. Sync between machines. A phone view of the vault (later, needs new bridge frames).
- Containment against a process running as the user. Section 9 says what is and is not a boundary.

**Anti-goals** (it has failed if it does these, even if it works)
- An agent's unreviewed text becomes an instruction to other agents.
- Memory is injected in bulk. The evidence is that pushed context can lower success and raise cost (R04, R07).
- A person's own note is overwritten or silently changed by the machine.
- Old facts vanish, or a private session's content appears in a shared scope, greyed out or otherwise.

## 4. Constraints from this codebase

Each of these is a rule in `CLAUDE.md`; the builder must read the named section before touching that area.

- `state.json` must never fail to parse. New persistent data goes in its own files. A new field on a persisted struct
  is `#[serde(default)]` and skipped when empty ("Where session persistence's safety net lives").
- Slow work never runs on the UI thread: commands that read more than a small file are `#[tauri::command(async)]`.
- Lean dependencies. `rusqlite` (bundled, with FTS5) is already present. No HTTP client in Rust.
- Every vault path is vault-relative and resolved by `vault_paths`. A save is stat-checked and never forced
  ("Where Docs lives").
- `docs_access` answers "not allowed" and "does not exist" with one sentence (`NO_VAULT`). Keep that.
- The docs MCP server is never added to a coding session's `--allowedTools`.
- Terminals must not be remounted; new screens mount beside `.term-stack`, never under it.
- A new syntax rule for notes goes into `src-tauri/src/vault_syntax_cases.json` first; Rust and TypeScript are both
  tested against it.
- Three operating systems. The CI Rust job is a matrix; a `cfg` arm is only compiled on its own leg.
- A version number marks an installable artifact. Changes land under `## Unreleased` in `CHANGELOG.md`.

## 5. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Files only: tiered vaults that agents search | Cheapest. No record of work, no history, no weights. |
| B | Vault files are the truth; a record and an index sit beside them | Keeps today's Docs rules. Two stores can disagree; agent free-writing stays. |
| **C** | **The ledger is the truth; vault pages are generated from it** | **Chosen.** One truth, full history, labels on every record, review by construction. Costs: more to build before the first page appears, and model-extracted statements are incomplete, so raw text must stay searchable. |

The lead recommended B. The owner chose C, and the owner's own earlier research supports it (R03). The zones in D2
remove the main objection: a person's notes are sources, never generated pages, so nothing of theirs is overwritten.

## 6. The design

### 6.1 Words

- **Scope**: `global`, `profile:<id>` (the default profile is `profile:default`), `project:<id>`, `session:<id>`.
- **Memory of a scope**: its ledger, its index and, when it has one, its vault folder. One switch per scope.
- **Record**: one row in a ledger. Kinds: `event` (Conduit saw it happen), `statement` (someone said it), `document`
  (a file someone filed).
- **Source**: content identified by its SHA-256. A path is where it was seen, not what it is.
- **View**: anything rendered from the ledger: a page in `_conduit/`, the brief, a search answer.
- **Promotion**: a record copied to a wider scope after a person approves.
- **Sealed**: belonging to a private session's compartment.

### 6.2 Scopes and the chain

A session's chain, nearest first: its own session scope, its project, its project's profile, global. A scope that is
switched off is skipped. A project in profile P never sees `profile:Q`. A root chat has no session or project: its chain is its
profile, then global. A hired agent belongs to no profile: its chain is global only. A project Lead's chain is its
project, that project's profile, then global.

Today's vault (`docs.json` `vaultPath`) becomes the global scope's vault, switched on. Its per-project switches
(`agents.projectIds`, `allProjects`) become grants: which projects may read the global scope. Nobody loses read
access they had; nobody gains any. Write access to that vault stays exactly as `docs_access` grants it today until
stage 2. From stage 2 the vault write tools file a proposal for review (D3) instead of writing a shared note.

The default profile has no stored id (`profile_id: None`); it maps to `profile:default`. A profile whose id does not
pass the folder-name check simply has no memory.

### 6.3 On disk

```
<dataDir>/memory.json                         settings: per scope on/off, vault folder, grants, auto-accept
<dataDir>/memory/scopes/<scope dir>/ledger.db SQLite, mode 0600
<dataDir>/memory/scopes/<scope dir>/index.db  rebuildable: FTS5 and note properties
<dataDir>/memory/scopes/<scope dir>/blobs/<aa>/<sha256>   kept text, mode 0600
<dataDir>/memory/scopes/<scope dir>/vault/    default vault folder (project and session)
<dataDir>/memory/private/session-<id>/...     a private session's compartment, same shape, never elsewhere
```

`<scope dir>` is `global`, `profile-<id>`, `project-<id>` or `session-<id>`. Ids are checked against `[A-Za-z0-9_-]`
before they name a folder. `memory.json` follows the `mobile-devices.json` rules: an unparseable file is set aside as
`.bak.<secs>-<8 hex>` and defaults load; a file that cannot be read refuses every write. A project, profile or global
vault folder can be moved to a folder the person picks. `docs.json` keeps being written for the global vault so an
older build still finds it.

### 6.4 The ledger

One SQLite file per scope. Tables: `source`, `sighting`, `record`, `cite`, `link`, `tombstone`.

```sql
CREATE TABLE source   (id TEXT PRIMARY KEY, kind TEXT NOT NULL, bytes INTEGER NOT NULL,
                       has_blob INTEGER NOT NULL, first_seen INTEGER NOT NULL);
CREATE TABLE sighting (source_id TEXT NOT NULL, root TEXT NOT NULL, rel_path TEXT NOT NULL,
                       seen_at INTEGER NOT NULL);
CREATE TABLE record   (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
                       kind TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
                       data TEXT NOT NULL DEFAULT '{}', privacy TEXT NOT NULL, class TEXT NOT NULL,
                       integrity TEXT NOT NULL, origin_kind TEXT NOT NULL, origin_id TEXT,
                       origin_agent TEXT, parent_session TEXT, recorded_at INTEGER NOT NULL,
                       valid_from INTEGER, supersedes TEXT, retracts TEXT);
CREATE TABLE cite     (record_id TEXT NOT NULL, source_id TEXT, locator TEXT,
                       file_path TEXT, commit_id TEXT);
CREATE TABLE link     (from_id TEXT NOT NULL, rel TEXT NOT NULL, to_ref TEXT NOT NULL);
CREATE TABLE tombstone(record_id TEXT PRIMARY KEY, purged_at INTEGER NOT NULL, by TEXT NOT NULL,
                       reason TEXT NOT NULL);
```

Rules:
- **Append only.** Triggers abort every `UPDATE` on `record`, `source`, `cite` and `link`, and every `DELETE` on them
  unless a `tombstone` row for that record exists. A correction is a new record with `supersedes`; a withdrawal is a
  new record with `retracts`. "Current" is derived: a record is closed when a later record supersedes or retracts it.
- **Times in unix milliseconds.** `recorded_at` is when Conduit learned it. `valid_from` is when it became true, when
  known.
- **`kind` and `type`.** Events: `session.started`, `session.ended`, `turn.ended`, `turn.failed`, `file.edited`,
  `commit.made`, `vault.wrote`, `private.worked`, `promotion.proposed`, `promotion.accepted`, `promotion.rejected`,
  `correction.proposed`, `review.kept`, `review.undone`. Statements: `decision`, `fact`, `question`, `log`,
  `preference`, `ruling` (a person's). Documents: `document`.
- **`link.to_ref`** is a record id or a typed reference: `session:<id>`, `commit:<sha>`, `task:<id>`, `file:<path>`.
- **Purge** is the one way content leaves: it writes a tombstone (time, who, a reason class, never content), then
  deletes the whole row with its cites and links, its blobs when no other record names them, and its index rows, then
  runs FTS optimise, a WAL checkpoint and `VACUUM`. The tables carry no foreign keys: a `supersedes` or `retracts`
  that names a purged record resolves through the tombstone and reads as "purged".
- **Nothing is evicted.** The ledger and its blobs only grow (texts over 1 MiB are recorded by hash only). Settings
  shows the size per scope. Cold storage is a later step, not in these stages. Purge is a person's act, for secrets and for private content promoted
  by mistake. Superseding is for facts that are stale or wrong.

### 6.5 Labels

Every record carries: `privacy` (`shared` or `sealed`), `class` (`found`: read from a source or seen by Conduit;
`rule`: derived by a fixed rule; `model`: produced by a model), `integrity` (`human`: a person wrote or ruled it;
`reviewed`: a person accepted it; `system`: Conduit observed it; `agent`; `external`: from an ingested document; in
that order, highest first), and its origin (kind, id, agent, parent session). A derived record takes the strictest privacy and the
lowest integrity of what it was made from. An agent can never set `integrity` above `agent`. A model can never lower a
label.

### 6.6 Access: one pure function

`memory_access::decide(settings, caller, op, target) -> Verdict`, with `Verdict` one of `Allow`, `Review`, `Deny`.
`Deny` and "that scope does not exist" answer identically. Filtering by scope and label happens before any search
ranks or counts.

| Caller | Read | Record a statement or file a document | Promote |
|---|---|---|---|
| Person in the window | every scope of the active profile, plus global | any scope, `integrity: human` | any, with a named confirmation when the scope widens |
| Coding session | its chain | its session scope only | proposes to its project; a person approves (or the project's auto-accept switch is on) |
| Private session | its chain, read-only for shared scopes | its sealed compartment only | never; a person promotes by hand |
| Child session (fleet worker) | its chain | its session scope | as a coding session |
| Root chat (desktop) | its profile and global | proposes only (`Review`) | no |
| Root chat a phone can reach, or one that has read a private session | read only; nothing sealed | no | no |
| Hired agent | global only | proposes only (`Review`) | no |
| Project Lead | its project, that project's profile, global | proposes only (`Review`) | no |

Who reads another session is decided by two facts, whether the reader is isolated and whether the target is private
(addendum 1, section 1.2): a parent session reads its shared children's session scopes; a private Conductor also reads
the private workers it started, and nothing outside that group reads inside it (1.3); an isolated session reads
nothing but its own work (1.4). A child is created with its parent's privacy and can never be less private. The parent is stored as `Session.parent_session_id`, a new optional field
added in stage 0 (absent when there is none, so an older build still reads the file). Claude subagents share their parent's identity and are not a boundary.
Instruction files (`CLAUDE.md`, `AGENTS.md`, skills) are never written by this system.

### 6.7 The work record

Conduit writes these events by itself, from what it already sees. No agent text is involved, so they need no review.

| Event | From | Body |
|---|---|---|
| `session.started`, `session.ended` | hook verbs `sessionstart`, `sessionend`; stop and start in the app | agent, model, worktree |
| `turn.ended`, `turn.failed` | `stop`, `stopfailure` | duration; failure kind |
| `file.edited` | `tooluse` for Edit and Write | repository-relative path; never the text |
| `commit.made` | the session's branch head moving | commit id, subject |
| `vault.wrote` | every write through the docs tools | path, hashes before and after |

For a shared session they go to its project's ledger. For a private session they go to its sealed compartment, and
its project's ledger gets one `private.worked` event with a start and an end time and nothing else: no file names, no
branch, no title. A subagent's hook bodies carry `agent_id`; its events are recorded under the parent session with
that id in `data`.

Two limits, stated on the screen that shows this record. An agent that sends no tool hook (Antigravity today) leaves
no `file.edited`; its commits are still recorded, and stage 3 closes the gap per agent. A commit is recorded once per
project, for the session whose turn end saw it first; when that session has no worktree of its own, the record is
marked `sharedCheckout: true`, because another session in the same folder may have made it.

### 6.8 What agents get

- **Tools**, on the existing `conduit-docs` server (no new port range; the reserved range is full):
  `memory_search(query, scope?)`, `memory_history(path)`, `memory_record(type, body, files?, cites?)`,
  `memory_document(name, text)`, and the existing `vault_*` read tools across the chain. Every answer that carries
  remembered text marks it as quoted data and ends with: "The code and the user's latest message win over memory."
- **A brief** at session start: at most about 1,500 tokens, dated. One line on scopes, the project's decisions in
  force, what changed since this session last ran, pointers to pull the rest, and the line above. Never bulk content.
- **A skill** that teaches when to record and what not to (secrets, raw transcripts), tied to the tool list by a test.
- **Capture is Conduit's job.** Hooks only say when; Conduit reads the transcript afterwards.

### 6.9 Views: the generated zone

`_conduit/` at the root of a scope's vault folder holds rendered pages: `Home.md` (what is here, what changed, what
needs a look), `Decisions.md` and one page per decision, `Timeline/<date>.md`, `Sessions/<name>.md`. Each page has
frontmatter `generated: true`, the view name and the render time, and every line that states something links to its
record's evidence and date. Counts are computed, never generated by a model.

The renderer writes through `vault_ops::write_note` with the stat it last wrote. If the file changed since, it is not
overwritten: the difference becomes a `correction.proposed` record shown in the review screen, the person's change
becomes a `ruling` when accepted, and the page is rendered again. Everything outside `_conduit/` is the person's
zone and is never written by the renderer or by an agent.

A vault folder Conduit created gets `_conduit/` at once. A folder the person attached (including today's vault) gets
it only after they switch on "Write Conduit's pages into this vault" for that scope. Until then the pages are
rendered into Conduit's own folder for the scope and shown in Docs as a separate root.

### 6.10 Review

One screen in Docs, "What changed", with a count on the Docs entry and never a modal.
- **Applied, with undo**: a session's records in its own scope; work-record events; renders.
- **Waits for a look**: a promotion to a wider scope; a proposal from a writer nobody is watching (root chat, hired
  agent, Lead, ingestion's first run on a source); a correction; a record that contradicts a decision in force.
- Each row shows who, from what, when, the scope in words, and a diff or source line before any score.
- **Undo** exists for a vault write: it puts the earlier text back on disk, only when the note still holds what that
  write left, and records that it did. A record is never undone; it is superseded, retracted or purged. Work-record
  events are not listed here; they feed a file's history.
- In stage 1 the old journal (`docs_journal.rs`) keeps running untouched. The screen reads the ledger, which has no
  cap. The journal is removed in stage 2 when nothing reads it.
- A session's proposals for its project arrive as one bundle when it ends, not one row per record.

### 6.11 Weights and time

Nothing stores a weight. When read, a record's rank comes from: whether it is closed (closed ranks last), its kind's
half-life, how recently and how often it was used or confirmed, and who wrote it (`human` and `reviewed` above
`agent`). Rank orders results and proposes archiving. It never hides a record. A closed record stays visible as
"replaced by X on date".

### 6.12 Agents by tier

| Tier | Agents | What works |
|---|---|---|
| A | Claude Code | tools per session, brief, skill, per-session read-deny rules |
| A- | Codex, Antigravity | the same on paper; each needs a measurement first (section 8) |
| B | Command Code, Hermes | tools and brief; no read control |
| C | OpenCode, Conduit Code | brief as a file; tools when delivery is wired |

Private sessions of every agent have that agent's own memory switched off or pointed into the compartment at spawn.

## 7. Stages

Each stage ships something a person can see and has its own plan under `docs/superpowers/plans/`. Stages 0 and 1 have
plans now. A later stage's plan is written when the stage before it is in use, from this document.

| Stage | Delivers | Done when |
|---|---|---|
| **0. Privacy gaps** | Six fixes to today's code (plan: `2026-12-19-memory-stage-0-privacy-gaps.md`) | Each fix has a failing test first; the pre-PR checks pass |
| **1. Trust base** | `memory.json`, scopes and the chain, the ledger, the access function (used by `memory_history`; the vault tools move onto it in stage 2), the work record, the index of all note properties, the "What changed" screen, `memory_history` | A session's edits and commits appear in its project's ledger; a private session leaves one content-free line; "What changed" shows a diff and undoes it; no cap on history |
| **2. Tiers and views** | Vault folders per scope (several vaults at once), Settings for memory, `_conduit/` pages and the renderer, `memory_record` and `memory_document`, promotion bundles, the private compartment's folder and hand promotion | A decision recorded in one session is proposed, approved, and appears on the project's `Decisions.md`; editing that page yields a correction, not an overwrite |
| **3. Every agent** | Delivery, brief and skill per agent; capture per agent; each agent's own memory handled for private sessions; Claude's per-session read-deny rules | Each agent in tiers A to C records and reads its chain in a real run; the measurements in section 8 are written down |
| **3b. Isolation and the private group** (addendum 1) | The isolated switch beside private and local only; what an isolated session gets (its own scope, its own worktree, no other door); a private Conductor reads the private workers it started; a Conductor with private workers stays private | The ten checks in addendum 1, section 1.7, each with a test that failed first |
| **4. Memory engine** | Transcript mirror per session; consolidation that proposes statements with citations; contradiction flag; ranking; `memory_search`; purge with its dialog | A stale decision is closed by a new one and ranks last; purge removes a planted secret from ledger, blobs and index |
| **5. Viewers** (independent; may start any time) | Mermaid in Reading mode, CSV grid with editing, Canvas, PDF, docx and xlsx read-only, media, sidecar annotation notes | Each format opens from Docs; an unedited file is never written |
| **6. Ingestion** | Hash manifest, text extraction in Rust, a rendered source page per document, moved and deleted files handled, enrichment proposals | A PDF dropped in the person's zone is searchable with page citations and its file is byte-identical |

## 8. Measure before relying on

1. `CLAUDE_CODE_DISABLE_AUTO_MEMORY` and `autoMemoryDirectory`: confirm in the current Claude Code docs, then confirm
   with a real private session that nothing lands in the repository's shared memory folder (stage 0).
2. Whether Codex, Antigravity and Hermes accept an MCP server per session, and context at session start (stage 3).
3. Claude's sandbox read-deny under bubblewrap; Codex's on Linux (stage 3).
4. A statement extractor on Conduit-shaped input (a spec note, an agent turn with tool calls), with a pass bar set
   before the run (stage 4). The vendored Open Graph Memory extractor was written for chat about people.
5. `'wasm-unsafe-eval'` on WebKitGTK, needed by some PDF and diagram libraries (stage 5).

## 9. Honest limits

- Every agent has a shell with the user's file rights. Scopes enforced through the docs tools prevent accidents. They
  are not containment. The UI says "kept out of the tools, not out of the files" wherever that is the case.
- The private compartment is outside every vault and unreadable through the tools. Encrypting it at rest, with the key
  in the system keychain, is the next hardening step after stage 3 and is not in these stages.
- Conduit cannot purge an agent's own transcripts, the Continuity database, a provider's logs or git history.
- A private session's commits sit in the shared repository. A worktree is not confidentiality.
- "Local only" pins the endpoint of agents that have one to configure (OpenCode, Hermes). A session marked local-only
  on an agent with no local endpoint, such as Claude, still runs on that agent's cloud model. Whether to refuse to
  start such a session is decided in stage 3.
- A session marked private after it has started keeps what it was started with (Continuity, the agent's own memory)
  until its next start.

## 10. Left to the builder

Names of Rust modules beyond those the plans fix; the exact wording of UI text (follow `plainError.ts` rules); the
half-life values, which start from R03's table and are tuned; how the index is rebuilt after a crash; the layout of
the "What changed" screen within the wireframe in R10.

## 11. Found along the way, not in this design

- The About panel credits one bundled project; Open Graph Memory and the Continuity plugin ship without notices (S02).
- `Session.seed_memory` is stored and never read at spawn. Remove it or use it when stage 3 builds the brief.
- The vendored Open Graph Memory keeps serving hired agents unchanged. Whether it moves onto this ledger is decided
  in stage 4.
