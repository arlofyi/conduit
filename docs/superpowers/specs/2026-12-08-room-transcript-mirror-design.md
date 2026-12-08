# Rooms keep their own copy of the conversation

Date: 2026-12-08. Status: approach approved by the founder (rooms only, restorable mirror).

## Intent

A room (root chat) is listed by Conduit (`state.json`) but its words live only in Claude's
transcript store, `<config>/projects/<slug>/<chat-id>.jsonl`. Claude Code deletes
transcripts after 30 days by default, and any `claude` run on that config dir can do the
sweep. A room older than that then opens as if it were new, and its next message starts a
fresh conversation: the room has lost both its history and its memory, with no sign that
anything happened. Found on 2026-12-08 on two rooms created 2026-08-31.

## Goals

1. A room's history is still shown after Claude has deleted its transcript.
2. The next message in such a room continues the same conversation (`--resume` works).
3. Rooms that already exist are protected without the user doing anything.

## Non-goals

- Project sessions. Same hazard, larger problem (54 MB transcripts, account moves, `/clear`
  forks); its own design once this pattern has proved itself.
- Antigravity rooms. Their history is agy's own database, not a JSONL.
- Changing Claude's `cleanupPeriodDays`. That is the user's settings file.

## Anti-goals

- **A mirror must never become a way round the privacy rules.** A room may have read a
  private session (`peeked_private`); its words must not become readable by another room's
  file tools, or by a phone, because they now also sit in a second place.
- A mirror must never replace a longer copy with a shorter one, and a restore must never
  overwrite a file Claude has.
- Nothing here goes in `state.json` (it must stay small and parseable: the orphan sweep).

## Approaches

1. **Restorable mirror (picked).** Conduit copies the transcript after each turn and puts
   it back before a turn when Claude's is gone.
2. Display-only archive. Rejected: history shows but the room still restarts from nothing.
3. Raise `cleanupPeriodDays`. Rejected: not Conduit's file, and not a guarantee.

## Design

New module `src-tauri/src/room_transcripts.rs`. Every function takes the mirror directory
as a parameter so tests run in a temp dir.

- **Where.** `<dataDir>/room-transcripts/<chat-id>.jsonl`, created 0600. Deliberately NOT
  under `<dataDir>/rootchat/`: that folder rides every room's `--add-dir`. The mirror
  directory is also added to every room turn's denied paths, because a room's Read/Glob/
  Grep have no path limit and an allow list cannot narrow them.
- **The chat id is checked** (ASCII letters, digits, `-`; not empty) before it is joined
  onto a path. Anything else has no mirror.
- **Save** (`save`): after a Claude turn's child has exited, and once at startup for every
  room (`backfill`). Copies Claude's transcript to a temp file in the mirror directory and
  renames it over the mirror. Skipped when the source is not LONGER than the mirror: a
  transcript only grows, so a shorter source is a conversation that started over, and the
  mirror is then the only copy of the old one.
- **Restore** (`restore`): in `send_turn`, before `resume` is decided, for a Claude room
  whose transcript is nowhere under its projects dir and whose mirror exists. Copies the
  mirror to `<projects>/<claude_slug(cwd)>/<chat-id>.jsonl` with create-new (never over an
  existing file). `cwd` is the directory the turn runs in, which is the slug Claude looks
  under for `--resume`.
- **Read** (`history_items`): Claude's transcript when it exists, else the mirror. The
  privacy checks sit in the callers and are unchanged.
- **Delete**: `remove_root_chat` deletes the room's mirror with its scratch folder.
- **Log**: a restore and a failed save are logged through `diag` with the chat id only.
  Never any text from the conversation.

Every failure degrades to today's behaviour (no mirror, empty history, fresh start); none
may fail a turn.

## Tests

Mirror path refuses a bad id; save copies; save does not shrink a mirror; save replaces a
shorter mirror; restore writes under the cwd's slug; restore does nothing when Claude's
transcript exists anywhere under projects; restore never overwrites; restore with no
mirror is false; remove deletes; history falls back to the mirror.
