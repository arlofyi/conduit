//! Language servers for the editor: completion, hover, go to definition, diagnostics.
//!
//! One server per (kind, root folder), started when the first file of that kind is opened
//! in the editor and stopped when the last one closes. The protocol's framing is written by
//! hand over the server's stdin and stdout with `serde_json`: no async runtime and no client
//! library (the lean-dependency rule).
//!
//! A server runs code the repository names (tsconfig plugins, build scripts). Nothing here
//! starts one by itself: the window calls `open` only after the person allowed language
//! servers for the project.
//!
//! Servers are never bundled. They are found in the project's `node_modules/.bin` or on
//! the PATH, and a missing one is an ordinary answer with the line that installs it.

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

/// How long one request may take before the editor gets "no answer".
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);
/// A cold rust-analyzer or a large TypeScript project takes a while to say hello.
pub const INIT_TIMEOUT: Duration = Duration::from_secs(45);
/// One message larger than this is not a message; the server is dropped.
pub const MAX_MESSAGE_BYTES: usize = 64 * 1024 * 1024;

/// The requests the window may send. Anything else is refused: this is a pass-through to a
/// program, and a pass-through takes a list.
pub const ALLOWED_METHODS: &[&str] = &[
    "textDocument/completion",
    "completionItem/resolve",
    "textDocument/hover",
    "textDocument/signatureHelp",
    "textDocument/definition",
    "textDocument/documentSymbol",
    // Diagnostics the editor asks for. Some servers only answer, never push
    // (TypeScript 7's own, measured).
    "textDocument/diagnostic",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    TypeScript,
    Rust,
}

impl Kind {
    /// From the editor's language id.
    pub fn of_language(id: &str) -> Option<Kind> {
        match id {
            "typescript" | "javascript" => Some(Kind::TypeScript),
            "rust" => Some(Kind::Rust),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Kind::TypeScript => "typescript-language-server",
            Kind::Rust => "rust-analyzer",
        }
    }

    fn args(self) -> &'static [&'static str] {
        match self {
            Kind::TypeScript => &["--stdio"],
            Kind::Rust => &[],
        }
    }

    pub fn install_hint(self) -> &'static str {
        match self {
            Kind::TypeScript => "npm install -g typescript-language-server typescript",
            Kind::Rust => "rustup component add rust-analyzer",
        }
    }

    /// A folder holding one of these is where the server should be rooted.
    fn markers(self) -> &'static [&'static str] {
        match self {
            Kind::TypeScript => &["tsconfig.json", "jsconfig.json", "package.json"],
            Kind::Rust => &["Cargo.toml"],
        }
    }
}

/// The protocol's own language id for a file: it tells `.tsx` from `.ts`.
pub fn document_language(path: &str, kind: Kind) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match (kind, ext.as_str()) {
        (Kind::Rust, _) => "rust",
        (_, "tsx") => "typescriptreact",
        (_, "jsx") => "javascriptreact",
        (_, "js" | "mjs" | "cjs") => "javascript",
        _ => "typescript",
    }
}

/// No `..` and absolute: a path the window made up is not walked.
fn plain(path: &Path) -> bool {
    path.is_absolute()
        && !path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
}

/// The folder the server is rooted at: the nearest folder holding a marker, from the
/// file's folder up to the project's, else the project's. `None` for a file outside the
/// project.
pub fn root_for(
    kind: Kind,
    file: &Path,
    project: &Path,
    exists: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    if !plain(file) || !plain(project) || !file.starts_with(project) {
        return None;
    }
    let mut dir = file.parent()?;
    loop {
        if kind.markers().iter().any(|m| exists(&dir.join(m))) {
            return Some(dir.to_path_buf());
        }
        if dir == project {
            return Some(project.to_path_buf());
        }
        dir = dir.parent()?;
    }
}

fn program_names(name: &str) -> Vec<String> {
    if cfg!(windows) {
        vec![format!("{name}.cmd"), format!("{name}.exe")]
    } else {
        vec![name.to_string()]
    }
}

/// A program and the arguments that make it speak the protocol on stdin and stdout.
#[derive(Clone, Debug, PartialEq)]
pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<&'static str>,
}

/// Where the server's program is: the project's own copy first (`node_modules/.bin`, from
/// the root up to the project folder), then the PATH folders in order.
///
/// TypeScript 7 is its own server (`tsc --lsp --stdio`) and ships no `tsserver.js`, which
/// `typescript-language-server` needs: with it that server exits at `initialize`
/// (measured, 7.0.2). So a project whose TypeScript has no `tsserver.js` is served by its
/// own `tsc`, whether or not the other server is installed.
pub fn find_server(
    kind: Kind,
    root: &Path,
    project: &Path,
    path_dirs: &[PathBuf],
    exists: impl Fn(&Path) -> bool,
) -> Option<Launch> {
    let hit = |dir: &Path, name: &str| {
        program_names(name)
            .iter()
            .map(|n| dir.join(n))
            .find(|p| exists(p))
    };
    let own = |program: PathBuf| Launch {
        program,
        args: kind.args().to_vec(),
    };
    if kind == Kind::TypeScript {
        let mut dir = Some(root);
        while let Some(d) = dir {
            let modules = d.join("node_modules");
            let bin = modules.join(".bin");
            let ts = modules.join("typescript");
            if exists(&ts.join("package.json")) && !exists(&ts.join("lib").join("tsserver.js")) {
                if let Some(program) = hit(&bin, "tsc") {
                    return Some(Launch {
                        program,
                        args: vec!["--lsp", "--stdio"],
                    });
                }
            }
            if let Some(p) = hit(&bin, kind.name()) {
                return Some(own(p));
            }
            if d == project {
                break;
            }
            dir = d.parent();
        }
    }
    path_dirs.iter().find_map(|d| hit(d, kind.name())).map(own)
}

