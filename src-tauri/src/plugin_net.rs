//! Network and secrets for app plugins (stage 3).
//!
//! HTTP goes through `curl` (the app has no HTTP client by design). Nothing a plugin
//! supplies becomes a curl option: the argument list is fixed (`curl_args`), headers and
//! the body travel in files (`-H @<file>`, `--data-binary @<file>`), and the URL comes
//! last, after a literal `--`. The files live in a fresh 0700 directory under
//! `<dataDir>/plugin-tmp/` that is removed when the request ends, on every path.
//!
//! Secrets live in the macOS Keychain, written through `/usr/bin/security -i` on standard
//! input (never in argv) and hex-encoded so a value can never break out of its line.
//! Nothing here logs a URL, a header, a body or a secret: curl's stderr is drained and
//! dropped, because it can echo a URL that carries credentials.

use crate::store::Store;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;

pub const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;
pub const DEFAULT_HTTP_TIMEOUT_MS: u64 = 30_000;
pub const MAX_HTTP_TIMEOUT_MS: u64 = 300_000;
pub const MIN_HTTP_TIMEOUT_MS: u64 = 100;
pub const MAX_REDIRECTS: u32 = 5;
pub const MAX_SECRET_BYTES: usize = 64 * 1024;

const MAX_URL_BYTES: usize = 8 * 1024;
const MAX_METHOD_LEN: usize = 16;
const MAX_HEADERS: usize = 64;
const MAX_HEADER_LINE: usize = 8 * 1024;
/// Extra time curl gets past its own `--max-time` before its process group is killed.
const CURL_GRACE: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(25);

const BAD_SECRET_KEY: &str =
    "bad secret name: use letters, digits, dot, underscore or dash, at most 64 characters";
const SECRET_TOO_LARGE: &str = "a secret can be at most 64 KiB";
const BODY_TOO_LARGE: &str = "the request body is larger than 16 MiB";
const RESPONSE_TOO_LARGE: &str = "the response is larger than 16 MiB";
const TIMED_OUT: &str = "the request timed out";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    pub url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub response_type: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub base64: bool,
}

// ---- pure checks ----

/// `http://` or `https://` only (scheme case-insensitive), no ASCII whitespace or control
/// characters, at most 8 KiB. The scheme check also means a URL can never start with `-`.
pub fn check_url(url: &str) -> Result<(), String> {
    if url.len() > MAX_URL_BYTES {
        return Err("the URL is longer than 8 KiB".into());
    }
    let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("only http:// and https:// URLs are allowed".into());
    }
    if url
        .chars()
        .any(|c| c.is_ascii_whitespace() || c.is_control())
    {
        return Err("the URL contains a space or a control character".into());
    }
    Ok(())
}

/// Default GET; letters only, at most 16, upper-cased.
pub fn check_method(m: Option<&str>) -> Result<String, String> {
    let m = m.unwrap_or("GET");
    if m.is_empty() || m.len() > MAX_METHOD_LEN || !m.chars().all(|c| c.is_ascii_alphabetic()) {
        return Err("bad method: letters only, at most 16".into());
    }
    Ok(m.to_ascii_uppercase())
}

