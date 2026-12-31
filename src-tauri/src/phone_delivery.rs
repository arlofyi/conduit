//! Hands a phone's message to its agent, and finds out whether the agent took it.
//!
//! `phone_inbox` remembers; this decides. The rules are pure ([`decide`], [`found`]) so each
//! row of the design's "Handing over" table has a test. Nothing here starts a process: a
//! session that has to be started is the window's (`ensureSpawned` is the one caller of
//! `pty_spawn`), so [`Step::Start`] and [`Step::Restart`] are asked of it.

use crate::agent::AgentId;
use crate::fleet::FleetStatus;
use crate::phone_inbox::Hold;
use serde_json::Value;
use std::collections::HashSet;
use std::time::Duration;

/// An agent that has not reported by now is not going to by itself: it is on a question of
/// its own ("trust this folder?") that runs before any hook, or it failed to start.
pub const LOADING_LIMIT: Duration = Duration::from_secs(60);
/// How long an agent that does not report at launch is given to draw its prompt.
const SILENT_START: Duration = Duration::from_secs(10);

pub const GONE: &str = "This chat is no longer on your computer.";
pub const PRIVATE: &str = "This session is private, so it cannot be written to from a phone.";
pub const NEVER_READY: &str =
    "The agent did not finish starting. It may be asking something on your computer.";