fn path_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    dirs.extend(crate::agent::fallback_dirs());
    dirs
}

// ---- file URIs ------------------------------------------------------------------------

/// `file://` address for a path, percent-encoded as servers expect.
pub fn uri_of(path: &str) -> String {
    let p = path.replace('\\', "/");
    let mut out = String::from("file://");
    if !p.starts_with('/') {
        out.push('/'); // C:/x -> file:///C:/x
    }
    for b in p.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' | b':' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// The path a `file://` address names, or `None` for any other address.
pub fn path_of_uri(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("file://")?;
    // An authority other than empty or localhost is another machine.
    let rest = rest.strip_prefix("localhost").unwrap_or(rest);
    if !rest.starts_with('/') {
        return None;
    }
    let bytes = rest.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = rest.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let path = String::from_utf8(out).ok()?;
    // /C:/x is C:/x
    let b = path.as_bytes();
    if b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':' {
        return Some(path[1..].to_string());
    }
    Some(path)
}

/// Beside every `uri` / `targetUri` that names a file, add `path` / `targetPath`, so the
/// window never parses an address.
pub fn localize(value: &mut Value) {
    match value {
        Value::Array(items) => items.iter_mut().for_each(localize),
        Value::Object(map) => {
            for (key, to) in [("uri", "path"), ("targetUri", "targetPath")] {
                let path = map.get(key).and_then(Value::as_str).and_then(path_of_uri);
                if let Some(p) = path {
                    map.insert(to.to_string(), Value::String(p));
                }
            }
            map.values_mut().for_each(localize);
        }
        _ => {}
    }
}

// ---- framing --------------------------------------------------------------------------

pub fn frame(body: &str) -> Vec<u8> {
    let mut out = format!("Content-Length: {}\r\n\r\n", body.len()).into_bytes();
    out.extend_from_slice(body.as_bytes());
    out
}

/// Collects bytes from the server and hands back whole messages.
#[derive(Default)]
pub struct Framer {
    buf: Vec<u8>,
}

impl Framer {
    /// `Err` means the stream is not the protocol (or one message is absurdly large); the
    /// caller drops the server.
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Value>, String> {
        self.buf.extend_from_slice(bytes);
        let mut out = Vec::new();
        loop {
            let Some(head_end) = self.buf.windows(4).position(|w| w == b"\r\n\r\n") else {
                if self.buf.len() > 8 * 1024 {
                    return Err("no header".into());
                }
                return Ok(out);
            };
            let head = String::from_utf8_lossy(&self.buf[..head_end]);
            let len = head
                .lines()
                .find_map(|l| {
                    let (k, v) = l.split_once(':')?;
                    k.trim()
                        .eq_ignore_ascii_case("content-length")
                        .then(|| v.trim().parse::<usize>().ok())?
                })
                .ok_or("no Content-Length")?;
            if len > MAX_MESSAGE_BYTES {
                return Err("message too large".into());
            }
            let start = head_end + 4;
            if self.buf.len() < start + len {
                return Ok(out);
            }
            // A body that is not JSON is skipped, not fatal: the framing is still sound.
            if let Ok(v) = serde_json::from_slice::<Value>(&self.buf[start..start + len]) {
                out.push(v);
            }
            self.buf.drain(..start + len);
        }
    }
}

// ---- one running server ---------------------------------------------------------------

type Reply = Result<Value, String>;
/// Where events for the window go. A closure, not an `AppHandle`, so tests can run the
/// host against a stand-in server.
pub type Sink = Arc<dyn Fn(&str, Value) + Send + Sync>;

struct Server {
    kind: Kind,
    root: PathBuf,
    pid: u32,
    child: Mutex<Child>,
    stdin: Mutex<ChildStdin>,
    next_id: AtomicI64,
    pending: Mutex<HashMap<i64, mpsc::Sender<Reply>>>,
    /// Open documents and the version last sent.
    docs: Mutex<HashMap<String, i64>>,
    alive: AtomicBool,
}

impl Server {
    fn send(&self, message: &Value) -> Result<(), String> {
        let mut stdin = self.stdin.lock().map_err(|_| "server input is gone")?;
        stdin
            .write_all(&frame(&message.to_string()))
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("language server is not reading: {e}"))
    }

    fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.send(&json!({ "jsonrpc": "2.0", "method": method, "params": params }))
    }

    fn request(&self, method: &str, params: Value, wait: Duration) -> Reply {
        if !self.alive.load(Ordering::SeqCst) {
            return Err("language server stopped".into());
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        if let Ok(mut p) = self.pending.lock() {
            p.insert(id, tx);
        }
        let sent =
            self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        let reply = match sent {
            Err(e) => Err(e),
            Ok(()) => rx
                .recv_timeout(wait)
                .unwrap_or_else(|_| Err("language server did not answer in time".into())),
        };
        if let Ok(mut p) = self.pending.lock() {
            p.remove(&id);
        }
        reply
    }

    /// One message from the server: an answer to us, a question for us, or news.
    fn dispatch(&self, message: Value, sink: &Sink) {
        let id = message.get("id").cloned();
        let method = message.get("method").and_then(Value::as_str);
        match (id, method) {
            (Some(id), None) => {
                let Some(id) = id.as_i64() else { return };
                let tx = self.pending.lock().ok().and_then(|mut p| p.remove(&id));
                if let Some(tx) = tx {
                    let reply = match message.get("error") {
                        Some(e) => Err(e
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("language server error")
                            .to_string()),
                        None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                    };
                    let _ = tx.send(reply);
                }
            }
            (Some(id), Some(method)) => {
                // The server asks us something. It must get an answer or it waits.
                let result = answer_server(method, message.get("params"), &self.root);
                let _ = self.send(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
            }
            (None, Some("textDocument/publishDiagnostics")) => {
                let Some(params) = message.get("params") else {
                    return;
                };
                let Some(path) = params
                    .get("uri")
                    .and_then(Value::as_str)
                    .and_then(path_of_uri)
                else {
                    return;
                };
                sink(
                    "lsp-diagnostics",
                    json!({
                        "path": path,
                        "diagnostics": params.get("diagnostics").cloned().unwrap_or(json!([])),
                    }),
                );
            }
            _ => {}
        }
    }
}

/// What we say to a request FROM the server. Configuration is "no settings"; everything
/// else is acknowledged with null.
pub fn answer_server(method: &str, params: Option<&Value>, root: &Path) -> Value {
    match method {
        "workspace/configuration" => {
            let n = params
                .and_then(|p| p.get("items"))
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            Value::Array(vec![Value::Null; n])
        }
        "workspace/workspaceFolders" => {
            json!([{ "uri": uri_of(&root.to_string_lossy()), "name": folder_name(root) }])
        }
        _ => Value::Null,
    }
}

fn folder_name(root: &Path) -> String {
    root.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "project".into())
}

