//! Who may read, record to or promote into which scope (memory spec 6.6). Pure.
//!
//! One function, asked on every call. `Deny` is also the answer for a scope that is off or
//! cannot exist, so a caller never learns which of the two it hit.

use crate::memory_scope::{chain, Place, Scope};
use crate::memory_settings::MemorySettings;

// `Lead` reaches memory in stage 3 (it has no docs-server address yet); the rule for it is
// here so there is one rule from the start.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CallerKind {
    /// The person, in Conduit's window.
    Person,
    /// A coding session (a fleet worker included).
    Session,
    RootChat,
    Hired,
    Lead,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Caller {
    pub kind: CallerKind,
    pub place: Place,
    /// A session that is `silo || local_only`.
    pub private: bool,
    /// A root chat a phone can reach.
    pub phone: bool,
    /// A root chat that has read a private session.
    pub peeked_private: bool,
}

// `Promote` is decided by the window for now (a person's acts); kept in the one rule.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    Read,
    /// Record a statement or file a document.
    Record,
    Promote,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Verdict {
    Deny,
    Review,
    Allow,
}

/// Whether the scope is usable at all: its id names a folder and its switch is on.
fn usable(settings: &MemorySettings, scope: &Scope) -> bool {
    scope.dir_name().is_some() && settings.is_on(scope)
}

/// The scopes `caller` may read, nearest first: its chain (global only for a hired agent),
/// minus scopes that are off, minus a global or profile scope its project may not read. A
/// caller with no project (a root chat, a hired agent) is not held to the project list,
/// which names projects only.
pub fn readable(settings: &MemorySettings, caller: &Caller) -> Vec<Scope> {
    let scopes = match caller.kind {
        CallerKind::Hired => vec![Scope::Global],
        _ => chain(&caller.place),
    };
    scopes
        .into_iter()
        .filter(|s| usable(settings, s))
        .filter(|s| match &caller.place.project_id {
            Some(p) if caller.kind != CallerKind::Hired => settings.project_may_read(s, p),
            _ => true,
        })
        .collect()
}

pub fn decide(settings: &MemorySettings, caller: &Caller, op: Op, target: &Scope) -> Verdict {
    if !usable(settings, target) {
        return Verdict::Deny;
    }
    let person = caller.kind == CallerKind::Person;
    match op {
        Op::Read => {
            if person || readable(settings, caller).contains(target) {
                Verdict::Allow
            } else {
                Verdict::Deny
            }
        }
        Op::Record => match caller.kind {
            CallerKind::Person => Verdict::Allow,
            CallerKind::Session => match (&caller.place.session_id, target) {
                (Some(own), Scope::Session(t)) if own == t => Verdict::Allow,
                _ => Verdict::Deny,
            },
            CallerKind::RootChat | CallerKind::Hired | CallerKind::Lead => {
                if caller.phone || caller.peeked_private {
                    Verdict::Deny
                } else if readable(settings, caller).contains(target) {
                    Verdict::Review
                } else {
                    Verdict::Deny
                }
            }
        },
        Op::Promote => {
            if person {
                Verdict::Allow
            } else {
                Verdict::Deny
            }
        }
    }
}

/// What a Claude session's read denies are made from (memory stage 3). The folder lists are
/// read from disk by the caller, so a scope or a compartment nobody lists any more is still
/// found. Paths are absolute.
#[derive(Clone, Debug, Default)]
pub struct DenyInput {
    /// `<dataDir>/memory`.
    pub memory_root: String,
    /// What the session may read (`readable`).
    pub readable: Vec<Scope>,
    /// Folder names under `<memory_root>/scopes`.
    pub scope_dirs: Vec<String>,
    /// Folder names under `<memory_root>/private`.
    pub compartments: Vec<String>,
    /// Vault folders attached to scopes the session may not read.
    pub unreadable_vaults: Vec<String>,
    pub own_session: String,
    pub own_private: bool,
    /// The session's worktree and its project folder: never denied, nor anything holding them.
    pub own_folders: Vec<String>,
    /// Private sessions' worktrees and transcript folders (other than this session's own).
    pub private_trees: Vec<String>,
    /// Single files that hold other sessions' text (`history.jsonl`).
    pub private_files: Vec<String>,
}

/// The trees and files a Claude session's file tools may not read: other scopes' memory,
/// private compartments that are not its own, and other private sessions' worktrees and
/// transcripts. Never the session's own folders or anything that contains them.
/// Denied folders (read with everything under them) and single files.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Denied {
    pub trees: Vec<String>,
    pub files: Vec<String>,
}

