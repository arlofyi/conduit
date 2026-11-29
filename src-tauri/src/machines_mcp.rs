//! The MCP server a session reaches Machines through: `list_machines` and
//! `run_on_machine` (`machines.rs` does the work).
//!
//! A THIRD in-app server on purpose, beside `fleet_mcp.rs` and `root_mcp.rs`: one
//! authorizer serving two shapes is what produced the earlier cross-project leak, so the
//! three share no `authorize()`.
//!
//! The address carries the session AND a key derived from it
//! (`Machines::session_key`). The fleet server trusts the session id alone; this one runs
//! commands with stored credentials. A request carrying `Origin` is refused FIRST, so a web
//! page can never reach it and the route is not a key oracle. The key is never logged.
//!
//! Conduit must not add this server to `--allowedTools`: the agent's own permission prompt
//! for an MCP tool is one of the guards.

use serde_json::{json, Value};
use std::io::Read;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;
use std::thread;
use tiny_http::{Header, Method, Request, Response, Server};

use crate::fleet_mcp::{error_envelope, result_envelope};
use crate::machines::{self, Caller, Machine, MachineRun, Machines, RunState, Tailnet};
use crate::store::Store;

/// The name the server has in a session's MCP config, and so in its tool names
/// (`mcp__conduit-machines__run_on_machine`).
pub const SERVER_NAME: &str = "conduit-machines";
/// Clear of the hook server (8423..=8443), the mobile bridge (8455..=8474), fleet
/// (8475..=8495) and root chat (8496..=8516). Inside `local_ports::CONDUIT_RESERVED`.
pub const PORTS: std::ops::RangeInclusive<u16> = 8517..=8537;
/// How much of a command's output an agent is handed. The end of it.
pub const OUTPUT_SHOWN_CHARS: usize = 12_000;

static PORT: AtomicU16 = AtomicU16::new(0);

/// 0 until the server is up (or when no port in the range was free).
pub fn port() -> u16 {
    PORT.load(Ordering::SeqCst)
}

/// One session's `--mcp-config` block. `None` while the server is not up.
pub fn mcp_config_json(machines: &Machines, session_id: &str) -> Option<String> {
    let port = port();
    (port != 0).then(|| config_json(port, session_id, &machines.session_key(session_id)))
}

fn config_json(port: u16, session_id: &str, key: &str) -> String {
    json!({ "mcpServers": { SERVER_NAME: {
        "type": "http",
        "url": format!("http://127.0.0.1:{port}/mcp?session={session_id}&key={key}"),
    }}})
    .to_string()
}

pub fn tool_specs() -> Vec<Value> {
    vec![
        json!({
            "name": "list_machines",
            "description": "List the other computers you may run commands on: each one's name, who you are signed in as there, whether it is reachable now, and whether the person is asked before each command.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "run_on_machine",
            "description": run_description(),
            "inputSchema": { "type": "object", "required": ["machine", "command"], "properties": {
                "machine": { "type": "string", "description": "The machine's name, as list_machines gives it: workshop" },
                "command": { "type": "string", "description": "The command, as you would type it into a shell on that machine." },
                "timeout_seconds": { "type": "integer", "minimum": 1, "maximum": machines::RUN_MAX_SECS,
                    "description": format!("How long it may run. Left out, {}.", machines::RUN_SECS) }
            }}
        }),
    ]
}

/// The rules an agent must know, with every number taken from the constant that enforces it.
pub fn run_description() -> String {
    format!(
        "Run one shell command on another computer and get back what it printed and its exit code. \
Conduit signs in for you: never ask for, look for or type a password or a key. \
The command runs for real, with everything that account can do, and nobody is at a keyboard there: it cannot answer a prompt, so pass the flags that stop one (-y, --yes, --non-interactive). \
Read before you change. Do not delete, overwrite, restart or deploy anything unless the person asked for exactly that. \
Each call is a fresh shell in the home folder: cd and variables do not carry over, so join steps with && in one command. \
It is cut off after {} seconds unless you ask for longer. For work that takes longer than {} minutes, start it in the background there (nohup, tmux) and look in on it with a later call. \
On a machine that asks first, the call waits up to {} minutes for the person's yes.",
        machines::RUN_SECS,
        machines::RUN_MAX_SECS / 60,
        machines::ASK_SECS / 60,
    )
}

fn describe_machine(m: &Machine, net: &Tailnet) -> String {
    let mut facts: Vec<String> = Vec::new();
    if !m.user.is_empty() {
        facts.push(format!("signed in as {}", m.user));
    }
    match machines::online_on_tailnet(net, &m.host) {
        Some(true) => facts.push("reachable now".into()),
        Some(false) => facts.push("offline now".into()),
        None => {}
    }
    if m.ask_first {
        facts.push("the person is asked before each command".into());
    }
    if facts.is_empty() {
        format!("- {}", m.name)
    } else {
        format!("- {}: {}", m.name, facts.join(", "))
    }
}

