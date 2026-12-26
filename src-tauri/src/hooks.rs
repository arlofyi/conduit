//! Claude Code hook integration — ports HookServer.swift + HooksInstaller.swift.
//!
//! Why a real HTTP server (and not Tauri IPC): the hook events are POSTed by
//! *external* `curl` processes that `claude` spawns from entries we write into the
//! project's `.claude/settings.local.json`. Those child processes can only reach a
//! real TCP endpoint, so the embedded listener is preserved here in Rust.
//!
//! Events are routed to the right session via the CONDUIT_SESSION_ID query param,
//! then re-emitted to the frontend as a Tauri `hook` event. The frontend owns the
//! UI reaction (todos, status dots, notifications) — it knows window focus and the
//! selected session, which is what gates "notify only when away".

use std::fs;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;
use std::thread;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tiny_http::{Method, Request, Response, Server};

use crate::broker::Broker;
use crate::hookbus::{HookBus, HookEvent};

/// The verb (and route) of the blocking `AskUserQuestion` hook. See `asks.rs`.
pub const ASK_VERB: &str = "ask";

/// The verb (and route) of the blocking `PermissionRequest` hook. See `broker.rs`.
pub const PERMISSION_VERB: &str = "permission";

/// Holds the port the listener actually bound to, so pty spawns can inject it.
pub struct HookState {
    pub port: AtomicU16,
}

impl Default for HookState {
    fn default() -> Self {
        HookState {
            port: AtomicU16::new(0),
        }
    }
}

/// Publish a parsed hook event onto the bus (no-op when unrouted).
fn forward_to_bus(bus: &HookBus, session: Option<String>, event: String, body: Value) {
    if let Some(session) = session {
        bus.publish(HookEvent {
            session,
            event,
            body,
        });
    }
}

/// Boot the listener on the first free port in 8423..=8443 (same range as Swift).
#[allow(clippy::too_many_arguments)]
pub fn start(
    app: AppHandle,
    state: Arc<HookState>,
    bus: Arc<HookBus>,
    broker: Arc<Broker>,
    fleet: Arc<crate::fleet::FleetState>,
    store: Arc<crate::store::Store>,
    pty: Arc<crate::pty::PtyManager>,
    board: Arc<crate::board::BoardState>,
    agy_usage: Arc<crate::agy_usage::AgyUsageState>,
    agy_context: Arc<crate::agy_usage::AgyContextState>,
    agy_resume: Arc<crate::agy_usage::AgyResumeState>,
    reg: Arc<crate::window_registry::WindowRegistry>,
    pending_opens: Arc<crate::window_registry::PendingOpens>,
    window_mode: Arc<crate::window_registry::WindowModeFlag>,
    asks: Arc<crate::asks::Asks>,
    ask_gate: Arc<crate::asks::AskGate>,
) {
    thread::spawn(move || {
        let mut server: Option<Server> = None;
        for candidate in 8423u16..=8443 {
            if let Ok(s) = Server::http(("127.0.0.1", candidate)) {
                state.port.store(candidate, Ordering::SeqCst);
                server = Some(s);
                break;
            }
        }
        let Some(server) = server else {
            crate::diag::error("hooks", "no free hook port in 8423..=8443");
            return;
        };

        // Publish the live port where every already-running session can find it. Hook
        // commands source this file before they POST, so a session spawned under a
        // previous port heals itself the first time it fires an event instead of going
        // silently dark. See `write_endpoint_file`.
        write_endpoint_file(state.port.load(Ordering::SeqCst));

        // Mint the CLI token in the same breath as publishing the port: a shim that can
        // read one and not the other is a dead `conduit` until the next boot.
        let cli_token = Arc::new(crate::cli_open::write_token_file());

        let report_seq = crate::report::SeqGate::default();

        // The accept loop only ROUTES. It never reads a body: a request body is read off
        // the socket on demand, tiny_http has no read deadline, and one client that sent
        // its headers and then nothing used to stop every route on this server (hooks,
        // `/open`, `/job`, `/ask`, `/permission`) for as long as it kept the socket open.
        // Hook posts are handed to this thread, in order, once their body is in.
        let (posts_tx, posts_rx) = std::sync::mpsc::channel::<HookPost>();
        let worker_app = app.clone();
        let worker_store = store.clone();
        let worker_broker = broker.clone();
        let worker_asks = asks.clone();
        thread::spawn(move || {
            for request in server.incoming_requests() {
                if request.method() != &Method::Post {
                    let _ = request.respond(Response::from_string("ok"));
                    continue;
                }

                let url = request.url().to_string();

                // The `conduit` CLI launcher. Unlike every other route here this one ACTS,
                // so it is authenticated (see cli_open::parse_open) rather than trusted.
                // Note that the non-POST early return above answers OPTIONS with a bare 200
                // and no CORS headers — which IS the preflight refusal the design relies on.
                // `conduit run` and friends (`jobs.rs`). Also acts, so it passes the same two
                // checks as `/open`. On its own thread: `wait` blocks for as long as asked.
                if url.starts_with("/job") {
                    let token = cli_token.clone();
                    let jobs = app.state::<Arc<crate::jobs::Jobs>>().inner().clone();
                    std::thread::spawn(move || crate::jobs::handle_job(request, &token, &jobs));
                    continue;
                }
                // sudo for sessions (Linux): the `sudo` client asking for an unlock. Acts, so it
                // passes the `/open` checks; blocks while a card is up, so it has its own thread.
                #[cfg(target_os = "linux")]
                if url.starts_with("/sudo") {
                    let token = cli_token.clone();
                    let app = app.clone();
                    std::thread::spawn(move || {
                        crate::sudo_relay::handle_sudo(request, &token, &app)
                    });
                    continue;
                }
                if url.starts_with("/open") {
                    let app = app.clone();
                    let token = cli_token.clone();
                    let store = store.clone();
                    let reg = reg.clone();
                    let pending_opens = pending_opens.clone();
                    let window_mode = window_mode.clone();
                    // Its own thread, like every other route that reads a body.
                    thread::spawn(move || {
                        crate::cli_open::handle_open(request, &token, move |open| {
                            let profile_match = store.project_profile_for_path(&open.path);

                            // Known project whose own profile has no LIVE window yet: queue the
                            // open for that window's boot-time drain (`take_pending_opens`) and
                            // create/focus it directly, rather than falling through to the
                            // focused/main fallback below. That fallback used to hand the event
                            // to whatever window happened to be open, and App.tsx's
                            // foreign-project redirect there only knows how to open/focus the
                            // right window -- it has nothing to hand the payload to once that
                            // window exists, so the requested project was never selected and
                            // `--agent` never spawned a session.
                            //
                            // GATED on `window_mode` (reported by the frontend -- see
                            // `WindowModeFlag`'s doc comment), not merely on `label_for` missing.
                            // `label_for` is a profile-EQUALITY lookup, and in SWITCH mode the
                            // registry holds exactly one entry ("main" -> whichever profile is
                            // currently active) -- so it misses for every OTHER (inactive)
                            // profile too, which is the common case with more than one profile
                            // defined. Without this gate, a `conduit <path>` on a project in a
                            // merely-inactive (not literally windowless) profile would have read
                            // that ordinary miss as "no window anywhere for this profile" and
                            // built a REAL second OS window even in switch mode -- exactly the
                            // invariant this feature must never break.
                            if window_mode.get() {
                                if let Some(profile) = &profile_match {
                                    if reg.label_for(profile).is_none() {
                                        match crate::open_or_focus_profile_window(
                                            &app, &reg, profile,
                                        ) {
                                            Ok(label) => {
                                                pending_opens.push(&label, open);
                                                return;
                                            }
                                            Err(e) => {
                                                // Don't drop the open on a failed window build --
                                                // fall through to the old fallback below (whatever
                                                // window is focused, else "main") instead. Reaching
                                                // the wrong window still beats losing the
                                                // invocation outright, which a bare `return` here
                                                // would have done.
                                                crate::diag::error(
                                                    "hooks",
                                                    format!(
                                                        "pending-open window creation failed: {e}"
                                                    ),
                                                );
                                            }
                                        }
                                    }
                                }
                            }

                            // Everything else: the matched project's own (already live) profile
                            // window, else whichever window has OS focus, else "main". App.tsx's
                            // `cli-open` listener is window-scoped, so an event that reaches the
                            // wrong window is silently ignored rather than landing in EVERY
                            // window the way a broadcast used to -- which is what let a
                            // `conduit .` on a path NOT yet open, with two windows up, race: both
                            // windows' Any-scoped listeners missed the (window-local) project
                            // match and both called `addProject`, adding it twice.
                            let target = profile_match
                                .and_then(|profile| reg.label_for(&profile))
                                .or_else(|| crate::focused_label(&app))
                                .unwrap_or_else(|| "main".to_string());

                            // Show AND unminimize AND focus: on macOS an app whose window was
                            // closed is still running, and emitting into a hidden window would
                            // "succeed" while the user saw nothing happen. If the target's own
                            // window is gone (a stale registry entry, or "main" closed), fall
                            // back to ANY live window -- and emit to THAT window's own label,
                            // never the stale `target`: focusing window B while emitting to
                            // label A would leave nothing listening.
                            let win = app
                                .get_webview_window(&target)
                                .or_else(|| app.webview_windows().into_values().next());
                            let Some(win) = win else {
                                return;
                            };
                            let target = win.label().to_string();
                            let _ = win.show();
                            let _ = win.unminimize();
                            let _ = win.set_focus();
                            let _ = app.emit_to(&target, "cli-open", &open);
                        })
                    });
                    continue;
                }

                // PermissionRequest: blocking, own thread, so a pending permission never
                // stalls the hook loop. The HTTP response IS the decision Claude reads from
                // the hook's stdout. See broker.rs.
                if url.starts_with("/permission") {
                    let app = app.clone();
                    let broker = broker.clone();
                    let gate = ask_gate.clone();
                    let store = store.clone();
                    thread::spawn(move || {
                        handle_permission(request, &url, &app, &broker, &gate, &store)
                    });
                    continue;
                }

                // AskUserQuestion: blocking, own thread. See asks.rs.
                if url.starts_with("/ask") {
                    let app = app.clone();
                    let asks = asks.clone();
                    let gate = ask_gate.clone();
                    let store = store.clone();
                    thread::spawn(move || handle_ask(request, &url, &app, &asks, &gate, &store));
                    continue;
                }

                // Every other route got this already; `/hook` did not. A hook is sent by curl
                // or an agent's own HTTP client, and neither sends `Origin` -- only a browser
                // does. A web page that learned a session id could otherwise post lifecycle
                // events for it (a `stop` cancels that session's pending question) with a
                // no-preflight form POST. Refused before the body is read.
                if is_browser_request(request.headers().iter().map(|h| h.field.as_str().as_str())) {
                    let _ = request.respond(Response::from_string("").with_status_code(403u16));
                    continue;
                }

                hand_over_post(request, url, &posts_tx);
            }
        });

        let (app, store, broker, asks) = (worker_app, worker_store, worker_broker, worker_asks);
        // Sessions that have proved their hook key this run. See `hook_post_admitted`.
        let mut keyed_sessions: std::collections::HashSet<String> = Default::default();
        for HookPost { request, url, body } in posts_rx {
            // Parse query string: /hook?session=<id>&event=<name>[&key=<hook key>]
            let (session, event) = parse_query(&url);
            let supplied = query_value(&url, "key");
            let own_key = session.as_deref().is_some_and(|sid| {
                crate::url_key::matches(crate::url_key::HOOK, sid, supplied.as_deref())
            });
            let keyed = own_key
                || session.as_deref().is_some_and(|sid| {
                    crate::url_key::matches(crate::url_key::HOOK_INTERNAL, sid, supplied.as_deref())
                });

            // agy usage: the status-line helper POSTs agy's payload here and echoes our
            // response as its status line. Handle before the generic "ok" respond so the
            // reply carries the formatted line, and before the session gate (a usage
            // snapshot is account-global, not tied to a fleet session). This body is
            // UNTRUSTED, unauthenticated, localhost display-data (same trust model as the
            // other hook events) -- no security decision keys off it; it only drives a
            // cosmetic meter, so a spoofed post at worst shows wrong numbers.
            if event == "agyusage" {
                let parsed: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                let mut usage = crate::agy_usage::parse_statusline_payload(&parsed);
                if let (Some(sid), Some(context)) = (session.as_deref(), usage.context.as_ref()) {
                    if store.has_session(sid)
                        && store.session_agent(sid) == crate::agent::AgentId::Antigravity
                    {
                        agy_context.set(sid, context);
                        let _ = app.emit("agycontext", sid);
                    }
                }
                // Key the snapshot by the posting session's resolved account so multiple agy
                // accounts don't clobber one slot (None = the environment default).
                usage.account_id = session
                    .as_deref()
                    .and_then(|sid| store.session_account_id(sid));
                // Mirror agy's own activity into the shutdown-guard status: agy doesn't fire
                // Claude-style lifecycle hooks, so without this a busy agy session is invisible
                // to the "an agent is working" quit confirm. Runs on EVERY tick (even
                // quota-less ones) so a working state registers before quota loads.
                if let Some(sid) = session.as_deref() {
                    let active =
                        crate::agy_usage::agent_state_is_active(usage.agent_state.as_deref());
                    fleet.set_running(sid, active);
                    // Same persisted activity the Claude hooks write, so a relaunch resumes
                    // an agy session only when it was working. No-op for an unknown id.
                    store.set_session_agent_state(
                        sid,
                        Some(if active { "running" } else { "idle" }),
                    );
                    // Antigravity fires no lifecycle hooks, so an idle tick is where its
                    // commits are looked for (memory spec 6.7). `scan_soon` throttles it.
                    if !active {
                        if let (Some(memory), Some(facts)) = (
                            app.try_state::<Arc<crate::memory::Memory>>(),
                            store.memory_facts(sid),
                        ) {
                            memory.scan_soon(facts);
                        }
                    }
                }
                let line = crate::agy_usage::format_status_line(&usage);
                // Only replace the snapshot when this tick carried real quota data; a
                // quota-less tick would otherwise clobber a good snapshot (see has_data).
                if usage.has_data() {
                    if std::env::var("CONDUIT_HOOK_LOG").as_deref() == Ok("1") {
                        // Summary only -- never log the raw body or the account id (it can be
                        // the account email); say only whether one was reported.
                        eprintln!(
                            "[hook] agyusage account={} groups={} tier={:?}",
                            if usage.account_id.is_some() {
                                "set"
                            } else {
                                "none"
                            },
                            usage.groups.len(),
                            usage.plan_tier
                        );
                    }
                    let key = usage
                        .account_id
                        .clone()
                        .unwrap_or_else(|| "default".to_string());
                    agy_usage.set(key, usage.clone());
                    let _ = app.emit("agyusage", &usage);

                    // Capture this session's agy conversation id ONCE, so the next spawn can
                    // reopen it via `--conversation=<id>`. agy won't let us pin our own id, so we
                    // discover the one it chose -- but only a db NOT present at this session's
                    // spawn (via the AgyResumeState baseline), so two sessions sharing an agy
                    // home don't cross-capture. Refuse an id already claimed by another session
                    // (never point two sessions at one conversation). Skip if already captured.
                    if let Some(sid) = session.as_deref().filter(|_| keyed) {
                        if store.session_agent_conversation_id(sid).is_none() {
                            let config_dir = store.session_account_config_dir(sid);
                            if let Some(home) =
                                crate::agy_usage::resolve_agy_home(config_dir.as_deref())
                            {
                                // Primary: agy's own conversation id from the payload (keyed to
                                // THIS session -> race-free), accepted only if it names a real
                                // conversation db. Fallback: the spawn-baseline heuristic, which
                                // declines when a shared home makes the choice ambiguous.
                                let captured = crate::agy_usage::parse_conversation_id(&parsed)
                                    .filter(|id| {
                                        crate::agy_usage::conversation_db_exists(&home, id)
                                    })
                                    .or_else(|| {
                                        let taken = store.all_agent_conversation_ids_except(sid);
                                        agy_resume.capture_new(sid, &home, &taken)
                                    });
                                if let Some(cid) = captured {
                                    if !store.conversation_id_in_use(&cid, sid) {
                                        store.set_session_agent_conversation_id(sid, &cid);
                                        agy_resume.forget(sid);
                                    }
                                }
                            }
                        }
                    }
                }
                // Always answer agy so its status line still renders.
                let _ = request.respond(Response::from_string(line));
                continue;
            }

            let _ = request.respond(Response::from_string("ok"));

            let Some(session) = session else { continue };

            // PROVENANCE GATE. Everything below this line is ABOUT a Conduit session --
            // it moves a status dot, raises a notification, wakes a Conductor, or writes
            // the session's own record -- so a post naming a session we do not own is not
            // ours to act on.
            //
            // This is not a theoretical forgery worry, it is the normal case: an agent
            // fires whatever hooks its settings tree carries, and that tree is shared with
            // every other way of launching it. A `claude` started from a plain terminal, a
            // different editor, or another app entirely inside a hooked directory POSTs
            // here too -- with no `CONDUIT_SESSION_ID`, so `session=unknown` (the literal
            // `:-unknown` fallback baked into the hook command). Without this gate the
            // frontend took `unknown` at face value: `findSession` missed, the subtitle
            // fell back to the bare word "Session", and every foreign agent's turn ended
            // as a Conduit banner.
            //
            // This tightens the deliberate scope line below (Audit Finding 2), which left
            // the cosmetic verbs ungated because forging one only moved a dot. That
            // reasoning held for a forged post; it did not cover the honest one, which is
            // what actually reaches this port all day. `result`/`note` keep their own,
            // stricter checks -- membership alone was never enough for them.
            if !store.has_session(&session) {
                if std::env::var("CONDUIT_HOOK_LOG").as_deref() == Ok("1") {
                    eprintln!("[hook] ignored {event} from foreign session={session}");
                }
                continue;
            }

            // KEY GATE. A session id is not a secret: it is in the agent's own command
            // line, which every user of this computer can list. So the id alone no longer
            // buys anything another session or the Conductor acts on, and once a session
            // has shown its key, nothing at all. See `hook_post_admitted`.
            if own_key {
                keyed_sessions.insert(session.clone());
            }
            let wrong = wrong_key(&session, supplied.as_deref());
            if !hook_post_admitted(keyed, keyed_sessions.contains(&session), wrong, &event) {
                if std::env::var("CONDUIT_HOOK_LOG").as_deref() == Ok("1") {
                    eprintln!(
                        "[hook] refused {event} for session={session} (no key, or another's)"
                    );
                }
                continue;
            }

            let parsed: Value = serde_json::from_str(&body).unwrap_or(Value::Null);

            // `conduit report`: a program saying what it is doing, for sessions whose
            // agent has no hooks (or thin ones). Rewritten HERE, before anything reads the
            // event, into the lifecycle event it stands for -- so every consumer below and
            // in the frontend sees an ordinary `prompt` / `stop` / `notification`.
            let (event, parsed, body) = if event == "report" {
                if !report_seq.accepts(
                    &crate::report::seq_key(&session, &parsed),
                    crate::report::seq_of(&parsed),
                ) {
                    continue;
                }
                let Some((as_event, as_body)) = crate::report::translate(&parsed) else {
                    continue;
                };
                let text = as_body.to_string();
                (as_event.to_string(), as_body, text)
            } else {
                (event, parsed, body)
            };

            // Mirror status into the fleet map so the Conductor can read it (fleet_list).
            fleet.record(&session, &event, &parsed);
            // Persist the resulting status so the next launch knows whether this agent
            // was mid-turn (see `Session::agent_state`). No-op unless it changed.
            if let Some(state) = fleet.status_of(&session) {
                store.set_session_agent_state(&session, Some(&state));
            }

            // The turn moved past any question or permission this session was holding:
            // cancel them, so the blocked `/ask` / `/permission` answer `{}` and no
            // surface keeps a dead card. For a permission this is also how a terminal
            // "Yes" clears the card: the hook is left running, but PostToolUse follows.
            if turn_moved_on(&event, &parsed) {
                asks.cancel_session(&session);
                broker.cancel_session_where(&session, |tool| {
                    permission_moved_on(&event, &parsed, tool)
                });
            }

            // Capture Command Code's own session id, once, so the next spawn can resume
            // this conversation with `--session <id>`. Command Code has no `--session-id`
            // to pin OUR id up front, so the id has to come back from the agent.
            //
            // Unlike the agy capture below in this file, nothing here is a heuristic: the
            // payload carries Command Code's `session_id` and the URL carries Conduit's,
            // so both halves of the mapping arrive together in one request. No spawn-time
            // baseline, no filesystem scan, no ambiguity when two sessions share a home.
            // Resist the pull to reuse the agy path just because the constraint looks the
            // same -- that path exists only because agy fires no lifecycle hooks at all.
            //
            // Conduit Code is the same case by a different transport: it has no hook
            // config at all and POSTs its own `sessionstart` here when it finds
            // `CONDUIT_SESSION_ID` in its environment, with the same two fields.
            // Keyed only: the id named here is what the next launch resumes. Conduit Code
            // is the exception, because it posts from its own binary, which does not send
            // the key yet.
            if event == "sessionstart"
                && captures_conversation_from_sessionstart(store.session_agent(&session))
                && (keyed || store.session_agent(&session) == crate::agent::AgentId::ConduitCode)
            {
                if let Some(cid) = parsed
                    .get("session_id")
                    .and_then(|v| v.as_str())
                    .filter(|v| !v.is_empty())
                {
                    // `source` says which of the two cases this is, and the difference
                    // matters. On "resume" the id we asked for was accepted and there is
                    // nothing to learn. On "startup"/"clear" a NEW conversation began, and
                    // its id REPLACES whatever we held -- including the case that motivates
                    // this: a stale id whose `--session` failed and fell through to the
                    // bare `|| cmd`. Storing only when the slot was empty would pin that
                    // dead id forever and make every later launch pay a failed resume.
                    let source = parsed.get("source").and_then(|v| v.as_str());
                    let fresh = source != Some("resume");
                    // Two sessions must never point at one conversation; a resume would
                    // then drag both into the same transcript.
                    if fresh && !store.conversation_id_in_use(cid, &session) {
                        store.set_session_agent_conversation_id(&session, cid);
                    }
                }
            }

            // Follow a Claude session's conversation. Conduit pins Claude's FIRST
            // conversation to its own session id, but `/clear`, a plan accepted with "clear
            // context", an in-TUI `/resume`, and a failed `--resume` that fell through to a
            // bare `claude` all continue under a NEW id -- and this payload is the only
            // place that id is announced. Before this was captured, the next launch resumed
            // the pinned id: the conversation from before the clear, with everything since
            // looking lost. Persisted immediately, so a crash one second later still reopens
            // the right conversation.
            if event == "sessionstart"
                && keyed
                && store.session_agent(&session) == crate::agent::AgentId::Claude
            {
                let reported = parsed.get("session_id").and_then(|v| v.as_str());
                let current = store.session_agent_conversation_id(&session);
                match claude_conversation_update(&session, current.as_deref(), reported) {
                    ClaudeConversationUpdate::Keep => {}
                    ClaudeConversationUpdate::Reset => {
                        store.clear_session_agent_conversation_id(&session)
                    }
                    ClaudeConversationUpdate::Adopt(cid) => {
                        // Two sessions must never share a conversation: resuming it from
                        // both would interleave two agents into one transcript.
                        if !store.claude_conversation_claimed_elsewhere(&cid, &session) {
                            let previous = store.claude_conversation_id(&session);
                            store.set_session_agent_conversation_id(&session, &cid);
                            // `startup` with a different id while the previous conversation
                            // is still on disk means the resume FAILED and the bare fallback
                            // started over. Say so -- silently swapping conversations is
                            // the failure this whole path exists to end.
                            let source = parsed.get("source").and_then(|v| v.as_str());
                            let previous_on_disk =
                                crate::pty::session_projects_dir(&store, &session)
                                    .is_some_and(|d| crate::pty::transcript_exists(&previous, &d));
                            if source == Some("startup") && previous_on_disk {
                                let _ = app.emit(
                                    "conversation-restarted",
                                    json!({
                                        "session": session,
                                        "previous": previous,
                                        "current": cid,
                                    }),
                                );
                            }
                        }
                    }
                }
            }

            // Worker news: tell the project's Conductor what happened instead of making it
            // poll fleet_list. See `fleet_news`.
            crate::fleet_news::on_hook_event(&store, &pty, &fleet, &session, &event, &parsed);

            // The work record (memory spec 6.7): only for a post admitted above, and on this
            // worker, never the accept loop. Git runs on its own thread inside `on_hook`.
            if let (Some(memory), Some(facts)) = (
                app.try_state::<Arc<crate::memory::Memory>>(),
                store.memory_facts(&session),
            ) {
                // A turn's or a session's end copies its transcript (memory stage 4): the
                // path comes from the store, never from this body.
                let facts = if matches!(event.as_str(), "stop" | "sessionend") {
                    crate::pty::with_transcript(&store, facts)
                } else {
                    facts
                };
                memory.on_hook(facts, &event, &parsed, keyed);
            }

            // SPEC-A Tier 2 / SPEC-F (shared hook-channel infra): `result`/`note` are
            // HIGH-STAKES verbs -- data another session or the Conductor may act on --
            // unlike the other lifecycle verbs, which only ever move a cosmetic status
            // dot. An unknown session posting one is dropped entirely -- not mirrored,
            // not forwarded to the bus/webview either (the `continue`) -- unlike the
            // other verbs (prompt/pretool/todos/stop/notification/sessionstart/
            // sessionend), which stay exactly as forgeable as before: a conscious scope
            // line, not an oversight (Audit Finding 2).
            if (event == "result" || event == "note")
                && ingest_high_stakes_verb(&store, &board, &fleet, &session, &event, &parsed)
                    .is_err()
            {
                if std::env::var("CONDUIT_HOOK_LOG").as_deref() == Ok("1") {
                    eprintln!("[hook] rejected {event} from unknown session={session}");
                }
                continue;
            }

            // Dev-only raw capture so we can inspect undocumented payloads
            // (Task*, SessionStart, Subagent*). Enable with CONDUIT_HOOK_LOG=1.
            if std::env::var("CONDUIT_HOOK_LOG").as_deref() == Ok("1") {
                eprintln!("[hook] session={session} event={event} body={body}");
            }

            // Fan to the mobile bridge (live status stream) alongside the webview emit.
            forward_to_bus(&bus, Some(session.clone()), event.clone(), parsed.clone());

            let _ = app.emit(
                "hook",
                json!({
                    "session": session,
                    "event": event,
                    "body": parsed,
                }),
            );
        }
    });
}

