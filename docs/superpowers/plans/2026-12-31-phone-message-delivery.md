# Phone message delivery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A message sent from the phone is never lost, never delivered twice by Conduit, and shows how far it got.

**Architecture:** The phone writes every message to an outbox before it clears the box. The computer writes it to an inbox before it says "on your computer", and one worker thread hands it to the agent: typed when a process is ready, through the window's own `sendToSession` when the session has to be started. A message carries an id made by the phone; the same id is answered with its state and does nothing else.

**Tech Stack:** Rust (Tauri 2, tungstenite bridge), React 19 + TypeScript (desktop), Expo SDK 56 / React Native (phone), vitest, jest, cargo test.

**Spec:** `docs/superpowers/specs/2026-12-31-phone-message-delivery-design.md`

## Global Constraints

- The bridge protocol is frozen: ADD frames and fields, never edit. New entries in `bridge_protocol_released.json` are filled with `CONDUIT_BLESS_BRIDGE_PROTOCOL=1 cargo test bridge_protocol`.
- The inbox is its own file, 0600, never `state.json`. An unparseable file is set aside as `.bak.<secs>-<8 hex>`; one that cannot be read refuses every write.
- No message text in any log on either side. `ClientMsg::Message` prints its text as `<redacted>`.
- A private session (`silo || local_only`) is refused before anything is stored.
- Machine text goes through the input gate (`PtyManager::write_machine` and its wait), never plain `write`.
- Only `ensureSpawned` calls `pty_spawn`; the worker never starts a process itself.
- Ids are kept 30 days. At most 50 waiting messages per computer. Files: 6 per message, 10 MB each.
- Phone copy says "your computer". No new dependency. Android icons through `androidSymbols.ts`.
- Changelog bullets under `## Unreleased`; no version bump.
- Commits as Usman, conventional format, no AI attribution. Nothing is pushed.

## Review Focus

- **Two identical messages ("yes", "yes").** Both arrive, and one record in the chat settles one bubble, not both. (Task 3, Task 7)
- **The phone's clock is wrong by hours.** Order and matching use the computer's times and the phone's own sequence number, never a comparison of the two clocks. (Task 6, Task 7)
- **The agent exits between the paste and the Enter.** The Enter is not sent: at a shell prompt it would run the text. (Task 4)
- **The computer is upgraded, or downgraded, with messages waiting.** An older computer gets nothing by itself; the messages stay readable. (Task 7)
- **The phone's storage is full.** The box keeps the text and says so. (Task 6)

## Files

| File | Responsibility |
|---|---|
| `src-tauri/src/phone_inbox.rs` (new) | The inbox: entries, states, order, the file. No PTY, no app handle. |
| `src-tauri/src/phone_delivery.rs` (new) | `decide` (pure), `found` (pure), the worker thread. |
| `src-tauri/src/bridge.rs`, `bridge_protocol_released.json` | Frames in and out; what each phone is viewing. |
| `src-tauri/src/transcript.rs` | Queued messages become user bubbles. |
| `src-tauri/src/fleet.rs` | `FleetStatus.ended`. |
| `src/phoneDeliver.ts` (new) + `App.tsx` | The window's half: start a session with a message. |
| `mobile/src/logic/outbox.ts` (new) | Rules: states, order, what to send next, merging with the feed. Pure. |
| `mobile/src/logic/outboxStore.ts`, `mobile/src/data/outboxFs.ts` (new) | One JSON file per message, copies of its files, drafts. |
| `mobile/src/bridge/OutboxProvider.tsx` (new) | Joins the outbox to the connection. |
| `mobile/src/components/MessageState.tsx`, `ApprovalBar.tsx` (new) | The icon, the words, the buttons; the bar. |
| `mobile/src/screens/SelectTextScreen.tsx` (new) | One message, selectable. |

---

### Task 1: Queued messages are shown

**Files:** Modify `src-tauri/src/transcript.rs`; tests beside it.

**Interfaces:** Produces: `parse_line` answers a `bubble` (`role: "user"`) for a queued message a person wrote.

A message sent to a busy Claude is recorded as `{"type":"attachment","attachment":{"type":"queued_command","commandMode":"prompt","prompt":<string or content blocks>,"origin":{"kind":"human"}}}`. Today it is dropped, which is the "it sent but I don't see it" case.

