//! `phone_delivery`'s view of the real Conduit: what a session is doing, its terminal, its
//! agent's own record, the window, and the general chats. No rule lives here.

use crate::agent::AgentId;
use crate::agy_transcript::Tail as AgyTail;
use crate::bridge::BridgeController;
use crate::bridge_view::TailCursor;
use crate::fleet::FleetState;
use crate::phone_delivery::{life, Ask, Facts, Step, World, Wrote, GONE};
use crate::phone_inbox::{Hold, Target};
use crate::pty::PtyManager;
use crate::store::Store;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// The event the main window starts a session on.
pub const DELIVER_EVENT: &str = "phone-deliver";

/// Whether the main window is listening for [`DELIVER_EVENT`] with its sessions loaded. An
/// event sent before that is heard by nobody, and a phone reconnects sooner than a window
/// draws: after an update the first waiting message was lost there every time.
#[derive(Default)]
pub struct WindowListens(AtomicBool);

impl WindowListens {
    pub fn set(&self, listens: bool) {
        self.0.store(listens, Ordering::SeqCst);
    }

    fn now(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}
/// What one session's person has said, kept while a message there is open.
const SAID_MAX: usize = 500;

/// Reading one agent's record as it grows.
enum Record {
    Claude {
        conversation: String,
        path: Option<PathBuf>,
        cursor: TailCursor,
        said: Vec<Value>,
    },
    Agy(AgyTail),
    /// Not one whose record is read.
    Closed,
}

pub struct AppWorld {
    app: AppHandle,
    store: Arc<Store>,
    pty: Arc<PtyManager>,
    fleet: Arc<FleetState>,
    bridge: Arc<BridgeController>,
    records: Mutex<HashMap<String, Record>>,
}

fn is_person(item: &Value) -> bool {
    item["kind"] == "bubble" && item["role"] == "user"
}

/// Keep to the conversation the session is in now.
fn follow(
    conversation: &mut String,
    path: &mut Option<PathBuf>,
    cursor: &mut TailCursor,
    now: &str,
    find: impl Fn(&str) -> Option<PathBuf>,
) {
    if now != conversation.as_str() {
        *conversation = now.to_string();
        *path = None;
    }
    if path.is_none() {
        *path = find(now);
        *cursor = TailCursor::default();
    }
}

impl AppWorld {
    pub fn new(app: AppHandle) -> Self {
        let state = |app: &AppHandle| {
            (
                app.state::<Arc<Store>>().inner().clone(),
                app.state::<Arc<PtyManager>>().inner().clone(),
                app.state::<Arc<FleetState>>().inner().clone(),
                app.state::<Arc<BridgeController>>().inner().clone(),
            )
        };
        let (store, pty, fleet, bridge) = state(&app);
        Self {
            app,
            store,
            pty,
            fleet,
            bridge,
            records: Mutex::default(),
        }
    }

    fn transcript(&self, session: &str, conversation: &str) -> Option<PathBuf> {
        crate::pty::session_projects_dir(&self.store, session)
            .and_then(|dir| crate::pty::transcript_path(conversation, &dir))
    }

    fn open_record(&self, session: &str, from_the_end: bool) -> Record {
        match self.store.session_agent(session) {
            AgentId::Claude => {
                let conversation = self.store.claude_conversation_id(session);
                let path = self.transcript(session, &conversation);
                let cursor = match &path {
                    Some(p) if from_the_end => TailCursor::at_end(p),
                    _ => TailCursor::default(),
                };
                Record::Claude {
                    conversation,
                    path,
                    cursor,
                    said: Vec::new(),
                }
            }
            AgentId::Antigravity => Record::Agy(AgyTail::new(session)),
            _ => Record::Closed,
        }
    }

    /// The window that starts sessions is there, and listening.
    fn window(&self) -> bool {
        self.app.get_webview_window("main").is_some() && self.app.state::<WindowListens>().now()
    }

    /// Something in Conduit is holding a question or a permission of this session.
    fn held_for_an_answer(&self, session: &str) -> bool {
        self.app
            .state::<Arc<crate::asks::Asks>>()
            .pending()
            .iter()
            .any(|a| a.session == session)
            || self
                .app
                .state::<Arc<crate::broker::Broker>>()
                .pending()
                .iter()
                .any(|p| p.session == session)
    }
}

impl World for AppWorld {
    fn now(&self) -> u64 {
        crate::fleet::now_ms()
    }

    fn paired(&self, device: &str) -> bool {
        self.bridge.may_use(device)
    }

    fn facts(&self, session: &str) -> Facts {
        let projects = self.store.list();
        let exists = projects
            .iter()
            .any(|p| p.sessions.iter().any(|s| s.id == session));
        if !exists {
            return Facts::default();
        }
        let status = self.fleet.full_status(session);
        let life = life(
            self.store.session_agent(session),
            self.pty.cold_since(session),
            status.as_ref(),
            self.now(),
        );
        let asking = status.as_ref().is_some_and(|s| {
            s.status == "needsInput"
                || (s.status == "running"
                    && s.activity
                        .as_deref()
                        .is_some_and(crate::status_rules::awaits_user))
        });
        Facts {
            exists,
            private: crate::bridge_view::session_is_private(&projects, session),
            process: self.pty.has(session),
            // a terminal tmux has not taken over yet cannot be typed into either
            loading: life
                .loading
                .or_else(|| (!self.pty.listening(session)).then_some(Duration::ZERO)),
            ended: life.ended,
            asking: asking || self.held_for_an_answer(session),
            consent: !crate::spawn_start_reasons(&self.store, session).is_empty(),
            person_typing: !self.pty.machine_wait(session).is_zero(),
            window: self.window(),
            forced: false,
        }
    }

