//! End-to-end for the plugin-tools server: the REAL handler (`plugin_mcp::serve`) on a
//! REAL socket, driven by raw HTTP. The only thing missing is the app around it: the
//! window is a sink that records each call and answers (or does not) like the frontend.
//!
//! Hermetic: the key secret lives in a temp data directory (HOME and the data-dir name
//! point there before anything reads them), removed once the secret is loaded.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::{Arc, Mutex, Once};
use std::time::Duration;

use conduit_tauri_lib::plugin_mcp::{self, Ctx, ToolSpec, Tools};
use serde_json::{json, Value};

/// One test at a time, as `cli_jobs.rs`: each test runs a server in this process.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

fn hermetic_secret() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let home =
            std::env::temp_dir().join(format!("conduit-plugin-tools-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&home).unwrap();
        std::env::set_var("HOME", &home);
        std::env::set_var("XDG_DATA_HOME", home.join("data"));
        std::env::set_var("CONDUIT_DATA_DIR_NAME", "ConduitTauri-plugin-tools-test");
        // Loads (and so writes) the secret now; it is kept in memory for the run.
        let _ = plugin_mcp::config_json(1, "warm-up");
        let _ = std::fs::remove_dir_all(&home);
    });
}

type Calls = Arc<Mutex<Vec<Value>>>;

/// How the stand-in window answers a call.
#[derive(Clone, Copy)]
enum Window {
    SaysHi,
    Fails,
    Silent,
    Missing,
}

struct Fixture {
    _serial: std::sync::MutexGuard<'static, ()>,
    port: u16,
    tools: Arc<Tools>,
    calls: Calls,
}

const CALLER: &str = "s-caller";
const PRIVATE: &str = "s-private";

fn fixture(window: Window) -> Fixture {
    let serial = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    hermetic_secret();
    let tools = Arc::new(Tools::new());
    tools.set("good.one", vec![spec("say_hi")]).unwrap();
    tools.set("not-allowed", vec![spec("secret")]).unwrap();
    let calls: Calls = Arc::new(Mutex::new(Vec::new()));
    let recorded = calls.clone();
    let answering = tools.clone();
    let ctx = Ctx {
        tools: tools.clone(),
        allowed: Arc::new(|| vec!["good.one".to_string()]),
        is_caller: Arc::new(|s| s == CALLER),
        emit: Arc::new(move |payload: Value| {
            recorded.lock().unwrap().push(payload.clone());
            let call = payload["callId"].as_str().unwrap().to_string();
            match window {
                Window::SaysHi => {
                    answering.finish(&call, Ok("hi".into()));
                }
                Window::Fails => {
                    answering.finish(&call, Err("it broke".into()));
                }
                Window::Silent => {}
                Window::Missing => return false,
            }
            true
        }),
        call_timeout: Duration::from_millis(300),
    };
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let port = server.server_addr().to_ip().unwrap().port();
    std::thread::spawn(move || plugin_mcp::serve(server, Arc::new(ctx)));
    Fixture {
        _serial: serial,
        port,
        tools,
        calls,
    }
}

fn spec(name: &str) -> ToolSpec {
    ToolSpec {
        name: name.into(),
        description: format!("does {name}"),
        input_schema: json!({ "type": "object", "properties": { "who": { "type": "string" } } }),
    }
}

fn path_for(session: &str) -> String {
    let block: Value = serde_json::from_str(&plugin_mcp::config_json(1, session)).unwrap();
    let url = block["mcpServers"][plugin_mcp::SERVER_NAME]["url"]
        .as_str()
        .unwrap()
        .to_string();
    url.split_once("127.0.0.1:1").unwrap().1.to_string()
}

/// Sends raw bytes, returns (status, body).
fn raw(port: u16, request: &[u8]) -> (u16, String) {
    let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    s.write_all(request).unwrap();
    let mut out = Vec::new();
    // Read until the server closes or the response is complete.
    let mut buf = [0u8; 4096];
    loop {
        match s.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                out.extend_from_slice(&buf[..n]);
                if complete(&out) {
                    break;
                }
            }
            Err(e) => panic!("no answer: {e} (got {:?})", String::from_utf8_lossy(&out)),
        }
    }
    let text = String::from_utf8_lossy(&out).to_string();
    let status = text[9..12].parse().unwrap();
    let body = text
        .split_once("\r\n\r\n")
        .map(|x| x.1)
        .unwrap_or("")
        .to_string();
    (status, body)
}

fn complete(out: &[u8]) -> bool {
    let text = String::from_utf8_lossy(out);
    let Some((head, body)) = text.split_once("\r\n\r\n") else {
        return false;
    };
    let len = head
        .lines()
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.eq_ignore_ascii_case("content-length")
                .then(|| v.trim().parse::<usize>().ok())?
        })
        .unwrap_or(0);
    body.len() >= len
}

fn post(port: u16, path: &str, body: &Value) -> (u16, String) {
    let body = body.to_string();
    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    raw(port, req.as_bytes())
}

fn list(port: u16, session: &str) -> Vec<String> {
    let (status, body) = post(
        port,
        &path_for(session),
        &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
    );
    assert_eq!(status, 200);
    let v: Value = serde_json::from_str(&body).unwrap();
    v["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap().to_string())
        .collect()
}

fn call_body(port: u16, session: &str, tool: &str, args: Value) -> String {
    let (status, body) = post(
        port,
        &path_for(session),
        &json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call",
                 "params": { "name": tool, "arguments": args } }),
    );
    assert_eq!(status, 200);
    body
}