- [ ] Tests: `a_queued_message_from_a_person_is_a_user_bubble` (string prompt, and an array prompt with a text block); `a_queued_message_from_an_agent_or_a_task_is_not_a_user_bubble` (origin `peer`, `task-notification`, and `commandMode: "task-notification"` with no origin).
- [ ] Red, implement, green: `cargo test --manifest-path src-tauri/Cargo.toml transcript`. The bubble's time is the record's `timestamp`. A missing origin with `commandMode: "prompt"` counts as a person.
- [ ] Commit `fix(transcript): show messages sent while the agent was busy`.

### Task 2: The inbox

**Files:** Create `src-tauri/src/phone_inbox.rs`; modify `lib.rs` (module, managed state).

**Interfaces:** Produces:

```rust
pub enum Target { Session { id: String }, New { project_id: String, agent: String, name: String, account: String }, Chat { id: String } }
pub enum State { Saved, Held(Hold), Typing, Typed, With, Unsure { can_enter: bool }, Failed(String), Withdrawn }
pub enum Hold { Asking, Typing, Loading, Consent, Turn, Limit, NoWindow, Behind }
pub struct Entry { pub id: String, pub device: String, pub target: Target, pub text: Option<String>, pub state: State,
                   pub received_at: u64, pub typed_at: Option<u64>, pub session_id: Option<String> }
impl Inbox {
  pub fn load(path: PathBuf) -> Self;
  pub fn accept(&self, device: &str, id: &str, target: Target, text: &str, now: u64) -> io::Result<(Entry, bool)>; // true = new
  pub fn set(&self, device: &str, id: &str, state: State, now: u64) -> io::Result<()>;
  pub fn made_session(&self, device: &str, id: &str, session_id: &str) -> io::Result<()>;
  pub fn heads(&self) -> Vec<Entry>;            // the next entry to work on for each target
  pub fn of(&self, device: &str, ids: &[String]) -> Vec<Entry>;
  pub fn generation(&self) -> u64;              // moves on every change
  pub fn prune(&self, now: u64) -> io::Result<()>;
}
```

File: `<dataDir>/phone-inbox.json`, written with `machines::write_private(.., 0o600)`.

- [ ] Tests: `the_same_id_twice_is_one_entry` (and again after `load` from the file); `another_phone_may_use_the_same_id`; `text_is_dropped_once_settled` (With, Failed, Withdrawn: the file does not contain it); `ids_are_kept_thirty_days`; `heads_gives_the_oldest_unsettled_of_each_target`; `an_unsure_message_holds_later_ones_and_a_failed_or_typed_one_does_not`; `an_unreadable_file_refuses_writes`; `an_unparseable_file_is_set_aside`; `a_failed_write_changes_nothing_in_memory`; unix: `the_file_is_0600`.
- [ ] Red, implement, green. `Typed` settles order but keeps its text until With, Unsure or 30 days.
- [ ] Commit `feat(bridge): an inbox for messages from the phone`.

### Task 3: Deciding, and finding the message in the record

**Files:** Create `src-tauri/src/phone_delivery.rs` (pure half); modify `fleet.rs`.

**Interfaces:** Produces:

```rust
pub struct Facts { pub exists: bool, pub private: bool, pub process: bool, pub loading: bool, pub loading_for: Duration,
                   pub status: Option<String>, pub ended: bool, pub consent: bool, pub person_typing: bool, pub window: bool }
pub enum Step { Type, Start, Restart, Hold(Hold), Fail(&'static str) }
pub fn decide(f: &Facts) -> Step;
pub fn submit_delay(text: &str) -> Duration;                       // the phone's submitDelayMs, same cases
pub fn found(items: &[serde_json::Value], text: &str, typed_at: u64, taken: &HashSet<String>) -> Option<String>; // the record's id
```

`FleetStatus.ended: bool` is set by `sessionend` and cleared by `sessionstart`, `prompt` and `pretool`.