pub fn read_denies(i: &DenyInput) -> Denied {
    let join = |a: &str, b: &str, c: &str| format!("{}/{}/{}", a.trim_end_matches('/'), b, c);
    let mut out: Vec<String> = Vec::new();
    for dir in &i.scope_dirs {
        let readable = Scope::from_dir_name(dir).is_some_and(|s| i.readable.contains(&s));
        if !readable {
            out.push(join(&i.memory_root, "scopes", dir));
        }
    }
    if i.own_private {
        let own = format!("session-{}", i.own_session);
        out.extend(
            i.compartments
                .iter()
                .filter(|c| **c != own)
                .map(|c| join(&i.memory_root, "private", c)),
        );
    } else {
        out.push(format!("{}/private", i.memory_root.trim_end_matches('/')));
    }
    out.extend(i.unreadable_vaults.iter().cloned());
    out.extend(i.private_trees.iter().cloned());
    let mut seen = std::collections::HashSet::new();
    let mut keep = |list: Vec<String>| -> Vec<String> {
        list.into_iter()
            .filter(|p| !p.trim().is_empty())
            .filter(|p| {
                !i.own_folders
                    .iter()
                    .any(|own| crate::root_chat::contains_path(p, own))
            })
            .filter(|p| seen.insert(p.replace('\\', "/").trim_end_matches('/').to_lowercase()))
            .collect()
    };
    let trees = keep(out);
    let files = keep(i.private_files.clone());
    Denied { trees, files }
}

#[cfg(test)]
mod tests {

    fn deny(own_private: bool, readable: Vec<Scope>) -> Vec<String> {
        let d = read_denies(&DenyInput {
            memory_root: "/d/memory".into(),
            readable,
            scope_dirs: vec![
                "global".into(),
                "project-p1".into(),
                "project-p2".into(),
                "session-s1".into(),
                "session-s2".into(),
                "not a scope".into(),
            ],
            compartments: vec![
                "session-s1".into(),
                "session-s9".into(),
                "session-gone".into(),
            ],
            unreadable_vaults: vec!["/vaults/global".into()],
            own_session: "s1".into(),
            own_private,
            own_folders: vec!["/repo".into(), "/repo/.claude/worktrees/s1".into()],
            private_trees: vec![
                "/repo/.claude/worktrees/s9".into(),
                "/home/u/.claude/projects/-repo--claude-worktrees-s9".into(),
                "/".into(),
            ],
            private_files: vec!["/home/u/.claude/history.jsonl".into()],
        });
        [d.trees, d.files].concat()
    }

    fn chain_of_s1() -> Vec<Scope> {
        vec![Scope::Session("s1".into()), Scope::Project("p1".into())]
    }

    #[test]
    fn a_shared_session_is_denied_every_private_compartment_worktree_and_transcript() {
        let d = deny(false, chain_of_s1());
        assert!(d.contains(&"/d/memory/private".to_string()), "{d:?}");
        assert!(
            d.contains(&"/repo/.claude/worktrees/s9".to_string()),
            "{d:?}"
        );
        assert!(d.contains(&"/home/u/.claude/projects/-repo--claude-worktrees-s9".to_string()));
        assert!(d.contains(&"/home/u/.claude/history.jsonl".to_string()));
    }

    #[test]
    fn a_private_session_is_not_denied_its_own_worktree_or_compartment_but_is_denied_the_others() {
        let d = deny(true, chain_of_s1());
        assert!(!d.contains(&"/d/memory/private".to_string()), "{d:?}");
        assert!(
            !d.iter().any(|p| p == "/d/memory/private/session-s1"),
            "{d:?}"
        );
        assert!(
            d.contains(&"/d/memory/private/session-s9".to_string()),
            "{d:?}"
        );
        assert!(
            d.contains(&"/repo/.claude/worktrees/s9".to_string()),
            "{d:?}"
        );
        assert!(!d.iter().any(|p| p.ends_with("worktrees/s1")), "{d:?}");
    }

    #[test]
    fn a_scope_the_session_cannot_read_is_denied_and_its_chain_is_not() {
        let d = deny(false, chain_of_s1());
        assert!(d.contains(&"/d/memory/scopes/global".to_string()), "{d:?}");
        assert!(d.contains(&"/vaults/global".to_string()), "{d:?}");
        assert!(
            d.contains(&"/d/memory/scopes/project-p2".to_string()),
            "{d:?}"
        );
        assert!(
            d.contains(&"/d/memory/scopes/session-s2".to_string()),
            "{d:?}"
        );
        assert!(
            d.contains(&"/d/memory/scopes/not a scope".to_string()),
            "{d:?}"
        );
        assert!(
            !d.contains(&"/d/memory/scopes/project-p1".to_string()),
            "{d:?}"
        );
        assert!(
            !d.contains(&"/d/memory/scopes/session-s1".to_string()),
            "{d:?}"
        );
    }

