//! The MCP server agents call plugin TOOLS through (`conduit-plugins`).
//!
//! An approved full-access plugin registers tools at runtime from the app window
//! (`plugin_tools_set`). This server lists them to a session and forwards each call to the
//! MAIN window as the `plugin-tool-call` event; the window runs the plugin's handler and
//! answers through `plugin_tool_result`. Nothing here runs plugin code.
//!
//! The SIXTH in-app MCP server, beside fleet, root chat, machines, app control and docs,
//! sharing no `authorize()` with any of them. The address carries the session and a
//! key derived from it (`url_key`, scope `plugins`). A request carrying `Origin` is refused
//! FIRST, then the key, both before a byte of the body is read.
//!
//! Who may call is decided at CALL time: an unknown or private session, a tool nobody
//! registered and a tool whose plugin is not allowed to run now all get the SAME answer
//! (`NO_SUCH_TOOL`), so the answer says nothing about which it was.
//!
//! The handler takes a SINK (`Ctx`), not an `AppHandle`, so `tests/plugin_tools.rs` drives
//! the real handler over a real socket. Conduit never adds this server to `--allowedTools`:
//! the agent's own permission prompt for an MCP tool is one of the guards. Nothing here
//! logs a tool's arguments or its result.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::ops::RangeInclusive;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;
use tiny_http::{Header, Method, Request, Response, Server};

use crate::fleet_mcp::{error_envelope, result_envelope};

/// The name the server has in a session's MCP config, and so in its tool names
/// (`mcp__conduit-plugins__<wire name>`).
pub const SERVER_NAME: &str = "conduit-plugins";
/// Clear of the hook server (8423..=8443), docs (8444..=8454), the mobile bridge
/// (8455..=8474), fleet (8475..=8495), root chat (8496..=8516), machines (8517..=8537),
/// app control (8538..=8558) and the agents engine (8559..=8579). Inside
/// `local_ports::CONDUIT_RESERVED`.
pub const PORTS: RangeInclusive<u16> = 8580..=8600;
/// The `url_key` scope: a key made for this server is no other server's key.
pub const KEY_SCOPE: &str = "plugins";
pub const MAX_TOOLS_PER_PLUGIN: usize = 32;
/// A tool name matches `^[a-z][a-z0-9_]{0,47}$`.
pub const MAX_TOOL_NAME_CHARS: usize = 48;
pub const MAX_DESCRIPTION_BYTES: usize = 2 * 1024;
pub const MAX_SCHEMA_BYTES: usize = 16 * 1024;
pub const MAX_ARG_BYTES: usize = 256 * 1024;
pub const MAX_RESULT_BYTES: usize = 256 * 1024;
/// How long an agent's call waits for the window's answer. The window gives a handler
/// 110 s (`TOOL_TIMEOUT_MS` in `src/plugins/index.ts`), so its own timeout answers first.
pub const CALL_SECS: u64 = 120;
/// The event the main window receives for each call.
pub const EVENT: &str = "plugin-tool-call";

/// One answer for "you may not", "there is no such tool" and "its plugin is not running
/// now": a caller cannot tell them apart.
pub const NO_SUCH_TOOL: &str = "No such tool.";
pub const ARGS_TOO_LARGE: &str = "The arguments are too large.";
pub const TIMED_OUT: &str = "The plugin did not answer in time.";
pub const NOT_RUNNING: &str = "The plugin is not running.";
pub const TOO_MANY_CALLS: &str = "Too many calls are waiting.";
/// The model API refuses a tool name longer than this, and one such name in a session's
/// tool list breaks every turn of that session. Measured on the FULL name an agent sees.
pub const MAX_FULL_TOOL_NAME: usize = 64;
/// Calls waiting on an answer at once, per session and in all.
pub const MAX_CALLS_PER_SESSION: usize = 8;
pub const MAX_CALLS: usize = 64;
const TRUNCATED: &str = "\n[truncated]";
const MAX_BODY_BYTES: u64 = 1024 * 1024;

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

