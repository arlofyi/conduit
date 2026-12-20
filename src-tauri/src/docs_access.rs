//! Who may use the vault through the `conduit-docs` tool server. Pure: the server
//! (`docs_mcp.rs`) asks these on every call, so a switch turned off takes the vault away
//! at the next call, whatever address an agent still holds.
//!
//! Three kinds of caller, and they differ in who is watching. A coding session's own
//! permission prompt reviews each call, so a session is simply in or out, per project. A
//! root chat and a hired agent run with no prompt, so each has a level the user sets:
//! off, read, or read and write.

use serde::{Deserialize, Serialize};

use crate::store::{Project, RootChat};

/// What a caller may do. An unknown word in the file reads as `Off`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase", from = "String")]
pub enum Level {
    #[default]
    Off,
    Read,
    Write,
}

impl From<String> for Level {
    fn from(s: String) -> Self {
        match s.as_str() {
            "read" => Level::Read,
            "write" => Level::Write,
            _ => Level::Off,
        }
    }
}

/// The `agents` part of `docs.json`. A file written before it existed reads as all off.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentAccess {
    /// Coding sessions of every project, including ones added later.
    pub all_projects: bool,
    /// Read only while `all_projects` is off.
    pub project_ids: Vec<String>,
    pub root_chat: Level,
    pub hired_agents: Level,
}

/// A caller that was let in.
#[derive(Clone, Debug, PartialEq)]
pub struct Caller {
    pub level: Level,
    /// For the log and the toast: "Fix login (Conduit)", "chat: Research", "a hired agent".
    pub label: String,
}

fn one_line(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .trim()
        .to_string()
}

/// A coding session: it must exist, not be private, and its project must be switched on.
/// The session's own permission prompt reviews writes, so in means read and write.
pub fn session_caller(
    projects: &[Project],
    access: &AgentAccess,
    session_id: &str,
) -> Option<Caller> {
    projects.iter().find_map(|p| {
        let s = p.sessions.iter().find(|s| s.id == session_id)?;
        let allowed = !(s.silo || s.local_only)
            && (access.all_projects || access.project_ids.iter().any(|id| id == &p.id));
        allowed.then(|| Caller {
            level: Level::Write,
            label: format!("{} ({})", one_line(&s.name), one_line(&p.name)),
        })
    })
}

/// A root chat. One a phone can reach never writes, whatever the switch says: nobody is at
/// the computer to see what it wrote. Nor does one that has read a private session
/// (`peeked_private`): what it writes into the shared vault could carry that session's
/// content out of it.
pub fn chat_caller(chats: &[RootChat], access: &AgentAccess, chat_id: &str) -> Option<Caller> {
    let chat = chats.iter().find(|c| c.id == chat_id)?;
    let level = if chat.phone || chat.peeked_private {
        access.root_chat.min(Level::Read)
    } else {
        access.root_chat
    };
    (level != Level::Off).then(|| Caller {
        level,
        label: format!("chat: {}", one_line(&chat.title)),
    })
}