/// One hook post, body already read, on its way to the worker.
struct HookPost {
    request: tiny_http::Request,
    url: String,
    body: String,
}

/// The most hook bodies being read at once. An honest post's body arrives with its
/// headers; a reader only lingers for a client that stalls, so this bounds what such
/// clients can hold.
const MAX_BODY_READERS: usize = 64;
static BODY_READERS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// A body tiny_http has already read in full: reading it cannot wait on the client.
/// It buffers a body of at most 1024 bytes itself, unless the client asked for
/// `100 Continue`, before the request is ever handed out.
fn body_is_buffered(length: Option<usize>, expects_continue: bool) -> bool {
    !expects_continue && length.is_some_and(|n| n <= 1024)
}

/// Read a hook post's body and pass it to the worker, WITHOUT ever blocking the accept
/// loop on a client. A buffered body is read here, which keeps small posts in arrival
/// order; any other is read on its own thread. Capped at 1 MB either way.
fn hand_over_post(
    mut request: tiny_http::Request,
    url: String,
    tx: &std::sync::mpsc::Sender<HookPost>,
) {
    fn read(request: &mut tiny_http::Request) -> String {
        let mut body = String::new();
        let _ = request
            .as_reader()
            .take(1024 * 1024)
            .read_to_string(&mut body);
        body
    }
    let expects_continue = request.headers().iter().any(|h| h.field.equiv("Expect"));
    if body_is_buffered(request.body_length(), expects_continue) {
        let body = read(&mut request);
        let _ = tx.send(HookPost { request, url, body });
        return;
    }
    if BODY_READERS.fetch_add(1, Ordering::SeqCst) >= MAX_BODY_READERS {
        BODY_READERS.fetch_sub(1, Ordering::SeqCst);
        let _ = request.respond(Response::from_string("").with_status_code(503u16));
        return;
    }
    let tx = tx.clone();
    thread::spawn(move || {
        let body = read(&mut request);
        BODY_READERS.fetch_sub(1, Ordering::SeqCst);
        let _ = tx.send(HookPost { request, url, body });
    });
}

/// One query parameter of a hook address.
fn query_value(url: &str, name: &str) -> Option<String> {
    url.split('?').nth(1)?.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        (k == name).then(|| v.to_string())
    })
}

/// Verbs whose body another session or the Conductor acts on.
const KEYED_ONLY_VERBS: &[&str] = &["result", "note"];

/// Whether a post for a KNOWN session goes any further. `keyed`: it carried the session's
/// hook key (`url_key::HOOK`, exported to the session as `CONDUIT_HOOK_KEY`). `proved`:
/// some post for this session has carried it during this run.
///
/// - A keyed post is always taken.
/// - Once a session has proved its key, an unkeyed post for it is somebody else's.
/// - A session that has never shown a key was started by a build from before the key
///   (it lives on in tmux across an update) or is an agent that posts for itself. Its
///   posts still move its status, as they always did, but never carry a `result` or a
///   `note`. The conversation captures check `keyed` themselves.
/// - `wrong`: it carried a key that is a key but not this session's (`wrong_key`). Nothing
///   Conduit started sends one, so it is refused outright (memory acceptance finding 9).
fn hook_post_admitted(keyed: bool, proved: bool, wrong: bool, event: &str) -> bool {
    !wrong && (keyed || (!proved && !KEYED_ONLY_VERBS.contains(&event)))
}

/// Whether `supplied` is a well-formed hook key that is not `session`'s own (nor the screen
/// watcher's for it). An empty value, or a relay's unexpanded `%CONDUIT_HOOK_KEY%`, is no
/// key at all: an older build's session sends those.
fn wrong_key(session: &str, supplied: Option<&str>) -> bool {
    supplied.is_some_and(crate::url_key::looks_like_key)
        && !crate::url_key::matches(crate::url_key::HOOK, session, supplied)
        && !crate::url_key::matches(crate::url_key::HOOK_INTERNAL, session, supplied)
}

/// Build the board record a `result`/`note` hook event should append, from the
/// already-parsed body. Pure (no I/O), so it's directly unit-testable.
fn hook_record_for(
    session: &str,
    project_id: &str,
    event: &str,
    parsed: &Value,
) -> crate::board::BoardRecord {
    if event == "result" {
        crate::board::BoardRecord::result(session, project_id, parsed.clone())
    } else {
        let channel = parsed.get("channel").and_then(|v| v.as_str()).unwrap_or("");
        // Enforced at this ingestion point too, not only in fleet_note's MCP arm
        // (Phase 5) -- a Tier-2 body is attacker-shaped-if-forged, so cap it the same
        // way regardless of write path. Truncated (not rejected) since the hook channel
        // is fire-and-forget -- there's no response value for a Tier-2 worker to react to.
        let raw = parsed.get("text").and_then(|v| v.as_str()).unwrap_or("");
        let text = crate::board::truncate_utf8(raw, crate::board::NOTE_MAX_BYTES);
        crate::board::BoardRecord::note(session, project_id, channel, text)
    }
}

/// SPEC-A Tier 2 / SPEC-F: resolve project ownership via `fleet_snapshot`
/// (deny-by-default, the same primitive SPEC-0 uses for `fleet_peek`/`fleet_send`)
/// before ever writing to the board. `Err(())` for an unknown session id -- the caller
/// decides whether to log and always `continue`s the request either way.
///
/// A `note` additionally gets the same two guardrails `fleet_note`'s MCP arm enforces
/// (`fleet_mcp.rs`'s `on_channel` + `FleetState::note_rate_ok`) -- an audit found this
/// hook-ingestion path originally skipped both, letting a Tier-2 worker's hook body
/// (attacker-shaped if forged) post to a channel it never joined, or flood the board at
/// unlimited rate since only the MCP path was rate-limited.
fn ingest_high_stakes_verb(
    store: &crate::store::Store,
    board: &crate::board::BoardState,
    fleet: &crate::fleet::FleetState,
    session: &str,
    event: &str,
    parsed: &Value,
) -> Result<(), ()> {
    let snap = store.fleet_snapshot(session).ok_or(())?;
    if event == "note" {
        if !fleet.note_rate_ok(session) {
            return Err(());
        }
        let channel = parsed.get("channel").and_then(|v| v.as_str()).unwrap_or("");
        let is_member = snap
            .sessions
            .iter()
            .find(|s| s.id == session)
            .is_some_and(|s| s.channels.iter().any(|c| c == channel));
        if !is_member {
            return Err(());
        }
    }
    board.append(hook_record_for(session, &snap.project_id, event, parsed));
    Ok(())
}

#[derive(Debug, PartialEq)]
enum AskDecision {
    /// Answer `{}` now: Claude shows its own menu.
    Skip,
    Hold {
        session: String,
        tool_use_id: String,
        questions: Value,
        /// Only a connected phone holds it (see `Asks::register_held`).
        held_for_phone: bool,
    },
}

/// The `/permission` gate for a card Conduit raises itself rather than for a hook post (agy's
/// prompts, `agy_prompts.rs`): `Some(held_for_phone)` when someone could show it, else None.
/// Same rule as a hook: the desktop gate, or a connected remote phone for a non-private session.
pub(crate) fn card_holder(app: &AppHandle, session: &str) -> Option<bool> {
    let gate = app.try_state::<Arc<crate::asks::AskGate>>()?;
    let store = app.try_state::<Arc<crate::store::Store>>()?;
    let bridge = app.try_state::<Arc<crate::bridge::BridgeController>>();
    let holders = Holders {
        desktop: gate.is_open(),
        phone: bridge.as_ref().is_some_and(|b| b.has_remote_phone()),
    };
    let list = store.list();
    holder_for(
        holders,
        false,
        Some(session),
        |id| store.has_session(id),
        |id| crate::bridge_view::session_is_private(&list, id),
    )
    .map(|(_, held_for_phone)| held_for_phone)
}

/// Who could show a card right now: the desktop gate (`set_ask_gate`) and whether an
/// authenticated remote phone is connected (`BridgeController::has_remote_phone`).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Holders {
    desktop: bool,
    phone: bool,
}

/// Did a browser send this? Only a browser attaches `Origin`, and it attaches it to every
/// cross-origin POST. Takes the header NAMES so it is testable without a request.
fn is_browser_request<'a>(mut header_names: impl Iterator<Item = &'a str>) -> bool {
    header_names.any(|name| name.eq_ignore_ascii_case("origin"))
}

/// Every reason `/ask` declines to hold a question, in one pure place. `has_origin` is
/// checked FIRST (a browser page must not raise cards), then the gate, then whether the
/// session is one of ours -- the same settings file is read by a `claude` the user runs by
/// hand in that checkout, which posts `session=unknown`. A private (silo / local-only)
/// session's question is held ONLY by the desktop: a phone never sees it, so a phone being
/// connected is no reason to park it.
fn ask_decision(
    holders: Holders,
    has_origin: bool,
    session: Option<&str>,
    body: &Value,
    known_session: impl Fn(&str) -> bool,
    private_session: impl Fn(&str) -> bool,
) -> AskDecision {
    let Some((session, held_for_phone)) =
        holder_for(holders, has_origin, session, known_session, private_session)
    else {
        return AskDecision::Skip;
    };
    let Some(questions) = body
        .get("tool_input")
        .and_then(crate::asks::supported_questions)
    else {
        return AskDecision::Skip;
    };
    AskDecision::Hold {
        session: session.to_string(),
        tool_use_id: body
            .get("tool_use_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        questions,
        held_for_phone,
    }
}

/// The gate both blocking routes share (`/ask` and `/permission`): `Some((session,
/// held_for_phone))` if someone could show a card for this post, else None (answer `{}`).
/// `has_origin` FIRST (a browser page must not raise cards), then whether anyone is
/// watching, then whether the session is ours, then the silo rule: a private session is
/// held only by the desktop, never because a phone is connected.
fn holder_for(
    holders: Holders,
    has_origin: bool,
    session: Option<&str>,
    known_session: impl Fn(&str) -> bool,
    private_session: impl Fn(&str) -> bool,
) -> Option<(&str, bool)> {
    if has_origin || !(holders.desktop || holders.phone) {
        return None;
    }
    let session = session.filter(|s| known_session(s))?;
    let phone_may_hold = holders.phone && !private_session(session);
    if !holders.desktop && !phone_may_hold {
        return None;
    }
    Some((session, !holders.desktop))
}

#[derive(Debug, PartialEq)]
enum PermissionDecision {
    /// Answer `{}` now: Claude's own dialog decides.
    Skip,
    Hold {
        session: String,
        tool: String,
        input: Value,
        held_for_phone: bool,
    },
}

/// Tools whose PermissionRequest is never a permission card. `AskUserQuestion` fires the
/// event too (measured): it is answered by `/ask`, and `allow` here would run it with no
/// answers. `ExitPlanMode` is a plan to approve, which stays in Claude's own UI (the same
/// pair `status_rules::awaits_user` names).
const NOT_A_PERMISSION: [&str; 2] = ["AskUserQuestion", "ExitPlanMode"];

/// Every reason `/permission` declines to hold a request, in one pure place: questions
/// first, then the shared gate (`holder_for`), then a body with no tool name.
fn permission_decision(
    holders: Holders,
    has_origin: bool,
    session: Option<&str>,
    body: &Value,
    known_session: impl Fn(&str) -> bool,
    private_session: impl Fn(&str) -> bool,
) -> PermissionDecision {
    let tool = body.get("tool_name").and_then(Value::as_str).unwrap_or("");
    if tool.is_empty() || NOT_A_PERMISSION.contains(&tool) {
        return PermissionDecision::Skip;
    }
    let Some((session, held_for_phone)) =
        holder_for(holders, has_origin, session, known_session, private_session)
    else {
        return PermissionDecision::Skip;
    };
    PermissionDecision::Hold {
        session: session.to_string(),
        tool: tool.to_string(),
        input: body.get("tool_input").cloned().unwrap_or(Value::Null),
        held_for_phone,
    }
}

/// Did this hook say the session's turn has moved past any question it was asking? Then
/// a held question is dead (the user typed a new prompt, the session ended, the turn
/// stopped, or another tool ran) and every surface must drop it. Esc is NOT among these:
/// an interrupt fires no `Stop` -- it kills the hook, which `handle_ask` notices as its
/// client hanging up (`hook_wait`). NOT `pretool`: the no-matcher
/// `PreToolUse` row fires for `AskUserQuestion` itself, beside the blocking row. And not a
/// SUBAGENT's tool finishing (`agent_id` set): a background subagent keeps working while
/// the main turn waits on its question.
fn turn_moved_on(event: &str, body: &Value) -> bool {
    match event {
        "stop" | "stopfailure" | "prompt" | "sessionend" => true,
        "tooluse" => body
            .get("agent_id")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty),
        _ => false,
    }
}

/// [`turn_moved_on`], narrowed for a pending PERMISSION whose tool is `permission_tool`: a
/// finished tool cancels it only when it is that same tool (a terminal "Yes" -- the hook is
/// left running, and its own `PostToolUse` is what clears the card). A sibling tool in the
/// same batch finishing first says nothing about this tool's dialog, which is still up.
fn permission_moved_on(event: &str, body: &Value, permission_tool: &str) -> bool {
    turn_moved_on(event, body)
        && (event != "tooluse"
            || body.get("tool_name").and_then(Value::as_str) == Some(permission_tool))
}