    fn agent(&self, session: &str) -> AgentId {
        self.store.session_agent(session)
    }

    fn quiet_since(&self, session: &str) -> Option<u64> {
        if self.held_for_an_answer(session) {
            return None;
        }
        match self.fleet.full_status(session) {
            None => Some(0),
            Some(s) if s.status == "idle" || s.status == "done" => Some(s.updated_at),
            Some(_) => None,
        }
    }

    fn agent_in_pane(&self, session: &str) -> bool {
        let Some(root) = self.pty.session_root_pid(session) else {
            return true;
        };
        let procs = crate::agent_activity::process_table();
        // no list = not known, which is what every check said before this one existed
        procs.is_empty() || crate::agent_activity::has_running_command(&procs, root)
    }

    fn write(&self, session: &str, data: &str) -> Wrote {
        crate::phone_delivery::write_to(&self.pty, session, data)
    }

    fn pause(&self, d: Duration) {
        std::thread::sleep(d);
    }

    fn mark(&self, session: &str) {
        let mut records = self.records.lock().unwrap_or_else(|e| e.into_inner());
        if !records.contains_key(session) {
            records.insert(session.into(), self.open_record(session, true));
        }
    }

    fn said(&self, session: &str) -> Vec<Value> {
        let mut records = self.records.lock().unwrap_or_else(|e| e.into_inner());
        // Not marked: a message from before Conduit was restarted, so all of it is read once.
        let record = records
            .entry(session.into())
            .or_insert_with(|| self.open_record(session, false));
        match record {
            Record::Claude {
                conversation,
                path,
                cursor,
                said,
            } => {
                let now = self.store.claude_conversation_id(session);
                follow(conversation, path, cursor, &now, |c| {
                    self.transcript(session, c)
                });
                if let Some(p) = path {
                    let new = crate::bridge_view::read_new_lines(p, cursor)
                        .into_iter()
                        .filter(|l| l.contains("\"user\"") || l.contains("\"queued_command\""))
                        .flat_map(|l| crate::transcript::parse_line(&l))
                        .filter(is_person);
                    said.extend(new);
                    let over = said.len().saturating_sub(SAID_MAX);
                    said.drain(..over);
                }
                said.clone()
            }
            Record::Agy(tail) => {
                tail.poll(|| {
                    let cid = self.store.session_agent_conversation_id(session)?;
                    let cfg = self.store.session_account_config_dir(session);
                    let home = crate::agy_usage::resolve_agy_home(cfg.as_deref())?;
                    crate::agy_transcript::conversation_db(&home, &cid)
                });
                tail.items
                    .iter()
                    .filter(|i| is_person(i))
                    .cloned()
                    .collect()
            }
            Record::Closed => Vec::new(),
        }
    }

    fn forget_all_but(&self, sessions: &HashSet<String>) {
        self.records
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|s, _| sessions.contains(s));
    }

    fn ask_window(&self, ask: Ask) -> bool {
        let project = self
            .store
            .list()
            .into_iter()
            .find(|p| p.sessions.iter().any(|s| s.id == ask.session_id));
        let Some(project) = project else { return false };
        self.window()
            && self
                .app
                .emit_to(
                    "main",
                    DELIVER_EVENT,
                    json!({
                        "key": ask.key,
                        "projectId": project.id,
                        "sessionId": ask.session_id,
                        "text": ask.text,
                        "restart": ask.restart,
                        "session": ask.session,
                    }),
                )
                .is_ok()
    }

    fn may_create(&self, device: &str) -> bool {
        self.bridge.take_new_session(device)
    }

    fn create(&self, target: &Target, text: &str) -> Result<(String, Value), String> {
        let Target::New {
            project_id,
            agent,
            name,
            account,
        } = target
        else {
            return Err(GONE.into());
        };
        let session = crate::bridge::make_session(
            &self.store,
            project_id,
            text,
            Some(agent),
            false,
            Some(name),
            Some(account),
        )
        .map_err(|why| format!("The session could not be made: {why}."))?;
        let record = serde_json::to_value(&session).map_err(|e| e.to_string())?;
        Ok((session.id, record))
    }

    fn chat_ready(&self, device: &str, chat: &str) -> Step {
        let Some(c) = self.store.root_chat(chat) else {
            return Step::Fail(GONE);
        };
        if self.bridge.chat_is_hidden(device, &c) {
            return Step::Fail("This chat read a private session. Open it on your computer.");
        }
        if self
            .app
            .state::<Arc<crate::root_chat::RootChatState>>()
            .is_running(chat)
        {
            return Step::Hold(Hold::Turn);
        }
        if self.bridge.take_chat_turn(device) {
            Step::Type
        } else {
            Step::Hold(Hold::Limit)
        }
    }

    fn chat_send(&self, chat: &str, text: &str) -> Result<(), String> {
        crate::root_chat::send_turn(&self.app, chat, text, None, true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// After a `/clear` (or a crash) the new conversation has no file until something is said
    /// in it. The old file must not be read in its place for good.
    #[test]
    fn a_new_conversation_is_followed_even_before_its_file_exists() {
        let old = PathBuf::from("/t/old.jsonl");
        let new = PathBuf::from("/t/new.jsonl");
        let mut conversation = "old".to_string();
        let mut path = Some(old.clone());
        let mut cursor = TailCursor::default();
        follow(&mut conversation, &mut path, &mut cursor, "old", |_| None);
        assert_eq!(path, Some(old));
        follow(&mut conversation, &mut path, &mut cursor, "new", |_| None);
        assert_eq!((conversation.as_str(), path.clone()), ("new", None));
        follow(&mut conversation, &mut path, &mut cursor, "new", |c| {
            assert_eq!(c, "new");
            Some(new.clone())
        });
        assert_eq!(path, Some(new));
    }
}
