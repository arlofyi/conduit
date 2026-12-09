//! The library that drives Chrome for the in-app browser, installed when the person asks.
//!
//! The agents engine cannot carry `playwright-core` inside its binary (see
//! `sidecars/agents/runtime/browserLib.ts`), so Conduit puts it in the engine's data folder:
//!
//! ```text
//! <dataDir>/agents/browser-lib/<version>/package/   the npm package, unpacked
//! <dataDir>/agents/browser-lib/current              one line: the version to load
//! ```
//!
//! The engine reads `current` on every use (`sidecars/agents/src/browser/availability.ts`),
//! so an install or a removal takes effect with no restart. `current` is written LAST and
//! removed FIRST: the engine never sees a version whose files are half there.
//!
//! Rules:
//!
//! - **One pinned version, one pinned SHA-512.** The download is the npm registry's own
//!   tarball for [`VERSION`], and nothing is unpacked unless its bytes hash to
//!   [`SHA512_HEX`]. The hash is npm's own (`integrity` in the engine's lockfile); a test
//!   compares the two, and another holds [`VERSION`] to the engine's `WANTED_VERSION`.
//! - **curl and tar, no library.** The lean-dependencies rule: the download shells out to
//!   `curl` with a fixed argument list, and the unpack to the system's `tar` (bsdtar on
//!   macOS and Windows 10+, GNU tar on Linux).
//! - **No npm, no Node.** A stock machine may have neither.
//! - **Chrome is found, never installed.** [`chrome_installed`] looks in the places the
//!   engine looks, from the same JSON file, so the two cannot disagree.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use sha2::{Digest, Sha512};

use crate::NoWindow;

/// The version the engine was written against. Changing it means changing
/// `WANTED_VERSION` in `availability.ts`, `package.json` there, and [`SHA512_HEX`].
pub const VERSION: &str = "1.65.2";

/// SHA-512 of the registry's tarball for [`VERSION`], in hex.
pub const SHA512_HEX: &str = "687bbd178e8cc7985af62881f952d931452d7b1dcf070e1a9bd307a6d734217689873fbee985ec1fde9e1324e1c02c0c90852207c4dd65cc17aa76f7c4a0f398";

/// The tarball is about 2 MB. Anything far larger is not it.
const MAX_TARBALL_BYTES: u64 = 32 * 1024 * 1024;
const DOWNLOAD_SECS: u64 = 120;
const UNPACK_LIMIT: Duration = Duration::from_secs(60);

/// The file that names the installed version. The engine reads it by this name.
const CURRENT: &str = "current";

/// Where Chrome is looked for, per platform. Shared with the engine.
const CHROME_PATHS: &str = include_str!("../../sidecars/agents/src/browser/chromePaths.json");

/// One install or removal at a time: two would unpack into, or delete, the same folders.
static WORKING: Mutex<()> = Mutex::new(());

pub fn tarball_url() -> String {
    format!("https://registry.npmjs.org/playwright-core/-/playwright-core-{VERSION}.tgz")
}

/// `<dataDir>/agents/browser-lib`. The engine's data folder is `<dataDir>/agents`.
pub fn lib_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("agents").join("browser-lib")
}

/// curl's whole argument list. `-q` first, so `~/.curlrc` adds nothing; https only, on
/// redirects too; the address last, after `--`.
pub fn curl_args(url: &str, out: &Path) -> Vec<String> {
    vec![
        "-q".into(),
        "-sS".into(),
        "-f".into(),
        "--globoff".into(),
        "--proto".into(),
        "=https".into(),
        "--proto-redir".into(),
        "=https".into(),
        "-L".into(),
        "--max-redirs".into(),
        "5".into(),
        "--max-time".into(),
        DOWNLOAD_SECS.to_string(),
        "--max-filesize".into(),
        MAX_TARBALL_BYTES.to_string(),
        "-o".into(),
        out.to_string_lossy().into_owned(),
        "--".into(),
        url.into(),
    ]
}

pub fn checksum_ok(bytes: &[u8], sha512_hex: &str) -> bool {
    let got: String = Sha512::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    got.eq_ignore_ascii_case(sha512_hex)
}

