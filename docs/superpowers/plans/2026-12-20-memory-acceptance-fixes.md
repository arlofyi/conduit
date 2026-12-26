# Memory acceptance fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix what the acceptance run of stages 0, 1, 2, 3 and 5 found, rule on its findings 9 and 10, and record the
owner's answers of 2026-12-20.

**Architecture:** Small fixes in the modules the findings name. No new module except where a pure helper needs a home.

**Tech Stack:** Rust (Tauri 2, rusqlite), React 19 + TypeScript, vitest.

**Spec:** `docs/superpowers/specs/2026-12-19-memory-ledger-and-tiered-vaults-design.md`; the findings are in
`../docs/reports/2026-12-20-conduit-memory-acceptance/results.md` (outside this repository, in the Arlo.fyi
workspace).

**Branch:** `fix/memory-acceptance`, cut from `feat/memory-every-agent` (`e132025`).

## Global Constraints

- The run file's rules: no push, no merge, no version bump, commits without attribution, tests in temporary folders.
- A private session's files: 0600; its folders: 0700 (design 6.2).
- A refusal of a private thing reads like "does not exist".
- Every fix has a test that failed first.

## Review Focus

1. A shell of a private session (`<id>::term`, `<id>::term-k`): its scrollback snapshot must be denied too.
2. A warm attach to a live tmux session runs no script: the hook key must not be needed again there.
3. A person who edits two decisions in one correction, or deletes a decision line without writing a new one.
4. The consent dialog opened while a key is held down (Space fires on key-up).
5. A session started by an older build posts with no key, or with an unexpanded `%CONDUIT_HOOK_KEY%`: it must keep
   working as before.

---

### Task 1: A private session's scrollback is private (finding 1)

**Files:** `src-tauri/src/scrollback.rs`, `src-tauri/src/memory_access.rs`.

- [ ] Test `scrollback::tests::snapshots_are_0600_in_a_0700_folder` (unix): `save_in(dir, "s1", b"x")` leaves the
  file at 0600 and `dir` at 0700, also when the file existed at 0644 before.
- [ ] Test `memory_access::tests::a_private_sessions_scrollback_is_denied`: `private_session_denies` with
  `data_dir: "/data"`, id `s9` lists `/data/scrollback/s9.bin` and `/data/scrollback/s9__term*`.
- [ ] `scrollback::save_in(dir: &Path, id: &str, data: &[u8])`, `save` calls it with `dir()`; written through
  `machines::write_private(.., 0o600)`, the folder through `memory_store::private_dir`.
  `scrollback::stem(id) -> String` is the sanitizing half of `path_for`, used by `private_session_denies`.

### Task 2: The hook key leaves the command line (finding 2)

**Files:** `src-tauri/src/pty.rs`.

- [ ] Test: `build_script` output contains no `CONDUIT_HOOK_KEY`; `agent_secret_env(.., "s1", ..)` contains
  `("CONDUIT_HOOK_KEY", url_key::key(HOOK, "s1"))` for every agent.
- [ ] Remove it from the export line; add it to `agent_secret_env`; `cmd.env` sets it only when not under tmux.
- Companion shells: their `CONDUIT_SESSION_ID` is the shell id, which the hook gate does not know, so they never had
  the key and `conduit report` there never reached a session. Nothing to keep; recorded as a ruling.

### Task 3: A correction replaces the decision it corrects, in the person's words (findings 3, 4)

**Files:** `src-tauri/src/memory_render.rs`, `src-tauri/src/memory_propose.rs`, `src-tauri/src/memory.rs`.

- [ ] Test `accepting_a_correction_of_a_decision_replaces_it`: decision "Ship Friday" rendered; the person changes
  its line on `Decisions.md` to `- Ship Monday instead`; accept. The old decision is closed, the ruling is in force,
  `Decisions.md` lists "Ship Friday — replaced by Ship Monday instead", and `Memory::brief_for` lists only the ruling.
- [ ] Test `a_rulings_text_is_the_persons_words`: the person edits the rendered line itself (keeping the wikilink and
  evidence) to a 200-character text; the ruling's body has no `[[`, `]]`, `(evidence)`, no list marker, ends on a
  whole word, and its page name is `safe_name` of that text.
- [ ] Test `deleting_a_decision_line_withdraws_it`: removing a decision line with no new line retracts it.
- [ ] `memory_render::person_text(line: &str) -> String` (pure): strips a list marker, `[[a|b]]` to `b`, `[[a]]` to
  the last path segment of `a`, a markdown link to its text, ` (your ruling)`, the evidence suffix.