- [ ] Tests, one per row of the spec's "Handing over" table: `a_ready_or_working_agent_is_typed_into`; `a_stopped_session_is_started_with_the_message`; `a_loading_agent_holds` and `sixty_seconds_of_loading_fails`; `an_exited_agent_is_restarted_never_typed_into`; `a_question_holds`; `a_person_typing_holds`; `consent_holds`; `no_window_holds_a_start_but_not_a_typing`; `private_and_missing_fail`. For `found`: `one_record_settles_one_of_two_identical_messages`; `an_older_identical_message_is_not_the_evidence`; `line_endings_and_outer_spaces_do_not_matter`.
- [ ] Red, implement, green. Order of checks in `decide`: missing, private, consent, no process, ended, loading, question, person typing, type. "Loading" is a process this run started cold that has not reported yet; one kept in tmux is ready, and an agent with no start hook counts as ready after 10 s.
- [ ] Commit `feat(bridge): decide how a phone message reaches its agent`.

### Task 4: Frames and the worker

**Files:** Modify `bridge.rs`, `bridge_protocol_released.json`, `phone_delivery.rs`, `lib.rs`; create `src/phoneDeliver.ts`, `src/phoneDeliver.test.ts`; modify `App.tsx`.

**Interfaces:** Produces the wire:

```
hello                + "messages": 1
-> message           { id, text, sessionId? | chatId? | projectId?, agent?, name?, account? }
-> messagesknown     { ids: [..] }
-> messageact        { id, act: "withdraw" | "enter" | "again" | "fine" }
<- messageStates     { items: [{ id, state, reason?, sessionId?, typedAt?, canWithdraw }] }
```