fn valid_tool_name(name: &str) -> bool {
    let b = name.as_bytes();
    !b.is_empty()
        && b.len() <= MAX_TOOL_NAME_CHARS
        && b[0].is_ascii_lowercase()
        && b.iter()
            .all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

/// A description's characters: no control character but newline and tab.
fn clean_description(d: &str) -> bool {
    !d.chars().any(|c| c.is_control() && c != '\n' && c != '\t')
}

/// The name, description and schema limits. Err is a message for the plugin.
pub fn valid_tool(t: &ToolSpec) -> Result<(), String> {
    if !valid_tool_name(&t.name) {
        return Err(format!(
            "a tool name must match ^[a-z][a-z0-9_]{{0,{}}}$",
            MAX_TOOL_NAME_CHARS - 1
        ));
    }
    let name = &t.name;
    if name.contains("__") {
        return Err(format!(
            "tool {name}: a tool name may not contain \"__\": it separates the plugin id from the tool name"
        ));
    }
    if t.description.trim().is_empty() {
        return Err(format!("tool {name}: the description is empty"));
    }
    if t.description.len() > MAX_DESCRIPTION_BYTES {
        return Err(format!(
            "tool {name}: the description is over {MAX_DESCRIPTION_BYTES} bytes"
        ));
    }
    if !clean_description(&t.description) {
        return Err(format!(
            "tool {name}: the description may not contain control characters other than newline and tab"
        ));
    }
    if t.input_schema.get("type").and_then(Value::as_str) != Some("object") {
        return Err(format!(
            "tool {name}: the input schema must be a JSON object with \"type\": \"object\""
        ));
    }
    let schema_len = serde_json::to_string(&t.input_schema)
        .map(|s| s.len())
        .unwrap_or(usize::MAX);
    if schema_len > MAX_SCHEMA_BYTES {
        return Err(format!(
            "tool {name}: the input schema is over {MAX_SCHEMA_BYTES} bytes"
        ));
    }
    Ok(())
}

/// PURE. `"<plugin id with . and - as _>__<tool>"`. Two ids that differ only in `.` vs
/// `-` give the same wire name; `Tools` lists and calls neither of such a pair.
pub fn wire_name(plugin_id: &str, tool: &str) -> String {
    format!("{}__{tool}", plugin_id.replace(['.', '-'], "_"))
}

/// PURE. The name an agent sees: `mcp__conduit-plugins__<wire name>`.
pub fn full_tool_name(plugin_id: &str, tool: &str) -> String {
    format!("mcp__{SERVER_NAME}__{}", wire_name(plugin_id, tool))
}

/// Err is the message for a tool whose full name is over `MAX_FULL_TOOL_NAME`.
fn full_name_fits(plugin_id: &str, tool: &str) -> Result<(), String> {
    let full = full_tool_name(plugin_id, tool);
    let n = full.chars().count();
    if n > MAX_FULL_TOOL_NAME {
        return Err(format!(
            "The tool name \"{tool}\" is too long for this plugin's id: agents see \"{full}\" ({n} characters, limit {MAX_FULL_TOOL_NAME})."
        ));
    }
    Ok(())
}

/// PURE. At most `MAX_RESULT_BYTES`, cut on a UTF-8 boundary, with `\n[truncated]` after.
pub fn truncate_result(mut text: String) -> String {
    if text.len() <= MAX_RESULT_BYTES {
        return text;
    }
    let mut cut = MAX_RESULT_BYTES;
    while !text.is_char_boundary(cut) {
        cut -= 1;
    }
    text.truncate(cut);
    text.push_str(TRUNCATED);
    text
}

type Outcome = Result<String, String>;

struct Pending {
    plugin: String,
    tool: String,
    tx: mpsc::Sender<Outcome>,
}

#[derive(Default)]
struct Inner {
    /// Plugin id -> its tools, in the order it gave them.
    by_plugin: BTreeMap<String, Vec<ToolSpec>>,
    /// Call id -> the plugin and tool it went to and where its answer goes.
    pending: HashMap<String, Pending>,
    /// Session id -> calls begun and not yet ended (`Tools::end`). Separate from
    /// `pending`: an answered call still counts until its handler lets go.
    waiting: HashMap<String, usize>,
    waiting_total: usize,
    /// Call id -> its session, for every call counted in `waiting`, so ending a call
    /// twice releases its place once.
    counted: HashMap<String, String>,
}

/// A call `begin` registered. End it with `Tools::end` (the handler's guard does).
pub struct Call {
    pub id: String,
    pub plugin: String,
    pub tool: String,
    pub rx: mpsc::Receiver<Outcome>,
}

/// Why `begin` registered nothing.
#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    /// No such tool, or its plugin is not allowed: `NO_SUCH_TOOL`.
    NoSuchTool,
    /// Over `MAX_CALLS_PER_SESSION` or `MAX_CALLS`: `TOO_MANY_CALLS`.
    TooMany,
}

impl Inner {
    /// Wire name -> (plugin, tool) for the allowed plugins. `None` marks a wire name two
    /// tools share: neither is listed or callable.
    fn index(&self, allowed: &[String]) -> BTreeMap<String, Option<(String, ToolSpec)>> {
        let mut out: BTreeMap<String, Option<(String, ToolSpec)>> = BTreeMap::new();
        for (plugin, tools) in &self.by_plugin {
            if !allowed.iter().any(|a| a == plugin) {
                continue;
            }
            for t in tools {
                // Second guard behind `set`: a name an agent could not use is never shown.
                if full_name_fits(plugin, &t.name).is_err() {
                    continue;
                }
                let wire = wire_name(plugin, &t.name);
                match out.get(&wire) {
                    Some(_) => {
                        out.insert(wire, None);
                    }
                    None => {
                        out.insert(wire, Some((plugin.clone(), t.clone())));
                    }
                }
            }
        }
        out
    }
}

