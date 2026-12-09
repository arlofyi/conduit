//! The service supervisor against real programs: a stand-in service (`/bin/sh`) through
//! start, a line each way, crash and restart up to `failed`, stop by SIGTERM with its whole
//! process group, the quit-path kill, a stop during backoff, a restart on a new hash, and
//! the re-check before every start, the spawn record and the startup sweep of a survivor.
//!
//! POSIX only; one test at a time, for the fork/fd race `tests/cli_jobs.rs` documents.

#![cfg(unix)]

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use conduit_tauri_lib::plugin_service::{
    observe_process, sweep_survivors, Lookup, Record, ServiceSpec, Services, Timings, Wanted,
};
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
    // A PATH of its own: the login shell is never asked for one in a test.
    Services::with_timings(Arc::new(move |v| sink.lock().unwrap().push(v)), t)
        .with_path(Arc::new(|| Some("/bin:/usr/bin".to_string())))
}

fn wanted(fx: &Fx, hash: &str, script: &str) -> Wanted {
    Wanted {
        id: "svc".into(),
        hash: hash.into(),
        dir: fx.dir.clone(),
        files: None,
        spec: ServiceSpec {
            command: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            env: BTreeMap::new(),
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

/// Ignores TERM (and so does its background child), prints the child's pid then its own.
const DEAF: &str = "trap '' TERM; sleep 300 & echo $!; echo $$; while :; do sleep 1; done";

fn deaf_pids(events: &Events) -> (u32, u32) {
    assert!(eventually(5, || lines(events).len() >= 2));
    let l = lines(events);
    (l[0].parse().unwrap(), l[1].parse().unwrap())
}

#[test]
fn a_service_that_ignores_term_is_killed_after_the_grace() {
    let fx = fx();
    let s = services(&fx, short()); // 500 ms grace
    s.sync(vec![wanted(&fx, "h1", DEAF)]);
    let (child, shell) = deaf_pids(&fx.events);
    let t = Instant::now();
    s.sync(vec![]);
    let took = t.elapsed();
    assert!(
        took >= Duration::from_millis(400),
        "returned before the grace: {took:?}"
    );
    assert!(took < Duration::from_secs(3), "{took:?}");
    assert!(eventually(5, || !alive(child) && !alive(shell)));
}

#[test]
fn stop_all_now_during_a_restart_in_its_grace_leaves_nothing_alive() {
    let fx = fx();
    let s = Arc::new(services(
        &fx,
        Timings {
            stop_grace_ms: 3_000,
            ..short()
        },
    ));
    s.sync(vec![wanted(&fx, "h1", DEAF)]);
    let (child, shell) = deaf_pids(&fx.events);
    let r = s.clone();
    let restarting = std::thread::spawn(move || r.restart("svc"));
    // Inside the restart's grace: TERM was ignored, the stop is waiting.
    std::thread::sleep(Duration::from_millis(300));
    assert!(alive(shell));
    s.stop_all_now();
    let _ = restarting.join().unwrap();
    assert!(eventually(5, || !alive(child) && !alive(shell)));
    // The restart started nothing after the quit.
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(lines(&fx.events).len(), 2);
    assert_eq!(s.status("svc").state, "off");
}

#[test]
fn a_slow_sync_across_stop_all_now_starts_nothing() {
    let fx = fx();
    let s = Arc::new(services(&fx, short()));
    let w = wanted(&fx, "h1", ECHO);
    let r = s.clone();
    let syncing = std::thread::spawn(move || {
        r.sync_from(|| {
            std::thread::sleep(Duration::from_millis(400));
            vec![w]
        })
    });
    std::thread::sleep(Duration::from_millis(100));
    s.stop_all_now();
    syncing.join().unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert!(lines(&fx.events).is_empty());
    assert_eq!(s.status("svc").state, "off");
    assert!(!s.has_any());
}

#[test]
fn qualifying_again_starts_it_at_the_next_sync() {
    let fx = fx();
    let asked = Arc::new(AtomicUsize::new(0));
    let counter = asked.clone();
    // No for the first start, yes from then on.
    let s = services(&fx, short()).with_still_wanted(Arc::new(move |_, _| {
        counter.fetch_add(1, Ordering::SeqCst) > 0
    }));
    let w = wanted(&fx, "h1", ECHO);
    s.sync(vec![w.clone()]);
    assert!(eventually(5, || asked.load(Ordering::SeqCst) >= 1));
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(s.status("svc").state, "off");
    // Same hash: the ended supervisor does not count as running.
    s.sync(vec![w]);
    assert!(eventually(5, || s.status("svc").state == "running"));
    s.sync(vec![]);
}

#[test]
fn a_reset_failed_service_starts_afresh_at_the_next_sync() {
    let fx = fx();
    let s = services(&fx, short());
    let w = wanted(&fx, "h1", "exit 3");
    s.sync(vec![w.clone()]);
    assert!(eventually(10, || s.status("svc").state == "failed"));
    // Without a reset, the same hash leaves it alone.
    s.sync(vec![w.clone()]);
    assert_eq!(s.status("svc").state, "failed");
    s.reset("svc");
    s.sync(vec![w]);
    assert_ne!(s.status("svc").state, "failed");
    assert!(eventually(10, || s.status("svc").state == "failed"));
    assert_eq!(s.status("svc").restarts, 4, "a fresh count");
    s.sync(vec![]);
}

#[test]
fn send_says_not_reading_once_the_queue_is_full() {
    let fx = fx();
    let s = services(&fx, short()).with_queue_lines(2);
    // Never reads its stdin.
    s.sync(vec![wanted(&fx, "h1", "echo ready; exec sleep 300")]);
    assert!(eventually(5, || lines(&fx.events).contains(&"ready".to_string())));
    let big = "x".repeat(200 * 1024);
    let mut answer = Ok(());
    for _ in 0..10 {
        answer = s.send("svc", &big);
        if answer.is_err() {
            break;
        }
    }
    assert_eq!(answer.unwrap_err(), "The service is not reading.");
    s.sync(vec![]);
}

fn read_record(dir: &std::path::Path) -> Option<Record> {
    serde_json::from_slice(&std::fs::read(dir.join("svc.json")).ok()?).ok()
}

#[test]
fn a_spawn_is_recorded_and_forgotten_when_reaped() {
    let fx = fx();
    let records = fx.dir.join("records");
    let s = services(&fx, short()).with_records(records.clone());
    s.sync(vec![wanted(&fx, "h1", ECHO)]);
    assert!(eventually(5, || s.status("svc").state == "running"));
    let pid = s.status("svc").pid.unwrap();
    assert!(eventually(5, || read_record(&records).is_some()));
    let rec = read_record(&records).unwrap();
    assert_eq!(rec.pid, pid);
    assert_eq!(
        Some(rec.start_time.clone()),
        observe_process(pid).map(|o| o.0)
    );
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(records.join("svc.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
    s.sync(vec![]);
    assert!(
        read_record(&records).is_none(),
        "the record outlived the stop"
    );
    // `stop_all_now` takes it too.
    s.sync(vec![wanted(&fx, "h2", ECHO)]);
    assert!(eventually(5, || read_record(&records).is_some()));
    s.stop_all_now();
    assert!(read_record(&records).is_none());
}

/// A stand-in survivor: its own process group, as a service is.
fn survivor() -> std::process::Child {
    use std::os::unix::process::CommandExt;
    Command::new("/bin/sleep")
        .arg("300")
        .process_group(0)
        .spawn()
        .unwrap()
}

fn exited(child: &mut std::process::Child) -> bool {
    eventually(5, || child.try_wait().ok().flatten().is_some())
}

#[test]
fn the_startup_sweep_kills_a_recorded_survivor_and_spares_a_reused_pid() {
    let fx = fx();
    let records = fx.dir.join("records");
    std::fs::create_dir_all(&records).unwrap();
    let mut left = survivor();
    let mut stranger = survivor();
    let (start, leader) = observe_process(left.id()).unwrap();
    assert!(leader);
    let write = |name: &str, r: &Record| {
        std::fs::write(records.join(name), serde_json::to_vec(r).unwrap()).unwrap()
    };
    write(
        "left.json",
        &Record {
            pid: left.id(),
            start_time: start,
        },
    );
    // Same pid shape, another start time: a pid that was reused since.
    write(
        "stranger.json",
        &Record {
            pid: stranger.id(),
            start_time: "Thu Jan 1 00:00:00 1970".into(),
        },
    );
    sweep_survivors(&records);
    assert!(exited(&mut left), "the recorded survivor is still running");
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        stranger.try_wait().unwrap().is_none(),
        "a process whose start time differs was killed"
    );
    assert_eq!(
        std::fs::read_dir(&records).unwrap().count(),
        0,
        "records kept"
    );
    let _ = stranger.kill();
    let _ = stranger.wait();
}

#[test]
fn restart_starts_a_qualifying_plugin_that_has_no_registered_service() {
    let fx = fx();
    let w = wanted(&fx, "h1", ECHO);
    let found = w.clone();
    let s = services(&fx, short()).with_lookup(Arc::new(move |_| Lookup::Wanted(found.clone())));
    assert!(!s.has_any());
    s.restart("svc").unwrap();
    assert!(eventually(5, || s.status("svc").state == "running"));
    assert!(eventually(5, || lines(&fx.events).contains(&"ready".to_string())));
    s.sync(vec![]);
}