fn client_capabilities() -> Value {
    json!({
        "general": { "positionEncodings": ["utf-16"] },
        "textDocument": {
            "synchronization": { "didSave": false },
            "completion": {
                "completionItem": {
                    "snippetSupport": true,
                    "documentationFormat": ["markdown", "plaintext"],
                    "resolveSupport": { "properties": ["documentation", "detail"] },
                },
                "contextSupport": true,
            },
            "hover": { "contentFormat": ["markdown", "plaintext"] },
            "signatureHelp": {
                "signatureInformation": { "documentationFormat": ["markdown", "plaintext"] },
            },
            "definition": { "linkSupport": true },
            "documentSymbol": { "hierarchicalDocumentSymbolSupport": true },
            "publishDiagnostics": { "relatedInformation": false },
            "diagnostic": { "dynamicRegistration": false, "relatedDocumentSupport": false },
        },
        "workspace": { "configuration": true, "workspaceFolders": true },
    })
}

// ---- the host -------------------------------------------------------------------------

/// What `open` tells the editor.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// "running" | "missing" | "failed" | "none" (no server for this language)
    pub state: String,
    /// The server's name, when there is one for the language.
    pub server: Option<String>,
    /// For "missing": the line that installs it. For "failed": what went wrong.
    pub detail: Option<String>,
    /// Characters after which the editor should ask for completions.
    pub triggers: Vec<String>,
    pub signature_triggers: Vec<String>,
    /// The server answers `textDocument/diagnostic`: the editor asks after each change.
    pub pull_diagnostics: bool,
    /// Which server holds the file, for a running one: its kind (the `server` of
    /// `lsp-stopped`), the folder it is rooted at (the same string `lsp-stopped` carries)
    /// and its process id. The editor matches a stop against these, never against paths:
    /// roots nest, and a server that stopped can be replaced at the same root before its
    /// `lsp-stopped` is delivered.
    pub kind: Option<String>,
    pub root: Option<String>,
    pub pid: Option<u32>,
}

impl Status {
    fn plain(state: &str, kind: Option<Kind>, detail: Option<String>) -> Status {
        Status {
            state: state.into(),
            server: kind.map(|k| k.name().to_string()),
            detail,
            triggers: Vec::new(),
            signature_triggers: Vec::new(),
            pull_diagnostics: false,
            kind: kind.map(|k| k.name().to_string()),
            root: None,
            pid: None,
        }
    }
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|s| s.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

struct Running {
    server: Arc<Server>,
    status: Status,
}

pub struct LspHost {
    servers: Mutex<HashMap<(Kind, PathBuf), Running>>,
    by_doc: Mutex<HashMap<String, Arc<Server>>>,
    /// One start at a time: two files opening together must not start two servers.
    starting: Mutex<()>,
    sink: Mutex<Option<Sink>>,
    /// Tests name the program; the app looks for it.
    program: Option<PathBuf>,
}

/// The name shown for a launch: the program's own file name.
fn shown_name(launch: &Launch) -> String {
    let stem = launch
        .program
        .file_stem()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    if launch.args.contains(&"--lsp") {
        format!("{stem} --lsp")
    } else {
        stem
    }
}

impl Default for LspHost {
    fn default() -> Self {
        Self::with_program(None)
    }
}

impl LspHost {
    pub fn with_program(program: Option<PathBuf>) -> Self {
        LspHost {
            servers: Mutex::new(HashMap::new()),
            by_doc: Mutex::new(HashMap::new()),
            starting: Mutex::new(()),
            sink: Mutex::new(None),
            program,
        }
    }