/// An HTTP token (RFC 9110 `tchar`).
fn is_token(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+.^_`|~-".contains(&b))
}

/// "Name: value\n" per header, sorted by name so the file is deterministic. curl reads
/// the file as a list of headers, so a CR, LF or NUL anywhere would add a header: refused.
pub fn header_lines(headers: &HashMap<String, String>) -> Result<String, String> {
    if headers.len() > MAX_HEADERS {
        return Err("too many headers: at most 64".into());
    }
    let mut names: Vec<&String> = headers.keys().collect();
    names.sort();
    let mut out = String::new();
    for name in names {
        let value = &headers[name];
        if !is_token(name) {
            return Err(format!("bad header name: {name:?}"));
        }
        if value.contains(['\r', '\n', '\0']) {
            return Err(format!("the value of header {name} contains a line break"));
        }
        let line = format!("{name}: {value}\n");
        if line.len() > MAX_HEADER_LINE {
            return Err(format!("header {name} is longer than 8 KiB"));
        }
        out.push_str(&line);
    }
    Ok(out)
}

/// Default 30 s, at most 5 minutes, at least 100 ms.
pub fn clamp_timeout(ms: Option<u64>) -> u64 {
    ms.unwrap_or(DEFAULT_HTTP_TIMEOUT_MS)
        .clamp(MIN_HTTP_TIMEOUT_MS, MAX_HTTP_TIMEOUT_MS)
}

/// curl's `--max-time` is in seconds: rounded up, at least 1.
fn timeout_secs(timeout_ms: u64) -> u64 {
    timeout_ms.div_ceil(1000).max(1)
}

/// The whole curl argument list. Fixed: the only value from the plugin that stands as an
/// argument on its own is the URL, and it follows a literal `--`. `--globoff` stops curl
/// reading `{a,b}` / `[1-3]` in the URL as a pattern for several requests.
pub fn curl_args(
    method: &str,
    url: &str,
    timeout_ms: u64,
    header_file: &Path,
    body_file: Option<&Path>,
    out_headers: &Path,
    out_body: &Path,
) -> Vec<String> {
    let at = |p: &Path| format!("@{}", p.to_string_lossy());
    let mut args: Vec<String> = vec![
        "-sS".into(),
        "--globoff".into(),
        "--proto".into(),
        "=http,https".into(),
        "--proto-redir".into(),
        "=http,https".into(),
        "-L".into(),
        "--max-redirs".into(),
        MAX_REDIRECTS.to_string(),
        "--max-time".into(),
        timeout_secs(timeout_ms).to_string(),
        "--max-filesize".into(),
        MAX_RESPONSE_BYTES.to_string(),
        "-X".into(),
        method.into(),
        "-H".into(),
        at(header_file),
    ];
    if let Some(body) = body_file {
        args.push("--data-binary".into());
        args.push(at(body));
    }
    args.extend([
        "-D".into(),
        out_headers.to_string_lossy().into_owned(),
        "-o".into(),
        out_body.to_string_lossy().into_owned(),
        "--".into(),
        url.into(),
    ]);
    args
}

/// The status and headers of the LAST block that starts with an `HTTP/` status line (the
/// final response after redirects, interim 100s and proxy CONNECTs). Names lower-cased;
/// a repeated header's values joined with ", ". No status line at all is status 0.
pub fn parse_response_headers(raw: &str) -> (u16, HashMap<String, String>) {
    let mut status = 0u16;
    let mut headers: HashMap<String, String> = HashMap::new();
    for line in raw.lines() {
        let line = line.trim_end_matches('\r');
        if line.starts_with("HTTP/") {
            status = line
                .split_whitespace()
                .nth(1)
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
            headers.clear();
        } else if let Some((name, value)) = line.split_once(':') {
            let name = name.trim().to_ascii_lowercase();
            if name.is_empty() {
                continue;
            }
            let value = value.trim();
            headers
                .entry(name)
                .and_modify(|v| {
                    v.push_str(", ");
                    v.push_str(value);
                })
                .or_insert_with(|| value.to_string());
        }
    }
    (status, headers)
}

/// `^[A-Za-z0-9._-]{1,64}$`. It goes into a `security -i` line, so nothing else may pass;
/// a leading `-` is harmless there because the key always follows `-a`.
pub fn valid_secret_key(k: &str) -> bool {
    (1..=64).contains(&k.len())
        && k.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
}

/// The Keychain service a plugin's secrets are filed under.
pub fn secret_service(plugin_id: &str) -> String {
    format!("Conduit plugin {plugin_id}")
}

// ---- the request ----

/// Removes the request's directory when dropped: on success, on an early `?` and on a
/// panic alike.
struct TmpDir(PathBuf);

impl TmpDir {
    fn create(root: &Path) -> Result<Self, String> {
        let dir = root.join(uuid::Uuid::new_v4().to_string());
        let made = {
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                fs::DirBuilder::new()
                    .recursive(true)
                    .mode(0o700)
                    .create(&dir)
            }
            #[cfg(not(unix))]
            {
                fs::create_dir_all(&dir)
            }
        };
        made.map_err(|_| "could not prepare the request".to_string())?;
        Ok(TmpDir(dir))
    }
}

impl Drop for TmpDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn tmp_root() -> PathBuf {
    crate::store::data_dir().join("plugin-tmp")
}

/// Removes every request directory a crash may have left behind. Called once at startup,
/// before any plugin can make a request.
pub fn sweep_tmp() {
    let _ = fs::remove_dir_all(tmp_root());
}

fn curl_failure(id: &str, code: Option<i32>) -> String {
    let code = code.map_or_else(|| "signal".to_string(), |c| c.to_string());
    crate::diag::warn("plugins", format!("{id}: http failed (curl {code})"));
    format!("request failed (curl {code})")
}

/// Ends curl and anything it started. Unix: its own process group.
fn kill_curl(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        let pid = child.id() as libc::pid_t;
        // SAFETY: kill(2) on our own unreaped child's process group (`process_group(0)`
        // at spawn made the group id the child's pid).
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
    }
    #[cfg(not(unix))]
    {
        let _ = child.kill();
    }
}

/// The request, minus the gate. `curl` is the program to run; `root` the folder the
/// request's own directory is made in.
fn http_with(id: &str, root: &Path, curl: &str, req: HttpRequest) -> Result<HttpResponse, String> {
    check_url(&req.url)?;
    let method = check_method(req.method.as_deref())?;
    let header_text = header_lines(&req.headers)?;
    if let Some(body) = &req.body {
        if body.len() as u64 > MAX_RESPONSE_BYTES {
            return Err(BODY_TOO_LARGE.into());
        }
    }
    let timeout_ms = clamp_timeout(req.timeout_ms);

    let tmp = TmpDir::create(root)?;
    let header_file = tmp.0.join("headers.in");
    let body_file = tmp.0.join("body.in");
    let out_headers = tmp.0.join("headers.out");
    let out_body = tmp.0.join("body.out");
    let prepare = |_| "could not prepare the request".to_string();
    crate::machines::write_private(&header_file, header_text.as_bytes(), 0o600).map_err(prepare)?;
    let body_path = match &req.body {
        Some(body) => {
            crate::machines::write_private(&body_file, body.as_bytes(), 0o600).map_err(prepare)?;
            Some(body_file.as_path())
        }
        None => None,
    };

    let args = curl_args(
        &method,
        &req.url,
        timeout_ms,
        &header_file,
        body_path,
        &out_headers,
        &out_body,
    );
    let mut cmd = Command::new(curl);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .env_remove("npm_config_prefix");
    {
        use crate::NoWindow;
        cmd.no_window();
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
        // SAFETY: see `jobs::close_inherited_fds`; async-signal-safe calls only.
        unsafe {
            cmd.pre_exec(|| {
                crate::jobs::close_inherited_fds();
                Ok(())
            });
        }
    }
    let mut child = cmd
        .spawn()
        .map_err(|_| "curl could not be started".to_string())?;
    // Drained and dropped: it can echo a URL with credentials, so it is never returned
    // or logged. Read so a chatty curl can never fill the pipe and stall.
    if let Some(mut err) = child.stderr.take() {
        std::thread::spawn(move || {
            let _ = std::io::copy(&mut err, &mut std::io::sink());
        });
    }

    let deadline = Instant::now() + Duration::from_millis(timeout_ms) + CURL_GRACE;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() >= deadline => {
                kill_curl(&mut child);
                let _ = child.wait();
                return Err(TIMED_OUT.into());
            }
            Ok(None) => std::thread::sleep(POLL),
            Err(_) => {
                kill_curl(&mut child);
                let _ = child.wait();
                return Err(curl_failure(id, None));
            }
        }
    };
    match status.code() {
        Some(0) => {}
        Some(63) => return Err(RESPONSE_TOO_LARGE.into()),
        Some(28) => return Err(TIMED_OUT.into()),
        code => return Err(curl_failure(id, code)),
    }

    let raw_headers = fs::read(&out_headers).unwrap_or_default();
    let (status, headers) = parse_response_headers(&String::from_utf8_lossy(&raw_headers));
    // curl writes no output file for an empty body.
    let body = match fs::File::open(&out_body) {
        Ok(file) => {
            let len = file.metadata().map(|m| m.len()).unwrap_or(0);
            if len > MAX_RESPONSE_BYTES {
                return Err(RESPONSE_TOO_LARGE.into());
            }
            let mut buf = Vec::with_capacity(len as usize);
            file.take(MAX_RESPONSE_BYTES + 1)
                .read_to_end(&mut buf)
                .map_err(|_| "could not read the response".to_string())?;
            if buf.len() as u64 > MAX_RESPONSE_BYTES {
                return Err(RESPONSE_TOO_LARGE.into());
            }
            buf
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(_) => return Err("could not read the response".into()),
    };
    let base64 = req.response_type.as_deref() == Some("base64");
    let body = if base64 {
        base64::engine::general_purpose::STANDARD.encode(&body)
    } else {
        String::from_utf8_lossy(&body).into_owned()
    };
    drop(tmp);
    Ok(HttpResponse {
        status,
        headers,
        body,
        base64,
    })
}

// ---- secrets ----

fn secret_set(id: &str, key: &str, value: &str) -> Result<(), String> {
    if !valid_secret_key(key) {
        return Err(BAD_SECRET_KEY.into());
    }
    if value.len() > MAX_SECRET_BYTES {
        return Err(SECRET_TOO_LARGE.into());
    }
    keychain::set(&secret_service(id), key, value)
}

fn secret_get(id: &str, key: &str) -> Result<Option<String>, String> {
    if !valid_secret_key(key) {
        return Err(BAD_SECRET_KEY.into());
    }
    keychain::get(&secret_service(id), key)
}

fn secret_delete(id: &str, key: &str) -> Result<(), String> {
    if !valid_secret_key(key) {
        return Err(BAD_SECRET_KEY.into());
    }
    keychain::delete(&secret_service(id), key)
}

#[cfg(target_os = "macos")]
mod keychain {
    use std::io::Write;
    use std::process::{Command, Stdio};

    /// `security -i` reads a line into a 4096-byte buffer and runs whatever is past it as
    /// further commands (measured: a 128 KiB line stored the first 4019 hex characters and
    /// ran the rest as "unknown command"s). A line, newline included, is kept at or under
    /// this, which was measured to store intact.
    const LINE_MAX: usize = 4000;
    /// `security` exits with this when the item does not exist.
    const NOT_FOUND: i32 = 44;

    fn hex(s: &str) -> String {
        s.bytes().map(|b| format!("{b:02x}")).collect()
    }

    fn unhex(s: &str) -> Option<String> {
        let s = s.trim();
        if !s.len().is_multiple_of(2) {
            return None;
        }
        let bytes = (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok())
            .collect::<Option<Vec<u8>>>()?;
        String::from_utf8(bytes).ok()
    }

    fn security() -> Command {
        let mut cmd = Command::new("/usr/bin/security");
        cmd.env_remove("npm_config_prefix");
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
        // SAFETY: see `jobs::close_inherited_fds`; async-signal-safe calls only.
        unsafe {
            cmd.pre_exec(|| {
                crate::jobs::close_inherited_fds();
                Ok(())
            });
        }
        cmd
    }

    /// The `security -i` line that stores `value`, or None when it would not fit one line.
    /// Pure, so the bound is tested without the Keychain.
    pub(super) fn add_line(service: &str, key: &str, value: &str) -> Option<String> {
        let line = format!(
            "add-generic-password -a {key} -s \"{service}\" -U -w {}\n",
            hex(value)
        );
        (line.len() <= LINE_MAX).then_some(line)
    }

    /// The value is written as hex on standard input, never on a command line, as
    /// `machines.rs` writes a machine's password.
    pub fn set(service: &str, key: &str, value: &str) -> Result<(), String> {
        if value.is_empty() {
            // `-w` with nothing after it makes `security` prompt for a password.
            return Err("a secret cannot be empty; delete it instead".into());
        }
        let Some(line) = add_line(service, key, value) else {
            let room = (LINE_MAX - add_line(service, key, "").map_or(LINE_MAX, |l| l.len())) / 2;
            return Err(format!(
                "this secret is too long for the macOS Keychain: at most {room} bytes"
            ));
        };
        let refused = || "the Keychain would not take the secret".to_string();
        let mut child = security()
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| refused())?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(line.as_bytes()).map_err(|_| refused())?;
        }
        match child.wait() {
            Ok(s) if s.success() => Ok(()),
            _ => Err(refused()),
        }
    }

    pub fn get(service: &str, key: &str) -> Result<Option<String>, String> {
        let unreadable = || "could not read the secret".to_string();
        let out = security()
            .args(["find-generic-password", "-a", key, "-s", service, "-w"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map_err(|_| unreadable())?;
        match out.status.code() {
            Some(0) => unhex(&String::from_utf8_lossy(&out.stdout))
                .map(Some)
                .ok_or_else(unreadable),
            Some(NOT_FOUND) => Ok(None),
            _ => Err(unreadable()),
        }
    }

    pub fn delete(service: &str, key: &str) -> Result<(), String> {
        let status = security()
            .args(["delete-generic-password", "-a", key, "-s", service])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| "could not delete the secret".to_string())?;
        // Nothing there to delete is the same as deleted.
        match status.code() {
            Some(0) | Some(NOT_FOUND) => Ok(()),
            _ => Err("could not delete the secret".into()),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn hex_round_trips() {
            for s in ["", "a", "tök€n \"quoted\"\n-s x"] {
                assert_eq!(unhex(&hex(s)).as_deref(), Some(s));
            }
            assert_eq!(unhex("6\n"), None);
            assert_eq!(unhex("zz"), None);
        }

        #[test]
        fn a_line_never_outgrows_the_buffer() {
            let svc = super::super::secret_service("linear");
            let line = add_line(&svc, "api.token", "abc").unwrap();
            assert_eq!(
                line,
                "add-generic-password -a api.token -s \"Conduit plugin linear\" -U -w 616263\n"
            );
            assert!(add_line(&svc, "k", &"x".repeat(1900)).is_some());
            assert!(add_line(&svc, "k", &"x".repeat(2000)).is_none());
            let err = set(&svc, "k", &"x".repeat(2000)).unwrap_err();
            assert!(err.starts_with("this secret is too long"), "{err}");
            assert!(set(&svc, "k", "").is_err());
        }

        /// Writes to the login Keychain, so it is run by hand:
        /// `cargo test --lib plugin_net::keychain -- --ignored`.
        #[test]
        #[ignore]
        fn a_secret_round_trips_through_the_keychain() {
            let svc = format!(
                "{} selftest",
                super::super::secret_service(&uuid::Uuid::new_v4().to_string())
            );
            let value = "tök€n \"quoted\" -s x\nline two";
            assert_eq!(get(&svc, "k").unwrap(), None);
            set(&svc, "k", value).unwrap();
            assert_eq!(get(&svc, "k").unwrap().as_deref(), Some(value));
            set(&svc, "k", "second").unwrap();
            assert_eq!(get(&svc, "k").unwrap().as_deref(), Some("second"));
            let long = "y".repeat(1800);
            set(&svc, "k", &long).unwrap();
            assert_eq!(get(&svc, "k").unwrap().as_deref(), Some(long.as_str()));
            delete(&svc, "k").unwrap();
            assert_eq!(get(&svc, "k").unwrap(), None);
            delete(&svc, "k").unwrap();
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod keychain {
    const UNAVAILABLE: &str = "Secrets are not available on this platform yet.";

    pub fn set(_: &str, _: &str, _: &str) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }
    pub fn get(_: &str, _: &str) -> Result<Option<String>, String> {
        Err(UNAVAILABLE.into())
    }
    pub fn delete(_: &str, _: &str) -> Result<(), String> {
        Err(UNAVAILABLE.into())
    }
}

// ---- commands ----
// `async fn` + `spawn_blocking` (see `plugin_proc::plugin_exec`): a request may wait five
// minutes and the secrets commands run `security`, so none of them may sit on an async
// worker.

#[tauri::command]
pub async fn plugin_http(
    id: String,
    request: HttpRequest,
    store: State<'_, Arc<Store>>,
) -> Result<HttpResponse, String> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::gate(&id, &store)?;
        http_with(&id, &tmp_root(), "curl", request)
    })
    .await
    .map_err(|e| format!("http task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_secret_set(
    id: String,
    key: String,
    value: String,
    store: State<'_, Arc<Store>>,
) -> Result<(), String> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::gate(&id, &store)?;
        secret_set(&id, &key, &value)
    })
    .await
    .map_err(|e| format!("secret task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_secret_get(
    id: String,
    key: String,
    store: State<'_, Arc<Store>>,
) -> Result<Option<String>, String> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::gate(&id, &store)?;
        secret_get(&id, &key)
    })
    .await
    .map_err(|e| format!("secret task failed: {e}"))?
}

#[tauri::command]
pub async fn plugin_secret_delete(
    id: String,
    key: String,
    store: State<'_, Arc<Store>>,
) -> Result<(), String> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::gate(&id, &store)?;
        secret_delete(&id, &key)
    })
    .await
    .map_err(|e| format!("secret task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls() {
        assert!(check_url("https://a.example/x?y=1").is_ok());
        assert!(check_url("http://127.0.0.1:8080/").is_ok());
        assert!(check_url("HTTPS://A.example/").is_ok());
        for bad in [
            "file:///etc/passwd",
            "ftp://x",
            "-K/etc/passwd",
            "https://a b",
            "https://a\n-o/tmp/x",
            "https://a\tb",
            "https://a\u{7f}",
            "",
        ] {
            assert!(check_url(bad).is_err(), "{bad}");
        }
        let long = format!("https://a/{}", "x".repeat(MAX_URL_BYTES));
        assert!(check_url(&long).is_err());
    }

    #[test]
    fn methods() {
        assert_eq!(check_method(None).unwrap(), "GET");
        assert_eq!(check_method(Some("post")).unwrap(), "POST");
        assert!(check_method(Some("GET -o x")).is_err());
        assert!(check_method(Some("")).is_err());
        assert!(check_method(Some("-X")).is_err());
        assert!(check_method(Some(&"A".repeat(17))).is_err());
    }

    fn one(name: &str, value: &str) -> HashMap<String, String> {
        HashMap::from([(name.to_string(), value.to_string())])
    }

    #[test]
    fn headers_cannot_inject() {
        assert_eq!(header_lines(&one("X-A", "1")).unwrap(), "X-A: 1\n");
        assert_eq!(header_lines(&HashMap::new()).unwrap(), "");
        let two = HashMap::from([
            ("b".to_string(), "2".to_string()),
            ("A".to_string(), "1".to_string()),
        ]);
        assert_eq!(header_lines(&two).unwrap(), "A: 1\nb: 2\n");
        for (name, value) in [
            ("X-A", "1\nX-B: 2"),
            ("X-A", "1\r"),
            ("X-A", "1\0"),
            ("X:A", "1"),
            ("X A", "1"),
            ("", "1"),
            ("X-A\n", "1"),
        ] {
            assert!(
                header_lines(&one(name, value)).is_err(),
                "{name:?}: {value:?}"
            );
        }
        assert!(header_lines(&one("X-A", &"v".repeat(MAX_HEADER_LINE))).is_err());
        let many: HashMap<String, String> = (0..=MAX_HEADERS)
            .map(|i| (format!("h{i}"), "v".to_string()))
            .collect();
        assert!(header_lines(&many).is_err());
    }

    #[test]
    fn timeouts_clamp_and_round_up() {
        assert_eq!(clamp_timeout(None), 30_000);
        assert_eq!(clamp_timeout(Some(1)), 100);
        assert_eq!(clamp_timeout(Some(10_000_000)), 300_000);
        assert_eq!(timeout_secs(100), 1);
        assert_eq!(timeout_secs(1_000), 1);
        assert_eq!(timeout_secs(1_001), 2);
        assert_eq!(timeout_secs(300_000), 300);
    }

    #[test]
    fn curl_args_are_fixed_and_the_url_follows_a_double_dash() {
        let h = Path::new("/t/h");
        let b = Path::new("/t/b");
        let oh = Path::new("/t/oh");
        let ob = Path::new("/t/ob");
        let get = curl_args("GET", "https://a.example/", 30_000, h, None, oh, ob);
        let expect: Vec<String> = [
            "-sS",
            "--globoff",
            "--proto",
            "=http,https",
            "--proto-redir",
            "=http,https",
            "-L",
            "--max-redirs",
            "5",
            "--max-time",
            "30",
            "--max-filesize",
            "16777216",
            "-X",
            "GET",
            "-H",
            "@/t/h",
            "-D",
            "/t/oh",
            "-o",
            "/t/ob",
            "--",
            "https://a.example/",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(get, expect);
        assert_eq!(get[get.len() - 2], "--");

        let post = curl_args("POST", "https://a.example/", 1_500, h, Some(b), oh, ob);
        let expect: Vec<String> = [
            "-sS",
            "--globoff",
            "--proto",
            "=http,https",
            "--proto-redir",
            "=http,https",
            "-L",
            "--max-redirs",
            "5",
            "--max-time",
            "2",
            "--max-filesize",
            "16777216",
            "-X",
            "POST",
            "-H",
            "@/t/h",
            "--data-binary",
            "@/t/b",
            "-D",
            "/t/oh",
            "-o",
            "/t/ob",
            "--",
            "https://a.example/",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(post, expect);
        assert_eq!(post[post.len() - 2], "--");
    }

    #[test]
    fn takes_the_last_header_block() {
        let raw = "HTTP/1.1 301 Moved\r\nLocation: /b\r\n\r\nHTTP/2 200\r\nContent-Type: text/plain\r\nX-A: 1\r\n\r\n";
        let (status, headers) = parse_response_headers(raw);
        assert_eq!(status, 200);
        assert_eq!(
            headers,
            HashMap::from([
                ("content-type".to_string(), "text/plain".to_string()),
                ("x-a".to_string(), "1".to_string()),
            ])
        );
        let (_, repeated) = parse_response_headers("HTTP/1.1 200 OK\r\nX-A: 1\r\nx-a: 2\r\n\r\n");
        assert_eq!(repeated["x-a"], "1, 2");
    }

    #[test]
    fn no_headers_is_status_zero() {
        assert_eq!(parse_response_headers("").0, 0);
    }

    #[test]
    fn secret_keys() {
        assert!(valid_secret_key("api.token-1"));
        assert!(valid_secret_key(&"k".repeat(64)));
        for bad in ["", "a b", "a\"b", "-s x", "a\nb", &"k".repeat(65)] {
            assert!(!valid_secret_key(bad), "{bad:?}");
        }
    }

    #[test]
    fn the_service_names_the_plugin() {
        assert_eq!(secret_service("linear"), "Conduit plugin linear");
    }

    #[test]
    fn secrets_check_the_name_and_size_before_anything_runs() {
        assert_eq!(secret_set("p", "a b", "v").unwrap_err(), BAD_SECRET_KEY);
        assert_eq!(secret_get("p", "").unwrap_err(), BAD_SECRET_KEY);
        assert_eq!(secret_delete("p", "-s x").unwrap_err(), BAD_SECRET_KEY);
        let big = "x".repeat(MAX_SECRET_BYTES + 1);
        assert_eq!(secret_set("p", "k", &big).unwrap_err(), SECRET_TOO_LARGE);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn secrets_are_unavailable_off_macos() {
        let msg = "Secrets are not available on this platform yet.";
        assert_eq!(secret_set("p", "k", "v").unwrap_err(), msg);
        assert_eq!(secret_get("p", "k").unwrap_err(), msg);
        assert_eq!(secret_delete("p", "k").unwrap_err(), msg);
    }

    /// Tests that fork run one at a time (the fd race `tests/cli_jobs.rs` documents).
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn a_rejected_request_spawns_nothing_and_leaves_no_folder() {
        let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let root =
            std::env::temp_dir().join(format!("conduit-plugin-net-{}", uuid::Uuid::new_v4()));
        let req = |url: &str, body: Option<String>| HttpRequest {
            url: url.into(),
            method: None,
            headers: HashMap::new(),
            body,
            timeout_ms: None,
            response_type: None,
        };
        // A program that does not exist: reaching the spawn would be a different error.
        let curl = "/nonexistent/curl";
        assert!(http_with("p", &root, curl, req("file:///etc/passwd", None)).is_err());
        let big = Some("x".repeat(MAX_RESPONSE_BYTES as usize + 1));
        assert_eq!(
            http_with("p", &root, curl, req("https://a/", big)).unwrap_err(),
            BODY_TOO_LARGE
        );
        assert!(!root.exists());
        // A request that does get as far as the spawn still removes its folder.
        assert_eq!(
            http_with("p", &root, curl, req("https://a/", Some("b".into()))).unwrap_err(),
            "curl could not be started"
        );
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&root);
    }

    /// Real curl against a one-shot server on loopback: no network.
    #[cfg(unix)]
    mod with_curl {
        use super::super::*;
        use super::ONE_AT_A_TIME;
        use std::io::Write;
        use std::net::TcpListener;
        const CURL: &str = "/usr/bin/curl";

        /// Serves one connection with `reply` (None: never answer) and hands back what
        /// it was sent.
        fn serve(reply: Option<&'static str>) -> (String, std::thread::JoinHandle<String>) {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/x?a={{b}}", listener.local_addr().unwrap());
            let handle = std::thread::spawn(move || {
                let (mut sock, _) = listener.accept().unwrap();
                sock.set_read_timeout(Some(Duration::from_millis(500)))
                    .unwrap();
                let mut got = Vec::new();
                let mut buf = [0u8; 4096];
                while let Ok(n) = sock.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    got.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&got);
                    if text.contains("\r\n\r\n") && text.ends_with("hello") {
                        break;
                    }
                }
                match reply {
                    Some(r) => {
                        let _ = sock.write_all(r.as_bytes());
                    }
                    None => std::thread::sleep(Duration::from_secs(4)),
                }
                String::from_utf8_lossy(&got).into_owned()
            });
            (url, handle)
        }

        fn root() -> PathBuf {
            std::env::temp_dir().join(format!("conduit-plugin-net-{}", uuid::Uuid::new_v4()))
        }

        #[test]
        fn a_post_round_trips_and_cleans_up() {
            if !Path::new(CURL).exists() {
                return;
            }
            let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            let (url, server) = serve(Some(
                "HTTP/1.1 201 Created\r\nContent-Type: text/plain\r\nX-A: 1\r\nX-A: 2\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
            ));
            let root = root();
            let resp = http_with(
                "p",
                &root,
                CURL,
                HttpRequest {
                    url,
                    method: Some("post".into()),
                    headers: HashMap::from([("X-Test".to_string(), "1".to_string())]),
                    body: Some("hello".into()),
                    timeout_ms: Some(5_000),
                    response_type: Some("base64".into()),
                },
            )
            .unwrap();
            let sent = server.join().unwrap();
            assert!(sent.starts_with("POST /x?a={b} HTTP/1.1\r\n"), "{sent}");
            assert!(sent.contains("\r\nX-Test: 1\r\n"), "{sent}");
            assert!(sent.ends_with("\r\n\r\nhello"), "{sent}");
            assert_eq!(resp.status, 201);
            assert_eq!(resp.headers["x-a"], "1, 2");
            assert_eq!(resp.headers["content-type"], "text/plain");
            assert!(resp.base64);
            assert_eq!(resp.body, "b2s=");
            assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
            let _ = fs::remove_dir_all(&root);
        }

        #[test]
        fn a_silent_server_times_out() {
            if !Path::new(CURL).exists() {
                return;
            }
            let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            let (url, server) = serve(None);
            let root = root();
            let err = http_with(
                "p",
                &root,
                CURL,
                HttpRequest {
                    url,
                    method: None,
                    headers: HashMap::new(),
                    body: None,
                    timeout_ms: Some(1_000),
                    response_type: None,
                },
            )
            .unwrap_err();
            assert_eq!(err, TIMED_OUT);
            assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
            let _ = server.join();
            let _ = fs::remove_dir_all(&root);
        }
    }
}