    #[test]
    fn a_deleted_sessions_compartment_is_still_denied() {
        let d = deny(true, chain_of_s1());
        assert!(
            d.contains(&"/d/memory/private/session-gone".to_string()),
            "{d:?}"
        );
    }

    #[test]
    fn nothing_denied_contains_the_sessions_own_folder() {
        let d = deny(false, chain_of_s1());
        assert!(!d.contains(&"/".to_string()), "{d:?}");
        let mut sorted = d.clone();
        sorted.dedup();
        assert_eq!(sorted.len(), d.len());
    }
    use super::*;
    use crate::memory_settings::{Readers, ScopeSettings};

    fn global_on_for(projects: &[&str]) -> MemorySettings {
        let mut s = MemorySettings::default();
        s.scopes.insert(
            "global".into(),
            ScopeSettings {
                on: Some(true),
                readers: Readers {
                    all_projects: false,
                    project_ids: projects.iter().map(|p| p.to_string()).collect(),
                },
                ..Default::default()
            },
        );
        s
    }

    fn session(id: &str, project: &str, profile: Option<&str>) -> Caller {
        Caller {
            kind: CallerKind::Session,
            place: Place {
                session_id: Some(id.into()),
                project_id: Some(project.into()),
                profile_id: profile.map(Into::into),
            },
            private: false,
            phone: false,
            peeked_private: false,
        }
    }

    fn chat(profile: &str) -> Caller {
        Caller {
            kind: CallerKind::RootChat,
            place: Place {
                profile_id: Some(profile.into()),
                ..Default::default()
            },
            private: false,
            phone: false,
            peeked_private: false,
        }
    }

    fn sc(k: &str) -> Scope {
        Scope::parse(k).unwrap()
    }

    #[test]
    fn a_session_reads_its_own_project_and_no_other() {
        let s = MemorySettings::default();
        let c = session("s1", "p1", None);
        assert_eq!(decide(&s, &c, Op::Read, &sc("project:p1")), Verdict::Allow);
        assert_eq!(decide(&s, &c, Op::Read, &sc("session:s1")), Verdict::Allow);
        assert_eq!(decide(&s, &c, Op::Read, &sc("project:p2")), Verdict::Deny);
        assert_eq!(decide(&s, &c, Op::Read, &sc("session:s2")), Verdict::Deny);
        assert_eq!(readable(&s, &c), vec![sc("session:s1"), sc("project:p1")]);
    }

    #[test]
    fn a_session_never_reads_another_profile() {
        let mut s = MemorySettings::default();
        for k in ["profile:work", "profile:home"] {
            s.scopes.insert(
                k.into(),
                ScopeSettings {
                    on: Some(true),
                    readers: Readers {
                        all_projects: true,
                        project_ids: vec![],
                    },
                    ..Default::default()
                },
            );
        }
        let c = session("s1", "p1", Some("work"));
        assert_eq!(
            decide(&s, &c, Op::Read, &sc("profile:work")),
            Verdict::Allow
        );
        assert_eq!(decide(&s, &c, Op::Read, &sc("profile:home")), Verdict::Deny);
    }

    #[test]
    fn global_is_read_only_when_on_and_the_project_is_listed() {
        let s = global_on_for(&["p1"]);
        assert_eq!(
            decide(&s, &session("s1", "p1", None), Op::Read, &Scope::Global),
            Verdict::Allow
        );
        assert_eq!(
            decide(&s, &session("s2", "p2", None), Op::Read, &Scope::Global),
            Verdict::Deny
        );
        assert_eq!(
            decide(&s, &session("s1", "p1", None), Op::Record, &Scope::Global),
            Verdict::Deny
        );
        assert_eq!(
            decide(
                &MemorySettings::default(),
                &session("s1", "p1", None),
                Op::Read,
                &Scope::Global
            ),
            Verdict::Deny
        );
    }

    #[test]
    fn a_session_records_only_to_its_own_session_scope() {
        let s = global_on_for(&["p1"]);
        let c = session("s1", "p1", None);
        assert_eq!(
            decide(&s, &c, Op::Record, &sc("session:s1")),
            Verdict::Allow
        );
        assert_eq!(decide(&s, &c, Op::Record, &sc("project:p1")), Verdict::Deny);
        assert_eq!(decide(&s, &c, Op::Record, &sc("session:s2")), Verdict::Deny);
    }

    #[test]
    fn a_private_session_records_to_its_own_scope_and_nowhere_shared() {
        let s = global_on_for(&["p1"]);
        let mut c = session("s1", "p1", None);
        c.private = true;
        assert_eq!(
            decide(&s, &c, Op::Record, &sc("session:s1")),
            Verdict::Allow
        );
        assert_eq!(decide(&s, &c, Op::Record, &sc("project:p1")), Verdict::Deny);
        assert_eq!(decide(&s, &c, Op::Read, &sc("project:p1")), Verdict::Allow);
        assert_eq!(
            decide(&s, &c, Op::Promote, &sc("project:p1")),
            Verdict::Deny
        );
    }