/// Blocking `AskUserQuestion` handler (own thread, like `/permission`). The HTTP response is
/// the hook's stdout. Every path answers -- `{}` unless the card answered in time -- and
/// while it waits, the hook's client is probed (`hook_wait`), so a hook Claude Code has
/// killed hands the question back to the terminal within about a second.
fn handle_ask(
    mut request: Request,
    url: &str,
    app: &AppHandle,
    asks: &crate::asks::Asks,
    gate: &crate::asks::AskGate,
    store: &crate::store::Store,
) {
    let has_origin = request.headers().iter().any(|h| h.field.equiv("Origin"));
    // Origin first, before touching the body.
    if has_origin {
        let _ = request.respond(Response::from_string("{}"));
        return;
    }
    let (session, _event) = parse_query(url);
    let mut body = String::new();
    let _ = request
        .as_reader()
        .take(1024 * 1024)
        .read_to_string(&mut body);
    let parsed: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    let input = parsed.get("tool_input").cloned().unwrap_or(Value::Null);

    let known = |id: &str| {
        store
            .list()
            .iter()
            .any(|p| p.sessions.iter().any(|s| s.id == id))
    };
    let bridge = app.try_state::<Arc<crate::bridge::BridgeController>>();
    let phone = || bridge.as_ref().is_some_and(|b| b.has_remote_phone());
    let holders = Holders {
        desktop: gate.is_open(),
        phone: phone(),
    };
    let private = |id: &str| crate::bridge_view::session_is_private(&store.list(), id);
    let AskDecision::Hold {
        session,
        tool_use_id,
        questions,
        held_for_phone,
    } = ask_decision(
        holders,
        has_origin,
        session.as_deref(),
        &parsed,
        known,
        private,
    )
    else {
        let _ = request.respond(Response::from_string("{}"));
        return;
    };

    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let (id, rx) = asks.register_held(session, tool_use_id, questions, now_ms, held_for_phone);
    // The last phone may have left between reading `holders` and registering, in which
    // case its departure found nothing to hand off: re-check, or this waits 600 s unseen.
    if held_for_phone && !gate.is_open() && !phone() {
        asks.resolve(&id, crate::asks::AskOutcome::HandOff);
    }
    if let Some(view) = asks.get(&id) {
        let _ = app.emit("ask-request", &view);
    }
    // The writer carries interim probes while we wait (see `hook_wait`), so the final
    // response is written by hand on it too.
    let mut out = request.into_writer();
    let waited = crate::hook_wait::wait_for_answer(&rx, &mut *out, crate::asks::ASK_CEILING);
    let received = settle_wait(waited, asks, &id);
    // Forget FIRST, then drain once. `Asks::resolve` removes + sends under one lock, so a
    // resolve either completed before the forget (caught by try_recv) or finds nothing and
    // reports false to its card: the card is never told "answered" when we replied `{}`.
    asks.forget(&id);
    let outcome = crate::asks::pick_outcome(received, rx.try_recv().ok());
    let how = crate::asks::how(&outcome);
    let by = crate::asks::by_of(&outcome);
    let _ = crate::hook_wait::write_json_response(
        &mut *out,
        &crate::asks::ask_response(&input, outcome.as_ref()).to_string(),
    );
    drop(out);
    let _ = app.emit("ask-resolved", ask_resolved_payload(&id, how, by));
}

/// What a finished wait means for the ask. An answer or a timeout passes through. A hook
/// whose curl hung up -- Claude Code killed it (Esc interrupts the turn and fires no
/// `Stop`) -- can no longer deliver anything, so the question goes back to the terminal:
/// every card drops, phones are told `by: terminal`, and a later answer is refused
/// (`answerResult ok: false`). The hand-off's send lands in the holder's receiver, where
/// its drain picks it up.
fn settle_wait(
    waited: crate::hook_wait::Waited<crate::asks::AskOutcome>,
    asks: &crate::asks::Asks,
    id: &str,
) -> Option<crate::asks::AskOutcome> {
    match waited {
        crate::hook_wait::Waited::Got(outcome) => Some(outcome),
        crate::hook_wait::Waited::NoAnswer => None,
        crate::hook_wait::Waited::ClientGone => {
            asks.resolve(id, crate::asks::AskOutcome::HandOff);
            None
        }
    }
}

/// The `ask-resolved` event: `{id, how, by}`. `how` is kept for the existing desktop
/// listener; `by` names who resolved it.
fn ask_resolved_payload(id: &str, how: &str, by: crate::asks::By) -> Value {
    json!({ "id": id, "how": how, "by": by.as_str() })
}

/// Blocking `PermissionRequest` handler (own thread). Same shape as `handle_ask`: every
/// path answers -- `{}` unless a card decided in time -- and the hook's client is probed
/// while it waits (`hook_wait`), because a terminal "No" KILLS the hook and fires no
/// `PostToolUse`/`Stop` (measured): the hang-up is the only sign, and without noticing it a
/// phone would keep a dead card until the session's next prompt.
fn handle_permission(
    mut request: Request,
    url: &str,
    app: &AppHandle,
    broker: &Broker,
    gate: &crate::asks::AskGate,
    store: &crate::store::Store,
) {
    let has_origin = request.headers().iter().any(|h| h.field.equiv("Origin"));
    if has_origin {
        let _ = request.respond(Response::from_string("{}"));
        return;
    }
    let (session, _event) = parse_query(url);
    let mut body = String::new();
    let _ = request
        .as_reader()
        .take(1024 * 1024)
        .read_to_string(&mut body);
    let parsed: Value = serde_json::from_str(&body).unwrap_or(Value::Null);

    let known = |id: &str| store.has_session(id);
    let bridge = app.try_state::<Arc<crate::bridge::BridgeController>>();
    let phone = || bridge.as_ref().is_some_and(|b| b.has_remote_phone());
    let holders = Holders {
        desktop: gate.is_open(),
        phone: phone(),
    };
    let private = |id: &str| crate::bridge_view::session_is_private(&store.list(), id);
    let PermissionDecision::Hold {
        session,
        tool,
        input,
        held_for_phone,
    } = permission_decision(
        holders,
        has_origin,
        session.as_deref(),
        &parsed,
        known,
        private,
    )
    else {
        let _ = request.respond(Response::from_string("{}"));
        return;
    };

    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let (id, rx) = broker.register_held(session, tool, input, now_ms, held_for_phone);
    // Same race as `handle_ask`: the last phone may have left between the read and the
    // register, finding nothing to hand off.
    if held_for_phone && !gate.is_open() && !phone() {
        broker.resolve(
            &id,
            crate::broker::Decision::FallThrough,
            crate::asks::By::Terminal,
        );
    }
    if let Some(view) = broker.get(&id) {
        let _ = app.emit("permission-request", &view);
    }
    let mut out = request.into_writer();
    let waited =
        crate::hook_wait::wait_for_answer(&rx, &mut *out, crate::broker::PERMISSION_CEILING);
    let received = settle_permission_wait(waited, broker, &id);
    // Forget FIRST, then drain once (the asks.rs rule): a card is never told "decided"
    // when the hook replied `{}`.
    broker.forget(&id);
    let outcome = received.or(rx.try_recv().ok());
    let by = outcome.map_or(crate::asks::By::Timeout, |(_, by)| by);
    let decision = outcome.map(|(d, _)| d);
    let _ = crate::hook_wait::write_json_response(
        &mut *out,
        &crate::broker::permission_response(decision.as_ref()).to_string(),
    );
    drop(out);
    let _ = app.emit("permission-resolved", permission_resolved_payload(&id, by));
}

/// What a finished permission wait means. A decision or a timeout passes through. A hook
/// whose curl hung up (a terminal "No" or Esc killed it) can deliver nothing: the request
/// goes back to the terminal, every card drops (`by: terminal`) and a later tap is refused.
fn settle_permission_wait(
    waited: crate::hook_wait::Waited<crate::broker::Resolution>,
    broker: &Broker,
    id: &str,
) -> Option<crate::broker::Resolution> {
    match waited {
        crate::hook_wait::Waited::Got(r) => Some(r),
        crate::hook_wait::Waited::NoAnswer => None,
        crate::hook_wait::Waited::ClientGone => {
            broker.resolve(
                id,
                crate::broker::Decision::FallThrough,
                crate::asks::By::Terminal,
            );
            None
        }
    }
}

/// The `permission-resolved` event: `{id, by}`.
fn permission_resolved_payload(id: &str, by: crate::asks::By) -> Value {
    json!({ "id": id, "by": by.as_str() })
}

fn parse_query(url: &str) -> (Option<String>, String) {
    let mut session = None;
    let mut event = String::new();
    if let Some(q) = url.split('?').nth(1) {
        for pair in q.split('&') {
            let mut it = pair.splitn(2, '=');
            match (it.next(), it.next()) {
                (Some("session"), Some(v)) => session = Some(v.to_string()),
                (Some("event"), Some(v)) => event = v.to_string(),
                _ => {}
            }
        }
    }
    (session, event)
}

/// One native hook event → Conduit verb, with an optional tool-name matcher.
pub struct HookRow {
    pub event: &'static str,
    pub matcher: Option<&'static str>,
    pub verb: &'static str,
}

/// What an agent installs as lifecycle hooks: a config file (relative to the working
/// dir) + the native-event→verb rows + whether it emits a structured todos list.
pub struct HooksProfile {
    pub config_rel_path: &'static str,
    pub rows: Vec<HookRow>,
    /// Whether the agent emits a structured todo list. The capability flag for the
    /// (deferred) Codex empty-todos-panel gating; not yet consumed.
    #[allow(dead_code)]
    pub structured_todos: bool,
}

/// What a plugin-based agent (OpenCode) installs for status: a single JS file written
/// relative to the working dir. Parallel to `HooksProfile`, which is for shell-hook agents.
pub struct PluginProfile {
    pub config_rel_path: &'static str,
}

/// The OpenCode status-bridge plugin source, with `port` baked in as the env fallback.
/// OpenCode auto-loads any `.opencode/plugin/*.js`; this one translates OpenCode's plugin
/// hooks + bus events into Conduit's normalized verbs and POSTs them to the listener in the
/// same `{ tool_name, tool_input }` shape the curl hooks use. URL is built by concatenation
/// (no JS template literals) so it embeds cleanly in a Rust raw string.
pub(crate) fn opencode_plugin_js(port: u16) -> String {
    const TEMPLATE: &str = r#"// Conduit status bridge — auto-generated; do not edit.
const PORT = process.env.CONDUIT_HOOK_PORT || "__PORT__";
const SID = process.env.CONDUIT_SESSION_ID || "unknown";
const KEY = process.env.CONDUIT_HOOK_KEY || "";
const post = (event, body) => {
  try {
    fetch("http://127.0.0.1:" + PORT + "/hook?session=" + SID + "&event=" + event + "&key=" + KEY, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    }).catch(() => {});
  } catch (e) {}
};
export const ConduitStatus = async () => ({
  event: async ({ event }) => {
    if (event && event.type === "session.created") post("sessionstart", {});
    else if (event && event.type === "session.idle") post("stop", {});
  },
  "chat.message": async () => { post("prompt", {}); },
  "tool.execute.before": async (input, output) => {
    post("pretool", {
      tool_name: input && input.tool,
      tool_input: (output && output.args) || (input && input.args),
    });
  },
  "tool.execute.after": async (input) => {
    post("tooluse", { tool_name: input && input.tool, tool_input: input && input.args });
  },
});
"#;
    TEMPLATE.replace("__PORT__", &port.to_string())
}

/// The JSON Schema `codex exec --output-schema` is asked to constrain its structured
/// result to. Field names deliberately match the CAMEL-CASE shape `fleet_result`'s MCP
/// payload already uses (`artifactPaths`, not `artifact_paths`) so a `Result` record is
/// shaped identically regardless of whether Tier 1 (MCP) or Tier 2 (this hook channel)
/// produced it -- `fleet_results()` never has to special-case which channel a record
/// came from. Cross-platform -- both the POSIX and Windows `CodexAdapter::
/// build_invocation` branches pass `--output-schema .conduit/result.schema.json`.
const CODEX_RESULT_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "status": { "type": "string", "enum": ["success", "failure", "partial"] },
    "summary": { "type": "string" },
    "artifactPaths": { "type": "array", "items": { "type": "string" } },
    "tokens": { "type": "object" }
  },
  "required": ["status", "summary"]
}
"#;

/// Write `.conduit/result.schema.json` into a Codex fleet worker's worktree, so
/// `codex exec --output-schema` has something to constrain its result to. Called once at
/// worktree-provisioning time, cross-platform.
pub fn write_codex_result_schema(worktree_path: &str) -> std::io::Result<()> {
    let dir = Path::new(worktree_path).join(".conduit");
    fs::create_dir_all(&dir)?;
    fs::write(dir.join("result.schema.json"), CODEX_RESULT_SCHEMA)
}

/// Windows-only: write `.conduit\result.cmd`, the helper script `CodexAdapter::
/// build_invocation`'s Windows branch `call`s. Exists because embedding a quote-heavy curl
/// command directly inside a single `cmd /K` argument is fragile under cmd's re-parse
/// (see `pty.rs`'s own doc comment on `win_quote`) -- writing the bytes straight to a file
/// sidesteps that entirely. The port is baked in directly (stable for the app's lifetime,
/// same convention as `command()`'s Windows branch above); the session id is read from
/// `%CONDUIT_SESSION_ID%` at run time since it varies per spawn.
#[cfg(windows)]
pub fn write_codex_result_script(worktree_path: &str, port: u16) -> std::io::Result<()> {
    let dir = Path::new(worktree_path).join(".conduit");
    fs::create_dir_all(&dir)?;
    let content = format!(
        "@echo off\r\ncurl -s -m 5 -X POST -H \"Content-Type: application/json\" --data-binary @.conduit\\result.json \"http://127.0.0.1:{port}/hook?session=%CONDUIT_SESSION_ID%&event=result&key=%CONDUIT_HOOK_KEY%\" >NUL 2>&1\r\n"
    );
    fs::write(dir.join("result.cmd"), content)
}

/// §7.4 research lever: write the mission's objective/outputShape/boundaries into the
/// worktree's context file, so a Tier-2/3 worker (no MCP, no `fleet_result`) still gets a
/// real brief. `AGENTS.md` for every adapter Codex/Gemini/OpenCode/Antigravity all read;
/// Claude uses `CLAUDE.md` instead and ignores AGENTS.md -- but Claude's OWN worktree is
/// created asynchronously by the `claude` process itself, after this point in `pty_spawn`,
/// so there's no reliable synchronous window to inject into it here. This is therefore
/// only called from the Conduit-driven worktree path (non-Claude adapters), where Rust
/// itself calls `worktree::add` synchronously first and the directory is guaranteed to
/// exist. Appends if the file already exists (e.g. inherited via the worktree), creates
/// otherwise. Only ever called for a session with a real Mission record -- a manual
/// session's context file is never touched.
pub fn write_mission_context(worktree_path: &str, mission: &Value) {
    let objective = mission
        .get("objective")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let mut block = format!("\n## Fleet mission\n\n**Objective:** {objective}\n");
    if let Some(shape) = mission.get("outputShape").and_then(|v| v.as_str()) {
        block.push_str(&format!("\n**Output shape:** {shape}\n"));
    }
    if let Some(b) = mission.get("boundaries").and_then(|v| v.as_str()) {
        block.push_str(&format!("\n**Boundaries:** {b}\n"));
    }

    append_agents_md(worktree_path, &block);
}

/// Tell a worker on a non-Claude adapter which fleet tools it has and what it owes back.
///
/// Claude gets this through `--append-system-prompt-file`; an adapter with no such flag
/// has to be told in the file it already reads. Without it a Command Code worker would be
/// handed `fleet_result`/`fleet_note` by `.mcp.json` and never know it was expected to
/// call them -- the channel would exist and stay silent, which looks exactly like the
/// missing channel it replaces. `authorize()` still enforces the restriction server-side,
/// so this text informs, it does not grant.
pub fn write_worker_brief_context(worktree_path: &str, isolated: bool) {
    append_agents_md(
        worktree_path,
        &format!(
            "\n## Fleet tools\n\n{}\n",
            crate::fleet::worker_brief(isolated)
        ),
    );
}

/// Tell an agent with no system-prompt flag that it has memory tools (memory stage 3).
/// Only ever called for a Conduit-made worktree: never the person's own checkout.
pub fn write_memory_context(worktree_path: &str) {
    append_agents_md(
        worktree_path,
        &format!("\n## Memory\n\n{}\n", crate::memory_brief::BRIEF_POINTER),
    );
}

/// Append a block to the worktree's `AGENTS.md`, creating it if absent. The context file
/// every non-Claude adapter reads (Claude uses `CLAUDE.md` and ignores this one).
///
/// Idempotent: a block already in the file verbatim is not appended again. A spawn that
/// runs this twice for one worktree (a restart, or a re-attach that once reached here)
/// would otherwise grow the file by one copy each time.
fn append_agents_md(worktree_path: &str, block: &str) {
    let path = Path::new(worktree_path).join("AGENTS.md");
    let mut content = fs::read_to_string(&path).unwrap_or_default();
    if content.contains(block) {
        return;
    }
    if !content.is_empty() && !content.ends_with('\n') {
        content.push('\n');
    }
    content.push_str(block);
    let _ = fs::write(&path, content);
}

/// Write the OpenCode status plugin into <dir>/<config_rel_path>. Conduit-owned file:
/// re-install simply overwrites (idempotent). Creates parent dirs as needed.
pub fn install_plugin(dir: &str, port: u16, profile: &PluginProfile) {
    // Same reasoning as `install_profile_at`: a plugin dropped at `$HOME` is the agent's
    // user-level plugin dir, so it would run for every session on the machine.
    if is_user_config_root(Path::new(dir), dirs::home_dir().as_deref()) {
        crate::diag::warn(
            "hooks",
            format!("refusing to install a plugin into {dir}: user-level config root"),
        );
        return;
    }
    let path = Path::new(dir).join(profile.config_rel_path);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(&path, opencode_plugin_js(port));
}

/// Group rows by event into the JSON hook entries shape used by install_profile.
fn entries_for(rows: &[HookRow], port: u16) -> Vec<(&'static str, Vec<Value>)> {
    let mut out: Vec<(&'static str, Vec<Value>)> = Vec::new();
    for r in rows {
        let mut entry = serde_json::Map::new();
        if let Some(m) = r.matcher {
            entry.insert("matcher".into(), Value::String(m.to_string()));
        }
        let cmd = if r.verb == ASK_VERB {
            ask_command(port)
        } else if r.verb == PERMISSION_VERB {
            permission_command(port)
        } else {
            command(r.verb, port)
        };
        entry.insert("hooks".into(), Value::Array(vec![cmd]));
        match out.iter_mut().find(|(e, _)| *e == r.event) {
            Some((_, v)) => v.push(Value::Object(entry)),
            None => out.push((r.event, vec![Value::Object(entry)])),
        }
    }
    out
}

/// Codex accepts inline hook tables through repeated `-c hooks.<Event>=...` flags.
/// The definitions read the session environment, so their trust hash stays stable
/// across listener port changes and no project hook file is needed.
pub fn codex_hook_overrides(rows: &[HookRow]) -> Vec<String> {
    let mut events: Vec<(&str, Vec<String>)> = Vec::new();
    for row in rows {
        let matcher = row
            .matcher
            .map(|m| format!("matcher={},", serde_json::to_string(m).unwrap()))
            .unwrap_or_default();
        // cmd.exe /K reparses the entire Codex invocation. A quote inside a -c value
        // splits that value into extra CLI arguments, so the Windows override must be
        // quote-free. Codex's hook runner uses PowerShell; its call operator invokes
        // the .cmd relay by environment path, including paths with spaces.
        #[cfg(windows)]
        let entry = format!(
            "{{{matcher}hooks=[{{type='command',command='echo',commandWindows='& $env:CONDUIT_CODEX_HOOK_RELAY {}'}}]}}",
            row.verb
        );
        #[cfg(not(windows))]
        let entry = format!(
            "{{{matcher}hooks=[{{type='command',command='sh \"$CONDUIT_CODEX_HOOK_RELAY\" {}'}}]}}",
            row.verb
        );
        match events.iter_mut().find(|(event, _)| *event == row.event) {
            Some((_, entries)) => entries.push(entry),
            None => events.push((row.event, vec![entry])),
        }
    }
    events
        .into_iter()
        .map(|(event, entries)| format!("hooks.{event}=[{}]", entries.join(",")))
        .collect()
}

pub fn codex_hook_relay_path() -> std::path::PathBuf {
    #[cfg(windows)]
    let name = "codex-hook-relay.cmd";
    #[cfg(not(windows))]
    let name = "codex-hook-relay.sh";
    crate::store::data_dir().join(name)
}

fn codex_hook_relay_contents() -> &'static str {
    #[cfg(windows)]
    {
        // This Codex build keeps a Windows hook's stdin pipe open while it waits for
        // the hook to finish. curl's @- waits for EOF and deadlocks PreToolUse. The
        // lifecycle/status path only needs the event verb, so send a bounded body.
        "@echo off\r\nif not defined CONDUIT_SESSION_ID exit /b 0\r\nif not defined CONDUIT_HOOK_PORT exit /b 0\r\ncurl.exe -s -m 2 -X POST -H \"Content-Type: application/json\" --data-raw \"{}\" -o NUL \"http://127.0.0.1:%CONDUIT_HOOK_PORT%/hook?session=%CONDUIT_SESSION_ID%&event=%~1&key=%CONDUIT_HOOK_KEY%\" >NUL 2>NUL\r\nexit /b 0\r\n"
    }
    #[cfg(not(windows))]
    {
        "#!/bin/sh\n[ -n \"$CONDUIT_SESSION_ID\" ] || exit 0\n[ -n \"$CONDUIT_HOOK_PORT\" ] || exit 0\ncurl -s -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- \"http://127.0.0.1:$CONDUIT_HOOK_PORT/hook?session=$CONDUIT_SESSION_ID&event=$1&key=$CONDUIT_HOOK_KEY\" >/dev/null 2>&1 || true\n"
    }
}

