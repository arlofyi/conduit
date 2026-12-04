//! Shared by the integration tests that run the generated `conduit` shim as a process.

use std::process::{Command, Output};
use std::time::Duration;

/// `Command::output`, retried while Linux answers "Text file busy" (ETXTBSY).
///
/// These tests write the shim and then exec it, while other tests in the same process fork
/// children on other threads. A child forked in the instant the shim's write handle is open
/// keeps that handle until it execs, and an exec of a file someone holds open for writing
/// fails. It is a property of the test harness, not of the shim, and it clears within
/// milliseconds. `cli_jobs.rs` sidesteps the same race by running one test at a time.
pub trait RunShim {
    fn run(&mut self) -> std::io::Result<Output>;
}

impl RunShim for Command {
    fn run(&mut self) -> std::io::Result<Output> {
        let mut tries = 0;
        loop {
            match self.output() {
                Err(e) if e.kind() == std::io::ErrorKind::ExecutableFileBusy && tries < 50 => {
                    tries += 1;
                    std::thread::sleep(Duration::from_millis(20));
                }
                other => return other,
            }
        }
    }
}