- [ ] `memory_render::decision_ids_by_name(records) -> HashMap<String, String>` from the same naming `pages` uses.
- [ ] `accept_correction` pairs removed decision lines with added lines in order: a pair is a ruling that
  `supersedes` the decision; a removed line alone is a person's retraction; an added line alone is a ruling. The raw
  diff stays in `data.diff`. A correction to `Decisions/<name>.md` supersedes that decision with the added lines.
- [ ] `first_line` and the brief cut on a word boundary with `…`.

### Task 4: `memory_record` tells a private session the truth (finding 5)

**Files:** `src-tauri/src/docs_mcp.rs`.

- [ ] Test: the `memory_record` and `memory_document` descriptions given to a private caller say the records stay
  sealed unless the person promotes one by hand, and never "when the session ends"; a shared caller keeps today's
  words.

### Task 5: Ledger write-ahead logs stay small (finding 6)

**Files:** `src-tauri/src/memory_store.rs`.

- [ ] Test `the_write_ahead_log_stays_small`: 3,000 appends leave `ledger.db-wal` under `WAL_MAX_BYTES` (1 MiB);
  reopening a ledger whose log is large truncates it.
- [ ] `PRAGMA wal_autocheckpoint = 200`, `PRAGMA journal_size_limit = 262144`; `wal_checkpoint(TRUNCATE)` at open
  and when the ledger is dropped.

### Task 6: Generated pages in the data folder are 0600 and 0700 (finding 7)

**Files:** `src-tauri/src/memory_render.rs`.

- [ ] Test (unix): after `render_at` into a scope's own vault, every file under it is 0600 and every folder 0700. An
  attached vault outside the data folder keeps the modes the system gives.

### Task 7: One stop, one `session.ended` (finding 8)

**Files:** `src-tauri/src/memory.rs`.

- [ ] Test: `session_stopped` then a keyed `sessionend` hook write one `session.ended`; a `sessionstart` (or any
  activity) after it lets the next end be written.

### Task 8: "Not now" is the default of the start question (not in the report)

**Files:** `src/cloudConsent.ts`, `src/cloudConsent.test.ts`, `src/components/CloudConsentDialog.tsx`.

- [ ] Test `yesCounts(openedAt, now, fromKeyboard)`: a keyboard yes inside `YES_GUARD_MS` (1000) is ignored; a
  pointer yes and a later keyboard yes count.
- [ ] `autoFocus` on "Not now"; "Start anyway" calls `yesCounts` with `e.detail === 0` as `fromKeyboard`.

### Task 9: A wrong hook key is refused (report finding 9, ruling)

**Files:** `src-tauri/src/hooks.rs`, `src-tauri/src/url_key.rs`.

- [ ] Test: `hook_post_admitted` refuses a post that carries a well-formed key (64 hex) that is not the session's,
  before the session has shown its key; a missing key, an empty one, or an unexpanded `%CONDUIT_HOOK_KEY%` /
  `$CONDUIT_HOOK_KEY` is still "no key".
- [ ] `url_key::looks_like_key(s) -> bool`.

### Task 10: A debug build hands its sessions its own plugins (report finding 10, ruling)

**Files:** `src-tauri/src/continuity.rs`.

- [ ] Test `pick_plugin_dir(debug, dev, resolved)`: a debug build takes the source tree when it has the plugin, a
  release build takes the resource folder, each falls back to the other.

### Task 11: The owner's answers

**Files:** `src/memoryAgents.ts` (+ test), `CHANGELOG.md`, `CLAUDE.md`, the run file.

- [ ] Test: `memoryReachSentence()` says memory and privacy for agents other than Claude are experimental.
- [ ] Changelog bullets for every user-visible fix and the experimental label; the run file's answers (a to f),
  Needs-the-owner rows, the re-test list and the two rulings.

### Closing checks

The six pre-PR checks; a fresh review on `fable`; one fix pass; "As built".

## As built

Branch `fix/memory-acceptance`, cut from `feat/memory-every-agent` (`e132025`). Built 2026-12-20.

**Commits.** Plan `530faa1`. Tasks: `8a7e190` scrollback, `12380a3` hook key, `02d86da` corrections, `f1470d3`
memory_record words, `c0633fd` WAL, `e400e49` page modes, `93a8ae2` one end, `12899dd` start question, `18b250d`
wrong key, `6ef0bab` debug plugins, `3dfcd48` experimental label and changelog, `1c3280c` run file, `4b5bff0` lint.
Fix pass after the final review: `4099f5a`, `760a5b9`, `4e590fe`, `9f150a6`, `73a3145`, `339b4d9`, `2d71cab`.

