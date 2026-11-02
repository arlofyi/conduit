//! Integration: a REAL tungstenite client against the REAL per-session IDE server
//! over a REAL socket — auth header, `mcp` subprotocol echo, MCP handshake, and the
//! deferred openDiff answered from another thread, exactly the claude 2.1.267 flow
//! the 2026-09-23 spec pins.

use std::sync::Arc;

use conduit_tauri_lib::ide_host::{IdeEvents, IdeHost};

#[derive(Default)]
struct RecEvents(std::sync::Mutex<Vec<(String, String, serde_json::Value)>>);
impl IdeEvents for RecEvents {
    fn open_diff(&self, session_id: &str, diff_id: &str, args: &serde_json::Value) {
        self.0
            .lock()
            .unwrap()
            .push((session_id.into(), diff_id.into(), args.clone()));
    }
    fn open_file(&self, _session_id: &str, _path: &str, _reveal: Option<(u32, u32)>) {}
    fn diff_closed(&self, _session_id: &str, _tab_name: Option<&str>) {}
}

fn read_json(ws: &mut tungstenite::WebSocket<std::net::TcpStream>) -> serde_json::Value {
    loop {
        match ws.read().unwrap() {
            tungstenite::Message::Text(t) => return serde_json::from_str(&t).unwrap(),
            tungstenite::Message::Ping(_) => continue,
            m => panic!("unexpected frame: {m:?}"),
        }
    }
}

#[test]
fn full_session_handshake_tools_and_deferred_diff() {
    let tmp = std::env::temp_dir().join(format!("ide-int-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let host = IdeHost::new();
    let events = Arc::new(RecEvents::default());
    let port = host
        .start_for_session("s1", "/w", &tmp, None, events.clone())
        .expect("server started");

    // The token comes from the lock file exactly as claude reads it.
    let lock: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(tmp.join(format!("{port}.lock"))).unwrap())
            .unwrap();
    let token = lock["authToken"].as_str().unwrap().to_string();
    assert_eq!(lock["ideName"], "Conduit");
    assert_eq!(lock["workspaceFolders"], serde_json::json!(["/w"]));

    // No auth header → refused during the HTTP upgrade.
    assert!(
        tungstenite::connect(format!("ws://127.0.0.1:{port}")).is_err(),
        "unauthenticated connect must fail"
    );

    // Proper connect: auth header + `mcp` subprotocol, like claude sends.
    let req = tungstenite::handshake::client::Request::builder()
        .uri(format!("ws://127.0.0.1:{port}"))
        .header("Host", format!("127.0.0.1:{port}"))
        .header("Connection", "Upgrade")
        .header("Upgrade", "websocket")
        .header("Sec-WebSocket-Version", "13")
        .header(
            "Sec-WebSocket-Key",
            tungstenite::handshake::client::generate_key(),
        )
        .header("Sec-WebSocket-Protocol", "mcp")
        .header("X-Claude-Code-Ide-Authorization", &token)
        .body(())
        .unwrap();
    let stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    let (mut ws, resp) = tungstenite::client(req, stream).unwrap();
    assert_eq!(
        resp.headers()
            .get("Sec-WebSocket-Protocol")
            .map(|v| v.to_str().unwrap()),
        Some("mcp"),
        "server must echo the mcp subprotocol"
    );

    ws.send(tungstenite::Message::Text(
        r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}"#.into(),
    ))
    .unwrap();
    let r = read_json(&mut ws);
    assert_eq!(r["result"]["serverInfo"]["name"], "Conduit");
    assert_eq!(r["result"]["protocolVersion"], "2025-11-25");

    ws.send(tungstenite::Message::Text(
        r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#.into(),
    ))
    .unwrap();
    let r = read_json(&mut ws);
    assert!(r["result"]["tools"].as_array().unwrap().len() >= 10);

    // openDiff parks; the event fires; resolve_diff(keep) answers two items.
    ws.send(tungstenite::Message::Text(
        r#"{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"openDiff","arguments":{"old_file_path":"/w/x","new_file_path":"/w/x","new_file_contents":"NEW","tab_name":"T"}}}"#.into(),
    ))
    .unwrap();
    let mut waited = 0;
    while events.0.lock().unwrap().is_empty() && waited < 100 {
        std::thread::sleep(std::time::Duration::from_millis(20));
        waited += 1;
    }
    let (sid, diff_id, args) = events.0.lock().unwrap()[0].clone();
    assert_eq!(sid, "s1");
    assert_eq!(args["new_file_contents"], "NEW");
    assert!(host.resolve_diff("s1", &diff_id, true, Some("NEW-EDITED")));
    let r = read_json(&mut ws);
    assert_eq!(r["id"], 7);
    assert_eq!(r["result"]["content"][0]["text"], "FILE_SAVED");
    assert_eq!(r["result"]["content"][1]["text"], "NEW-EDITED");

    // A queued notification reaches the client on the same socket.
    host.at_mention("s1", "/w/lib.rs", 3, 9);
    let n = read_json(&mut ws);
    assert_eq!(n["method"], "at_mentioned");
    assert_eq!(n["params"]["filePath"], "/w/lib.rs");
    assert_eq!(n["params"]["lineStart"], 3);

    // Idempotent restart: same session keeps its port, lock rewritten.
    let again = host
        .start_for_session("s1", "/w2", &tmp, None, events.clone())
        .unwrap();
    assert_eq!(again, port, "live session keeps its port");

    host.stop_for_session("s1");
    assert!(
        !tmp.join(format!("{port}.lock")).exists(),
        "lock removed on stop"
    );
    std::fs::remove_dir_all(&tmp).unwrap();
}

