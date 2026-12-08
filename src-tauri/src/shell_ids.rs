//! Names of a session's companion shells. Pure.
//!
//! A session used to have exactly one shell, `<session>::term`. It can now have several,
//! `<session>::term-<k>`, so every place that tears down, sweeps or budgets "the shell of a
//! session" works from these rules instead of a hard-coded suffix.

/// The first (original) shell's suffix.
pub const FIRST: &str = "::term";

/// The first shell of `session`.
pub fn first(session: &str) -> String {
    format!("{session}{FIRST}")
}

fn valid_key(k: &str) -> bool {
    (1..=16).contains(&k.len())
        && k.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// The session a shell id belongs to: `Some(session)` for `<session>::term` and
/// `<session>::term-<k>` (`k` is `[a-z0-9]{1,16}`), `None` for anything else.
pub fn owner(id: &str) -> Option<&str> {
    let (session, rest) = id.split_once(FIRST)?;
    if session.is_empty() || session.contains(FIRST) {
        return None;
    }
    match rest {
        "" => Some(session),
        _ => valid_key(rest.strip_prefix('-')?).then_some(session),
    }
}

/// The same question for a tmux session name with `tmux::PREFIX` already stripped.
/// tmux sanitizes `:` to `_`, so `abc::term-x1` is `abc__term-x1`. Returns the (sanitized)
/// session and the shell id rebuilt from it.
pub fn owner_of_tmux_rest(rest: &str) -> Option<(&str, String)> {
    let (session, tail) = rest.split_once("__term")?;
    if session.is_empty() {
        return None;
    }
    let id = format!("{session}{FIRST}{tail}");
    owner(&id)?;
    Some((session, id))
}

/// Every shell id of `session` among PTY registry ids and tmux session names (with
/// `tmux::PREFIX` already stripped). `own_tmux_rest` is the session's own sanitized tmux
/// name, prefix stripped. The first shell is always included; the result has no duplicates.
pub fn collect<'a>(
    session: &str,
    own_tmux_rest: &str,
    registry: impl IntoIterator<Item = &'a str>,
    tmux_rests: impl IntoIterator<Item = &'a str>,
) -> Vec<String> {
    let mut ids = vec![first(session)];
    for id in registry {
        if owner(id) == Some(session) {
            ids.push(id.to_string());
        }
    }
    for rest in tmux_rests {
        if let Some((s, id)) = owner_of_tmux_rest(rest) {
            if s == own_tmux_rest {
                ids.push(id);
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    ids.retain(|id| seen.insert(id.clone()));
    ids
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owner_reads_first_and_extra_shells() {
        assert_eq!(owner("abc::term"), Some("abc"));
        assert_eq!(owner("abc::term-x1"), Some("abc"));
        assert_eq!(owner("abc"), None);
        assert_eq!(owner("::term"), None);
        assert_eq!(owner("abc::term-"), None);
        assert_eq!(owner("abc::term-X!"), None);
        assert_eq!(owner("abc::terminal"), None);
        assert_eq!(first("abc"), "abc::term");
    }

    #[test]
    fn collect_finds_registered_and_tmux_only_shells_once() {
        let registry = ["abc::term", "abc::term-x1", "abc", "zzz::term-q"];
        let tmux = ["abc__term-x1", "abc__term-y2", "abc", "zzz__term"];
        assert_eq!(
            collect("abc", "abc", registry, tmux),
            vec!["abc::term", "abc::term-x1", "abc::term-y2"]
        );
        // Nothing found anywhere: the first shell is still named.
        assert_eq!(collect("abc", "abc", [], []), vec!["abc::term"]);
    }

    #[test]
    fn owner_of_tmux_rest_undoes_the_sanitizing() {
        assert_eq!(
            owner_of_tmux_rest("abc__term"),
            Some(("abc", "abc::term".into()))
        );
        assert_eq!(
            owner_of_tmux_rest("abc__term-x1"),
            Some(("abc", "abc::term-x1".into()))
        );
        assert_eq!(owner_of_tmux_rest("abc"), None);
        assert_eq!(owner_of_tmux_rest("__term"), None);
        assert_eq!(owner_of_tmux_rest("abc__terminal"), None);
    }
}
