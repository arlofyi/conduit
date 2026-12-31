//! Hands a phone's message to its agent, and finds out whether the agent took it.
//!
//! `phone_inbox` remembers; this decides. The rules are pure ([`decide`], [`found`]) so each
//! row of the design's "Handing over" table has a test. Nothing here starts a process: a
//! session that has to be started is the window's (`ensureSpawned` is the one caller of
//! `pty_spawn`), so [`Step::Start`] and [`Step::Restart`] are asked of it.

use crate::agent::AgentId;
use crate::fleet::FleetStatus;
use crate::phone_inbox::{Entry, Hold, Inbox, State, Target};
use crate::pty::{MachineWrite, PtyManager};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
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

/// How often an agent that takes no first message is started for one, when it is gone again
/// each time the message could be typed.
const MAX_STARTS: u8 = 2;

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

/// Whether it opens with a command: `/review`, on one line or several, but not a path.
fn names_a_command(text: &str) -> bool {
    let first = text.split_whitespace().next().unwrap_or("");
    first.strip_prefix('/').is_some_and(|name| {
        name.starts_with(|c: char| c.is_ascii_alphabetic()) && !name.contains('/')
    })
}

/// Whether the agent's own record can show that it took this message. Commands are recorded
/// in another form or not at all, and only these two agents' records are read.
pub fn confirmable(agent: AgentId, text: &str) -> bool {
    matches!(agent, AgentId::Claude | AgentId::Antigravity)
        && !names_a_command(text)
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

// ---- frames ----

/// The longest message taken from a phone.
pub const MAX_TEXT: usize = 256 * 1024;

/// A `message` frame. It goes to exactly one of a session, a general chat, or a project (the
/// first message of a new session there).
#[derive(Clone, Default)]
pub struct NewMessage {
    pub id: String,
    pub text: String,
    pub session_id: Option<String>,
    pub chat_id: Option<String>,
    pub project_id: Option<String>,
    pub agent: Option<String>,
    pub name: Option<String>,
    pub account: Option<String>,
}

fn states(items: Vec<Value>) -> Value {
    json!({ "type": "messageStates", "items": items })
}

fn unknown(id: &str) -> Value {
    json!({ "id": id, "state": "unknown" })
}

/// One message as the phone sees it.
fn view(e: &Entry) -> Value {
    let (state, reason) = match &e.state {
        State::Saved => ("computer", None),
        State::Held { why } => ("held", Some(why.wire())),
        State::Typing => ("typing", None),
        State::Typed { .. } => ("typed", None),
        State::With => ("with", None),
        State::Unsure { starting, .. } => ("unsure", starting.then_some(NEVER_READY)),
        State::Failed { reason } => ("failed", Some(reason.as_str())),
        State::Withdrawn => ("withdrawn", None),
    };
    let mut v = json!({
        "id": e.id,
        "state": state,
        "canWithdraw": matches!(e.state, State::Saved | State::Held { .. }),
        "canEnter": matches!(e.state, State::Unsure { can_enter: true, .. }),
        "canForce": e.state == State::Held { why: Hold::Asking },
    });
    let mut put = |k: &str, x: Option<Value>| {
        if let Some(x) = x {
            v[k] = x;
        }
    };
    put("reason", reason.map(|r| json!(r)));
    put("sessionId", e.session().map(|s| json!(s)));
    put("typedAt", e.typed_at.map(|t| json!(t)));
    put("rec", e.record.as_deref().map(|r| json!(r)));
    let confirmable = e.state == State::Typed { confirmable: true };
    put("confirmable", confirmable.then_some(json!(true)));
    v
}

/// Where a `message` is going, or why it cannot go anywhere.
fn target_of(m: &NewMessage) -> Result<Target, &'static str> {
    const NOWHERE: &str = "This message has nowhere to go.";
    let id_ok = (1..=64).contains(&m.id.len())
        && m.id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !id_ok {
        return Err(NOWHERE);
    }
    if m.text.len() > MAX_TEXT {
        return Err("This message is too long. Send it as a file.");
    }
    if m.text.trim().is_empty() && m.project_id.is_none() {
        return Err("There is nothing in this message.");
    }
    match (&m.session_id, &m.chat_id, &m.project_id) {
        (Some(id), None, None) => Ok(Target::Session { id: id.clone() }),
        (None, Some(id), None) => Ok(Target::Chat { id: id.clone() }),
        (None, None, Some(project)) => {
            let agent = m.agent.clone().unwrap_or_else(|| "claude".into());
            use crate::store::PersistedEnum;
            if AgentId::from_wire(&agent).is_none() {
                return Err("Your computer does not know that agent.");
            }
            Ok(Target::New {
                project_id: project.clone(),
                agent,
                name: m.name.clone().unwrap_or_default(),
                account: m.account.clone().unwrap_or_default(),
            })
        }
        _ => Err(NOWHERE),
    }
}

/// Take a message in. It is on disk before the answer says so; when it could not be written
/// the answer is `unknown`, which tells the phone to keep it and try again.
pub fn receive(
    inbox: &Inbox,
    device: &str,
    m: &NewMessage,
    is_private: impl Fn(&str) -> bool,
    now: u64,
) -> Value {
    let refused = |reason: &str| {
        states(vec![
            json!({ "id": m.id, "state": "failed", "reason": reason }),
        ])
    };
    if m.session_id.as_deref().is_some_and(is_private) {
        return refused(PRIVATE);
    }
    let target = match target_of(m) {
        Ok(t) => t,
        Err(why) => return refused(why),
    };
    match inbox.accept(device, &m.id, target, &m.text, now) {
        Ok((e, _)) => states(vec![view(&e)]),
        Err(e) => {
            crate::diag::error("phone", format!("a message could not be saved: {e}"));
            states(vec![unknown(&m.id)])
        }
    }
}

/// Where each of these messages is; one this computer has never seen is `unknown`.
pub fn known(inbox: &Inbox, device: &str, ids: &[String]) -> Value {
    let held = inbox.of(device, ids);
    states(
        ids.iter()
            .map(|id| {
                held.iter()
                    .find(|e| e.id == *id)
                    .map_or_else(|| unknown(id), view)
            })
            .collect(),
    )
}

/// What he chose for a message. (`enter` needs the terminal: [`Worker::press_enter`].)
pub fn act(inbox: &Inbox, device: &str, id: &str, act: &str, now: u64) -> Value {
    let ids = [id.to_string()];
    let done = match act {
        "withdraw" => inbox.withdraw(device, id, now).map(|_| ()),
        "force" => inbox.force(device, id, now).map(|_| ()),
        "again" => inbox.decide(device, id, State::Saved, now),
        "fine" => inbox.decide(device, id, State::Typed { confirmable: false }, now),
        _ => Ok(()),
    };
    if let Err(e) = done {
        crate::diag::error("phone", format!("a message could not be changed: {e}"));
    }
    known(inbox, device, &ids)
}

