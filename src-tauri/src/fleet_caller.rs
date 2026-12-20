//! Who is calling the fleet server, what they may see, and what they may call.
//!
//! The server used to know one kind of caller: a session, named by `?conductor=<id>`. A
//! project's Lead is the second kind. It is a chat on the agents engine, not a session, so
//! it is named by its PROJECT (`?lead=<project id>`) under its own key scope.
//!
//! Everything about a caller is decided here and nowhere else. `fleet_mcp.rs` has a
//! documented history of a cross-project leak that came from resolving the caller in more
//! than one place; a second caller shape must not become a second place.
//!
//! Three rules a Lead lives under:
//! - Its project comes from the address, never from a tool's arguments.
//! - A private session (`silo` or `local_only`) is absent from its snapshot, so to a Lead
//!   it is a session that does not exist, in private mode or not. A Lead's conversation is
//!   stored by the agents engine, outside Conduit's privacy rules.
//! - While the project has a Conductor session, stopped or running, the Lead may only read.
//!   One project has one orchestrator.

use crate::store::{FleetSnapshot, Session, SessionRole, Store};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Caller {
    /// A session of the project: its Conductor, or a worker with the data tools.
    Session(String),
    /// The project's Lead. Holds the PROJECT id.
    Lead(String),
}

impl Caller {
    /// From the address. Both parameters, or neither, is no caller.
    pub fn from_query(conductor: Option<String>, lead: Option<String>) -> Option<Caller> {
        match (conductor, lead) {
            (Some(id), None) => Some(Caller::Session(id)),
            (None, Some(project)) => Some(Caller::Lead(project)),
            _ => None,
        }
    }

    /// The `url_key` scope this caller's key was made under.
    pub fn scope(&self) -> &'static str {
        match self {
            Caller::Session(_) => crate::url_key::FLEET,
            Caller::Lead(_) => crate::url_key::LEAD,
        }
    }

    /// The id in the address: a session id, or a project id.
    pub fn id(&self) -> &str {
        match self {
            Caller::Session(id) | Caller::Lead(id) => id,
        }
    }

    /// The name this caller acts under wherever something is counted or signed per
    /// orchestrator (rate limits, a task card's claim): the session id, or
    /// `lead:<project id>`. Never a session id for a Lead, so it cannot be mistaken for one.
    pub fn counter_key(&self) -> String {
        match self {
            Caller::Session(id) => id.clone(),
            Caller::Lead(project) => format!("lead:{project}"),
        }
    }

    /// The session making the call. None for a Lead.
    pub fn session_id(&self) -> Option<&str> {
        match self {
            Caller::Session(id) => Some(id),
            Caller::Lead(_) => None,
        }
    }
}

/// A session nothing outside Conduit's privacy rules may learn about.
pub fn is_private(s: &Session) -> bool {
    crate::store::is_private(s)
}

/// What an isolated session may call (memory addendum 1.4): it hands back its result and
/// reads nothing of the fleet. Its Conductor's messages reach it typed (`fleet_send`).
pub const ISOLATED_ALLOWED: &[&str] = &["fleet_result"];

/// Said to an isolated session that calls anything else.
pub const ISOLATED_REFUSED: &str =
    "isolated-session: an isolated session can only hand back its result";

/// The caller's own project. For a Lead, private sessions are left out of `sessions`.
pub fn snapshot(store: &Store, caller: &Caller) -> Option<FleetSnapshot> {
    match caller {
        Caller::Session(id) => store.fleet_snapshot(id),
        Caller::Lead(project) => {
            let mut snap = store.project_snapshot(project)?;
            snap.sessions.retain(|s| !is_private(s));
            Some(snap)
        }
    }
}

/// Tools a Worker-role caller may invoke -- the vertical/horizontal DATA tools, plus the
/// task-board tools (a worker claims/moves/comments its own cards), but never anything
/// that spawns, commands, or observes a sibling session.
pub const WORKER_ALLOWED: &[&str] = &[
    "fleet_result",
    "fleet_note",
    "fleet_inbox",
    "task_list",
    "task_get",
    "task_claim",
    "task_release",
    "task_move",
    "task_comment",
    "task_add",
    "task_workflow_start",
    "task_advance",
];

