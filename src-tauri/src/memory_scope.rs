//! Memory scopes and the read chain (memory spec 6.1, 6.2). Pure.
//!
//! A scope's key (`global`, `profile:<id>`, `project:<id>`, `session:<id>`) is how settings
//! and records name it. Its folder name is derived only from an id that passes
//! [`valid_id`], so no id can name a folder outside `<dataDir>/memory/scopes/`.

/// The profile a project with no stored profile id belongs to.
pub const DEFAULT_PROFILE: &str = "default";

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Scope {
    Global,
    Profile(String),
    Project(String),
    Session(String),
    /// A hired agent's own memory (memory addendum 2.2): read by that agent and the person.
    Agent(String),
}

/// 1 to 128 characters of `[A-Za-z0-9_-]`: the only ids that name a folder.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

impl Scope {
    pub fn key(&self) -> String {
        match self {
            Scope::Global => "global".into(),
            Scope::Profile(id) => format!("profile:{id}"),
            Scope::Project(id) => format!("project:{id}"),
            Scope::Session(id) => format!("session:{id}"),
            Scope::Agent(id) => format!("agent:{id}"),
        }
    }

    /// The scope a key names, or None for anything else (an empty id included).
    pub fn parse(key: &str) -> Option<Scope> {
        if key == "global" {
            return Some(Scope::Global);
        }
        let (kind, id) = key.split_once(':')?;
        if id.is_empty() {
            return None;
        }
        let id = id.to_string();
        match kind {
            "profile" => Some(Scope::Profile(id)),
            "project" => Some(Scope::Project(id)),
            "session" => Some(Scope::Session(id)),
            "agent" => Some(Scope::Agent(id)),
            _ => None,
        }
    }

    /// The scope a folder name (`dir_name`) stands for, or None for any other name.
    pub fn from_dir_name(name: &str) -> Option<Scope> {
        if name == "global" {
            return Some(Scope::Global);
        }
        let (kind, id) = name.split_once('-')?;
        if !valid_id(id) {
            return None;
        }
        let id = id.to_string();
        match kind {
            "profile" => Some(Scope::Profile(id)),
            "project" => Some(Scope::Project(id)),
            "session" => Some(Scope::Session(id)),
            "agent" => Some(Scope::Agent(id)),
            _ => None,
        }
    }

    /// The folder this scope's memory lives in, or None when its id may not name one.
    pub fn dir_name(&self) -> Option<String> {
        let (prefix, id) = match self {
            Scope::Global => return Some("global".into()),
            Scope::Profile(id) => ("profile", id),
            Scope::Project(id) => ("project", id),
            Scope::Session(id) => ("session", id),
            Scope::Agent(id) => ("agent", id),
        };
        valid_id(id).then(|| format!("{prefix}-{id}"))
    }
}

/// Where a caller stands: its session, its project, its project's profile (None = default).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Place {
    pub session_id: Option<String>,
    pub project_id: Option<String>,
    pub profile_id: Option<String>,
}

/// The scopes a caller at `place` reads, nearest first: its session, its project, its
/// profile, global. A root chat has no session or project; a Lead has no session.
pub fn chain(place: &Place) -> Vec<Scope> {
    let mut out = Vec::with_capacity(4);
    if let Some(s) = &place.session_id {
        out.push(Scope::Session(s.clone()));
    }
    if let Some(p) = &place.project_id {
        out.push(Scope::Project(p.clone()));
    }
    out.push(Scope::Profile(
        place
            .profile_id
            .clone()
            .unwrap_or_else(|| DEFAULT_PROFILE.to_string()),
    ));
    out.push(Scope::Global);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sessions_chain_runs_session_project_profile_global() {
        let p = Place {
            session_id: Some("s1".into()),
            project_id: Some("p1".into()),
            profile_id: None,
        };
        assert_eq!(
            chain(&p),
            vec![
                Scope::Session("s1".into()),
                Scope::Project("p1".into()),
                Scope::Profile("default".into()),
                Scope::Global
            ]
        );
    }

    #[test]
    fn a_chat_has_no_session_or_project() {
        let p = Place {
            session_id: None,
            project_id: None,
            profile_id: Some("work".into()),
        };
        assert_eq!(
            chain(&p),
            vec![Scope::Profile("work".into()), Scope::Global]
        );
    }

    #[test]
    fn keys_round_trip_and_bad_ids_name_no_folder() {
        for s in [
            Scope::Global,
            Scope::Profile("work".into()),
            Scope::Project("p-1".into()),
            Scope::Session("s_1".into()),
        ] {
            assert_eq!(Scope::parse(&s.key()), Some(s.clone()));
        }
        assert_eq!(
            Scope::Project("p-1".into()).dir_name().as_deref(),
            Some("project-p-1")
        );
        assert_eq!(Scope::Project("../x".into()).dir_name(), None);
        assert_eq!(Scope::Session(String::new()).dir_name(), None);
        assert_eq!(Scope::Global.dir_name().as_deref(), Some("global"));
        assert_eq!(Scope::parse("project:"), None);
        assert_eq!(Scope::parse("nonsense"), None);
    }
}