/// The hired agents' engine.
pub fn engine_caller(access: &AgentAccess, agent_name: &str) -> Option<Caller> {
    let name = one_line(agent_name);
    (access.hired_agents != Level::Off).then(|| Caller {
        level: access.hired_agents,
        label: if name.is_empty() {
            "a hired agent".to_string()
        } else {
            format!("agent: {name}")
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Session;

    fn projects() -> Vec<Project> {
        let session = |id: &str, silo: bool, local_only: bool| Session {
            id: id.into(),
            name: format!("name of {id}"),
            silo,
            local_only,
            ..Session::default()
        };
        let project = |id: &str, name: &str, sessions: Vec<Session>| Project {
            id: id.into(),
            name: name.into(),
            path: String::new(),
            sessions,
            layout: None,
            default_accounts: std::collections::HashMap::new(),
            board_enabled: false,
            routes: Default::default(),
            profile_id: None,
            color: None,
            product_id: None,
        };
        vec![
            project(
                "p1",
                "One",
                vec![
                    session("open", false, false),
                    session("silo", true, false),
                    session("local", false, true),
                ],
            ),
            project("p2", "Two", vec![session("other", false, false)]),
        ]
    }

    fn only(ids: &[&str]) -> AgentAccess {
        AgentAccess {
            project_ids: ids.iter().map(|s| s.to_string()).collect(),
            ..AgentAccess::default()
        }
    }

    #[test]
    fn a_session_is_in_only_when_its_project_is_switched_on() {
        let ps = projects();
        assert_eq!(session_caller(&ps, &AgentAccess::default(), "open"), None);
        let c = session_caller(&ps, &only(&["p1"]), "open").unwrap();
        assert_eq!(c.level, Level::Write);
        assert_eq!(c.label, "name of open (One)");
        assert_eq!(session_caller(&ps, &only(&["p1"]), "other"), None);
        assert_eq!(session_caller(&ps, &only(&["p1"]), "nobody"), None);
    }

    #[test]
    fn every_project_includes_the_ones_not_listed() {
        let all = AgentAccess {
            all_projects: true,
            ..AgentAccess::default()
        };
        assert!(session_caller(&projects(), &all, "other").is_some());
    }

    #[test]
    fn a_private_session_is_never_in() {
        let all = AgentAccess {
            all_projects: true,
            ..AgentAccess::default()
        };
        assert_eq!(session_caller(&projects(), &all, "silo"), None);
        assert_eq!(session_caller(&projects(), &all, "local"), None);
    }

    #[test]
    fn a_chat_follows_its_switch_and_a_phone_chat_never_writes() {
        let chats = vec![
            RootChat {
                id: "desk".into(),
                title: "Research".into(),
                ..RootChat::default()
            },
            RootChat {
                id: "phone".into(),
                title: "On the go".into(),
                phone: true,
                ..RootChat::default()
            },
        ];
        let with = |root_chat| AgentAccess {
            root_chat,
            ..AgentAccess::default()
        };
        assert_eq!(chat_caller(&chats, &with(Level::Off), "desk"), None);
        assert_eq!(
            chat_caller(&chats, &with(Level::Read), "desk")
                .unwrap()
                .level,
            Level::Read
        );
        let desk = chat_caller(&chats, &with(Level::Write), "desk").unwrap();
        assert_eq!(desk.level, Level::Write);
        assert_eq!(desk.label, "chat: Research");
        assert_eq!(
            chat_caller(&chats, &with(Level::Write), "phone")
                .unwrap()
                .level,
            Level::Read
        );
        assert_eq!(chat_caller(&chats, &with(Level::Off), "phone"), None);
        assert_eq!(chat_caller(&chats, &with(Level::Write), "gone"), None);
    }

    fn chat(id: &str) -> RootChat {
        RootChat {
            id: id.into(),
            ..RootChat::default()
        }
    }

    #[test]
    fn a_chat_that_read_a_private_session_never_writes() {
        let access = AgentAccess {
            root_chat: Level::Write,
            ..Default::default()
        };
        let chat = RootChat {
            peeked_private: true,
            ..chat("c1")
        };
        assert_eq!(
            chat_caller(&[chat], &access, "c1").unwrap().level,
            Level::Read
        );
    }

    #[test]
    fn a_phone_chat_that_read_a_private_session_is_still_read_and_off_stays_off() {
        let chat = RootChat {
            phone: true,
            peeked_private: true,
            ..chat("c1")
        };
        let write = AgentAccess {
            root_chat: Level::Write,
            ..Default::default()
        };
        assert_eq!(
            chat_caller(std::slice::from_ref(&chat), &write, "c1")
                .unwrap()
                .level,
            Level::Read
        );
        let off = AgentAccess {
            root_chat: Level::Off,
            ..Default::default()
        };
        assert!(chat_caller(&[chat], &off, "c1").is_none());
    }

    #[test]
    fn hired_agents_follow_their_switch() {
        let with = |hired_agents| AgentAccess {
            hired_agents,
            ..AgentAccess::default()
        };
        assert_eq!(engine_caller(&with(Level::Off), "Planner"), None);
        let c = engine_caller(&with(Level::Read), "Plan\nner").unwrap();
        assert_eq!(c.level, Level::Read);
        assert_eq!(c.label, "agent: Plan ner");
        assert_eq!(
            engine_caller(&with(Level::Write), "").unwrap().label,
            "a hired agent"
        );
    }

    #[test]
    fn an_old_or_odd_file_reads_as_off() {
        let a: AgentAccess = serde_json::from_str("{}").unwrap();
        assert_eq!(a, AgentAccess::default());
        let a: AgentAccess =
            serde_json::from_str(r#"{"rootChat":"everything","hiredAgents":"read"}"#).unwrap();
        assert_eq!(a.root_chat, Level::Off);
        assert_eq!(a.hired_agents, Level::Read);
        let text = serde_json::to_string(&AgentAccess {
            root_chat: Level::Write,
            ..AgentAccess::default()
        })
        .unwrap();
        assert!(text.contains(r#""rootChat":"write""#), "{text}");
        assert!(text.contains(r#""allProjects":false"#), "{text}");
    }
}
