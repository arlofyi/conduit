//! The service supervisor against real programs: a stand-in service (`/bin/sh`) through
//! start, a line each way, crash and restart up to `failed`, stop by SIGTERM with its whole
//! process group, the quit-path kill, a stop during backoff, a restart on a new hash, and
//! the re-check before every start.
//!
//! POSIX only; one test at a time, for the fork/fd race `tests/cli_jobs.rs` documents.

#![cfg(unix)]

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use conduit_tauri_lib::plugin_service::{ServiceSpec, Services, Timings, Wanted};
use serde_json::Value;

static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

fn serial() -> MutexGuard<'static, ()> {
    ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner())
}

type Events = Arc<Mutex<Vec<Value>>>;

struct Fx {
    _serial: MutexGuard<'static, ()>,
    dir: PathBuf,
    events: Events,
}

impl Drop for Fx {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn fx() -> Fx {
    let serial = serial();
    let dir = std::env::temp_dir().join(format!("conduit-service-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    Fx {
        _serial: serial,
        dir,
        events: Arc::new(Mutex::new(Vec::new())),
    }
}

fn short() -> Timings {
    Timings {
        backoff_start_ms: 10,
        backoff_max_ms: 40,
        stable_run_ms: 60_000,
        fail_exits: 5,
        fail_window_ms: 300_000,
        stop_grace_ms: 500,
    }
}

fn services(fx: &Fx, t: Timings) -> Services {
    let sink = fx.events.clone();
    Services::with_timings(Arc::new(move |v| sink.lock().unwrap().push(v)), t)
}

fn wanted(fx: &Fx, hash: &str, script: &str) -> Wanted {
    Wanted {
        id: "svc".into(),
        hash: hash.into(),
        dir: fx.dir.clone(),
        spec: ServiceSpec {
            command: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            // A PATH of its own: the login shell is never asked for one in a test.
            env: BTreeMap::from([("PATH".to_string(), "/bin:/usr/bin".to_string())]),
        },
    }
}

fn eventually(secs: u64, mut ok: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < end {
        if ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    ok()
}

fn lines(events: &Events) -> Vec<String> {
    events
        .lock()
        .unwrap()
        .iter()
        .filter(|e| e["id"] == "svc" && e["kind"] == "line")
        .map(|e| e["line"].as_str().unwrap().to_string())
        .collect()
}

fn alive(pid: u32) -> bool {
    Command::new("/bin/kill")
        .args(["-0", &pid.to_string()])
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

const ECHO: &str = "echo ready; while read l; do echo \"got:$l\"; done";
const CHILD: &str = "sleep 300 & echo $!; wait";

/// The pid of the `sleep` the service started (its first line).
fn sleep_pid(events: &Events) -> u32 {
    assert!(eventually(5, || !lines(events).is_empty()));
    lines(events)[0].parse().unwrap()
}

#[test]
fn a_line_each_way() {
    let fx = fx();
    let s = services(&fx, short());
    s.sync(vec![wanted(&fx, "h1", ECHO)]);
    assert!(eventually(5, || s.status("svc").state == "running"));
    assert!(eventually(5, || lines(&fx.events).contains(&"ready".to_string())));
    assert!(s.status("svc").pid.is_some());
    s.send("svc", "hi").unwrap();
    assert!(eventually(5, || lines(&fx.events).contains(&"got:hi".to_string())));
    assert_eq!(s.recent("svc"), vec!["ready", "got:hi"]);
    assert!(s.send("svc", "a\nb").is_err());
    assert!(s
        .send(
            "svc",
            &"x".repeat(conduit_tauri_lib::plugin_service::MAX_LINE_BYTES + 1)
        )
        .is_err());
    // A status event was sent for the running state.
    assert!(fx
        .events
        .lock()
        .unwrap()
        .iter()
        .any(|e| e["kind"] == "status" && e["status"]["state"] == "running"));
    s.sync(vec![]);
    assert_eq!(s.status("svc").state, "off");
    assert_eq!(
        s.send("svc", "hi").unwrap_err(),
        "The service is not running."
    );
}

#[test]
fn a_service_that_keeps_exiting_is_marked_failed() {
    let fx = fx();
    let s = services(&fx, short());
    s.sync(vec![wanted(&fx, "h1", "echo oops >&2; exit 3")]);
    assert!(eventually(10, || s.status("svc").state == "failed"));
    let st = s.status("svc");
    assert_eq!(st.restarts, 4);
    assert!(st.last_exit.unwrap().contains('3'));
    assert!(s.log("svc").contains("oops"));
    // Restart clears `failed`.
    s.restart("svc").unwrap();
    assert_ne!(s.status("svc").state, "failed");
    // It runs again, from a fresh count, and fails again in its own time.
    assert!(eventually(10, || s.status("svc").state == "failed"));
    assert_eq!(s.status("svc").restarts, 4);
    s.sync(vec![]);
}

#[test]
fn stopping_kills_the_whole_group() {
    let fx = fx();
    let s = services(&fx, short());
    s.sync(vec![wanted(&fx, "h1", CHILD)]);
    let pid = sleep_pid(&fx.events);
    assert!(alive(pid));
    s.sync(vec![]);
    assert!(
        eventually(5, || !alive(pid)),
        "the service's child outlived it"
    );
    assert_eq!(s.status("svc").state, "off");
}

#[test]
fn stop_all_now_kills_the_whole_group() {
    let fx = fx();
    let s = services(&fx, short());
    s.sync(vec![wanted(&fx, "h1", CHILD)]);
    let pid = sleep_pid(&fx.events);
    let t = Instant::now();
    s.stop_all_now();
    assert!(t.elapsed() < Duration::from_millis(200));
    assert!(
        eventually(5, || !alive(pid)),
        "the service's child outlived it"
    );
    // Nothing starts again after it.
    s.sync(vec![wanted(&fx, "h2", CHILD)]);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(lines(&fx.events).len(), 1);
}

#[test]
fn a_stop_during_backoff_returns_at_once() {
    let fx = fx();
    let s = services(
        &fx,
        Timings {
            backoff_start_ms: 30_000,
            ..short()
        },
    );
    s.sync(vec![wanted(&fx, "h1", "exit 0")]);
    assert!(eventually(5, || s.status("svc").state == "backoff"));
    let t = Instant::now();
    s.sync(vec![]);
    assert!(
        t.elapsed() < Duration::from_millis(500),
        "{:?}",
        t.elapsed()
    );
    assert_eq!(s.status("svc").state, "off");
}

#[test]
fn a_changed_hash_restarts_with_a_new_pid() {
    let fx = fx();
    let s = services(&fx, short());
    s.sync(vec![wanted(&fx, "h1", ECHO)]);
    assert!(eventually(5, || s.status("svc").state == "running"));
    let first = s.status("svc").pid.unwrap();
    s.sync(vec![wanted(&fx, "h1", ECHO)]);
    assert_eq!(
        s.status("svc").pid,
        Some(first),
        "an unchanged hash restarted it"
    );
    s.sync(vec![wanted(&fx, "h2", ECHO)]);
    assert!(eventually(5, || s.status("svc").state == "running"));
    let second = s.status("svc").pid.unwrap();
    assert_ne!(first, second);
    assert!(eventually(5, || !alive(first)));
    s.sync(vec![]);
}

#[test]
fn not_started_again_once_no_longer_wanted() {
    let fx = fx();
    let asked = Arc::new(AtomicUsize::new(0));
    let counter = asked.clone();
    let s = services(&fx, short()).with_still_wanted(Arc::new(move |id, hash| {
        assert_eq!((id, hash), ("svc", "h1"));
        // Yes for the first start, no from then on (files edited during the backoff).
        counter.fetch_add(1, Ordering::SeqCst) == 0
    }));
    s.sync(vec![wanted(&fx, "h1", "echo started; exit 1")]);
    assert!(eventually(5, || asked.load(Ordering::SeqCst) >= 2));
    assert!(eventually(5, || s.status("svc").state == "off"));
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(
        lines(&fx.events),
        vec!["started"],
        "it was started a second time"
    );
    assert_eq!(s.status("svc").restarts, 0);
    s.sync(vec![]);
}
