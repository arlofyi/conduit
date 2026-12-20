//! Who may read, record to or promote into which scope (memory spec 6.6). Pure.
//!
//! One function, asked on every call. `Deny` is also the answer for a scope that is off or
//! cannot exist, so a caller never learns which of the two it hit.

use crate::memory_scope::{chain, Place, Scope};
use crate::memory_settings::MemorySettings;

// `Lead` reaches memory in stage 3 (it has no docs-server address yet); the rule for it is
// here so there is one rule from the start.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum CallerKind {
    /// The person, in Conduit's window.
    Person,
    /// A coding session (a fleet worker included).
    #[default]
    Session,
    RootChat,
    Hired,
    Lead,
}

/// A session a caller started and may read now (`store::readable_children`): its scope is
/// read after the caller's chain. `sealed`: it is private, so its memory is its compartment.
#[derive(Clone, Debug, PartialEq)]
pub struct Child {
    pub id: String,
    pub sealed: bool,
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Caller {
    pub kind: CallerKind,
    pub place: Place,
    /// A session that is `silo || local_only`.
    pub private: bool,
    /// A root chat a phone can reach.
    pub phone: bool,
    /// A root chat that has read a private session.
    pub peeked_private: bool,
    /// An isolated session (memory addendum 1.4): it reads its own session scope only.
    pub isolated: bool,
    /// The sessions it started that it may read (addendum 1.2, 1.3).
    pub children: Vec<Child>,
    /// A hired agent's id, as the engine names it (addendum 2.2): its own `agent:` scope.
    /// None for a Lead calling through the engine, which gets no agent scope.
    pub agent_id: Option<String>,
}

/// Whether `scope` is opened as a sealed compartment for this caller: its own session scope
/// when it is private, a child's when that child is private.
pub fn sealed_for(caller: &Caller, scope: &Scope) -> bool {
    match scope {
        Scope::Session(id) if caller.place.session_id.as_deref() == Some(id.as_str()) => {
            caller.private
        }
        Scope::Session(id) => caller.children.iter().any(|c| &c.id == id && c.sealed),
        _ => false,
    }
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
        CallerKind::Hired => caller
            .agent_id
            .iter()
            .map(|id| Scope::Agent(id.clone()))
            .chain(std::iter::once(Scope::Global))
            .collect(),
        CallerKind::Session if caller.isolated => caller
            .place
            .session_id
            .iter()
            .map(|id| Scope::Session(id.clone()))
            .collect(),
        CallerKind::Session => chain(&caller.place)
            .into_iter()
            .chain(caller.children.iter().map(|c| Scope::Session(c.id.clone())))
            .collect(),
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
            // A hired agent keeps its own memory itself (its exchanges, read in).
            CallerKind::Hired if matches!(target, Scope::Agent(id) if caller.agent_id.as_deref() == Some(id.as_str())) => {
                Verdict::Allow
            }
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
/// What one OTHER private session leaves on disk that a Claude session must not read.
pub struct PrivateSessionPaths<'a> {
    pub id: &'a str,
    pub worktree: Option<&'a str>,
    pub project_path: &'a str,
    /// Every conversation id it is known by (`Session.id`, `agent_conversation_id`).
    pub conversations: &'a [String],
    pub claude_roots: &'a [String],
    pub data_dir: &'a str,
}

/// The folders and files of one private session: its worktree and that worktree's whole
/// Claude transcript folder; for each known conversation its transcript and subagent folder
/// in the folder Claude keeps for the session's directory (a session with no worktree
/// shares the project's folder, so only its own conversations are named), its file history
/// and to-dos; and the brief and prompt files Conduit wrote for it.
pub fn private_session_denies(p: &PrivateSessionPaths) -> (Vec<String>, Vec<String>) {
    let mut trees = Vec::new();
    let mut files = Vec::new();
    let dir = p.worktree.unwrap_or(p.project_path);
    let slug = crate::app_control::claude_slug(dir);
    if let Some(wt) = p.worktree {
        trees.push(wt.to_string());
    }
    let ok = |c: &&String| !c.is_empty() && !c.contains(['/', '\\', '*']);
    for root in p.claude_roots {
        let root = root.trim_end_matches('/');
        if p.worktree.is_some() {
            trees.push(format!("{root}/projects/{slug}"));
        }
        for c in p.conversations.iter().filter(ok) {
            files.push(format!("{root}/projects/{slug}/{c}.jsonl"));
            trees.push(format!("{root}/projects/{slug}/{c}"));
            trees.push(format!("{root}/file-history/{c}"));
            files.push(format!("{root}/todos/{c}*"));
        }
    }
    let data = p.data_dir.trim_end_matches('/');
    files.push(format!("{data}/conductor-persona-{}.txt", p.id));
    files.push(format!("{data}/brief-{}.md", p.id));
    // Its terminal snapshots: the agent's and its shells' (`scrollback::stem`).
    let stem = crate::scrollback::stem(p.id);
    files.push(format!("{data}/scrollback/{stem}.bin"));
    files.push(format!("{data}/scrollback/{stem}__term*"));
    (trees, files)
}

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
    // Every terminal snapshot: a private session's is its screen (memory acceptance finding
    // 1), and a session marked private later had others' settings written before it was.
    // Nothing a session works with lives there; its own snapshot is replayed by Conduit.
    if let Some(data) = std::path::Path::new(i.memory_root.trim_end_matches('/')).parent() {
        out.push(format!(
            "{}/scrollback",
            data.to_string_lossy().trim_end_matches('/')
        ));
    }
    // A vault inside the session's own folder is part of the repository it works in: the
    // memory rule keeps it out of the docs tools, but denying it would deny the repository.
    out.extend(
        i.unreadable_vaults
            .iter()
            .filter(|v| {
                !i.own_folders
                    .iter()
                    .any(|own| crate::root_chat::contains_path(own, v))
            })
            .cloned(),
    );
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
    fn an_isolated_session_is_denied_every_scope_but_its_own() {
        // `readable` for an isolated session is its own scope alone.
        let d = deny(false, vec![Scope::Session("s1".into())]);
        for want in [
            "/d/memory/scopes/global",
            "/d/memory/scopes/project-p1",
            "/d/memory/scopes/project-p2",
            "/d/memory/scopes/session-s2",
            "/d/memory/private",
            "/vaults/global",
        ] {
            assert!(d.contains(&want.to_string()), "{want} in {d:?}");
        }
        assert!(!d.contains(&"/d/memory/scopes/session-s1".to_string()));
        assert!(!d.iter().any(|p| p == "/repo/.claude/worktrees/s1"));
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
        // Every terminal snapshot, whoever's, and whenever its session became private.
        assert!(d.contains(&"/d/scrollback".to_string()), "{d:?}");
        assert!(deny(true, chain_of_s1()).contains(&"/d/scrollback".to_string()));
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
    fn a_vault_inside_the_sessions_own_project_is_not_denied_but_a_private_worktree_there_is() {
        let d = read_denies(&DenyInput {
            memory_root: "/d/memory".into(),
            readable: chain_of_s1(),
            unreadable_vaults: vec!["/repo/docs".into(), "/elsewhere/vault".into()],
            own_session: "s1".into(),
            own_folders: vec!["/repo".into()],
            private_trees: vec!["/repo/.claude/worktrees/s9".into()],
            ..Default::default()
        });
        assert!(!d.trees.contains(&"/repo/docs".to_string()), "{d:?}");
        assert!(d.trees.contains(&"/elsewhere/vault".to_string()), "{d:?}");
        assert!(
            d.trees.contains(&"/repo/.claude/worktrees/s9".to_string()),
            "{d:?}"
        );
    }

    #[test]
    fn a_private_session_without_a_worktree_keeps_its_conversations_and_brief_out() {
        let (trees, files) = private_session_denies(&PrivateSessionPaths {
            id: "s9",
            worktree: None,
            project_path: "/repo",
            conversations: &["s9".into(), "c2".into()],
            claude_roots: &["/h/.claude".into()],
            data_dir: "/data",
        });
        let slug = crate::app_control::claude_slug("/repo");
        for c in ["s9", "c2"] {
            assert!(
                files.contains(&format!("/h/.claude/projects/{slug}/{c}.jsonl")),
                "{files:?}"
            );
            assert!(
                trees.contains(&format!("/h/.claude/projects/{slug}/{c}")),
                "{trees:?}"
            );
            assert!(
                trees.contains(&format!("/h/.claude/file-history/{c}")),
                "{trees:?}"
            );
            assert!(
                files.contains(&format!("/h/.claude/todos/{c}*")),
                "{files:?}"
            );
        }
        assert!(
            files.contains(&"/data/conductor-persona-s9.txt".to_string()),
            "{files:?}"
        );
        assert!(
            files.contains(&"/data/brief-s9.md".to_string()),
            "{files:?}"
        );
        assert!(
            !trees.iter().any(|t| t == "/repo"),
            "the project folder is never denied"
        );
    }

    #[test]
    fn a_private_sessions_scrollback_is_denied() {
        let (_, files) = private_session_denies(&PrivateSessionPaths {
            id: "s9",
            worktree: None,
            project_path: "/repo",
            conversations: &[],
            claude_roots: &[],
            data_dir: "/data",
        });
        assert!(
            files.contains(&"/data/scrollback/s9.bin".to_string()),
            "{files:?}"
        );
        assert!(
            files.contains(&"/data/scrollback/s9__term*".to_string()),
            "{files:?}"
        );
    }

    #[test]
    fn a_private_session_with_a_worktree_has_it_and_its_transcript_folder_denied() {
        let (trees, _) = private_session_denies(&PrivateSessionPaths {
            id: "s9",
            worktree: Some("/repo/.claude/worktrees/s9"),
            project_path: "/repo",
            conversations: &["s9".into()],
            claude_roots: &["/h/.claude".into()],
            data_dir: "/data",
        });
        let slug = crate::app_control::claude_slug("/repo/.claude/worktrees/s9");
        assert!(trees.contains(&"/repo/.claude/worktrees/s9".to_string()));
        assert!(
            trees.contains(&format!("/h/.claude/projects/{slug}")),
            "{trees:?}"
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
            ..Default::default()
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
            ..Default::default()
        }
    }

    fn sc(k: &str) -> Scope {
        Scope::parse(k).unwrap()
    }

    /// Every shared scope a T1 configuration can switch on, readable by p1.
    fn everything_on() -> MemorySettings {
        let mut s = global_on_for(&["p1"]);
        for k in ["profile:default", "profile:work"] {
            s.scopes.insert(
                sc(k).key(),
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
        s
    }

    #[test]
    fn a_hired_agents_scope_is_its_own_and_the_persons() {
        let s = global_on_for(&["p1"]);
        let hired = |id: Option<&str>| Caller {
            kind: CallerKind::Hired,
            agent_id: id.map(Into::into),
            ..Default::default()
        };
        assert_eq!(
            readable(&s, &hired(Some("a1"))),
            vec![sc("agent:a1"), sc("global")]
        );
        assert_eq!(
            decide(&s, &hired(Some("a1")), Op::Record, &sc("agent:a1")),
            Verdict::Allow
        );
        // Another hired agent, an unnamed one (a Lead through the engine), a session.
        for other in [hired(Some("a2")), hired(None)] {
            assert_eq!(decide(&s, &other, Op::Read, &sc("agent:a1")), Verdict::Deny);
            assert_eq!(
                decide(&s, &other, Op::Record, &sc("agent:a1")),
                Verdict::Deny
            );
        }
        assert_eq!(
            decide(&s, &session("s1", "p1", None), Op::Read, &sc("agent:a1")),
            Verdict::Deny
        );
        let person = Caller {
            kind: CallerKind::Person,
            ..Default::default()
        };
        assert_eq!(
            decide(&s, &person, Op::Read, &sc("agent:a1")),
            Verdict::Allow
        );
    }

    #[test]
    fn an_isolated_session_reads_only_its_own_scope() {
        for s in [
            MemorySettings::default(),
            global_on_for(&["p1"]),
            everything_on(),
        ] {
            for private in [false, true] {
                let mut c = session("s1", "p1", None);
                c.isolated = true;
                c.private = private;
                c.children = vec![Child {
                    id: "w1".into(),
                    sealed: false,
                }];
                assert_eq!(readable(&s, &c), vec![sc("session:s1")]);
                for t in ["project:p1", "profile:default", "global", "session:w1"] {
                    assert_eq!(decide(&s, &c, Op::Read, &sc(t)), Verdict::Deny, "{t}");
                }
                assert_eq!(
                    decide(&s, &c, Op::Record, &sc("session:s1")),
                    Verdict::Allow
                );
                assert_eq!(decide(&s, &c, Op::Record, &sc("project:p1")), Verdict::Deny);
            }
        }
    }

    #[test]
    fn a_parent_reads_the_children_it_was_given() {
        let s = MemorySettings::default();
        let mut c = session("c", "p1", None);
        c.private = true;
        c.children = vec![
            Child {
                id: "w1".into(),
                sealed: true,
            },
            Child {
                id: "w2".into(),
                sealed: false,
            },
        ];
        assert_eq!(
            readable(&s, &c),
            vec![
                sc("session:c"),
                sc("project:p1"),
                sc("session:w1"),
                sc("session:w2")
            ]
        );
        assert!(sealed_for(&c, &sc("session:c")));
        assert!(sealed_for(&c, &sc("session:w1")));
        assert!(!sealed_for(&c, &sc("session:w2")));
        assert!(!sealed_for(&c, &sc("project:p1")));
        assert!(!sealed_for(&c, &sc("session:stranger")));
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
            ..Default::default()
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
            ..Default::default()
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
            ..Default::default()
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
            ..Default::default()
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
