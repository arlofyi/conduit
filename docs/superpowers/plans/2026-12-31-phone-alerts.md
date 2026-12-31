# Phone Alerts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The phone sounds and vibrates when an agent needs the person, fails or is completely done, and says why when it would stay quiet.

**Architecture:** The computer decides when a turn has really ended (`turn_end.rs`) and sends it as one new optional field on each session in the `projects` frame. The phone's rules (`banner.ts`, `watch.ts` and their Kotlin port `WatchRules.kt`) use that field when present and keep the old timing when it is absent. Android channels move to one file with new ids, sound and vibration.

**Tech Stack:** Rust (Tauri backend), TypeScript (Expo SDK 56, React Native 0.85), Kotlin (`modules/bg-watch`).

**Spec:** `docs/superpowers/specs/2026-12-31-phone-alerts-design.md`

## Global Constraints

- The bridge protocol only gains fields; `protocolVersion` stays 1.
- `WatchRules.kt` is a line-for-line port of `watch.ts` + `banner.ts`: every rule change lands on both sides with mirrored tests (jest and JUnit).
- Private sessions (`silo || local_only`) never send text, and never "background".
- Copy says "your computer", never "your Mac".
- No new dependency on either side. No version bump. Changelog bullets under `## Unreleased`.
- Commits carry no AI attribution.

## Review Focus

- A dev server left running: the finish must still be announced (Task 1, `a_turn_with_something_running_is_announced_after_two_minutes`).
- An older computer without the field: finishes still announced by time (Task 2, `without_the_computers_word_the_phone_times_it`).
- An agent that wakes itself up again (a CI watch ends): the second finish alerts again (Task 2, `a_second_piece_of_work_is_announced_again`).
- A phone already set up with "finished" saved as off: it is on after the update, and stays off if switched off later (Task 4).
- Phone on silent: the in-app banner must not vibrate (Task 5, `silent_never_buzzes`).

---

### Task 1: The computer decides when a turn has ended

**Files:** Create `src-tauri/src/turn_end.rs`; modify `src-tauri/src/lib.rs` (`busy_sessions`, module list), `src-tauri/src/bridge.rs` (controller field, thread in `start`, loop step 2d), `src-tauri/src/bridge_view.rs` (`projects_view`).

**Produces:**
```rust
pub const SETTLE_MS: u64 = 20_000;
pub const BACKGROUND_MS: u64 = 120_000;
pub enum Ended { Done, Background }            // wire(): "done" | "background"
pub struct Turn { pub id: String, pub status: String, pub updated_at: u64, pub held: bool }
impl TurnEnds {
  pub fn pass(&self, turns: &[Turn], now: u64, busy: impl FnOnce(&[String]) -> Vec<String>);
  pub fn of(&self, id: &str, updated_at: u64) -> Option<Ended>;
  pub fn generation(&self) -> u64;             // moves only when an answer changed
  pub fn touch(&self, now: u64); pub fn wanted(&self, now: u64) -> bool; // a phone is listening
}
pub(crate) fn busy_among(ids: Vec<String>, ..) -> Vec<String>  // lib.rs, body of busy_sessions
```
Frame: each session gains `"ended": null | "done" | "background"`.

- [x] Tests in `turn_end.rs`: `a_quiet_turn_is_done_after_twenty_seconds`, `running_or_asking_is_never_ended`, `a_turn_with_something_running_is_announced_after_two_minutes`, `a_new_turn_forgets_the_old_answer`, `busy_is_asked_only_about_undecided_quiet_turns`, `the_generation_moves_only_when_an_answer_changes`, `a_session_that_is_gone_is_forgotten`. In `bridge_view.rs`: `ended` in the key list, `ended_is_sent_and_a_private_session_never_says_background`.
- [x] Run them red, implement, run green: `cargo test --manifest-path src-tauri/Cargo.toml turn_end bridge_view`.
- [x] Wire: a 5 s thread that does nothing unless `wanted`; the socket loop calls `touch` and sets `want_projects` when `generation` moved.
- [ ] Commit `feat(bridge): tell the phone when a turn has really ended`.