    pub fn set_sink(&self, sink: Sink) {
        if let Ok(mut s) = self.sink.lock() {
            *s = Some(sink);
        }
    }

    fn sink(&self) -> Sink {
        self.sink
            .lock()
            .ok()
            .and_then(|s| s.clone())
            .unwrap_or_else(|| Arc::new(|_, _| {}))
    }

    /// The editor opened a file. Starts the server if this is its first file.
    pub fn open(self: &Arc<Self>, project: &str, path: &str, language: &str, text: &str) -> Status {
        let Some(kind) = Kind::of_language(language) else {
            return Status::plain("none", None, None);
        };
        let Some(root) = root_for(kind, Path::new(path), Path::new(project), |p| p.exists()) else {
            return Status::plain("none", Some(kind), None);
        };
        let _one = self.starting.lock();
        let key = (kind, root.clone());
        let existing = self
            .servers
            .lock()
            .ok()
            .and_then(|s| s.get(&key).map(|r| (r.server.clone(), r.status.clone())));
        let (server, status) = match existing {
            Some(found) => found,
            None => match self.start(kind, &root, Path::new(project)) {
                Ok(started) => started,
                Err(status) => return *status,
            },
        };
        let already = server
            .docs
            .lock()
            .map(|mut d| d.insert(path.to_string(), 1).is_some())
            .unwrap_or(false);
        if already {
            // Opened twice (two panes): the server has it; send the text as a change.
            let _ = self.change(path, 1, text);
        } else {
            let _ = server.notify(
                "textDocument/didOpen",
                json!({ "textDocument": {
                    "uri": uri_of(path),
                    "languageId": document_language(path, kind),
                    "version": 1,
                    "text": text,
                }}),
            );
        }
        if let Ok(mut by) = self.by_doc.lock() {
            by.insert(path.to_string(), server);
        }
        status
    }