`state` (the inbox's `Saved` is `computer` on the wire) is one of `computer | held | typing | typed | with | unsure | failed | withdrawn | unknown`. The window hears `phone-deliver { id, projectId, sessionId, text, restart }` and answers `phone_delivered(id, ok, message)`.

- [ ] Tests (bridge, over a real socket as the existing ones do): `a_message_is_on_disk_before_it_is_acknowledged`; `the_same_frame_twice_is_typed_once`; `a_private_session_is_refused_and_nothing_is_stored`; `a_message_over_256_kib_is_refused`; `an_unknown_id_is_unknown`; `withdraw_is_refused_once_typing_began`; `the_message_debug_text_is_redacted`.
- [ ] Tests (worker, with `insert_test_session` running `cat`): `text_and_enter_arrive_as_one_message_on_several_lines`; `nothing_is_typed_while_a_question_is_up`; `an_agent_that_exits_before_the_enter_gets_no_enter` (the message ends Unsure with `can_enter: false`); `a_message_left_typing_by_a_crash_is_looked_for_then_unsure_never_retyped`; `the_eleventh_new_session_of_the_hour_is_held`; `a_general_chat_message_waits_for_the_turn_to_end`; `a_slash_command_or_an_agent_the_phone_cannot_read_ends_at_typed_never_unsure`.
- [ ] Tests (`phoneDeliver.test.ts`): `restart_stops_first_then_sends`; `the_answer_carries_the_reason_a_start_failed`; `delivering_leaves_the_route_and_the_selected_tab_alone`.
- [ ] Red, implement, green. One thread, woken by `accept` and by `FleetState`'s change counter, looking at least every second while anything is unsettled and not at all otherwise. State `Typing` is on disk BEFORE the first byte is written. Unsure is 30 s after typing with the agent not working. The main window handles `phone-deliver` through `sendToSession`; no answer in 30 s is Failed.
- [ ] Bless the protocol file, then run the whole suite: `cargo test`, `pnpm test`.
- [ ] Commit `feat(bridge): deliver phone messages from the computer's side`.

### Task 5: An open chat counts as in use, and opening one only reads it

**Files:** Modify `bridge.rs`, `src/sessionLifecycle.ts`, `src/hooks/useAutoStopIdle.ts`; the phone's `BridgeClient.ts`, `protocol.ts`, `ChatScreen.tsx`.

**Interfaces:** `-> viewing { sessionId: string | null }`; command `phone_viewing() -> Vec<String>`; `attach` gains optional `read: true`.

- [ ] Tests: Rust `a_chat_open_on_a_phone_is_viewed_until_it_leaves_or_disconnects`, `an_older_phone_counts_its_last_attached_chat`, `attach_with_read_starts_nothing_and_sends_the_history`, `attach_without_read_wakes_as_before`; vitest `a_session_open_on_a_phone_is_not_stopped`.
- [ ] Red, implement, green. The watcher's socket never attaches, so it never counts. With `read` the transcript is tailed without a PTY subscription, and the subscription is taken when a process appears.
- [ ] Commit `fix(bridge): reading a chat on the phone neither starts nor loses it`.

### Task 6: The phone's outbox and drafts

**Files:** Create `mobile/src/logic/outbox.ts`, `outboxStore.ts`, `mobile/src/data/outboxFs.ts`, and tests for the first two.

**Interfaces:** Produces:

```ts
type OutTarget = { t: "session"; id: string } | { t: "chat"; id: string } | { t: "new"; projectId: string; agent: string; name: string; account: string };
type OutState = "waiting" | "files" | "computer" | "held" | "typing" | "typed" | "with" | "unsure" | "failed" | "unconfirmed";
type OutFile = { name: string; kind: "image" | "file"; file: string; path?: string };   // path = where the computer put it
type OutMsg = { v: 1; id: string; seq: number; target: OutTarget; text: string; files: OutFile[]; state: OutState; reason?: string; sentAt: number; typedAt?: number; sessionId?: string };
nextToSend(all: OutMsg[]): OutMsg[];                       // at most one per target
applyStates(all: OutMsg[], items: WireMessageState[]): OutMsg[];
mergeOutbox(feed: ChatItem[], mine: OutMsg[]): { feed: ChatItem[]; settled: string[] };
class OutboxStore { load(mac); add(mac, draft): Promise<{ ok: true; msg } | { ok: false; error }>; patch(mac, msg); remove(mac, id); draft(mac, key); setDraft(mac, key, text); waiting(mac): number; drop(mac) }
```

Storage: the document folder, `conduit-outbox/<computer>/<id>.json` (written to `.tmp`, then moved), files under `<id>/`, drafts in `drafts.json`.

- [ ] Tests: `the_box_is_cleared_only_after_the_write` (a failing file system answers `ok: false` and keeps nothing); `five_messages_to_two_chats_keep_their_order`; `a_held_or_unsure_message_keeps_later_ones_behind_it`; `a_failed_or_typed_one_does_not`; `order_is_by_seq_not_by_the_clock`; `the_fifty_first_is_refused`; `two_identical_messages_settle_one_by_one`; `turning_off_saved_chats_leaves_the_outbox`; `a_half_written_file_is_skipped_and_named`; `a_private_sessions_draft_is_never_written`; `a_draft_survives_a_restart`.
- [ ] Red, implement, green: `npx jest outbox`.
- [ ] Commit `feat(mobile): keep every message on the phone until it is delivered`.

### Task 7: Sending, and coming back online

**Files:** Create `mobile/src/bridge/OutboxProvider.tsx`; modify `LiveProvider.tsx`, `protocol.ts`, `BridgeClient.ts`, and `forget` in `ConnectScreen.tsx`. Pure steps live in `outbox.ts`.

**Interfaces:** Consumes Tasks 4 and 6. Produces `useOutbox(): { send(target, text, files): Promise<boolean>; act(id, act); messagesFor(key): OutMsg[]; waiting: number }` and `syncPlan(all, supports): { ask: string[]; send: OutMsg[] }`.

- [ ] Tests: `on_reconnect_it_asks_before_it_sends`; `only_ids_the_computer_does_not_know_are_sent`; `a_week_old_message_is_still_sent`; `a_file_already_uploaded_is_not_sent_again`; `an_older_computer_gets_one_send_and_no_retry` (state `unconfirmed`, until the chat shows it); `an_older_computer_gets_nothing_that_was_waiting`; `forgetting_a_computer_says_how_many_are_waiting`; `revoked_messages_stay_readable`.
- [ ] Red, implement, green. An expired upload path (7 days) is uploaded again. The legacy `input` path stays for older computers and for the quick actions.
- [ ] Commit `feat(mobile): send waiting messages when the computer is back`.

### Task 8: What he sees in the chat

**Files:** Create `mobile/src/components/MessageState.tsx`; modify `ChatBubble.tsx`, `ChatScreen.tsx`, `Composer.tsx`, `ChatsScreen.tsx`, `androidSymbols.ts`; words in `outbox.ts`.

**Interfaces:** `stateLine(m: OutMsg, online: boolean, forMs: number): { icon: AppSymbol; words: string | null; actions: ("enter" | "again" | "fine" | "edit" | "delete" | "copy")[] }`; `Composer` takes `draft` and `onDraft` in place of its own state.

- [ ] Tests: every state has a different icon; words appear only after 2 s, except `failed`, `unsure` and `unconfirmed`, which always show them; `edit` and `delete` are offered only for `waiting`, `computer` and `held`; `enter` only when the computer says it can; a busy agent reads "Waiting for the agent's next step"; an upload reads "Sending 2 of 3 files"; a chat with waiting messages is marked in the list, and the offline line gives the total; no ticks once the agent has replied.
- [ ] Red, implement, green. Drafts are kept per chat, for the new-session form and for each general chat. Send and "+" work offline with "Will send when connected"; the bubble is drawn in the same frame as the press.
- [ ] Commit `feat(mobile): show how far each message got`.

### Task 9: New sessions and the general chat

**Files:** Modify `NewChatScreen.tsx`, `GeneralChatScreen.tsx`, `LiveProvider.tsx` (the spawn wait).

- [ ] Tests: `a_new_session_written_offline_waits_and_then_opens_its_chat`; `a_repeat_opens_the_session_already_made`; `a_general_chat_keeps_its_order_across_a_running_turn`.
- [ ] Red, implement, green. The new session is listed under its project as "Waiting to start" until the computer names it.
- [ ] On Android, leaving the app with messages waiting posts one silent notification, "2 messages waiting to send" (`bg-watch`, channel `alert_status`), removed on return.
- [ ] Commit `feat(mobile): start sessions and write to the general chat offline`.

### Task 10: Copying part of a message

**Files:** Create `mobile/src/screens/SelectTextScreen.tsx`; modify `ChatBubble.tsx`, the navigator, `docHtml.ts` if selection is off there.

- [ ] A long press opens **Copy** and **Select text**. The page draws the message through the existing `DocView`, where the system's selection crosses paragraphs, lists, tables and code.
- [ ] Tests: the menu's two entries for both sides' bubbles; the page's document has selection on and no network (`docHtml.test.ts`).
- [ ] Commit `feat(mobile): select part of a message`.

### Task 11: The approval bar

**Files:** Create `mobile/src/components/ApprovalBar.tsx`, `mobile/src/logic/approvalBar.ts` and its test; modify `ChatScreen.tsx`, `PendingCards.tsx:337, 432` (38 to 48).

**Interfaces:** `approvalBar(live: PendingCard[], visibleKeys: ReadonlySet<string>): { text: string; key: string } | null`.

- [ ] Tests: `an_approval_off_screen_shows_the_bar` ("Approval needed · Bash"); `a_question_off_screen_says_so`; `on_screen_shows_nothing`; `the_oldest_is_named_and_the_rest_counted`.
- [ ] Red, implement, green. Tapping scrolls to the card. The bar never answers anything.
- [ ] Commit `feat(mobile): a bar for an approval you cannot see`.

### Task 12: Prove it end to end

**Files:** Create `mobile/scripts/delivery-check.mjs` (a phone that cuts its link on purpose); modify `CHANGELOG.md`, `mobile/README.md`, `CLAUDE.md`.

- [ ] Against a dev build (`CONDUIT_DATA_DIR_NAME=ConduitTauri-dev CONDUIT_BRIDGE_TRUST_LOOPBACK=1`) with a stand-in agent that writes down what it receives: cut the link before the frame, after the frame and before the reply, in the middle of a file, and before the Enter; restart Conduit between two sends of one id; kill it while a message is `typing`. Pass bar: every message arrives exactly once, or ends Unsure in the kill case.
- [ ] `grep` both sides' logs, the inbox and the outbox for the test messages' text after they settle: no match.
- [ ] Changelog, README, a "Where phone messages live" section in `CLAUDE.md`. Full checks: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`, `pnpm test`, `pnpm build`, `npx jest`, `npx tsc --noEmit`.
- [ ] **By hand, on the owner's phone:** a ten-minute message; Tailscale off and on; the app closed and reopened; copying half a paragraph.

## Order

Tasks 1, 10 and 11 stand alone and help by themselves, so they come first. Then 2 to 5 on the computer, then 6 to 9 on the phone, then 12. Tasks 2 to 5 also help phones that are not updated: their open chat is no longer stopped, and queued messages appear.
