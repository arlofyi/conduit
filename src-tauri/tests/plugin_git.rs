//! Install and update of a plugin from git, end to end with the REAL system `git`, against
//! a repository built on this machine (a `file://` address through the test-only seam).
//! No network. Skips itself, saying so, when `git` is not on PATH.
//!
//! The repositories are made with `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1`
//! and an inline identity, so the developer's own gitconfig cannot change the outcome.

#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::process::Command;

use conduit_tauri_lib::plugin_git::{install_in, sweep, update_in, Source, SOURCE_FILE};

/// One test at a time: every test forks git from this process (the fork/fd race
/// `tests/cli_jobs.rs` documents).
static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn have_git() -> bool {
    let ok = Command::new("git")
        .arg("--version")
        .output()
        .is_ok_and(|o| o.status.success());
    if !ok {
        eprintln!("NOTICE: git is not on PATH; skipping the plugin_git integration tests");
    }
    ok
}

struct Fx {
    _serial: std::sync::MutexGuard<'static, ()>,
    root: PathBuf,
}

impl Fx {
    fn new() -> Option<Fx> {
        let serial = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        if !have_git() {
            return None;
        }
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("conduit-plugin-git-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("plugins")).unwrap();
        Some(Fx {
            _serial: serial,
            root,
        })
    }
    fn plugins(&self) -> PathBuf {
        self.root.join("plugins")
    }
    fn repo(&self, name: &str) -> PathBuf {
        let r = self.root.join(name);
        std::fs::create_dir_all(&r).unwrap();
        git(&r, &["init", "-q", "-b", "main"]);
        r
    }
    fn url(&self, repo: &Path) -> String {
        format!("file://{}", repo.display())
    }
    /// Names in the plugins folder, sorted.
    fn names(&self) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(self.plugins())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }
}

