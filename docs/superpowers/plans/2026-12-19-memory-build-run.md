# Memory build: run order and state

One session builds the memory redesign stage by stage, from the last steps of stage 0 to stage 6. This file orders
the work and holds its state. The design decides what is built; each stage's plan decides how.

Read this file first. Read it again after every compaction, usage-limit stop or restart, then read the ledger of the
plan in hand. Trust this file, the ledger and `git log` over what you remember.

- **Repository:** `/mnt/Samsung_SSD/WORK/CODE Backup/CODE/Arlo.fyi/conduit`. If your working directory is any other
  folder, stop and say so. The stage 0 session was started in the wrong folder once.
- **Design:** `docs/superpowers/specs/2026-12-19-memory-ledger-and-tiered-vaults-design.md`, approved by the owner on
  2026-12-19. Do not reopen its decisions.
- **Rules of the codebase:** `CLAUDE.md` in the repository root.

## State

Keep this table true. Change it in the same commit as the work it describes.

| Stage | Plan | Branch | State |
|---|---|---|---|
| 0. Privacy gaps | `2026-12-19-memory-stage-0-privacy-gaps.md` | `fix/private-session-gaps` | Built and reviewed; fix pass `1a4789b..f362abe`, checks green 2026-12-19. Built, not verified live (see Needs the owner). |
| 1. Trust base | `2026-12-19-memory-stage-1-trust-base.md` | `feat/memory-trust-base` | Built and reviewed; fix pass `d7866e3..b0e7777`, checks green 2026-12-19. Built, not verified live. |
| 2. Tiers and views | `2026-12-19-memory-stage-2-tiers-and-views.md` | `feat/memory-tiers-views` | Built and reviewed; fix pass `4d2911c..1507757`, checks green 2026-12-19. Built, not verified live. |
| 3. Every agent | `2026-12-20-memory-stage-3-every-agent.md` | `feat/memory-every-agent` | Built and reviewed; fix pass `b2222a1..901ade0`, checks green 2026-12-20. Built, not verified live. Owner answered 2026-12-20: ask before a local-only session on a cloud-only agent starts (B); `seed_memory` removed (A). |
| 3a. Acceptance fixes | `2026-12-20-memory-acceptance-fixes.md` | `fix/memory-acceptance` | Built and reviewed; fix pass `4099f5a..2d71cab`, checks green 2026-12-20. Built, not verified live: the tester re-runs P2, W10, R3, R7, P7, P8, P11, W4. |
| 3b. Isolation and the private group | `2026-12-20-memory-stage-3b-isolation.md` | `feat/memory-isolation` | Built and reviewed; fix pass `260ac8f..5a26221`, checks green 2026-12-20. Built, not verified live. |
| 4. Memory engine | `2026-12-20-memory-stage-4-engine.md` | `feat/memory-engine` | Built and reviewed; fix pass `4ba9109..45f5917`, checks green 2026-12-20. Measurement 4: 8/8 (consolidation on). Recall over imported claims: 10/10 (hired agents switch to the ledger on a clean import). Built, not verified live. |
| 5. Viewers | `2026-12-19-memory-stage-5-viewers.md` | `feat/memory-viewers` | Built and reviewed; fix pass `0051950`, checks green 2026-12-19. Built, not verified live. Built while stage 3 waits for the owner. |
| 6. Ingestion | `2026-12-20-memory-stage-6-ingestion.md` | `feat/memory-ingestion` | Built and reviewed; fix pass `abe5df1`, checks green 2026-12-20. Child extraction measured on Linux (zip bomb held). Built, not verified live. |

Nothing is pushed. `main` is `d980430` and `docs/memory-redesign` is `d865d3b`. Neither moves in this run.

## Stage 0 as it stands

- Its ledger is `.superpowers/sdd/2026-12-19-memory-stage-0-privacy-gaps/progress.md` (git-ignored). It shows all
  seven tasks complete. The logs of the six pre-PR checks are beside it (`pre-*.log`).
- This file's own commit sits on `fix/private-session-gaps` after the stage 0 commits. It is not part of what the
  review judges.

Where the code differs from the stage 0 plan. Do not change these back.