/// What one connection has been told, so it hears each change of its messages once.
#[derive(Default)]
pub struct Pushes {
    told: HashMap<String, Value>,
    generation: u64,
}

impl Pushes {
    /// A `messageStates` frame that went out: its messages are this connection's from now on.
    pub fn sent(&mut self, frame: &Value) {
        for item in frame["items"].as_array().into_iter().flatten() {
            if let Some(id) = item["id"].as_str() {
                self.told.insert(id.to_string(), item.clone());
            }
        }
    }

    /// What changed since the last look.
    pub fn due(&mut self, inbox: &Inbox, device: &str) -> Option<Value> {
        let generation = inbox.generation();
        if self.told.is_empty() || generation == self.generation {
            return None;
        }
        self.generation = generation;
        let ids: Vec<String> = self.told.keys().cloned().collect();
        let news: Vec<Value> = inbox
            .of(device, &ids)
            .iter()
            .map(view)
            .filter(|v| self.told.get(v["id"].as_str().unwrap_or("")) != Some(v))
            .collect();
        if news.is_empty() {
            return None;
        }
        let frame = states(news);
        self.sent(&frame);
        Some(frame)
    }
}

// ---- the worker ----

/// No answer from the window by now: whether it delivered is not known.
const ANSWER_LIMIT_MS: u64 = 60_000;
/// Quiet for this long after a message went in, with no trace of it: ask him.
const UNSEEN_LIMIT_MS: u64 = 30_000;
/// How long a write waits for someone who is typing. The queue comes round every second.
const TYPING_WAIT: Duration = Duration::from_millis(200);

/// What became of bytes meant for a terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wrote {
    Sent,
    /// Someone is typing there. Nothing was written.
    Held,
    /// There is no terminal. Nothing was written.
    Nothing,
    /// It broke while writing: how much arrived is not known.
    Broke,
}

pub fn write_to(pty: &PtyManager, session: &str, data: &str) -> Wrote {
    if !pty.has(session) {
        return Wrote::Nothing;
    }
    match pty.write_machine(session, data, TYPING_WAIT) {
        Ok(MachineWrite::Sent) => Wrote::Sent,
        Ok(MachineWrite::Held) => Wrote::Held,
        Err(_) => Wrote::Broke,
    }
}

/// Asks the main window to start a session with a message.
#[derive(Clone)]
pub struct Ask {
    /// Names the message in the window's answer.
    pub key: String,
    pub session_id: String,
    pub text: String,
    /// Its agent left: stop the shell it left behind first.
    pub restart: bool,
    /// The session's record, when the window does not have it yet.
    pub session: Option<Value>,
}

/// The window's answer to an [`Ask`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Answer {
    Delivered,
    /// It is running now, but the message did not go with the start.
    OnlyStarted,
    Failed(String),
}

/// What the worker needs from the rest of Conduit. `phone_world` is the real one.
pub trait World: Send + Sync {
    fn now(&self) -> u64;
    /// This phone may still use this computer.
    fn paired(&self, device: &str) -> bool;
    fn facts(&self, session: &str) -> Facts;
    fn agent(&self, session: &str) -> AgentId;
    /// Since when its agent has been doing nothing; `None` while it works or asks.
    fn quiet_since(&self, session: &str) -> Option<u64>;
    /// Whether something other than a shell runs in its terminal, from the process list.
    /// `None`: that cannot be told now.
    fn pane(&self, session: &str) -> Option<bool>;
    fn write(&self, session: &str, data: &str) -> Wrote;
    fn pause(&self, d: Duration);
    /// A message is about to go in: what the person says from here on is evidence.
    fn mark(&self, session: &str);
    /// What the person has said there since the first mark.
    fn said(&self, session: &str) -> Vec<Value>;
    fn forget_all_but(&self, sessions: &HashSet<String>);
    /// There is a window to start a session, and it listens.
    fn window(&self) -> bool;
    /// `false`: there is no window to ask.
    fn ask_window(&self, ask: Ask) -> bool;
    /// Takes one of the hour's new sessions.
    fn may_create(&self, device: &str) -> bool;
    /// The new session's id and record.
    fn create(&self, target: &Target, text: &str) -> Result<(String, Value), String>;
    /// `Type` = it can take a turn now (and one of the hour's turns was taken for it).
    fn chat_ready(&self, device: &str, chat: &str) -> Step;
    fn chat_send(&self, chat: &str, text: &str) -> Result<(), String>;
}

pub struct Worker {
    inbox: Arc<Inbox>,
    world: Arc<dyn World>,
}

/// Start the one thread that hands messages over. It sleeps until a message arrives or a
/// session's status moves, and looks every second only while a message is on its way.
pub fn start(
    inbox: Arc<Inbox>,
    world: Arc<dyn World>,
    fleet: Arc<crate::fleet::FleetState>,
) -> Arc<Worker> {
    let worker = Arc::new(Worker::new(inbox.clone(), world.clone()));
    let mine = worker.clone();
    let spawned = std::thread::Builder::new()
        .name("phone-delivery".into())
        .spawn(move || loop {
            let seen = fleet.change_count();
            // One message that trips something must not stop every other one for good.
            let pass = std::panic::AssertUnwindSafe(|| {
                let _ = inbox.prune(world.now());
                mine.pass()
            });
            let wait = std::panic::catch_unwind(pass).unwrap_or(Duration::from_secs(5));
            fleet.wait_changed(seen, wait);
        });
    if let Err(e) = spawned {
        crate::diag::error("phone", format!("messages cannot be delivered: {e}"));
    }
    worker
}

fn key_of(e: &Entry) -> String {
    format!("{}/{}", e.device, e.id)
}

impl Worker {
    pub fn new(inbox: Arc<Inbox>, world: Arc<dyn World>) -> Self {
        Self { inbox, world }
    }

    /// Do everything that can be done now; answers how long to sleep if nothing happens.
    pub fn pass(&self) -> Duration {
        let before = self.inbox.generation();
        for e in self.inbox.open() {
            if self.world.paired(&e.device) {
                self.follow(&e);
            } else {
                // nobody is left to ask about it, and it must not hold up his other phone
                self.set(&e, State::Withdrawn);
            }
        }
        for e in self.inbox.behind_another_phone() {
            self.set(&e, State::Held { why: Hold::Other });
        }
        for e in self.inbox.heads() {
            self.hand_over(&e);
        }
        let open = self.inbox.open();
        let sessions = open
            .iter()
            .filter_map(|e| e.session().map(str::to_string))
            .collect();
        self.world.forget_all_but(&sessions);
        if open.is_empty() {
            Duration::from_secs(3600)
        } else if self.inbox.generation() != before {
            // the next one in a queue may be able to go now
            Duration::from_millis(50)
        } else if open.iter().all(|e| matches!(e.state, State::Unsure { .. })) {
            Duration::from_secs(15)
        } else {
            Duration::from_secs(1)
        }
    }