impl Drop for Fx {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args([
            "-c",
            "user.name=Conduit Test",
            "-c",
            "user.email=test@example.invalid",
        ])
        .args([
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=/dev/null",
        ])
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn commit_all(repo: &Path, msg: &str) {
    git(repo, &["add", "-A"]);
    git(repo, &["commit", "-q", "-m", msg]);
}

fn head(repo: &Path) -> String {
    let out = Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(repo)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn manifest(id: &str) -> String {
    format!(
        r#"{{"id":"{id}","name":"Hello","version":"1.0.0","minAppVersion":"0.1.0","runtime":"app","apiVersion":1}}"#
    )
}

fn plugin_repo(fx: &Fx, name: &str, id: &str) -> PathBuf {
    let r = fx.repo(name);
    std::fs::write(r.join("manifest.json"), manifest(id)).unwrap();
    std::fs::write(r.join("main.js"), "module.exports = 1;\n").unwrap();
    commit_all(&r, "one");
    r
}

fn nothing_installed(_: &str) -> bool {
    false
}

#[test]
fn install_places_the_plugin_without_git_and_with_its_source() {
    let Some(fx) = Fx::new() else { return };
    let repo = plugin_repo(&fx, "repo", "hello-git");
    let id = install_in(
        &fx.plugins(),
        &fx.url(&repo),
        None,
        &nothing_installed,
        true,
    )
    .unwrap();
    assert_eq!(id, "hello-git");
    let dir = fx.plugins().join("hello-git");
    assert!(dir.join("manifest.json").is_file());
    assert!(dir.join("main.js").is_file());
    assert!(!dir.join(".git").exists());
    let source: Source =
        serde_json::from_slice(&std::fs::read(dir.join(SOURCE_FILE)).unwrap()).unwrap();
    assert_eq!(source.url, fx.url(&repo));
    assert_eq!(source.commit, head(&repo));
    assert_eq!(source.r#ref, "");
    assert!(source.installed_at > 0);
    assert_eq!(fx.names(), vec!["hello-git".to_string()]);
}

#[test]
fn install_of_a_branch_records_it() {
    let Some(fx) = Fx::new() else { return };
    let repo = plugin_repo(&fx, "repo", "branchy");
    git(&repo, &["checkout", "-q", "-b", "feat/x"]);
    std::fs::write(repo.join("main.js"), "module.exports = 2;\n").unwrap();
    commit_all(&repo, "two");
    git(&repo, &["checkout", "-q", "main"]);
    install_in(
        &fx.plugins(),
        &fx.url(&repo),
        Some("feat/x"),
        &nothing_installed,
        true,
    )
    .unwrap();
    let dir = fx.plugins().join("branchy");
    assert_eq!(
        std::fs::read_to_string(dir.join("main.js")).unwrap(),
        "module.exports = 2;\n"
    );
    let source: Source =
        serde_json::from_slice(&std::fs::read(dir.join(SOURCE_FILE)).unwrap()).unwrap();
    assert_eq!(source.r#ref, "feat/x");
    let e = install_in(
        &fx.plugins(),
        &fx.url(&repo),
        Some("nope"),
        &nothing_installed,
        true,
    )
    .unwrap_err();
    assert_eq!(e, "That branch or tag was not found.");
}

#[test]
fn a_second_install_of_the_same_id_fails_and_leaves_no_staging() {
    let Some(fx) = Fx::new() else { return };
    let repo = plugin_repo(&fx, "repo", "twice");
    install_in(
        &fx.plugins(),
        &fx.url(&repo),
        None,
        &nothing_installed,
        true,
    )
    .unwrap();
    let e = install_in(
        &fx.plugins(),
        &fx.url(&repo),
        None,
        &nothing_installed,
        true,
    )
    .unwrap_err();
    assert!(e.contains("already installed"), "{e}");
    // A record with that id (the folder gone) refuses it too.
    std::fs::remove_dir_all(fx.plugins().join("twice")).unwrap();
    let recorded = |id: &str| id == "twice";
    assert!(install_in(&fx.plugins(), &fx.url(&repo), None, &recorded, true).is_err());
    assert!(fx.names().is_empty(), "{:?}", fx.names());
}

#[test]
fn a_repository_with_a_symlink_fails() {
    let Some(fx) = Fx::new() else { return };
    let repo = plugin_repo(&fx, "repo", "linked");
    std::os::unix::fs::symlink("/etc/passwd", repo.join("passwd")).unwrap();
    commit_all(&repo, "link");
    let e = install_in(
        &fx.plugins(),
        &fx.url(&repo),
        None,
        &nothing_installed,
        true,
    )
    .unwrap_err();
    assert!(e.contains("symbolic link"), "{e}");
    assert!(fx.names().is_empty(), "{:?}", fx.names());
}

#[test]
fn an_invalid_manifest_fails_with_the_problem() {
    let Some(fx) = Fx::new() else { return };
    let repo = fx.repo("repo");
    std::fs::write(
        repo.join("manifest.json"),
        r#"{"id":"bad-runtime","name":"B","version":"1.0.0","minAppVersion":"0.1.0","runtime":"native"}"#,
    )
    .unwrap();
    std::fs::write(repo.join("main.js"), "1").unwrap();
    commit_all(&repo, "one");
    let e = install_in(
        &fx.plugins(),
        &fx.url(&repo),
        None,
        &nothing_installed,
        true,
    )
    .unwrap_err();
    assert_eq!(e, "unknown runtime 'native'");
    assert!(fx.names().is_empty(), "{:?}", fx.names());
}

#[test]
fn an_id_that_would_name_another_path_is_refused_before_use() {
    let Some(fx) = Fx::new() else { return };
    let repo = fx.repo("repo");
    std::fs::write(repo.join("manifest.json"), manifest("../escape")).unwrap();
    std::fs::write(repo.join("main.js"), "1").unwrap();
    commit_all(&repo, "one");
    let e = install_in(
        &fx.plugins(),
        &fx.url(&repo),
        None,
        &nothing_installed,
        true,
    )
    .unwrap_err();
    assert!(e.contains("not valid"), "{e}");
    assert!(fx.names().is_empty());
    assert!(!fx.root.join("escape").exists());
}

#[test]
fn a_missing_repository_fails_without_naming_its_address() {
    let Some(fx) = Fx::new() else { return };
    let url = fx.url(&fx.root.join("no-such-repo"));
    let e = install_in(&fx.plugins(), &url, None, &nothing_installed, true).unwrap_err();
    assert!(
        e.starts_with("Git could not download that repository."),
        "{e}"
    );
    assert!(!e.contains("no-such-repo"), "{e}");
    assert!(fx.names().is_empty());
}

#[test]
fn update_brings_the_new_files_and_keeps_data_json() {
    let Some(fx) = Fx::new() else { return };
    let repo = plugin_repo(&fx, "repo", "upd");
    install_in(
        &fx.plugins(),
        &fx.url(&repo),
        None,
        &nothing_installed,
        true,
    )
    .unwrap();
    let dir = fx.plugins().join("upd");
    std::fs::write(dir.join("data.json"), r#"{"n":1}"#).unwrap();
    std::fs::write(repo.join("main.js"), "module.exports = 'v2';\n").unwrap();
    commit_all(&repo, "two");
    update_in(&fx.plugins(), "upd", true).unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.join("main.js")).unwrap(),
        "module.exports = 'v2';\n"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("data.json")).unwrap(),
        r#"{"n":1}"#
    );
    let source: Source =
        serde_json::from_slice(&std::fs::read(dir.join(SOURCE_FILE)).unwrap()).unwrap();
    assert_eq!(source.commit, head(&repo));
    assert!(!dir.join(".git").exists());
    assert_eq!(fx.names(), vec!["upd".to_string()]);
}

#[test]
fn an_update_whose_id_changed_fails_and_the_old_folder_is_intact() {
    let Some(fx) = Fx::new() else { return };
    let repo = plugin_repo(&fx, "repo", "stable");
    install_in(
        &fx.plugins(),
        &fx.url(&repo),
        None,
        &nothing_installed,
        true,
    )
    .unwrap();
    let dir = fx.plugins().join("stable");
    std::fs::write(dir.join("data.json"), "{}").unwrap();
    let before = std::fs::read(dir.join(SOURCE_FILE)).unwrap();
    std::fs::write(repo.join("manifest.json"), manifest("renamed")).unwrap();
    commit_all(&repo, "rename");
    let e = update_in(&fx.plugins(), "stable", true).unwrap_err();
    assert!(e.contains("different plugin"), "{e}");
    assert_eq!(
        std::fs::read_to_string(dir.join("manifest.json")).unwrap(),
        manifest("stable")
    );
    assert_eq!(std::fs::read(dir.join(SOURCE_FILE)).unwrap(), before);
    assert!(dir.join("data.json").is_file());
    assert_eq!(fx.names(), vec!["stable".to_string()]);
}

#[test]
fn sweep_clears_what_a_crash_left() {
    let Some(fx) = Fx::new() else { return };
    std::fs::create_dir_all(fx.plugins().join(".staging-x/tree/.git")).unwrap();
    std::fs::create_dir_all(fx.plugins().join(".old-y")).unwrap();
    sweep(&fx.plugins());
    assert!(fx.names().is_empty(), "{:?}", fx.names());
}

/// The central promise, end to end: a hook the PARENT's environment points git at (both
/// `GIT_TEMPLATE_DIR` and `init.templateDir` in a global config named by
/// `GIT_CONFIG_GLOBAL`) never runs during an install. A plain clone with the same parent
/// environment runs it, which proves the trap is armed.
#[test]
fn no_hook_runs_during_an_install() {
    let Some(fx) = Fx::new() else { return };
    let repo = plugin_repo(&fx, "repo", "hookless");
    let marker = fx.root.join("hook-ran");
    let tpl = fx.root.join("template");
    std::fs::create_dir_all(tpl.join("hooks")).unwrap();
    let hook = tpl.join("hooks").join("post-checkout");
    std::fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let global = fx.root.join("global-gitconfig");
    std::fs::write(
        &global,
        format!("[init]\n\ttemplateDir = {}\n", tpl.display()),
    )
    .unwrap();

    let planted = [
        ("GIT_TEMPLATE_DIR", tpl.as_os_str().to_owned()),
        ("GIT_CONFIG_GLOBAL", global.as_os_str().to_owned()),
    ];
    let before: Vec<_> = planted
        .iter()
        .map(|(k, _)| (*k, std::env::var_os(k)))
        .collect();
    for (k, v) in &planted {
        std::env::set_var(k, v);
    }

    // Armed: an ordinary clone in this environment runs the hook.
    let plain = Command::new("git")
        .args(["clone", "-q", "--", &fx.url(&repo)])
        .arg(fx.root.join("plain"))
        .output()
        .unwrap();
    let armed = plain.status.success() && marker.exists();
    let _ = std::fs::remove_file(&marker);

    let result = install_in(
        &fx.plugins(),
        &fx.url(&repo),
        None,
        &nothing_installed,
        true,
    );

    for (k, v) in before {
        match v {
            Some(v) => std::env::set_var(k, v),
            None => std::env::remove_var(k),
        }
    }
    assert!(
        armed,
        "the plain clone did not run the hook: {}",
        String::from_utf8_lossy(&plain.stderr)
    );
    assert_eq!(result.unwrap(), "hookless");
    assert!(!marker.exists(), "a hook ran during the install");
    assert!(fx.plugins().join("hookless/main.js").is_file());
}

#[test]
fn an_uppercase_scheme_is_stored_in_lower_case() {
    let Some(fx) = Fx::new() else { return };
    let repo = plugin_repo(&fx, "repo", "casey");
    let url = format!("FILE://{}", repo.display());
    install_in(&fx.plugins(), &url, None, &nothing_installed, true).unwrap();
    let source: Source = serde_json::from_slice(
        &std::fs::read(fx.plugins().join("casey").join(SOURCE_FILE)).unwrap(),
    )
    .unwrap();
    assert_eq!(source.url, fx.url(&repo));
}