/// Tools that mean nothing for a Lead: it reports to nobody, is on no channel, and is
/// told the news instead of waiting for it.
pub const LEAD_REFUSED: &[&str] = &["fleet_result", "fleet_note", "fleet_inbox", "fleet_wait"];

/// What a Lead may still call while a Conductor session runs the project.
/// The engine's `LEAD_FLEET_TOOLS` (`sidecars/agents/src/leads/prompts.ts`) names the tools
/// a Lead is told about; every one of them must be allowed here when there is no Conductor.
pub const LEAD_READ: &[&str] = &[
    "fleet_list",
    "fleet_roster",
    "fleet_results",
    "fleet_capabilities",
    "task_list",
    "task_get",
];

/// Said to a Lead that tries to act in a project a Conductor runs. Written to be relayed.
pub const CONDUCTOR_PRESENT: &str =
    "conductor-present: this project has a Conductor session, and it runs the project. You can read, not act. Tell the user they can hand the project to you from this chat.";

/// Every tool call MUST pass through this before touching Store/Pty/Board.
/// Conductor: all tools. Worker: only `WORKER_ALLOWED`. Lead: never `LEAD_REFUSED`; all the
/// rest while the project has no Conductor session, only `LEAD_READ` while it has one.
pub fn authorize(store: &Store, caller: &Caller, tool: &str) -> Result<(), String> {
    match caller {
        Caller::Session(id) => {
            let snap = store.fleet_snapshot(id).ok_or("caller-not-found")?;
            let me = snap
                .sessions
                .iter()
                .find(|s| &s.id == id)
                .ok_or("caller-not-found")?;
            if me.isolated {
                return if ISOLATED_ALLOWED.contains(&tool) {
                    Ok(())
                } else {
                    Err(ISOLATED_REFUSED.into())
                };
            }
            match me.role {
                SessionRole::Conductor => Ok(()),
                SessionRole::Worker if WORKER_ALLOWED.contains(&tool) => Ok(()),
                SessionRole::Worker => Err("worker-role-cannot-orchestrate".into()),
            }
        }
        Caller::Lead(project) => {
            // The unfiltered project: a private Conductor is still a Conductor.
            let snap = store.project_snapshot(project).ok_or("caller-not-found")?;
            if LEAD_REFUSED.contains(&tool) {
                return Err("not-for-a-lead".into());
            }
            let has_conductor = snap
                .sessions
                .iter()
                .any(|s| s.role == SessionRole::Conductor);
            if has_conductor && !LEAD_READ.contains(&tool) {
                return Err(CONDUCTOR_PRESENT.into());
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::AgentId;
    use crate::store::SessionTrust;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "conduit_fleet_caller_test_{tag}_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    struct World {
        store: Store,
        p1: String,
        plain: String,
    }

    /// Project 1: a plain session, a silo one, a local-only one. Project 2: one session.
    fn world(tag: &str) -> World {
        let store = Store::for_test(&temp_dir(tag));
        let p1 = store.add_project("/repo-1".into(), store.active_profile());
        let p2 = store.add_project("/repo-2".into(), store.active_profile());
        let add = |project: &str, name: &str| {
            store
                .add_session(
                    project,
                    name.into(),
                    false,
                    AgentId::Claude,
                    SessionRole::Worker,
                )
                .unwrap()
                .id
        };
        let plain = add(&p1.id, "plain");
        let silo = add(&p1.id, "silo");
        let local = add(&p1.id, "local");
        add(&p2.id, "other");
        store
            .set_session_trust(
                &silo,
                SessionTrust {
                    silo: true,
                    ..Default::default()
                },
            )
            .unwrap();
        store
            .set_session_trust(
                &local,
                SessionTrust {
                    local_only: true,
                    ..Default::default()
                },
            )
            .unwrap();
        World {
            store,
            p1: p1.id,
            plain,
        }
    }

    fn add_conductor(w: &World) -> String {
        w.store
            .add_session(
                &w.p1,
                "Conductor".into(),
                false,
                AgentId::Claude,
                SessionRole::Conductor,
            )
            .unwrap()
            .id
    }

    #[test]
    fn an_address_with_both_ids_or_neither_names_nobody() {
        assert_eq!(Caller::from_query(Some("a".into()), Some("p".into())), None);
        assert_eq!(Caller::from_query(None, None), None);
        assert_eq!(
            Caller::from_query(None, Some("p1".into())),
            Some(Caller::Lead("p1".into()))
        );
        assert_eq!(
            Caller::from_query(Some("s1".into()), None),
            Some(Caller::Session("s1".into()))
        );
    }

    #[test]
    fn a_lead_and_a_session_never_share_a_scope_or_a_name() {
        let lead = Caller::Lead("x".into());
        let session = Caller::Session("x".into());
        assert_ne!(lead.scope(), session.scope());
        assert_ne!(lead.counter_key(), session.counter_key());
        assert_eq!(lead.counter_key(), "lead:x");
        assert_eq!(lead.session_id(), None);
        assert_eq!(session.session_id(), Some("x"));
    }

    #[test]
    fn a_lead_sees_its_own_project_without_its_private_sessions() {
        let w = world("lead_snapshot");
        let snap = snapshot(&w.store, &Caller::Lead(w.p1.clone())).unwrap();
        assert_eq!(snap.project_id, w.p1);
        let ids: Vec<&str> = snap.sessions.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec![w.plain.as_str()]);
    }

    #[test]
    fn a_lead_of_an_unknown_project_is_no_caller() {
        let w = world("lead_unknown");
        let nobody = Caller::Lead("nope".into());
        assert!(snapshot(&w.store, &nobody).is_none());
        assert_eq!(
            authorize(&w.store, &nobody, "fleet_list"),
            Err("caller-not-found".into())
        );
    }

    #[test]
    fn a_session_id_is_not_a_project_id() {
        // A Lead address made from a session's id must not resolve to that session's project.
        let w = world("lead_not_session");
        assert!(snapshot(&w.store, &Caller::Lead(w.plain.clone())).is_none());
    }

    #[test]
    fn a_lead_acts_only_while_the_project_has_no_conductor() {
        let w = world("lead_conductor");
        let lead = Caller::Lead(w.p1.clone());
        for tool in [
            "fleet_spawn",
            "fleet_send",
            "fleet_peek",
            "fleet_stop",
            "task_add",
        ] {
            assert_eq!(authorize(&w.store, &lead, tool), Ok(()), "tool={tool}");
        }
        // Any Conductor session counts, running or not: nothing here looks at whether it runs.
        add_conductor(&w);
        for tool in [
            "fleet_spawn",
            "fleet_send",
            "fleet_peek",
            "fleet_stop",
            "task_add",
        ] {
            assert_eq!(
                authorize(&w.store, &lead, tool),
                Err(CONDUCTOR_PRESENT.into()),
                "tool={tool}"
            );
        }
        for tool in LEAD_READ {
            assert_eq!(authorize(&w.store, &lead, tool), Ok(()), "tool={tool}");
        }
    }

    #[test]
    fn tools_that_mean_nothing_for_a_lead_are_refused_by_name() {
        let w = world("lead_refused");
        for tool in LEAD_REFUSED {
            assert_eq!(
                authorize(&w.store, &Caller::Lead(w.p1.clone()), tool),
                Err("not-for-a-lead".into()),
                "tool={tool}"
            );
        }
    }

    #[test]
    fn a_lead_may_read_nothing_it_is_refused() {
        for tool in LEAD_READ {
            assert!(!LEAD_REFUSED.contains(tool), "tool={tool}");
        }
    }

    #[test]
    fn a_session_caller_is_authorized_exactly_as_before() {
        let w = world("session_caller");
        let conductor = Caller::Session(add_conductor(&w));
        let worker = Caller::Session(w.plain.clone());
        for tool in ["fleet_spawn", "fleet_wait", "fleet_result", "task_add"] {
            assert_eq!(authorize(&w.store, &conductor, tool), Ok(()), "tool={tool}");
        }
        for tool in WORKER_ALLOWED {
            assert_eq!(authorize(&w.store, &worker, tool), Ok(()), "tool={tool}");
        }
        assert_eq!(
            authorize(&w.store, &worker, "fleet_spawn"),
            Err("worker-role-cannot-orchestrate".into())
        );
        assert_eq!(
            authorize(&w.store, &Caller::Session("no-such".into()), "fleet_list"),
            Err("caller-not-found".into())
        );
        // A session caller still sees its private siblings; only a Lead does not.
        assert_eq!(snapshot(&w.store, &worker).unwrap().sessions.len(), 4);
    }
}