/// A relay path as it goes into a hook command: forward slashes. cmd.exe and Git Bash both
/// run `"C:/x/conduit-hook.cmd"`, and unlike backslashes, forward slashes survive a shell
/// that drops the quotes (bash then reads `\U` as an escape and the path collapses to
/// `C:UsersX...`). Verified against both shells.
#[cfg(windows)]
fn relay_arg(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

/// Windows: the relay every Claude-style status hook calls (see `command`).
#[cfg(windows)]
pub fn hook_relay_path() -> std::path::PathBuf {
    crate::store::data_dir().join("conduit-hook.cmd")
}

/// Windows: the relay the blocking AskUserQuestion hook calls (see `ask_command`).
#[cfg(windows)]
pub fn ask_relay_path() -> std::path::PathBuf {
    crate::store::data_dir().join("conduit-ask.cmd")
}

/// Windows: the relay the blocking PermissionRequest hook calls (see `permission_command`).
#[cfg(windows)]
pub fn permission_relay_path() -> std::path::PathBuf {
    crate::store::data_dir().join("conduit-permission.cmd")
}

/// `conduit-hook.cmd <event> <fallback port>`. A `claude` that Conduit did not launch has
/// no CONDUIT_SESSION_ID, so it posts nothing at all rather than a sessionless event.
/// `-o NUL` keeps the server's reply out of the hook's stdout: for UserPromptSubmit and
/// SessionStart, Claude adds a hook's stdout to the model's context.
#[cfg(windows)]
const HOOK_RELAY_CMD: &str = "@echo off\r\nsetlocal\r\nif not defined CONDUIT_SESSION_ID exit /b 0\r\nset \"CONDUIT_RELAY_PORT=%~2\"\r\nif defined CONDUIT_HOOK_PORT set \"CONDUIT_RELAY_PORT=%CONDUIT_HOOK_PORT%\"\r\ncurl.exe -s -m 2 -o NUL -X POST -H \"Content-Type: application/json\" --data-binary @- \"http://127.0.0.1:%CONDUIT_RELAY_PORT%/hook?session=%CONDUIT_SESSION_ID%&event=%~1&key=%CONDUIT_HOOK_KEY%\" 2>NUL\r\nexit /b 0\r\n";

/// `conduit-ask.cmd <fallback port> <max seconds>`. Unlike the status relay its stdout
/// is the hook's answer, so curl writes it through; `-f` keeps an HTTP error silent.
#[cfg(windows)]
const ASK_RELAY_CMD: &str = "@echo off\r\nsetlocal\r\nif not defined CONDUIT_SESSION_ID exit /b 0\r\nset \"CONDUIT_RELAY_PORT=%~1\"\r\nif defined CONDUIT_HOOK_PORT set \"CONDUIT_RELAY_PORT=%CONDUIT_HOOK_PORT%\"\r\ncurl.exe -s -f -m %~2 -X POST -H \"Content-Type: application/json\" --data-binary @- \"http://127.0.0.1:%CONDUIT_RELAY_PORT%/ask?session=%CONDUIT_SESSION_ID%\" 2>NUL\r\nexit /b 0\r\n";

/// `conduit-permission.cmd <fallback port> <max seconds>`: `ASK_RELAY_CMD` with the
/// `/permission` route. Its stdout is the hook's decision, so curl writes it through.
#[cfg(windows)]
const PERMISSION_RELAY_CMD: &str = "@echo off\r\nsetlocal\r\nif not defined CONDUIT_SESSION_ID exit /b 0\r\nset \"CONDUIT_RELAY_PORT=%~1\"\r\nif defined CONDUIT_HOOK_PORT set \"CONDUIT_RELAY_PORT=%CONDUIT_HOOK_PORT%\"\r\ncurl.exe -s -f -m %~2 -X POST -H \"Content-Type: application/json\" --data-binary @- \"http://127.0.0.1:%CONDUIT_RELAY_PORT%/permission?session=%CONDUIT_SESSION_ID%\" 2>NUL\r\nexit /b 0\r\n";

/// Write every Windows relay, skipping the write when the file already matches. Called
/// before any hook settings that reference them are written, and once at startup.
#[cfg(windows)]
pub fn write_hook_relays() {
    for (path, body) in [
        (hook_relay_path(), HOOK_RELAY_CMD),
        (ask_relay_path(), ASK_RELAY_CMD),
        (permission_relay_path(), PERMISSION_RELAY_CMD),
    ] {
        if fs::read(&path).ok().as_deref() == Some(body.as_bytes()) {
            continue;
        }
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Err(e) = fs::write(&path, body) {
            crate::diag::warn("hooks", format!("could not write {}: {e}", path.display()));
        }
    }
}

pub fn write_codex_hook_relay() -> std::io::Result<()> {
    let path = codex_hook_relay_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, codex_hook_relay_contents())
}

/// Remove only Conduit's legacy Codex project hooks. Foreign hook entries and
/// unrelated JSON keys are preserved; malformed files are left untouched.
pub fn remove_codex_project_hooks(dir: &str) {
    let path = Path::new(dir).join(".codex/hooks.json");
    let Ok(data) = fs::read(&path) else { return };
    let Ok(mut root) = serde_json::from_slice::<Value>(&data) else {
        return;
    };
    let Some(obj) = root.as_object_mut() else {
        return;
    };
    let mut changed = false;
    if let Some(hooks) = obj.get_mut("hooks").and_then(Value::as_object_mut) {
        hooks.retain(|_, entries| {
            if let Some(array) = entries.as_array_mut() {
                let before = array.len();
                array.retain(|entry| !is_conduit_entry(entry));
                changed |= array.len() != before;
                !array.is_empty()
            } else {
                true
            }
        });
        if hooks.is_empty() {
            obj.remove("hooks");
        }
    }
    if !changed {
        return;
    }
    if obj.is_empty() {
        let _ = fs::remove_file(path);
    } else if let Ok(out) = serde_json::to_vec_pretty(&root) {
        let _ = fs::write(path, out);
    }
}

/// What a Claude `SessionStart` means for the session's tracked conversation.
#[derive(Debug, PartialEq, Eq)]
pub enum ClaudeConversationUpdate {
    /// Nothing moved (the payload names the conversation we already track, or no id).
    Keep,
    /// The session is back on its pinned id (e.g. `/resume` picked the original).
    Reset,
    /// The session moved to this conversation.
    Adopt(String),
}

/// Pure decision for the Claude `sessionstart` capture: `pinned` is Conduit's session id,
/// `captured` the currently tracked `agent_conversation_id`, `reported` the payload's
/// `session_id`. Deliberately NOT keyed on `source`: every source that changes the id
/// (`clear`, a `/resume` of another conversation, a fresh `startup` after a failed resume)
/// has to be followed, and the one that does not (`compact`, our own `--resume`) reports
/// the id we already hold.
pub fn claude_conversation_update(
    pinned: &str,
    captured: Option<&str>,
    reported: Option<&str>,
) -> ClaudeConversationUpdate {
    let Some(reported) = reported.map(str::trim).filter(|r| !r.is_empty()) else {
        return ClaudeConversationUpdate::Keep;
    };
    if reported == captured.unwrap_or(pinned) {
        ClaudeConversationUpdate::Keep
    } else if reported == pinned {
        ClaudeConversationUpdate::Reset
    } else {
        ClaudeConversationUpdate::Adopt(reported.to_string())
    }
}

/// Claude's profile = the original conduit_hook_entries, expressed as rows.
pub fn claude_profile() -> HooksProfile {
    HooksProfile {
        config_rel_path: ".claude/settings.local.json",
        structured_todos: true,
        rows: vec![
            HookRow {
                event: "PostToolUse",
                matcher: Some("TodoWrite"),
                verb: "todos",
            },
            HookRow {
                event: "PostToolUse",
                matcher: None,
                verb: "tooluse",
            },
            HookRow {
                event: "UserPromptSubmit",
                matcher: None,
                verb: "prompt",
            },
            HookRow {
                event: "Stop",
                matcher: None,
                verb: "stop",
            },
            // Fires INSTEAD of `Stop` when an API error (rate limit, auth, overload) ended the
            // turn (measured in claude 2.1.316: "Fire-and-forget"). Without it such a turn
            // never ended in Conduit's eyes; `fleet::apply_event` reads it as a failed turn.
            HookRow {
                event: "StopFailure",
                matcher: None,
                verb: "stopfailure",
            },
            HookRow {
                event: "Notification",
                matcher: None,
                verb: "notification",
            },
            HookRow {
                event: "PreToolUse",
                matcher: None,
                verb: "pretool",
            },
            HookRow {
                event: "PreToolUse",
                matcher: Some("AskUserQuestion"),
                verb: ASK_VERB,
            },
            // No matcher: questions are skipped server-side (`NOT_A_PERMISSION`), which
            // keeps the row generic and the rule in one testable place.
            HookRow {
                event: "PermissionRequest",
                matcher: None,
                verb: PERMISSION_VERB,
            },
            HookRow {
                event: "PreCompact",
                matcher: None,
                verb: "precompact",
            },
            HookRow {
                event: "SessionStart",
                matcher: None,
                verb: "sessionstart",
            },
            HookRow {
                event: "SessionEnd",
                matcher: None,
                verb: "sessionend",
            },
        ],
    }
}

/// Agents that choose their own conversation id and announce it in a `sessionstart` body,
/// so the next spawn can resume it. Claude is not here: its id is followed by
/// `claude_conversation_update`, which also has a pinned first id to reason about.
pub fn captures_conversation_from_sessionstart(agent: crate::agent::AgentId) -> bool {
    use crate::agent::AgentId;
    match agent {
        AgentId::CommandCode | AgentId::ConduitCode => true,
        AgentId::Claude
        | AgentId::Codex
        | AgentId::Gemini
        | AgentId::OpenCode
        | AgentId::Antigravity
        | AgentId::Hermes => false,
    }
}

/// Command Code's lifecycle profile.
///
/// Command Code implements Claude Code's hook SCHEMA -- same `hooks` object, same
/// `matcher`/`hooks[]` nesting, same stdin payload keys (`session_id`, `transcript_path`,
/// `cwd`, `hook_event_name`, `tool_name`, `tool_input`, `tool_response`) -- so the generic
/// installer and the platform-aware `command()` above carry over with no change at all.
///
/// It supports exactly FOUR events, and this profile lists exactly those four. Claude's
/// profile also installs `UserPromptSubmit`, `Notification`, `PreCompact` and `SessionEnd`;
/// writing those here would put keys into a user's settings file that Command Code will
/// never fire, which at best is litter in a file we do not own.
///
/// Two consequences of that smaller set are worth knowing rather than rediscovering:
///
/// - **No `prompt` verb**, so a session does not turn `running` the instant the user hits
///   enter -- it turns `running` at the first tool call. A turn that answers in prose and
///   touches no tool never reads as busy at all. That is a real gap, and the honest one:
///   inventing a synthetic prompt event would mean guessing.
/// - **No `notification` verb**, so Command Code sessions never raise the `needsInput`
///   badge. Its permission prompts are handled inside its own TUI.
///
/// `SessionStart` is load-bearing beyond status: its payload carries the session id Command
/// Code chose for itself, which is the only way to resume it later (there is no
/// `--session-id` to pin one up front). See `CommandCodeAdapter::build_invocation`.
///
/// Written to `settings.local.json`, not `settings.json`, for the same reason Claude's is:
/// the non-local file is the one a team commits.
pub fn command_code_profile() -> HooksProfile {
    HooksProfile {
        config_rel_path: ".commandcode/settings.local.json",
        // Command Code's todo list is a TUI affordance (`/todos`), not a tool call with a
        // `todos` array in its input, so there is nothing for the todos panel to read.
        structured_todos: false,
        rows: vec![
            HookRow {
                event: "PreToolUse",
                matcher: None,
                verb: "pretool",
            },
            HookRow {
                event: "PostToolUse",
                matcher: None,
                verb: "tooluse",
            },
            HookRow {
                event: "Stop",
                matcher: None,
                verb: "stop",
            },
            HookRow {
                event: "SessionStart",
                matcher: None,
                verb: "sessionstart",
            },
        ],
    }
}

/// Single source of truth for the (event, entries) Conduit installs. Used by both the
/// project-file installer and the `--settings` writer so worktree and normal sessions
/// get identical hook behavior.
fn conduit_hook_entries(port: u16) -> Vec<(&'static str, Vec<Value>)> {
    entries_for(&claude_profile().rows, port)
}

/// Whether writing an agent config under `dir` would land in that agent's USER-level
/// settings instead of a project's.
///
/// Every profile path here is `<dir>/<agent config dir>/settings.local.json`, which is a
/// per-project file for every `dir` but one: at `$HOME` it is the exact path the agent
/// reads as its user-level settings, so the hooks apply to EVERY project on the machine.
/// Opening `~` as a Conduit project is all it takes, and the result outlives the session —
/// the file stays behind, and every `claude` on the box (plain terminal, another IDE, a
/// different app entirely) starts POSTing to Conduit's hook port.
///
/// Pure, and takes `home` as an argument, so the guard is testable without touching the
/// developer's real home directory. Compared by path COMPONENTS, which normalizes away a
/// trailing separator and a redundant `.`.
pub fn is_user_config_root(dir: &Path, home: Option<&Path>) -> bool {
    home.is_some_and(|h| h.components().eq(dir.components()))
}

/// Generalized installer: write the profile's hooks into <dir>/<config_rel_path>,
/// backing up once, preserving foreign keys, idempotent (same as `install`).
pub fn install_profile(dir: &str, port: u16, profile: &HooksProfile) {
    install_profile_at(dir, port, profile, dirs::home_dir().as_deref());
}

/// `install_profile` with the home directory injected, so the user-settings guard can be
/// tested against a temp dir rather than the real `$HOME`.
fn install_profile_at(dir: &str, port: u16, profile: &HooksProfile, home: Option<&Path>) {
    #[cfg(windows)]
    write_hook_relays();
    if is_user_config_root(Path::new(dir), home) {
        // Refusing costs this project its status dots. Installing costs the whole machine:
        // every agent session anywhere starts firing Conduit's hooks. The receiver drops
        // events for sessions it does not own (see the hook listener), so this is belt and
        // braces -- but the braces are what stop the user's global settings being written.
        crate::diag::warn(
            "hooks",
            format!("refusing to install into {dir}: that is the agent's user-level settings root"),
        );
        return;
    }
    let path = Path::new(dir).join(profile.config_rel_path);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let mut root: Value = json!({});
    if let Ok(data) = fs::read(&path) {
        if let Ok(parsed) = serde_json::from_slice::<Value>(&data) {
            root = parsed;
            let backup = path.with_extension("json.conduit-backup");
            if !backup.exists() {
                let _ = fs::write(&backup, &data);
            }
        }
    }
    if !root.is_object() {
        root = json!({});
    }
    let Some(obj) = root.as_object_mut() else {
        return;
    };
    let mut hooks = obj
        .get("hooks")
        .and_then(|h| h.as_object())
        .cloned()
        .unwrap_or_default();
    for (event, entries) in entries_for(&profile.rows, port) {
        let merged = merged(hooks.get(event), entries);
        hooks.insert(event.to_string(), merged);
    }
    obj.insert("hooks".into(), Value::Object(hooks));
    if let Ok(out) = serde_json::to_vec_pretty(&root) {
        let _ = fs::write(&path, out);
    }
}

/// Write Conduit's hooks into <dir>/.claude/settings.local.json.
/// Ports HooksInstaller.swift: backs up once, preserves non-hook keys, and is
/// idempotent (our prior entries are stripped before re-adding).
/// Production spawns via `install_profile(&claude_profile())`; this Claude-scoped
/// wrapper is retained for the hooks regression tests.
#[allow(dead_code)]
pub fn install(dir: &str, port: u16) {
    install_profile(dir, port, &claude_profile());
}

/// Absolute path of the endpoint file — the one indirection that keeps a long-lived
/// session's hooks pointed at a live listener.
///
/// It lives in the DATA DIR, not a machine-stable path like `~/.conduit/`. That is
/// deliberate: `CONDUIT_DATA_DIR_NAME` is how a dev build is isolated from the installed
/// app, and a shared path would let whichever one booted last capture the other's
/// sessions. Each install publishes its own port and each session points at its own
/// install's file.
pub fn endpoint_file_path() -> std::path::PathBuf {
    crate::store::data_dir().join("hook-endpoint.sh")
}

/// Write `<dataDir>/hook-endpoint.sh` with the port the listener actually bound to.
///
/// The file is one `KEY=value` line — it is *sourced* by the hook command, never
/// executed, so it carries no shebang and no export. Rewritten on every boot, which is
/// what makes it the freshest of the three places a port is recorded (see `command`).
///
/// Best-effort: a data dir that cannot be written leaves the hook command falling back
/// to exactly today's behavior.
pub fn write_endpoint_file(port: u16) {
    let path = endpoint_file_path();
    if let Err(e) = fs::write(&path, format!("CONDUIT_HOOK_PORT={port}\n")) {
        crate::diag::error("hooks", format!("could not write hook endpoint file: {e}"));
    }
}

/// A settings object containing only Conduit's hooks, for `claude --settings <file>`.
fn settings_value(port: u16) -> Value {
    let mut hooks = serde_json::Map::new();
    for (event, entries) in conduit_hook_entries(port) {
        hooks.insert(event.to_string(), Value::Array(entries));
    }
    json!({ "hooks": Value::Object(hooks) })
}

/// Write Conduit's hooks to a settings file in the app data dir and return its path.
/// Worktree sessions pass this via `claude --settings`, since a worktree is a separate
/// working tree that doesn't see the project's settings.local.json.
pub fn write_settings_file(port: u16) -> Option<String> {
    // `store::data_dir()` rather than a hardcoded "ConduitTauri": this file used to
    // ignore CONDUIT_DATA_DIR_NAME, so a dev build wrote its settings over the installed
    // app's — the same data-dir isolation the endpoint file above depends on.
    #[cfg(windows)]
    write_hook_relays();
    let base = crate::store::data_dir();
    let path = base.join("conduit-hooks.json");
    let data = serde_json::to_vec_pretty(&settings_value(port)).ok()?;
    fs::write(&path, data).ok()?;
    Some(path.to_string_lossy().into_owned())
}