/// A version is a NAME of a folder here, never a path.
fn is_version(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && !s.contains("..")
        && s.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-'))
}

/// The installed version, if `current` names one whose files are there. The engine's
/// `installedVersion` asks the same two things.
pub fn installed_version(lib_dir: &Path) -> Option<String> {
    let version = std::fs::read_to_string(lib_dir.join(CURRENT)).ok()?;
    let version = version.trim();
    (is_version(version)
        && lib_dir
            .join(version)
            .join("package")
            .join("package.json")
            .is_file())
    .then(|| version.to_string())
}

/// Unpacks a tarball ALREADY CHECKED against its hash and makes it the current version.
///
/// It is unpacked beside its final place and renamed in, and `current` is written last,
/// so a crash at any point leaves either the old version or none, never half of one.
pub fn install_from(tarball: &Path, lib_dir: &Path, version: &str) -> Result<(), String> {
    if !is_version(version) {
        return Err("That is not a version.".into());
    }
    std::fs::create_dir_all(lib_dir).map_err(|e| format!("Could not make the folder: {e}"))?;

    let staging = lib_dir.join(format!(".new-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&staging).map_err(|e| format!("Could not make the folder: {e}"))?;
    let result = unpack_into(tarball, &staging, version).and_then(|()| {
        let place = lib_dir.join(version);
        // The engine may be about to read these files. Stop naming them before they go.
        let _ = std::fs::remove_file(lib_dir.join(CURRENT));
        if place.exists() {
            std::fs::remove_dir_all(&place)
                .map_err(|e| format!("Could not replace the old copy: {e}"))?;
        }
        std::fs::rename(&staging, &place).map_err(|e| format!("Could not put it in place: {e}"))
    });
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&staging);
        return result;
    }

    let naming = lib_dir.join(format!(".current-{}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&naming, format!("{version}\n"))
        .and_then(|()| std::fs::rename(&naming, lib_dir.join(CURRENT)))
        .map_err(|e| format!("Could not finish the install: {e}"))?;

    sweep(lib_dir, version);
    Ok(())
}

fn unpack_into(tarball: &Path, staging: &Path, version: &str) -> Result<(), String> {
    let mut tar = Command::new("tar");
    tar.arg("-xzf")
        .arg(tarball)
        .arg("-C")
        .arg(staging)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .no_window();
    if !finishes_within(tar, UNPACK_LIMIT) {
        return Err("The download could not be unpacked.".into());
    }

    // It must be the package it claims to be, at the version asked for.
    let manifest = std::fs::read_to_string(staging.join("package").join("package.json"))
        .map_err(|_| "The download is not the browser driver.".to_string())?;
    let manifest: serde_json::Value = serde_json::from_str(&manifest)
        .map_err(|_| "The download is not the browser driver.".to_string())?;
    if manifest["name"] != "playwright-core" || manifest["version"] != version {
        return Err("The download is not the browser driver.".into());
    }
    Ok(())
}

/// Runs a quiet program and says whether it ended well in time. One that overruns is
/// killed and reaped.
fn finishes_within(mut cmd: Command, limit: Duration) -> bool {
    let Ok(mut child) = cmd.spawn() else {
        return false;
    };
    let deadline = std::time::Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// Removes every other version and anything a stopped install left. Best effort.
fn sweep(lib_dir: &Path, keep: &str) {
    let Ok(entries) = std::fs::read_dir(lib_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name == keep || name == CURRENT {
            continue;
        }
        let path = entry.path();
        let _ = if path.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
    }
}

/// Takes the library off this computer. `current` goes first.
pub fn remove(lib_dir: &Path) -> Result<(), String> {
    let _one = WORKING.lock().unwrap_or_else(|e| e.into_inner());
    if !lib_dir.exists() {
        return Ok(());
    }
    let _ = std::fs::remove_file(lib_dir.join(CURRENT));
    std::fs::remove_dir_all(lib_dir).map_err(|e| format!("Could not remove it: {e}"))
}

/// Whether an install has anything to do. `force` is the person asking again over a copy
/// that is there: the engine could not load it, and only its `package.json` is ever looked
/// at from here, so "installed" does not mean "whole".
pub fn needs_install(installed: Option<&str>, force: bool) -> bool {
    force || installed != Some(VERSION)
}

/// Downloads the pinned tarball, checks it, and installs it. Blocks for the download.
pub fn install(data_dir: &Path, force: bool) -> Result<(), String> {
    let _one = WORKING.lock().unwrap_or_else(|e| e.into_inner());
    let lib = lib_dir(data_dir);
    if !needs_install(installed_version(&lib).as_deref(), force) {
        return Ok(());
    }
    std::fs::create_dir_all(&lib).map_err(|e| format!("Could not make the folder: {e}"))?;

    let tarball = lib.join(format!(".download-{}", uuid::Uuid::new_v4().simple()));
    let result = download(&tarball).and_then(|()| {
        let bytes =
            std::fs::read(&tarball).map_err(|e| format!("Could not read the download: {e}"))?;
        if !checksum_ok(&bytes, SHA512_HEX) {
            crate::diag::warn("browser-lib", "the download did not match its checksum");
            return Err(
                "The download did not match what Conduit expected, so nothing was installed."
                    .into(),
            );
        }
        install_from(&tarball, &lib, VERSION)
    });
    let _ = std::fs::remove_file(&tarball);
    match &result {
        Ok(()) => crate::diag::info("browser-lib", format!("installed {VERSION}")),
        Err(_) => crate::diag::warn("browser-lib", "install failed"),
    }
    result
}

fn download(out: &Path) -> Result<(), String> {
    let mut curl = Command::new("curl");
    curl.args(curl_args(&tarball_url(), out))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .no_window();
    // curl has its own --max-time; this is the belt to that pair of braces.
    if finishes_within(curl, Duration::from_secs(DOWNLOAD_SECS + 10)) {
        Ok(())
    } else {
        Err("The download failed. Check the connection and try again.".into())
    }
}

/// The places Chrome is looked for on a platform (`darwin`, `win32`, `linux`: the
/// engine's names), with the home folder and Windows' variables filled in. A place under
/// a variable that is not set is left out.
pub fn chrome_places(
    platform: &str,
    home: Option<&Path>,
    env: &dyn Fn(&str) -> Option<String>,
) -> Vec<PathBuf> {
    let Ok(all) = serde_json::from_str::<serde_json::Value>(CHROME_PATHS) else {
        return Vec::new();
    };
    let Some(listed) = all[platform].as_array() else {
        return Vec::new();
    };
    listed
        .iter()
        .filter_map(|place| place.as_str())
        .filter_map(|place| {
            if let Some(rest) = place.strip_prefix("~/") {
                return home.map(|home| home.join(rest));
            }
            if let Some(rest) = place.strip_prefix('%') {
                let (name, tail) = rest.split_once('%')?;
                let root = env(name).filter(|root| !root.is_empty())?;
                return Some(PathBuf::from(format!("{root}{tail}")));
            }
            Some(PathBuf::from(place))
        })
        .collect()
}

fn platform_here() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(windows) {
        "win32"
    } else {
        "linux"
    }
}

pub fn chrome_installed() -> bool {
    chrome_places(platform_here(), dirs::home_dir().as_deref(), &|name| {
        std::env::var(name).ok()
    })
    .iter()
    .any(|place| place.exists())
}

/// What the welcome and Settings show about the browser.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserFact {
    pub chrome: bool,
    /// True only for the version this build wants.
    pub library: bool,
    /// What is installed, when anything is.
    pub library_version: Option<String>,
    pub wanted_version: String,
}

pub fn fact(data_dir: &Path) -> BrowserFact {
    let library_version = installed_version(&lib_dir(data_dir));
    BrowserFact {
        chrome: chrome_installed(),
        library: library_version.as_deref() == Some(VERSION),
        library_version,
        wanted_version: VERSION.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "conduit-browser-lib-{name}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn strings(args: &[&str]) -> Vec<String> {
        args.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_download_is_the_registrys_tarball_for_the_pinned_version() {
        assert_eq!(
            tarball_url(),
            "https://registry.npmjs.org/playwright-core/-/playwright-core-1.65.2.tgz"
        );
    }

    #[test]
    fn curl_args_are_fixed_and_the_address_follows_a_double_dash() {
        assert_eq!(
            curl_args("https://a.example/x.tgz", Path::new("/d/out")),
            strings(&[
                "-q",
                "-sS",
                "-f",
                "--globoff",
                "--proto",
                "=https",
                "--proto-redir",
                "=https",
                "-L",
                "--max-redirs",
                "5",
                "--max-time",
                "120",
                "--max-filesize",
                "33554432",
                "-o",
                "/d/out",
                "--",
                "https://a.example/x.tgz",
            ])
        );
    }

    #[test]
    fn a_checksum_is_of_the_bytes() {
        // SHA-512 of "abc" (FIPS 180-4).
        let abc = "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f";
        assert!(checksum_ok(b"abc", abc));
        assert!(checksum_ok(b"abc", &abc.to_uppercase()));
        assert!(!checksum_ok(b"abd", abc));
        assert!(!checksum_ok(b"abc", ""));
    }

    #[test]
    fn the_pinned_checksum_is_npms_own_for_that_version() {
        // A Windows checkout may turn the file's line endings into CRLF.
        let lock = include_str!("../../sidecars/agents/pnpm-lock.yaml").replace("\r\n", "\n");
        let at = lock
            .find(&format!(
                "  playwright-core@{VERSION}:\n    resolution: {{integrity: sha512-"
            ))
            .expect("the engine's lockfile pins this version");
        let rest = &lock[at..];
        let start = rest.find("sha512-").unwrap() + "sha512-".len();
        let end = rest[start..].find('}').unwrap();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&rest[start..start + end])
            .unwrap();
        let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, SHA512_HEX);
    }

    #[test]
    fn the_version_is_the_one_the_engine_wants() {
        let engine = include_str!("../../sidecars/agents/src/browser/availability.ts");
        assert!(engine.contains(&format!("export const WANTED_VERSION = \"{VERSION}\";")));
        let manifest = include_str!("../../sidecars/agents/package.json");
        assert!(manifest.contains(&format!("\"playwright-core\": \"{VERSION}\"")));
    }

    #[test]
    fn an_install_is_skipped_only_for_the_wanted_version_and_never_when_asked_again() {
        assert!(needs_install(None, false));
        assert!(needs_install(Some("1.0.0"), false));
        assert!(!needs_install(Some(VERSION), false));
        // The copy is there but the engine could not load it.
        assert!(needs_install(Some(VERSION), true));
    }

    #[test]
    fn the_library_lives_in_the_engines_own_folder() {
        assert_eq!(
            lib_dir(Path::new("/d")),
            PathBuf::from("/d/agents/browser-lib")
        );
    }

    #[test]
    fn current_is_believed_only_for_a_version_that_is_there() {
        let lib = temp("current");
        assert_eq!(installed_version(&lib), None);

        std::fs::write(lib.join(CURRENT), "1.2.3\n").unwrap();
        assert_eq!(installed_version(&lib), None, "named but not there");

        std::fs::create_dir_all(lib.join("1.2.3").join("package")).unwrap();
        std::fs::write(lib.join("1.2.3/package/package.json"), "{}").unwrap();
        assert_eq!(installed_version(&lib).as_deref(), Some("1.2.3"));
        let _ = std::fs::remove_dir_all(&lib);
    }

    #[test]
    fn current_is_never_a_path() {
        let lib = temp("path");
        let outside = lib.join("outside").join("package");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("package.json"), "{}").unwrap();
        std::fs::create_dir_all(lib.join("lib")).unwrap();

        for named in ["../outside", "..", "a/b", "a\\b", "", ".hidden", "/abs"] {
            std::fs::write(lib.join("lib").join(CURRENT), named).unwrap();
            assert_eq!(installed_version(&lib.join("lib")), None, "{named:?}");
        }
        let _ = std::fs::remove_dir_all(&lib);
    }

    #[test]
    fn chrome_is_looked_for_where_the_engine_looks() {
        let none = |_: &str| None;
        assert_eq!(
            chrome_places("darwin", Some(Path::new("/Users/u")), &none),
            vec![
                PathBuf::from("/Applications/Google Chrome.app"),
                PathBuf::from("/Users/u/Applications/Google Chrome.app"),
            ]
        );
        assert_eq!(chrome_places("linux", None, &none).len(), 3);
        assert!(chrome_places("freebsd", None, &none).is_empty());
    }

    #[test]
    fn a_windows_place_needs_its_variable() {
        let none = |_: &str| None;
        assert!(chrome_places("win32", None, &none).is_empty());

        let some = |name: &str| (name == "ProgramFiles").then(|| "C:\\Program Files".to_string());
        assert_eq!(
            chrome_places("win32", None, &some),
            vec![PathBuf::from(
                "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
            )]
        );
        // Without a home folder, a place under it is left out, never looked for at "/".
        assert_eq!(chrome_places("darwin", None, &none).len(), 1);
    }

    #[cfg(unix)]
    mod unpacking {
        use super::*;

        /// A tarball shaped like npm's: everything under `package/`.
        fn tarball(dir: &Path, name: &str, version: &str) -> PathBuf {
            let src = dir.join("src");
            std::fs::create_dir_all(src.join("package")).unwrap();
            std::fs::write(
                src.join("package/package.json"),
                format!("{{\"name\":\"{name}\",\"version\":\"{version}\"}}"),
            )
            .unwrap();
            std::fs::write(src.join("package/index.js"), "module.exports = {};").unwrap();
            let out = dir.join("lib.tgz");
            let made = Command::new("/usr/bin/tar")
                .arg("-czf")
                .arg(&out)
                .arg("-C")
                .arg(&src)
                .arg("package")
                .status()
                .unwrap();
            assert!(made.success());
            out
        }

        #[test]
        fn an_install_unpacks_names_the_version_last_and_clears_the_rest() {
            let dir = temp("install");
            let lib = dir.join("browser-lib");
            // An older version and a stopped install's leftovers.
            std::fs::create_dir_all(lib.join("1.0.0/package")).unwrap();
            std::fs::write(lib.join("1.0.0/package/package.json"), "{}").unwrap();
            std::fs::write(lib.join(CURRENT), "1.0.0\n").unwrap();
            std::fs::create_dir_all(lib.join(".new-abc")).unwrap();

            install_from(&tarball(&dir, "playwright-core", "2.0.0"), &lib, "2.0.0").unwrap();

            assert_eq!(installed_version(&lib).as_deref(), Some("2.0.0"));
            assert!(lib.join("2.0.0/package/index.js").is_file());
            let mut left: Vec<String> = std::fs::read_dir(&lib)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            left.sort();
            assert_eq!(left, vec!["2.0.0", "current"]);
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn a_download_that_is_another_package_or_version_installs_nothing() {
            let dir = temp("wrong");
            let lib = dir.join("browser-lib");

            let other = tarball(&dir, "left-pad", "2.0.0");
            assert!(install_from(&other, &lib, "2.0.0").is_err());
            let _ = std::fs::remove_dir_all(dir.join("src"));
            let older = tarball(&dir, "playwright-core", "1.9.9");
            assert!(install_from(&older, &lib, "2.0.0").is_err());

            assert_eq!(installed_version(&lib), None);
            assert_eq!(
                std::fs::read_dir(&lib).unwrap().count(),
                0,
                "nothing left behind"
            );
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn a_file_that_is_not_a_tarball_installs_nothing_and_keeps_what_was_there() {
            let dir = temp("garbage");
            let lib = dir.join("browser-lib");
            install_from(&tarball(&dir, "playwright-core", "1.0.0"), &lib, "1.0.0").unwrap();

            let garbage = dir.join("garbage.tgz");
            std::fs::write(&garbage, b"not a tarball").unwrap();
            assert!(install_from(&garbage, &lib, "2.0.0").is_err());

            assert_eq!(installed_version(&lib).as_deref(), Some("1.0.0"));
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn removing_takes_everything_and_is_fine_when_nothing_is_there() {
            let dir = temp("remove");
            let lib = dir.join("browser-lib");
            install_from(&tarball(&dir, "playwright-core", "1.0.0"), &lib, "1.0.0").unwrap();

            remove(&lib).unwrap();
            assert!(!lib.exists());
            remove(&lib).unwrap();
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}