### Task 2: The phone's rules follow it (TypeScript and Kotlin)

**Files:** Modify `mobile/src/bridge/protocol.ts`, `mobile/src/bridge/live.ts`, `mobile/src/logic/banner.ts`, `mobile/src/logic/watch.ts`, `WatchRules.kt`; tests `banner.test.ts`, `watch.test.ts`, `WatchRulesTest.kt`.

**Produces:** `Signal.ended?: "done" | "background" | null` (absent: older computer); `WatchSession.ended`, `WatchSession.last: string | null` (the agent's own last words); `WatchChannel` gains `"failed"`; `WatchNotification.quiet: boolean`; `finishedText(ended, last)`; `statusLine(s: WatchState): string`.

- [x] Mirrored tests: `the_computers_word_ends_the_wait`, `no_wake_is_needed_while_the_computer_decides`, `without_the_computers_word_the_phone_times_it`, `a_second_piece_of_work_is_announced_again`, `a_finish_says_what_the_agent_said`, `a_finish_with_something_still_running_says_so`, `an_item_the_app_had_shown_is_posted_quietly`, `a_failure_has_its_own_channel`, `the_status_line_says_what_is_going_on`.
- [x] Red, implement both sides, green: `npx jest src/logic` and the `kotlin-rules` job's commands.
- [ ] Commit `feat(mobile): finished alerts follow the computer and say what was said`.

### Task 3: Alerts that sound and vibrate

**Files:** Create `.../bgwatch/AlertChannels.kt`; modify `BgWatchService.kt`, `BgWatchModule.kt`, `AndroidManifest.xml` (VIBRATE), `modules/bg-watch/index.ts`.

**Produces:** channels `alert_needs_you`, `alert_failed`, `alert_finished`, `alert_status` (old `agent_needs_you`, `agent_finished`, `agent_finished_alert`, `agent_status` deleted); module functions `alertHealth()`, `testAlert(): boolean`, `openAlertSettings(channel: string): boolean`.

- [x] Implement; the ongoing notification shows `statusLine` and is re-posted only when its text changes.
- [x] Verify on an Android emulator: before the change `dumpsys notification` shows `mVibrationEnabled=false`; after it, true for the three alert channels, and a test alert is recorded as having buzzed and beeped.
- [ ] Commit `fix(mobile): alerts sound and vibrate`.

### Task 4: Finished is on

**Files:** Modify `mobile/src/data/prefs.ts`, `prefs.test.ts`.

**Produces:** `Prefs.alertsVersion: number` (2), `DEFAULT_PREFS.notifyFinished === true`.

- [x] Tests: `a_phone_set_up_before_gets_finished_once`, `switching_it_off_afterwards_is_kept`, the default. Red, implement, green. Commit with Task 5.

### Task 5: Settings and in-app buzz

**Files:** Create `mobile/src/logic/alertHealth.ts` + test; modify `SettingsScreen.tsx`, `Banner.tsx`, `BgWatchProvider.tsx`.

**Produces:** `alertProblem(h: AlertHealth | null): { title; subtitle; channel: string | null } | null`, `buzzFor(kind: BannerKind, ringer): number[] | null`.

- [x] Tests: `silent_mode_is_named_first`, `do_not_disturb_is_named`, `a_channel_that_is_off_or_muted_is_named_with_its_page`, `nothing_wrong_is_null`, `silent_never_buzzes`, `a_question_buzzes_twice_a_finish_once`.
- [x] Red, implement, green, `npx tsc --noEmit`.
- [x] Changelog bullets, `mobile/README.md` and the "background notifications" section of `CLAUDE.md`.
- [ ] Commit `feat(mobile): a test alert, and a line that says why the phone is quiet`.

### Task 6: Whole check

- [ ] `npx jest`, `npx tsc --noEmit`, Kotlin rules, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`.
- [ ] A build that installs on the owner's phone beside the released app, for the one thing no emulator can answer: does his phone make a sound.
