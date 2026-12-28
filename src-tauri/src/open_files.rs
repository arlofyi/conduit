//! How many files this process may hold open. macOS starts an app from the Dock or Finder
//! with a soft limit of 256, which terminals, sockets and SQLite files together can pass;
//! then nothing opens: no terminal, no saved state. The hard limit is far higher, and a
//! process may raise its own soft limit up to it.

/// What Conduit asks for: macOS's own `OPEN_MAX`, which `setrlimit` always accepts.
const WANTED: u64 = 10_240;

/// The soft limit to set, or None when the present one is already enough. Pure.
fn raised(soft: u64, hard: u64) -> Option<u64> {
    let to = WANTED.min(hard);
    (to > soft).then_some(to)
}

/// Raise the limit, once, before anything opens files. A failure is logged and the app runs
/// on with the limit it was given.
pub fn raise() {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: both calls read or write one struct we own.
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) != 0 {
            return;
        }
        let Some(to) = raised(limit.rlim_cur, limit.rlim_max) else {
            return;
        };
        limit.rlim_cur = to;
        if libc::setrlimit(libc::RLIMIT_NOFILE, &limit) != 0 {
            crate::diag::warn(
                "app",
                format!(
                    "could not raise the open file limit: {}",
                    std::io::Error::last_os_error()
                ),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_low_limit_is_raised_within_the_hard_one_and_a_high_one_is_left_alone() {
        assert_eq!(raised(256, u64::MAX), Some(WANTED));
        assert_eq!(raised(256, 1024), Some(1024));
        assert_eq!(raised(256, 256), None);
        assert_eq!(raised(WANTED, u64::MAX), None);
        assert_eq!(raised(1_048_576, u64::MAX), None);
    }
    #[test]
    fn the_system_takes_the_raised_limit() {
        raise();
        let mut now = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // SAFETY: reads into one struct we own.
        assert_eq!(unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut now) }, 0);
        assert_eq!(raised(now.rlim_cur, now.rlim_max), None);
    }
}