/// Every plugin's registered tools, and the calls waiting on an answer.
#[derive(Default)]
pub struct Tools {
    inner: Mutex<Inner>,
}

impl Tools {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Replaces `plugin`'s list. Refuses the whole list when it is over the limit, holds
    /// an invalid tool, a tool whose full name is too long, or names one tool twice; the
    /// old list then stays. A waiting call to a tool the new list drops fails at once.
    pub fn set(&self, plugin: &str, tools: Vec<ToolSpec>) -> Result<(), String> {
        if tools.len() > MAX_TOOLS_PER_PLUGIN {
            return Err(format!(
                "a plugin may register at most {MAX_TOOLS_PER_PLUGIN} tools"
            ));
        }
        for (i, t) in tools.iter().enumerate() {
            valid_tool(t)?;
            full_name_fits(plugin, &t.name)?;
            if tools[..i].iter().any(|o| o.name == t.name) {
                return Err(format!("tool {} is named twice", t.name));
            }
        }
        let mut inner = self.lock();
        let kept: Vec<String> = tools.iter().map(|t| t.name.clone()).collect();
        if tools.is_empty() {
            inner.by_plugin.remove(plugin);
        } else {
            inner.by_plugin.insert(plugin.to_string(), tools);
        }
        fail_pending(&mut inner, |p| {
            p.plugin == plugin && !kept.contains(&p.tool)
        });
        Ok(())
    }

    /// Withdraws `plugin`'s tools and fails its waiting calls at once with `NO_SUCH_TOOL`.
    pub fn clear(&self, plugin: &str) {
        let mut inner = self.lock();
        inner.by_plugin.remove(plugin);
        fail_pending(&mut inner, |p| p.plugin == plugin);
    }

    /// Withdraws every plugin's tools and fails every waiting call at once with
    /// `NO_SUCH_TOOL`: the main window that registered them reloaded or closed.
    pub fn clear_all(&self) {
        let mut inner = self.lock();
        inner.by_plugin.clear();
        fail_pending(&mut inner, |_| true);
    }

    /// MCP tool objects for the plugins in `allowed`, by wire name.
    pub fn listed(&self, allowed: &[String]) -> Vec<Value> {
        self.lock()
            .index(allowed)
            .into_iter()
            .filter_map(|(wire, hit)| {
                let (plugin, t) = hit?;
                Some(json!({
                    "name": wire,
                    "description": format!("[{plugin}] {}", t.description),
                    "inputSchema": t.input_schema,
                }))
            })
            .collect()
    }

    /// Registers a pending call for `session`. Refused when there is no such tool, its
    /// plugin is not in `allowed`, or too many calls are waiting. Every `Ok` must be
    /// followed by `end(&call.id)`.
    pub fn begin(&self, wire: &str, allowed: &[String], session: &str) -> Result<Call, Refused> {
        let mut inner = self.lock();
        let (plugin, tool) = inner
            .index(allowed)
            .remove(wire)
            .flatten()
            .ok_or(Refused::NoSuchTool)?;
        let mine = inner.waiting.get(session).copied().unwrap_or(0);
        if mine >= MAX_CALLS_PER_SESSION || inner.waiting_total >= MAX_CALLS {
            return Err(Refused::TooMany);
        }
        *inner.waiting.entry(session.to_string()).or_insert(0) += 1;
        inner.waiting_total += 1;
        let id = uuid::Uuid::new_v4().to_string();
        inner.counted.insert(id.clone(), session.to_string());
        let (tx, rx) = mpsc::channel();
        inner.pending.insert(
            id.clone(),
            Pending {
                plugin: plugin.clone(),
                tool: tool.name.clone(),
                tx,
            },
        );
        Ok(Call {
            id,
            plugin,
            tool: tool.name,
            rx,
        })
    }

    /// The handler is done with a call: forget it if still waiting, and release its
    /// place in the caps.
    pub fn end(&self, call_id: &str) {
        let mut inner = self.lock();
        inner.pending.remove(call_id);
        let Some(session) = inner.counted.remove(call_id) else {
            return;
        };
        if let Some(n) = inner.waiting.get_mut(&session) {
            *n -= 1;
            if *n == 0 {
                inner.waiting.remove(&session);
            }
        }
        inner.waiting_total -= 1;
    }

    /// Delivers the answer. False when the call is unknown, already answered, timed out
    /// or was withdrawn.
    pub fn finish(&self, call_id: &str, outcome: Outcome) -> bool {
        let Some(p) = self.lock().pending.remove(call_id) else {
            return false;
        };
        let _ = p.tx.send(outcome);
        true
    }

    /// How many calls are waiting (tests and diagnostics).
    pub fn pending_count(&self) -> usize {
        self.lock().pending.len()
    }
}