/// A Claude session's own `--settings` file (memory stage 3): what `base` holds (the hooks or
/// Agent Teams file the spawn chose, or nothing) plus `permissions.deny` rules that keep the
/// file tools out of `trees` and `files`. Existing deny rules are kept. 0600. With nothing to
/// deny, `base` is returned unchanged and no file is written.
pub fn write_session_settings(
    session_id: &str,
    base: Option<&str>,
    trees: &[String],
    files: &[String],
) -> Option<String> {
    write_session_settings_in(&crate::store::data_dir(), session_id, base, trees, files)
}

pub fn write_session_settings_in(
    dir: &Path,
    session_id: &str,
    base: Option<&str>,
    trees: &[String],
    files: &[String],
) -> Option<String> {
    if trees.is_empty() && files.is_empty() {
        return base.map(str::to_string);
    }
    let mut value: Value = base
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    let mut deny: Vec<Value> = value
        .get("permissions")
        .and_then(|p| p.get("deny"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for t in trees {
        let p = crate::root_chat::permission_path(t);
        // Read rules cover every file-reading tool; Claude warns that Glob(path) and
        // Grep(path) rules are never matched (measured, claude 2.1.353, memory stage 3).
        deny.push(json!(format!("Read({p}/**)")));
    }
    for f in files {
        deny.push(json!(format!(
            "Read({})",
            crate::root_chat::permission_path(f)
        )));
    }
    if !value["permissions"].is_object() {
        value["permissions"] = json!({});
    }
    value["permissions"]["deny"] = Value::Array(deny);
    let path = dir.join(format!("session-settings-{session_id}.json"));
    let bytes = serde_json::to_vec_pretty(&value).ok()?;
    crate::machines::write_private(&path, &bytes, 0o600).ok()?;
    Some(path.to_string_lossy().into_owned())
}

/// Read the live port from the endpoint file, if there is one, before a POSIX hook posts.
///
/// The file is sourced in a SUBSHELL first and only for real if that succeeded. On a POSIX
/// `sh` -- dash, which is `/bin/sh` on Debian and Ubuntu -- a syntax error in a `.`-sourced
/// file is fatal to the whole non-interactive shell (exit 2), and exit 2 from a
/// `UserPromptSubmit` hook BLOCKS the prompt. bash, macOS's `sh`, carries on, which is why
/// this only ever showed on Linux. A corrupt file now falls through to the baked-in port.
#[cfg(not(windows))]
const ENDPOINT_PRELUDE: &str =
    "[ -n \"$CONDUIT_HOOK_ENDPOINT\" ] && [ -r \"$CONDUIT_HOOK_ENDPOINT\" ] \
     && ( . \"$CONDUIT_HOOK_ENDPOINT\" ) >/dev/null 2>&1 && . \"$CONDUIT_HOOK_ENDPOINT\";";

/// The settings that make a Claude session an Agent Teams lead.
///
/// Both keys travel in a `--settings` file rather than the spawn environment or a flag:
/// a settings file crosses the tmux server boundary (which `cmd.env` does not) and needs
/// no Windows arm, and `--settings` outranks the user's own settings.json.
///
/// `teammateMode` is pinned to `in-process` on purpose. Conduit runs every session inside
/// tmux, and Claude's `auto` mode answers "am I in tmux?" by splitting teammates into
/// panes of THAT tmux session -- inside one Conduit terminal, under Conduit's own mouse
/// bindings, sized for one program. A user whose settings.json says `auto` would get
/// exactly that without this key.
fn agent_teams_settings() -> Value {
    json!({
        "env": { "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "1" },
        "teammateMode": "in-process",
    })
}

/// Write the `--settings` file for an Agent Teams session and return its path.
/// `with_hooks` = the session would otherwise have been handed `write_settings_file`'s
/// hooks file (a worktree session): `--settings` takes ONE file, so this one must carry
/// those hooks too or the session goes silent. The two variants have fixed contents, so
/// they are two fixed files, not one per session.
pub fn write_agent_teams_settings_file(port: u16, with_hooks: bool) -> Option<String> {
    let (name, mut value) = if with_hooks {
        #[cfg(windows)]
        write_hook_relays();
        ("conduit-hooks-teams.json", settings_value(port))
    } else {
        ("conduit-teams.json", json!({}))
    };
    if let (Some(dst), Value::Object(src)) = (value.as_object_mut(), agent_teams_settings()) {
        dst.extend(src);
    }
    let path = crate::store::data_dir().join(name);
    let data = serde_json::to_vec_pretty(&value).ok()?;
    fs::write(&path, data).ok()?;
    Some(path.to_string_lossy().into_owned())
}

/// A command hook that pipes the event JSON (stdin) to Conduit's server, tagged
/// with this session via env vars resolved at run time.
fn command(event: &str, port: u16) -> Value {
    // Windows: the command is only a call to a generated relay script (`hook_relay_path`).
    //
    // It used to be inline cmd syntax -- `curl ... "...?session=%CONDUIT_SESSION_ID%..."
    // >NUL 2>&1 || ver >NUL` -- on the assumption that claude runs hook commands through
    // cmd.exe. It runs them through Git Bash. Bash never expands `%VAR%`, so every event
    // reached the listener as `session=%CONDUIT_SESSION_ID%`, which the provenance gate
    // drops: no status, no to-dos, no conversation capture, and a quit guard that could not
    // see a working agent. And bash's `>NUL` writes a FILE named NUL into the agent's cwd,
    // which is where the stray `NUL` files (containing the server's `ok`) came from.
    //
    // A quoted path plus plain arguments is the one shape cmd.exe and bash parse alike,
    // and inside the relay cmd's own rules apply again: `%VAR%` expands and `NUL` is the
    // device. The baked port is the fallback; the relay prefers the session's
    // CONDUIT_HOOK_PORT.
    #[cfg(windows)]
    let cmd = format!("\"{}\" {event} {port}", relay_arg(&hook_relay_path()));
    // POSIX: source the endpoint file first, so the port is resolved at HOOK time rather
    // than at spawn time. Three layers, freshest first:
    //
    //   1. CONDUIT_HOOK_PORT from the sourced endpoint file — rewritten every boot, so
    //      always current.
    //   2. CONDUIT_HOOK_PORT from the session env — correct when the session spawned.
    //   3. The literal baked here — correct when the hook was installed.
    //
    // Each layer is a strictly better guess than the one under it, and a layer that is
    // absent falls through rather than erroring. Without layer 1, a session that outlives
    // an app restart onto a different port in 8423..=8443 posts into a closed socket, and
    // `|| true` swallows it: status, to-dos, and usage stop updating with nothing logged.
    // That is invisible today only because a restart also respawns every session — it
    // stops being invisible the moment a session can survive one (tmux persistence).
    //
    // The leading `[ … ] && … ;` is a statement, not a guard on the curl: an unset or
    // unreadable endpoint leaves it false and the POST still runs, byte-for-byte as before.
    #[cfg(not(windows))]
    let cmd = {
        let url = format!(
            "http://127.0.0.1:${{CONDUIT_HOOK_PORT:-{port}}}/hook?session=${{CONDUIT_SESSION_ID:-unknown}}&event={event}&key=${{CONDUIT_HOOK_KEY:-}}"
        );
        format!(
            "{ENDPOINT_PRELUDE} \
             curl -s -m 2 -X POST -H \"Content-Type: application/json\" --data-binary @- \"{url}\" >/dev/null 2>&1 || true"
        )
    };
    json!({ "type": "command", "command": cmd })
}

/// The blocking `AskUserQuestion` hook. Unlike `command`, its stdout is NOT discarded:
/// `/ask`'s response body IS the hook output Claude reads (allow + answers, or `{}`).
/// `-f` makes an HTTP error print nothing, and `|| true` swallows a dead socket, so every
/// failure reaches Claude as empty output -- the normal menu. `-m` and the entry's
/// `timeout` are the outer two of the three ceilings `asks.rs` pins.
fn ask_command(port: u16) -> Value {
    let max = crate::asks::ASK_CURL_MAX_SECS;
    // Same reason as `command`: route through a relay so the shell running the hook
    // (bash, in practice) cannot mangle `%VAR%` or turn a redirect into a file.
    #[cfg(windows)]
    let cmd = format!("\"{}\" {port} {max}", relay_arg(&ask_relay_path()));
    #[cfg(not(windows))]
    let cmd = {
        let url = format!(
            "http://127.0.0.1:${{CONDUIT_HOOK_PORT:-{port}}}/ask?session=${{CONDUIT_SESSION_ID:-unknown}}"
        );
        format!(
            "{ENDPOINT_PRELUDE} \
             curl -s -f -m {max} -X POST -H \"Content-Type: application/json\" --data-binary @- \"{url}\" 2>/dev/null || true"
        )
    };
    json!({ "type": "command", "command": cmd, "timeout": crate::asks::ASK_HOOK_TIMEOUT_SECS })
}

/// The blocking `PermissionRequest` hook: `ask_command`'s shape on the `/permission` route
/// with its own ceilings (`broker::PERMISSION_*`). Every failure prints nothing, which
/// Claude reads as "no decision" -- its own dialog stays up.
fn permission_command(port: u16) -> Value {
    let max = crate::broker::PERMISSION_CURL_MAX_SECS;
    #[cfg(windows)]
    let cmd = format!("\"{}\" {port} {max}", relay_arg(&permission_relay_path()));
    #[cfg(not(windows))]
    let cmd = {
        let url = format!(
            "http://127.0.0.1:${{CONDUIT_HOOK_PORT:-{port}}}/permission?session=${{CONDUIT_SESSION_ID:-unknown}}"
        );
        format!(
            "{ENDPOINT_PRELUDE} \
             curl -s -f -m {max} -X POST -H \"Content-Type: application/json\" --data-binary @- \"{url}\" 2>/dev/null || true"
        )
    };
    json!({ "type": "command", "command": cmd, "timeout": crate::broker::PERMISSION_HOOK_TIMEOUT_SECS })
}

/// Strip any prior Conduit entries (idempotent), then append ours.
fn merged(existing: Option<&Value>, entries: Vec<Value>) -> Value {
    let mut array: Vec<Value> = existing
        .and_then(|e| e.as_array())
        .cloned()
        .unwrap_or_default();
    array.retain(|entry| !is_conduit_entry(entry));
    array.extend(entries);
    Value::Array(array)
}

/// Does this settings entry belong to Conduit?
///
/// The marker is the ROUTING PATH, not the bare variable name. `CONDUIT_SESSION_ID` on
/// its own would also match a foreign tool that legitimately reads Conduit's variable,
/// and matching it would delete that tool's hook from any event we both subscribe to.
/// `/hook?session=` plus the variable is unmistakably ours.
///
/// Both currently shipped command formats contain this substring, so the tighter matcher
/// still recognizes entries written by older Conduit versions — which is what keeps
/// `install` replacing them rather than stacking a second copy on upgrade.
fn is_conduit_entry(entry: &Value) -> bool {
    // Every shipped form, on every platform: a settings file can carry entries a
    // different build wrote (a synced dotfile, the Codex PowerShell relay), and each must
    // still be recognized as ours so an install replaces it instead of stacking a copy.
    const MARKERS: [&str; 12] = [
        "conduit-hook.cmd\"",
        "conduit-ask.cmd\"",
        "conduit-permission.cmd\"",
        "/hook?session=%CONDUIT_SESSION_ID%",
        "/ask?session=%CONDUIT_SESSION_ID%",
        "/permission?session=%CONDUIT_SESSION_ID%",
        "/hook?session=${CONDUIT_SESSION_ID",
        "/ask?session=${CONDUIT_SESSION_ID",
        "/permission?session=${CONDUIT_SESSION_ID",
        "/hook?session=$env:CONDUIT_SESSION_ID",
        "/ask?session=$env:CONDUIT_SESSION_ID",
        "/permission?session=$env:CONDUIT_SESSION_ID",
    ];

    entry
        .get("hooks")
        .and_then(|h| h.as_array())
        .map(|hooks| {
            hooks.iter().any(|h| {
                h.get("command")
                    .and_then(|c| c.as_str())
                    .map(|c| MARKERS.iter().any(|m| c.contains(m)))
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {

    #[test]
    fn the_memory_context_is_written_once() {
        let d = settings_tmp();
        let wt = d.to_str().unwrap();
        write_memory_context(wt);
        write_memory_context(wt);
        let text = std::fs::read_to_string(d.join("AGENTS.md")).unwrap();
        assert_eq!(text.matches("## Memory").count(), 1, "{text}");
        assert!(text.contains(crate::memory_brief::BRIEF_POINTER), "{text}");
        let _ = std::fs::remove_dir_all(&d);
    }

    fn settings_tmp() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("ssettings-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn session_settings_keep_the_hooks_and_add_the_denies() {
        let d = settings_tmp();
        let base = d.join("base.json");
        std::fs::write(
            &base,
            r#"{"hooks":{"Stop":[]},"permissions":{"deny":["Bash(rm:*)"]}}"#,
        )
        .unwrap();
        let path = write_session_settings_in(
            &d,
            "s1",
            Some(base.to_str().unwrap()),
            &["/x/tree".into()],
            &["/x/file.jsonl".into()],
        )
        .unwrap();
        assert!(path.ends_with("session-settings-s1.json"), "{path}");
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert!(v["hooks"]["Stop"].is_array());
        let deny: Vec<String> = serde_json::from_value(v["permissions"]["deny"].clone()).unwrap();
        assert!(deny.contains(&"Bash(rm:*)".to_string()), "{deny:?}");
        // Claude spells an absolute path with a leading `//` (`root_chat::permission_path`).
        for rule in ["Read(//x/tree/**)", "Read(//x/file.jsonl)"] {
            assert!(deny.contains(&rule.to_string()), "{rule} in {deny:?}");
        }
        assert!(!deny
            .iter()
            .any(|d| d.starts_with("Glob(") || d.starts_with("Grep(")));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn no_denies_returns_the_base_path() {
        let d = settings_tmp();
        assert_eq!(
            write_session_settings_in(&d, "s1", Some("/b.json"), &[], &[]),
            Some("/b.json".to_string())
        );
        assert_eq!(write_session_settings_in(&d, "s1", None, &[], &[]), None);
        assert!(!d.join("session-settings-s1.json").exists());
        let _ = std::fs::remove_dir_all(&d);
    }
    use super::*;

    #[test]
    fn an_unkeyed_post_never_carries_a_result_or_a_note() {
        for verb in KEYED_ONLY_VERBS {
            assert!(!hook_post_admitted(false, false, false, verb), "{verb}");
            assert!(hook_post_admitted(true, false, false, verb), "{verb}");
        }
    }

    #[test]
    fn a_session_that_proved_its_key_takes_no_unkeyed_post() {
        for verb in ["prompt", "stop", "sessionstart", "report", "tooluse"] {
            // Never keyed (an older build's session): status still moves.
            assert!(hook_post_admitted(false, false, false, verb), "{verb}");
            // Keyed once: the id alone buys nothing.
            assert!(!hook_post_admitted(false, true, false, verb), "{verb}");
            assert!(hook_post_admitted(true, true, false, verb), "{verb}");
        }
    }

    #[test]
    fn a_wrong_key_is_refused_even_before_the_session_shows_its_own() {
        for verb in ["prompt", "stop", "sessionstart", "report", "tooluse"] {
            assert!(!hook_post_admitted(false, false, true, verb), "{verb}");
            assert!(!hook_post_admitted(false, true, true, verb), "{verb}");
        }
        let k = crate::url_key::key(crate::url_key::HOOK, "s1");
        assert!(wrong_key(
            "s1",
            Some(&crate::url_key::key(crate::url_key::HOOK, "s2"))
        ));
        assert!(!wrong_key("s1", Some(&k)));
        assert!(!wrong_key("s1", None));
        assert!(!wrong_key("s1", Some("")));
        // A relay whose variable was never set sends its own name: that is no key.
        assert!(!wrong_key("s1", Some("%CONDUIT_HOOK_KEY%")));
        assert!(!wrong_key("s1", Some("$CONDUIT_HOOK_KEY")));
        // The screen watcher's own scope is not wrong.
        assert!(!wrong_key(
            "s1",
            Some(&crate::url_key::key(crate::url_key::HOOK_INTERNAL, "s1"))
        ));
    }

    #[test]
    fn only_a_body_tiny_http_already_holds_is_read_on_the_accept_loop() {
        assert!(body_is_buffered(Some(0), false));
        assert!(body_is_buffered(Some(1024), false));
        // Read on demand from the socket: a client can stall these.
        assert!(!body_is_buffered(Some(1025), false));
        assert!(!body_is_buffered(Some(10), true));
        assert!(!body_is_buffered(None, false));
    }

    #[test]
    fn the_key_is_read_from_the_address() {
        assert_eq!(
            query_value("/hook?session=a&event=stop&key=abc", "key").as_deref(),
            Some("abc")
        );
        assert_eq!(
            query_value("/hook?session=a&event=stop&key=", "key").as_deref(),
            Some("")
        );
        assert_eq!(query_value("/hook?session=a", "key"), None);
    }

    #[test]
    fn every_hook_command_sends_the_session_key() {
        // POSIX: inline in the command. Windows: the command only calls the relay script,
        // and the relay carries the key.
        #[cfg(not(windows))]
        assert!(command("stop", 8423)
            .to_string()
            .contains("&key=${CONDUIT_HOOK_KEY:-}"));
        #[cfg(windows)]
        assert!(HOOK_RELAY_CMD.contains("&key=%CONDUIT_HOOK_KEY%"));
        assert!(opencode_plugin_js(8423).contains("\"&key=\" + KEY"));
    }
    use crate::agent::ProviderAdapter;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU32, Ordering};

    /// What marks a status-hook command as Conduit's on this platform.
    #[cfg(windows)]
    const OUR_HOOK_MARK: &str = "conduit-hook.cmd";
    #[cfg(not(windows))]
    const OUR_HOOK_MARK: &str = "CONDUIT_SESSION_ID";

    /// Whether a status-hook command routes `event` for the running session: inline URL
    /// parameters on POSIX, relay arguments on Windows (the relay expands the session id).
    fn carries_route(cmd: &str, event: &str) -> bool {
        #[cfg(windows)]
        {
            cmd.contains(&format!("conduit-hook.cmd\" {event} "))
        }
        #[cfg(not(windows))]
        {
            cmd.contains(&format!("event={event}")) && cmd.contains("CONDUIT_SESSION_ID")
        }
    }

    #[test]
    fn a_request_with_an_origin_header_is_a_browser_whatever_its_case() {
        assert!(is_browser_request(["Host", "Origin"].into_iter()));
        assert!(is_browser_request(["origin"].into_iter()));
        assert!(is_browser_request(["ORIGIN"].into_iter()));
        // curl, and an agent's own client: no Origin.
        assert!(!is_browser_request(
            ["Host", "User-Agent", "Content-Type"].into_iter()
        ));
        assert!(!is_browser_request(std::iter::empty()));
    }

    /// The bug the relay exists for: claude runs hooks through Git Bash, where `%VAR%` is
    /// never expanded and `>NUL` creates a file. The command itself must carry neither, and
    /// the relay must do both in cmd's own syntax.
    #[cfg(windows)]
    #[test]
    fn windows_hook_commands_are_shell_neutral() {
        for (_event, list) in entries_for(&claude_profile().rows, 8423) {
            for e in list {
                let cmd = e["hooks"][0]["command"].as_str().unwrap().to_string();
                for forbidden in ["%CONDUIT", ">NUL", "2>NUL", "||", "\\"] {
                    assert!(!cmd.contains(forbidden), "{forbidden:?} in {cmd}");
                }
                assert!(cmd.starts_with('"'), "relay path must be quoted: {cmd}");
            }
        }
        assert!(HOOK_RELAY_CMD.contains("session=%CONDUIT_SESSION_ID%&event=%~1"));
        assert!(
            HOOK_RELAY_CMD.contains("-o NUL"),
            "the reply must never reach the model"
        );
        assert!(HOOK_RELAY_CMD.contains("if not defined CONDUIT_SESSION_ID exit /b 0"));
        assert!(HOOK_RELAY_CMD.ends_with("exit /b 0\r\n"));
        assert!(ASK_RELAY_CMD.ends_with("exit /b 0\r\n"));
        // The permission row goes through its own relay, with the same guards.
        let perm = entries_for(&claude_profile().rows, 8423)
            .into_iter()
            .find(|(event, _)| *event == "PermissionRequest")
            .expect("a PermissionRequest row");
        let cmd = perm.1[0]["hooks"][0]["command"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(cmd.contains("conduit-permission.cmd\" 8423 "), "{cmd}");
        assert!(PERMISSION_RELAY_CMD.contains("if not defined CONDUIT_SESSION_ID exit /b 0"));
        assert!(PERMISSION_RELAY_CMD.contains("/permission?session=%CONDUIT_SESSION_ID%"));
        assert!(PERMISSION_RELAY_CMD.ends_with("exit /b 0\r\n"));
    }

    #[test]
    fn relay_commands_are_recognized_as_ours() {
        let ours = json!({"hooks": [{"type": "command",
            "command": "\"C:/Users/x/AppData/Roaming/ConduitTauri/conduit-hook.cmd\" stop 8423"}]});
        let ask = json!({"hooks": [{"type": "command",
            "command": "\"C:/Users/x/AppData/Roaming/ConduitTauri/conduit-ask.cmd\" 8423 40"}]});
        let perm = json!({"hooks": [{"type": "command",
            "command": "\"C:/Users/x/AppData/Roaming/ConduitTauri/conduit-permission.cmd\" 8423 330"}]});
        let posix_perm = json!({"hooks": [{"type": "command",
            "command": "curl -s -f -m 330 \"http://127.0.0.1:${CONDUIT_HOOK_PORT:-8423}/permission?session=${CONDUIT_SESSION_ID:-unknown}\""}]});
        assert!(is_conduit_entry(&perm) && is_conduit_entry(&posix_perm));
        let foreign = json!({"hooks": [{"type": "command", "command": "my-hook.cmd stop"}]});
        assert!(is_conduit_entry(&ours));
        assert!(is_conduit_entry(&ask));
        assert!(!is_conduit_entry(&foreign));
    }

    #[test]
    fn codex_overrides_are_per_launch_and_guard_missing_session() {
        let rows = crate::agent::CodexAdapter.hooks_profile().unwrap().rows;
        let flags = codex_hook_overrides(&rows);
        let start = flags
            .iter()
            .find(|f| f.starts_with("hooks.SessionStart="))
            .unwrap();
        #[cfg(windows)]
        assert!(start.contains("commandWindows="));
        assert!(start.contains("CONDUIT_CODEX_HOOK_RELAY"));
        #[cfg(windows)]
        {
            assert!(start.contains("& $env:CONDUIT_CODEX_HOOK_RELAY"));
            assert!(!start.contains('"'), "cmd.exe splits quoted -c values");
        }
        assert!(!start.contains("8423"));
        assert!(flags.iter().map(String::len).sum::<usize>() * 2 < 3_500);
        let relay = codex_hook_relay_contents();
        assert!(relay.contains("CONDUIT_SESSION_ID"));
        #[cfg(windows)]
        {
            assert!(relay.contains("exit /b 0"));
            assert!(relay.contains("curl.exe"));
        }
        #[cfg(not(windows))]
        assert!(relay.contains("exit 0"));
    }

    #[cfg(windows)]
    #[test]
    fn codex_windows_relay_runs_in_powershell_5_and_7() {
        use std::process::{Command, Stdio};
        use std::time::Duration;

        let dir = fresh_test_dir("codex relay with spaces");
        let relay = dir.join("codex-hook-relay.cmd");
        fs::write(&relay, codex_hook_relay_contents()).unwrap();
        let start = codex_hook_overrides(&crate::agent::CodexAdapter.hooks_profile().unwrap().rows)
            .into_iter()
            .find(|flag| flag.starts_with("hooks.SessionStart="))
            .unwrap();
        let windows = start.split_once("commandWindows=").unwrap().1;
        let command = windows.split('\'').nth(1).unwrap();
        for shell in ["pwsh", "powershell.exe"] {
            let no_session = Command::new(shell)
                .args(["-NoProfile", "-Command", command])
                .env("CONDUIT_CODEX_HOOK_RELAY", &relay)
                .env_remove("CONDUIT_SESSION_ID")
                .env_remove("CONDUIT_HOOK_PORT")
                .output()
                .unwrap();
            assert!(no_session.status.success(), "{no_session:?}");
            let no_port = Command::new(shell)
                .args(["-NoProfile", "-Command", command])
                .env("CONDUIT_CODEX_HOOK_RELAY", &relay)
                .env("CONDUIT_SESSION_ID", "session-1")
                .env_remove("CONDUIT_HOOK_PORT")
                .output()
                .unwrap();
            assert!(no_port.status.success(), "{no_port:?}");

            let server = Server::http("127.0.0.1:0").unwrap();
            let port = server.server_addr().to_ip().unwrap().port();
            let receiver = thread::spawn(move || {
                let mut request = server
                    .recv_timeout(Duration::from_secs(5))
                    .unwrap()
                    .unwrap();
                let url = request.url().to_owned();
                let mut body = String::new();
                request.as_reader().read_to_string(&mut body).unwrap();
                request.respond(Response::from_string("ok")).unwrap();
                (url, body)
            });
            let mut sent = Command::new(shell)
                .args(["-NoProfile", "-Command", command])
                .env("CONDUIT_CODEX_HOOK_RELAY", &relay)
                .env("CONDUIT_SESSION_ID", "session-1")
                .env("CONDUIT_HOOK_KEY", "k1")
                .env("CONDUIT_HOOK_PORT", port.to_string())
                // Match Codex's hook runner: the parent keeps stdin open until the
                // child exits. A relay that reads @- cannot finish in this setup.
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            let status = loop {
                if let Some(status) = sent.try_wait().unwrap() {
                    break status;
                }
                if std::time::Instant::now() >= deadline {
                    let _ = sent.kill();
                    panic!("relay waited for stdin EOF");
                }
                thread::sleep(Duration::from_millis(20));
            };
            assert!(status.success(), "{status:?}");
            assert_eq!(
                receiver.join().unwrap(),
                (
                    "/hook?session=session-1&event=sessionstart&key=k1".to_string(),
                    "{}".to_string()
                )
            );
        }
    }

    #[test]
    fn codex_cleanup_preserves_foreign_hooks_and_keys() {
        let dir = fresh_test_dir("codex_cleanup");
        let path = dir.join(".codex/hooks.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, serde_json::to_vec(&json!({
            "description": "kept",
            "hooks": {"Stop": [
                {"hooks": [{"type": "command", "command": "curl http://127.0.0.1:8423/hook?session=%CONDUIT_SESSION_ID%&event=stop"}]},
                {"hooks": [{"type": "command", "command": "echo foreign"}]}
            ]}
        })).unwrap()).unwrap();
        remove_codex_project_hooks(dir.to_str().unwrap());
        let after: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(after["description"], "kept");
        assert_eq!(after["hooks"]["Stop"].as_array().unwrap().len(), 1);
        remove_codex_project_hooks(dir.to_str().unwrap());
        assert_eq!(
            after,
            serde_json::from_slice::<Value>(&fs::read(path).unwrap()).unwrap()
        );
    }

    #[test]
    fn codex_cleanup_removes_file_when_only_our_hooks_remain() {
        let dir = fresh_test_dir("codex_cleanup_only_ours");
        let path = dir.join(".codex/hooks.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            &path,
            serde_json::to_vec(&json!({
                "hooks": {"Stop": [{"hooks": [{"type": "command", "command":
                    "curl http://127.0.0.1:8423/hook?session=%CONDUIT_SESSION_ID%&event=stop"}]}]}
            }))
            .unwrap(),
        )
        .unwrap();
        remove_codex_project_hooks(dir.to_str().unwrap());
        assert!(!path.exists());
    }

    #[test]
    fn publishes_event_to_bus() {
        let bus = HookBus::default();
        let (_id, rx) = bus.subscribe();
        forward_to_bus(
            &bus,
            Some("s1".to_string()),
            "pretool".to_string(),
            serde_json::json!({ "tool_name": "Bash" }),
        );
        let got = rx.recv().unwrap();
        assert_eq!(got.session, "s1");
        assert_eq!(got.event, "pretool");
        assert_eq!(got.body["tool_name"], "Bash");
    }

    #[test]
    fn forward_skips_when_no_session() {
        let bus = HookBus::default();
        let (_id, rx) = bus.subscribe();
        forward_to_bus(&bus, None, "stop".to_string(), serde_json::Value::Null);
        assert!(rx.try_recv().is_err());
    }

    // ---- endpoint indirection -------------------------------------------------
    //
    // The port lives in three places, and only the endpoint file is refreshed on every
    // boot. These tests pin the resolution ORDER, because getting it backwards would
    // look correct in every situation except the one the feature exists for.

    #[cfg(not(windows))]
    mod endpoint {
        use super::*;
        use std::process::{Command, Stdio};

        /// A scratch dir holding a fake `curl` that records the URL it was called with,
        /// so the generated hook command can be executed for real under `sh`.
        struct Harness {
            dir: PathBuf,
        }

        impl Harness {
            fn new(tag: &str) -> Self {
                let dir = fresh_test_dir(&format!("endpoint_{tag}"));
                let curl = dir.join("curl");
                // Consume stdin (the command pipes the hook payload in via `@-`), then
                // record the last argument that looks like our URL.
                fs::write(
                    &curl,
                    "#!/bin/sh\ncat >/dev/null\nfor a in \"$@\"; do case \"$a\" in \
                     http://*) printf '%s' \"$a\" > \"$(dirname \"$0\")/url\";; esac; done\n",
                )
                .unwrap();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(&curl, fs::Permissions::from_mode(0o755)).unwrap();
                }
                Harness { dir }
            }

            /// Run the generated hook command under `sh` with our fake curl first on
            /// PATH, and return the URL it was invoked with.
            fn run(&self, cmd: &str, env: &[(&str, &str)]) -> String {
                self.run_in("sh", cmd, env)
            }

            /// `run` under a named shell, so a test can hold dash and bash to the same answer.
            fn run_in(&self, shell: &str, cmd: &str, env: &[(&str, &str)]) -> String {
                let _ = fs::remove_file(self.dir.join("url"));
                let path = format!(
                    "{}:{}",
                    self.dir.display(),
                    std::env::var("PATH").unwrap_or_default()
                );
                let mut c = Command::new(shell);
                c.arg("-c")
                    .arg(cmd)
                    .env("PATH", path)
                    .env_remove("CONDUIT_HOOK_ENDPOINT")
                    .env_remove("CONDUIT_HOOK_PORT")
                    .env_remove("CONDUIT_SESSION_ID")
                    .stdin(Stdio::null());
                for (k, v) in env {
                    c.env(k, v);
                }
                assert!(
                    c.status().unwrap().success(),
                    "hook command exited non-zero"
                );
                fs::read_to_string(self.dir.join("url")).unwrap_or_default()
            }

            fn endpoint_with_port(&self, port: u16) -> String {
                let p = self.dir.join("endpoint.sh");
                fs::write(&p, format!("CONDUIT_HOOK_PORT={port}\n")).unwrap();
                p.to_string_lossy().into_owned()
            }
        }

        #[test]
        fn endpoint_file_beats_session_env_and_baked_default() {
            let h = Harness::new("fresh");
            let ep = h.endpoint_with_port(8431);
            let url = h.run(
                command("Stop", 8423)["command"].as_str().unwrap(),
                &[
                    ("CONDUIT_HOOK_ENDPOINT", ep.as_str()),
                    ("CONDUIT_HOOK_PORT", "8425"),
                    ("CONDUIT_SESSION_ID", "s1"),
                ],
            );
            // The endpoint file is rewritten every boot, so it wins over the spawn-time
            // env (8425) and the install-time literal (8423). This is the whole feature.
            assert!(url.contains("127.0.0.1:8431"), "got {url}");
            assert!(url.contains("session=s1"), "got {url}");
            assert!(url.contains("event=Stop"), "got {url}");
        }

        #[test]
        fn session_env_wins_when_no_endpoint_file_exists() {
            let h = Harness::new("noep");
            let url = h.run(
                command("Stop", 8423)["command"].as_str().unwrap(),
                &[
                    ("CONDUIT_HOOK_ENDPOINT", "/nonexistent/endpoint.sh"),
                    ("CONDUIT_HOOK_PORT", "8425"),
                    ("CONDUIT_SESSION_ID", "s1"),
                ],
            );
            assert!(url.contains("127.0.0.1:8425"), "got {url}");
        }

        #[test]
        fn baked_default_wins_when_nothing_is_set() {
            // A session predating this change carries neither variable. It must behave
            // exactly as it does today rather than posting nowhere.
            let h = Harness::new("bare");
            let url = h.run(command("Stop", 8423)["command"].as_str().unwrap(), &[]);
            assert!(url.contains("127.0.0.1:8423"), "got {url}");
            assert!(url.contains("session=unknown"), "got {url}");
        }

        #[test]
        fn a_corrupt_endpoint_file_falls_through_instead_of_failing() {
            let h = Harness::new("corrupt");
            let p = h.dir.join("bad.sh");
            fs::write(&p, "this is not shell (((\n").unwrap();
            let url = h.run(
                command("Stop", 8423)["command"].as_str().unwrap(),
                &[
                    ("CONDUIT_HOOK_ENDPOINT", p.to_string_lossy().as_ref()),
                    ("CONDUIT_HOOK_PORT", "8425"),
                    ("CONDUIT_SESSION_ID", "s1"),
                ],
            );
            assert!(url.contains("127.0.0.1:8425"), "got {url}");
        }

        /// The same corrupt file under every POSIX shell this host has. dash (Ubuntu's
        /// `/bin/sh`) treats a syntax error in a sourced file as fatal and exits 2 -- which
        /// blocks a `UserPromptSubmit` -- while bash shrugs it off, so a macOS-only run
        /// never saw it. A shell the host lacks is skipped, not failed.
        #[test]
        fn a_corrupt_endpoint_file_falls_through_under_every_posix_shell() {
            let h = Harness::new("corrupt-shells");
            let bad = h.dir.join("bad.sh");
            fs::write(&bad, "this is not shell (((\n").unwrap();
            let good = h.dir.join("good.sh");
            fs::write(&good, "CONDUIT_HOOK_PORT=8431\n").unwrap();
            let mut ran = 0;
            for shell in ["dash", "bash", "sh"] {
                let present = Command::new(shell)
                    .args(["-c", "exit 0"])
                    .status()
                    .is_ok_and(|s| s.success());
                if !present {
                    continue;
                }
                ran += 1;
                for event in ["UserPromptSubmit", "Stop"] {
                    let cmd = command(event, 8423)["command"]
                        .as_str()
                        .unwrap()
                        .to_string();
                    let run_with = |endpoint: &std::path::Path| {
                        let ep = endpoint.to_string_lossy().into_owned();
                        h.run_in(
                            shell,
                            &cmd,
                            &[
                                ("CONDUIT_HOOK_ENDPOINT", ep.as_str()),
                                ("CONDUIT_HOOK_PORT", "8425"),
                                ("CONDUIT_SESSION_ID", "s1"),
                            ],
                        )
                    };
                    let url = run_with(&bad);
                    assert!(url.contains("127.0.0.1:8425"), "{shell}/{event}: got {url}");
                    // A valid file is still honoured: the guard must not swallow the read.
                    let url = run_with(&good);
                    assert!(url.contains("127.0.0.1:8431"), "{shell}/{event}: got {url}");
                }
            }
            assert!(ran > 0, "no POSIX shell found");
        }

        #[test]
        fn command_still_cannot_block_a_prompt() {
            // A non-zero UserPromptSubmit hook BLOCKS the prompt. The trailing `|| true`
            // is the only thing standing between a curl failure and a session nobody can
            // type into, so it is asserted rather than assumed.
            let cmd = command("UserPromptSubmit", 8423)["command"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(cmd.ends_with("|| true"), "got {cmd}");

            // No curl on PATH at all — the harshest version of "the POST failed".
            // `/bin/sh` by absolute path, because an empty PATH would otherwise stop us
            // finding the shell rather than the curl we are trying to hide.
            let status = Command::new("/bin/sh")
                .arg("-c")
                .arg(&cmd)
                .env("PATH", "/nonexistent")
                .stdin(Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "hook command must always exit 0");
        }
    }

    #[test]
    fn endpoint_file_is_one_sourceable_assignment() {
        let port = 8431;
        let body = format!("CONDUIT_HOOK_PORT={port}\n");
        assert_eq!(body.lines().count(), 1);
        assert!(!body.starts_with("#!"), "sourced, never executed");
        assert!(!body.contains("export"), "sourcing already sets it");
    }

    #[test]
    fn endpoint_path_honors_the_data_dir_override() {
        // The isolation that keeps a dev build from capturing the installed app's
        // sessions. A machine-stable path would break it.
        assert!(endpoint_file_path().ends_with("hook-endpoint.sh"));
        assert!(endpoint_file_path().starts_with(crate::store::data_dir()));
    }

    #[test]
    fn conduit_entry_marker_matches_ours_and_not_a_foreign_hook() {
        let ours = json!({ "hooks": [ command("Stop", 8423) ] });
        assert!(is_conduit_entry(&ours));

        // The format shipped before endpoint indirection — upgrades must REPLACE these,
        // not stack a second copy beside them.
        #[cfg(not(windows))]
        let legacy = json!({ "hooks": [ { "type": "command", "command":
            "curl -s -m 2 -X POST -H \"Content-Type: application/json\" --data-binary @- \
             \"http://127.0.0.1:${CONDUIT_HOOK_PORT:-8423}/hook?session=${CONDUIT_SESSION_ID:-unknown}&event=Stop\" \
             >/dev/null 2>&1 || true" } ] });
        #[cfg(windows)]
        let legacy = json!({ "hooks": [ { "type": "command", "command":
            "curl -s -m 2 -X POST --data-binary @- \
             \"http://127.0.0.1:8423/hook?session=%CONDUIT_SESSION_ID%&event=Stop\" >NUL 2>&1 || ver >NUL" } ] });
        assert!(
            is_conduit_entry(&legacy),
            "must still match the shipped format"
        );

        // A foreign tool that merely reads Conduit's variable is NOT ours, and deleting
        // its hook would be a bug in someone else's app.
        let foreign = json!({ "hooks": [ { "type": "command", "command":
            "echo \"$CONDUIT_SESSION_ID\" >> ~/my-own-audit.log" } ] });
        assert!(!is_conduit_entry(&foreign));
    }

    const DESK: Holders = Holders {
        desktop: true,
        phone: false,
    };
    const NONE: Holders = Holders {
        desktop: false,
        phone: false,
    };
    const PHONE: Holders = Holders {
        desktop: false,
        phone: true,
    };

    fn ask_body() -> Value {
        json!({"tool_name":"AskUserQuestion","tool_use_id":"tu",
            "tool_input":{"questions":[{"question":"Q?","options":[{"label":"A"}]}]}})
    }

    #[test]
    fn ask_decision_fails_open_on_every_refusal() {
        let known = |s: &str| s == "sess-1";
        let public = |_: &str| false;
        let body = ask_body();
        match ask_decision(DESK, false, Some("sess-1"), &body, known, public) {
            AskDecision::Hold {
                session,
                tool_use_id,
                questions,
                held_for_phone,
            } => {
                assert_eq!(session, "sess-1");
                assert_eq!(tool_use_id, "tu");
                assert_eq!(questions, body["tool_input"]["questions"]);
                assert!(!held_for_phone, "the desktop gate holds it");
            }
            other => panic!("expected Hold, got {other:?}"),
        }
        let no_id =
            json!({"tool_input":{"questions":[{"question":"Q?","options":[{"label":"A"}]}]}});
        match ask_decision(DESK, false, Some("sess-1"), &no_id, known, public) {
            AskDecision::Hold { tool_use_id, .. } => assert_eq!(tool_use_id, ""),
            other => panic!("expected Hold, got {other:?}"),
        }
        assert_eq!(
            ask_decision(DESK, true, Some("sess-1"), &body, known, public),
            AskDecision::Skip,
            "Origin refused"
        );
        assert_eq!(
            ask_decision(NONE, false, Some("sess-1"), &body, known, public),
            AskDecision::Skip,
            "gate closed and no phone"
        );
        assert_eq!(
            ask_decision(DESK, false, Some("unknown"), &body, known, public),
            AskDecision::Skip,
            "a claude outside Conduit reads the same settings file"
        );
        assert_eq!(
            ask_decision(DESK, false, None, &body, known, public),
            AskDecision::Skip
        );
        let bad = json!({"tool_input":{"questions":[]}});
        assert_eq!(
            ask_decision(DESK, false, Some("sess-1"), &bad, known, public),
            AskDecision::Skip
        );
    }

    #[test]
    fn a_connected_phone_holds_a_question_the_desktop_cannot_see() {
        let known = |s: &str| s == "sess-1";
        match ask_decision(PHONE, false, Some("sess-1"), &ask_body(), known, |_| false) {
            AskDecision::Hold { held_for_phone, .. } => assert!(held_for_phone),
            other => panic!("expected Hold, got {other:?}"),
        }
        // Both open: the desktop is a holder, so the phone leaving must not hand it off.
        let both = Holders {
            desktop: true,
            phone: true,
        };
        match ask_decision(both, false, Some("sess-1"), &ask_body(), known, |_| false) {
            AskDecision::Hold { held_for_phone, .. } => assert!(!held_for_phone),
            other => panic!("expected Hold, got {other:?}"),
        }
    }

    #[test]
    fn a_hook_that_hung_up_hands_its_question_to_the_terminal() {
        use crate::asks::{AskOutcome, Asks, By};
        use crate::hook_wait::Waited;
        let asks = Asks::default();
        let (id, rx) = asks.register_held("s".into(), "t".into(), json!([]), 1, true);
        let received = settle_wait(Waited::ClientGone, &asks, &id);
        assert!(received.is_none());
        assert!(asks.get(&id).is_none(), "every card drops");
        assert_eq!(
            asks.recent_resolutions().last(),
            Some(&(id.clone(), By::Terminal)),
            "phones are told the terminal has it"
        );
        let late = AskOutcome::Answered {
            answers: serde_json::Map::new(),
            by: By::Phone,
        };
        assert!(!asks.resolve(&id, late), "a later phone answer is refused");
        // What the holder then reports is the hand-off.
        let outcome = crate::asks::pick_outcome(received, rx.try_recv().ok());
        assert_eq!(outcome, Some(AskOutcome::HandOff));

        // An answer or a plain timeout passes through untouched.
        let (id, _rx) = asks.register_held("s".into(), "t".into(), json!([]), 2, false);
        assert_eq!(
            settle_wait(Waited::Got(AskOutcome::HandOff), &asks, &id),
            Some(AskOutcome::HandOff)
        );
        assert!(settle_wait(Waited::NoAnswer, &asks, &id).is_none());
        assert!(
            asks.get(&id).is_some(),
            "only the holder's forget removes it"
        );
    }

    #[test]
    fn ask_resolved_names_who_resolved_it() {
        let p = ask_resolved_payload("ask-1", "answered", crate::asks::By::Phone);
        assert_eq!(
            p,
            json!({ "id": "ask-1", "how": "answered", "by": "phone" })
        );
    }

    #[test]
    fn silo_ask_not_held_for_phone() {
        let known = |s: &str| s == "sess-1";
        let private = |_: &str| true;
        assert_eq!(
            ask_decision(PHONE, false, Some("sess-1"), &ask_body(), known, private),
            AskDecision::Skip,
            "a phone never holds a private session's question"
        );
        match ask_decision(DESK, false, Some("sess-1"), &ask_body(), known, private) {
            AskDecision::Hold { held_for_phone, .. } => assert!(!held_for_phone),
            other => panic!("the desktop still holds it: {other:?}"),
        }
    }

    #[test]
    fn turn_moving_on_cancels_but_its_own_pretool_does_not() {
        let none = json!({});
        for e in ["stop", "stopfailure", "prompt", "sessionend", "tooluse"] {
            assert!(turn_moved_on(e, &none), "{e}");
        }
        // `pretool` fires for AskUserQuestion ITSELF, beside the blocking row.
        for e in [
            "pretool",
            "notification",
            "todos",
            "precompact",
            "sessionstart",
        ] {
            assert!(!turn_moved_on(e, &none), "{e}");
        }
        // A subagent's tool finishing says nothing about the main turn's question.
        let sub = json!({"agent_id": "a1", "tool_name": "Read"});
        assert!(!turn_moved_on("tooluse", &sub));
        assert!(turn_moved_on("tooluse", &json!({"agent_id": ""})));
    }

    #[test]
    fn a_finished_tool_cancels_only_its_own_permission() {
        let bash_done = json!({"tool_name": "Bash"});
        // A sibling tool in the same batch finishing says nothing about Bash's dialog.
        assert!(!permission_moved_on("tooluse", &bash_done, "Write"));
        // Bash itself finishing (a terminal "Yes") clears Bash's card.
        assert!(permission_moved_on("tooluse", &bash_done, "Bash"));
        // A tooluse with no tool name cannot be matched: keep the card.
        assert!(!permission_moved_on("tooluse", &json!({}), "Bash"));
        // Still never a subagent's tool, even one with the same name.
        let sub = json!({"agent_id": "a1", "tool_name": "Bash"});
        assert!(!permission_moved_on("tooluse", &sub, "Bash"));
        // The turn-level events cancel every permission, whatever its tool.
        for e in ["stop", "prompt", "sessionend"] {
            assert!(permission_moved_on(e, &json!({}), "Bash"), "{e}");
        }
        assert!(!permission_moved_on("pretool", &bash_done, "Bash"));
    }

    fn perm_body(tool: &str) -> Value {
        json!({"hook_event_name":"PermissionRequest","tool_name":tool,
            "tool_input":{"command":"touch a.txt","description":"d"},
            "permission_suggestions":[]})
    }

    #[test]
    fn permission_decision_holds_like_a_question_and_fails_open_otherwise() {
        let known = |s: &str| s == "sess-1";
        let public = |_: &str| false;
        let body = perm_body("Bash");
        match permission_decision(DESK, false, Some("sess-1"), &body, known, public) {
            PermissionDecision::Hold {
                session,
                tool,
                input,
                held_for_phone,
            } => {
                assert_eq!(session, "sess-1");
                assert_eq!(tool, "Bash");
                assert_eq!(input, body["tool_input"]);
                assert!(!held_for_phone);
            }
            other => panic!("expected Hold, got {other:?}"),
        }
        match permission_decision(PHONE, false, Some("sess-1"), &body, known, public) {
            PermissionDecision::Hold { held_for_phone, .. } => assert!(held_for_phone),
            other => panic!("expected Hold, got {other:?}"),
        }
        for (holders, origin, session, why) in [
            (DESK, true, Some("sess-1"), "Origin refused"),
            (NONE, false, Some("sess-1"), "gate closed and no phone"),
            (DESK, false, Some("unknown"), "a claude outside Conduit"),
            (DESK, false, None, "no session"),
        ] {
            assert_eq!(
                permission_decision(holders, origin, session, &body, known, public),
                PermissionDecision::Skip,
                "{why}"
            );
        }
        // No tool name: nothing to show.
        assert_eq!(
            permission_decision(DESK, false, Some("sess-1"), &json!({}), known, public),
            PermissionDecision::Skip
        );
    }

    #[test]
    fn questions_are_never_permission_cards() {
        // AskUserQuestion fires PermissionRequest too (measured, 2.1.312); `allow` would
        // run it with no answers. `/ask` owns questions; plan approval stays in the TUI.
        let known = |s: &str| s == "sess-1";
        for tool in ["AskUserQuestion", "ExitPlanMode"] {
            assert_eq!(
                permission_decision(DESK, false, Some("sess-1"), &perm_body(tool), known, |_| {
                    false
                }),
                PermissionDecision::Skip,
                "{tool}"
            );
        }
    }

    #[test]
    fn silo_permission_not_held_for_phone() {
        let known = |s: &str| s == "sess-1";
        let private = |_: &str| true;
        assert_eq!(
            permission_decision(
                PHONE,
                false,
                Some("sess-1"),
                &perm_body("Bash"),
                known,
                private
            ),
            PermissionDecision::Skip
        );
        match permission_decision(
            DESK,
            false,
            Some("sess-1"),
            &perm_body("Bash"),
            known,
            private,
        ) {
            PermissionDecision::Hold { held_for_phone, .. } => assert!(!held_for_phone),
            other => panic!("the desktop still holds it: {other:?}"),
        }
    }

    #[test]
    fn a_permission_hook_that_hung_up_goes_back_to_the_terminal() {
        // A terminal "No" kills the hook (measured): the card must drop everywhere.
        use crate::asks::By;
        use crate::broker::{Broker, Decision};
        use crate::hook_wait::Waited;
        let broker = Broker::default();
        let (id, rx) = broker.register_held("s".into(), "Bash".into(), json!({}), 1, true);
        let received = settle_permission_wait(Waited::ClientGone, &broker, &id);
        assert!(received.is_none());
        assert!(broker.get(&id).is_none(), "every card drops");
        assert_eq!(
            broker.recent_resolutions().last(),
            Some(&(id.clone(), By::Terminal))
        );
        assert!(!broker.resolve(&id, Decision::Allow, By::Phone));
        assert_eq!(
            received.or(rx.try_recv().ok()),
            Some((Decision::FallThrough, By::Terminal))
        );
        let (id, _rx) = broker.register_held("s".into(), "Bash".into(), json!({}), 2, false);
        assert_eq!(
            settle_permission_wait(Waited::Got((Decision::Allow, By::Phone)), &broker, &id),
            Some((Decision::Allow, By::Phone))
        );
        assert!(settle_permission_wait(Waited::NoAnswer, &broker, &id).is_none());
    }

    #[test]
    fn permission_resolved_names_who_resolved_it() {
        assert_eq!(
            permission_resolved_payload("perm-1", crate::asks::By::Phone),
            json!({ "id": "perm-1", "by": "phone" })
        );
    }

    #[test]
    fn claude_profile_installs_a_blocking_permission_row() {
        let rows = claude_profile().rows;
        let perm: Vec<_> = rows.iter().filter(|r| r.verb == PERMISSION_VERB).collect();
        assert_eq!(perm.len(), 1);
        assert_eq!(perm[0].event, "PermissionRequest");
        assert_eq!(perm[0].matcher, None, "questions are skipped server-side");
        // Command Code has no such event.
        assert!(command_code_profile()
            .rows
            .iter()
            .all(|r| r.verb != PERMISSION_VERB));
    }

    #[test]
    fn reinstall_does_not_duplicate_the_permission_entry() {
        let dir = fresh_test_dir("perm-idempotent");
        install(dir.to_str().unwrap(), 8423);
        install(dir.to_str().unwrap(), 8424);
        let v = read_settings(&dir);
        assert_eq!(v["hooks"]["PermissionRequest"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn claude_profile_reports_a_turn_that_ended_on_an_error() {
        let rows = claude_profile().rows;
        let fail: Vec<_> = rows.iter().filter(|r| r.event == "StopFailure").collect();
        assert_eq!(fail.len(), 1);
        assert_eq!(fail[0].verb, "stopfailure");
        assert_eq!(fail[0].matcher, None);
        // Command Code fires only its four events.
        assert!(command_code_profile()
            .rows
            .iter()
            .all(|r| r.event != "StopFailure"));
    }

    #[test]
    fn claude_profile_installs_a_blocking_ask_row() {
        let rows = claude_profile().rows;
        let ask: Vec<_> = rows.iter().filter(|r| r.verb == ASK_VERB).collect();
        assert_eq!(ask.len(), 1);
        assert_eq!(ask[0].event, "PreToolUse");
        assert_eq!(ask[0].matcher, Some("AskUserQuestion"));
    }

    /// The curl invocation and what follows it. `ENDPOINT_PRELUDE` silences its own probe of
    /// the endpoint file with `>/dev/null`; only curl's stdout is the blocking hook's answer.
    #[cfg(not(windows))]
    fn curl_part(cmd: &str) -> &str {
        cmd.find("curl ").map_or(cmd, |i| &cmd[i..])
    }

    #[test]
    fn only_the_blocking_entries_carry_a_timeout_and_a_long_curl() {
        let entries = entries_for(&claude_profile().rows, 8423);
        let mut asks = 0;
        let mut perms = 0;
        for (event, list) in &entries {
            for e in list {
                let h = &e["hooks"][0];
                let cmd = h["command"].as_str().unwrap();
                if *event == "PermissionRequest" {
                    perms += 1;
                    assert_eq!(
                        h["timeout"],
                        json!(crate::broker::PERMISSION_HOOK_TIMEOUT_SECS)
                    );
                    #[cfg(not(windows))]
                    {
                        let m = crate::broker::PERMISSION_CURL_MAX_SECS;
                        assert!(cmd.contains(&format!("-m {m} ")), "got {cmd}");
                        assert!(cmd.contains("/permission?session=${CONDUIT_SESSION_ID:-unknown}"));
                        assert!(cmd.contains(" -f "), "an HTTP error must print nothing");
                        assert!(
                            !curl_part(cmd).contains(" >/dev/null"),
                            "the response body IS the hook's stdout"
                        );
                        assert!(cmd.contains("CONDUIT_HOOK_ENDPOINT"));
                    }
                    #[cfg(windows)]
                    {
                        let m = crate::broker::PERMISSION_CURL_MAX_SECS;
                        assert!(cmd.contains("conduit-permission.cmd\""), "got {cmd}");
                        assert!(cmd.ends_with(&format!(" {m}")));
                        assert!(PERMISSION_RELAY_CMD.contains("-m %~2 "));
                        assert!(PERMISSION_RELAY_CMD
                            .contains("/permission?session=%CONDUIT_SESSION_ID%"));
                        assert!(PERMISSION_RELAY_CMD.contains(" -f "));
                        assert!(!PERMISSION_RELAY_CMD.contains("-o NUL"));
                    }
                } else if e["matcher"] == "AskUserQuestion" {
                    asks += 1;
                    assert_eq!(h["timeout"], json!(crate::asks::ASK_HOOK_TIMEOUT_SECS));
                    #[cfg(not(windows))]
                    {
                        assert!(cmd.contains(&format!("-m {}", crate::asks::ASK_CURL_MAX_SECS)));
                        assert!(cmd.contains("/ask?session="));
                        assert!(cmd.contains(" -f "), "an HTTP error must print nothing");
                        assert!(
                            !curl_part(cmd).contains(" >/dev/null"),
                            "the response body IS the hook's stdout"
                        );
                    }
                    // Windows: the command is the relay call; the curl lives in the relay.
                    #[cfg(windows)]
                    {
                        assert!(cmd.contains("conduit-ask.cmd\""), "got {cmd}");
                        assert!(cmd.ends_with(&format!(" {}", crate::asks::ASK_CURL_MAX_SECS)));
                        assert!(ASK_RELAY_CMD.contains("-m %~2 "));
                        assert!(ASK_RELAY_CMD.contains("/ask?session=%CONDUIT_SESSION_ID%"));
                        assert!(
                            ASK_RELAY_CMD.contains(" -f "),
                            "an HTTP error must print nothing"
                        );
                        assert!(
                            !ASK_RELAY_CMD.contains("-o NUL"),
                            "the response body IS the hook's stdout"
                        );
                    }
                } else {
                    assert!(h.get("timeout").is_none(), "no other row grows a timeout");
                    #[cfg(not(windows))]
                    assert!(cmd.contains("-m 2 "));
                    #[cfg(windows)]
                    assert!(cmd.contains("conduit-hook.cmd\"") && HOOK_RELAY_CMD.contains("-m 2 "));
                }
            }
        }
        assert_eq!(asks, 1);
        assert_eq!(perms, 1);
    }

    #[test]
    fn reinstall_does_not_duplicate_the_ask_entry() {
        let dir = fresh_test_dir("ask-idempotent");
        install(dir.to_str().unwrap(), 8423);
        install(dir.to_str().unwrap(), 8424);
        let v = read_settings(&dir);
        let n = v["hooks"]["PreToolUse"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["matcher"] == "AskUserQuestion")
            .count();
        assert_eq!(n, 1);
    }

    #[test]
    fn append_agents_md_does_not_repeat_a_block() {
        let dir = fresh_test_dir("agents_md_once");
        let wt = dir.to_str().unwrap();
        fs::write(dir.join("AGENTS.md"), "# Project\n").unwrap();
        append_agents_md(wt, "\n## Fleet tools\n\nbrief\n");
        append_agents_md(wt, "\n## Fleet tools\n\nbrief\n");
        let text = fs::read_to_string(dir.join("AGENTS.md")).unwrap();
        assert_eq!(text.matches("## Fleet tools").count(), 1);
        assert!(text.starts_with("# Project\n"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn append_agents_md_still_appends_a_different_block() {
        let dir = fresh_test_dir("agents_md_two");
        let wt = dir.to_str().unwrap();
        append_agents_md(wt, "\n## Fleet mission\n\n**Objective:** a\n");
        append_agents_md(wt, "\n## Fleet tools\n\nbrief\n");
        let text = fs::read_to_string(dir.join("AGENTS.md")).unwrap();
        assert_eq!(text.matches("## Fleet mission").count(), 1);
        assert_eq!(text.matches("## Fleet tools").count(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A unique, empty temp directory for one test. Removed if a stale copy exists.
    fn fresh_test_dir(tag: &str) -> PathBuf {
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "conduit_hooks_test_{tag}_{}_{n}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn settings_path(dir: &Path) -> PathBuf {
        dir.join(".claude").join("settings.local.json")
    }

    fn write_settings(dir: &Path, v: &Value) {
        let p = settings_path(dir);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, serde_json::to_vec_pretty(v).unwrap()).unwrap();
    }

    fn read_settings(dir: &Path) -> Value {
        serde_json::from_slice(&fs::read(settings_path(dir)).unwrap()).unwrap()
    }

    fn read_settings_at(dir: &Path, rel: &str) -> Value {
        let p = dir.join(rel);
        serde_json::from_slice(&fs::read(&p).unwrap()).unwrap()
    }

    fn hooks_obj(v: &Value) -> &serde_json::Map<String, Value> {
        v.get("hooks")
            .and_then(|h| h.as_object())
            .expect("hooks object")
    }

    #[test]
    fn the_home_directory_is_the_agents_user_settings_root() {
        // `<dir>/.claude/settings.local.json` is a PROJECT file for every dir except one.
        // At `$HOME` that exact path is Claude Code's USER-level settings, which apply to
        // every project on the machine.
        let home = Path::new("/Users/dev");
        assert!(is_user_config_root(Path::new("/Users/dev"), Some(home)));
        assert!(
            is_user_config_root(Path::new("/Users/dev/"), Some(home)),
            "a trailing separator is the same directory"
        );
        assert!(
            is_user_config_root(Path::new("/Users/dev/./"), Some(home)),
            "so is a redundant current-dir component"
        );
        assert!(!is_user_config_root(
            Path::new("/Users/dev/repo"),
            Some(home)
        ));
        assert!(!is_user_config_root(Path::new("/Users/devon"), Some(home)));
        assert!(
            !is_user_config_root(Path::new("/Users/dev"), None),
            "no resolvable home means nothing to protect against"
        );
    }

    #[test]
    fn installing_at_the_home_directory_writes_nothing() {
        // Opening `~` as a Conduit project used to hook EVERY claude session on the
        // machine, because the installer wrote the user-level settings file. A project
        // there gets no hooks rather than all of them.
        let dir = fresh_test_dir("home_root");
        install_profile_at(
            dir.to_str().unwrap(),
            8423,
            &claude_profile(),
            Some(dir.as_path()),
        );
        assert!(
            !settings_path(&dir).exists(),
            "the user-level settings file must be left alone"
        );
    }

    #[test]
    fn installing_below_the_home_directory_still_writes() {
        // The guard is the home directory itself, not everything under it -- almost every
        // real project lives somewhere below `$HOME`.
        let home = fresh_test_dir("home_child");
        let project = home.join("repo");
        fs::create_dir_all(&project).unwrap();
        install_profile_at(
            project.to_str().unwrap(),
            8423,
            &claude_profile(),
            Some(home.as_path()),
        );
        assert!(
            settings_path(&project).exists(),
            "a normal project is unaffected"
        );
    }

    #[test]
    fn install_wires_lifecycle_events() {
        let dir = fresh_test_dir("lifecycle");
        install(dir.to_str().unwrap(), 8423);

        let v = read_settings(&dir);
        let hooks = hooks_obj(&v);
        for ev in ["PreToolUse", "PreCompact", "SessionStart", "SessionEnd"] {
            assert!(
                hooks.contains_key(ev),
                "expected hook event {ev} to be installed"
            );
        }
    }

    #[test]
    fn lifecycle_command_carries_session_event_and_port() {
        let dir = fresh_test_dir("routing");
        install(dir.to_str().unwrap(), 8431);

        let v = read_settings(&dir);
        let cmd = hooks_obj(&v)["SessionStart"][0]["hooks"][0]["command"]
            .as_str()
            .expect("SessionStart command string");
        assert!(carries_route(cmd, "sessionstart"), "routing missing: {cmd}");
        assert!(cmd.contains("8431"), "fallback port missing: {cmd}");
    }

    // ---- regression guards: "don't break what was working" ----

    #[test]
    fn install_still_wires_the_original_events() {
        let dir = fresh_test_dir("original");
        install(dir.to_str().unwrap(), 8423);

        let hooks = read_settings(&dir);
        let hooks = hooks_obj(&hooks);
        for ev in ["PostToolUse", "UserPromptSubmit", "Stop", "Notification"] {
            assert!(
                hooks.contains_key(ev),
                "original event {ev} must remain installed"
            );
        }
        // PostToolUse keeps both entries: the TodoWrite matcher and the generic catch-all.
        assert_eq!(
            hooks["PostToolUse"].as_array().map(|a| a.len()),
            Some(2),
            "PostToolUse should keep both Conduit entries"
        );
    }

    #[test]
    fn install_preserves_unrelated_settings_keys() {
        let dir = fresh_test_dir("preserve");
        write_settings(
            &dir,
            &json!({ "permissions": { "allow": ["Read(*)"] }, "model": "opus" }),
        );
        install(dir.to_str().unwrap(), 8423);

        let v = read_settings(&dir);
        assert_eq!(v["model"].as_str(), Some("opus"), "unrelated key dropped");
        assert_eq!(
            v["permissions"]["allow"].as_array().map(|a| a.len()),
            Some(1),
            "nested unrelated key altered"
        );
    }

    #[test]
    fn install_is_idempotent() {
        let dir = fresh_test_dir("idempotent");
        install(dir.to_str().unwrap(), 8423);
        install(dir.to_str().unwrap(), 8423);

        let v = read_settings(&dir);
        let conduit_in = |event: &str| -> usize {
            v["hooks"][event]
                .as_array()
                .map(|a| a.iter().filter(|e| is_conduit_entry(e)).count())
                .unwrap_or(0)
        };
        assert_eq!(
            conduit_in("PostToolUse"),
            2,
            "re-install duplicated PostToolUse entries"
        );
        assert_eq!(conduit_in("Stop"), 1, "re-install duplicated Stop entry");
        assert_eq!(
            conduit_in("SessionStart"),
            1,
            "re-install duplicated SessionStart entry"
        );
    }

    #[test]
    fn install_keeps_foreign_hooks() {
        let dir = fresh_test_dir("foreign");
        write_settings(
            &dir,
            &json!({
                "hooks": {
                    "Stop": [ { "hooks": [ { "type": "command", "command": "echo external" } ] } ]
                }
            }),
        );
        install(dir.to_str().unwrap(), 8423);

        let v = read_settings(&dir);
        let stop = v["hooks"]["Stop"].as_array().unwrap();
        let has = |needle: &str| {
            stop.iter()
                .any(|e| serde_json::to_string(e).unwrap().contains(needle))
        };
        assert!(
            has("echo external"),
            "a third-party Stop hook must survive install"
        );
        assert!(
            has(OUR_HOOK_MARK),
            "Conduit's own Stop hook must be added alongside"
        );
    }

    #[test]
    fn install_backs_up_pristine_file_once() {
        let dir = fresh_test_dir("backup");
        write_settings(&dir, &json!({ "model": "opus" }));
        install(dir.to_str().unwrap(), 8423);
        install(dir.to_str().unwrap(), 8423); // second pass must not clobber the backup

        let backup = settings_path(&dir).with_extension("json.conduit-backup");
        let saved = fs::read_to_string(&backup).expect("backup file should exist");
        assert!(
            saved.contains("opus"),
            "backup should hold the original content"
        );
        assert!(
            !saved.contains("CONDUIT_SESSION_ID"),
            "backup must be the pre-Conduit file, not a post-install one"
        );
    }

    #[test]
    fn agent_teams_settings_enable_teams_and_keep_teammates_out_of_tmux_panes() {
        let v = agent_teams_settings();
        assert_eq!(v["env"]["CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS"], "1");
        // Anything but in-process lets Claude split panes inside Conduit's own tmux session.
        assert_eq!(v["teammateMode"], "in-process");
        // It is merged over the hooks file for worktree sessions: it must never carry a
        // `hooks` key of its own, or the merge would replace Conduit's hooks.
        assert!(v.get("hooks").is_none());
    }

    #[test]
    fn settings_value_carries_all_events() {
        let v = settings_value(8423);
        let hooks = v
            .get("hooks")
            .and_then(|h| h.as_object())
            .expect("hooks object");
        for ev in [
            "PostToolUse",
            "UserPromptSubmit",
            "Stop",
            "Notification",
            "PreToolUse",
            "PreCompact",
            "SessionStart",
            "SessionEnd",
        ] {
            assert!(hooks.contains_key(ev), "settings missing event {ev}");
        }
    }

    #[test]
    fn install_profile_matches_legacy_claude_install() {
        let dir = fresh_test_dir("profile_claude");
        install_profile(dir.to_str().unwrap(), 8423, &claude_profile());
        let v = read_settings_at(&dir, ".claude/settings.local.json");
        let hooks = v.get("hooks").and_then(|h| h.as_object()).unwrap();
        for ev in [
            "PostToolUse",
            "UserPromptSubmit",
            "Stop",
            "Notification",
            "PreToolUse",
            "PreCompact",
            "SessionStart",
            "SessionEnd",
        ] {
            assert!(hooks.contains_key(ev), "missing {ev}");
        }
        assert_eq!(
            hooks["PostToolUse"].as_array().map(|a| a.len()),
            Some(2),
            "TodoWrite matcher + catch-all"
        );
    }

    #[test]
    fn settings_value_command_carries_routing() {
        let v = settings_value(8431);
        let cmd = v["hooks"]["SessionStart"][0]["hooks"][0]["command"]
            .as_str()
            .expect("command string");
        assert!(carries_route(cmd, "sessionstart"), "got {cmd}");
        assert!(cmd.contains("8431"));
    }

    #[test]
    fn install_plugin_writes_conduit_status_js_with_routing() {
        let dir = fresh_test_dir("ocplugin");
        let profile = PluginProfile {
            config_rel_path: ".opencode/plugin/conduit-status.js",
        };
        install_plugin(dir.to_str().unwrap(), 8431, &profile);

        let p = dir.join(".opencode/plugin/conduit-status.js");
        let js = fs::read_to_string(&p).expect("plugin js should be written");
        assert!(
            js.contains("CONDUIT_SESSION_ID"),
            "session routing missing: {js}"
        );
        assert!(js.contains("/hook?session="), "hook url missing: {js}");
        assert!(js.contains("&event="), "event tag missing: {js}");
        assert!(js.contains("8431"), "fallback port missing: {js}");
        assert!(js.contains("session.idle"), "stop mapping missing: {js}");
        assert!(
            js.contains("tool.execute.before"),
            "pretool mapping missing: {js}"
        );
        assert!(js.contains("chat.message"), "prompt mapping missing: {js}");
    }

    // ---- SPEC-A Tier 2 / SPEC-F: shared hook-channel infra ----

    fn store_with_one_session(tag: &str) -> (crate::store::Store, String, String) {
        use crate::store::{SessionRole, Store};
        let dir =
            std::env::temp_dir().join(format!("conduit_hooks_store_{tag}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let store = Store::for_test(&dir);
        let proj = store.add_project("/repo".into(), store.active_profile());
        let worker = store
            .add_session(
                &proj.id,
                "Worker".into(),
                true,
                crate::agent::AgentId::Codex,
                SessionRole::Worker,
            )
            .unwrap();
        (store, proj.id, worker.id)
    }

    #[test]
    fn rejects_result_from_unknown_session() {
        let (store, project_id, _worker_id) = store_with_one_session("reject");
        let board = crate::board::BoardState::default();
        let fleet = crate::fleet::FleetState::default();
        let res = ingest_high_stakes_verb(
            &store,
            &board,
            &fleet,
            "totally-unknown-session-id",
            "result",
            &json!({"status": "success", "summary": "done"}),
        );
        assert!(res.is_err());
        assert!(
            board.query(&project_id, None).is_empty(),
            "a forged result from an unknown session must never reach the board"
        );
    }

    #[test]
    fn accepts_result_from_known_session() {
        let (store, project_id, worker_id) = store_with_one_session("accept");
        let board = crate::board::BoardState::default();
        let fleet = crate::fleet::FleetState::default();
        let res = ingest_high_stakes_verb(
            &store,
            &board,
            &fleet,
            &worker_id,
            "result",
            &json!({"status": "success", "summary": "done"}),
        );
        assert!(res.is_ok());
        let records = board.query(&project_id, Some(crate::board::BoardKind::Result));
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].author_session, worker_id);
        assert_eq!(records[0].payload["summary"], "done");
    }

    #[test]
    fn note_verb_enforces_512_byte_cap() {
        let (store, project_id, worker_id) = store_with_one_session("note_cap");
        store
            .set_session_trust(
                &worker_id,
                crate::store::SessionTrust {
                    channels: vec!["project".into()],
                    ..Default::default()
                },
            )
            .unwrap();
        let board = crate::board::BoardState::default();
        let fleet = crate::fleet::FleetState::default();
        let oversized = "x".repeat(1000);
        ingest_high_stakes_verb(
            &store,
            &board,
            &fleet,
            &worker_id,
            "note",
            &json!({"channel": "project", "text": oversized}),
        )
        .unwrap();
        let notes = board.query(&project_id, Some(crate::board::BoardKind::Note));
        assert_eq!(notes.len(), 1);
        let text = notes[0].payload["text"].as_str().unwrap();
        assert!(text.len() <= crate::board::NOTE_MAX_BYTES);
    }

    #[test]
    fn note_verb_rejects_a_channel_the_session_never_joined() {
        // Regression test for an audit finding: the hook-ingestion path originally
        // wrote any `note` to the board regardless of the poster's own `channels`,
        // unlike `fleet_note`'s MCP arm which gates on `on_channel`.
        let (store, project_id, worker_id) = store_with_one_session("note_no_membership");
        let board = crate::board::BoardState::default();
        let fleet = crate::fleet::FleetState::default();
        let res = ingest_high_stakes_verb(
            &store,
            &board,
            &fleet,
            &worker_id,
            "note",
            &json!({"channel": "project", "text": "hi"}),
        );
        assert!(res.is_err());
        assert!(board
            .query(&project_id, Some(crate::board::BoardKind::Note))
            .is_empty());
    }

    #[test]
    fn note_verb_enforces_rate_limit() {
        // Regression test for an audit finding: only `fleet_note`'s MCP arm enforced
        // MAX_NOTES_PER_MINUTE_PER_SESSION -- the hook-ingestion path had no volume
        // throttle at all, letting a forged/buggy Tier-2 worker flood the board.
        let (store, project_id, worker_id) = store_with_one_session("note_rate_limit");
        store
            .set_session_trust(
                &worker_id,
                crate::store::SessionTrust {
                    channels: vec!["project".into()],
                    ..Default::default()
                },
            )
            .unwrap();
        let board = crate::board::BoardState::default();
        let fleet = crate::fleet::FleetState::default();
        for i in 0..crate::fleet::MAX_NOTES_PER_MINUTE_PER_SESSION {
            assert!(
                ingest_high_stakes_verb(
                    &store,
                    &board,
                    &fleet,
                    &worker_id,
                    "note",
                    &json!({"channel": "project", "text": format!("note {i}")}),
                )
                .is_ok(),
                "note {i} should be allowed"
            );
        }
        let res = ingest_high_stakes_verb(
            &store,
            &board,
            &fleet,
            &worker_id,
            "note",
            &json!({"channel": "project", "text": "one too many"}),
        );
        assert!(
            res.is_err(),
            "note over the per-minute cap must be rejected"
        );
        assert_eq!(
            board
                .query(&project_id, Some(crate::board::BoardKind::Note))
                .len(),
            crate::fleet::MAX_NOTES_PER_MINUTE_PER_SESSION
        );
    }

    // ---- §7.4: AGENTS.md mission block ----

    #[test]
    fn write_mission_context_creates_agents_md_with_the_brief() {
        let dir = fresh_test_dir("mission_new");
        let mission = json!({
            "objective": "implement rate limiting",
            "outputShape": "a passing test suite",
            "boundaries": "do not touch the auth module",
        });
        write_mission_context(dir.to_str().unwrap(), &mission);

        let content = fs::read_to_string(dir.join("AGENTS.md")).unwrap();
        assert!(content.contains("## Fleet mission"));
        assert!(content.contains("implement rate limiting"));
        assert!(content.contains("a passing test suite"));
        assert!(content.contains("do not touch the auth module"));
    }

    #[test]
    fn write_mission_context_appends_to_an_inherited_file() {
        let dir = fresh_test_dir("mission_append");
        fs::write(dir.join("AGENTS.md"), "# Project rules\n\nBe nice.\n").unwrap();

        write_mission_context(dir.to_str().unwrap(), &json!({"objective": "do X"}));

        let content = fs::read_to_string(dir.join("AGENTS.md")).unwrap();
        assert!(
            content.contains("# Project rules"),
            "inherited content must survive"
        );
        assert!(content.contains("Be nice."));
        assert!(content.contains("## Fleet mission"));
        assert!(content.contains("do X"));
    }

    #[test]
    fn write_mission_context_omits_optional_fields_when_absent() {
        let dir = fresh_test_dir("mission_minimal");
        write_mission_context(dir.to_str().unwrap(), &json!({"objective": "just this"}));
        let content = fs::read_to_string(dir.join("AGENTS.md")).unwrap();
        assert!(content.contains("just this"));
        assert!(!content.contains("Output shape"));
        assert!(!content.contains("Boundaries"));
    }

    #[test]
    fn install_plugin_is_idempotent_overwrite() {
        let dir = fresh_test_dir("ocplugin_idem");
        let profile = PluginProfile {
            config_rel_path: ".opencode/plugin/conduit-status.js",
        };
        install_plugin(dir.to_str().unwrap(), 8423, &profile);
        install_plugin(dir.to_str().unwrap(), 8423, &profile);

        let p = dir.join(".opencode/plugin/conduit-status.js");
        let js = fs::read_to_string(&p).unwrap();
        assert_eq!(
            js.matches("export const ConduitStatus").count(),
            1,
            "re-install must overwrite, not duplicate the plugin body"
        );
    }

    #[test]
    fn only_agents_that_choose_their_own_id_have_it_captured_from_sessionstart() {
        use crate::agent::AgentId::*;
        for a in [CommandCode, ConduitCode] {
            assert!(captures_conversation_from_sessionstart(a), "{a:?}");
        }
        for a in [Claude, Codex, Gemini, OpenCode, Antigravity, Hermes] {
            assert!(!captures_conversation_from_sessionstart(a), "{a:?}");
        }
    }

    #[test]
    fn command_code_profile_installs_only_the_four_events_it_supports() {
        let p = command_code_profile();
        // Not settings.json: that is the file a team commits, and Conduit does not own it.
        assert_eq!(p.config_rel_path, ".commandcode/settings.local.json");
        assert!(!p.structured_todos);

        let events: Vec<&str> = p.rows.iter().map(|r| r.event).collect();
        assert_eq!(
            events,
            vec!["PreToolUse", "PostToolUse", "Stop", "SessionStart"]
        );
        // Claude-only events must never leak in: Command Code will never fire them, so
        // they would be dead keys written into someone else's settings file.
        for absent in [
            "UserPromptSubmit",
            "Notification",
            "PreCompact",
            "SessionEnd",
        ] {
            assert!(
                !events.contains(&absent),
                "{absent} is not a Command Code event"
            );
        }
    }

    #[test]
    fn command_code_hooks_serialize_in_claude_shape() {
        // Command Code implements Claude's hook SCHEMA, which is the whole reason the
        // generic installer carries over. Pin that: same nesting, same command entry.
        let entries = entries_for(&command_code_profile().rows, 8423);
        let (event, values) = entries
            .iter()
            .find(|(e, _)| *e == "SessionStart")
            .expect("SessionStart row");
        assert_eq!(*event, "SessionStart");
        let hooks = values[0]["hooks"].as_array().expect("hooks array");
        assert_eq!(hooks[0]["type"], "command");
        let cmd = hooks[0]["command"].as_str().unwrap();
        // SessionStart is how Command Code's own session id reaches Conduit, so this verb
        // is load-bearing for resume, not just for the status dot.
        assert!(carries_route(cmd, "sessionstart"), "got {cmd}");
    }

    /// The token must be minted in the same place the port is published, or a session
    /// can see a port with no matching token and the CLI is dead until the next boot.
    #[test]
    fn boot_publishes_the_port_and_the_token_together() {
        let src = include_str!("hooks.rs");
        let endpoint = src
            .find("write_endpoint_file(state.port")
            .expect("endpoint publish missing");
        let token = src
            .find("cli_open::write_token_file")
            .expect("token publish missing");
        let loop_at = src
            .find("for mut request in server.incoming_requests()")
            .unwrap();
        assert!(
            token < loop_at,
            "the token must exist before the first request is served"
        );
        assert!(endpoint < loop_at);
    }

    /// /open must be dispatched before the generic hook parsing, like /approve.
    #[test]
    fn open_route_is_dispatched_before_hook_parsing() {
        let src = include_str!("hooks.rs");
        let open = src
            .find(r#"url.starts_with("/open")"#)
            .expect("/open route missing");
        let parse = src
            .find("let (session, event) = parse_query(&url);")
            .unwrap();
        assert!(open < parse);
    }

    #[test]
    fn a_claude_clear_is_followed_and_the_known_conversation_is_kept() {
        use ClaudeConversationUpdate::*;
        // First launch / our own --resume / compact: the id we already track.
        assert_eq!(claude_conversation_update("pin", None, Some("pin")), Keep);
        assert_eq!(
            claude_conversation_update("pin", Some("c1"), Some("c1")),
            Keep
        );
        // /clear (or plan "clear context", or a fresh start after a failed resume).
        assert_eq!(
            claude_conversation_update("pin", None, Some("c1")),
            Adopt("c1".into())
        );
        assert_eq!(
            claude_conversation_update("pin", Some("c1"), Some("c2")),
            Adopt("c2".into())
        );
        // An in-TUI /resume back to the original conversation drops the capture.
        assert_eq!(
            claude_conversation_update("pin", Some("c1"), Some("pin")),
            Reset
        );
        // A payload with no usable id changes nothing.
        assert_eq!(claude_conversation_update("pin", Some("c1"), None), Keep);
        assert_eq!(
            claude_conversation_update("pin", Some("c1"), Some("  ")),
            Keep
        );
    }
}
