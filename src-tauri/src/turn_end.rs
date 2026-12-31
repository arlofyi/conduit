//! When is an agent's turn really over? (The phone's "finished" alert.)
//!
//! `Stop` says a turn ended. It fires again each time background work wakes the agent, an agy
//! session reads `idle` at every permission menu, and a turn can end with a build it started
//! still running. The phone used to sort this out alone: 20 s of quiet on its own clock, which
//! stands still while the phone sleeps, and with no way to see what is still running here. This
//! computer is awake and has the process list, so it decides, and the answer travels in the
//! `projects` frame (`ended`), whose arrival is also what wakes the phone.
//!
//! The rule: the session is quiet (`done` or `idle`), nothing is held for an answer, and
//! [`SETTLE_MS`] have passed since it went quiet. If something it started is still running it is
//! not over yet, but only until [`BACKGROUND_MS`]: a dev server left running must not hide the
//! end of the turn for ever.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

/// Quiet for this long before a turn counts as over: past Claude's 3 s done-holdoff, a
/// compaction and an agy menu answered by auto-approve. The phone's own `FINISH_SETTLE_MS`.
pub const SETTLE_MS: u64 = 20_000;
/// After this long quiet, the end is told even though something is still running.
pub const BACKGROUND_MS: u64 = 120_000;
/// How often the bridge looks.
pub const CHECK_EVERY: std::time::Duration = std::time::Duration::from_secs(5);
/// No phone has been listening for this long: do not look at all.
const LISTENING_MS: u64 = 10_000;

/// How a turn ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    /// Nothing it started is still running.
    Done,
    /// Something it started still is.
    Background,
}

impl Ended {
    pub fn wire(self) -> &'static str {
        match self {
            Ended::Done => "done",
            Ended::Background => "background",
        }
    }
}

/// One session as the rule sees it.
pub struct Turn {
    pub id: String,
    /// `FleetStatus.status`
    pub status: String,
    /// When that status was last reported (unix ms); a new turn always moves it.
    pub updated_at: u64,
    /// A question or permission is waiting for the person.
    pub held: bool,
}

#[derive(Default)]
pub struct TurnEnds {
    /// session -> (the `updated_at` the answer is about, the answer)
    known: Mutex<HashMap<String, (u64, Ended)>>,
    generation: AtomicU64,
    listened_at: AtomicU64,
}

impl TurnEnds {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, (u64, Ended)>> {
        self.known.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Looks at every session once. `busy` is asked, at most once per pass, which of the quiet
    /// but undecided ones still have something running (it reads the process list).
    pub fn pass(&self, turns: &[Turn], now: u64, busy: impl FnOnce(&[String]) -> Vec<String>) {
        let undecided: Vec<(String, u64, u64)> = {
            let known = self.lock();
            turns
                .iter()
                .filter(|t| quiet(t))
                .filter(|t| known.get(&t.id).is_none_or(|(at, _)| *at != t.updated_at))
                .map(|t| {
                    let quiet_for = now.saturating_sub(t.updated_at);
                    (t.id.clone(), t.updated_at, quiet_for)
                })
                .filter(|(_, _, quiet_for)| *quiet_for >= SETTLE_MS)
                .collect()
        };
        // Not under the lock: it forks a process, and the bridge reads answers meanwhile.
        let still_running: HashSet<String> = if undecided.is_empty() {
            HashSet::new()
        } else {
            let ids: Vec<String> = undecided.iter().map(|(id, _, _)| id.clone()).collect();
            busy(&ids).into_iter().collect()
        };
        let mut known = self.lock();
        let before = known.len();
        known.retain(|id, (at, _)| {
            turns
                .iter()
                .any(|t| t.id == *id && t.updated_at == *at && quiet(t))
        });
        let mut changed = known.len() != before;
        for (id, at, quiet_for) in undecided {
            let ended = match (still_running.contains(&id), quiet_for >= BACKGROUND_MS) {
                (false, _) => Ended::Done,
                (true, true) => Ended::Background,
                (true, false) => continue,
            };
            known.insert(id, (at, ended));
            changed = true;
        }
        drop(known);
        if changed {
            self.generation.fetch_add(1, Ordering::SeqCst);
        }
    }

    /// The answer for a session whose status was last reported at `updated_at`; `None` while the
    /// turn is not over, and for an answer about an earlier turn.
    pub fn of(&self, id: &str, updated_at: u64) -> Option<Ended> {
        self.lock()
            .get(id)
            .filter(|(at, _)| *at == updated_at)
            .map(|(_, ended)| *ended)
    }

    /// Moves only when an answer changed: the bridge then sends the list again.
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// A phone that reads the list is connected (its socket loop calls this).
    pub fn listening(&self, now: u64) {
        self.listened_at.store(now, Ordering::Relaxed);
    }