/// Fails, with `NO_SUCH_TOOL`, every waiting call `which` picks.
fn fail_pending(inner: &mut Inner, which: impl Fn(&Pending) -> bool) {
    let ids: Vec<String> = inner
        .pending
        .iter()
        .filter(|(_, p)| which(p))
        .map(|(id, _)| id.clone())
        .collect();
    for id in ids {
        if let Some(p) = inner.pending.remove(&id) {
            let _ = p.tx.send(Err(NO_SUCH_TOOL.to_string()));
        }
    }
}

/// Ends a call however its wait ends (answer, timeout, error, panic): the pending entry
/// goes and its place in the caps is released.
struct CallGuard<'a> {
    tools: &'a Tools,
    call_id: String,
}

impl Drop for CallGuard<'_> {
    fn drop(&mut self) {
        self.tools.end(&self.call_id);
    }
}

/// The handler's view of the app. A sink, not an `AppHandle`, so tests can drive it.
pub struct Ctx {
    pub tools: Arc<Tools>,
    /// The ids of the plugins that pass `may_run` now.
    pub allowed: Arc<dyn Fn() -> Vec<String> + Send + Sync>,
    /// False for an unknown or private session.
    pub is_caller: Arc<dyn Fn(&str) -> bool + Send + Sync>,
    /// Sends one call to the main window. False when there is no window to send it to.
    pub emit: Arc<dyn Fn(Value) -> bool + Send + Sync>,
    /// How long a call waits for its answer: `CALL_SECS` in the app.
    pub call_timeout: Duration,
}

static PORT: AtomicU16 = AtomicU16::new(0);

/// 0 until the server is up (or when no port in the range was free).
pub fn port() -> u16 {
    PORT.load(Ordering::SeqCst)
}

/// One session's `--mcp-config` block. `None` while the server is not up.
pub fn mcp_config_json(session_id: &str) -> Option<String> {
    let port = port();
    (port != 0).then(|| config_json(port, session_id))
}

/// The block for a server on `port`. Public for the integration test.
pub fn config_json(port: u16, session_id: &str) -> String {
    let key = crate::url_key::key(KEY_SCOPE, session_id);
    json!({ "mcpServers": { SERVER_NAME: {
        "type": "http",
        "url": format!("http://127.0.0.1:{port}/mcp?session={session_id}&key={key}"),
    }}})
    .to_string()
}

/// Binds the first free port in `PORTS` and serves on it.
pub fn start(ctx: Ctx) {
    let ctx = Arc::new(ctx);
    thread::spawn(move || {
        let Some((server, candidate)) = PORTS
            .clone()
            .find_map(|p| Server::http(("127.0.0.1", p)).ok().map(|s| (s, p)))
        else {
            crate::diag::error("plugin-tools", "no free plugin tools port in 8580..=8600");
            return;
        };
        PORT.store(candidate, Ordering::SeqCst);
        serve(server, ctx);
    });
}

/// The accept loop. It only routes: every request, body and all, is read on its own
/// thread, because a call blocks for up to `CALL_SECS`.
pub fn serve(server: Server, ctx: Arc<Ctx>) {
    for request in server.incoming_requests() {
        let ctx = ctx.clone();
        thread::spawn(move || handle_request(request, &ctx));
    }
}

fn query_param(url: &str, key: &str) -> Option<String> {
    let query = url.split_once('?')?.1;
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        (k == key).then(|| v.to_string())
    })
}

fn json_response(body: String) -> Response<std::io::Cursor<Vec<u8>>> {
    let header: Header = "Content-Type: application/json".parse().unwrap();
    Response::from_string(body).with_header(header)
}

fn handle_request(mut request: Request, ctx: &Ctx) {
    let has_origin = request
        .headers()
        .iter()
        .any(|h| h.field.as_str().as_str().eq_ignore_ascii_case("origin"));
    if request.method() != &Method::Post && !has_origin {
        let allow: Header = "Allow: POST".parse().unwrap();
        let _ = request.respond(
            Response::from_string("")
                .with_status_code(405u16)
                .with_header(allow),
        );
        return;
    }
    let url = request.url().to_string();
    let session = query_param(&url, "session").unwrap_or_default();
    // Origin first, then the key, before a byte of the body is read.
    if let Err(code) = crate::url_key::admit(
        has_origin,
        KEY_SCOPE,
        &session,
        query_param(&url, "key").as_deref(),
    ) {
        let _ = request.respond(Response::from_string("").with_status_code(code));
        return;
    }

    let mut body = String::new();
    let _ = request
        .as_reader()
        .take(MAX_BODY_BYTES)
        .read_to_string(&mut body);
    let msg: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");

    if method.starts_with("notifications/") {
        let _ = request.respond(Response::from_string("").with_status_code(202u16));
        return;
    }

    let reply = match method {
        "initialize" => {
            let ver = msg
                .get("params")
                .and_then(|p| p.get("protocolVersion"))
                .and_then(Value::as_str)
                .unwrap_or("2024-11-05");
            result_envelope(
                id,
                json!({
                    "protocolVersion": ver,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": SERVER_NAME, "version": env!("CARGO_PKG_VERSION") },
                }),
            )
        }
        "tools/list" => {
            let tools = if (ctx.is_caller)(&session) {
                ctx.tools.listed(&(ctx.allowed)())
            } else {
                Vec::new()
            };
            result_envelope(id, json!({ "tools": tools }))
        }
        "tools/call" => {
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            let (text, is_error) = match call(ctx, &session, name, args) {
                Ok(t) => (t, false),
                Err(e) => (e, true),
            };
            result_envelope(
                id,
                json!({ "content": [{ "type": "text", "text": text }], "isError": is_error }),
            )
        }
        "" => error_envelope(id, -32600, "invalid request"),
        other => error_envelope(id, -32601, &format!("method not found: {other}")),
    };
    let _ = request.respond(json_response(reply));
}

