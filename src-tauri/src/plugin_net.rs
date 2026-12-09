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
//!
//! **A secret is limited to what one `security -i` line holds**, about 1.9 KiB for usual
//! names (`max_secret_bytes` gives the exact figure for a plugin id and key).
//! `security -i` reads a line into a buffer of about 4096 bytes and RUNS WHATEVER IS PAST
//! IT AS FURTHER COMMANDS (measured: a 128 KiB line stored the first 4019 hex characters
//! and ran each later 4 KiB chunk as an "unknown command"). Hex cannot spell a command, but
//! the value would be silently cut, so a line is never allowed to reach the buffer's end.
//! The other way in, `-w` last with the value on stdin, keeps only 128 bytes.
//! `MAX_SECRET_BYTES` is the hard upper bound, checked first on every platform.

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
/// The most response-header text read back (every block, redirects included).
const MAX_HEADER_BYTES: u64 = 1024 * 1024;
/// Extra time curl gets past its own `--max-time` before its process group is killed.
const CURL_GRACE: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(25);

const BAD_SECRET_KEY: &str =
    "bad secret name: use letters, digits, dot, underscore or dash, at most 64 characters";
const SECRET_TOO_LARGE: &str = "a secret can be at most 64 KiB";
const BODY_TOO_LARGE: &str = "the request body is larger than 16 MiB";
const RESPONSE_TOO_LARGE: &str = "the response is larger than 16 MiB";
const TIMED_OUT: &str = "the request timed out";
const HEADERS_TOO_LARGE: &str = "the response headers are too large";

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
        // In curl's `-H` syntax "Name:" with nothing after it REMOVES curl's own header.
        if value.trim().is_empty() {
            return Err(format!("header {name} has no value"));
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
/// argument on its own is the URL, and it follows a literal `--`.
/// - `-q` comes first (curl honours it nowhere else): a user's `~/.curlrc` must not add
///   `--location-trusted`, `-k` or `--trace` to a request that carries a plugin's secrets.
/// - `--globoff` stops curl reading `{a,b}` / `[1-3]` in the URL as several requests.
/// - An https request may only be redirected to https: curl drops `Authorization` and
///   `Cookie` on a cross-host redirect, but re-sends every other header (`X-Api-Key`,
///   `Private-Token`, ...), and a downgrade would send them in the clear.
/// - No `-X` for GET without a body or POST with one, so curl picks the method itself and
///   turns a POST into a GET on 301/302/303 as browsers do; `-X` would keep POST. HEAD is
///   `--head` (`-X HEAD` makes curl wait for a body that never comes). Any other method,
///   GET with a body and POST without one, is `-X <METHOD>`.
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
    let https = url
        .get(..8)
        .is_some_and(|s| s.eq_ignore_ascii_case("https://"));
    let mut args: Vec<String> = vec![
        "-q".into(),
        "-sS".into(),
        "--globoff".into(),
        "--proto".into(),
        "=http,https".into(),
        "--proto-redir".into(),
        if https { "=https" } else { "=http,https" }.into(),
        "-L".into(),
        "--max-redirs".into(),
        MAX_REDIRECTS.to_string(),
        "--max-time".into(),
        timeout_secs(timeout_ms).to_string(),
        "--max-filesize".into(),
        MAX_RESPONSE_BYTES.to_string(),
    ];
    match (method, body_file.is_some()) {
        ("GET", false) | ("POST", true) => {}
        ("HEAD", false) => args.push("--head".into()),
        _ => {
            args.push("-X".into());
            args.push(method.into());
        }
    }
    args.push("-H".into());
    args.push(at(header_file));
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

/// The response-header file, read at most `MAX_HEADER_BYTES`. A missing file (no
/// response at all) is empty.
fn read_headers(path: &Path) -> Result<Vec<u8>, String> {
    let file = match fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("could not read the response".into()),
    };
    let mut buf = Vec::new();
    file.take(MAX_HEADER_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|_| "could not read the response".to_string())?;
    if buf.len() as u64 > MAX_HEADER_BYTES {
        return Err(HEADERS_TOO_LARGE.into());
    }
    Ok(buf)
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
        if method == "HEAD" {
            return Err("a HEAD request cannot have a body".into());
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

    let raw_headers = read_headers(&out_headers)?;
    let (status, headers) = parse_response_headers(&String::from_utf8_lossy(&raw_headers));
    // With `--head` curl writes the headers to `-o` as well: a HEAD response has no body.
    // curl writes no output file for an empty body.
    let opened = if method == "HEAD" {
        Err(std::io::ErrorKind::NotFound.into())
    } else {
        fs::File::open(&out_body)
    };
    let body = match opened {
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
    #[cfg(target_os = "macos")]
    {
        let room = max_secret_bytes(id, key);
        if value.len() > room {
            return Err(format!(
                "this secret is too long for the macOS Keychain: at most {room} bytes"
            ));
        }
    }
    keychain::set(&secret_service(id), key, value)
}

/// The largest secret (in bytes) that fits one `security -i` line for this plugin and
/// key, 0 if none does. See the module comment for why the line is the limit.
#[cfg(target_os = "macos")]
pub fn max_secret_bytes(plugin_id: &str, key: &str) -> usize {
    keychain::room(&secret_service(plugin_id), key).min(MAX_SECRET_BYTES)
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
    use std::io::{Read, Write};
    use std::process::{Child, Command, ExitStatus, Stdio};
    use std::time::{Duration, Instant};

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

    /// A locked Keychain can put up a prompt nobody answers; past this the call fails
    /// rather than hold a blocking-pool thread for ever.
    const DEADLINE: Duration = Duration::from_secs(20);
    const NO_ANSWER: &str = "the Keychain did not answer";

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

    #[derive(Debug, PartialEq)]
    pub(super) enum RunError {
        Spawn,
        Write,
        Timeout,
    }

    /// Kills the child's process group (`process_group(0)` at spawn) and reaps it.
    fn end(child: &mut Child) {
        let pid = child.id() as libc::pid_t;
        // SAFETY: kill(2) on our own unreaped child's process group.
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
        let _ = child.wait();
    }

    /// Runs `cmd` with `input` on stdin (or none), stdout captured, stderr dropped. The
    /// child is killed and reaped on every failure: a failed write, or no exit by
    /// `deadline`.
    pub(super) fn run(
        mut cmd: Command,
        input: Option<&[u8]>,
        deadline: Duration,
    ) -> Result<(ExitStatus, Vec<u8>), RunError> {
        // Its own process group, whatever built `cmd`: `end` kills the group.
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
        let mut child = cmd
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| RunError::Spawn)?;
        let started = Instant::now();
        // Read on a thread so a full stdout pipe can never stall the child.
        let reader = child.stdout.take().map(|mut out| {
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = out.read_to_end(&mut buf);
                buf
            })
        });
        if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
            if stdin.write_all(input).is_err() {
                drop(stdin);
                end(&mut child);
                return Err(RunError::Write);
            }
        }
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if started.elapsed() < deadline => {
                    std::thread::sleep(Duration::from_millis(25))
                }
                _ => {
                    end(&mut child);
                    return Err(RunError::Timeout);
                }
            }
        };
        let out = reader.and_then(|r| r.join().ok()).unwrap_or_default();
        Ok((status, out))
    }

    fn line(service: &str, key: &str, value: &str) -> String {
        format!(
            "add-generic-password -a {key} -s \"{service}\" -U -w {}\n",
            hex(value)
        )
    }

    /// The most bytes of value whose line fits `LINE_MAX`, 0 if none does.
    pub(super) fn room(service: &str, key: &str) -> usize {
        LINE_MAX.saturating_sub(line(service, key, "").len()) / 2
    }

    /// The `security -i` line that stores `value`, or None when it would not fit one line.
    /// Pure, so the bound is tested without the Keychain.
    pub(super) fn add_line(service: &str, key: &str, value: &str) -> Option<String> {
        let line = line(service, key, value);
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
            let room = room(service, key);
            return Err(format!(
                "this secret is too long for the macOS Keychain: at most {room} bytes"
            ));
        };
        let mut cmd = security();
        cmd.arg("-i");
        match run(cmd, Some(line.as_bytes()), DEADLINE) {
            Ok((s, _)) if s.success() => Ok(()),
            Err(RunError::Timeout) => Err(NO_ANSWER.into()),
            _ => Err("the Keychain would not take the secret".into()),
        }
    }

    pub fn get(service: &str, key: &str) -> Result<Option<String>, String> {
        let unreadable = || "could not read the secret".to_string();
        let mut cmd = security();
        cmd.args(["find-generic-password", "-a", key, "-s", service, "-w"]);
        let (status, out) = run(cmd, None, DEADLINE).map_err(|e| match e {
            RunError::Timeout => NO_ANSWER.to_string(),
            _ => unreadable(),
        })?;
        match status.code() {
            Some(0) => unhex(&String::from_utf8_lossy(&out))
                .map(Some)
                .ok_or_else(unreadable),
            Some(NOT_FOUND) => Ok(None),
            _ => Err(unreadable()),
        }
    }

    pub fn delete(service: &str, key: &str) -> Result<(), String> {
        let mut cmd = security();
        cmd.args(["delete-generic-password", "-a", key, "-s", service]);
        match run(cmd, None, DEADLINE) {
            // Nothing there to delete is the same as deleted.
            Ok((s, _)) if matches!(s.code(), Some(0) | Some(NOT_FOUND)) => Ok(()),
            Err(RunError::Timeout) => Err(NO_ANSWER.into()),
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

        #[test]
        fn the_secret_limit_is_what_one_line_holds() {
            let room = super::super::max_secret_bytes("linear", "k");
            let svc = super::super::secret_service("linear");
            assert!(room > 1_900 && room < 2_000, "{room}");
            assert!(add_line(&svc, "k", &"x".repeat(room)).is_some());
            assert!(add_line(&svc, "k", &"x".repeat(room + 1)).is_none());
            // A longer key or plugin id leaves less room.
            assert!(super::super::max_secret_bytes("linear", &"k".repeat(64)) < room);
            assert_eq!(super::super::max_secret_bytes(&"p".repeat(4000), "k"), 0);
            let err = super::super::secret_set("linear", "k", &"x".repeat(room + 1)).unwrap_err();
            assert_eq!(
                err,
                format!("this secret is too long for the macOS Keychain: at most {room} bytes")
            );
        }

        #[test]
        fn a_child_that_overruns_is_killed() {
            let _one = super::super::tests::ONE_AT_A_TIME
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let mut cmd = Command::new("/bin/sleep");
            cmd.arg("5");
            let started = Instant::now();
            assert_eq!(
                run(cmd, None, Duration::from_millis(200)).unwrap_err(),
                RunError::Timeout
            );
            assert!(started.elapsed() < Duration::from_secs(3));
        }

        #[test]
        fn a_failed_write_kills_the_child() {
            let _one = super::super::tests::ONE_AT_A_TIME
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            // Closes its input and lingers: more than a pipe buffer can never be written.
            let mut cmd = Command::new("/bin/sh");
            cmd.args(["-c", "exec 0<&-; sleep 5"]);
            let started = Instant::now();
            let big = vec![b'x'; 1024 * 1024];
            assert_eq!(
                run(cmd, Some(&big), Duration::from_secs(20)).unwrap_err(),
                RunError::Write
            );
            assert!(started.elapsed() < Duration::from_secs(3));
        }

        #[test]
        fn output_is_captured() {
            let _one = super::super::tests::ONE_AT_A_TIME
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let mut cmd = Command::new("/bin/cat");
            cmd.arg("-");
            let (status, out) = run(cmd, Some(b"abc"), Duration::from_secs(5)).unwrap();
            assert!(status.success());
            assert_eq!(out, b"abc");
        }

        /// Writes to the login Keychain, so it is run by hand:
        /// `cargo test --lib plugin_net::keychain -- --ignored`.
        #[test]
        #[ignore]
        fn a_secret_round_trips_through_the_keychain() {
            let _one = super::super::tests::ONE_AT_A_TIME
                .lock()
                .unwrap_or_else(|e| e.into_inner());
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
        for empty in ["", " ", "\t "] {
            assert_eq!(
                header_lines(&one("Accept", empty)).unwrap_err(),
                "header Accept has no value"
            );
        }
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

    fn args(method: &str, url: &str, ms: u64, body: bool) -> Vec<String> {
        let b = Path::new("/t/b");
        curl_args(
            method,
            url,
            ms,
            Path::new("/t/h"),
            body.then_some(b),
            Path::new("/t/oh"),
            Path::new("/t/ob"),
        )
    }

    fn strings(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn curl_args_are_fixed_and_the_url_follows_a_double_dash() {
        let get = args("GET", "http://a.example/", 30_000, false);
        assert_eq!(
            get,
            strings(&[
                "-q",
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
                "-H",
                "@/t/h",
                "-D",
                "/t/oh",
                "-o",
                "/t/ob",
                "--",
                "http://a.example/",
            ])
        );
        assert_eq!(get[get.len() - 2], "--");

        let post = args("POST", "http://a.example/", 1_500, true);
        assert_eq!(
            post,
            strings(&[
                "-q",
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
                "-H",
                "@/t/h",
                "--data-binary",
                "@/t/b",
                "-D",
                "/t/oh",
                "-o",
                "/t/ob",
                "--",
                "http://a.example/",
            ])
        );
        assert_eq!(post[post.len() - 2], "--");

        let head = args("HEAD", "http://a.example/", 30_000, false);
        assert_eq!(
            head,
            strings(&[
                "-q",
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
                "--head",
                "-H",
                "@/t/h",
                "-D",
                "/t/oh",
                "-o",
                "/t/ob",
                "--",
                "http://a.example/",
            ])
        );
    }

    #[test]
    fn curlrc_is_ignored_first_thing() {
        for (m, body) in [
            ("GET", false),
            ("POST", true),
            ("PUT", true),
            ("HEAD", false),
        ] {
            assert_eq!(args(m, "https://a/", 1_000, body)[0], "-q");
        }
    }

    #[test]
    fn https_may_only_be_redirected_to_https() {
        let redir = |url: &str| {
            let a = args("GET", url, 1_000, false);
            let i = a.iter().position(|x| x == "--proto-redir").unwrap();
            a[i + 1].clone()
        };
        assert_eq!(redir("https://a.example/"), "=https");
        assert_eq!(redir("HTTPS://a.example/"), "=https");
        assert_eq!(redir("http://a.example/"), "=http,https");
        // `--proto` itself still allows both for the first request.
        let a = args("GET", "https://a.example/", 1_000, false);
        assert_eq!(a[3..5], strings(&["--proto", "=http,https"]));
    }

    #[test]
    fn x_is_only_used_when_curl_would_pick_another_method() {
        let method_args = |m: &str, body: bool| {
            let a = args(m, "https://a/", 1_000, body);
            let x = a.iter().position(|v| v == "-X").map(|i| a[i + 1].clone());
            (x, a.contains(&"--head".to_string()))
        };
        assert_eq!(method_args("GET", false), (None, false));
        assert_eq!(method_args("POST", true), (None, false));
        assert_eq!(method_args("HEAD", false), (None, true));
        assert_eq!(method_args("GET", true), (Some("GET".into()), false));
        assert_eq!(method_args("POST", false), (Some("POST".into()), false));
        assert_eq!(method_args("PUT", true), (Some("PUT".into()), false));
        assert_eq!(method_args("DELETE", false), (Some("DELETE".into()), false));
        assert_eq!(method_args("PATCH", true), (Some("PATCH".into()), false));
    }

    #[test]
    fn response_headers_are_read_bounded() {
        let dir = std::env::temp_dir().join(format!("conduit-plugin-net-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let f = dir.join("h");
        assert_eq!(read_headers(&f).unwrap(), Vec::<u8>::new());
        fs::write(&f, vec![b'a'; MAX_HEADER_BYTES as usize]).unwrap();
        assert_eq!(read_headers(&f).unwrap().len(), MAX_HEADER_BYTES as usize);
        fs::write(&f, vec![b'a'; MAX_HEADER_BYTES as usize + 1]).unwrap();
        assert_eq!(read_headers(&f).unwrap_err(), HEADERS_TOO_LARGE);
        let _ = fs::remove_dir_all(&dir);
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
    pub(super) static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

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
        let mut head = req("https://a/", Some("b".into()));
        head.method = Some("HEAD".into());
        assert_eq!(
            http_with("p", &root, curl, head).unwrap_err(),
            "a HEAD request cannot have a body"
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

        /// Serves one connection: reads one request, writes `reply` (None: never answers)
        /// and keeps the socket open for `hold`. Hands back what it was sent.
        fn serve(
            reply: Option<String>,
            hold: Duration,
        ) -> (String, std::thread::JoinHandle<String>) {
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
                    let text = String::from_utf8_lossy(&got).to_ascii_lowercase();
                    if text.contains("\r\n\r\n")
                        && (!text.contains("content-length") || text.ends_with("hello"))
                    {
                        break;
                    }
                }
                match reply {
                    Some(r) => {
                        let _ = sock.write_all(r.as_bytes());
                        std::thread::sleep(hold);
                    }
                    None => std::thread::sleep(Duration::from_secs(4)),
                }
                String::from_utf8_lossy(&got).into_owned()
            });
            (url, handle)
        }

        fn request(url: String, method: Option<&str>, body: Option<&str>) -> HttpRequest {
            HttpRequest {
                url,
                method: method.map(String::from),
                headers: HashMap::new(),
                body: body.map(String::from),
                timeout_ms: Some(5_000),
                response_type: None,
            }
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
            let (url, server) = serve(
                Some("HTTP/1.1 201 Created\r\nContent-Type: text/plain\r\nX-A: 1\r\nX-A: 2\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".into()),
                Duration::ZERO,
            );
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
            let (url, server) = serve(None, Duration::ZERO);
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

        #[test]
        fn head_returns_promptly_with_no_body() {
            if !Path::new(CURL).exists() {
                return;
            }
            let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            // Announces a body and keeps the socket open: `-X HEAD` would wait for it.
            let (url, server) = serve(
                Some("HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nX-A: 1\r\n\r\n".into()),
                Duration::from_secs(4),
            );
            let root = root();
            let started = Instant::now();
            let resp = http_with("p", &root, CURL, request(url, Some("head"), None)).unwrap();
            assert!(started.elapsed() < Duration::from_secs(3));
            assert_eq!(resp.status, 200);
            assert_eq!(resp.headers["x-a"], "1");
            assert_eq!(resp.body, "");
            assert!(server
                .join()
                .unwrap()
                .starts_with("HEAD /x?a={b} HTTP/1.1\r\n"));
            let _ = fs::remove_dir_all(&root);
        }

        #[test]
        fn a_post_redirected_by_303_arrives_as_a_get() {
            if !Path::new(CURL).exists() {
                return;
            }
            let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            let (target, target_server) = serve(
                Some("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".into()),
                Duration::ZERO,
            );
            // No `{`/`}` in the redirect target: some curl versions percent-encode them.
            let target = target.replace("/x?a={b}", "/plain?a=1");
            let (url, first) = serve(
                Some(format!("HTTP/1.1 303 See Other\r\nLocation: {target}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")),
                Duration::ZERO,
            );
            let root = root();
            let resp =
                http_with("p", &root, CURL, request(url, Some("POST"), Some("hello"))).unwrap();
            assert!(first.join().unwrap().starts_with("POST "));
            let sent = target_server.join().unwrap();
            assert!(sent.starts_with("GET /plain?a=1 HTTP/1.1\r\n"), "{sent}");
            assert_eq!(resp.status, 200);
            assert_eq!(resp.body, "ok");
            let _ = fs::remove_dir_all(&root);
        }

        #[test]
        fn an_announced_oversized_response_is_refused() {
            if !Path::new(CURL).exists() {
                return;
            }
            let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
            let (url, server) = serve(
                Some("HTTP/1.1 200 OK\r\nContent-Length: 16777217\r\n\r\nabc".into()),
                Duration::from_secs(1),
            );
            let root = root();
            let err = http_with("p", &root, CURL, request(url, None, None)).unwrap_err();
            assert_eq!(err, RESPONSE_TOO_LARGE);
            assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
            let _ = server.join();
            let _ = fs::remove_dir_all(&root);
        }
    }
}