    /// Whether anyone is there to be told.
    pub fn wanted(&self, now: u64) -> bool {
        now.saturating_sub(self.listened_at.load(Ordering::Relaxed)) <= LISTENING_MS
    }
}

/// Quiet: it has reported, is neither working nor asking, and nothing of it is held.
fn quiet(t: &Turn) -> bool {
    t.updated_at > 0 && !t.held && (t.status == "done" || t.status == "idle")
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: u64 = 1_000_000;

    fn turn(id: &str, status: &str, updated_at: u64) -> Turn {
        Turn {
            id: id.into(),
            status: status.into(),
            updated_at,
            held: false,
        }
    }

    fn none_busy(_: &[String]) -> Vec<String> {
        Vec::new()
    }

    fn all_busy(ids: &[String]) -> Vec<String> {
        ids.to_vec()
    }

    #[test]
    fn a_quiet_turn_is_done_after_twenty_seconds() {
        for status in ["done", "idle"] {
            let e = TurnEnds::default();
            e.pass(&[turn("a", status, T0)], T0 + SETTLE_MS - 1, none_busy);
            assert_eq!(e.of("a", T0), None);
            e.pass(&[turn("a", status, T0)], T0 + SETTLE_MS, none_busy);
            assert_eq!(e.of("a", T0), Some(Ended::Done));
        }
    }

    #[test]
    fn running_or_asking_is_never_ended() {
        let e = TurnEnds::default();
        let mut held = turn("c", "idle", T0);
        held.held = true;
        let turns = [
            turn("a", "running", T0),
            turn("b", "needsInput", T0),
            held,
            turn("never-reported", "idle", 0),
        ];
        e.pass(&turns, T0 + 10 * BACKGROUND_MS, |ids| {
            panic!("asked about {ids:?}")
        });
        for t in &turns {
            assert_eq!(e.of(&t.id, t.updated_at), None);
        }
    }

    #[test]
    fn a_turn_with_something_running_is_announced_after_two_minutes() {
        let e = TurnEnds::default();
        let t = [turn("a", "done", T0)];
        e.pass(&t, T0 + SETTLE_MS, all_busy);
        e.pass(&t, T0 + BACKGROUND_MS - 1, all_busy);
        assert_eq!(e.of("a", T0), None);
        e.pass(&t, T0 + BACKGROUND_MS, all_busy);
        assert_eq!(e.of("a", T0), Some(Ended::Background));

        // the command ends before that: over at the next look
        let e = TurnEnds::default();
        e.pass(&t, T0 + SETTLE_MS, all_busy);
        e.pass(&t, T0 + SETTLE_MS + 5_000, none_busy);
        assert_eq!(e.of("a", T0), Some(Ended::Done));
    }

    #[test]
    fn a_new_turn_forgets_the_old_answer() {
        let e = TurnEnds::default();
        e.pass(&[turn("a", "done", T0)], T0 + SETTLE_MS, none_busy);
        // before the next look, the old answer is already not the new turn's
        assert_eq!(e.of("a", T0 + 30_000), None);
        e.pass(&[turn("a", "running", T0 + 30_000)], T0 + 31_000, none_busy);
        assert_eq!(e.of("a", T0), None);
        let again = [turn("a", "done", T0 + 60_000)];
        e.pass(&again, T0 + 60_000 + SETTLE_MS, none_busy);
        assert_eq!(e.of("a", T0 + 60_000), Some(Ended::Done));
    }

    #[test]
    fn busy_is_asked_only_about_undecided_quiet_turns() {
        let e = TurnEnds::default();
        let turns = [
            turn("over", "done", T0),
            turn("working", "running", T0),
            turn("just-ended", "done", T0 + SETTLE_MS),
        ];
        e.pass(&turns, T0 + SETTLE_MS, |ids| {
            assert_eq!(ids, ["over"]);
            Vec::new()
        });
        // decided: no process list is read for it again
        e.pass(&turns[..2], T0 + 2 * SETTLE_MS, |ids| {
            panic!("asked about {ids:?}")
        });
    }

    #[test]
    fn the_generation_moves_only_when_an_answer_changes() {
        let e = TurnEnds::default();
        let t = [turn("a", "done", T0)];
        e.pass(&t, T0 + 1, none_busy);
        assert_eq!(e.generation(), 0);
        e.pass(&t, T0 + SETTLE_MS, none_busy);
        assert_eq!(e.generation(), 1);
        e.pass(&t, T0 + 2 * SETTLE_MS, none_busy);
        assert_eq!(e.generation(), 1);
        e.pass(&[turn("a", "running", T0 + 50_000)], T0 + 50_001, none_busy);
        assert_eq!(e.generation(), 2);
    }

    #[test]
    fn a_session_that_is_gone_is_forgotten() {
        let e = TurnEnds::default();
        e.pass(&[turn("a", "done", T0)], T0 + SETTLE_MS, none_busy);
        e.pass(&[], T0 + SETTLE_MS + 1, none_busy);
        assert_eq!(e.of("a", T0), None);
        assert!(e.lock().is_empty());
    }

    #[test]
    fn nothing_is_looked_at_while_no_phone_listens() {
        let e = TurnEnds::default();
        assert!(!e.wanted(T0));
        e.listening(T0);
        assert!(e.wanted(T0 + LISTENING_MS));
        assert!(!e.wanted(T0 + LISTENING_MS + 1));
    }
}
