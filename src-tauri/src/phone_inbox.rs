//! Messages from the phone, written down before anyone is told they arrived.
//!
//! The phone used to type straight into a terminal: a message sent as the link dropped, or to
//! an agent that had stopped, was gone and nobody was told. Now the phone keeps every message
//! until this computer says it has it, and this file is what makes that true. The same id from
//! the same phone is one message however often it is sent, so a retry can never deliver twice.
//!
//! This module only remembers. Who gets typed into, and when, is `phone_delivery`.
//!
//! `<dataDir>/phone-inbox.json`, 0600, never `state.json` (the orphan-sweep rule), under the
//! `mobile-devices.json` rules. A message's text is dropped once it is settled; its id stays
//! [`KEEP_MS`] so a late retry is still recognised.

use serde::{Deserialize, Serialize};
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

/// How long a settled message's id is remembered.
pub const KEEP_MS: u64 = 30 * 24 * 60 * 60 * 1000;

/// Where a message is going.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Target {
    Session {
        id: String,
    },
    /// The first message of a session that does not exist yet.
    New {
        project_id: String,
        agent: String,
        name: String,
        account: String,
    },
    /// A general chat.
    Chat {
        id: String,
    },
}

/// Why a message is waiting on this computer. Each ends by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Hold {
    /// The agent is asking something: text and Enter would answer it.
    Asking,
    /// Someone is typing in that session at the computer.
    Typing,
    /// The agent is still starting.
    Loading,
    /// The session needs a yes at the computer before it may start.
    Consent,
    /// The general chat is in the middle of a turn.
    Turn,
    /// The hourly limit on new sessions or general chat turns.
    Limit,
    /// Starting a session needs Conduit's window, and none is open.
    Window,
    /// Its agent said goodbye, but something still runs in its terminal: a program he started
    /// in the shell it left, or the agent itself (one it ran as a tool says goodbye as it).
    Busy,
    /// Another phone's message there waits for that phone's answer.
    Other,
}

impl Hold {
    pub fn wire(self) -> &'static str {
        match self {
            Hold::Asking => "asking",
            Hold::Typing => "typing",
            Hold::Loading => "loading",
            Hold::Consent => "consent",
            Hold::Turn => "turn",
            Hold::Limit => "limit",
            Hold::Window => "window",
            Hold::Busy => "busy",
            Hold::Other => "other",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "s", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum State {
    /// Written down here; nothing done yet.
    Saved,
    Held {
        why: Hold,
    },
    /// Being handed over. On disk BEFORE the first byte is, so a crash in the middle is seen.
    Typing,
    /// Handed over. `confirmable`: the agent's own record can still show it arrived.
    Typed {
        confirmable: bool,
    },
    /// The agent's own record shows it.
    With,
    /// Handed over, and nothing shows it arrived. `can_enter`: it may be sitting in the
    /// agent's message box, where one more Enter would send it.
    ///
    /// `starting`: its agent never got as far as reading it.
    Unsure {
        can_enter: bool,
        #[serde(default)]
        starting: bool,
    },
    Failed {
        reason: String,
    },
    /// Taken back by the person before anything was done with it.
    Withdrawn,
}

impl State {
    /// Nothing more will happen to it, so its text is not needed.
    pub fn settled(&self) -> bool {
        matches!(
            self,
            State::With
                | State::Failed { .. }
                | State::Withdrawn
                | State::Typed { confirmable: false }
        )
    }
    /// Later messages to the same place have to wait for this one.
    fn blocks(&self) -> bool {
        matches!(
            self,
            State::Saved | State::Held { .. } | State::Typing | State::Unsure { .. }
        )
    }
    /// The worker can do something with it now.
    fn workable(&self) -> bool {
        matches!(self, State::Saved | State::Held { .. })
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Made by the phone; unique together with `device`.
    pub id: String,
    pub device: String,
    pub target: Target,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub state: State,
    /// This computer's clock, unix ms, like every time here.
    pub received_at: u64,
    pub changed_at: u64,
    /// When handing it over began.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typed_at: Option<u64>,
    /// The session a `Target::New` became.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// It went in with the agent's start, so nothing of it can be left on the agent's line.
    #[serde(default)]
    pub rode_start: bool,
    /// How often its agent was started for it and had to be started again.
    #[serde(default)]
    pub starts: u8,
    /// He said to send it even though the agent seems to be asking something.
    #[serde(default)]
    pub forced: bool,
    /// The record it became in the agent's own conversation (`rec`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub record: Option<String>,
}

/// By hand, so a message can never reach a log through `{:?}`.
impl std::fmt::Debug for Entry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Entry")
            .field("id", &self.id)
            .field("state", &self.state)
            .field("text", &self.text.as_ref().map(|_| "<redacted>"))
            .finish_non_exhaustive()
    }
}

impl Entry {
    /// The session this message is for, once there is one.
    pub fn session(&self) -> Option<&str> {
        match &self.target {
            Target::Session { id } => Some(id),
            Target::New { .. } => self.session_id.as_deref(),
            Target::Chat { .. } => None,
        }
    }