fn call(port: u16, session: &str, tool: &str, args: Value) -> (String, bool) {
    let v: Value = serde_json::from_str(&call_body(port, session, tool, args)).unwrap();
    (
        v["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string(),
        v["result"]["isError"].as_bool().unwrap(),
    )
}

/// Headers promise a body that never comes: an answer proves the body was not read.
fn unsent_body(path: &str, extra: &str) -> String {
    format!("POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{extra}Content-Length: 5000\r\n\r\n")
}

#[test]
fn a_missing_key_and_an_origin_are_refused_before_the_body_is_read() {
    let f = fixture(Window::SaysHi);
    let good = path_for(CALLER);
    let no_key = good.split("&key=").next().unwrap().to_string();
    assert_eq!(raw(f.port, unsent_body(&no_key, "").as_bytes()).0, 401);
    let wrong_scope = format!("{no_key}&key={}", "0".repeat(64));
    assert_eq!(raw(f.port, unsent_body(&wrong_scope, "").as_bytes()).0, 401);
    // The right key, but from a web page: refused first.
    assert_eq!(
        raw(
            f.port,
            unsent_body(&good, "Origin: http://evil.example\r\n").as_bytes()
        )
        .0,
        403
    );
    assert!(f.calls.lock().unwrap().is_empty());
}

#[test]
fn a_get_is_not_allowed() {
    let f = fixture(Window::SaysHi);
    let req = format!(
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
        path_for(CALLER)
    );
    assert_eq!(raw(f.port, req.as_bytes()).0, 405);
}

#[test]
fn the_list_shows_only_allowed_plugins_tools_and_nothing_to_a_non_caller() {
    let f = fixture(Window::SaysHi);
    assert_eq!(list(f.port, CALLER), vec!["good_one__say_hi"]);
    assert!(list(f.port, PRIVATE).is_empty());
}

#[test]
fn a_call_reaches_the_window_and_returns_its_answer() {
    let f = fixture(Window::SaysHi);
    let (text, is_error) = call(f.port, CALLER, "good_one__say_hi", json!({ "who": "you" }));
    assert_eq!((text.as_str(), is_error), ("hi", false));
    let calls = f.calls.lock().unwrap();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0]["plugin"], "good.one");
    assert_eq!(calls[0]["tool"], "say_hi");
    assert_eq!(calls[0]["session"], CALLER);
    assert_eq!(calls[0]["args"], json!({ "who": "you" }));
    assert!(calls[0]["callId"].as_str().is_some_and(|c| !c.is_empty()));
    assert_eq!(f.tools.pending_count(), 0);
}

#[test]
fn a_plugins_error_is_an_error_result_with_its_text() {
    let f = fixture(Window::Fails);
    assert_eq!(
        call(f.port, CALLER, "good_one__say_hi", json!({})),
        ("it broke".to_string(), true)
    );
}

#[test]
fn a_call_nobody_answers_times_out_and_leaves_nothing_pending() {
    let f = fixture(Window::Silent);
    assert_eq!(
        call(f.port, CALLER, "good_one__say_hi", json!({})),
        (plugin_mcp::TIMED_OUT.to_string(), true)
    );
    assert_eq!(f.tools.pending_count(), 0);
}

#[test]
fn with_no_window_a_call_fails_at_once() {
    let f = fixture(Window::Missing);
    assert_eq!(
        call(f.port, CALLER, "good_one__say_hi", json!({})),
        (plugin_mcp::NOT_RUNNING.to_string(), true)
    );
    assert_eq!(f.tools.pending_count(), 0);
}

#[test]
fn a_cleared_plugin_fails_its_waiting_call_at_once() {
    let f = fixture(Window::Silent);
    let tools = f.tools.clone();
    let clearer = std::thread::spawn(move || {
        for _ in 0..200 {
            if tools.pending_count() > 0 {
                tools.clear("good.one");
                return true;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        false
    });
    let (text, is_error) = call(f.port, CALLER, "good_one__say_hi", json!({}));
    assert!(clearer.join().unwrap(), "the call never became pending");
    assert_eq!((text.as_str(), is_error), (plugin_mcp::NO_SUCH_TOOL, true));
}

#[test]
fn a_non_caller_an_unknown_tool_and_a_not_allowed_tool_get_the_same_bytes() {
    let f = fixture(Window::SaysHi);
    let non_caller = call_body(f.port, PRIVATE, "good_one__say_hi", json!({}));
    let unknown = call_body(f.port, CALLER, "good_one__nope", json!({}));
    let not_allowed = call_body(f.port, CALLER, "not_allowed__secret", json!({}));
    assert_eq!(non_caller, unknown);
    assert_eq!(unknown, not_allowed);
    let v: Value = serde_json::from_str(&unknown).unwrap();
    assert_eq!(v["result"]["content"][0]["text"], plugin_mcp::NO_SUCH_TOOL);
    assert_eq!(v["result"]["isError"], true);
    assert!(
        f.calls.lock().unwrap().is_empty(),
        "nothing reached the window"
    );
}

#[test]
fn oversize_arguments_are_refused_before_the_window_sees_them() {
    let f = fixture(Window::SaysHi);
    let big = json!({ "who": "x".repeat(plugin_mcp::MAX_ARG_BYTES) });
    assert_eq!(
        call(f.port, CALLER, "good_one__say_hi", big),
        (plugin_mcp::ARGS_TOO_LARGE.to_string(), true)
    );
    assert!(f.calls.lock().unwrap().is_empty());
    assert_eq!(f.tools.pending_count(), 0);
}

#[test]
fn initialize_names_the_server() {
    let f = fixture(Window::SaysHi);
    let (status, body) = post(
        f.port,
        &path_for(CALLER),
        &json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize",
                 "params": { "protocolVersion": "2025-06-18" } }),
    );
    assert_eq!(status, 200);
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["result"]["serverInfo"]["name"], plugin_mcp::SERVER_NAME);
    assert_eq!(v["result"]["protocolVersion"], "2025-06-18");
}