/// One call: decided at call time, forwarded to the window, waited for.
fn call(ctx: &Ctx, session: &str, wire: &str, args: Value) -> Result<String, String> {
    if !(ctx.is_caller)(session) {
        return Err(NO_SUCH_TOOL.into());
    }
    let allowed = (ctx.allowed)();
    let Call {
        id: call_id,
        plugin,
        tool,
        rx,
    } = ctx
        .tools
        .begin(wire, &allowed, session)
        .map_err(|r| match r {
            Refused::NoSuchTool => NO_SUCH_TOOL.to_string(),
            Refused::TooMany => TOO_MANY_CALLS.to_string(),
        })?;
    let _guard = CallGuard {
        tools: &ctx.tools,
        call_id: call_id.clone(),
    };
    let size = serde_json::to_string(&args)
        .map(|s| s.len())
        .unwrap_or(usize::MAX);
    if size > MAX_ARG_BYTES {
        return Err(ARGS_TOO_LARGE.into());
    }
    let sent = (ctx.emit)(json!({
        "callId": call_id,
        "plugin": plugin,
        "tool": tool,
        "args": args,
        "session": session,
    }));
    if !sent {
        return Err(NOT_RUNNING.into());
    }
    match rx.recv_timeout(ctx.call_timeout) {
        Ok(Ok(text)) => Ok(truncate_result(text)),
        Ok(Err(text)) => Err(truncate_result(text)),
        Err(mpsc::RecvTimeoutError::Timeout) => Err(TIMED_OUT.into()),
        // Withdrawn without an answer (`clear` answers first, so this is a safety net).
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(NO_SUCH_TOOL.into()),
    }
}

// ---- Tauri commands (Task 4's frontend sends these) ----

/// A running, approved plugin replaces its list of tools.
#[tauri::command(async)]
pub fn plugin_tools_set(
    id: String,
    tools: Vec<ToolSpec>,
    store: tauri::State<'_, Arc<crate::store::Store>>,
    registry: tauri::State<'_, Arc<Tools>>,
) -> Result<(), String> {
    crate::plugin_native::gate(&id, &store)?;
    registry.set(&id, tools)
}

/// Not gated: a plugin that was just stopped must still be able to withdraw its tools.
#[tauri::command(async)]
pub fn plugin_tools_clear(
    id: String,
    registry: tauri::State<'_, Arc<Tools>>,
) -> Result<(), String> {
    if !crate::plugins::is_valid_id(&id) {
        return Err("invalid plugin id".into());
    }
    registry.clear(&id);
    Ok(())
}

/// Not gated: the main window calls it once as its plugins boot, before any starts, so
/// tools a previous page of that window registered (a reload) are not listed or called.
#[tauri::command(async)]
pub fn plugin_tools_reset(registry: tauri::State<'_, Arc<Tools>>) {
    registry.clear_all();
}