    /// Settled is final. Several threads decide from copies, and one that decided before the
    /// message was settled must not bring it back.
    fn enter(&mut self, state: State, now: u64) -> bool {
        if self.state.settled() {
            return false;
        }
        if state.settled() {
            self.text = None;
        }
        self.state = state;
        self.changed_at = now;
        true
    }

    /// Messages with the same key go one after another.
    fn queue(&self) -> (u8, &str) {
        match (&self.target, self.session()) {
            (Target::Chat { id }, _) => (1, id),
            (_, Some(session)) => (0, session),
            _ => (2, &self.id),
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct FileV1 {
    version: u32,
    entries: Vec<Entry>,
}

pub struct Inbox {
    path: PathBuf,
    inner: Mutex<FileV1>,
    generation: AtomicU64,
    read_failed: bool,
}

impl Inbox {
    pub fn load(path: PathBuf) -> Self {
        let mut read_failed = false;
        let mut file = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice::<FileV1>(&bytes).unwrap_or_else(|_| {
                let bak = PathBuf::from(format!(
                    "{}.bak.{}-{}",
                    path.display(),
                    crate::fleet::now_ms() / 1000,
                    &uuid::Uuid::new_v4().simple().to_string()[..8]
                ));
                read_failed = std::fs::rename(&path, &bak).is_err();
                FileV1::default()
            }),
            Err(e) => {
                read_failed = e.kind() != io::ErrorKind::NotFound;
                FileV1::default()
            }
        };
        if read_failed {
            crate::diag::error("phone", "phone-inbox.json could not be read");
        }
        // Conduit stopped in the middle of handing these over: how much arrived is not known.
        for e in &mut file.entries {
            if e.state == State::Typing {
                e.state = State::Unsure {
                    can_enter: false,
                    starting: false,
                };
            }
            // Nothing can be sent without its words, and it must not hold up the others.
            if e.text.is_none() && !e.state.settled() {
                e.state = State::Withdrawn;
            }
        }
        Self {
            path,
            inner: Mutex::new(file),
            generation: AtomicU64::new(1),
            read_failed,
        }
    }

    fn lock(&self) -> MutexGuard<'_, FileV1> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Apply to a copy, write it, and only then make it true here.
    fn commit(&self, held: &mut FileV1, mut next: FileV1) -> io::Result<()> {
        if self.read_failed {
            return Err(io::Error::other(
                "phone-inbox.json could not be read; refusing to overwrite it",
            ));
        }
        next.version = 1;
        let json = serde_json::to_vec(&next).map_err(io::Error::other)?;
        crate::machines::write_private(&self.path, &json, 0o600)?;
        *held = next;
        self.generation.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    /// Change one entry, if `apply` says it changed anything. Looked at and changed under one
    /// lock, so two callers cannot both act on the state they saw.
    fn update(
        &self,
        device: &str,
        id: &str,
        apply: impl FnOnce(&mut Entry) -> bool,
    ) -> io::Result<bool> {
        let mut held = self.lock();
        let mut next = held.clone();
        let changed = next
            .entries
            .iter_mut()
            .find(|e| e.device == device && e.id == id)
            .is_some_and(apply);
        if changed {
            self.commit(&mut held, next)?;
        }
        Ok(changed)
    }

    /// Write a message down. `true` = it is new; `false` = it was here already, as it stands.
    /// An error means it is NOT written, and the phone must not be told it arrived.
    pub fn accept(
        &self,
        device: &str,
        id: &str,
        target: Target,
        text: &str,
        now: u64,
    ) -> io::Result<(Entry, bool)> {
        let mut held = self.lock();
        if let Some(e) = held
            .entries
            .iter()
            .find(|e| e.device == device && e.id == id)
        {
            return Ok((e.clone(), false));
        }
        let entry = Entry {
            id: id.into(),
            device: device.into(),
            target,
            text: Some(text.into()),
            state: State::Saved,
            received_at: now,
            changed_at: now,
            typed_at: None,
            session_id: None,
            rode_start: false,
            starts: 0,
            forced: false,
            record: None,
        };
        let mut next = held.clone();
        next.entries.push(entry.clone());
        self.commit(&mut held, next)?;
        Ok((entry, true))
    }

    pub fn set(&self, device: &str, id: &str, state: State, now: u64) -> io::Result<()> {
        self.update(device, id, |e| e.state != state && e.enter(state, now))
            .map(|_| ())
    }

    /// The same, but only if it still is as the caller saw it.
    pub fn set_from(
        &self,
        device: &str,
        id: &str,
        seen: &State,
        state: State,
        now: u64,
    ) -> io::Result<()> {
        self.update(device, id, |e| e.state == *seen && e.enter(state, now))
            .map(|_| ())
    }

    /// What he decided about an unsure message. Anything else has been answered meanwhile.
    pub fn decide(&self, device: &str, id: &str, state: State, now: u64) -> io::Result<()> {
        self.update(device, id, |e| {
            let open = matches!(e.state, State::Unsure { .. }) && e.enter(state, now);
            if open {
                e.starts = 0;
            }
            open
        })
        .map(|_| ())
    }

    /// Its agent was started for it, but the message did not go with the start.
    pub fn only_started(&self, device: &str, id: &str, now: u64) -> io::Result<()> {
        self.update(device, id, |e| {
            e.starts = e.starts.saturating_add(1);
            e.enter(State::Saved, now)
        })
        .map(|_| ())
    }

    /// New messages behind one that only another phone can answer.
    pub fn behind_another_phone(&self) -> Vec<Entry> {
        let held = self.lock();
        let mut first: std::collections::HashMap<_, &Entry> = std::collections::HashMap::new();
        let mut behind = Vec::new();
        for e in held.entries.iter().filter(|e| e.state.blocks()) {
            let front = *first.entry(e.queue()).or_insert(e);
            let theirs = matches!(front.state, State::Unsure { .. }) && front.device != e.device;
            if theirs && e.state == State::Saved {
                behind.push(e.clone());
            }
        }
        behind
    }

    /// Take it for handing over. `false`: he took it back, or it is already being handled.
    pub fn begin(&self, device: &str, id: &str, rode_start: bool, now: u64) -> io::Result<bool> {
        self.update(device, id, |e| {
            if !e.state.workable() {
                return false;
            }
            e.rode_start = rode_start;
            e.typed_at = Some(now);
            e.enter(State::Typing, now)
        })
    }

    /// He took it back. `false`: too late.
    pub fn withdraw(&self, device: &str, id: &str, now: u64) -> io::Result<bool> {
        self.update(device, id, |e| {
            e.state.workable() && e.enter(State::Withdrawn, now)
        })
    }

    /// Send it past a question. Only something that waits for one is changed.
    pub fn force(&self, device: &str, id: &str, now: u64) -> io::Result<bool> {
        self.update(device, id, |e| {
            let waits = e.state == State::Held { why: Hold::Asking };
            if waits {
                e.forced = true;
                e.enter(State::Saved, now);
            }
            waits
        })
    }

    /// `record` in the agent's conversation is this message.
    pub fn confirm(&self, device: &str, id: &str, record: &str, now: u64) -> io::Result<()> {
        self.update(device, id, |e| {
            e.record = Some(record.into());
            e.enter(State::With, now)
        })
        .map(|_| ())
    }

    /// Every record that already is a message.
    pub fn records(&self) -> std::collections::HashSet<String> {
        let held = self.lock();
        held.entries
            .iter()
            .filter_map(|e| e.record.clone())
            .collect()
    }

    /// The session a new session's first message became.
    pub fn made_session(&self, device: &str, id: &str, session_id: &str) -> io::Result<()> {
        self.update(device, id, |e| {
            e.session_id = Some(session_id.into());
            true
        })
        .map(|_| ())
    }

    /// The next message to work on for each place, oldest first.
    pub fn heads(&self) -> Vec<Entry> {
        let held = self.lock();
        let mut busy = std::collections::HashSet::new();
        held.entries
            .iter()
            .filter(|e| e.state.blocks() && busy.insert(e.queue()))
            .filter(|e| e.state.workable())
            .cloned()
            .collect()
    }

    /// Everything not settled yet, oldest first.
    pub fn open(&self) -> Vec<Entry> {
        let held = self.lock();
        held.entries
            .iter()
            .filter(|e| !e.state.settled())
            .cloned()
            .collect()
    }

    /// The entries of `device` among `ids`; an id that is not there is simply missing.
    pub fn of(&self, device: &str, ids: &[String]) -> Vec<Entry> {
        let held = self.lock();
        held.entries
            .iter()
            .filter(|e| e.device == device && ids.contains(&e.id))
            .cloned()
            .collect()
    }

    /// Moves on every change, so a connection knows when to look again.
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// Forget what is old. A message still waiting to be handed over is never old.
    pub fn prune(&self, now: u64) -> io::Result<()> {
        let mut held = self.lock();
        let mut next = held.clone();
        next.entries
            .retain(|e| e.state.workable() || now.saturating_sub(e.changed_at) <= KEEP_MS);
        if next.entries.len() == held.entries.len() {
            return Ok(());
        }
        self.commit(&mut held, next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: u64 = 1_800_000_000_000;

    fn temp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("conduit-inbox-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d.join("phone-inbox.json")
    }
    fn to(id: &str) -> Target {
        Target::Session { id: id.into() }
    }
    fn put(i: &Inbox, id: &str, target: Target, text: &str) -> Entry {
        i.accept("phone", id, target, text, T0).unwrap().0
    }
    fn heads(i: &Inbox) -> Vec<String> {
        i.heads().into_iter().map(|e| e.id).collect()
    }
    fn unsure(can_enter: bool) -> State {
        State::Unsure {
            can_enter,
            starting: false,
        }
    }
    fn state(i: &Inbox, id: &str) -> State {
        i.of("phone", &[id.to_string()])[0].state.clone()
    }

    #[test]
    fn the_same_id_twice_is_one_entry() {
        let path = temp();
        let i = Inbox::load(path.clone());
        let (a, new) = i.accept("phone", "m1", to("s"), "hello", T0).unwrap();
        assert!(new);
        assert_eq!(a.state, State::Saved);
        i.set("phone", "m1", State::Typing, T0 + 1).unwrap();
        // the retry answers with where it is, and changes nothing
        let (b, new) = i.accept("phone", "m1", to("s"), "hello", T0 + 5).unwrap();
        assert!(!new);
        assert_eq!(b.state, State::Typing);
        // and again after Conduit restarted
        i.set("phone", "m1", State::With, T0 + 6).unwrap();
        let again = Inbox::load(path);
        let (c, new) = again
            .accept("phone", "m1", to("s"), "hello", T0 + 9)
            .unwrap();
        assert!(!new);
        assert_eq!(c.state, State::With);
        assert!(again.heads().is_empty());
    }

    #[test]
    fn another_phone_may_use_the_same_id() {
        let i = Inbox::load(temp());
        i.accept("phone", "m1", to("s"), "a", T0).unwrap();
        let (e, new) = i.accept("tablet", "m1", to("s"), "b", T0).unwrap();
        assert!(new);
        assert_eq!(e.text.as_deref(), Some("b"));
        i.set("tablet", "m1", State::With, T0).unwrap();
        assert_eq!(state(&i, "m1"), State::Saved);
    }

    #[test]
    fn text_is_dropped_once_settled() {
        let path = temp();
        let i = Inbox::load(path.clone());
        let ends = [
            State::With,
            State::Failed {
                reason: "gone".into(),
            },
            State::Withdrawn,
            State::Typed { confirmable: false },
        ];
        for (n, end) in ends.into_iter().enumerate() {
            let id = format!("m{n}");
            put(&i, &id, to("s"), "a private thought");
            assert!(std::fs::read_to_string(&path)
                .unwrap()
                .contains("private thought"));
            i.set("phone", &id, end, T0).unwrap();
            assert!(!std::fs::read_to_string(&path)
                .unwrap()
                .contains("private thought"));
        }
        // not settled: the text is still needed to look for it, or to send it again
        put(&i, "m9", to("s"), "still open");
        i.set("phone", "m9", State::Typed { confirmable: true }, T0)
            .unwrap();
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .contains("still open"));
    }

    #[test]
    fn debug_never_prints_the_text() {
        let i = Inbox::load(temp());
        let e = put(&i, "m1", to("s"), "a private thought");
        assert!(!format!("{e:?}").contains("private"));
    }

    #[test]
    fn ids_are_kept_thirty_days_and_what_waits_is_kept() {
        let i = Inbox::load(temp());
        put(&i, "done", to("s"), "x");
        i.set("phone", "done", State::With, T0).unwrap();
        put(&i, "waits", to("t"), "y");
        i.prune(T0 + KEEP_MS - 1).unwrap();
        assert_eq!(i.of("phone", &["done".into()]).len(), 1);
        i.prune(T0 + KEEP_MS + 1).unwrap();
        assert_eq!(i.of("phone", &["done".into()]).len(), 0);
        assert_eq!(i.of("phone", &["waits".into()]).len(), 1);
    }

    /// The worker writes what it decided from a copy. If he took the message back meanwhile,
    /// that write brought it back without its words, and it blocked its chat for ever.
    #[test]
    fn what_is_settled_stays_settled() {
        let i = Inbox::load(temp());
        put(&i, "m1", to("s"), "one");
        put(&i, "m2", to("s"), "two");
        assert!(i.withdraw("phone", "m1", T0).unwrap());
        i.set("phone", "m1", State::Held { why: Hold::Turn }, T0)
            .unwrap();
        assert_eq!(state(&i, "m1"), State::Withdrawn);
        assert_eq!(heads(&i), ["m2"]);
    }

    #[test]
    fn a_change_from_an_old_look_is_dropped() {
        let i = Inbox::load(temp());
        put(&i, "m1", to("s"), "one");
        i.set("phone", "m1", State::Typing, T0).unwrap();
        // the window's answer and the time limit, at once
        let typed = State::Typed { confirmable: true };
        i.set("phone", "m1", typed.clone(), T0).unwrap();
        i.set_from("phone", "m1", &State::Typing, unsure(false), T0)
            .unwrap();
        assert_eq!(state(&i, "m1"), typed);
        // and "Send again" for one that is no longer in doubt would send it twice
        i.decide("phone", "m1", State::Saved, T0).unwrap();
        assert_eq!(state(&i, "m1"), typed);
        i.set("phone", "m1", unsure(true), T0).unwrap();
        i.decide("phone", "m1", State::Saved, T0).unwrap();
        assert_eq!(state(&i, "m1"), State::Saved);
    }

    #[test]
    fn a_waiting_message_whose_words_are_gone_blocks_nothing() {
        let path = temp();
        let i = Inbox::load(path.clone());
        put(&i, "m1", to("s"), "one");
        put(&i, "m2", to("s"), "two");
        let mut file: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        file["entries"][0].as_object_mut().unwrap().remove("text");
        std::fs::write(&path, file.to_string()).unwrap();
        let i = Inbox::load(path);
        assert_eq!(heads(&i), ["m2"]);
        assert_eq!(state(&i, "m1"), State::Withdrawn);
    }

    #[test]
    fn a_message_behind_another_phones_unsure_one_is_named() {
        let i = Inbox::load(temp());
        put(&i, "m1", to("s"), "one");
        i.set("phone", "m1", unsure(true), T0).unwrap();
        put(&i, "m2", to("s"), "mine too");
        i.accept("tablet", "t1", to("s"), "theirs", T0).unwrap();
        i.accept("tablet", "t2", to("other"), "elsewhere", T0)
            .unwrap();
        let behind: Vec<String> = i.behind_another_phone().into_iter().map(|e| e.id).collect();
        assert_eq!(behind, ["t1"]);
        // said once, not on every pass
        i.set("tablet", "t1", State::Held { why: Hold::Other }, T0)
            .unwrap();
        assert!(i.behind_another_phone().is_empty());
        // it still waits for its turn
        assert_eq!(heads(&i), ["t2"]);
    }

    #[test]
    fn heads_gives_the_oldest_unsettled_of_each_target() {
        let i = Inbox::load(temp());
        put(&i, "a1", to("a"), "1");
        put(&i, "b1", to("b"), "1");
        put(&i, "a2", to("a"), "2");
        put(&i, "c1", Target::Chat { id: "a".into() }, "1"); // a chat is not the session "a"
        assert_eq!(heads(&i), ["a1", "b1", "c1"]);
        i.set("phone", "a1", State::With, T0).unwrap();
        assert_eq!(heads(&i), ["b1", "a2", "c1"]);
        i.set("phone", "a2", State::Held { why: Hold::Asking }, T0)
            .unwrap();
        assert_eq!(
            heads(&i),
            ["b1", "a2", "c1"],
            "a held message is still the next one"
        );
    }

    #[test]
    fn an_unsure_message_holds_later_ones_and_a_failed_or_typed_one_does_not() {
        let i = Inbox::load(temp());
        put(&i, "m1", to("s"), "1");
        put(&i, "m2", to("s"), "2");
        for stop in [State::Typing, unsure(true)] {
            i.set("phone", "m1", stop, T0).unwrap();
            assert!(heads(&i).is_empty());
        }
        for go in [
            State::Typed { confirmable: true },
            State::Typed { confirmable: false },
            State::Failed { reason: "x".into() },
            State::Withdrawn,
        ] {
            i.set("phone", "m1", go, T0).unwrap();
            assert_eq!(heads(&i), ["m2"]);
        }
    }

    /// The first message of a new session and the ones written to that session next.
    #[test]
    fn a_new_sessions_first_message_goes_before_the_next_ones() {
        let i = Inbox::load(temp());
        let new = |p: &str| Target::New {
            project_id: p.into(),
            agent: "claude".into(),
            name: String::new(),
            account: String::new(),
        };
        put(&i, "n1", new("p"), "build it");
        put(&i, "n2", new("p"), "and another");
        assert_eq!(
            heads(&i),
            ["n1", "n2"],
            "new sessions do not wait for each other"
        );
        i.made_session("phone", "n1", "s9").unwrap();
        i.set("phone", "n1", State::Typing, T0).unwrap();
        put(&i, "m2", to("s9"), "with tests");
        assert_eq!(heads(&i), ["n2"]);
        i.set("phone", "n1", State::Typed { confirmable: true }, T0)
            .unwrap();
        assert_eq!(heads(&i), ["n2", "m2"]);
        assert_eq!(
            i.of("phone", &["n1".into()])[0].session_id.as_deref(),
            Some("s9")
        );
    }

    /// Conduit died between the first key and the last: nobody knows how much arrived.
    #[test]
    fn a_message_left_typing_is_unsure_after_a_restart() {
        let path = temp();
        let i = Inbox::load(path.clone());
        put(&i, "m1", to("s"), "1");
        i.begin("phone", "m1", false, T0 + 7).unwrap();
        let i = Inbox::load(path);
        assert_eq!(state(&i, "m1"), unsure(false));
        let e = &i.of("phone", &["m1".into()])[0];
        assert_eq!(e.text.as_deref(), Some("1"));
        assert_eq!(
            e.typed_at,
            Some(T0 + 7),
            "when typing began, to look for it from there"
        );
    }

    #[test]
    fn every_change_moves_the_generation_and_a_repeat_does_not() {
        let i = Inbox::load(temp());
        let g0 = i.generation();
        put(&i, "m1", to("s"), "1");
        let g1 = i.generation();
        assert!(g1 > g0);
        put(&i, "m1", to("s"), "1");
        i.set("phone", "m1", State::Saved, T0).unwrap();
        assert_eq!(i.generation(), g1);
    }

    #[test]
    fn a_failed_write_changes_nothing_in_memory() {
        let path = temp();
        let i = Inbox::load(path.clone());
        put(&i, "m1", to("s"), "1");
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap(); // the disk went away
        assert!(i.accept("phone", "m2", to("s"), "2", T0).is_err());
        assert!(i.of("phone", &["m2".into()]).is_empty());
        assert!(i.set("phone", "m1", State::With, T0).is_err());
        assert_eq!(state(&i, "m1"), State::Saved);
    }

    #[test]
    fn an_unparseable_file_is_set_aside() {
        let path = temp();
        std::fs::write(&path, "{ not json").unwrap();
        let i = Inbox::load(path.clone());
        put(&i, "m1", to("s"), "1");
        let names: Vec<String> = std::fs::read_dir(path.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert!(
            names.iter().any(|n| n.starts_with("phone-inbox.json.bak.")),
            "{names:?}"
        );
    }

    #[test]
    fn an_unreadable_file_refuses_writes() {
        let path = temp();
        std::fs::create_dir(&path).unwrap(); // reading a folder fails, and is not NotFound
        let i = Inbox::load(path);
        assert!(i.accept("phone", "m1", to("s"), "1", T0).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_0600() {
        use std::os::unix::fs::PermissionsExt;
        let path = temp();
        put(&Inbox::load(path.clone()), "m1", to("s"), "1");
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    /// He deletes it in the same moment the worker picks it up: exactly one of them wins.
    #[test]
    fn a_message_is_taken_back_or_handed_over_never_both() {
        let i = Inbox::load(temp());
        put(&i, "m1", to("s"), "1");
        put(&i, "m2", to("t"), "2");
        assert!(i.withdraw("phone", "m1", T0).unwrap());
        assert!(!i.begin("phone", "m1", false, T0).unwrap());
        assert_eq!(state(&i, "m1"), State::Withdrawn);
        assert!(i.begin("phone", "m2", true, T0 + 3).unwrap());
        assert!(!i.withdraw("phone", "m2", T0).unwrap());
        let e = &i.of("phone", &["m2".into()])[0];
        assert_eq!(
            (e.state.clone(), e.typed_at, e.rode_start),
            (State::Typing, Some(T0 + 3), true)
        );
        assert!(!i.begin("phone", "m2", false, T0 + 4).unwrap(), "not twice");
    }

    #[test]
    fn the_record_a_message_became_is_remembered() {
        let path = temp();
        let i = Inbox::load(path.clone());
        put(&i, "m1", to("s"), "yes");
        i.begin("phone", "m1", false, T0).unwrap();
        i.confirm("phone", "m1", "r1", T0).unwrap();
        let i = Inbox::load(path);
        assert_eq!(state(&i, "m1"), State::With);
        assert!(i.records().contains("r1"));
    }

    #[test]
    fn an_older_file_with_none_of_the_later_fields_still_reads() {
        let path = temp();
        std::fs::write(
            &path,
            r#"{"version":1,"entries":[{"id":"m1","device":"phone",
            "target":{"t":"session","id":"s"},"text":"hi","state":{"s":"unsure","canEnter":true},
            "receivedAt":1,"changedAt":1}]}"#,
        )
        .unwrap();
        let i = Inbox::load(path);
        assert_eq!(state(&i, "m1"), unsure(true));
    }
}