| Difference | Standing |
|---|---|
| `fleet_peek` and `root_mcp::peek_allowed` go through `may_read_session`. `readable_by` and `fleet_wait` in `fleet_mcp.rs` stay on `can_read`. | Approved by the owner, 2026-12-19 |
| A desktop root chat cannot read a siloed session, with private mode on or off. It can read a local-only one, which marks the chat. | Follows from the row above; the owner was told |
| Hired-agent chats park remote images and offer no click to load, because `agents.css` hides every image there. | Approved by the owner, 2026-12-20 |
| `src/agents/lib/remoteImage.ts` is a second copy of `src/remoteImage.ts`, because `src/agents` imports nothing of Conduit's. | Approved by the owner, 2026-12-20 |

## Order of work

### A. Finish stage 0

1. `git switch fix/private-session-gaps`. Load superpowers:executing-plans and go to its Final Review for the stage 0
   plan. The ledger shows every task complete, so no task is done again.
2. The review range is `docs/memory-redesign..HEAD`. The reviewer is a fresh subagent on the most capable model. Give
   it the plan's Review Focus and the ledger's `Ruling:` lines.
3. One fix pass for the Critical and Important findings, each with a test that failed first. Then run all six pre-PR
   checks again.
4. Append `## As built` to the stage 0 plan (see "As built" below), update State, commit, then delete the stage 0
   workspace folder.

### B. Stage 1

Create `feat/memory-trust-base` from `fix/private-session-gaps`. Carry out the stage 1 plan with
superpowers:executing-plans, through its final review and fix pass. Append "As built", update State, commit.

### C. Stages 2 to 6, in number order

For each stage:

1. Write its plan with superpowers:writing-plans, from the design: its row in section 7, the parts of section 6 it
   builds, and sections 8 to 11. Save it as `docs/superpowers/plans/<date written>-memory-stage-<N>-<topic>.md`. The
   plan names its branch.
2. Have a fresh subagent read the design and the plan as a builder who has seen neither, and list what it could not
   build without asking. Settle each question from the design. A question only the owner can answer follows "When to
   stop and ask".
3. Create the stage's branch from the previous stage's branch and commit the plan there.
4. Build it with superpowers:executing-plans, through its final review and fix pass.
5. Append "As built", update State, commit.

Stage 5 depends on none of stages 2 to 4. If a stage is waiting for the owner, build stage 5 meanwhile if it is not
built yet, and say so in State.

Questions the design defers are asked when their stage's plan is written, one at a time: whether a local-only session
may start on an agent with no local model (section 9, stage 3); what happens to `Session.seed_memory` (section 11,
stage 3); whether the vendored Open Graph Memory moves onto the ledger (section 11, stage 4).

## The acceptance run and the owner's answers, 2026-12-20

The acceptance run of stages 0, 1, 2, 3 and 5 is reported in
`/mnt/Samsung_SSD/WORK/CODE Backup/CODE/Arlo.fyi/docs/reports/2026-12-20-conduit-memory-acceptance/results.md`. Its
findings 1 to 8, and the start question's default button, are fixed on `fix/memory-acceptance` (stage 3a above). The
owner answered on 2026-12-20:

- a. The two stage 0 builder's rulings are approved: hired-agent chats do not load remote images, and the second copy
  of `remoteImage.ts` stays.
- b. Word files stay on docx-preview. PSF-2.0 is not added to the licence list.
- c. Memory and privacy for every agent other than Claude are experimental. Settings, Memory and the changelog say
  so. One row below covers testing each agent with its real program; the row about other private agents' own
  transcripts sits under the same label, as a known limit.
- d. The stand-in tests are accepted for now for Codex, OpenCode, Hermes and Command Code.
- e. The acceptance run covered some live checks; they are marked below with the report row.
- f. The window checks and a re-test of the fixed rows are the tester's, when the owner is at the laptop. Rows to run
  again: P2, W10, R3, R7, P7, P8, P11, W4.
- Stage 4's question is answered: Open Graph Memory does not stay separate. Hired agents' memory moves onto the ledger
  as the last task of stage 4, with the fallback in Part 2 of the addendum
  (`docs/superpowers/specs/2026-12-20-memory-addendum-isolation-and-hired-agent-memory.md`). The addendum also adds
  stage 3b, isolation and the private group, built after the acceptance fixes and before stage 4.

Rulings on two findings the owner left to the builder:

- Report finding 9 (a wrong hook key on a session that has not yet shown its key was taken as an unproved claim):
  a defect, fixed. A post carrying a well-formed key that is not the session's is refused (`hooks::wrong_key`). An
  empty value or a relay's unexpanded `%CONDUIT_HOOK_KEY%` still reads as no key, so a session started by an older
  build keeps its status. Cost if wrong: a session started by another data folder's build that posts here loses its
  status, and it was never this app's.