    #[test]
    fn a_desktop_chat_proposes() {
        let s = global_on_for(&[]);
        let c = chat("default");
        assert_eq!(readable(&s, &c), vec![Scope::Global]);
        assert_eq!(decide(&s, &c, Op::Read, &Scope::Global), Verdict::Allow);
        assert_eq!(decide(&s, &c, Op::Record, &Scope::Global), Verdict::Review);
        assert_eq!(decide(&s, &c, Op::Record, &sc("project:p1")), Verdict::Deny);
    }

    #[test]
    fn a_hired_agent_reads_global_only() {
        let mut s = global_on_for(&[]);
        s.scopes.insert(
            "profile:default".into(),
            ScopeSettings {
                on: Some(true),
                ..Default::default()
            },
        );
        let c = Caller {
            kind: CallerKind::Hired,
            place: Place {
                session_id: Some("x".into()),
                project_id: Some("p1".into()),
                profile_id: None,
            },
            private: false,
            phone: false,
            peeked_private: false,
        };
        assert_eq!(readable(&s, &c), vec![Scope::Global]);
        assert_eq!(decide(&s, &c, Op::Read, &sc("project:p1")), Verdict::Deny);
        assert_eq!(decide(&s, &c, Op::Record, &Scope::Global), Verdict::Review);
    }

    #[test]
    fn a_lead_reads_its_project_and_proposes() {
        let s = MemorySettings::default();
        let c = Caller {
            kind: CallerKind::Lead,
            place: Place {
                project_id: Some("p1".into()),
                ..Default::default()
            },
            private: false,
            phone: false,
            peeked_private: false,
        };
        assert_eq!(decide(&s, &c, Op::Read, &sc("project:p1")), Verdict::Allow);
        assert_eq!(
            decide(&s, &c, Op::Record, &sc("project:p1")),
            Verdict::Review
        );
        assert_eq!(
            decide(&s, &c, Op::Promote, &sc("project:p1")),
            Verdict::Deny
        );
    }

    #[test]
    fn a_phone_or_peeked_chat_cannot_record() {
        let s = global_on_for(&[]);
        for (phone, peeked) in [(true, false), (false, true), (true, true)] {
            let mut c = chat("default");
            c.phone = phone;
            c.peeked_private = peeked;
            assert_eq!(decide(&s, &c, Op::Record, &Scope::Global), Verdict::Deny);
            assert_eq!(decide(&s, &c, Op::Read, &Scope::Global), Verdict::Allow);
        }
    }

    #[test]
    fn only_a_person_promotes() {
        let s = global_on_for(&["p1"]);
        let person = Caller {
            kind: CallerKind::Person,
            place: Place::default(),
            private: false,
            phone: false,
            peeked_private: false,
        };
        assert_eq!(
            decide(&s, &person, Op::Promote, &sc("project:p1")),
            Verdict::Allow
        );
        assert_eq!(
            decide(&s, &person, Op::Record, &Scope::Global),
            Verdict::Allow
        );
        assert_eq!(
            decide(&s, &person, Op::Read, &sc("project:p9")),
            Verdict::Allow
        );
        assert_eq!(
            decide(
                &s,
                &session("s1", "p1", None),
                Op::Promote,
                &sc("project:p1")
            ),
            Verdict::Deny
        );
        assert_eq!(
            decide(&s, &chat("default"), Op::Promote, &Scope::Global),
            Verdict::Deny
        );
    }

    #[test]
    fn a_scope_that_is_off_is_denied_for_everyone_but_reads_nothing_special() {
        let mut s = MemorySettings::default();
        s.scopes.insert(
            "project:p1".into(),
            ScopeSettings {
                on: Some(false),
                ..Default::default()
            },
        );
        let person = Caller {
            kind: CallerKind::Person,
            place: Place::default(),
            private: false,
            phone: false,
            peeked_private: false,
        };
        for c in [session("s1", "p1", None), person] {
            for op in [Op::Read, Op::Record, Op::Promote] {
                let off = decide(&s, &c, op, &sc("project:p1"));
                assert_eq!(off, Verdict::Deny);
                // A scope that cannot exist (its id names no folder) answers the same.
                assert_eq!(off, decide(&s, &c, op, &Scope::Project("../x".into())));
            }
        }
        assert_eq!(
            readable(&s, &session("s1", "p1", None)),
            vec![sc("session:s1")]
        );
    }
}