    /// A write that fails leaves the message in the state it had, on disk and here, so the
    /// worst a full disk does is ask him about a message that arrived.
    fn set(&self, e: &Entry, state: State) {
        self.wrote(self.inbox.set(&e.device, &e.id, state, self.world.now()));
    }

    /// [`Self::set`], unless something else has happened to it since `e` was read.
    fn set_if_same(&self, e: &Entry, state: State) {
        let now = self.world.now();
        self.wrote(self.inbox.set_from(&e.device, &e.id, &e.state, state, now));
    }

    fn wrote(&self, done: std::io::Result<()>) {
        if let Err(err) = done {
            crate::diag::warn_once(
                "phone-inbox-write",
                "phone",
                format!("a message's state could not be saved: {err}"),
            );
        }
    }

    fn begin(&self, e: &Entry, rode_start: bool) -> bool {
        self.inbox
            .begin(&e.device, &e.id, rode_start, self.world.now())
            .unwrap_or(false)
    }

    /// A message that has gone in: did the agent take it?
    fn follow(&self, e: &Entry) {
        let now = self.world.now();
        let since = now.saturating_sub(e.changed_at);
        match e.state {
            State::Typing if since >= ANSWER_LIMIT_MS => self.set_if_same(
                e,
                State::Unsure {
                    can_enter: false,
                    starting: false,
                },
            ),
            State::Typed { .. } | State::Unsure { .. } => {}
            _ => return,
        }
        let Some(session) = e.session() else { return };
        let facts = self.world.facts(session);
        if !facts.exists || facts.private {
            // nothing left to look in, and its text must not stay here
            return self.set(e, State::Typed { confirmable: false });
        }
        let (Some(text), Some(typed_at)) = (e.text.as_deref(), e.typed_at) else {
            return;
        };
        let taken = self.inbox.records();
        if let Some(rec) = found(&self.world.said(session), text, typed_at, &taken) {
            let _ = self.inbox.confirm(&e.device, &e.id, &rec, now);
            return;
        }
        if !matches!(e.state, State::Typed { .. }) {
            return;
        }
        if let Some(d) = facts.loading {
            if d >= LOADING_LIMIT {
                self.set_if_same(
                    e,
                    State::Unsure {
                        can_enter: false,
                        starting: true,
                    },
                );
            }
            return;
        }
        let quiet = match self.world.quiet_since(session) {
            Some(q) => now.saturating_sub(q.max(e.changed_at)),
            None => return,
        };
        if quiet >= UNSEEN_LIMIT_MS {
            let can_enter = !e.rode_start && facts.process && !facts.ended;
            self.set_if_same(
                e,
                State::Unsure {
                    can_enter,
                    starting: false,
                },
            );
        }
    }

    fn hand_over(&self, e: &Entry) {
        let Some(text) = e.text.as_deref() else {
            return;
        };
        if let Target::Chat { id } = &e.target {
            return self.to_chat(e, id, text);
        }
        let Some(session) = e.session() else {
            return self.to_new_session(e, text);
        };
        let mut facts = Facts {
            forced: e.forced,
            ..self.world.facts(session)
        };
        let mut step = decide(&facts);
        if step == Step::Type && self.world.pane(session) == Some(false) {
            facts.ended = true;
            step = decide(&facts);
        } else if step == Step::Restart && self.world.pane(session) == Some(true) {
            step = Step::Hold(Hold::Busy);
        }
        if matches!(step, Step::Start | Step::Restart) && e.starts >= MAX_STARTS {
            step = Step::Fail(NEVER_READY);
        }
        match step {
            Step::Hold(why) => self.set(e, State::Held { why }),
            Step::Fail(reason) => self.set(
                e,
                State::Failed {
                    reason: reason.into(),
                },
            ),
            Step::Start | Step::Restart => {
                self.start_with(e, session, text, step == Step::Restart, None)
            }
            Step::Type => self.type_it(e, session, text),
        }
    }

    /// The window started it, but the message has to be typed.
    fn only_started(&self, e: &Entry) {
        self.wrote(self.inbox.only_started(&e.device, &e.id, self.world.now()));
    }

    fn start_with(
        &self,
        e: &Entry,
        session: &str,
        text: &str,
        restart: bool,
        record: Option<Value>,
    ) {
        // a new session's message was taken before the session was made
        if record.is_none() && !self.begin(e, true) {
            return;
        }
        self.world.mark(session);
        let asked = self.world.ask_window(Ask {
            key: key_of(e),
            session_id: session.into(),
            text: text.into(),
            restart,
            session: record,
        });
        if !asked {
            self.set(e, State::Held { why: Hold::Window });
        }
    }

    fn type_it(&self, e: &Entry, session: &str, text: &str) {
        if text.trim().is_empty() {
            // he only asked for the session, and it runs: a bare Enter could answer a menu
            return self.set(e, State::With);
        }
        if !self.begin(e, false) {
            return;
        }
        self.world.mark(session);
        let wait = submit_delay(text);
        let data = if wait.is_zero() {
            crate::pty::paste_and_submit(text)
        } else {
            crate::pty::paste_only(text)
        };
        match self.world.write(session, &data) {
            Wrote::Sent => {}
            Wrote::Held => return self.set(e, State::Held { why: Hold::Typing }),
            Wrote::Nothing => return self.set(e, State::Saved),
            Wrote::Broke => {
                return self.set(
                    e,
                    State::Unsure {
                        can_enter: false,
                        starting: false,
                    },
                )
            }
        }
        if !wait.is_zero() {
            self.world.pause(wait);
            // at a shell prompt the Enter would run the message as a command
            let here = !self.world.facts(session).ended && self.world.pane(session) != Some(false);
            if !here || self.world.write(session, "\r") != Wrote::Sent {
                return self.set(
                    e,
                    State::Unsure {
                        can_enter: here,
                        starting: false,
                    },
                );
            }
        }
        self.set(e, self.typed(session, text));
    }

    fn typed(&self, session: &str, text: &str) -> State {
        State::Typed {
            confirmable: !text.trim().is_empty() && confirmable(self.world.agent(session), text),
        }
    }

    fn to_chat(&self, e: &Entry, chat: &str, text: &str) {
        match self.world.chat_ready(&e.device, chat) {
            Step::Hold(why) => self.set(e, State::Held { why }),
            Step::Fail(reason) => self.set(
                e,
                State::Failed {
                    reason: reason.into(),
                },
            ),
            _ => {
                if !self.begin(e, false) {
                    return;
                }
                match self.world.chat_send(chat, text) {
                    Ok(()) => self.set(e, State::With),
                    Err(reason) => self.set(e, State::Failed { reason }),
                }
            }
        }
    }