/// What is true of a session right now.
#[derive(Clone, Copy, Debug, Default)]
pub struct Facts {
    pub exists: bool,
    pub private: bool,
    /// It has a terminal with something in it.
    pub process: bool,
    /// How long its agent has been starting, while it is.
    pub loading: Option<Duration>,
    /// Its agent left and only the shell is there: text would run as a command.
    pub ended: bool,
    /// It shows a question or a permission prompt: text and Enter would answer it.
    pub asking: bool,
    /// Starting it needs a yes at the computer.
    pub consent: bool,
    pub person_typing: bool,
    /// Conduit's main window is open; only it can start a session.
    pub window: bool,
    /// He said to send it past a question.
    pub forced: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    /// Paste it and press Enter.
    Type,
    /// Have the window start the session with it.
    Start,
    /// The same, after stopping the shell its agent left behind.
    Restart,
    Hold(Hold),
    Fail(&'static str),
}

pub fn decide(f: &Facts) -> Step {
    if !f.exists {
        return Step::Fail(GONE);
    }
    if f.private {
        return Step::Fail(PRIVATE);
    }
    if !f.process || f.ended {
        return match (f.consent, f.window, f.process) {
            (true, _, _) => Step::Hold(Hold::Consent),
            (_, false, _) => Step::Hold(Hold::Window),
            (_, _, false) => Step::Start,
            _ => Step::Restart,
        };
    }
    match f.loading {
        Some(d) if d >= LOADING_LIMIT => return Step::Fail(NEVER_READY),
        Some(_) => return Step::Hold(Hold::Loading),
        None => {}
    }
    if f.asking && !f.forced {
        return Step::Hold(Hold::Asking);
    }
    if f.person_typing {
        return Step::Hold(Hold::Typing);
    }
    Step::Type
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Life {
    pub loading: Option<Duration>,
    pub ended: bool,
}

/// Is the agent up, still starting, or gone? `cold` is when this run of Conduit started it
/// (unix ms); `None` = tmux had kept it, so it has been up for as long as anyone knows.
pub fn life(agent: AgentId, cold: Option<u64>, status: Option<&FleetStatus>, now: u64) -> Life {
    let awake_at = status.map_or(0, |s| s.awake_at);
    let loading = cold
        .filter(|start| awake_at < *start)
        .map(|start| Duration::from_millis(now.saturating_sub(start)))
        .filter(|d| agent == AgentId::Claude || *d < SILENT_START);
    Life {
        loading,
        // A goodbye that arrives while the next one is starting was the last one's.
        ended: loading.is_none() && status.is_some_and(|s| s.ended),
    }
}

/// How long the Enter waits after the paste. The phone's `submitDelayMs`, same cases: files
/// become attachments as they arrive, and a slash command opens a menu that takes the Enter.
pub fn submit_delay(text: &str) -> Duration {
    let files = text.matches("@.conduit-uploads/").count() as u64;
    Duration::from_millis(if files > 0 {
        1200 + 300 * files
    } else if is_slash_command(text) {
        600
    } else {
        0
    })
}

fn is_slash_command(text: &str) -> bool {
    let t = text.trim();
    let mut c = t.chars();
    c.next() == Some('/') && c.next().is_some_and(|c| c.is_ascii_alphabetic()) && !t.contains('\n')
}

/// Whether the agent's own record can show that it took this message. Commands are recorded
/// in another form or not at all, and only these two agents' records are read.
pub fn confirmable(agent: AgentId, text: &str) -> bool {
    matches!(agent, AgentId::Claude | AgentId::Antigravity)
        && !is_slash_command(text)
        && !text.trim_start().starts_with(['!', '#'])
}

/// The id of the record that is this message: said by the person, the same words, written
/// after it was handed over, and not already another message's (`taken`).
pub fn found(
    items: &[Value],
    text: &str,
    typed_at: u64,
    taken: &HashSet<String>,
) -> Option<String> {
    let want: Vec<&str> = text.split_whitespace().collect();
    items
        .iter()
        .filter(|i| i["kind"] == "bubble" && i["role"] == "user")
        .filter(|i| {
            i["at"]
                .as_str()
                .and_then(crate::conversation_repair::iso_to_ms)
                .is_some_and(|at| at >= typed_at as i64)
        })
        .filter(|i| {
            i["text"]
                .as_str()
                .is_some_and(|t| t.split_whitespace().eq(want.iter().copied()))
        })
        .filter_map(|i| i["rec"].as_str())
        .find(|rec| !taken.contains(*rec))
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A session whose agent sits at its prompt.
    fn ready() -> Facts {
        Facts {
            exists: true,
            process: true,
            window: true,
            ..Facts::default()
        }
    }

    #[test]
    fn a_ready_or_working_agent_is_typed_into() {
        assert_eq!(decide(&ready()), Step::Type);
    }

    #[test]
    fn a_stopped_session_is_started_with_the_message() {
        let f = Facts {
            process: false,
            ..ready()
        };
        assert_eq!(decide(&f), Step::Start);
        // what the last run left behind says nothing about a session with no process
        let f = Facts {
            asking: true,
            person_typing: true,
            ended: true,
            ..f
        };
        assert_eq!(decide(&f), Step::Start);
    }

    #[test]
    fn a_loading_agent_holds() {
        let f = Facts {
            loading: Some(Duration::from_secs(59)),
            ..ready()
        };
        assert_eq!(decide(&f), Step::Hold(Hold::Loading));
    }

    #[test]
    fn sixty_seconds_of_loading_fails() {
        let f = Facts {
            loading: Some(LOADING_LIMIT),
            ..ready()
        };
        assert_eq!(decide(&f), Step::Fail(NEVER_READY));
    }

    #[test]
    fn an_exited_agent_is_restarted_never_typed_into() {
        let f = Facts {
            ended: true,
            ..ready()
        };
        assert_eq!(decide(&f), Step::Restart);
        // not even when he said to send it past a question
        assert_eq!(decide(&Facts { forced: true, ..f }), Step::Restart);
    }

    #[test]
    fn a_question_holds() {
        let f = Facts {
            asking: true,
            ..ready()
        };
        assert_eq!(decide(&f), Step::Hold(Hold::Asking));
    }

    /// Esc on a dialog at the computer tells Conduit nothing, so "asking" can be out of
    /// date. Without his own way past it the message would wait for ever.
    #[test]
    fn he_can_send_past_a_question_himself() {
        let f = Facts {
            asking: true,
            forced: true,
            ..ready()
        };
        assert_eq!(decide(&f), Step::Type);
        let f = Facts {
            person_typing: true,
            ..f
        };
        assert_eq!(decide(&f), Step::Hold(Hold::Typing));
    }

    #[test]
    fn a_person_typing_holds() {
        let f = Facts {
            person_typing: true,
            ..ready()
        };
        assert_eq!(decide(&f), Step::Hold(Hold::Typing));
    }

    #[test]
    fn consent_holds() {
        let f = Facts {
            consent: true,
            process: false,
            ..ready()
        };
        assert_eq!(decide(&f), Step::Hold(Hold::Consent));
        // it is a yes to STARTING: a running agent has had it
        assert_eq!(decide(&Facts { process: true, ..f }), Step::Type);
    }

    #[test]
    fn no_window_holds_a_start_but_not_a_typing() {
        let shut = Facts {
            window: false,
            ..ready()
        };
        assert_eq!(decide(&shut), Step::Type);
        for f in [
            Facts {
                process: false,
                ..shut
            },
            Facts {
                ended: true,
                ..shut
            },
        ] {
            assert_eq!(decide(&f), Step::Hold(Hold::Window));
        }
    }

    #[test]
    fn private_and_missing_fail() {
        assert_eq!(decide(&Facts::default()), Step::Fail(GONE));
        let f = Facts {
            private: true,
            forced: true,
            ..ready()
        };
        assert_eq!(decide(&f), Step::Fail(PRIVATE));
    }

    // ---- has its agent started, and is it still there? ----

    const T: u64 = 1_800_000_000_000;

    fn status(awake_at: u64, ended: bool) -> FleetStatus {
        FleetStatus {
            awake_at,
            ended,
            ..Default::default()
        }
    }

    #[test]
    fn a_fresh_claude_is_loading_until_it_reports() {
        let life = |st: Option<&FleetStatus>, now| life(AgentId::Claude, Some(T), st, now);
        assert_eq!(
            life(None, T + 30_000).loading,
            Some(Duration::from_secs(30))
        );
        // a report from before this start is the last run's
        let old = status(T - 1, false);
        assert!(life(Some(&old), T + 5_000).loading.is_some());
        let now = status(T + 2_000, false);
        assert_eq!(life(Some(&now), T + 5_000).loading, None);
    }

    /// Only Claude is known to report at launch. The others announce themselves with their
    /// first turn, or never, so waiting for them would wait for the message itself.
    #[test]
    fn another_agent_counts_as_ready_after_ten_seconds() {
        for a in [AgentId::Antigravity, AgentId::Codex, AgentId::ConduitCode] {
            assert!(life(a, Some(T), None, T + 9_999).loading.is_some(), "{a:?}");
            assert_eq!(life(a, Some(T), None, T + 10_000).loading, None, "{a:?}");
        }
        assert!(life(AgentId::Claude, Some(T), None, T + 10_000)
            .loading
            .is_some());
    }

    #[test]
    fn an_agent_kept_alive_by_tmux_is_ready() {
        let l = life(AgentId::Claude, None, None, T);
        assert_eq!((l.loading, l.ended), (None, false));
    }

    #[test]
    fn an_agent_that_left_is_ended_until_the_next_one_starts() {
        let gone = status(T + 5_000, true);
        assert!(life(AgentId::Claude, Some(T), Some(&gone), T + 9_000).ended);
        assert!(life(AgentId::Claude, None, Some(&gone), T + 9_000).ended);
        // the old agent's goodbye, arriving after the new one was started
        let l = life(AgentId::Claude, Some(T + 6_000), Some(&gone), T + 9_000);
        assert!(!l.ended && l.loading.is_some());
    }

    // ---- when to press Enter ----

    #[test]
    fn enter_waits_for_files_and_slash_commands() {
        let ms = |t: &str| submit_delay(t).as_millis();
        assert_eq!(ms("hello"), 0);
        assert_eq!(ms("two\nlines"), 0);
        assert_eq!(ms("look @.conduit-uploads/a.png"), 1500);
        assert_eq!(ms("@.conduit-uploads/a.png @.conduit-uploads/b.png"), 1800);
        assert_eq!(ms("/compact"), 600);
        assert_eq!(ms("  /model opus "), 600);
        assert_eq!(ms("/usr is a folder\nsecond line"), 0);
        assert_eq!(ms("/ 2"), 0);
    }

    #[test]
    fn a_command_cannot_be_confirmed_from_the_record() {
        for t in ["/compact", " /model opus", "!ls", "#note this"] {
            assert!(!confirmable(AgentId::Claude, t), "{t}");
        }
        assert!(confirmable(AgentId::Claude, "yes"));
        assert!(confirmable(AgentId::Antigravity, "yes"));
        assert!(
            !confirmable(AgentId::Codex, "yes"),
            "its record is not read"
        );
    }

    // ---- finding it ----

    fn said(rec: &str, at: &str, text: &str) -> Value {
        json!({ "kind": "bubble", "role": "user", "text": text, "at": at, "rec": rec })
    }
    fn none() -> HashSet<String> {
        HashSet::new()
    }
    // 2027-01-15T08:00:00Z
    const AT: &str = "2027-01-15T08:00:00.000Z";

    #[test]
    fn one_record_settles_one_of_two_identical_messages() {
        let items = [said("r1", AT, "yes"), said("r2", AT, "yes")];
        let first = found(&items, "yes", T, &none()).unwrap();
        assert_eq!(first, "r1");
        let taken = HashSet::from([first]);
        assert_eq!(found(&items, "yes", T, &taken).as_deref(), Some("r2"));
        assert_eq!(found(&items[..1], "yes", T, &taken), None);
    }

    #[test]
    fn an_older_identical_message_is_not_the_evidence() {
        let items = [said("r1", "2027-01-15T07:59:59.999Z", "yes")];
        assert_eq!(found(&items, "yes", T, &none()), None);
        assert_eq!(found(&items, "yes", T - 1, &none()).as_deref(), Some("r1"));
        // with no time, or no id, there is nothing to tell them apart by
        for i in [
            json!({ "kind": "bubble", "role": "user", "text": "yes", "rec": "r1" }),
            json!({ "kind": "bubble", "role": "user", "text": "yes", "at": AT }),
        ] {
            assert_eq!(found(&[i], "yes", T, &none()), None);
        }
    }

    #[test]
    fn line_endings_and_outer_spaces_do_not_matter() {
        let items = [said("r1", AT, "\none\n    two  \nthree\n")];
        assert_eq!(
            found(&items, " one\r\n\ttwo\r\nthree ", T, &none()).as_deref(),
            Some("r1")
        );
        assert_eq!(found(&items, "one two", T, &none()), None);
    }

    #[test]
    fn only_what_the_person_said_counts() {
        let agent =
            json!({ "kind": "bubble", "role": "assistant", "text": "yes", "at": AT, "rec": "r1" });
        assert_eq!(found(&[agent], "yes", T, &none()), None);
    }
}