#[test]
fn teardown_rejects_pending_diffs() {
    let tmp = std::env::temp_dir().join(format!("ide-int2-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let host = IdeHost::new();
    let events = Arc::new(RecEvents::default());
    let port = host
        .start_for_session("s2", "/w", &tmp, None, events.clone())
        .unwrap();
    let lock: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(tmp.join(format!("{port}.lock"))).unwrap())
            .unwrap();
    let token = lock["authToken"].as_str().unwrap().to_string();
    let req = tungstenite::handshake::client::Request::builder()
        .uri(format!("ws://127.0.0.1:{port}"))
        .header("Host", format!("127.0.0.1:{port}"))
        .header("Connection", "Upgrade")
        .header("Upgrade", "websocket")
        .header("Sec-WebSocket-Version", "13")
        .header(
            "Sec-WebSocket-Key",
            tungstenite::handshake::client::generate_key(),
        )
        .header("X-Claude-Code-Ide-Authorization", &token)
        .body(())
        .unwrap();
    let stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    let (mut ws, _) = tungstenite::client(req, stream).unwrap();
    ws.send(tungstenite::Message::Text(
        r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"openDiff","arguments":{"old_file_path":"/w/y","new_file_path":"/w/y","new_file_contents":"Z","tab_name":"T2"}}}"#.into(),
    ))
    .unwrap();
    let mut waited = 0;
    while events.0.lock().unwrap().is_empty() && waited < 100 {
        std::thread::sleep(std::time::Duration::from_millis(20));
        waited += 1;
    }
    host.reject_all("s2");
    let r = read_json(&mut ws);
    assert_eq!(r["id"], 3);
    assert_eq!(r["result"]["content"][0]["text"], "DIFF_REJECTED");
    host.stop_for_session("s2");
    std::fs::remove_dir_all(&tmp).unwrap();
}

/// Connect the way claude does (auth header + `mcp` subprotocol) and initialize.
fn connect(port: u16, lock_dir: &std::path::Path) -> tungstenite::WebSocket<std::net::TcpStream> {
    let lock: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(lock_dir.join(format!("{port}.lock"))).unwrap(),
    )
    .unwrap();
    let token = lock["authToken"].as_str().unwrap().to_string();
    let req = tungstenite::handshake::client::Request::builder()
        .uri(format!("ws://127.0.0.1:{port}"))
        .header("Host", format!("127.0.0.1:{port}"))
        .header("Connection", "Upgrade")
        .header("Upgrade", "websocket")
        .header("Sec-WebSocket-Version", "13")
        .header(
            "Sec-WebSocket-Key",
            tungstenite::handshake::client::generate_key(),
        )
        .header("Sec-WebSocket-Protocol", "mcp")
        .header("X-Claude-Code-Ide-Authorization", &token)
        .body(())
        .unwrap();
    let stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(std::time::Duration::from_secs(5)))
        .unwrap();
    let (mut ws, _) = tungstenite::client(req, stream).unwrap();
    ws.send(tungstenite::Message::Text(
        r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}"#.into(),
    ))
    .unwrap();
    let _ = read_json(&mut ws);
    ws
}