    fn to_new_session(&self, e: &Entry, text: &str) {
        if !self.world.window() {
            return self.set(e, State::Held { why: Hold::Window });
        }
        if !self.world.may_create(&e.device) {
            return self.set(e, State::Held { why: Hold::Limit });
        }
        if !self.begin(e, true) {
            return;
        }
        match self.world.create(&e.target, text) {
            Ok((session, record)) => {
                if let Err(err) = self.inbox.made_session(&e.device, &e.id, &session) {
                    crate::diag::error("phone", format!("a new session was not noted: {err}"));
                }
                self.start_with(e, &session, text, false, Some(record));
            }
            Err(reason) => self.set(e, State::Failed { reason }),
        }
    }

    /// The window has done (or not done) what an [`Ask`] asked.
    pub fn answered(&self, key: &str, answer: Answer) {
        let Some((device, id)) = key.split_once('/') else {
            return;
        };
        let Some(e) = self.inbox.of(device, &[id.to_string()]).pop() else {
            return;
        };
        // Unsure: it answered after the limit, and knowing beats not knowing.
        if !matches!(e.state, State::Typing | State::Unsure { .. }) || !e.rode_start {
            return;
        }
        let wordless = e.text.as_deref().is_some_and(|t| t.trim().is_empty());
        let state = match answer {
            // the session was all he asked for, and it is there
            Answer::Delivered | Answer::OnlyStarted if wordless => State::With,
            Answer::Delivered => match (e.session(), e.text.as_deref()) {
                (Some(session), Some(text)) => self.typed(session, text),
                _ => State::Typed { confirmable: false },
            },
            Answer::OnlyStarted => return self.only_started(&e),
            Answer::Failed(reason) => State::Failed { reason },
        };
        self.set(&e, state);
    }