/// How a command ended, as the agent is told it.
pub fn describe_run(machine: &str, run: &MachineRun) -> String {
    let output = last_chars(&run.output, OUTPUT_SHOWN_CHARS);
    match run.state {
        RunState::Refused => format!(
            "Not run on {machine}. {} Do not try another way around: tell the person what you wanted to run and why.",
            run.output
        ),
        RunState::Done => {
            let how = match run.exit_code {
                Some(0) => "and succeeded (exit 0)".to_string(),
                Some(c) => format!("and failed (exit {c})"),
                None => "and ended".to_string(),
            };
            let body = if output.is_empty() {
                "It printed nothing.".to_string()
            } else {
                output
            };
            format!("Ran on {machine} {how}.\n\n{body}")
        }
        _ => format!("The command did not finish on {machine}. {output}"),
    }
}

fn last_chars(text: &str, limit: usize) -> String {
    let count = text.chars().count();
    if count <= limit {
        return text.to_string();
    }
    let tail: String = text.chars().skip(count - limit).collect();
    format!("[only the end of the output is shown]\n{tail}")
}

fn dispatch(
    name: &str,
    args: &Value,
    machines: &Machines,
    caller: &Caller,
) -> Result<String, String> {
    match name {
        "list_machines" => {
            let mine = machines.usable_by(&caller.project_id);
            if mine.is_empty() {
                return Ok("You have no machines. The person gives a project its machines in Conduit's Settings, under Machines.".into());
            }
            // One Tailscale read for the whole list, and only when there is a list.
            let net = machines::tailnet();
            Ok(mine
                .iter()
                .map(|m| describe_machine(m, &net))
                .collect::<Vec<_>>()
                .join("\n"))
        }
        "run_on_machine" => {
            let machine = args
                .get("machine")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let command = args.get("command").and_then(Value::as_str).unwrap_or("");
            if machine.is_empty() {
                return Err(
                    "Name the machine to run on. list_machines shows the ones you may use.".into(),
                );
            }
            let timeout = args.get("timeout_seconds").and_then(Value::as_u64);
            let run = machines.run_for(caller, machine, command, timeout)?;
            Ok(describe_run(machine, &run))
        }
        other => Err(format!("unknown tool: {other}")),
    }
}

fn query_param(url: &str, key: &str) -> Option<String> {
    let query = url.split_once('?')?.1;
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        (k == key).then(|| v.to_string())
    })
}

/// Every reason a request is turned away before a tool is looked at. `Origin` first.
fn admit(
    has_origin: bool,
    session: Option<&str>,
    key: Option<&str>,
    expected_key: impl Fn(&str) -> String,
) -> Result<String, u16> {
    if has_origin {
        return Err(403);
    }
    let (Some(session), Some(key)) = (session, key) else {
        return Err(401);
    };
    if session.is_empty() || !machines::same_key(key, &expected_key(session)) {
        return Err(401);
    }
    Ok(session.to_string())
}

fn json_response(body: String) -> Response<std::io::Cursor<Vec<u8>>> {
    let header: Header = "Content-Type: application/json".parse().unwrap();
    Response::from_string(body).with_header(header)
}

pub fn start(store: Arc<Store>, machines: Arc<Machines>) {
    thread::spawn(move || {
        let mut server: Option<Server> = None;
        for candidate in PORTS {
            if let Ok(s) = Server::http(("127.0.0.1", candidate)) {
                PORT.store(candidate, Ordering::SeqCst);
                server = Some(s);
                break;
            }
        }
        let Some(server) = server else {
            crate::diag::error("machines", "no free machines MCP port in 8517..=8537");
            return;
        };
        for request in server.incoming_requests() {
            let (store, machines) = (store.clone(), machines.clone());
            // Its own thread: a call may wait minutes for the person, then for the command.
            thread::spawn(move || handle_request(request, store, machines));
        }
    });
}

