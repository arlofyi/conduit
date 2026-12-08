//! Worktree helpers for per-session isolation. Creation is delegated to Claude Code
//! (`claude --worktree`); this module computes the deterministic names/paths Claude
//! uses and owns the one mutation Conduit performs: removing a worktree on delete.

use std::path::Path;

/// A filesystem/branch-safe slug: lowercase ASCII alnum with single hyphens, plus a
/// short uid suffix so two sessions with the same name don't collide. Matches the
/// `<slug>` Claude turns into `.claude/worktrees/<slug>` and branch `worktree-<slug>`.
pub fn slug(name: &str, uid: &str) -> String {
    let mut base = String::new();
    let mut prev_hyphen = false;
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            base.push(c.to_ascii_lowercase());
            prev_hyphen = false;
        } else if !prev_hyphen {
            base.push('-');
            prev_hyphen = true;
        }
    }
    let trimmed = base.trim_matches('-');
    let base = if trimmed.is_empty() {
        "session"
    } else {
        trimmed
    };
    // uid is always an ASCII UUID, so byte-slicing here can't split a multibyte char.
    let short = &uid[..uid.len().min(6)];
    format!("{base}-{short}")
}

/// Whether `s` is an acceptable caller-supplied worktree slug: `^[a-z0-9]+(-[a-z0-9]+)*$`,
/// 1 to 60 chars, ASCII only. Lowercase alnum runs joined by single hyphens, so it can
/// never be empty, absolute, or contain `..` or a separator.
pub fn valid_slug(s: &str) -> bool {
    (1..=60).contains(&s.len())
        && s.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
}

/// The directory Claude creates for `--worktree <slug>`: `<repo>/.claude/worktrees/<slug>`.
pub fn worktree_path(project_path: &str, slug: &str) -> String {
    Path::new(project_path)
        .join(".claude")
        .join("worktrees")
        .join(slug)
        .to_string_lossy()
        .into_owned()
}

/// The branch Claude creates for `--worktree <slug>`: `worktree-<slug>`.
pub fn branch_name(slug: &str) -> String {
    format!("worktree-{slug}")
}

/// Decide where a worktree session should run and whether to pass `--worktree`.
/// If the worktree dir already exists, re-enter it directly (cwd = `wt_path`, no
/// `--worktree`, so Claude doesn't try to recreate it). Otherwise stay in the repo
/// root and pass `--worktree <slug>` so Claude creates it.
pub fn spawn_target(
    repo_root: &str,
    slug: &str,
    wt_path: &str,
    wt_exists: bool,
) -> (String, Option<String>) {
    if wt_exists {
        (wt_path.to_string(), None)
    } else {
        (repo_root.to_string(), Some(slug.to_string()))
    }
}

/// True if the worktree has uncommitted changes or untracked files, so a plain
/// `git worktree remove` would refuse and removal needs `--force`. If git can't be
/// run or errors, we assume DIRTY — this gates a destructive force-remove, so the
/// safe default for an unknown state is to keep the data and warn.
pub fn is_dirty(worktree_path: &str) -> bool {
    match crate::git::command(worktree_path)
        .args(["status", "--porcelain"])
        .output()
    {
        Ok(o) if o.status.success() => !o.stdout.is_empty(),
        _ => true,
    }
}