    /// He says the text is sitting on the agent's line: send it. Refused (it stays Unsure)
    /// while anything there could be answered by an Enter.
    pub fn press_enter(&self, device: &str, id: &str) -> Value {
        let ids = [id.to_string()];
        if let Some(e) = self.inbox.of(device, &ids).pop() {
            if let (
                State::Unsure {
                    can_enter: true, ..
                },
                Some(session),
                Some(text),
            ) = (&e.state, e.session(), e.text.as_deref())
            {
                if decide(&self.world.facts(session)) == Step::Type
                    && self.world.pane(session) != Some(false)
                    && self.world.write(session, "\r") == Wrote::Sent
                {
                    self.set(&e, self.typed(session, text));
                }
            }
        }
        known(&self.inbox, device, &ids)
    }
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
        // measured: on several lines it still runs, recorded in the form of a command
        for t in ["/review\nthe last commit", "/plan\n\n- one\n- two"] {
            assert!(!confirmable(AgentId::Claude, t), "{t}");
        }
        for t in [
            "/home/me/notes.txt is wrong",
            "/etc/hosts\nlook at it",
            "/ 2",
        ] {
            assert!(confirmable(AgentId::Claude, t), "{t}");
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

    // ---- frames ----

    use std::sync::Mutex;

    fn inbox() -> (Arc<Inbox>, std::path::PathBuf) {
        let d = std::env::temp_dir().join(format!("conduit-deliver-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        let path = d.join("phone-inbox.json");
        (Arc::new(Inbox::load(path.clone())), path)
    }
    fn msg(id: &str, session: &str, text: &str) -> NewMessage {
        NewMessage {
            id: id.into(),
            text: text.into(),
            session_id: Some(session.into()),
            ..Default::default()
        }
    }
    fn item(frame: &Value) -> &Value {
        assert_eq!(frame["type"], "messageStates");
        &frame["items"][0]
    }

    #[test]
    fn a_message_is_on_disk_before_it_is_acknowledged() {
        let (i, path) = inbox();
        let f = receive(&i, "phone", &msg("m1", "s", "hello there"), |_| false, T);
        assert_eq!(
            *item(&f),
            json!({ "id": "m1", "state": "computer", "sessionId": "s",
                    "canWithdraw": true, "canEnter": false, "canForce": false })
        );
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .contains("hello there"));
        // the disk is gone: it must NOT be told it arrived, so it keeps it and tries again
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
        let f = receive(&i, "phone", &msg("m2", "s", "x"), |_| false, T);
        assert_eq!(item(&f)["state"], "unknown");
        assert_eq!(i.of("phone", &["m2".into()]).len(), 0);
    }

    /// The phone says "waiting for the agent's next step" for one, and lets the other go.
    #[test]
    fn a_typed_message_says_whether_the_agents_record_can_still_show_it() {
        let (i, _) = inbox();
        for (id, confirmable) in [("m1", true), ("m2", false)] {
            receive(&i, "phone", &msg(id, "s", "x"), |_| false, T);
            i.set("phone", id, State::Typed { confirmable }, T).unwrap();
            let f = known(&i, "phone", &[id.into()]);
            assert_eq!(item(&f)["state"], "typed");
            assert_eq!(item(&f)["confirmable"] == true, confirmable);
        }
    }

    #[test]
    fn a_private_session_is_refused_and_nothing_is_stored() {
        let (i, path) = inbox();
        let f = receive(
            &i,
            "phone",
            &msg("m1", "secret", "a private thought"),
            |s| s == "secret",
            T,
        );
        assert_eq!(item(&f)["state"], "failed");
        assert_eq!(item(&f)["reason"], PRIVATE);
        assert!(!path.exists());
        assert!(!f.to_string().contains("thought"));
    }

    #[test]
    fn a_message_over_256_kib_is_refused() {
        let (i, _) = inbox();
        let f = receive(
            &i,
            "phone",
            &msg("m1", "s", &"x".repeat(MAX_TEXT)),
            |_| false,
            T,
        );
        assert_eq!(item(&f)["state"], "computer");
        let f = receive(
            &i,
            "phone",
            &msg("m2", "s", &"x".repeat(MAX_TEXT + 1)),
            |_| false,
            T,
        );
        assert_eq!(item(&f)["state"], "failed");
        assert!(i.of("phone", &["m2".into()]).is_empty());
    }

    #[test]
    fn a_message_needs_one_place_to_go_and_something_to_say() {
        let (i, _) = inbox();
        let state = |m: &NewMessage| item(&receive(&i, "phone", m, |_| false, T))["state"].clone();
        let nowhere = NewMessage {
            id: "a".into(),
            text: "x".into(),
            ..Default::default()
        };
        assert_eq!(state(&nowhere), "failed");
        let two = NewMessage {
            chat_id: Some("c".into()),
            ..msg("b", "s", "x")
        };
        assert_eq!(state(&two), "failed");
        assert_eq!(state(&msg("c", "s", "  \n ")), "failed");
        for id in ["", "../x", &"a".repeat(65)] {
            assert_eq!(state(&msg(id, "s", "x")), "failed", "{id}");
        }
        // a new session may start with nothing said; under an agent nobody has it may not
        let idle = NewMessage {
            id: "d".into(),
            project_id: Some("p".into()),
            ..Default::default()
        };
        assert_eq!(state(&idle), "computer");
        let odd = NewMessage {
            id: "e".into(),
            agent: Some("gpt9".into()),
            ..idle
        };
        assert_eq!(state(&odd), "failed");
    }

    #[test]
    fn an_unknown_id_is_unknown() {
        let (i, _) = inbox();
        receive(&i, "phone", &msg("m1", "s", "x"), |_| false, T);
        let f = known(&i, "phone", &["m1".into(), "m2".into()]);
        assert_eq!(f["items"][0]["state"], "computer");
        assert_eq!(f["items"][1], json!({ "id": "m2", "state": "unknown" }));
        // another phone's message is nobody's business
        assert_eq!(
            item(&known(&i, "tablet", &["m1".into()]))["state"],
            "unknown"
        );
    }

    #[test]
    fn withdraw_is_refused_once_typing_began() {
        let (i, _) = inbox();
        receive(&i, "phone", &msg("m1", "s", "x"), |_| false, T);
        receive(&i, "phone", &msg("m2", "t", "x"), |_| false, T);
        let f = act(&i, "phone", "m1", "withdraw", T);
        assert_eq!(item(&f)["state"], "withdrawn");
        i.begin("phone", "m2", false, T).unwrap();
        let f = act(&i, "phone", "m2", "withdraw", T);
        assert_eq!(item(&f)["state"], "typing");
        assert_eq!(item(&f)["canWithdraw"], false);
    }

    #[test]
    fn a_connection_hears_each_change_of_its_own_messages_once() {
        let (i, _) = inbox();
        let mut p = Pushes::default();
        assert_eq!(p.due(&i, "phone"), None);
        let f = receive(&i, "phone", &msg("m1", "s", "x"), |_| false, T);
        p.sent(&f);
        assert_eq!(p.due(&i, "phone"), None, "it was just answered");
        i.set("phone", "m1", State::Held { why: Hold::Asking }, T)
            .unwrap();
        receive(&i, "tablet", &msg("z", "s", "x"), |_| false, T);
        let f = p.due(&i, "phone").unwrap();
        assert_eq!(f["items"].as_array().unwrap().len(), 1);
        assert_eq!(item(&f)["state"], "held");
        assert_eq!(item(&f)["reason"], "asking");
        assert_eq!(item(&f)["canForce"], true);
        assert_eq!(p.due(&i, "phone"), None);
    }

    // ---- the worker ----

    /// Something that happens while the worker waits between the text and its Enter.
    type Between = Box<dyn Fn(&Desk) + Send>;

    /// A world with one real terminal behind it, and everything else as the test says.
    struct Desk {
        pty: PtyManager,
        facts: Mutex<Facts>,
        agent: Mutex<AgentId>,
        now: Mutex<u64>,
        quiet: Mutex<Option<u64>>,
        said: Mutex<Vec<Value>>,
        asked: Mutex<Vec<Ask>>,
        chat_busy: Mutex<bool>,
        chat_said: Mutex<Vec<String>>,
        spawns: Mutex<
            std::collections::HashMap<String, std::collections::VecDeque<std::time::Instant>>,
        >,
        /// Runs between the paste and the Enter.
        between: Mutex<Option<Between>>,
        pane: Mutex<Option<bool>>,
        /// Phones this computer has let go of.
        gone: Mutex<Vec<String>>,
    }
    impl Desk {
        fn new() -> Arc<Self> {
            Arc::new(Desk {
                pty: PtyManager::new(),
                facts: Mutex::new(ready()),
                agent: Mutex::new(AgentId::Claude),
                now: Mutex::new(T),
                quiet: Mutex::new(Some(0)),
                said: Mutex::default(),
                asked: Mutex::default(),
                chat_busy: Mutex::default(),
                chat_said: Mutex::default(),
                spawns: Mutex::default(),
                between: Mutex::default(),
                pane: Mutex::new(Some(true)),
                gone: Mutex::default(),
            })
        }
        fn tick(&self, ms: u64) {
            *self.now.lock().unwrap() += ms;
        }
    }
    impl World for Desk {
        fn now(&self) -> u64 {
            *self.now.lock().unwrap()
        }
        fn paired(&self, device: &str) -> bool {
            !self.gone.lock().unwrap().iter().any(|d| d == device)
        }
        fn facts(&self, _: &str) -> Facts {
            *self.facts.lock().unwrap()
        }
        fn agent(&self, _: &str) -> AgentId {
            *self.agent.lock().unwrap()
        }
        fn quiet_since(&self, _: &str) -> Option<u64> {
            *self.quiet.lock().unwrap()
        }
        fn pane(&self, _: &str) -> Option<bool> {
            *self.pane.lock().unwrap()
        }
        fn write(&self, session: &str, data: &str) -> Wrote {
            write_to(&self.pty, session, data)
        }
        fn pause(&self, _: Duration) {
            if let Some(f) = self.between.lock().unwrap().as_ref() {
                f(self)
            }
        }
        fn mark(&self, _: &str) {}
        fn said(&self, _: &str) -> Vec<Value> {
            self.said.lock().unwrap().clone()
        }
        fn forget_all_but(&self, _: &HashSet<String>) {}
        fn window(&self) -> bool {
            self.facts.lock().unwrap().window
        }
        fn ask_window(&self, ask: Ask) -> bool {
            self.asked.lock().unwrap().push(ask);
            true
        }
        fn may_create(&self, device: &str) -> bool {
            crate::bridge::take_spawn_slot(&self.spawns, device)
        }
        fn create(&self, _: &Target, _: &str) -> Result<(String, Value), String> {
            Ok(("s9".into(), json!({ "id": "s9" })))
        }
        fn chat_ready(&self, _: &str, _: &str) -> Step {
            if *self.chat_busy.lock().unwrap() {
                Step::Hold(Hold::Turn)
            } else {
                Step::Type
            }
        }
        fn chat_send(&self, _: &str, text: &str) -> Result<(), String> {
            self.chat_said.lock().unwrap().push(text.into());
            Ok(())
        }
    }

    /// A terminal that hands back exactly the bytes it was given.
    #[cfg(unix)]
    fn terminal(d: &Desk) -> std::sync::mpsc::Receiver<String> {
        let rx = d.pty.insert_test_session(
            "s",
            &["/bin/sh", "-c", "stty raw -echo; printf ready; exec cat"],
        );
        assert_eq!(read_for(&rx, "ready"), "ready");
        rx
    }
    /// Everything that comes back until `end` is seen (or 2 s).
    #[cfg(unix)]
    fn read_for(rx: &std::sync::mpsc::Receiver<String>, end: &str) -> String {
        let until = std::time::Instant::now() + Duration::from_secs(2);
        let mut got = String::new();
        while !got.ends_with(end) && std::time::Instant::now() < until {
            if let Ok(s) = rx.recv_timeout(Duration::from_millis(50)) {
                got.push_str(&s);
            }
        }
        got
    }
    #[cfg(unix)]
    fn nothing_arrives(rx: &std::sync::mpsc::Receiver<String>) {
        assert_eq!(rx.recv_timeout(Duration::from_millis(150)).ok(), None);
    }

    fn worker(d: &Arc<Desk>) -> (Worker, Arc<Inbox>) {
        let (i, _) = inbox();
        (Worker::new(i.clone(), d.clone()), i)
    }
    fn send(i: &Inbox, id: &str, text: &str) {
        receive(i, "phone", &msg(id, "s", text), |_| false, T);
    }
    fn entry(i: &Inbox, id: &str) -> Entry {
        i.of("phone", &[id.into()]).remove(0)
    }
    fn state(i: &Inbox, id: &str) -> State {
        entry(i, id).state
    }
    const TYPED: State = State::Typed { confirmable: true };

    #[cfg(unix)]
    #[test]
    fn text_and_enter_arrive_as_one_message_on_several_lines() {
        let d = Desk::new();
        let rx = terminal(&d);
        let (w, i) = worker(&d);
        send(&i, "m1", "one\ntwo\nthree");
        // the same frame again, as after a dropped link
        send(&i, "m1", "one\ntwo\nthree");
        w.pass();
        w.pass();
        assert_eq!(
            read_for(&rx, "\r"),
            "\u{1b}[200~one\ntwo\nthree\u{1b}[201~\r"
        );
        nothing_arrives(&rx);
        assert_eq!(state(&i, "m1"), TYPED);
    }

    #[cfg(unix)]
    #[test]
    fn nothing_is_typed_while_a_question_is_up() {
        let d = Desk::new();
        let rx = terminal(&d);
        let (w, i) = worker(&d);
        d.facts.lock().unwrap().asking = true;
        send(&i, "m1", "hello");
        w.pass();
        nothing_arrives(&rx);
        assert_eq!(state(&i, "m1"), State::Held { why: Hold::Asking });
        // it goes by itself when the question is answered
        d.facts.lock().unwrap().asking = false;
        w.pass();
        assert!(read_for(&rx, "\r").contains("hello"));
        // and when he says to send it anyway
        d.facts.lock().unwrap().asking = true;
        send(&i, "m2", "world");
        w.pass();
        act(&i, "phone", "m2", "force", T);
        w.pass();
        assert!(read_for(&rx, "\r").contains("world"));
    }

    #[cfg(unix)]
    #[test]
    fn an_agent_that_exits_before_the_enter_gets_no_enter() {
        let d = Desk::new();
        let rx = terminal(&d);
        let (w, i) = worker(&d);
        *d.between.lock().unwrap() = Some(Box::new(|d| *d.pane.lock().unwrap() = Some(false)));
        send(&i, "m1", "look @.conduit-uploads/a.png");
        w.pass();
        let got = read_for(&rx, "\u{1b}[201~");
        assert!(got.ends_with("\u{1b}[201~"), "{got:?}");
        nothing_arrives(&rx);
        assert_eq!(
            state(&i, "m1"),
            State::Unsure {
                can_enter: false,
                starting: false
            }
        );
    }

    /// The hooks said nothing (Conduit was restarted since), but the pane is a bare shell.
    #[test]
    fn a_shell_with_no_agent_in_it_is_never_typed_into() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        *d.pane.lock().unwrap() = Some(false);
        send(&i, "m1", "rm -rf build");
        w.pass();
        let asked = d.asked.lock().unwrap();
        assert_eq!(asked.len(), 1);
        assert!(asked[0].restart);
        assert_eq!(state(&i, "m1"), State::Typing);
    }

    #[test]
    fn a_stopped_session_is_the_windows_to_start_and_its_answer_settles_it() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        d.facts.lock().unwrap().process = false;
        send(&i, "m1", "hello");
        w.pass();
        w.pass();
        let ask = {
            let mut asked = d.asked.lock().unwrap();
            assert_eq!(asked.len(), 1, "asked once");
            asked.remove(0)
        };
        assert_eq!(
            (ask.session_id.as_str(), ask.text.as_str(), ask.restart),
            ("s", "hello", false)
        );
        w.answered(&ask.key, Answer::Delivered);
        assert_eq!(state(&i, "m1"), TYPED);
        assert!(entry(&i, "m1").rode_start);
    }