/// The window's answer to one `plugin-tool-call`. False when the call is no longer waiting.
#[tauri::command(async)]
pub fn plugin_tool_result(
    call_id: String,
    ok: bool,
    text: String,
    registry: tauri::State<'_, Arc<Tools>>,
) -> bool {
    registry.finish(&call_id, if ok { Ok(text) } else { Err(text) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(name: &str) -> ToolSpec {
        ToolSpec {
            name: name.into(),
            description: format!("does {name}"),
            input_schema: json!({ "type": "object", "properties": {} }),
        }
    }

    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    fn names(listed: &[Value]) -> Vec<String> {
        listed
            .iter()
            .map(|t| t["name"].as_str().unwrap().to_string())
            .collect()
    }

    #[test]
    fn a_tool_name_has_a_grammar_and_a_length() {
        assert!(valid_tool(&spec("say_hi")).is_ok());
        assert!(valid_tool(&spec("a")).is_ok());
        assert!(valid_tool(&spec(&format!("a{}", "b".repeat(47)))).is_ok());
        assert!(valid_tool(&spec(&format!("a{}", "b".repeat(48)))).is_err());
        for bad in ["", "Say", "1st", "_x", "say-hi", "say.hi", "say hi", "é"] {
            assert!(valid_tool(&spec(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_description_is_present_and_at_most_two_kib() {
        let mut t = spec("x");
        t.description = "d".repeat(MAX_DESCRIPTION_BYTES);
        assert!(valid_tool(&t).is_ok());
        t.description.push('d');
        assert!(valid_tool(&t).is_err());
        t.description = "  ".into();
        assert!(valid_tool(&t).is_err());
    }

    #[test]
    fn a_schema_is_an_object_schema_of_at_most_sixteen_kib() {
        let mut t = spec("x");
        t.input_schema = json!("string");
        assert!(valid_tool(&t).is_err());
        t.input_schema = json!({ "properties": {} });
        assert!(valid_tool(&t).is_err());
        // `{"type":"object","x":"<pad>"}` is 26 bytes of frame around the pad.
        let fits = MAX_SCHEMA_BYTES - r#"{"type":"object","x":""}"#.len();
        t.input_schema = json!({ "type": "object", "x": "p".repeat(fits) });
        assert_eq!(
            serde_json::to_string(&t.input_schema).unwrap().len(),
            MAX_SCHEMA_BYTES
        );
        assert!(valid_tool(&t).is_ok());
        t.input_schema = json!({ "type": "object", "x": "p".repeat(fits + 1) });
        assert!(valid_tool(&t).is_err());
    }

    #[test]
    fn the_wire_name_flattens_the_id() {
        assert_eq!(wire_name("my.plug-in", "say_hi"), "my_plug_in__say_hi");
    }

    #[test]
    fn set_replaces_and_refuses_a_bad_list_whole() {
        let tools = Tools::new();
        tools.set("p", vec![spec("a"), spec("b")]).unwrap();
        tools.set("p", vec![spec("c")]).unwrap();
        assert_eq!(names(&tools.listed(&ids(&["p"]))), vec!["p__c"]);
        // Too many, an invalid one, a duplicate: refused, the old list stays.
        let many: Vec<ToolSpec> = (0..=MAX_TOOLS_PER_PLUGIN)
            .map(|i| spec(&format!("t{i}")))
            .collect();
        assert!(tools.set("p", many).is_err());
        assert!(tools.set("p", vec![spec("ok"), spec("Bad")]).is_err());
        assert!(tools.set("p", vec![spec("d"), spec("d")]).is_err());
        assert_eq!(names(&tools.listed(&ids(&["p"]))), vec!["p__c"]);
        let exactly: Vec<ToolSpec> = (0..MAX_TOOLS_PER_PLUGIN)
            .map(|i| spec(&format!("t{i}")))
            .collect();
        assert!(tools.set("p", exactly).is_ok());
    }

    #[test]
    fn listed_shows_only_allowed_plugins_with_their_label() {
        let tools = Tools::new();
        tools.set("a", vec![spec("x")]).unwrap();
        tools.set("b", vec![spec("y")]).unwrap();
        let listed = tools.listed(&ids(&["a"]));
        assert_eq!(names(&listed), vec!["a__x"]);
        assert_eq!(listed[0]["description"], "[a] does x");
        assert_eq!(listed[0]["inputSchema"]["type"], "object");
        assert!(tools.listed(&[]).is_empty());
    }

    #[test]
    fn two_ids_that_flatten_alike_offer_neither_tool() {
        let tools = Tools::new();
        tools.set("a.b", vec![spec("x"), spec("only_dot")]).unwrap();
        tools.set("a-b", vec![spec("x")]).unwrap();
        let both = ids(&["a.b", "a-b"]);
        assert_eq!(names(&tools.listed(&both)), vec!["a_b__only_dot"]);
        assert!(tools.begin("a_b__x", &both, "s").is_err());
        // With only one of the pair allowed, there is no collision.
        assert!(tools.begin("a_b__x", &ids(&["a-b"]), "s").is_ok());
    }

    #[test]
    fn begin_and_finish_deliver_once() {
        let tools = Tools::new();
        tools.set("p", vec![spec("x")]).unwrap();
        assert_eq!(
            tools.begin("p__x", &ids(&["q"]), "s").err(),
            Some(Refused::NoSuchTool),
            "not allowed"
        );
        assert_eq!(
            tools.begin("p__nope", &ids(&["p"]), "s").err(),
            Some(Refused::NoSuchTool),
            "unknown"
        );
        let call = tools.begin("p__x", &ids(&["p"]), "s").unwrap();
        assert_eq!((call.plugin.as_str(), call.tool.as_str()), ("p", "x"));
        assert!(tools.finish(&call.id, Ok("hi".into())));
        assert_eq!(call.rx.recv().unwrap(), Ok("hi".to_string()));
        assert!(!tools.finish(&call.id, Ok("again".into())));
        assert!(!tools.finish("nobody", Ok("x".into())));
        assert_eq!(tools.pending_count(), 0);
        tools.end(&call.id);
        assert_eq!(tools.lock().waiting_total, 0);
        // A second end releases nothing more (no underflow, no other call's place).
        let other = tools.begin("p__x", &ids(&["p"]), "s").unwrap();
        tools.end(&call.id);
        assert_eq!(tools.lock().waiting_total, 1);
        tools.end(&other.id);
        assert_eq!(tools.lock().waiting_total, 0);
    }

    #[test]
    fn clear_withdraws_the_tools_and_fails_waiting_calls_at_once() {
        let tools = Tools::new();
        tools.set("p", vec![spec("x")]).unwrap();
        tools.set("q", vec![spec("y")]).unwrap();
        let allowed = ids(&["p", "q"]);
        let p = tools.begin("p__x", &allowed, "s").unwrap();
        let q = tools.begin("q__y", &allowed, "s").unwrap();
        tools.clear("p");
        assert_eq!(p.rx.try_recv().unwrap(), Err(NO_SUCH_TOOL.to_string()));
        assert!(!tools.finish(&p.id, Ok("late".into())));
        assert_eq!(names(&tools.listed(&allowed)), vec!["q__y"]);
        assert!(
            tools.finish(&q.id, Ok("fine".into())),
            "another plugin's call survives"
        );
    }

    #[test]
    fn clear_all_withdraws_every_tool_and_fails_every_waiting_call() {
        let tools = Tools::new();
        tools.set("p", vec![spec("x")]).unwrap();
        tools.set("q", vec![spec("y")]).unwrap();
        let allowed = ids(&["p", "q"]);
        let p = tools.begin("p__x", &allowed, "s").unwrap();
        let q = tools.begin("q__y", &allowed, "t").unwrap();
        tools.clear_all();
        assert_eq!(p.rx.try_recv().unwrap(), Err(NO_SUCH_TOOL.to_string()));
        assert_eq!(q.rx.try_recv().unwrap(), Err(NO_SUCH_TOOL.to_string()));
        assert!(!tools.finish(&p.id, Ok("late".into())));
        assert!(!tools.finish(&q.id, Ok("late".into())));
        assert!(tools.listed(&allowed).is_empty());
        assert_eq!(tools.pending_count(), 0);
        assert_eq!(
            tools.begin("p__x", &allowed, "s").err(),
            Some(Refused::NoSuchTool)
        );
        // The handlers' guards still release their places.
        tools.end(&p.id);
        tools.end(&q.id);
        assert_eq!(tools.lock().waiting_total, 0);
    }

    #[test]
    fn a_new_list_fails_waiting_calls_to_the_tools_it_drops() {
        let tools = Tools::new();
        tools.set("p", vec![spec("x"), spec("y")]).unwrap();
        let allowed = ids(&["p"]);
        let x = tools.begin("p__x", &allowed, "s").unwrap();
        let y = tools.begin("p__y", &allowed, "s").unwrap();
        tools.set("p", vec![spec("y")]).unwrap();
        assert_eq!(x.rx.try_recv().unwrap(), Err(NO_SUCH_TOOL.to_string()));
        assert!(!tools.finish(&x.id, Ok("late".into())));
        assert!(y.rx.try_recv().is_err(), "a kept tool's call still waits");
        assert!(tools.finish(&y.id, Ok("fine".into())));
    }

    #[test]
    fn a_tool_name_may_not_hold_the_separator() {
        assert!(valid_tool(&spec("say_hi")).is_ok());
        let err = valid_tool(&spec("say__hi")).unwrap_err();
        assert!(err.contains("__") && err.contains("separates"), "{err}");
    }

    #[test]
    fn a_description_holds_no_control_character_but_newline_and_tab() {
        let mut t = spec("x");
        t.description = "line one\n\tline two".into();
        assert!(valid_tool(&t).is_ok());
        for bad in [
            "bell\u{7}",
            "esc\u{1b}[31m",
            "cr\r",
            "nul\0",
            "del\u{7f}",
            "c1\u{85}",
        ] {
            t.description = bad.into();
            assert!(valid_tool(&t).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_full_name_an_agent_sees_is_at_most_sixty_four_characters() {
        assert_eq!(
            full_tool_name("my.plug-in", "say_hi"),
            "mcp__conduit-plugins__my_plug_in__say_hi"
        );
        // "mcp__conduit-plugins__" is 22, "p__" is 3: a 39-character tool name fits exactly.
        let fits = format!("t{}", "a".repeat(38));
        let over = format!("t{}", "a".repeat(39));
        assert_eq!(full_tool_name("p", &fits).len(), MAX_FULL_TOOL_NAME);
        let tools = Tools::new();
        tools.set("p", vec![spec(&fits)]).unwrap();
        let err = tools.set("p", vec![spec(&over)]).unwrap_err();
        assert_eq!(
            err,
            format!(
                "The tool name \"{over}\" is too long for this plugin's id: agents see \"{}\" (65 characters, limit 64).",
                full_tool_name("p", &over)
            )
        );
        assert_eq!(
            names(&tools.listed(&ids(&["p"]))),
            vec![format!("p__{fits}")]
        );
    }

    #[test]
    fn a_name_too_long_is_never_listed_or_called_even_if_registered() {
        let tools = Tools::new();
        let over = format!("t{}", "a".repeat(39));
        // Bypass `set`'s check, as a future code path might.
        tools
            .lock()
            .by_plugin
            .insert("p".into(), vec![spec(&over), spec("ok")]);
        let allowed = ids(&["p"]);
        assert_eq!(names(&tools.listed(&allowed)), vec!["p__ok"]);
        assert_eq!(
            tools.begin(&format!("p__{over}"), &allowed, "s").err(),
            Some(Refused::NoSuchTool)
        );
    }

    #[test]
    fn waiting_calls_are_capped_per_session_and_in_all() {
        let tools = Tools::new();
        tools.set("p", vec![spec("x")]).unwrap();
        let allowed = ids(&["p"]);
        let mut held: Vec<Call> = (0..MAX_CALLS_PER_SESSION)
            .map(|_| tools.begin("p__x", &allowed, "s1").unwrap())
            .collect();
        assert_eq!(
            tools.begin("p__x", &allowed, "s1").err(),
            Some(Refused::TooMany)
        );
        // Another session is not held up by s1's.
        let other = tools.begin("p__x", &allowed, "s2").unwrap();
        tools.end(&other.id);
        // Answered is not enough: the place is released when the handler ends the call.
        let done = held.pop().unwrap();
        assert!(tools.finish(&done.id, Ok("hi".into())));
        assert!(tools.begin("p__x", &allowed, "s1").is_err());
        tools.end(&done.id);
        held.push(tools.begin("p__x", &allowed, "s1").unwrap());
        for c in held.drain(..) {
            tools.end(&c.id);
        }

        // The overall cap, across sessions that are each under theirs.
        let mut all = Vec::new();
        for i in 0..MAX_CALLS {
            let s = format!("s{}", i % (MAX_CALLS / MAX_CALLS_PER_SESSION + 1));
            all.push((tools.begin("p__x", &allowed, &s).unwrap(), s));
        }
        assert_eq!(
            tools.begin("p__x", &allowed, "fresh").err(),
            Some(Refused::TooMany)
        );
        let (c, _) = all.pop().unwrap();
        tools.end(&c.id);
        assert!(tools.begin("p__x", &allowed, "fresh").is_ok());
    }

    #[test]
    fn truncation_cuts_on_a_character_boundary() {
        let short = "hello".to_string();
        assert_eq!(truncate_result(short.clone()), short);
        let exact = "a".repeat(MAX_RESULT_BYTES);
        assert_eq!(truncate_result(exact.clone()), exact);
        // A 3-byte character straddles the limit: it is dropped whole.
        let s = format!("{}€tail", "a".repeat(MAX_RESULT_BYTES - 1));
        let t = truncate_result(s);
        assert_eq!(
            t,
            format!("{}\n[truncated]", "a".repeat(MAX_RESULT_BYTES - 1))
        );
    }

    #[test]
    fn the_config_carries_the_session_and_its_key() {
        let v: Value = serde_json::from_str(&config_json(8580, "abc")).unwrap();
        let url = v["mcpServers"][SERVER_NAME]["url"].as_str().unwrap();
        let key = crate::url_key::key(KEY_SCOPE, "abc");
        assert_eq!(
            url,
            format!("http://127.0.0.1:8580/mcp?session=abc&key={key}")
        );
        assert_ne!(
            key,
            crate::url_key::key("app", "abc"),
            "not app control's key"
        );
    }

    #[test]
    fn the_ports_are_reserved_and_clear_of_the_other_servers() {
        let reserved = crate::local_ports::CONDUIT_RESERVED;
        assert!(reserved.contains(PORTS.start()) && reserved.contains(PORTS.end()));
        // The hook server (hooks.rs), fleet (fleet_mcp.rs) and root chat (root_mcp.rs)
        // bind from literal ranges inside their `start` loops, with no constant to name:
        // those literals are copied here and must follow them.
        for other in [
            8423..=8443, // hook server
            crate::docs_mcp::PORTS,
            crate::bridge::BRIDGE_PORTS,
            8475..=8495, // fleet
            8496..=8516, // root chat
            crate::machines_mcp::PORTS,
            crate::app_mcp::PORTS,
            crate::agents_host::PORTS,
        ] {
            assert!(PORTS.end() < other.start() || PORTS.start() > other.end());
        }
    }
}