fn handle_request(mut request: Request, store: Arc<Store>, machines: Arc<Machines>) {
    let has_origin = request
        .headers()
        .iter()
        .any(|h| h.field.as_str().as_str().eq_ignore_ascii_case("origin"));
    if has_origin {
        let _ = request.respond(Response::from_string("").with_status_code(403u16));
        return;
    }
    if request.method() != &Method::Post {
        let allow: Header = "Allow: POST".parse().unwrap();
        let _ = request.respond(
            Response::from_string("")
                .with_status_code(405u16)
                .with_header(allow),
        );
        return;
    }
    let url = request.url().to_string();
    let session = match admit(
        false,
        query_param(&url, "session").as_deref(),
        query_param(&url, "key").as_deref(),
        |s| machines.session_key(s),
    ) {
        Ok(s) => s,
        Err(code) => {
            let _ = request.respond(Response::from_string("").with_status_code(code));
            return;
        }
    };

    let mut body = String::new();
    let _ = request
        .as_reader()
        .take(1024 * 1024)
        .read_to_string(&mut body);
    let msg: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");

    if method.starts_with("notifications/") {
        let _ = request.respond(Response::from_string("").with_status_code(202u16));
        return;
    }

    let reply = match method {
        "initialize" => {
            let ver = msg
                .get("params")
                .and_then(|p| p.get("protocolVersion"))
                .and_then(|v| v.as_str())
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
        "tools/list" => result_envelope(id, json!({ "tools": tool_specs() })),
        "tools/call" => {
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            // Decided at CALL time: a session made private, or a project taken off a
            // machine, loses it at once.
            let outcome = match machines::caller_for(&store.list(), &session) {
                Some(caller) => dispatch(name, &args, &machines, &caller),
                None => Err("This session has no machines.".to_string()),
            };
            let (text, is_error) = match outcome {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn run(state: RunState, exit: Option<i32>, output: &str) -> MachineRun {
        MachineRun {
            id: "r".into(),
            machine_id: "m".into(),
            machine_name: "box".into(),
            session_id: None,
            project_id: None,
            command: "c".into(),
            state,
            exit_code: exit,
            output: output.into(),
            started_at: 0,
            ended_at: None,
        }
    }

    #[test]
    fn origin_is_refused_before_the_key_is_looked_at() {
        let key = |s: &str| format!("key-of-{s}");
        // Even with the right key: not a key oracle.
        assert_eq!(admit(true, Some("s"), Some("key-of-s"), key), Err(403));
        assert_eq!(
            admit(false, Some("s"), Some("key-of-s"), key),
            Ok("s".into())
        );
        assert_eq!(admit(false, Some("s"), Some("key-of-t"), key), Err(401));
        assert_eq!(admit(false, Some("s"), None, key), Err(401));
        assert_eq!(admit(false, None, Some("key-of-s"), key), Err(401));
        assert_eq!(admit(false, Some(""), Some("key-of-"), key), Err(401));
    }

    #[test]
    fn the_config_block_names_the_session_and_its_key() {
        let v: Value = serde_json::from_str(&config_json(8517, "sess-1", "abc")).unwrap();
        let server = &v["mcpServers"][SERVER_NAME];
        assert_eq!(server["type"], "http");
        assert_eq!(
            server["url"],
            "http://127.0.0.1:8517/mcp?session=sess-1&key=abc"
        );
        assert_eq!(
            query_param(server["url"].as_str().unwrap(), "key").as_deref(),
            Some("abc")
        );
    }

    #[test]
    fn the_port_range_is_reserved_and_clear_of_the_other_servers() {
        assert!(crate::local_ports::CONDUIT_RESERVED.contains(PORTS.start()));
        assert!(crate::local_ports::CONDUIT_RESERVED.contains(PORTS.end()));
        assert!(*PORTS.start() > 8516);
    }

    #[test]
    fn the_numbers_an_agent_is_told_are_the_ones_enforced() {
        let d = run_description();
        assert!(
            d.contains(&format!("after {} seconds", machines::RUN_SECS)),
            "{d}"
        );
        assert!(
            d.contains(&format!(
                "longer than {} minutes",
                machines::RUN_MAX_SECS / 60
            )),
            "{d}"
        );
        assert!(
            d.contains(&format!("up to {} minutes", machines::ASK_SECS / 60)),
            "{d}"
        );
        let specs = tool_specs();
        let names: Vec<&str> = specs.iter().filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(names, ["list_machines", "run_on_machine"]);
        assert_eq!(
            specs[1]["inputSchema"]["properties"]["timeout_seconds"]["maximum"],
            machines::RUN_MAX_SECS
        );
    }

    #[test]
    fn a_run_is_described_by_how_it_ended() {
        assert_eq!(
            describe_run("box", &run(RunState::Done, Some(0), "hi")),
            "Ran on box and succeeded (exit 0).\n\nhi"
        );
        assert!(
            describe_run("box", &run(RunState::Done, Some(2), "")).ends_with("It printed nothing.")
        );
        assert!(describe_run(
            "box",
            &run(RunState::Failed, None, "The machine refused the sign-in.")
        )
        .starts_with("The command did not finish on box."));
        let refused = describe_run(
            "box",
            &run(
                RunState::Refused,
                None,
                "The person said no to this command.",
            ),
        );
        assert!(refused.starts_with("Not run on box."));
        assert!(refused.contains("Do not try another way around"));
        let long = describe_run(
            "box",
            &run(
                RunState::Done,
                Some(0),
                &"x".repeat(OUTPUT_SHOWN_CHARS + 50),
            ),
        );
        assert!(long.contains("[only the end of the output is shown]"));
    }

    #[test]
    fn a_machine_is_described_with_what_the_agent_needs() {
        let m = Machine {
            name: "workshop".into(),
            host: "workshop".into(),
            user: "deploy".into(),
            ask_first: true,
            ..Machine::default()
        };
        assert_eq!(
            describe_machine(&m, &Tailnet::Missing),
            "- workshop: signed in as deploy, the person is asked before each command"
        );
        assert_eq!(
            describe_machine(
                &Machine {
                    name: "b".into(),
                    ..Machine::default()
                },
                &Tailnet::Stopped
            ),
            "- b"
        );
    }
}