    #[test]
    fn an_agent_that_takes_no_first_message_is_typed_into_once_it_is_up() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        d.facts.lock().unwrap().process = false;
        send(&i, "m1", "hello");
        w.pass();
        let key = d.asked.lock().unwrap()[0].key.clone();
        w.answered(&key, Answer::OnlyStarted);
        d.facts.lock().unwrap().process = true;
        d.facts.lock().unwrap().loading = Some(Duration::from_secs(2));
        w.pass();
        assert_eq!(state(&i, "m1"), State::Held { why: Hold::Loading });
        assert_eq!(d.asked.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_start_that_failed_says_why() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        d.facts.lock().unwrap().process = false;
        send(&i, "m1", "hello");
        w.pass();
        let key = d.asked.lock().unwrap()[0].key.clone();
        w.answered(&key, Answer::Failed("The folder is gone.".into()));
        assert_eq!(
            state(&i, "m1"),
            State::Failed {
                reason: "The folder is gone.".into()
            }
        );
        // an answer nobody waits for changes nothing
        w.answered(&key, Answer::Delivered);
        assert!(matches!(state(&i, "m1"), State::Failed { .. }));
        w.answered("nonsense", Answer::Delivered);
    }

    #[test]
    fn a_window_that_never_answers_leaves_it_unsure_and_a_late_answer_still_counts() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        d.facts.lock().unwrap().process = false;
        send(&i, "m1", "hello");
        w.pass();
        let key = d.asked.lock().unwrap()[0].key.clone();
        d.tick(59_000);
        w.pass();
        assert_eq!(state(&i, "m1"), State::Typing);
        d.tick(1_000);
        w.pass();
        assert!(matches!(
            state(&i, "m1"),
            State::Unsure {
                can_enter: false,
                ..
            }
        ));
        w.answered(&key, Answer::Delivered);
        assert_eq!(state(&i, "m1"), TYPED);
    }

    #[test]
    fn a_message_left_typing_by_a_crash_is_looked_for_then_unsure_never_retyped() {
        let d = Desk::new();
        let (i, path) = inbox();
        send(&i, "m1", "yes");
        send(&i, "m2", "later");
        i.begin("phone", "m1", false, T).unwrap();
        // Conduit was killed here
        let i = Arc::new(Inbox::load(path));
        let w = Worker::new(i.clone(), d.clone());
        w.pass();
        assert!(matches!(
            state(&i, "m1"),
            State::Unsure {
                can_enter: false,
                ..
            }
        ));
        assert_eq!(
            state(&i, "m2"),
            State::Saved,
            "later ones wait for his choice"
        );
        assert!(d.asked.lock().unwrap().is_empty());
        // it turns up in the record after all
        d.said.lock().unwrap().push(said("r1", AT, "yes"));
        w.pass();
        assert_eq!(state(&i, "m1"), State::With);
        assert_eq!(item(&known(&i, "phone", &["m1".into()]))["rec"], "r1");
    }

    #[test]
    fn thirty_quiet_seconds_without_a_trace_is_unsure() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        d.facts.lock().unwrap().process = false;
        send(&i, "m1", "hello");
        w.pass();
        let key = d.asked.lock().unwrap()[0].key.clone();
        w.answered(&key, Answer::Delivered);
        d.facts.lock().unwrap().process = true;
        // working: it will take the message at its next step, however long that is
        *d.quiet.lock().unwrap() = None;
        d.tick(600_000);
        w.pass();
        assert_eq!(state(&i, "m1"), TYPED);
        // it went quiet just now
        *d.quiet.lock().unwrap() = Some(T + 600_000);
        d.tick(29_000);
        w.pass();
        assert_eq!(state(&i, "m1"), TYPED);
        d.tick(1_000);
        w.pass();
        // it came with the start, so there is no half-typed text for an Enter to send
        assert_eq!(
            state(&i, "m1"),
            State::Unsure {
                can_enter: false,
                starting: false
            }
        );
    }

    #[test]
    fn an_agent_stuck_before_its_first_prompt_says_so() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        d.facts.lock().unwrap().process = false;
        send(&i, "m1", "hello");
        w.pass();
        let key = d.asked.lock().unwrap()[0].key.clone();
        w.answered(&key, Answer::Delivered);
        {
            let mut f = d.facts.lock().unwrap();
            f.process = true;
            f.loading = Some(Duration::from_secs(45));
        }
        d.tick(45_000);
        w.pass();
        assert_eq!(state(&i, "m1"), TYPED);
        d.facts.lock().unwrap().loading = Some(LOADING_LIMIT);
        d.tick(15_000);
        w.pass();
        let f = known(&i, "phone", &["m1".into()]);
        assert_eq!(item(&f)["state"], "unsure");
        assert_eq!(item(&f)["reason"], NEVER_READY);
    }

    #[cfg(unix)]
    #[test]
    fn what_he_can_do_about_an_unsure_message() {
        let d = Desk::new();
        let rx = terminal(&d);
        let (w, i) = worker(&d);
        send(&i, "m1", "hello");
        w.pass();
        read_for(&rx, "\r");
        d.tick(30_000);
        w.pass();
        assert_eq!(
            state(&i, "m1"),
            State::Unsure {
                can_enter: true,
                starting: false
            }
        );
        // Press Enter: only the Enter, and not while a menu shows
        d.facts.lock().unwrap().asking = true;
        w.press_enter("phone", "m1");
        nothing_arrives(&rx);
        d.facts.lock().unwrap().asking = false;
        w.press_enter("phone", "m1");
        assert_eq!(read_for(&rx, "\r"), "\r");
        assert_eq!(state(&i, "m1"), TYPED);
        // it gets its 30 s again
        d.tick(29_000);
        w.pass();
        assert_eq!(state(&i, "m1"), TYPED);
        d.tick(1_000);
        w.pass();
        // Send again: the whole message
        act(&i, "phone", "m1", "again", d.now());
        w.pass();
        assert!(read_for(&rx, "\r").contains("hello"));
        d.tick(30_000);
        w.pass();
        // It's fine: settled, and its text is gone
        let f = act(&i, "phone", "m1", "fine", d.now());
        assert_eq!(item(&f)["state"], "typed");
        assert_eq!(entry(&i, "m1").text, None);
    }

    #[test]
    fn the_eleventh_new_session_of_the_hour_is_held() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        for n in 1..=11 {
            let m = NewMessage {
                id: format!("m{n}"),
                text: "build".into(),
                project_id: Some("p".into()),
                ..Default::default()
            };
            receive(&i, "phone", &m, |_| false, T);
        }
        w.pass();
        assert_eq!(d.asked.lock().unwrap().len(), 10);
        assert_eq!(state(&i, "m11"), State::Held { why: Hold::Limit });
        let e = entry(&i, "m1");
        assert_eq!(
            (e.state.clone(), e.session_id.as_deref()),
            (State::Typing, Some("s9"))
        );
        assert_eq!(
            d.asked.lock().unwrap()[0].session,
            Some(json!({ "id": "s9" }))
        );
        assert_eq!(item(&known(&i, "phone", &["m1".into()]))["sessionId"], "s9");
    }

    /// A session he starts with no first message is done once it is there. As a message it
    /// would wait for a record that never comes, and "Send again" would be a bare Enter.
    #[cfg(unix)]
    #[test]
    fn a_new_session_with_no_words_is_done_once_it_has_started() {
        for answer in [Answer::Delivered, Answer::OnlyStarted] {
            let d = Desk::new();
            let (w, i) = worker(&d);
            let m = NewMessage {
                id: "m1".into(),
                project_id: Some("p".into()),
                ..Default::default()
            };
            receive(&i, "phone", &m, |_| false, T);
            w.pass();
            assert_eq!(state(&i, "m1"), State::Typing);
            w.answered("phone/m1", answer);
            assert_eq!(state(&i, "m1"), State::With);
        }
    }

    #[cfg(unix)]
    #[test]
    fn no_words_are_never_typed_into_a_session_that_runs() {
        let d = Desk::new();
        let rx = terminal(&d);
        let (w, i) = worker(&d);
        let m = NewMessage {
            id: "m1".into(),
            project_id: Some("p".into()),
            ..Default::default()
        };
        receive(&i, "phone", &m, |_| false, T);
        // its session is there and running, and nobody heard that it had started
        i.made_session("phone", "m1", "s").unwrap();
        w.pass();
        nothing_arrives(&rx);
        assert_eq!(state(&i, "m1"), State::With);
    }

    /// A session made before the window listens is one the window has never heard of: it then
    /// refused the message, because "that session no longer exists".
    #[test]
    fn no_session_is_made_until_the_window_can_start_it() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        d.facts.lock().unwrap().window = false;
        let m = NewMessage {
            id: "m1".into(),
            text: "build".into(),
            project_id: Some("p".into()),
            ..Default::default()
        };
        receive(&i, "phone", &m, |_| false, T);
        w.pass();
        assert_eq!(state(&i, "m1"), State::Held { why: Hold::Window });
        assert_eq!(entry(&i, "m1").session_id, None);
        assert!(d.spawns.lock().unwrap().is_empty(), "it used up a slot");

        d.facts.lock().unwrap().window = true;
        w.pass();
        assert_eq!(state(&i, "m1"), State::Typing);
        let asked = d.asked.lock().unwrap();
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].session, Some(json!({ "id": "s9" })));
    }

    #[test]
    fn a_general_chat_message_waits_for_the_turn_to_end() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        *d.chat_busy.lock().unwrap() = true;
        for (id, text) in [("m1", "first"), ("m2", "second")] {
            let m = NewMessage {
                id: id.into(),
                text: text.into(),
                chat_id: Some("c".into()),
                ..Default::default()
            };
            receive(&i, "phone", &m, |_| false, T);
        }
        w.pass();
        assert_eq!(state(&i, "m1"), State::Held { why: Hold::Turn });
        assert!(d.chat_said.lock().unwrap().is_empty());
        *d.chat_busy.lock().unwrap() = false;
        w.pass();
        assert_eq!(state(&i, "m1"), State::With);
        assert_eq!(state(&i, "m2"), State::Saved, "one turn at a time");
        w.pass();
        assert_eq!(*d.chat_said.lock().unwrap(), ["first", "second"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_slash_command_or_an_agent_the_phone_cannot_read_ends_at_typed_never_unsure() {
        let d = Desk::new();
        let rx = terminal(&d);
        let (w, i) = worker(&d);
        send(&i, "m1", "/compact");
        w.pass();
        assert!(read_for(&rx, "\r").contains("/compact"));
        *d.agent.lock().unwrap() = AgentId::Codex;
        send(&i, "m2", "hello");
        w.pass();
        d.tick(3_600_000);
        w.pass();
        for id in ["m1", "m2"] {
            assert_eq!(state(&i, id), State::Typed { confirmable: false }, "{id}");
            assert_eq!(entry(&i, id).text, None, "{id}");
        }
    }

    #[test]
    fn a_session_that_is_removed_or_made_private_takes_the_text_with_it() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        d.facts.lock().unwrap().process = false;
        for (id, change) in [
            ("m1", Facts::default()),
            (
                "m2",
                Facts {
                    private: true,
                    ..ready()
                },
            ),
        ] {
            *d.facts.lock().unwrap() = Facts {
                process: false,
                ..ready()
            };
            send(&i, id, "a private thought");
            w.pass();
            let key = d.asked.lock().unwrap().pop().unwrap().key;
            w.answered(&key, Answer::Delivered);
            *d.facts.lock().unwrap() = change;
            w.pass();
            assert_eq!(entry(&i, id).text, None, "{id}");
        }
    }

    #[test]
    fn a_phone_that_was_removed_can_no_longer_send_anything() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        d.facts.lock().unwrap().asking = true;
        send(&i, "m1", "hello");
        w.pass();
        d.gone.lock().unwrap().push("phone".into());
        d.facts.lock().unwrap().asking = false;
        w.pass();
        assert_eq!(state(&i, "m1"), State::Withdrawn);
    }

    /// Reinstalling the phone app makes it a new phone. The old one's unsure message then
    /// had nobody who could answer it, and everything he sent to that chat waited behind it.
    #[cfg(unix)]
    #[test]
    fn a_removed_phones_unsure_message_does_not_hold_up_the_next_phone() {
        let d = Desk::new();
        let rx = terminal(&d);
        let (w, i) = worker(&d);
        send(&i, "m1", "hello");
        w.pass();
        read_for(&rx, "\r");
        d.tick(30_000);
        w.pass();
        assert!(matches!(state(&i, "m1"), State::Unsure { .. }));
        receive(
            &i,
            "new phone",
            &msg("n1", "s", "are you there"),
            |_| false,
            T,
        );
        w.pass();
        nothing_arrives(&rx);
        // while the first phone is still his, the second one says what it waits for
        let f = known(&i, "new phone", &["n1".into()]);
        assert_eq!(item(&f)["state"], "held");
        assert_eq!(item(&f)["reason"], "other");
        d.gone.lock().unwrap().push("phone".into());
        w.pass();
        w.pass();
        assert!(read_for(&rx, "\r").contains("are you there"));
        assert_eq!(state(&i, "m1"), State::Withdrawn);
    }

    /// He deletes a waiting message while another one is being typed.
    #[cfg(unix)]
    #[test]
    fn a_message_taken_back_during_a_pass_does_not_come_back() {
        let d = Desk::new();
        let _rx = terminal(&d);
        let (w, i) = worker(&d);
        *d.chat_busy.lock().unwrap() = true;
        send(&i, "m1", "look @.conduit-uploads/a.png");
        let m = NewMessage {
            id: "c1".into(),
            text: "never mind".into(),
            chat_id: Some("chat".into()),
            ..Default::default()
        };
        receive(&i, "phone", &m, |_| false, T);
        let his = i.clone();
        *d.between.lock().unwrap() = Some(Box::new(move |_| {
            act(&his, "phone", "c1", "withdraw", T);
        }));
        w.pass();
        assert_eq!(state(&i, "c1"), State::Withdrawn);
    }

    /// An agent that runs `claude -p` as a tool shares its hooks with it, so that one's end
    /// is reported as the agent's own (measured). Restarting would kill the work under way.
    #[cfg(unix)]
    #[test]
    fn a_goodbye_while_something_still_runs_there_restarts_nothing() {
        let d = Desk::new();
        let rx = terminal(&d);
        let (w, i) = worker(&d);
        d.facts.lock().unwrap().ended = true;
        send(&i, "m1", "hello");
        w.pass();
        assert_eq!(state(&i, "m1"), State::Held { why: Hold::Busy });
        assert!(d.asked.lock().unwrap().is_empty());
        nothing_arrives(&rx);
        // the agent went on: its next tool call says so
        d.facts.lock().unwrap().ended = false;
        w.pass();
        assert!(read_for(&rx, "\r").contains("hello"));
        // it really left, or nobody can tell: the goodbye stands
        for (id, pane) in [("m2", Some(false)), ("m3", None)] {
            d.facts.lock().unwrap().ended = true;
            *d.pane.lock().unwrap() = pane;
            send(&i, id, "hello");
            w.pass();
            let ask = d.asked.lock().unwrap().pop().unwrap();
            assert!(ask.restart, "{id}");
            w.answered(&ask.key, Answer::Delivered);
        }
    }

    #[test]
    fn an_agent_that_never_stays_up_is_given_up() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        *d.agent.lock().unwrap() = AgentId::Gemini;
        *d.pane.lock().unwrap() = Some(false);
        send(&i, "m1", "hello");
        for _ in 0..2 {
            w.pass();
            let ask = d.asked.lock().unwrap().pop().expect("started again");
            w.answered(&ask.key, Answer::OnlyStarted);
        }
        w.pass();
        assert!(d.asked.lock().unwrap().is_empty());
        assert_eq!(
            state(&i, "m1"),
            State::Failed {
                reason: NEVER_READY.into()
            }
        );
    }

    #[test]
    fn the_worker_sleeps_when_there_is_nothing_to_do() {
        let d = Desk::new();
        let (w, i) = worker(&d);
        assert!(w.pass() >= Duration::from_secs(600));
        d.facts.lock().unwrap().asking = true;
        send(&i, "m1", "hello");
        w.pass();
        assert_eq!(w.pass(), Duration::from_secs(1));
    }
}
