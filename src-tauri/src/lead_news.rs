//! What a project's Lead is told about the sessions it is driving.
//!
//! A terminal Conductor has news typed into it (`fleet_news.rs`). A Lead is a chat on the
//! agents engine: nothing can be typed into it, and Rust has no HTTP client to push with.
//! So the engine asks. News waits here, numbered, until a poll acknowledges it.
//!
//! - **A Lead hears only about sessions it is driving**: ones it started (`fleet_spawn`)
//!   or messaged (`fleet_send`). Without that, every turn a person finishes in any session
//!   of the project would wake the Lead and cost a model call.
//! - **Numbers only go up, and a poll names the highest it has.** `after` drops what is at
//!   or below that number and answers the rest, so news is removed only once the engine
//!   has shown it holds it. An engine that dies mid-poll loses nothing.
//! - **`epoch` names this run.** The engine can outlive a Conduit restart; the numbers
//!   then start at 1 again while the engine still holds a high one. A poll carrying
//!   another run's epoch is read as "after 0" (`fleet_mcp::lead_news_reply`).
//! - Memory only. Nothing here is written to disk.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Mutex;

use crate::fleet_news::{News, MAX_PENDING};

#[derive(Default)]
struct Project {
    driven: HashSet<String>,
    pending: VecDeque<(u64, News)>,
    last: u64,
}

pub struct LeadNews {
    epoch: String,
    projects: Mutex<HashMap<String, Project>>,
}

impl Default for LeadNews {
    fn default() -> Self {
        LeadNews {
            epoch: uuid::Uuid::new_v4().to_string(),
            projects: Mutex::new(HashMap::new()),
        }
    }
}

impl LeadNews {
    /// This run's name. Made once, when Conduit starts.
    pub fn epoch(&self) -> &str {
        &self.epoch
    }

    /// The Lead started or messaged this session, so it wants to hear what becomes of it.
    pub fn drive(&self, project_id: &str, session_id: &str) {
        self.lock()
            .entry(project_id.to_string())
            .or_default()
            .driven
            .insert(session_id.to_string());
    }

    pub fn drives(&self, project_id: &str, session_id: &str) -> bool {
        self.lock()
            .get(project_id)
            .is_some_and(|p| p.driven.contains(session_id))
    }

    /// Queues one item and returns its number. A session's newer news replaces its older:
    /// "finished" after "needs input" is the only one still true.
    pub fn push(&self, project_id: &str, news: News) -> u64 {
        let mut map = self.lock();
        let project = map.entry(project_id.to_string()).or_default();
        project
            .pending
            .retain(|(_, n)| n.worker_id != news.worker_id);
        project.last += 1;
        project.pending.push_back((project.last, news));
        while project.pending.len() > MAX_PENDING {
            project.pending.pop_front();
        }
        project.last
    }

    /// Drops everything numbered `after` or below, and returns the rest in order.
    pub fn after(&self, project_id: &str, after: u64) -> Vec<(u64, News)> {
        let mut map = self.lock();
        let Some(project) = map.get_mut(project_id) else {
            return Vec::new();
        };
        project.pending.retain(|(seq, _)| *seq > after);
        project.pending.iter().cloned().collect()
    }

    /// A session was removed: it is no longer driven and there is nothing left to say of it.
    pub fn forget_session(&self, session_id: &str) {
        for project in self.lock().values_mut() {
            project.driven.remove(session_id);
            project.pending.retain(|(_, n)| n.worker_id != session_id);
        }
    }

    pub fn forget_project(&self, project_id: &str) {
        self.lock().remove(project_id);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Project>> {
        self.projects.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fleet_news::What;

    fn news(id: &str, what: What) -> News {
        News {
            worker_id: id.into(),
            worker_name: format!("name-{id}"),
            what,
        }
    }

    fn numbers(items: &[(u64, News)]) -> Vec<u64> {
        items.iter().map(|(n, _)| *n).collect()
    }

    #[test]
    fn news_is_numbered_and_acknowledged_by_number() {
        let q = LeadNews::default();
        let a = q.push("p1", news("w1", What::Finished));
        let b = q.push("p1", news("w2", What::NeedsInput));
        assert!(b > a);
        assert_eq!(q.after("p1", 0).len(), 2);
        assert_eq!(
            q.after("p1", 0).len(),
            2,
            "not acknowledged, so served again"
        );
        assert_eq!(numbers(&q.after("p1", a)), vec![b]);
        assert!(q.after("p1", b).is_empty());
    }

    #[test]
    fn a_sessions_newer_news_replaces_its_older() {
        let q = LeadNews::default();
        q.push("p1", news("w1", What::NeedsInput));
        let later = q.push("p1", news("w1", What::Finished));
        let items = q.after("p1", 0);
        assert_eq!(numbers(&items), vec![later]);
        assert_eq!(items[0].1.what, What::Finished);
    }

    #[test]
    fn a_number_is_never_used_twice_even_after_everything_was_acknowledged() {
        let q = LeadNews::default();
        let a = q.push("p1", news("w1", What::Finished));
        assert!(q.after("p1", a).is_empty());
        assert!(q.push("p1", news("w2", What::Finished)) > a);
    }

    #[test]
    fn the_queue_is_bounded_and_keeps_the_newest() {
        let q = LeadNews::default();
        let mut last = 0;
        for i in 0..MAX_PENDING + 5 {
            last = q.push("p1", news(&format!("w{i}"), What::Finished));
        }
        let items = q.after("p1", 0);
        assert_eq!(items.len(), MAX_PENDING);
        assert_eq!(items.last().unwrap().0, last);
    }

    #[test]
    fn one_projects_news_is_not_anothers() {
        let q = LeadNews::default();
        q.push("p1", news("w1", What::Finished));
        assert!(q.after("p2", 0).is_empty());
        q.drive("p1", "w1");
        assert!(!q.drives("p2", "w1"));
    }

    #[test]
    fn a_removed_session_is_no_longer_driven_and_has_no_news() {
        let q = LeadNews::default();
        q.drive("p1", "w1");
        q.push("p1", news("w1", What::Finished));
        q.forget_session("w1");
        assert!(!q.drives("p1", "w1"));
        assert!(q.after("p1", 0).is_empty());
    }

    #[test]
    fn a_removed_project_keeps_nothing() {
        let q = LeadNews::default();
        q.drive("p1", "w1");
        q.push("p1", news("w1", What::Finished));
        q.forget_project("p1");
        assert!(!q.drives("p1", "w1"));
        assert!(q.after("p1", 0).is_empty());
    }

    #[test]
    fn each_run_has_its_own_epoch() {
        assert_ne!(LeadNews::default().epoch(), LeadNews::default().epoch());
        assert!(!LeadNews::default().epoch().is_empty());
    }
}
