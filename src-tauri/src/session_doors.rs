//! Which of Conduit's doors a session gets at spawn (memory addendum 1.4). Pure.
//!
//! Privacy says who may read a session; isolation says what it may read. A private session
//! gets no door through which its work could leave (app control, machines, services, plugin
//! servers, Continuity), and its agent's own shared memory is switched off. An isolated
//! session gets all of that, and also none of the doors through which it could read beyond
//! its own work: no plugin skills, no Conduit skill (it teaches app control), no user-level
//! MCP servers. Every door is still checked again when it is used; this decides delivery.
//!
//! Not containment: the user MCP, services and plugin limits hold for Claude (and Command
//! Code's worktree file) only. For other agents isolation is what Conduit withholds.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DoorInput {
    /// `silo || local_only`.
    pub private: bool,
    pub isolated: bool,
    /// `Session.use_worktree`: Conduit (or Claude's `--worktree`) makes it its own folder.
    pub has_worktree: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Doors {
    pub app_control: bool,
    pub machines: bool,
    /// Connected services (`agent::service_denies` when false; Claude only).
    pub services: bool,
    /// App plugins' MCP servers and the plugin tools server.
    pub plugin_servers: bool,
    /// App plugins' skills (`--plugin-dir` snapshots).
    pub plugin_skills: bool,
    /// Conduit's own `conduit-plugin` skills (they teach app control).
    pub conduit_skill: bool,
    /// The user's own MCP servers. False: a strict config holding only Conduit's blocks.
    pub user_mcp: bool,
    pub continuity: bool,
    /// Switch off the agent's own shared memory (Claude's auto memory, Codex's memories).
    pub own_memory_off: bool,
    /// Ask before starting an agent whose own memory cannot be switched off.
    pub ask_for_own_memory: bool,
}

pub fn doors(i: &DoorInput) -> Doors {
    let closed = i.private || i.isolated;
    Doors {
        app_control: !closed,
        machines: !closed,
        services: !closed,
        plugin_servers: !closed,
        plugin_skills: !i.isolated,
        conduit_skill: !i.isolated,
        user_mcp: !i.isolated,
        continuity: !closed,
        own_memory_off: closed,
        ask_for_own_memory: closed,
    }
}

/// An isolated session never runs in the shared project folder, which holds every other
/// session's worktree and uncommitted work.
pub fn may_start(i: &DoorInput) -> Result<(), &'static str> {
    if i.isolated && !i.has_worktree {
        Err(crate::store::ISOLATED_NEEDS_WORKTREE)
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(private: bool, isolated: bool) -> Doors {
        doors(&DoorInput {
            private,
            isolated,
            has_worktree: true,
        })
    }

    #[test]
    fn a_shared_session_gets_every_door() {
        let x = d(false, false);
        assert!(x.app_control && x.machines && x.services && x.plugin_servers);
        assert!(x.plugin_skills && x.conduit_skill && x.user_mcp && x.continuity);
        assert!(!x.own_memory_off && !x.ask_for_own_memory);
    }

    #[test]
    fn a_private_session_keeps_its_reading_doors_and_loses_the_leaving_ones() {
        let x = d(true, false);
        assert!(!x.app_control && !x.machines && !x.services && !x.plugin_servers);
        assert!(!x.continuity && x.own_memory_off && x.ask_for_own_memory);
        assert!(x.plugin_skills && x.conduit_skill && x.user_mcp);
    }

    #[test]
    fn an_isolated_session_gets_none_whether_private_or_not() {
        for private in [false, true] {
            let x = d(private, true);
            assert!(!x.app_control && !x.machines && !x.services && !x.plugin_servers);
            assert!(!x.plugin_skills && !x.conduit_skill && !x.user_mcp && !x.continuity);
            assert!(x.own_memory_off && x.ask_for_own_memory);
        }
    }

    #[test]
    fn an_isolated_session_without_a_worktree_does_not_start() {
        let no = DoorInput {
            isolated: true,
            ..Default::default()
        };
        assert_eq!(may_start(&no), Err(crate::store::ISOLATED_NEEDS_WORKTREE));
        assert!(may_start(&DoorInput::default()).is_ok());
        assert!(may_start(&DoorInput {
            isolated: true,
            has_worktree: true,
            ..Default::default()
        })
        .is_ok());
    }
}