    fn start(
        self: &Arc<Self>,
        kind: Kind,
        root: &Path,
        project: &Path,
    ) -> Result<(Arc<Server>, Status), Box<Status>> {
        let dirs = path_dirs();
        let launch = match &self.program {
            Some(p) => Launch {
                program: p.clone(),
                args: kind.args().to_vec(),
            },
            None => find_server(kind, root, project, &dirs, |p| p.exists()).ok_or_else(|| {
                Box::new(Status::plain(
                    "missing",
                    Some(kind),
                    Some(kind.install_hint().to_string()),
                ))
            })?,
        };
        let name = shown_name(&launch);
        let failed = |why: String| Box::new(Status::plain("failed", Some(kind), Some(why)));
        let mut command = Command::new(&launch.program);
        command
            .args(&launch.args)
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        // A GUI app's PATH has none of the user's tools, and a server written in
        // JavaScript starts through `env node`.
        if let Ok(path) = std::env::join_paths(&dirs) {
            command.env("PATH", path);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
            // SAFETY: only async-signal-safe calls between fork and exec. Without it the
            // server, which lives for hours, holds whatever pipe another thread was
            // creating at the moment of the fork (see `jobs.rs`).
            unsafe {
                command.pre_exec(|| {
                    crate::jobs::close_inherited_fds();
                    Ok(())
                });
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command
            .spawn()
            .map_err(|e| failed(format!("could not start {}: {e}", kind.name())))?;
        let (Some(stdin), Some(mut stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            return Err(failed("no pipe to the language server".into()));
        };
        let server = Arc::new(Server {
            kind,
            root: root.to_path_buf(),
            pid: child.id(),
            child: Mutex::new(child),
            stdin: Mutex::new(stdin),
            next_id: AtomicI64::new(1),
            pending: Mutex::new(HashMap::new()),
            docs: Mutex::new(HashMap::new()),
            alive: AtomicBool::new(true),
        });

        // Reading the server is its own thread: nothing here runs on the thread that
        // carries terminal keystrokes.
        let reader = server.clone();
        let host = Arc::downgrade(self);
        let sink = self.sink();
        std::thread::spawn(move || {
            let mut framer = Framer::default();
            let mut buf = [0u8; 16 * 1024];
            loop {
                match stdout.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => match framer.push(&buf[..n]) {
                        Ok(messages) => {
                            for m in messages {
                                reader.dispatch(m, &sink);
                            }
                        }
                        Err(_) => break,
                    },
                }
            }
            reader.alive.store(false, Ordering::SeqCst);
            // Whoever is waiting gets an answer now, not after the timeout.
            if let Ok(mut pending) = reader.pending.lock() {
                for (_, tx) in pending.drain() {
                    let _ = tx.send(Err("language server stopped".into()));
                }
            }
            if let Some(host) = host.upgrade() {
                host.forget(&reader);
            }
            sink(
                "lsp-stopped",
                json!({
                    "server": reader.kind.name(),
                    "root": reader.root.to_string_lossy(),
                    "pid": reader.pid,
                }),
            );
        });

        let init = server.request(
            "initialize",
            json!({
                "processId": std::process::id(),
                "clientInfo": { "name": "Conduit" },
                "rootUri": uri_of(&root.to_string_lossy()),
                "workspaceFolders": [{
                    "uri": uri_of(&root.to_string_lossy()),
                    "name": folder_name(root),
                }],
                "capabilities": client_capabilities(),
            }),
            INIT_TIMEOUT,
        );
        let caps = match init {
            Ok(v) => v,
            Err(e) => {
                crate::jobs::kill_tree(server.pid);
                // A rustup stand-in for a component that is not installed exits at once.
                // Whether the first write lands before or after it is gone decides which
                // error arrives ("stopped" or "not reading", a broken pipe); both mean it.
                return Err(if kind == Kind::Rust && server_is_gone(&e) {
                    Box::new(Status::plain(
                        "missing",
                        Some(kind),
                        Some(kind.install_hint().to_string()),
                    ))
                } else {
                    failed(e)
                });
            }
        };
        let _ = server.notify("initialized", json!({}));
        let caps = caps.get("capabilities");
        let status = Status {
            state: "running".into(),
            server: Some(name.clone()),
            detail: None,
            triggers: strings(
                caps.and_then(|c| c.pointer("/completionProvider/triggerCharacters")),
            ),
            signature_triggers: strings(
                caps.and_then(|c| c.pointer("/signatureHelpProvider/triggerCharacters")),
            ),
            pull_diagnostics: caps
                .and_then(|c| c.get("diagnosticProvider"))
                .is_some_and(|d| !d.is_null()),
            kind: Some(kind.name().to_string()),
            root: Some(root.to_string_lossy().into_owned()),
            pid: Some(server.pid),
        };
        if let Ok(mut servers) = self.servers.lock() {
            servers.insert(
                (kind, root.to_path_buf()),
                Running {
                    server: server.clone(),
                    status: status.clone(),
                },
            );
        }
        crate::diag::info("lsp", format!("{name} started"));
        Ok((server, status))
    }

    fn forget(&self, server: &Arc<Server>) {
        if let Ok(mut servers) = self.servers.lock() {
            servers.retain(|_, r| !Arc::ptr_eq(&r.server, server));
        }
        if let Ok(mut by) = self.by_doc.lock() {
            by.retain(|_, s| !Arc::ptr_eq(s, server));
        }
    }

    fn server_of(&self, path: &str) -> Option<Arc<Server>> {
        self.by_doc.lock().ok()?.get(path).cloned()
    }

    /// The buffer changed. The whole text is sent: always valid, whatever the server's
    /// preferred sync kind, and the editor already debounces.
    pub fn change(&self, path: &str, version: i64, text: &str) -> Result<(), String> {
        let server = self.server_of(path).ok_or("not open")?;
        if let Ok(mut docs) = server.docs.lock() {
            docs.insert(path.to_string(), version);
        }
        server.notify(
            "textDocument/didChange",
            json!({
                "textDocument": { "uri": uri_of(path), "version": version },
                "contentChanges": [{ "text": text }],
            }),
        )
    }

    /// The editor closed the file. The last one out stops the server.
    pub fn close(&self, path: &str) {
        let server = self.by_doc.lock().ok().and_then(|mut by| by.remove(path));
        let Some(server) = server else { return };
        let _ = server.notify(
            "textDocument/didClose",
            json!({ "textDocument": { "uri": uri_of(path) } }),
        );
        let empty = server
            .docs
            .lock()
            .map(|mut d| {
                d.remove(path);
                d.is_empty()
            })
            .unwrap_or(false);
        if empty {
            self.forget(&server);
            stop(&server);
        }
    }

    /// One request about an open file. `textDocument.uri` is set here, so the window
    /// never builds an address; file addresses in the answer get a `path` beside them.
    pub fn request(&self, path: &str, method: &str, mut params: Value) -> Reply {
        if !ALLOWED_METHODS.contains(&method) {
            return Err(format!("{method} is not a request the editor sends"));
        }
        let server = self
            .server_of(path)
            .ok_or("no language server for this file")?;
        if method != "completionItem/resolve" {
            if !params.is_object() {
                params = json!({});
            }
            params["textDocument"] = json!({ "uri": uri_of(path) });
        }
        let mut reply = server.request(method, params, REQUEST_TIMEOUT)?;
        localize(&mut reply);
        Ok(reply)
    }

    /// Quit, or an update about to replace the app: no server outlives Conduit.
    pub fn kill_all(&self) {
        let servers: Vec<Arc<Server>> = self
            .servers
            .lock()
            .map(|mut s| s.drain().map(|(_, r)| r.server).collect())
            .unwrap_or_default();
        if let Ok(mut by) = self.by_doc.lock() {
            by.clear();
        }
        for s in servers {
            crate::jobs::kill_tree(s.pid);
        }
    }

    #[cfg(test)]
    fn running(&self) -> usize {
        self.servers.lock().map(|s| s.len()).unwrap_or(0)
    }
}

/// Ask the server to leave, then make sure it has.
fn stop(server: &Arc<Server>) {
    let s = server.clone();
    std::thread::spawn(move || {
        let _ = s.request("shutdown", Value::Null, Duration::from_secs(2));
        let _ = s.notify("exit", Value::Null);
        std::thread::sleep(Duration::from_millis(500));
        let gone = s
            .child
            .lock()
            .map(|mut c| matches!(c.try_wait(), Ok(Some(_))))
            .unwrap_or(false);
        if !gone {
            crate::jobs::kill_tree(s.pid);
        }
        if let Ok(mut c) = s.child.lock() {
            let _ = c.wait();
        }
    });
}

/// The server's process ended: what `request` says when it stopped before answering, or
/// when the write to it found the pipe closed.
fn server_is_gone(error: &str) -> bool {
    error.contains("stopped") || error.contains("not reading")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_round_trips_in_any_chunking() {
        let a = json!({ "jsonrpc": "2.0", "id": 1, "result": { "x": "héllo" } });
        let b = json!({ "jsonrpc": "2.0", "method": "n", "params": [1, 2] });
        let mut bytes = frame(&a.to_string());
        bytes.extend(frame(&b.to_string()));
        for chunk in [1, 3, 7, 4096] {
            let mut framer = Framer::default();
            let mut got = Vec::new();
            for piece in bytes.chunks(chunk) {
                got.extend(framer.push(piece).unwrap());
            }
            assert_eq!(got, vec![a.clone(), b.clone()], "chunk {chunk}");
        }
    }

    #[test]
    fn the_length_counts_bytes_and_extra_headers_are_fine() {
        let body = r#"{"t":"é"}"#;
        assert!(frame(body).starts_with(b"Content-Length: 10\r\n\r\n"));
        let mut framer = Framer::default();
        let raw = format!(
            "Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        );
        assert_eq!(
            framer.push(raw.as_bytes()).unwrap(),
            vec![json!({ "t": "é" })]
        );
    }

    #[test]
    fn a_stream_that_is_not_the_protocol_is_an_error() {
        assert!(Framer::default().push(&[b'x'; 9000]).is_err());
        assert!(Framer::default().push(b"X-Other: 1\r\n\r\n{}").is_err());
        let huge = format!("Content-Length: {}\r\n\r\n", MAX_MESSAGE_BYTES + 1);
        assert!(Framer::default().push(huge.as_bytes()).is_err());
        // A body that is not JSON is skipped and the next message still arrives.
        let mut bytes = b"Content-Length: 3\r\n\r\nabc".to_vec();
        bytes.extend(frame("{}"));
        assert_eq!(Framer::default().push(&bytes).unwrap(), vec![json!({})]);
    }

    #[test]
    fn a_path_survives_the_trip_through_an_address() {
        for path in ["/a/b c/é#x?.ts", "/plain/file.rs", "C:/Users/a b/x.ts"] {
            assert_eq!(path_of_uri(&uri_of(path)).as_deref(), Some(path), "{path}");
        }
        assert_eq!(uri_of("/a/b c.ts"), "file:///a/b%20c.ts");
        assert_eq!(uri_of(r"C:\x\y.ts"), "file:///C:/x/y.ts");
        assert_eq!(path_of_uri("file:///c%3A/x.ts").as_deref(), Some("c:/x.ts"));
        assert_eq!(path_of_uri("file://localhost/a").as_deref(), Some("/a"));
        assert_eq!(path_of_uri("file://other-host/a"), None);
        assert_eq!(path_of_uri("https://example.com/a"), None);
        assert_eq!(path_of_uri("file:///a%2"), None);
    }

    #[test]
    fn answers_get_a_path_beside_each_file_address() {
        let mut v = json!([
            { "uri": "file:///a/b.ts", "range": {} },
            { "targetUri": "file:///c%20d.rs", "nested": { "uri": "untitled:1" } },
        ]);
        localize(&mut v);
        assert_eq!(v[0]["path"], "/a/b.ts");
        assert_eq!(v[1]["targetPath"], "/c d.rs");
        assert!(v[1]["nested"].get("path").is_none());
    }

    #[test]
    fn the_root_is_the_nearest_marked_folder_inside_the_project() {
        // An absolute path needs a drive on Windows; the markers below are written as on
        // POSIX and compared with either separator and no drive.
        let at = |s: &str| {
            if cfg!(windows) && s.starts_with('/') {
                PathBuf::from(format!("C:{s}"))
            } else {
                PathBuf::from(s)
            }
        };
        let has = |hits: &'static [&'static str]| {
            move |p: &Path| {
                let p = p.to_str().unwrap().replace('\\', "/");
                hits.contains(&p.strip_prefix("C:").unwrap_or(&p))
            }
        };
        let file = at("/p/app/src/a.ts");
        let project = at("/p");
        assert_eq!(
            root_for(
                Kind::TypeScript,
                &file,
                &project,
                has(&["/p/app/tsconfig.json", "/p/package.json"])
            ),
            Some(at("/p/app"))
        );
        assert_eq!(
            root_for(Kind::TypeScript, &file, &project, has(&[])),
            Some(at("/p"))
        );
        // A marker ABOVE the project is not looked at.
        assert_eq!(
            root_for(Kind::Rust, &at("/p/x.rs"), &project, has(&["/Cargo.toml"])),
            Some(at("/p"))
        );
        assert_eq!(
            root_for(Kind::Rust, &at("/elsewhere/x.rs"), &project, has(&[])),
            None
        );
        assert_eq!(
            root_for(Kind::Rust, &at("/p/../etc/x.rs"), &project, has(&[])),
            None
        );
        assert_eq!(
            root_for(Kind::Rust, Path::new("x.rs"), &project, has(&[])),
            None
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn the_projects_own_server_wins_over_the_path() {
        let dirs = [PathBuf::from("/usr/bin"), PathBuf::from("/opt/bin")];
        let find = |kind: Kind, root: &str, hits: &'static [&'static str]| {
            find_server(kind, Path::new(root), Path::new("/p"), &dirs, |p: &Path| {
                hits.contains(&p.to_str().unwrap())
            })
            .map(|l| (l.program.to_string_lossy().into_owned(), l.args))
        };
        let bin = "/p/node_modules/.bin";
        assert_eq!(
            find(
                Kind::TypeScript,
                "/p/app",
                &[
                    "/p/node_modules/.bin/typescript-language-server",
                    "/opt/bin/typescript-language-server"
                ]
            ),
            Some((format!("{bin}/typescript-language-server"), vec!["--stdio"]))
        );
        // TypeScript 7 (no tsserver.js) is its own server, even beside the other one.
        assert_eq!(
            find(
                Kind::TypeScript,
                "/p",
                &[
                    "/p/node_modules/typescript/package.json",
                    "/p/node_modules/.bin/tsc",
                    "/p/node_modules/.bin/typescript-language-server"
                ]
            ),
            Some((format!("{bin}/tsc"), vec!["--lsp", "--stdio"]))
        );
        // An older TypeScript keeps the separate server.
        assert_eq!(
            find(
                Kind::TypeScript,
                "/p",
                &[
                    "/p/node_modules/typescript/package.json",
                    "/p/node_modules/typescript/lib/tsserver.js",
                    "/p/node_modules/.bin/tsc",
                    "/opt/bin/typescript-language-server"
                ]
            ),
            Some((
                "/opt/bin/typescript-language-server".into(),
                vec!["--stdio"]
            ))
        );
        assert_eq!(
            find(Kind::Rust, "/p", &["/opt/bin/rust-analyzer"]),
            Some(("/opt/bin/rust-analyzer".into(), vec![]))
        );
        // rust-analyzer is never taken from node_modules, and nothing found is None.
        assert_eq!(
            find(Kind::Rust, "/p", &["/p/node_modules/.bin/rust-analyzer"]),
            None
        );
    }

    #[test]
    fn languages_and_document_ids() {
        assert_eq!(Kind::of_language("typescript"), Some(Kind::TypeScript));
        assert_eq!(Kind::of_language("javascript"), Some(Kind::TypeScript));
        assert_eq!(Kind::of_language("rust"), Some(Kind::Rust));
        assert_eq!(Kind::of_language("python"), None);
        assert_eq!(
            document_language("/a/B.TSX", Kind::TypeScript),
            "typescriptreact"
        );
        assert_eq!(
            document_language("/a/b.mjs", Kind::TypeScript),
            "javascript"
        );
        assert_eq!(document_language("/a/b.ts", Kind::TypeScript), "typescript");
        assert_eq!(document_language("/a/b.rs", Kind::Rust), "rust");
    }

    #[test]
    fn the_server_is_always_answered() {
        let root = Path::new("/p/app");
        assert_eq!(
            answer_server(
                "workspace/configuration",
                Some(&json!({ "items": [{}, {}] })),
                root
            ),
            json!([null, null])
        );
        assert_eq!(
            answer_server("workspace/workspaceFolders", None, root),
            json!([{ "uri": "file:///p/app", "name": "app" }])
        );
        assert_eq!(
            answer_server("client/registerCapability", None, root),
            Value::Null
        );
    }

    #[test]
    fn only_listed_requests_pass() {
        let host = LspHost::default();
        let e = host
            .request("/a.ts", "workspace/executeCommand", json!({}))
            .unwrap_err();
        assert!(e.contains("not a request"), "{e}");
        let e = host
            .request("/a.ts", "textDocument/hover", json!({}))
            .unwrap_err();
        assert!(e.contains("no language server"), "{e}");
    }

    /// The whole host against a stand-in server: a shell script that answers
    /// `initialize`, publishes a diagnostic on open, answers one hover, and leaves on
    /// `exit`. It reads message bodies by their length with `dd`.
    #[cfg(unix)]
    #[test]
    fn a_stand_in_server_is_started_talked_to_and_stopped() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("conduit-lsp-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        let script = dir.join("server.sh");
        std::fs::write(
            &script,
            r#"#!/bin/sh
say() { printf 'Content-Length: %s\r\n\r\n%s' "${#1}" "$1"; }
while IFS= read -r line; do
  len=$(printf '%s' "$line" | tr -d '\r' | sed -n 's/^[Cc]ontent-[Ll]ength: *//p')
  [ -z "$len" ] && continue
  IFS= read -r blank
  body=$(dd bs=1 count="$len" 2>/dev/null)
  id=$(printf '%s' "$body" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$body" in
    *'"method":"initialize"'*)
      say "{\"jsonrpc\":\"2.0\",\"id\":$id,\"result\":{\"capabilities\":{\"completionProvider\":{\"triggerCharacters\":[\".\"]}}}}" ;;
    *'"method":"textDocument/didOpen"'*)
      uri=$(printf '%s' "$body" | sed -n 's/.*"uri":"\([^"]*\)".*/\1/p')
      say "{\"jsonrpc\":\"2.0\",\"id\":900,\"method\":\"workspace/configuration\",\"params\":{\"items\":[{}]}}"
      say "{\"jsonrpc\":\"2.0\",\"method\":\"textDocument/publishDiagnostics\",\"params\":{\"uri\":\"$uri\",\"diagnostics\":[{\"message\":\"stand-in\"}]}}" ;;
    *'"method":"textDocument/hover"'*)
      uri=$(printf '%s' "$body" | sed -n 's/.*"uri":"\([^"]*\)".*/\1/p')
      say "{\"jsonrpc\":\"2.0\",\"id\":$id,\"result\":{\"contents\":\"hi\",\"uri\":\"$uri\"}}" ;;
    *'"method":"shutdown"'*)
      say "{\"jsonrpc\":\"2.0\",\"id\":$id,\"result\":null}" ;;
    *'"method":"exit"'*) exit 0 ;;
  esac
done
"#,
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let file = dir.join("a b.ts");
        std::fs::write(&file, "let x = 1;").unwrap();
        let (project, path) = (dir.to_str().unwrap(), file.to_str().unwrap());

        let host = Arc::new(LspHost::with_program(Some(script)));
        let events: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
        let seen = events.clone();
        host.set_sink(Arc::new(move |name, v| {
            seen.lock().unwrap().push((name.into(), v))
        }));

        let status = host.open(project, path, "typescript", "let x = 1;");
        assert_eq!(status.state, "running", "{status:?}");
        assert_eq!(status.triggers, vec!["."]);
        assert_eq!(host.running(), 1);
        // A second file of the same kind uses the same server.
        let other = dir.join("b.ts");
        assert_eq!(
            host.open(project, other.to_str().unwrap(), "typescript", "")
                .state,
            "running"
        );
        assert_eq!(host.running(), 1);

        let reply = host
            .request(path, "textDocument/hover", json!({ "position": {} }))
            .unwrap();
        assert_eq!(reply["contents"], "hi");
        assert_eq!(
            reply["path"], path,
            "the address came back as the path that went in"
        );

        let wait = |what: &str, done: &dyn Fn() -> bool| {
            for _ in 0..100 {
                if done() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            panic!("never happened: {what}");
        };
        wait("a diagnostic", &|| {
            events.lock().unwrap().iter().any(|(n, v)| {
                n == "lsp-diagnostics"
                    && v["path"] == path
                    && v["diagnostics"][0]["message"] == "stand-in"
            })
        });

        host.change(path, 2, "let x = 2;").unwrap();
        host.close(other.to_str().unwrap());
        assert_eq!(host.running(), 1, "one file is still open");
        host.close(path);
        assert_eq!(host.running(), 0);
        wait("the server leaving", &|| {
            events
                .lock()
                .unwrap()
                .iter()
                .any(|(n, _)| n == "lsp-stopped")
        });
        assert!(host.request(path, "textDocument/hover", json!({})).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Not a check: the host against a REAL server, run by hand.
    /// `CONDUIT_LSP_PROJECT=<folder with src/main.ts> cargo test --lib a_real_typescript_server -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn a_real_typescript_server() {
        let Ok(project) = std::env::var("CONDUIT_LSP_PROJECT") else {
            return;
        };
        let path = format!("{project}/src/main.ts");
        let text = std::fs::read_to_string(&path).unwrap();
        let host = Arc::new(LspHost::default());
        let events: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
        let seen = events.clone();
        host.set_sink(Arc::new(move |name, v| {
            seen.lock().unwrap().push((name.into(), v))
        }));
        let t = std::time::Instant::now();
        let status = host.open(&project, &path, "typescript", &text);
        eprintln!("open: {status:?} in {:?}", t.elapsed());
        assert_eq!(status.state, "running");
        let at = |line: u32, character: u32| json!({ "position": { "line": line, "character": character } });
        let hover = host
            .request(&path, "textDocument/hover", at(1, 20))
            .unwrap();
        eprintln!("hover: {hover}");
        let def = host
            .request(&path, "textDocument/definition", at(1, 20))
            .unwrap();
        eprintln!("definition: {def}");
        let mut complete = at(2, 4);
        complete["context"] = json!({ "triggerKind": 1 });
        let items = host
            .request(&path, "textDocument/completion", complete)
            .unwrap();
        let list = items
            .get("items")
            .unwrap_or(&items)
            .as_array()
            .map_or(0, Vec::len);
        eprintln!("completion: {list} items");
        let sig = host
            .request(&path, "textDocument/signatureHelp", at(2, 4))
            .unwrap();
        eprintln!("signature: {sig}");
        let diag = host.request(&path, "textDocument/diagnostic", json!({}));
        eprintln!("diagnostic: {diag:?}");
        std::thread::sleep(Duration::from_secs(3));
        for (n, v) in events.lock().unwrap().iter() {
            eprintln!("event {n}: {v}");
        }
        host.close(&path);
        std::thread::sleep(Duration::from_secs(1));
        assert_eq!(host.running(), 0);
    }

    #[test]
    fn a_server_that_exited_reads_as_gone_whichever_error_came_first() {
        assert!(server_is_gone("language server stopped"));
        assert!(server_is_gone(
            "language server is not reading: Broken pipe (os error 32)"
        ));
        assert!(!server_is_gone("timed out waiting for initialize"));
    }

    #[cfg(unix)]
    #[test]
    fn a_program_that_is_not_a_server_is_a_failure_not_a_hang() {
        let dir = std::env::temp_dir().join(format!("conduit-lsp-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        let file = dir.join("a.rs");
        std::fs::write(&file, "").unwrap();
        let host = Arc::new(LspHost::with_program(Some(PathBuf::from("/usr/bin/true"))));
        let t = std::time::Instant::now();
        let status = host.open(dir.to_str().unwrap(), file.to_str().unwrap(), "rust", "");
        assert_eq!(status.state, "missing", "{status:?}");
        assert!(t.elapsed() < Duration::from_secs(10));
        assert_eq!(host.running(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