**Checks after the fix pass:** `cargo fmt --check` 0; `cargo clippy -- -D warnings` 0; `cargo test` 0 (lib 2,246
passed, 3 ignored; every integration suite ok); `pnpm exec tsc --noEmit` 0; `pnpm test --maxWorkers=4` 0 (2,434
passed); `pnpm build` 0.

**Final review** (fresh reviewer, Fable): no Critical, seven Important. Fixed, each with a test that failed first:
1. Root chats could still read `scrollback/`: the whole folder is now denied to every Claude session and every root
   chat, and `memory/private` to every chat (`every_chat_is_denied_terminal_snapshots_and_sealed_memory`).
3. Words typed after a decision's evidence link were dropped (`person_text_strips_page_syntax`).
4. A heading-only edit on a decision's own page left both in force
   (`a_correction_on_a_decisions_own_page_replaces_it`).
5. Logs were bounded but never cut back, since ledgers stay open for the app's life: TRUNCATE at a session's end and
   on every quit path (`open_ledgers_are_cut_back_on_request_and_at_a_session_end`).
6. Pages an older build wrote kept 0664 (`pages_in_the_data_folder_are_0600_in_0700_folders`).
7. The end dedupe dropped real ends for Antigravity: cleared at spawn (`one_stop_writes_one_session_end`).

Not fixed, ruled:
- Important 2: every hook post still passes the key to `curl` in its address, so it is in that `curl`'s arguments
  for the moment of the post. Closing it changes every relay on three platforms (a header from a 0600 file), or needs
  curl 8.3. Docs and changelog say exactly what was fixed; the run file asks the owner. Cost if wrong: another local
  account polling the process list during a post can read a session's key and write keyed rows for it.

**Rulings.**
- No builder check for a fix list: the findings name each change. Cost if wrong: a misread fix, which the review would
  catch.
- Companion shells keep no hook key. Their `CONDUIT_SESSION_ID` is the shell id, which the hook gate does not know,
  so `conduit report` typed in a companion shell never reached its session, before this change or after it. Cost if
  wrong: a report typed in a shell stays unseen, as before.
- Changed decision lines pair with new "In force" lines in page order. A removed line with no partner is withdrawn,
  and an extra new line is a new ruling. Cost if wrong: a reorder plus rewrite in one edit may pair a ruling with the
  wrong decision. Both stay visible on the page and can be corrected.
- Old rulings ("Correction to …" bodies) are not rewritten; their titles are cleaned. Cost if wrong: they still close
  nothing; a person can withdraw them.
- The end dedupe is in memory: cleared by new work or by Conduit starting the session. Cost if wrong: after an app
  restart, a late end hook can still write a second line.
- Report finding 9 (wrong key) and finding 10 (debug plugins): both defects, both fixed. See the run file.

**Deferred minors** (from the review):
- A pair with no real change (a formatter turning `- ` into `* `) becomes a human ruling "X replaced by X".
- Accepting a page that was emptied or scribbled over withdraws every decision. The accept screen does not count
  them.
- A correction with no kept `before` text turns every In force line into its own ruling.
- `first_line` now applies `person_text` to commit subjects and document names. A decision with a first line over 120
  characters gets a new page name.
- `<id>.bin.tmp` is not swept. The folder deny now covers it.
- Snapshot saves fsync under the session lock (`write_private` calls `sync_all`). Unmeasured.
- A stray Enter or Space answers "Not now" at once, so the question can vanish unread.
- A second queued question mounts while busy, so its autofocus lands on a disabled button.
- A stale key left in an old tmux server, plus a failed env-file write, gets that session's posts refused.
- The TRUNCATE at open runs under the ledgers-map lock with a 5 s busy timeout.
- There is no test for two edits in one correction, or for an edit plus a delete.

**Not verified.**
- Everything that needs the window: the start dialog's focus, and the re-test rows P2, W10, R3, R7, P7, P8, P11 and
  W4. These are the tester's.
- The Windows and macOS arms. Not compiled here: `cmd.env`'s hook key outside tmux, `tighten`'s
  `cfg(not(unix))` arm, and `scrollback::save_in` on Windows.

**Dependencies:** none added.