/// The tool result's first text item, parsed as JSON.
fn tool_body(r: &serde_json::Value) -> serde_json::Value {
    serde_json::from_str(r["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
}

/// Nothing arrives on this socket within `ms`.
fn silent(ws: &mut tungstenite::WebSocket<std::net::TcpStream>, ms: u64) -> bool {
    ws.get_mut()
        .set_read_timeout(Some(std::time::Duration::from_millis(ms)))
        .unwrap();
    let quiet = ws.read().is_err();
    ws.get_mut()
        .set_read_timeout(Some(std::time::Duration::from_secs(5)))
        .unwrap();
    quiet
}

#[test]
fn diagnostics_and_selection_routing_over_real_sockets() {
    use conduit_tauri_lib::ide_diagnostics::{Diag, DiagEngine, FileDiags};
    use conduit_tauri_lib::ide_host::SelInput;

    let tmp = std::env::temp_dir().join(format!("ide-int3-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    // A fake checker: reports one error in /w/a.ts.
    let engine = DiagEngine::with_runner(Box::new(|_, _| {
        let mut f: FileDiags = Default::default();
        f.insert(
            "/w/a.ts".into(),
            vec![Diag {
                line: 2,
                character: 4,
                end_line: 2,
                end_character: 4,
                severity: "Error",
                message: "Type 'string' is not assignable to type 'number'.".into(),
                source: "ts",
                code: Some("TS2322".into()),
            }],
        );
        Some(f)
    }));
    let host = IdeHost::with_diagnostics(engine);
    let events = Arc::new(RecEvents::default());
    let p1 = host
        .start_for_session("s1", "/w", &tmp, None, events.clone())
        .unwrap();
    let p2 = host
        .start_for_session("s2", "/w", &tmp, None, events.clone())
        .unwrap();
    let mut ws1 = connect(p1, &tmp);
    let mut ws2 = connect(p2, &tmp);

    // Baseline for a file while the cache is cold: answered at once, naming the file.
    ws1.send(tungstenite::Message::Text(
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"getDiagnostics","arguments":{"uri":"file:///w/a.ts"}}}"#.into(),
    ))
    .unwrap();
    let b = tool_body(&read_json(&mut ws1));
    assert_eq!(b[0]["uri"], "file:///w/a.ts");
    assert_eq!(b[0]["diagnostics"], serde_json::json!([]));

    // Workspace fetch: waits for the run the baseline scheduled, then WITHHOLDS a.ts --
    // its baseline was cold, so its error cannot be told apart from a pre-existing one.
    ws1.send(tungstenite::Message::Text(
        r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"getDiagnostics","arguments":{}}}"#.into(),
    ))
    .unwrap();
    assert_eq!(tool_body(&read_json(&mut ws1)), serde_json::json!([]));

    // Warm now: the next baseline carries the cached error, and the workspace reply too,
    // in claude's exact wire shape.
    ws1.send(tungstenite::Message::Text(
        r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"getDiagnostics","arguments":{"uri":"file:///w/a.ts"}}}"#.into(),
    ))
    .unwrap();
    let b = tool_body(&read_json(&mut ws1));
    assert_eq!(b[0]["diagnostics"][0]["code"], "TS2322");
    ws1.send(tungstenite::Message::Text(
        r#"{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"getDiagnostics","arguments":{}}}"#.into(),
    ))
    .unwrap();
    let w = tool_body(&read_json(&mut ws1));
    assert_eq!(w[0]["uri"], "file:///w/a.ts");
    let d = &w[0]["diagnostics"][0];
    assert_eq!(d["severity"], "Error");
    assert_eq!(
        d["range"]["start"],
        serde_json::json!({"line": 2, "character": 4})
    );

    // Selection: only the target session hears it.
    let sel = serde_json::json!({"text":"x","filePath":"/w/a.ts",
        "selection":{"start":{"line":0,"character":0},"end":{"line":0,"character":1}}});
    host.route(
        "p",
        SelInput::Set {
            target: Some("s1".into()),
            sel: sel.clone(),
        },
    );
    let n = read_json(&mut ws1);
    assert_eq!(n["method"], "selection_changed");
    assert_eq!(n["params"]["filePath"], "/w/a.ts");
    assert!(
        silent(&mut ws2, 300),
        "a selection must not fan out to the project"
    );

    // The user switches to s2: s1 is told to forget, s2 is told.
    host.route(
        "p",
        SelInput::Retarget {
            target: Some("s2".into()),
        },
    );
    let n1 = read_json(&mut ws1);
    assert_eq!(n1["params"]["text"], "");
    assert!(n1["params"].get("filePath").is_none());
    let n2 = read_json(&mut ws2);
    assert_eq!(n2["params"]["filePath"], "/w/a.ts");

    host.stop_for_session("s1");
    host.stop_for_session("s2");
    std::fs::remove_dir_all(&tmp).unwrap();
}

#[test]
fn a_dropped_connection_forgets_its_parked_diffs() {
    let tmp = std::env::temp_dir().join(format!("ide-int4-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let host = IdeHost::new();
    let events = Arc::new(RecEvents::default());
    let port = host
        .start_for_session("s1", "/w", &tmp, None, events.clone())
        .unwrap();
    let mut ws = connect(port, &tmp);
    ws.send(tungstenite::Message::Text(
        r#"{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"openDiff","arguments":{"old_file_path":"/w/x","new_file_path":"/w/x","new_file_contents":"NEW","tab_name":"T"}}}"#.into(),
    ))
    .unwrap();
    let mut waited = 0;
    while events.0.lock().unwrap().is_empty() && waited < 100 {
        std::thread::sleep(std::time::Duration::from_millis(20));
        waited += 1;
    }
    let diff_id = events.0.lock().unwrap()[0].1.clone();
    drop(ws); // claude restarted

    // Its diff is gone once the loop notices the close (50 ms read timeout): a late
    // verdict must not be sent to the NEXT connection, which numbers from d0 again.
    std::thread::sleep(std::time::Duration::from_millis(300));
    assert!(
        !host.resolve_diff("s1", &diff_id, true, Some("x")),
        "the parked diff died with its connection"
    );
    host.stop_for_session("s1");
    std::fs::remove_dir_all(&tmp).unwrap();
}