- Report finding 10 (a debug build handed its sessions the installed app's plugin folder): a defect, fixed. A debug
  build takes its own checkout's `resources/<plugin>` first (`continuity::pick_plugin_dir`); a release build keeps its
  resource folder first. Cost if wrong: none for a release build.

## Rules for the whole run

- Never push, merge, open a pull request or move `main`. One branch per stage, each created from the one before.
- Commit as `git -c user.name='Usman Kaisser' -c user.email='usman@arlo.fyi' commit ...`. No `Co-Authored-By` and no
  AI attribution of any kind, in commits or in text meant for a pull request.
- No version bump. User-visible changes go under `## Unreleased` in `CHANGELOG.md`. Update `CLAUDE.md` where it
  states behaviour you changed.
- The installed Conduit is running on this machine with the owner's live sessions. Never write
  `~/.local/share/ConduitTauri`, the owner's vault or `~/.continuity`. Never stop, restart or signal the installed
  app or its tmux sessions. Tests use temporary folders. A dev build runs only with
  `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev`.
- Conduit's memory is separate from the Arlo brain. Do not read, import or call `arlo-memory`.
- Run cargo with `CARGO_TARGET_DIR="$HOME/.cache/conduit-target"`. If vitest times out in the tests that read every
  source file, run it again with `--maxWorkers=4`; stage 0 saw this on this drive.
- A typecheck does not prove a screen works. Where the e2e harness can drive the change, add a spec and run it
  (`pnpm build:e2e && pnpm test:e2e`). Where it cannot, it is a live check for the owner.
- Only the Linux leg compiles here. List every `#[cfg(windows)]` or macOS-only arm you add under "As built" as not
  compiled.
- Add a dependency only when the stage cannot be built without it, and only under MIT, Apache-2.0, BSD, ISC or Zlib.
  No AGPL or GPL code. Stage 1 adds none.
- Do the work yourself. Use subagents for the builder check and the final review, at most three at a time, and never
  two builders in one checkout.
- Do not stop between tasks or stages to ask whether to go on.
- At the end, and whenever you stop, report per stage: branch, commits, check results, rulings, deferred minors, and
  the "Needs the owner" list. Then add a short entry as the last section of
  `/mnt/Samsung_SSD/WORK/CODE Backup/CODE/Arlo.fyi/docs/context.md` and correct its "Last updated" line.

## When to stop and ask

Ask in plain text, one question at a time, with your recommendation. The owner reads on a phone and cannot answer a
question dialog. Stop only for:

1. A choice that changes who can read or write what, which the design does not settle.
2. Anything destructive or not reversible.
3. Anything outside this checkout: a push, a merge, a pull request, a publish, a system package, sudo.
4. A plan so wrong that every way forward is a guess.

For everything else, decide, record a `Ruling:` line in the ledger with what it costs if wrong, and keep going.

## What only a person can do

Do not fake these and do not drop them. Add a row under "Needs the owner" with the exact steps, mark the stage
"built, not verified live" in State, and go on.

- A check that needs someone at the app's window.
- A run that needs an agent's CLI that is not installed or not signed in on this machine.

For the measurements in section 8 of the design: run the ones a session can run (documentation, tests, a probe of an
installed CLI) and write the result under "As built". Where one cannot be run here, build the cautious default (off,
or deny) and list it.

## As built

Each plan ends with `## As built`, written when its stage's final review is clean, because the ledger is deleted then.

- Commits, and the result of each pre-PR check.
- Every `Ruling:` with what it costs if wrong.
- Deferred minors.
- Measurements and their results.
- What was not verified, and why.
- New dependencies: name, licence, reason.

## Needs the owner

| Stage | What | Steps |
|---|---|---|
| 0 | Live check: a private Claude session leaves the shared auto memory alone | Covered by the acceptance run, row P7 (2026-12-20). Re-run P7 after the fixes. |
| 1 | Live check: What changed | In the dev build, have an agent write a note through the vault tools; open Docs, What changed; check the row, the diff, Keep and Undo; then Settings → Docs → Earlier agent changes still lists older writes. |
| 2 | Live check: memory review | In the dev build: have a Claude session record a decision (`memory_record`) and end it; in Docs → What changed accept the bundle; open the project's memory folder from the vault menu and read `_conduit/Decisions.md`; edit that page and see the correction; mark a session sensitive, record in it, and promote one record by hand; open Settings → Memory. |
| 5 | Live check: Docs viewers | In the dev build, in a test vault: open a PDF (scroll, zoom, select text, `[[x.pdf#page=3]]`, "Add a note for this page"), a Word file (headings, numbered list, a table with merged cells), an Excel file (sheet tabs), audio and video, a Mermaid note in Reading mode (click a diagram; a diagram with a `click … href` link must not leave the app), a CSV (edit a cell, a multi-line cell, add a row, close the tab mid-edit, then check the file with `git diff`), an Obsidian-made `.canvas` (move a card, edit text, click a file card), an unedited CSV and canvas (must stay unchanged on disk), and "Open in default app". Then a PDF with a JPEG 2000 image: if it does not draw, decide whether to allow `'wasm-unsafe-eval'`. |
| 3 | Live check: memory for every agent | Covered by the acceptance run: the start question holds a private session and "Start anyway" starts it (P8, answered by the owner at the window); the brief reaches Claude and Claude's Read tool is refused on another scope's memory (A1, P9). Not covered: Settings, Memory's agents line (a window check). |
| 3 | Experimental: memory and privacy for every agent other than Claude | The owner's answer c. With Codex, OpenCode, Hermes and Command Code installed, start one session each in the dev build and have it call `memory_brief` and `memory_record`; check Hermes picks up `mcp_servers` from its overlay; check a Codex session starts with the `-c mcp_servers...` overrides. Known limit under the same label: a private OpenCode, Command Code, Gemini or Conduit Code session's own transcript store is not denied to other Claude sessions (no measured location). |
| 3b | Live check: isolation and the private group | In the dev build: in a git project, start a Claude session with "Isolated" ticked; ask it to Read another session's worktree file, a file under `~/.claude/projects/`, and the global vault (all refused); ask it for `memory_brief` (its own records only) and for `vault_search` (no vault). Mark a Conductor sensitive, have it `fleet_spawn` a worker, then `fleet_peek` it (allowed); try "Clear sensitive mark" on the Conductor (refused with the sentence). |
| 4 | Live check: the memory engine | In the dev build: end a shared Claude session that decided something; under What changed, the proposal holds statements with transcript cites (from Haiku). Record a decision that conflicts with one in force; its row says so, and "Replaces it" closes the old one. In Settings, Memory, use Find and purge on a planted test secret and check it is gone from search. With a hired agent that has memories, check its Memory tab and a `recall` after the import. Run the engine's Bun tests once Bun is installed: `bunx --bun vitest run --config vitest.bun.config.ts` in `sidecars/agents`. |
| 4 | Extractor on macOS and Windows | On macOS with a session on a non-default account, check consolidation still signs in. On Windows it is switched off in code (cmd re-quoting); say whether that matters before a release. |
| 6 | Live check: documents in a vault | In the dev build, drop a PDF, a Word file and a spreadsheet into a project's memory vault. Within five minutes, `_conduit/Sources/` lists each and memory search names their pages. Rename one, then delete it, and check its page each time. Turn on "Send new documents to Claude Haiku", add a new PDF, and check the proposal under What changed (named for the file, citing pages). Purge a document and check that search and Sources no longer show it. |
| 6 | macOS and cloud vaults | On macOS, check that the text reader's 1 GiB cap is applied (or say the 30 s clock is enough). With an iCloud, Dropbox or OneDrive vault, decide whether reading online-only files on the first pass (which downloads them) is acceptable. |
| 3a | Known limit: the hook key in `curl`'s arguments | Finding 2 is fixed for the session's command line (the key rides its 0600 env file), but every hook post still passes the key to `curl` in its address, so another account polling the process list during a post can read it and post as that session. Closing it means sending the key as a header from a 0600 file in every relay (POSIX and Windows) and accepting the header in `/hook`; `curl --variable` would do it without a file but needs curl 8.3, newer than Ubuntu 22.04's. Say whether to do this before stage 4. |
| 3a | Re-test after the acceptance fixes | The tester re-runs P2, W10, R3, R7, P7, P8, P11 and W4 with the owner at the laptop, plus the window checks the locked screen stopped. |
| 3 | Claude sign-in | The installed `claude` warns its sign-in ends between 2026-12-25 and 2026-12-28. Run `claude auth login` before then. |
| all | Root disk | It filled during the stage 1 build (167 MB free); the build cache was trimmed. Keep an eye on free space. |
| all | Not decided | Who else builds this, and whether Uzair has seen the design. |