/// Create a NEW worktree Conduit itself manages, for adapters with no built-in
/// `--worktree` flag (SPEC-A, all non-Claude adapters). Runs `git worktree add -b
/// <branch> <worktree_path> <base_ref>` from `repo_path`. Fails closed on any
/// ambiguity rather than guessing -- mirrors `is_dirty`'s "assume the conservative
/// outcome" philosophy, adapted to creation:
///   - target path already exists (any kind, even non-git-worktree junk) -> Err
///     WITHOUT touching it (never silently reuse/overwrite an existing directory).
///   - `git worktree add` itself fails (branch collision, `base_ref` doesn't resolve,
///     or `repo_path` isn't a repo at all) -> Err(stderr), propagated verbatim.
///
/// Never pass `--force` to the underlying git call: a pre-existing directory must
/// always be rejected here, not clobbered.
pub fn add(
    repo_path: &str,
    worktree_path: &str,
    branch: &str,
    base_ref: &str,
) -> Result<(), String> {
    if Path::new(worktree_path).exists() {
        return Err("worktree-path-exists".into());
    }
    let out = crate::git::command(repo_path)
        .args(["worktree", "add", "-b", branch, worktree_path, base_ref])
        .output()
        .map_err(|e| format!("git worktree add: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Remove a worktree via `git worktree remove`, run from the main repo. `force`
/// discards a dirty tree. The branch (`worktree-<slug>`) is left intact so commits
/// survive — branch deletion is out of scope.
pub fn remove(repo_path: &str, worktree_path: &str, force: bool) -> Result<(), String> {
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(worktree_path);
    let out = crate::git::command(repo_path)
        .args(&args)
        .output()
        .map_err(|e| format!("git worktree remove: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// True when two git common dirs are the same directory once links and `..` are resolved.
/// False if either cannot be resolved: an unknown answer is never "same repo".
pub fn same_repo(project_common_dir: &Path, cwd_common_dir: &Path) -> bool {
    match (
        std::fs::canonicalize(project_common_dir),
        std::fs::canonicalize(cwd_common_dir),
    ) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// `(toplevel, common dir)` of the repository containing `dir`. A relative common dir
/// (git prints `.git` from a main checkout) is resolved against `dir`.
fn toplevel_and_common_dir(dir: &str) -> Option<(String, std::path::PathBuf)> {
    let run = |arg: &str| -> Option<String> {
        let out = crate::git::command(dir)
            .args(["rev-parse", arg])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (!text.is_empty()).then_some(text)
    };
    let top = run("--show-toplevel")?;
    let common = std::path::PathBuf::from(run("--git-common-dir")?);
    let common = if common.is_absolute() {
        common
    } else {
        Path::new(dir).join(common)
    };
    Some((top, common))
}

/// The worktree root (git's own toplevel string) containing `cwd`, but only when `cwd`
/// belongs to the same repository as `project_path`. Any failure is `None`.
pub fn root_for(project_path: &str, cwd: &str) -> Option<String> {
    let (_, project_common) = toplevel_and_common_dir(project_path)?;
    let (top, cwd_common) = toplevel_and_common_dir(cwd)?;
    same_repo(&project_common, &cwd_common).then_some(top)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slug_sanitizes_and_appends_uid() {
        assert_eq!(slug("My Feature", "abcdef123456"), "my-feature-abcdef");
    }

    #[test]
    fn slug_collapses_punctuation_and_trims() {
        assert_eq!(slug("a/b  c!!", "uid123"), "a-b-c-uid123");
    }

    #[test]
    fn slug_falls_back_when_empty() {
        assert_eq!(slug("   ", "abcdef12"), "session-abcdef");
    }

    #[test]
    fn valid_slug_accepts_only_hyphenated_lowercase_alnum() {
        for ok in ["a", "fix-a", "fix-push-main-01abcd", "0", &"a".repeat(60)] {
            assert!(valid_slug(ok), "{ok}");
        }
        for bad in [
            "",
            "Fix-A",
            "fix_a",
            "-fix",
            "fix-",
            "fix--a",
            "../x",
            "a/b",
            "fix a",
            "caf\u{e9}",
            &"a".repeat(61),
        ] {
            assert!(!valid_slug(bad), "{bad}");
        }
    }

    #[test]
    fn worktree_path_is_deterministic() {
        // Normalize separators so the assertion holds on Windows (`\`) too -- the path is
        // built with `Path::join`, which is native-separator by design.
        assert_eq!(
            worktree_path("/repo", "feature-x").replace('\\', "/"),
            "/repo/.claude/worktrees/feature-x"
        );
    }

    #[test]
    fn branch_name_prefixes_worktree() {
        assert_eq!(branch_name("feature-x"), "worktree-feature-x");
    }

    use std::fs;
    use std::process::Command;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn git(args: &[&str], dir: &std::path::Path) {
        let ok = Command::new("git")
            .args(args)
            .current_dir(dir)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        assert!(ok, "git {:?} failed", args);
    }

    fn fresh_repo(tag: &str) -> std::path::PathBuf {
        static N: AtomicU32 = AtomicU32::new(0);
        let n = N.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("conduit_wt_{tag}_{}_{n}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        git(&["init", "-q"], &dir);
        git(&["config", "user.email", "t@t"], &dir);
        git(&["config", "user.name", "t"], &dir);
        fs::write(dir.join("README.md"), "hi").unwrap();
        git(&["add", "."], &dir);
        git(&["commit", "-q", "-m", "init"], &dir);
        dir
    }

    #[test]
    fn is_dirty_reflects_worktree_state() {
        let repo = fresh_repo("dirty");
        let wt = worktree_path(repo.to_str().unwrap(), "feat");
        git(
            &["worktree", "add", "-q", &wt, "-b", "worktree-feat"],
            &repo,
        );

        assert!(!is_dirty(&wt), "fresh worktree should be clean");
        fs::write(std::path::Path::new(&wt).join("new.txt"), "x").unwrap();
        assert!(is_dirty(&wt), "untracked file should read as dirty");
    }

    #[test]
    fn is_dirty_detects_modified_tracked_file() {
        let repo = fresh_repo("modified");
        let wt = worktree_path(repo.to_str().unwrap(), "mod");
        git(&["worktree", "add", "-q", &wt, "-b", "worktree-mod"], &repo);
        assert!(!is_dirty(&wt), "fresh worktree is clean");
        // README.md is a committed tracked file (created in fresh_repo).
        fs::write(std::path::Path::new(&wt).join("README.md"), "changed").unwrap();
        assert!(is_dirty(&wt), "modified tracked file should read as dirty");
    }

    #[test]
    fn is_dirty_assumes_dirty_when_git_errors() {
        // A path with no git repo / nonexistent dir: git errors → we must assume dirty
        // so a destructive force-remove is never silently allowed.
        assert!(is_dirty("/nonexistent/path/conduit-should-not-exist"));
    }

    #[test]
    fn remove_deletes_clean_worktree() {
        let repo = fresh_repo("remove");
        let wt = worktree_path(repo.to_str().unwrap(), "gone");
        git(
            &["worktree", "add", "-q", &wt, "-b", "worktree-gone"],
            &repo,
        );
        assert!(std::path::Path::new(&wt).exists());

        remove(repo.to_str().unwrap(), &wt, false).expect("clean remove should succeed");
        assert!(
            !std::path::Path::new(&wt).exists(),
            "worktree dir should be gone"
        );
    }

    #[test]
    fn remove_force_discards_dirty_worktree() {
        let repo = fresh_repo("force");
        let wt = worktree_path(repo.to_str().unwrap(), "dirty");
        git(
            &["worktree", "add", "-q", &wt, "-b", "worktree-dirty"],
            &repo,
        );
        fs::write(std::path::Path::new(&wt).join("new.txt"), "x").unwrap();

        assert!(
            remove(repo.to_str().unwrap(), &wt, false).is_err(),
            "dirty remove without force should fail"
        );
        remove(repo.to_str().unwrap(), &wt, true).expect("force remove should succeed");
        assert!(!std::path::Path::new(&wt).exists());
    }

    #[test]
    fn spawn_target_reenters_existing_worktree() {
        let (cwd, arg) = spawn_target("/repo", "feat", "/repo/.claude/worktrees/feat", true);
        assert_eq!(cwd, "/repo/.claude/worktrees/feat");
        assert_eq!(arg, None);
    }

    #[test]
    fn spawn_target_creates_when_absent() {
        let (cwd, arg) = spawn_target("/repo", "feat", "/repo/.claude/worktrees/feat", false);
        assert_eq!(cwd, "/repo");
        assert_eq!(arg, Some("feat".to_string()));
    }

    // ---- SPEC-A: Conduit-driven worktree::add ----

    #[test]
    fn add_creates_worktree_on_fresh_branch() {
        let repo = fresh_repo("add_fresh");
        let wt = worktree_path(repo.to_str().unwrap(), "opencode-worker");
        add(
            repo.to_str().unwrap(),
            &wt,
            "worktree-opencode-worker",
            "HEAD",
        )
        .expect("add should succeed");

        assert!(
            std::path::Path::new(&wt).exists(),
            "worktree dir should exist"
        );
        let branches = std::process::Command::new("git")
            .args(["branch", "--list", "worktree-opencode-worker"])
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(
            !String::from_utf8_lossy(&branches.stdout).trim().is_empty(),
            "branch should have been created"
        );
    }

    #[test]
    fn add_fails_closed_when_path_already_exists() {
        let repo = fresh_repo("add_exists");
        let wt = worktree_path(repo.to_str().unwrap(), "taken");
        fs::create_dir_all(&wt).unwrap();
        fs::write(std::path::Path::new(&wt).join("marker.txt"), "pre-existing").unwrap();

        let err = add(repo.to_str().unwrap(), &wt, "worktree-taken", "HEAD").unwrap_err();
        assert_eq!(err, "worktree-path-exists");
        // git must never have been invoked against this path -- the pre-existing file
        // (not something `git worktree add` would create) must still be there untouched.
        assert!(std::path::Path::new(&wt).join("marker.txt").exists());
    }

    #[test]
    fn add_fails_when_base_ref_does_not_resolve() {
        let repo = fresh_repo("add_bad_ref");
        let wt = worktree_path(repo.to_str().unwrap(), "orphan");
        let err = add(
            repo.to_str().unwrap(),
            &wt,
            "worktree-orphan",
            "nonexistent-branch-xyz",
        )
        .unwrap_err();
        assert!(!err.is_empty(), "git's stderr should be propagated");
        assert!(
            !std::path::Path::new(&wt).exists(),
            "a failed add must not leave a partial directory"
        );
    }

    #[test]
    fn add_fails_when_repo_path_is_not_a_git_repo() {
        static N: AtomicU32 = AtomicU32::new(0);
        let n = N.fetch_add(1, Ordering::SeqCst);
        let plain_dir =
            std::env::temp_dir().join(format!("conduit_wt_not_a_repo_{}_{n}", std::process::id()));
        let _ = fs::remove_dir_all(&plain_dir);
        fs::create_dir_all(&plain_dir).unwrap();

        let wt = plain_dir.join("wt");
        let err = add(
            plain_dir.to_str().unwrap(),
            wt.to_str().unwrap(),
            "worktree-x",
            "HEAD",
        )
        .unwrap_err();
        assert!(!err.is_empty());
    }

    fn git_available() -> bool {
        Command::new("git")
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    fn canon(p: &str) -> std::path::PathBuf {
        fs::canonicalize(p).unwrap()
    }

    #[test]
    fn root_for_resolves_main_and_linked_worktrees() {
        if !git_available() {
            return;
        }
        let repo = fresh_repo("rootfor");
        let repo_s = repo.to_str().unwrap();
        let wt = repo.with_file_name(format!(
            "{}_linked",
            repo.file_name().unwrap().to_string_lossy()
        ));
        let _ = fs::remove_dir_all(&wt);
        git(
            &[
                "worktree",
                "add",
                "-q",
                wt.to_str().unwrap(),
                "-b",
                "rootfor-b",
            ],
            &repo,
        );
        fs::create_dir_all(repo.join("sub")).unwrap();
        fs::create_dir_all(wt.join("sub")).unwrap();

        let got = root_for(repo_s, repo.join("sub").to_str().unwrap()).unwrap();
        assert_eq!(canon(&got), canon(repo_s));
        let got = root_for(repo_s, wt.to_str().unwrap()).unwrap();
        assert_eq!(canon(&got), canon(wt.to_str().unwrap()));
        let got = root_for(repo_s, wt.join("sub").to_str().unwrap()).unwrap();
        assert_eq!(canon(&got), canon(wt.to_str().unwrap()));
    }

    #[test]
    fn root_for_rejects_other_repos_missing_and_non_git_dirs() {
        if !git_available() {
            return;
        }
        let repo = fresh_repo("rootfor_a");
        let other = fresh_repo("rootfor_b");
        let repo_s = repo.to_str().unwrap();
        assert_eq!(root_for(repo_s, other.to_str().unwrap()), None);
        let missing = repo.join("does-not-exist");
        assert_eq!(root_for(repo_s, missing.to_str().unwrap()), None);
        let plain = std::env::temp_dir().join(format!("conduit_wt_plain_{}", std::process::id()));
        fs::create_dir_all(&plain).unwrap();
        assert_eq!(root_for(repo_s, plain.to_str().unwrap()), None);
    }

    #[test]
    fn same_repo_compares_canonical_paths() {
        let dir = std::env::temp_dir().join(format!("conduit_wt_same_{}", std::process::id()));
        fs::create_dir_all(dir.join("a")).unwrap();
        assert!(same_repo(
            &dir.join("a"),
            &dir.join("a").join("..").join("a")
        ));
        assert!(!same_repo(&dir.join("a"), &dir.join("missing")));
        assert!(!same_repo(&dir.join("missing"), &dir.join("a")));
    }
}
