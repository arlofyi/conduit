//! Conduit (Tauri port) — app entry. Ports ConduitApp.swift.
//!
//! Wires together the four owners that the Swift app keeps as singletons:
//!   PtyManager (TerminalLauncher) · Store (AppStore) · HookState/server (HookServer)
//! and exposes them to the React frontend as Tauri commands.

mod agent;
mod agent_activity;
mod agent_profile;
mod agents_host;
mod agy_prompts;
mod agy_transcript;
mod agy_usage;
mod asks;
mod board;
mod bridge;
#[cfg(test)]
mod bridge_protocol;
mod bridge_view;
mod broker;
mod browser_lib;
mod claude_status;
mod claude_usage;
// `pub` so `tests/cli_open.rs` can drive the real handler with a real shim process.
mod app_control;
mod app_mcp;
pub mod cli_open;
pub mod cli_shim;
mod clipboard;
mod codex_usage;
mod commandcode_config;
mod commandcode_usage;
mod context_window;
mod continuity;
mod continuity_feed;
#[cfg(test)]
mod continuity_fixture;
mod continuity_graph;
mod continuity_read;
mod continuity_tables;
mod continuity_watch;
mod conversation_repair;
mod diag;
mod docs_access;
mod docs_journal;
mod docs_mcp;
mod fleet;
mod fleet_caller;
mod fleet_mcp;
mod fleet_news;
mod fleet_wait;
mod format;
mod fsops;
mod git;
mod git_mut;
mod hermes;
mod hook_wait;
mod hookbus;
mod hooks;
mod hotexit;
pub mod ide_diagnostics;
pub mod ide_host;
mod input_gate;
pub mod jobs;
mod lead_news;
mod local_llm;
mod local_ports;
mod machines;
mod machines_mcp;
mod memory;
mod memory_access;
mod memory_brief;
mod memory_extract;
mod memory_import;
mod memory_index;
mod memory_ingest;
mod memory_mirror;
mod memory_propose;
mod memory_rank;
mod memory_record;
mod memory_render;
mod memory_scope;
mod memory_settings;
mod memory_statement;
mod memory_store;
mod memory_text;
mod memory_vault;
mod menu;
mod mobile_devices;
mod notify;
#[cfg(target_os = "macos")]
mod open_files;
mod openrouter_usage;
mod orchestration_policy;
mod pairing;
mod phone_accounts;
mod phone_delivery;
mod phone_fs;
mod phone_inbox;
mod phone_usage;
mod phone_world;
mod plugin_agent;
mod plugin_app;
mod plugin_files;
pub mod plugin_git;
pub mod plugin_mcp;
mod plugin_native;
mod plugin_net;
mod plugin_proc;
pub mod plugin_service;
mod plugins;
mod port_tunnel;
mod project_new;
mod proposals;
mod pty;
mod report;
mod room_transcripts;
mod root_chat;
mod root_chat_agy;
mod root_chat_options;
mod root_mcp;
mod routing;
mod session_doors;
mod vault;
mod vault_commands;
mod vault_index;
mod vault_links;
mod vault_ops;
mod vault_paths;
mod vault_scan;
mod vault_watch;
// tmux is the only source of a rendered screen, and tmux is not a Windows thing.
mod lsp_host;
#[cfg(not(windows))]
mod screen_rules;
#[cfg(not(windows))]
mod screen_watch;
mod scrollback;
#[cfg_attr(windows, allow(dead_code))]
mod session_budget;
mod session_files;
mod session_options;
mod setup_facts;
mod shell_ids;
mod shell_prompt;
mod status_rules;
mod store;
mod subagents;
#[cfg(target_os = "linux")]
pub mod sudo_helper;
#[cfg(target_os = "linux")]
mod sudo_relay;
mod tailscale;
mod tasks;
mod telemetry;
mod text_search;
#[cfg_attr(windows, allow(dead_code))]
mod tmux;
mod transcript;
mod transcript_index;
mod transcript_tail;
mod transcript_user;
mod turn_end;
mod turn_review;
mod updates;
mod uploads;
mod url_key;
mod usage_tally;
mod window_registry;
mod worktree;

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

use tauri::{Emitter, Manager, State};

use hooks::HookState;
use pty::PtyManager;
use store::{Project, ProjectLayout, Session, SessionRole, Store};
use tasks::{BoardSnapshot, Card, Column, TaskBoard};

/// Suppress the console window Windows flashes when a GUI app spawns a console child
/// (`where`, `curl`, `git`, `cmd`, ...). Applies CREATE_NO_WINDOW on Windows; a no-op
/// everywhere else. Not needed for PTY sessions — portable-pty's ConPTY is already
/// headless. Apply to every `std::process::Command` before `output()`/`status()`/`spawn()`.
pub(crate) trait NoWindow {
    fn no_window(&mut self) -> &mut Self;
}

impl NoWindow for std::process::Command {
    fn no_window(&mut self) -> &mut Self {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            self.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        self
    }
}

/// Unsaved-buffer count pushed from the frontend (`set_dirty_count`), PER WINDOW LABEL.
/// Rust has no other view of editor dirtiness; the quit paths (menu.rs `quit` arm and the
/// `CloseRequested` handler below) consult it so a clean quit stays instant and
/// webview-independent, while a dirty quit round-trips for a confirm dialog.
///
/// Keyed by label because closing a SECONDARY window must only gate on that window's own
/// dirty buffers — a dirty main window must never block a profile window from closing, and
/// vice versa. The last-window quit path sums every label (`total()`): at that point every
/// open editor in the app is about to go away together.
#[derive(Default)]
pub(crate) struct DirtyGuard(pub dashmap::DashMap<String, usize>);

impl DirtyGuard {
    pub fn total(&self) -> usize {
        self.0.iter().map(|e| *e.value()).sum()
    }

    pub fn for_label(&self, label: &str) -> usize {
        self.0.get(label).map(|e| *e.value()).unwrap_or(0)
    }
}

/// SPEC-F: does a WORKER session qualify for fleet MCP via mailbox opt-in (as opposed to
/// a fleet mission)? True iff it has no mission AND has explicitly joined at least one
/// channel (the Sidebar "Share in project" toggle sets `channels: ["project"]`). Pure so
/// it's unit-testable without touching `Store`/Tauri.
fn opts_into_mailbox(has_mission: bool, channels: &[String]) -> bool {
    !has_mission && !channels.is_empty()
}

// ---- Terminal / PTY commands -------------------------------------------------

/// One `pty_spawn` at a time.
///
/// `pty_spawn` runs on the thread pool (`(async)`) so launching an agent -- a process spawn,
/// plus the hook, MCP and account files it writes first -- never stalls the UI thread that
/// also delivers keystrokes. As a plain sync command it was serialized for free, and its
/// preparation still depends on that: several steps read-modify-write files that sessions
/// SHARE (a project's hook settings, an account's agy home, an agent's config), and opening a
/// project fires one spawn per session at once. Two of those interleaving would lose one
/// write. This keeps the old one-at-a-time order, just off the UI thread.
static SPAWN_GATE: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn pty_spawn(
    app: tauri::AppHandle,
    session_id: String,
    working_directory: String,
    cols: u16,
    rows: u16,
    shell_only: bool,
    worktree_name: Option<String>,
    role: Option<String>,
    initial_prompt: Option<String>,
    // Feature C: resolved MCP server definitions for this session's allowlist. The registry
    // lives in the frontend's localStorage, so Rust can't resolve names itself -- the caller
    // sends the definitions it already holds, looked up fresh at every spawn. None =
    // inherit (no MCP flags), which is the pre-allowlist behavior.
    mcp_allowlist: Option<Vec<crate::agent::McpServer>>,
    // Names of the MCP rows that are connected SERVICES (the registry is the frontend's).
    // A private session is not allowed to call them; see `agent::service_denies`.
    mcp_services: Option<Vec<String>>,
    // IDE announce (2026-09-23 spec): whether this spawn starts a per-session IDE
    // server and points claude at it. None = true (the pref's default), so older
    // frontends keep announcing without resending the arg.
    announce_ide: Option<bool>,
    // Optional: omitted = HEADLESS spawn (the session starts with no terminal attached; one
    // attaches later by calling again with a channel). `Option<Channel>` is not a valid
    // command argument, so the id is read and bound to the calling webview below.
    on_event: Option<tauri::ipc::JavaScriptChannelId>,
    attachment: Option<String>,
    webview: tauri::Webview,
    pty: State<Arc<PtyManager>>,
    hook_state: State<Arc<HookState>>,
    fleet: State<Arc<crate::fleet::FleetState>>,
    board: State<Arc<crate::board::BoardState>>,
    store: State<Arc<Store>>,
    agy_resume: State<Arc<crate::agy_usage::AgyResumeState>>,
) -> Result<(), String> {
    let _gate = SPAWN_GATE.lock().unwrap_or_else(|e| e.into_inner());
    // A session that is already running is a RE-ATTACH, and runs none of the setup below.
    // Since terminals unmount with their page this happens on every return to a page, and
    // much of that setup is not idempotent: it appends fleet blocks to AGENTS.md, re-baselines
    // agy's conversation capture, shells out to find node, rewrites hook and MCP files.
    let channel: Option<tauri::ipc::Channel<String>> = on_event.map(|id| id.channel_on(webview));
    match &channel {
        Some(ch) => {
            if pty.reattach(&session_id, cols, rows, ch.clone(), attachment.clone()) {
                return Ok(());
            }
        }
        // Headless on a live session: it is running, which is all the caller asked.
        None => {
            if pty.has(&session_id) {
                return Ok(());
            }
        }
    }
    let port = hook_state.port.load(Ordering::SeqCst);
    let agent = if shell_only {
        crate::agent::AgentId::Claude // shell companion: agent is irrelevant
    } else {
        store.session_agent(&session_id)
    };
    let adapter = crate::agent::adapter_for(agent);

    // A private session whose agent sends its work to a cloud model, or keeps a memory
    // Conduit cannot switch off, waits for the person (owner's ruling, memory stage 3). It
    // is marked stopped so nothing starts it again by itself; the window asks.
    // A process kept alive from an earlier run (tmux) is already running: this spawn only
    // attaches to it, so there is no start left to ask about.
    if !shell_only
        && !pty.kept_alive(&session_id)
        && !spawn_start_reasons(&store, &session_id).is_empty()
    {
        store.set_session_stopped(&session_id, true);
        crate::diag::info(
            "spawn",
            "a private session waits for the person to allow its start",
        );
        return Err(crate::store::CLOUD_CONSENT_NEEDED.to_string());
    }
    // Which of Conduit's doors this session gets (memory addendum 1.4). An isolated session
    // never runs in the shared project folder.
    let door_input = store.door_input(&session_id);
    let doors = crate::session_doors::doors(&door_input);
    if !shell_only {
        crate::session_doors::may_start(&door_input)?;
    }

    // Account selection: the session's registered Claude account (its own, else the global
    // default), resolved from the store; falls back to the CONDUIT_CLAUDE_CONFIG_DIR env
    // override. Points Claude at a specific config/credentials dir without disturbing the
    // user's default `claude`. Never applied to a plain shell companion.
    let account_config_dir = if shell_only {
        None
    } else {
        store.session_account_config_dir(&session_id).or_else(|| {
            std::env::var("CONDUIT_CLAUDE_CONFIG_DIR")
                .ok()
                .filter(|s| !s.is_empty())
        })
    };

    // agy usage tracking: sync the status-line hook into the home THIS agy session will
    // actually read from (respecting the per-account HOME redirect pty.rs applies below).
    // The global toggle writes to the default account's home, but a session bound to a
    // different account uses a different `.gemini` — so install/remove per-spawn where
    // agy looks, or the panel silently never populates under the two-account split.
    if !shell_only && agent == crate::agent::AgentId::Antigravity {
        if let Some(home) = crate::agy_usage::resolve_agy_home(account_config_dir.as_deref()) {
            let enabled = crate::agy_usage::tracking_enabled(&store);
            if let Err(e) = crate::agy_usage::configure_in_home(&home, enabled) {
                crate::diag::warn("spawn", format!("agy usage tracking sync failed: {e}"));
            }
            // Resume bookkeeping. If our captured conversation id's db is gone (agy rotated /
            // the user deleted it), clear it so we start fresh and re-capture instead of
            // resuming a dead id forever. If there's nothing to resume, snapshot the existing
            // conversations so the first agyusage hook can tell which new db is THIS session's
            // (disambiguates a shared agy home -- see AgyResumeState).
            match store.session_agent_conversation_id(&session_id) {
                Some(id) if !crate::agy_usage::conversation_db_exists(&home, &id) => {
                    store.clear_session_agent_conversation_id(&session_id);
                    agy_resume.snapshot(&session_id, &home);
                }
                None => agy_resume.snapshot(&session_id, &home),
                _ => {} // valid resume in flight; nothing to capture
            }
        }
    }

    // A Conductor session gets the fleet MCP server (scoped to it via --mcp-config) and
    // the full orchestration persona. A WORKER gets the SAME MCP server, scoped to its own
    // id, but only a tiny brief instead of the Conductor's persona -- `authorize()`
    // server-side restricts it to fleet_result/fleet_note/fleet_inbox, never the
    // orchestration tools, so attaching the connection at all is safe even though the
    // persona here is minimal. A worker qualifies one of two ways: (a) it was spawned via
    // fleet_spawn (SPEC-C: it has a Mission record on the project's board), or (b) it's a
    // manual/custom session that explicitly opted into the horizontal mailbox (SPEC-F: the
    // Sidebar "Share in project" toggle sets non-empty `channels`) -- a manual session with
    // no opt-in gets neither and stays fully isolated, per the baseline design's invariant 3.
    // One session lookup, reused below for the mailbox opt-in check and the model_tier/
    // effort resolution -- avoids repeating the fleet_snapshot scan three times.
    let this_session = store
        .fleet_snapshot(&session_id)
        .and_then(|snap| snap.sessions.into_iter().find(|s| s.id == session_id));
    let mission_record = if !shell_only && role.as_deref() == Some("worker") {
        store.fleet_snapshot(&session_id).and_then(|snap| {
            board
                .query(&snap.project_id, Some(crate::board::BoardKind::Mission))
                .into_iter()
                .find(|m| m.author_session == session_id)
        })
    } else {
        None
    };
    let opted_into_mailbox = !shell_only
        && role.as_deref() == Some("worker")
        && this_session
            .as_ref()
            .is_some_and(|s| opts_into_mailbox(mission_record.is_some(), &s.channels));
    // Task 15: a session belonging to a project whose task board has been opened at least
    // once (`list_board` -> `Store::set_board_enabled`) also qualifies for the fleet MCP
    // server -- board-enabled projects want every session to be able to call `task_*`, not
    // only Conductor/mission/mailbox sessions. Resolved from `store` by session id rather
    // than threading a `Project` through the spawn path, mirroring
    // `session_account_config_dir`'s session->project lookup.
    let project_board_on = !shell_only && store.board_enabled_for_session(&session_id);
    let gets_fleet_mcp = mission_record.is_some() || opted_into_mailbox || project_board_on;
    // `--model` / `--effort`, for the adapters that verifiably take them (Claude and
    // Command Code). This used to be spelled `agent == Claude`; asking the ADAPTER means
    // adding a sixth agent with the same flags is a one-line capability rather than another
    // condition to remember here. An adapter that does not take them still RECORDS
    // model_tier/effort on the Session (fleet_spawn sets them), so they stay visible and
    // queryable -- they are simply not acted on.
    //
    // Two sources, in precedence order. A concrete `model` is what a route pins ("sonnet",
    // "google/gemini-3.7-flash"), and it wins because the user chose it for THIS session.
    // `model_tier` is the fleet's coarse cheap/standard/hard, resolved per agent.
    let takes_model_flags = !shell_only && crate::agent::adapter_for(agent).supports_model_flags();
    let agent_model = takes_model_flags
        .then(|| {
            let s = this_session.as_ref()?;
            s.model.clone().or_else(|| {
                s.model_tier
                    .as_deref()
                    .and_then(|tier| crate::agent::model_for_tier(agent, tier))
                    .map(str::to_string)
            })
        })
        .flatten();
    let agent_effort = takes_model_flags
        .then(|| this_session.as_ref().and_then(|s| s.effort.as_deref()))
        .flatten();
    let is_conductor = !shell_only
        && role.as_deref() == Some("conductor")
        && agent == crate::agent::AgentId::Claude;

    // C1 continuity: a real (non-shell) Claude session in a board-enabled project gets the
    // bundled continuity plugin's MCP tools + presence hooks via `--plugin-dir`, gated on
    // the host having Node >=22.5 (node:sqlite). `continuity_enabled` takes the RAW board
    // flag (not `project_board_on`, which already ANDs in `!shell_only`) and re-applies
    // `shell_only` itself -- passing `project_board_on` here would double-gate on
    // `!shell_only` harmlessly, but this keeps the two independent and unambiguous.
    // The Node probe shells out, so it's only run once the cheap gates already hold.
    let board_enabled_raw = store.board_enabled_for_session(&session_id);
    let is_claude_session = agent == crate::agent::AgentId::Claude;
    // A private session (silo or local-only) never gets Continuity, so its Node probe is
    // skipped too.
    let private = store.is_session_siloed(&session_id) || store.is_session_local_only(&session_id);
    // Nor does an isolated one (`session_doors`).
    let no_continuity = private || !doors.continuity;
    let continuity_precheck =
        !shell_only && is_claude_session && board_enabled_raw && !no_continuity;
    let continuity_node = continuity_precheck.then(continuity::detect_node).flatten();
    let continuity_on = continuity::continuity_enabled(
        board_enabled_raw,
        is_claude_session,
        shell_only,
        no_continuity,
        continuity_node,
    );
    let continuity_plugin_dir: Option<String> = if continuity_on {
        continuity::continuity_asset_dir(&app).map(|p| p.to_string_lossy().into_owned())
    } else {
        None
    };
    // Graceful skip: board-enabled Claude session, but no usable Node -- the board still
    // works, just without continuity's MCP tools/presence hooks. Never errors the spawn.
    if continuity_precheck && continuity_node.is_none() {
        crate::diag::warn(
            "continuity",
            "continuity coordination needs Node >=22.5; skipping -- the board still works.",
        );
    }

    // `--mcp-config`/`--append-system-prompt-file` are Claude CLI flags, carried through
    // `flags` into `build_invocation` -- ONLY meaningful for Claude. OpenCode's fleet-MCP
    // wiring goes entirely through `OPENCODE_CONFIG_CONTENT` (see the `opencode` block
    // below); passing these as bogus CLI flags to `opencode` itself would break its
    // invocation outright, so this branch is deliberately Claude-only.
    //
    // The persona rides as a FILE (`--append-system-prompt-file`), never inline: inline
    // `--append-system-prompt <~5KB persona>` overflowed cmd.exe's 8191-char command-line
    // limit on Windows once `build_invocation` doubled the flag string for its `||`
    // fallback -- the "command line is too long" Conductor-spawn failure. See
    // `fleet::write_prompt_file`.
    let fleet_mcp_port = fleet.mcp_port.load(Ordering::SeqCst);
    let wants_fleet_mcp =
        (is_conductor || gets_fleet_mcp) && agent == crate::agent::AgentId::Claude;
    // The persona; the memory brief joins it in the same file once the docs block is known.
    let persona: &str = if is_conductor {
        crate::fleet::CONDUCTOR_PERSONA
    } else if wants_fleet_mcp {
        crate::fleet::worker_brief(store.is_session_isolated(&session_id))
    } else {
        ""
    };
    // Feature C: a session with its own MCP allowlist gets a GENERATED config (the fleet
    // block, when it has one, merged with exactly the servers it allows) plus
    // `--strict-mcp-config`. Without an allowlist this resolves to precisely what it
    // resolved to before the feature existed: the fleet-only config, unstrict.
    //
    // Claude-only, deliberately: `--strict-mcp-config` is verified in `claude --help`, and
    // guessing the equivalent flag for another CLI would break its invocation outright.
    //
    // The STORE decides whether there's an allowlist and which names are in it; the caller's
    // `mcp_allowlist` is only a dictionary of how to launch them (the registry lives in the
    // frontend's localStorage, so Rust can't resolve a name to a command on its own). If the
    // two disagree -- stale frontend state, a server deleted from the registry since -- the
    // persisted names win and an unresolvable one is simply dropped.
    let denied_mcp = crate::agent::service_denies(
        !shell_only && agent == crate::agent::AgentId::Claude,
        !doors.services,
        &mcp_services.unwrap_or_default(),
    );
    // An isolated Claude session loads none of the user's servers: a strict config holding
    // only Conduit's own blocks, whatever its allowlist says (memory addendum 1.4).
    let allowlist = (!shell_only && agent == crate::agent::AgentId::Claude)
        .then(|| {
            if doors.user_mcp {
                store.session_mcp_servers(&session_id)
            } else {
                Some(Vec::new())
            }
        })
        .flatten()
        .map(|names| {
            let defs = mcp_allowlist.unwrap_or_default();
            let mut chosen: Vec<crate::agent::McpServer> = names
                .iter()
                .filter_map(|n| defs.iter().find(|d| &d.name == n).cloned())
                .collect();
            // `--strict-mcp-config` suppresses PLUGIN-provided MCP servers (verified against
            // Claude Code v2.1.222 -- see `plugin_mcp_servers`). Continuity's coordination
            // tools arrive that way, so without this a session that merely trimmed its MCP
            // list would silently lose them while its prompt still claimed to have them.
            // Carrying the plugin's own declarations into the generated config keeps the
            // allowlist a statement about the USER's servers, not a hidden opt-out from a
            // feature the project turned on.
            if let Some(dir) = continuity_plugin_dir.as_deref() {
                match std::fs::read_to_string(std::path::Path::new(dir).join(".mcp.json")) {
                    Ok(manifest) => chosen.extend(crate::agent::plugin_mcp_servers(dir, &manifest)),
                    Err(e) => crate::diag::warn("spawn", format!("continuity plugin .mcp.json unreadable ({e}); its tools will be missing under a session MCP allowlist")),
                }
            }
            chosen
        });
    let fleet_only_config =
        || wants_fleet_mcp.then(|| crate::fleet::write_mcp_config(fleet_mcp_port, &session_id));
    let (mcp_config_path, strict_mcp) = match allowlist {
        Some(servers) => {
            let fleet_block =
                wants_fleet_mcp.then(|| crate::fleet::mcp_config_json(fleet_mcp_port, &session_id));
            let json = crate::agent::session_mcp_config_json(&servers, fleet_block.as_deref());
            let path = crate::store::data_dir().join(format!("session-mcp-{session_id}.json"));
            match std::fs::write(&path, json) {
                Ok(()) => (Some(path.to_string_lossy().to_string()), true),
                Err(e) => {
                    // Never fail a spawn over MCP: fall back to inherit-everything.
                    crate::diag::warn(
                        "spawn",
                        format!("session mcp-config write failed ({e}); inheriting MCP"),
                    );
                    (fleet_only_config().flatten(), false)
                }
            }
        }
        None => (fleet_only_config().flatten(), false),
    };

    // Machines: a real, non-private session whose project was given a machine gets the
    // machines MCP server. Decided here only for DELIVERY -- every call is checked again
    // when it is made (`machines_mcp`), so a project taken off a machine loses it at once.
    // Claude takes it merged into its `--mcp-config` file (never strict because of this:
    // `strict_mcp` is untouched); Command Code takes it in its worktree `.mcp.json` below.
    let machines_block = (!shell_only)
        .then(|| {
            let ms = app.try_state::<Arc<machines::Machines>>()?;
            let caller = machines::caller_for(&store.list(), &session_id)?;
            ms.any_for(&caller.project_id)
                .then(|| machines_mcp::mcp_config_json(&ms, &session_id))
                .flatten()
        })
        .flatten();
    let mcp_config_path = match (&machines_block, is_claude_session) {
        (Some(block), true) => {
            let existing = mcp_config_path
                .as_deref()
                .and_then(|p| std::fs::read_to_string(p).ok());
            let path = crate::store::data_dir().join(format!("session-mcp-{session_id}.json"));
            match write_owner_only(
                &path,
                &crate::agent::add_mcp_block(existing.as_deref(), block),
            ) {
                Ok(()) => Some(path.to_string_lossy().to_string()),
                Err(e) => {
                    crate::diag::warn(
                        "spawn",
                        format!(
                            "machines mcp-config write failed ({e}); starting without machines"
                        ),
                    );
                    mcp_config_path
                }
            }
        }
        _ => mcp_config_path,
    };
    // App control: every real, non-private session can operate Conduit itself
    // (`app_mcp`). Like machines, this only decides DELIVERY -- each call is checked again
    // when it is made -- and it never makes the config strict.
    let app_block = (!shell_only)
        .then(|| {
            app_control::caller_for(&store.list(), &session_id)?;
            app_mcp::mcp_config_json(&session_id)
        })
        .flatten();
    let mcp_config_path = match (&app_block, is_claude_session) {
        (Some(block), true) => {
            let existing = mcp_config_path
                .as_deref()
                .and_then(|p| std::fs::read_to_string(p).ok());
            let path = crate::store::data_dir().join(format!("session-mcp-{session_id}.json"));
            match write_owner_only(
                &path,
                &crate::agent::add_mcp_block(existing.as_deref(), block),
            ) {
                Ok(()) => Some(path.to_string_lossy().to_string()),
                Err(e) => {
                    crate::diag::warn(
                        "spawn",
                        format!("app mcp-config write failed ({e}); starting without app control"),
                    );
                    mcp_config_path
                }
            }
        }
        _ => mcp_config_path,
    };
    // Docs: a real, non-private session whose project the user switched on gets the vault's
    // tool server (`docs_mcp`). Delivery only, as above: every call is checked again.
    let docs_block = (!shell_only)
        .then(|| {
            let vault = app.try_state::<Arc<vault_watch::VaultState>>()?;
            // Its project's memory being on is enough too: `memory_history` is on the same
            // server (memory spec 6.8), and the server decides again on every call.
            let memory = app.try_state::<Arc<memory::Memory>>();
            let reads = docs_mcp::session_has_docs(
                &store,
                &vault,
                memory.as_deref().map(|m| m.as_ref()),
                &session_id,
            );
            // Or its brief: an isolated session has no vault and no project history, but
            // its own memory (`brief_offered`).
            let history = memory
                .as_ref()
                .is_some_and(|m| docs_mcp::brief_offered(m, &store, &session_id));
            (reads || history).then_some(())?;
            docs_mcp::session_config_json(&session_id)
        })
        .flatten();
    let mcp_config_path = match (&docs_block, is_claude_session) {
        (Some(block), true) => {
            let existing = mcp_config_path
                .as_deref()
                .and_then(|p| std::fs::read_to_string(p).ok());
            let path = crate::store::data_dir().join(format!("session-mcp-{session_id}.json"));
            match write_owner_only(
                &path,
                &crate::agent::add_mcp_block(existing.as_deref(), block),
            ) {
                Ok(()) => Some(path.to_string_lossy().to_string()),
                Err(e) => {
                    crate::diag::warn(
                        "spawn",
                        format!("docs mcp-config write failed ({e}); starting without the vault"),
                    );
                    mcp_config_path
                }
            }
        }
        _ => mcp_config_path,
    };
    // The memory brief (memory spec 6.8): a Claude session that can read its project's memory
    // starts with it, after its persona, in its one `--append-system-prompt-file`.
    let brief = (docs_block.is_some() && is_claude_session)
        .then(|| {
            let memory = app.try_state::<Arc<memory::Memory>>()?;
            docs_mcp::brief_for_session(&memory, &store, &session_id)
        })
        .flatten();
    let system_prompt_file =
        crate::fleet::write_prompt_file(&session_id, &[persona, brief.as_deref().unwrap_or("")]);
    // App plugins: every approved, enabled full-access plugin (`plugin_app::may_run`, none
    // in a no-plugins launch) gives a real Claude session its skills -- the snapshot taken
    // at approval, never the live folder -- and, unless the session is private or has its
    // own MCP allowlist, its MCP servers. Delivered like app control, never strict. A
    // plugin that cannot be read contributes nothing; nothing here fails the spawn.
    // Command Code reads plugins only when its block will be written: the same condition as
    // the worktree `.mcp.json` below (a worktree it does not take as a flag, with fleet MCP).
    let command_code_gets_block = agent == crate::agent::AgentId::CommandCode
        && worktree_name.is_some()
        && !adapter.supports_worktree()
        && gets_fleet_mcp
        && adapter.project_mcp_config_rel_path().is_some();
    let plugin_contributors = if !shell_only && (is_claude_session || command_code_gets_block) {
        plugin_agent::contributors_cached(&store)
    } else {
        Vec::new()
    };
    // The decision itself is `plugin_agent::spawn_plugins` (pure, tested). The plugin-tools
    // server (`plugin_mcp`) rides the same block, under the same rules, and only when some
    // plugin may run: with none, the spawn is exactly as before. Each call is checked again
    // when it is made. Never added to `--allowedTools`.
    let plugin_agent::SpawnPlugins {
        plugin_dirs: plugin_snapshot_dirs,
        mcp_block: plugin_block,
    } = plugin_agent::spawn_plugins(&plugin_agent::SpawnInput {
        contributors: &plugin_contributors,
        private: store.is_session_siloed(&session_id) || store.is_session_local_only(&session_id),
        isolated: door_input.isolated,
        strict: strict_mcp,
        is_claude: is_claude_session,
        command_code_gets_block,
        is_caller: !plugin_contributors.is_empty()
            && app_control::caller_for(&store.list(), &session_id).is_some(),
        tools_port: plugin_mcp::port(),
        session_id: &session_id,
    });
    let mcp_config_path = match (&plugin_block, is_claude_session) {
        (Some(block), true) => {
            let existing = mcp_config_path
                .as_deref()
                .and_then(|p| std::fs::read_to_string(p).ok());
            let path = crate::store::data_dir().join(format!("session-mcp-{session_id}.json"));
            match write_owner_only(
                &path,
                &crate::agent::add_mcp_block(existing.as_deref(), block),
            ) {
                Ok(()) => Some(path.to_string_lossy().to_string()),
                Err(e) => {
                    crate::diag::warn(
                        "spawn",
                        format!(
                            "plugin mcp-config write failed ({e}); starting without plugin servers"
                        ),
                    );
                    mcp_config_path
                }
            }
        }
        _ => mcp_config_path,
    };
    // Conduit's own skills, as bundled plugins: `conduit` for every real Claude session,
    // `machines` only beside the machines server; then the app plugins' snapshots.
    let mut extra_plugin_dirs: Vec<String> = Vec::new();
    if !shell_only && is_claude_session {
        let mut add = |name: &str| {
            if let Some(dir) = continuity::bundled_plugin_dir(&app, name) {
                extra_plugin_dirs.push(dir.to_string_lossy().into_owned());
            }
        };
        // Not for an isolated session: its skills teach app control (`session_doors`).
        if doors.conduit_skill {
            add("conduit-plugin");
        }
        if machines_block.is_some() {
            add("conduit-machines-plugin");
        }
        extra_plugin_dirs.extend(plugin_snapshot_dirs);
    }

    // Feature 4 silo: a siloed session must not stream its output to any remote
    // (mobile-bridge) viewer, with private mode on or off. Resolved here so the PTY reader can
    // gate its fan-out.
    let suppress_remote = !shell_only && store.is_session_siloed(&session_id);

    // Hermes: always write the per-session overlay for a real Hermes session -- the
    // status hooks are not optional, and the endpoint block rides along only when the
    // user enabled routing for Hermes. A local-only session (private mode or not) refuses a
    // non-local endpoint outright rather than silently routing sensitive work at a cloud
    // aggregator: `is_local()` is the check, not `enabled`, because OpenRouter is a
    // perfectly valid endpoint that happens not to be local.
    let hermes_cfg = if !shell_only && agent == crate::agent::AgentId::Hermes {
        // A session that was switched to another endpoint comes back on THAT endpoint, not
        // on the agent's current default. Falls back to the default when the pinned slug no
        // longer names anything -- an endpoint the user has since deleted must degrade to
        // "the normal one", never to "no endpoint at all".
        let settings = session_endpoint(&store, crate::agent::AgentId::Hermes, &session_id);
        let must_be_local = store.is_session_local_only(&session_id);
        let usable = settings.is_ready() && (!must_be_local || settings.is_local());
        if settings.is_ready() && !usable {
            crate::diag::warn(
                "spawn",
                "a hermes session is local-only, but its configured \
                 endpoint is not local -- routing skipped, the session runs on its own config.",
            );
        }
        // The pool is what `/model --provider` can reach mid-session, so the silo has to
        // filter it too. Writing a cloud endpoint into a local-only session's config would
        // leave the agent one slash command away from routing siloed work through
        // OpenRouter -- the launch-time `usable` check above would have been decoration.
        let keys = store.provider_keys_for_pool(crate::agent::AgentId::Hermes);
        let pool: Vec<(crate::store::ProviderSettings, Option<String>)> = store
            .endpoint_pool(crate::agent::AgentId::Hermes)
            .into_iter()
            .filter(|e| !must_be_local || e.is_local())
            .map(|e| {
                let key = keys
                    .iter()
                    .find(|(url, _)| url.trim() == e.base_url.trim())
                    .map(|(_, k)| k.clone());
                (e, key)
            })
            .collect();
        crate::hermes::build_spawn_config(
            &session_id,
            port,
            usable.then_some(&settings),
            store.provider_key(crate::agent::AgentId::Hermes).as_deref(),
            &pool,
            docs_block
                .is_some()
                .then(|| docs_mcp::session_url(&session_id))
                .flatten()
                .as_deref(),
        )
    } else {
        None
    };

    // OpenCode local provider: route the session to the configured local/self-hosted
    // endpoint. None (feature off / not an OpenCode session / settings incomplete) spawns
    // untouched. Pinning (`enabled_providers: ["conduit"]`) applies globally by user
    // choice, or is forced for a local-only session (private mode or not) — the
    // "guaranteed local model" half of the trust-boundary silo.
    let opencode = if !shell_only && agent == crate::agent::AgentId::OpenCode {
        let mut settings = store.opencode_settings();
        // A local-only session (private mode or not) must reach a LOCAL endpoint or none.
        // `pin_local` is not the test: it only says "don't fall back elsewhere", which is
        // equally true of OpenRouter, so pinning a cloud aggregator would satisfy the flag
        // while defeating the silo. Drop the routing instead of honouring it.
        let must_be_local = store.is_session_local_only(&session_id);
        if must_be_local && settings.is_ready() && !settings.is_local() {
            crate::diag::warn(
                "spawn",
                "an opencode session is local-only, but its configured \
                 endpoint is not local -- routing skipped, the session runs on its own config.",
            );
            settings.enabled = false;
        }
        let pin = settings.pin_local || must_be_local;
        let base =
            crate::agent::build_opencode_config(&settings, store.opencode_key().as_deref(), pin);
        // Memory (memory stage 3): the docs server, and the brief as an instructions file.
        let base = match docs_block
            .is_some()
            .then(|| docs_mcp::session_url(&session_id))
            .flatten()
        {
            Some(url) => {
                let brief_file = app
                    .try_state::<Arc<memory::Memory>>()
                    .and_then(|m| docs_mcp::brief_for_session(&m, &store, &session_id))
                    .and_then(|text| {
                        let path = crate::store::data_dir().join(format!("brief-{session_id}.md"));
                        write_owner_only(&path, &text)
                            .ok()
                            .map(|()| path.to_string_lossy().into_owned())
                    });
                Some(crate::agent::inject_docs(base, &url, brief_file.as_deref()))
            }
            None => base,
        };
        if gets_fleet_mcp {
            // SPEC-A Tier 1 / SPEC-F: an OpenCode fleet worker (or a manual worker opted
            // into the mailbox) gets the SAME fleet MCP server a Claude worker does,
            // layered on top of whatever local-model config applies (or nothing, if
            // local-model routing is off) -- Tier-1 participation must
            // work independently of that feature.
            let mcp_port = fleet.mcp_port.load(Ordering::SeqCst);
            Some(crate::agent::inject_fleet_mcp(base, mcp_port, &session_id))
        } else {
            base
        }
    } else {
        None
    };

    let (cwd, worktree_arg, settings_path) = if shell_only {
        (working_directory.clone(), None, None)
    } else if worktree_name.is_some() && adapter.supports_worktree() {
        let slug = worktree_name.as_deref().unwrap();
        let settings = hooks::write_settings_file(port);
        let wt_path = worktree::worktree_path(&working_directory, slug);
        let exists = Path::new(&wt_path).exists();
        let (cwd, worktree_arg) =
            worktree::spawn_target(&working_directory, slug, &wt_path, exists);
        (cwd, worktree_arg, settings)
    } else if worktree_name.is_some() && !adapter.supports_worktree() {
        // SPEC-A: Conduit-driven worktree isolation for the four adapters with no
        // built-in `--worktree` flag. `Store::add_session` already computes
        // `worktree_path`/`branch` agent-agnostically when `use_worktree=true` -- this is
        // the first place that path is actually REALIZED on disk for a non-Claude agent
        // (previously silently inert; see Audit Finding 1).
        let slug = worktree_name.as_deref().unwrap();
        let wt_path = worktree::worktree_path(&working_directory, slug);
        let branch = worktree::branch_name(slug);
        if !Path::new(&wt_path).exists() {
            let base_ref =
                crate::git::current_branch(&working_directory).unwrap_or_else(|| "HEAD".into());
            if let Err(e) = worktree::add(&working_directory, &wt_path, &branch, &base_ref) {
                crate::diag::error(
                    "worktree",
                    format!("git worktree add failed for {slug}: {e}"),
                );
                // Fail-safe: surface the error rather than silently spawning unisolated in
                // the shared project root -- an isolation failure must be visible, never
                // quietly downgraded to "no isolation".
                return Err(format!("worktree setup failed: {e}"));
            }
        }
        // Install file-based adapters into the worktree. Codex receives its hooks
        // through CLI overrides and only needs old project entries cleaned up.
        if agent == crate::agent::AgentId::Codex {
            hooks::remove_codex_project_hooks(&wt_path);
        } else if let Some(profile) = adapter.hooks_profile() {
            hooks::install_profile(&wt_path, port, &profile);
        }
        if let Some(plugin) = adapter.plugin_profile() {
            hooks::install_plugin(&wt_path, port, &plugin);
        }
        // §7.4: brief a Tier-2/3 worker via AGENTS.md since it has no MCP channel to learn
        // its mission from. Only fires for a real fleet_spawn mission -- never for a
        // manual/custom session that merely happens to use a worktree.
        if let Some(mission) = &mission_record {
            hooks::write_mission_context(&wt_path, &mission.payload);
        }
        // SPEC-A Tier 1 for a non-Claude adapter: Command Code has no `--mcp-config`
        // flag, but it does read `<cwd>/.mcp.json`, and a Conduit-driven worktree IS this
        // worker's cwd -- so the same session-scoped fleet MCP server a Claude worker gets
        // is delivered as a file instead of a flag. That is what turns a Command Code
        // worker from "status only, hand back nothing" into a real fleet participant with
        // `fleet_result` and the mailbox.
        //
        // Deliberately only on the WORKTREE path. The non-worktree branch below runs in
        // the shared project root, where writing `.mcp.json` would both drop an untracked
        // file into the user's checkout and give every session in that project the same
        // session-scoped callback URL -- so a manual Command Code session stays on the
        // status channel alone.
        if gets_fleet_mcp {
            if let Some(rel) = adapter.project_mcp_config_rel_path() {
                let mcp_port = fleet.mcp_port.load(Ordering::SeqCst);
                crate::fleet::write_project_mcp_config(&wt_path, rel, mcp_port, &session_id);
                // The machines server rides the same file, and only here: this worktree
                // is one session's own directory.
                for block in machines_block
                    .iter()
                    .chain(app_block.iter())
                    .chain(docs_block.iter())
                    .chain(plugin_block.iter())
                {
                    let file = std::path::Path::new(&wt_path).join(rel);
                    let existing = std::fs::read_to_string(&file).ok();
                    let _ = write_owner_only(
                        &file,
                        &crate::agent::add_mcp_block(existing.as_deref(), block),
                    );
                }
                // The tools are useless if the worker does not know it has them, and
                // this adapter has no system-prompt flag to be told through.
                hooks::write_worker_brief_context(&wt_path, store.is_session_isolated(&session_id));
            }
        }
        // Memory (memory stage 3): an adapter that reads `<cwd>/.mcp.json` (Command Code)
        // gets the docs server there even when it is no fleet worker, and is told in
        // `AGENTS.md`. This worktree is the session's own folder.
        if !gets_fleet_mcp {
            if let (Some(block), Some(rel)) = (&docs_block, adapter.project_mcp_config_rel_path()) {
                let file = std::path::Path::new(&wt_path).join(rel);
                let existing = std::fs::read_to_string(&file).ok();
                let _ = write_owner_only(
                    &file,
                    &crate::agent::add_mcp_block(existing.as_deref(), block),
                );
            }
        }
        if docs_block.is_some() && adapter.project_mcp_config_rel_path().is_some() {
            hooks::write_memory_context(&wt_path);
        }
        // SPEC-A Tier 2: Codex has no MCP, so its structured result rides the hook
        // channel instead -- provision the schema (and, on Windows, the curl helper
        // script) its build_invocation references, for every Codex worktree spawn, not
        // only a fleet-spawned one (a manual Codex session run with "use worktree" gets
        // the same `codex exec` result-reporting behavior for free).
        if agent == crate::agent::AgentId::Codex {
            if let Err(e) = hooks::write_codex_result_schema(&wt_path) {
                crate::diag::warn("spawn", format!("failed to write codex result schema: {e}"));
            }
            #[cfg(windows)]
            if let Err(e) = hooks::write_codex_result_script(&wt_path, port) {
                crate::diag::warn("spawn", format!("failed to write codex result script: {e}"));
            }
        }
        (wt_path, None, None)
    } else {
        // Normal session: file-based agents install status hooks, while Codex gets
        // per-launch hooks in pty.rs. OpenCode installs a JS status plugin.
        if agent == crate::agent::AgentId::Codex {
            hooks::remove_codex_project_hooks(&working_directory);
        } else if let Some(profile) = adapter.hooks_profile() {
            hooks::install_profile(&working_directory, port, &profile);
        }
        if let Some(plugin) = adapter.plugin_profile() {
            hooks::install_plugin(&working_directory, port, &plugin);
        }
        (working_directory.clone(), None, None)
    };

    // Agent Teams: the switch and the pinned teammate mode ride a `--settings` file (see
    // `hooks::agent_teams_settings` for why not the environment). `--settings` takes one
    // file, so a worktree session's hooks file is replaced by one carrying both. If the
    // write fails the session starts as a plain one rather than not at all.
    let settings_path = if !shell_only
        && agent == crate::agent::AgentId::Claude
        && store.session_agent_teams(&session_id)
    {
        hooks::write_agent_teams_settings_file(port, settings_path.is_some()).or(settings_path)
    } else {
        settings_path
    };
    // Claude's file tools stay out of other scopes' memory, other private compartments and
    // other private sessions' work (memory stage 3). Kept out of the tools, not out of the
    // files: the shell can still read them (memory spec 9).
    let settings_path = if !shell_only && agent == crate::agent::AgentId::Claude {
        let denied = app
            .try_state::<Arc<memory::Memory>>()
            .map(|m| claude_read_denies(&store, &m, &session_id))
            .unwrap_or_default();
        hooks::write_session_settings(
            &session_id,
            settings_path.as_deref(),
            &denied.trees,
            &denied.files,
        )
        .or(settings_path)
    } else {
        settings_path
    };

    // Resume token: the agent's own captured conversation id. agy resumes via
    // `--conversation=<id>` and Command Code via `--session <id>`; Claude resumes it in
    // place of its pinned session id once a `/clear` (or similar) has moved it on. None for
    // shell-only companions and for a session we haven't captured an id for yet.
    let resume_token = (!shell_only)
        .then(|| store.session_agent_conversation_id(&session_id))
        .flatten();

    // IDE announce (2026-09-23 spec): bind this session's own WS/MCP server, write its
    // lock file where THIS session's claude will look (the account redirect moves the
    // whole config home), and carry the port into the spawn env. Claude-only — the
    // protocol is Claude's — and never for the companion shell. A failure to bind
    // degrades to a plain terminal; it must never fail the spawn.
    let ide_port =
        if !shell_only && agent == crate::agent::AgentId::Claude && announce_ide.unwrap_or(true) {
            let ide_state: State<Arc<crate::ide_host::IdeHost>> = app.state();
            // Ambient CLAUDE_CONFIG_DIR moves the lock dir the same way it moves the
            // transcript store (see `pty::claude_projects_dir`).
            let ambient_cfg = std::env::var("CLAUDE_CONFIG_DIR")
                .ok()
                .filter(|s| !s.is_empty());
            let lock_base = account_config_dir.clone().or(ambient_cfg);
            let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
            let lock_dir = crate::ide_host::lock_dir(lock_base.as_deref(), &home);
            let events: Arc<dyn crate::ide_host::IdeEvents> =
                Arc::new(TauriIdeEvents { app: app.clone() });
            let port = ide_state.start_for_session(
                &session_id,
                &cwd,
                &lock_dir,
                store.session_ide_port(&session_id),
                events,
            );
            if let Some(p) = port {
                store.set_session_ide_port(&session_id, p);
            }
            port
        } else {
            None
        };
    if agent == crate::agent::AgentId::Codex {
        if let Err(e) = hooks::write_codex_hook_relay() {
            crate::diag::warn("spawn", format!("failed to write codex hook relay: {e}"));
        }
    }
    let sid_for_log = session_id.clone();
    // What the folder holds before the agent starts, so its first turn's edits are seen
    // (memory stage 3, `Memory::scan_files`). Git runs on its own thread.
    if !shell_only {
        if let (Some(m), Some(facts)) = (
            app.try_state::<Arc<memory::Memory>>()
                .map(|m| m.inner().clone()),
            store.memory_facts(&session_id),
        ) {
            m.session_spawned(&facts.session_id);
            std::thread::spawn(move || m.scan_files_baseline(&facts));
        }
    }
    let res = pty.spawn(
        session_id,
        cwd,
        cols,
        rows,
        port,
        shell_only,
        worktree_arg,
        settings_path,
        mcp_config_path,
        continuity_plugin_dir,
        extra_plugin_dirs,
        system_prompt_file,
        initial_prompt,
        account_config_dir,
        agent,
        suppress_remote,
        doors.own_memory_off,
        docs_block.is_some(),
        opencode,
        hermes_cfg,
        is_conductor,
        agent_model,
        agent_effort.map(str::to_string),
        resume_token,
        strict_mcp,
        denied_mcp,
        ide_port,
        channel,
        attachment,
    );
    match &res {
        Ok(()) if !shell_only => diag::bump(diag::Counter::SessionsSpawned),
        Ok(()) => {}
        Err(e) => {
            diag::bump(diag::Counter::SpawnFailures);
            diag::error("spawn", format!("session {sid_for_log}: {e}"));
        }
    }
    res
}

/// `IdeEvents` over Tauri's event bus: the connection loop's side effects become
/// frontend events. Payload keys are camelCase to match every other Conduit event.
struct TauriIdeEvents {
    app: tauri::AppHandle,
}

impl crate::ide_host::IdeEvents for TauriIdeEvents {
    fn open_diff(&self, session_id: &str, diff_id: &str, args: &serde_json::Value) {
        let _ = self.app.emit(
            "ide-open-diff",
            serde_json::json!({
                "sessionId": session_id,
                "diffId": diff_id,
                "oldFilePath": args["old_file_path"],
                "newFilePath": args["new_file_path"],
                "newFileContents": args["new_file_contents"],
                "tabName": args["tab_name"],
            }),
        );
    }
    fn open_file(&self, session_id: &str, path: &str, reveal: Option<(u32, u32)>) {
        let reveal = reveal.map(|(line, col)| serde_json::json!({"line": line, "col": col}));
        let _ = self.app.emit(
            "ide-open-file",
            serde_json::json!({"sessionId": session_id, "filePath": path, "reveal": reveal}),
        );
    }
    fn diff_closed(&self, session_id: &str, tab_name: Option<&str>) {
        let _ = self.app.emit(
            "ide-diff-closed",
            serde_json::json!({"sessionId": session_id, "tabName": tab_name}),
        );
    }
}

/// The human's verdict on a parked openDiff. Keep ⇒ claude receives
/// `[FILE_SAVED, contents]` and writes the file itself; reject ⇒ `[DIFF_REJECTED]`.
#[tauri::command]
fn ide_diff_verdict(
    session_id: String,
    diff_id: String,
    keep: bool,
    contents: Option<String>,
    ide: State<Arc<crate::ide_host::IdeHost>>,
) -> Result<bool, String> {
    Ok(ide.resolve_diff(&session_id, &diff_id, keep, contents.as_deref()))
}

/// Editor context push (project-scoped): the frontend sends the active file,
/// selection, open tabs and markers whenever they change; the IDE host caches them
/// per session and answers claude's read tools from that cache.
#[tauri::command]
fn ide_editor_context(
    project_id: String,
    context: crate::ide_host::EditorContext,
    ide: State<Arc<crate::ide_host::IdeHost>>,
    store: State<Arc<Store>>,
) -> Result<(), String> {
    let session_ids = store.project_session_ids(&project_id);
    ide.update_context(&session_ids, &context);
    Ok(())
}

/// The editor's live selection, routed to ONE session (`ide_host::route_selection`).
/// `kind`: `set` (with `selection`), `release` (with `path`: the editor let go of it), or
/// `retarget` (the session the user is looking at changed).
#[tauri::command]
fn ide_selection(
    project_id: String,
    target_session_id: Option<String>,
    kind: String,
    selection: Option<serde_json::Value>,
    path: Option<String>,
    ide: State<Arc<crate::ide_host::IdeHost>>,
) -> Result<(), String> {
    use crate::ide_host::SelInput;
    let target = target_session_id;
    let input = match (kind.as_str(), selection, path) {
        ("set", Some(sel), _) => SelInput::Set { target, sel },
        ("release", _, Some(path)) => SelInput::Release { target, path },
        ("retarget", _, _) => SelInput::Retarget { target },
        _ => return Err(format!("bad ide_selection kind {kind:?}")),
    };
    ide.route(&project_id, input);
    Ok(())
}

/// Which checkers feed `getDiagnostics` (Settings -> General). Per machine, so the
/// frontend owns the pref and pushes it at boot and on change.
#[tauri::command]
fn ide_set_diagnostics_prefs(
    typescript: bool,
    rust: bool,
    ide: State<Arc<crate::ide_host::IdeHost>>,
) {
    ide.diagnostics()
        .set_prefs(crate::ide_diagnostics::Prefs { typescript, rust });
}

/// Every cached directory's diagnostics, for an editor that mounts after the runs
/// already broadcast theirs.
#[tauri::command]
fn ide_diagnostics_snapshot(ide: State<Arc<crate::ide_host::IdeHost>>) -> serde_json::Value {
    serde_json::Value::Array(
        ide.diagnostics()
            .snapshot()
            .into_iter()
            .map(|(dir, files)| serde_json::json!({"dir": dir, "files": files}))
            .collect(),
    )
}

/// The editor saved a file: re-check the session directories that contain it.
#[tauri::command]
fn ide_file_saved(path: String, ide: State<Arc<crate::ide_host::IdeHost>>) {
    ide.diagnostics().file_saved(std::path::Path::new(&path));
}

/// Explicit "send this selection to claude" — an at_mentioned notification into one
/// session's prompt.
#[tauri::command]
fn ide_at_mention(
    session_id: String,
    file_path: String,
    line_start: u64,
    line_end: u64,
    ide: State<Arc<crate::ide_host::IdeHost>>,
) -> Result<(), String> {
    ide.at_mention(&session_id, &file_path, line_start, line_end);
    Ok(())
}

#[tauri::command]
fn pty_write(session_id: String, data: String, pty: State<Arc<PtyManager>>) -> Result<(), String> {
    pty.write_human(&session_id, &data)
}

#[tauri::command]
fn pty_resize(
    session_id: String,
    cols: u16,
    rows: u16,
    pty: State<Arc<PtyManager>>,
) -> Result<(), String> {
    pty.resize(&session_id, cols, rows)
}

// Thread pool, not the main thread: see the note on `remove_session`.
#[tauri::command(async)]
fn pty_kill(session_id: String, pty: State<Arc<PtyManager>>) {
    pty.kill(&session_id);
}

/// Sync on purpose: one mutex write, and it must not queue behind spawns. Clears the output
/// sink only if `attachment` is still the one that installed it (see `detach_attachment`).
#[tauri::command]
fn pty_detach(session_id: String, attachment: String, pty: State<Arc<PtyManager>>) -> bool {
    pty.detach_attachment(&session_id, &attachment)
}

/// Destroy every companion shell of a session (not the agent).
#[tauri::command(async)]
fn pty_kill_shells(session_id: String, pty: State<Arc<PtyManager>>) {
    pty.kill_shells(&session_id);
}

/// Which worktree of `project_path`'s repository `cwd` is in (its root), or None when
/// `cwd` is elsewhere. Spawns git, so it runs on the thread pool.
#[tauri::command(async)]
fn worktree_root(project_path: String, cwd: String) -> Option<String> {
    worktree::root_for(&project_path, &cwd)
}

#[tauri::command]
fn pty_is_running(session_id: String, pty: State<Arc<PtyManager>>) -> bool {
    pty.has(&session_id)
}

/// See `PtyManager::kept_alive`. Runs tmux, so it is off the UI thread.
#[tauri::command(async)]
fn pty_kept_alive(session_id: String, pty: State<Arc<PtyManager>>) -> bool {
    pty.kept_alive(&session_id)
}

/// What the Settings toggle needs to know: can this machine persist sessions at all, and
/// which tmux would it use. `available: false` is what makes the toggle render disabled
/// with an install hint instead of silently doing nothing when switched on.
#[derive(serde::Serialize)]
struct TmuxInfo {
    /// Can this platform persist sessions AT ALL. False on Windows, where tmux does not
    /// exist and no install would change that.
    ///
    /// Separate from `available` because the two call for opposite UI: `available: false`
    /// with `supported: true` is a fixable gap and earns an install hint, while
    /// `supported: false` is a property of the OS and must NOT tell someone to go install
    /// tmux with their package manager.
    supported: bool,
    available: bool,
    path: Option<String>,
    /// How to install tmux on this host, when there is a sensible suggestion. Resolved here
    /// rather than in the UI because the right answer depends on the platform AND on what is
    /// already installed -- a hardcoded `brew install tmux` is wrong on every Linux and on a
    /// Mac without Homebrew.
    install: Option<tmux::InstallHint>,
}

/// Whether the in-app browser can be used here: Chrome, and the driver library. Stats
/// only, no process started.
#[tauri::command(async)]
fn browser_fact() -> browser_lib::BrowserFact {
    browser_lib::fact(&crate::store::data_dir())
}

/// Downloads and installs the browser's driver library. On the blocking pool: the
/// download may take two minutes.
#[tauri::command]
async fn browser_lib_install(force: Option<bool>) -> Result<(), String> {
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        browser_lib::install(&crate::store::data_dir(), force)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn browser_lib_remove() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        browser_lib::remove(&browser_lib::lib_dir(&crate::store::data_dir()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What the welcome's computer check found. Async: it starts processes (a login shell for
/// `claude --version`, git, tmux), each under its own deadline.
#[tauri::command(async)]
fn setup_facts() -> setup_facts::SetupFacts {
    setup_facts::read()
}

#[tauri::command(async)]
fn tmux_available(pty: State<Arc<PtyManager>>) -> TmuxInfo {
    #[cfg(not(windows))]
    {
        let path = pty.tmux_path().map(|p| p.to_string_lossy().into_owned());
        let available = path.is_some();
        TmuxInfo {
            supported: true,
            available,
            path,
            install: if available {
                None
            } else {
                tmux::install_hint_here()
            },
        }
    }
    // tmux is Unix-only, and Conduit on Windows keeps the non-persistent path.
    #[cfg(windows)]
    {
        let _ = pty;
        TmuxInfo {
            supported: false,
            available: false,
            path: None,
            install: None,
        }
    }
}

/// Which of `session_ids` still have background work running under their agent (a shell
/// left by a background command, a dev server, a watcher). The idle auto-stop asks this
/// before retiring a session whose hooks say "done": a finished TURN is not a finished
/// agent. One process-table snapshot answers the whole batch. See `agent_activity`.
///
/// A Claude session with a subagent still working is busy too. Background subagents run
/// inside the `claude` process, never in a shell, so the process tree cannot show them --
/// their own `meta.json` (`subagents::has_running_subagent`) can.
///
/// So is a session one of whose shells is running a command. Stopping a session retires
/// every shell with it, so a dev server in a shell would otherwise die minutes after the
/// agent's turn ended. A shell at its prompt does not count (`has_running_command`).
#[tauri::command(async)]
fn busy_sessions(
    session_ids: Vec<String>,
    pty: State<Arc<PtyManager>>,
    store: State<Arc<store::Store>>,
    jobs: State<Arc<jobs::Jobs>>,
) -> Vec<String> {
    busy_among(session_ids, &pty, &store, &jobs)
}

/// The sessions whose chat is open on a paired phone, which idle auto-stop leaves alone.
#[tauri::command]
fn phone_viewing(bridge: State<Arc<bridge::BridgeController>>) -> Vec<String> {
    bridge.viewing()
}

/// `busy_sessions` without the command around it: also what decides whether a turn is really
/// over for the phone (`turn_end`). Reads the process table once per call.
pub(crate) fn busy_among(
    session_ids: Vec<String>,
    pty: &PtyManager,
    store: &store::Store,
    jobs: &jobs::Jobs,
) -> Vec<String> {
    if session_ids.is_empty() {
        return Vec::new();
    }
    let procs = crate::agent_activity::process_table();
    // A job started with `conduit run` is a child of Conduit, not of the agent, so the
    // process-tree check below cannot see it. It is the agent's work all the same.
    let with_jobs = jobs.busy_owners();
    let shell_roots = pty.shell_root_pids(&session_ids);
    session_ids
        .into_iter()
        .filter(|id| {
            with_jobs.contains(id)
                || shell_roots
                    .get(id)
                    .is_some_and(|roots| crate::agent_activity::any_shell_running(&procs, roots))
                || pty
                    .session_root_pid(id)
                    .is_some_and(|root| crate::agent_activity::has_background_work(&procs, root))
                || pty::session_projects_dir(store, id).is_some_and(|projects| {
                    subagents::has_running_subagent(&projects, &store.claude_conversation_id(id))
                })
        })
        .collect()
}

/// Every job (`conduit run`), running and recently finished, for the Jobs panel.
#[tauri::command]
fn jobs_list(jobs: State<Arc<jobs::Jobs>>) -> Vec<jobs::JobView> {
    jobs.list()
}

/// The last `lines` lines a job wrote. Empty when the job is gone.
#[tauri::command]
fn job_output(id: String, lines: usize, jobs: State<Arc<jobs::Jobs>>) -> String {
    jobs.read(&id, lines.clamp(1, 2000)).unwrap_or_default()
}

/// Stop a running job from the Jobs panel. `(async)`: ending a process tree runs `kill`.
#[tauri::command(async)]
fn job_kill(id: String, jobs: State<Arc<jobs::Jobs>>) {
    let _ = jobs.kill(&id);
}

/// Settings -> Sessions "Remove stray NUL files": sweep every project folder for the
/// `NUL` files the old Windows hook command created. Returns how many were removed;
/// always 0 elsewhere (on macOS and Linux `NUL` is an ordinary name and is never touched).
#[tauri::command(async)]
fn remove_stray_nul_files(store: State<Arc<Store>>) -> usize {
    #[cfg(windows)]
    {
        let roots: Vec<String> = store.list().into_iter().map(|p| p.path).collect();
        crate::session_files::remove_stray_nul_files(&roots)
    }
    #[cfg(not(windows))]
    {
        let _ = store;
        0
    }
}

/// Push Settings -> Sessions "Keep Claude in the project folder" down to the PTY manager.
/// Called at boot and on toggle; applies to sessions started afterwards.
#[tauri::command]
fn set_keep_agents_in_project(enabled: bool, pty: State<Arc<PtyManager>>) {
    pty.set_keep_in_project(enabled);
}

/// Push Settings -> Terminal "Short prompt in shells" down to the PTY manager. Called at
/// boot and on toggle; applies to shells started afterwards.
#[tauri::command]
fn set_shell_short_prompt(enabled: bool, pty: State<Arc<PtyManager>>) {
    pty.set_short_prompt(enabled);
}

/// Push the frontend's `persistSessions` setting down to the PTY manager. Called at boot
/// and whenever the toggle changes. Turning it off never kills a running session — see
/// the field note on `PtyManager::persist`.
#[tauri::command]
fn set_session_persistence(enabled: bool, pty: State<Arc<PtyManager>>) {
    #[cfg(not(windows))]
    pty.set_persist(enabled);
    #[cfg(windows)]
    {
        let _ = (enabled, pty);
    }
}

/// One session's context-window fill, read from its Claude transcript.
///
/// `None` covers every uninteresting case identically -- no transcript yet, a session that
/// has not had an assistant turn, a non-Claude agent, an unreadable file -- because the
/// caller's response to all of them is the same: draw no meter.
///
/// The transcript store is resolved per session rather than from the app's own environment,
/// since a session assigned to a non-default account writes under that account's
/// `CLAUDE_CONFIG_DIR` and its transcript is simply not in the default tree.
#[tauri::command(async)]
fn session_context(
    session_id: String,
    store: State<Arc<store::Store>>,
    agy_context: State<Arc<agy_usage::AgyContextState>>,
) -> Option<context_window::ContextUsage> {
    if !store.has_session(&session_id) {
        return None;
    }
    if store.session_agent(&session_id) == crate::agent::AgentId::Antigravity {
        return agy_context.get(&session_id);
    }
    if store.session_agent(&session_id) != crate::agent::AgentId::Claude {
        return None;
    }
    let projects = pty::session_projects_dir(&store, &session_id)?;
    let path = pty::transcript_path(&store.claude_conversation_id(&session_id), &projects)?;
    context_window::for_transcript(&path)
}

/// A session's Task subagents and what each is doing.
///
/// Empty for the overwhelmingly common case of a session that has not fanned out. Resolved
/// against the session's own account config dir for the same reason `session_context` is.
#[tauri::command(async)]
fn session_subagents(
    session_id: String,
    store: State<Arc<store::Store>>,
) -> Vec<subagents::Subagent> {
    let Some(projects) = pty::session_projects_dir(&store, &session_id) else {
        return Vec::new();
    };
    subagents::for_session(&projects, &store.claude_conversation_id(&session_id))
}

/// Search past conversations for a phrase.
///
/// Searches the DEFAULT transcript store plus every registered account's, deduplicated by
/// session id — a session's transcript lives under whichever account ran it, and someone
/// searching their own history does not think in accounts.
#[tauri::command(async)]
fn search_transcripts(
    query: String,
    limit: usize,
    store: State<Arc<store::Store>>,
) -> Vec<transcript_index::TranscriptHit> {
    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    if let Some(d) = pty::claude_projects_dir() {
        roots.push(d);
    }
    for account in store.list_accounts() {
        let p = std::path::PathBuf::from(&account.config_dir).join("projects");
        if !roots.contains(&p) {
            roots.push(p);
        }
    }
    let mut seen = std::collections::HashSet::new();
    let mut hits = Vec::new();
    for root in roots {
        for mut hit in transcript_index::search(&root, &query, limit) {
            // A hit is keyed by its transcript's filename, which is the CONVERSATION id. For
            // a session that moved past a `/clear` that is not the session's own id, so map
            // it back -- otherwise the palette cannot tie its latest conversation to its row.
            if let Some(owner) = store.session_for_conversation(&hit.session_id) {
                hit.session_id = owner;
            }
            if seen.insert(hit.session_id.clone()) {
                hits.push(hit);
            }
        }
    }
    hits.sort_by_key(|h| std::cmp::Reverse(h.updated_at));
    hits.truncate(limit);
    hits
}

/// Claude sessions whose tracked conversation has a newer successor on disk -- conversations
/// a `/clear` moved them to before Conduit captured that. Read-only; `async` because it reads
/// Claude's prompt history and the head of every transcript in the affected folders.
#[tauri::command(async)]
fn claude_conversation_drift(
    store: State<Arc<store::Store>>,
) -> Vec<conversation_repair::DriftCandidate> {
    conversation_repair::scan(&store)
}

/// Point a Claude session at `conversation_id`, so its next launch resumes that conversation.
///
/// Validated here rather than trusted from the UI: the conversation must be on disk in the
/// session's own transcript store, and no other session may already own it. The running
/// agent is not touched; the caller restarts the session to pick the change up.
#[tauri::command]
fn adopt_claude_conversation(
    session_id: String,
    conversation_id: String,
    store: State<Arc<store::Store>>,
) -> Result<(), String> {
    if !store.has_session(&session_id)
        || store.session_agent(&session_id) != crate::agent::AgentId::Claude
    {
        return Err("not a Claude session".into());
    }
    let projects = pty::session_projects_dir(&store, &session_id)
        .ok_or("no Claude transcript store for this session")?;
    if !pty::transcript_exists(&conversation_id, &projects) {
        return Err("that conversation is no longer on disk".into());
    }
    if store.claude_conversation_claimed_elsewhere(&conversation_id, &session_id) {
        return Err("another session already owns that conversation".into());
    }
    if conversation_id == session_id {
        store.clear_session_agent_conversation_id(&session_id);
    } else {
        store.set_session_agent_conversation_id(&session_id, &conversation_id);
    }
    Ok(())
}

/// The window currently holding OS focus, if any. Lets an event that used to be a
/// broadcast (menu clicks, cli-open) target the one window the user is actually looking
/// at instead of hard-coding "main" -- multiple profile windows can be open at once
/// (window_registry design). Generic over `R` because `menu.rs`'s `on_event` is.
pub(crate) fn focused_label<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    app.webview_windows()
        .iter()
        .find(|(_, w)| w.is_focused().unwrap_or(false))
        .map(|(label, _)| label.clone())
}

/// Whether any session with a LIVE PTY is currently marked running. Cross-checks the fleet
/// status against a real process so a stale "running" (an agent killed mid-turn, or a deleted
/// session whose status was never cleared) can't trigger a spurious quit prompt. Fed for agy by
/// its `agent_state`, and for Claude/Codex/etc. by their lifecycle hooks.
pub(crate) fn live_running_agent<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    let fleet = app.state::<Arc<crate::fleet::FleetState>>();
    let pty = app.state::<Arc<PtyManager>>();
    let root = app.state::<Arc<crate::root_chat::RootChatState>>();
    // A job (`conduit run`) is a child of Conduit and is killed on quit, unlike a session
    // kept alive under tmux. It used to end with no question asked.
    let jobs = app.state::<Arc<crate::jobs::Jobs>>();
    fleet.running_sessions().iter().any(|sid| pty.has(sid))
        || root.any_running()
        || jobs.running_count() > 0
}

/// Whether any agent is actively working (live-PTY-checked). The frontend `live` map can lag
/// the Rust hook mirror, so the shutdown confirm consults this authoritative signal too so a
/// real running agent is never silently killed on quit.
#[tauri::command]
fn any_agent_running(
    fleet: State<Arc<crate::fleet::FleetState>>,
    pty: State<Arc<PtyManager>>,
    root: State<Arc<crate::root_chat::RootChatState>>,
) -> bool {
    fleet.running_sessions().iter().any(|sid| pty.has(sid)) || root.any_running()
}

// ---- Project / session store commands ---------------------------------------

#[tauri::command]
fn load_projects(store: State<Arc<Store>>) -> Vec<Project> {
    store.list()
}

#[tauri::command]
fn add_project(path: String, profile_id: Option<String>, store: State<Arc<Store>>) -> Project {
    store.add_project(path, profile_id)
}

// ---- CLI launcher --------------------------------------------------------------

#[tauri::command(async)]
fn cli_shim_status() -> cli_shim::ShimStatus {
    cli_shim::status()
}

#[tauri::command(async)]
fn install_cli_shim() -> Result<cli_shim::ShimStatus, String> {
    cli_shim::install()
}

#[tauri::command(async)]
fn remove_cli_shim() -> Result<cli_shim::ShimStatus, String> {
    cli_shim::remove()
}

#[tauri::command(async)]
fn remove_project(
    id: String,
    store: State<Arc<Store>>,
    pty: State<Arc<PtyManager>>,
    fleet: State<Arc<crate::fleet::FleetState>>,
) {
    fleet.lead_news.forget_project(&id);
    // Wakes a held `/lead-news` poll, so the agents engine learns the project is gone.
    fleet.notify_changed();
    if let Some(p) = store.list().into_iter().find(|p| p.id == id) {
        for s in p.sessions {
            pty.kill(&s.id);
            pty.kill_shells(&s.id);
        }
    }
    store.remove_project(&id);
}

// ---- Root chat commands -------------------------------------------------------

#[tauri::command]
fn list_root_chats(store: State<Arc<Store>>) -> Vec<store::RootChat> {
    store.list_root_chats()
}

/// `agent` is fixed for the life of the chat (the two agents keep their history in
/// different stores), so the desktop chooses it here. Absent or unknown = Claude, read
/// strictly through `chat_agent_from_wire` so an invented id never names a chat's agent.
#[tauri::command]
fn add_root_chat(
    profile_id: Option<String>,
    agent: Option<String>,
    store: State<Arc<Store>>,
) -> store::RootChat {
    let agent = agent
        .as_deref()
        .and_then(root_chat_options::chat_agent_from_wire)
        .unwrap_or(agent::AgentId::Claude);
    store.add_root_chat_opts(
        profile_id,
        None,
        false,
        crate::store::RootChatOptions {
            agent,
            ..Default::default()
        },
    )
}

/// The desktop's twin of the phone's `rootchatsettings` frame: the same validation and the
/// same store write (`root_chat_options::apply_settings`). Each absent field is unchanged;
/// an empty model or effort clears it. Async: checking MCP names reads `.claude.json`.
#[tauri::command(async)]
fn set_root_chat_settings(
    chat_id: String,
    model: Option<String>,
    effort: Option<String>,
    research: Option<bool>,
    mcps: Option<Vec<String>>,
    store: State<Arc<Store>>,
) -> Result<store::RootChat, String> {
    root_chat_options::apply_settings(&store, &chat_id, &model, &effort, research, &mcps)
}

/// Which projects a chat is about (`None` = every project). The phone's `rootchatscope`.
#[tauri::command]
fn set_root_chat_scope(
    chat_id: String,
    scope: Option<store::ChatScope>,
    store: State<Arc<Store>>,
) -> bool {
    store.set_root_chat_scope(&chat_id, scope)
}

/// What a chat can be set to, for the desktop's options control: each agent's models and
/// effort levels, and the NAMES of the user's MCP servers (never their definitions, which
/// carry env and headers). With a chat id the MCP names and agy models are read from THAT
/// chat's own profile, which is where its turns load them from. Async: listing
/// Antigravity's models can wait up to `AGY_MODELS_WAIT`.
#[tauri::command(async)]
fn root_chat_options_list(chat_id: Option<String>, store: State<Arc<Store>>) -> serde_json::Value {
    let chat = chat_id.as_deref().and_then(|id| store.root_chat(id));
    let own = chat
        .as_ref()
        .and_then(|c| store.root_chat_config_dir(&c.id));
    let (claude_cfg, agy_cfg) = match chat.as_ref().map(|c| c.agent) {
        Some(agent::AgentId::Antigravity) => (
            store.default_account_config_dir_for(agent::AgentId::Claude),
            own,
        ),
        Some(_) => (
            own,
            store.default_account_config_dir_for(agent::AgentId::Antigravity),
        ),
        None => (
            store.default_account_config_dir_for(agent::AgentId::Claude),
            store.default_account_config_dir_for(agent::AgentId::Antigravity),
        ),
    };
    root_chat_options::options_frame("", claude_cfg.as_deref(), agy_cfg.as_deref())
}

#[tauri::command]
fn rename_root_chat(id: String, name: String, store: State<Arc<Store>>) {
    store.rename_root_chat(&id, &name);
}

#[tauri::command(async)]
fn remove_root_chat(
    id: String,
    store: State<Arc<Store>>,
    chats: State<Arc<root_chat::RootChatState>>,
) {
    if store.remove_root_chat(&id) {
        // A turn still running would go on spending the person's plan for a room that is
        // gone. Stopped AFTER the room left the store: the turn's reader thread checks the
        // store before it copies the transcript, so it cannot write the copy back.
        chats.stop(&id);
        // The scratchpad is Conduit-owned working space; it dies with the chat. The
        // Claude transcript deliberately stays (palette search still finds it), and
        // the shared memory belongs to every chat, so neither is touched.
        let _ = std::fs::remove_dir_all(root_chat::dirs_for(&id).scratch);
        // Conduit's own copy of the conversation goes with the room.
        room_transcripts::remove(&room_transcripts::mirror_dir(), &id);
        // Any per-turn MCP config left behind (a crash mid-turn) carries user tokens.
        root_chat::remove_mcp_configs(&id);
    }
}

// ---- Root chat dispatch proposals ----------------------------------------------

/// Root chat dispatches WORKERS, never Conductors: a Conductor would carry fleet's full
/// orchestration surface, which is exactly the boundary root chat is held to.
const DISPATCH_ROLE: SessionRole = SessionRole::Worker;

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[tauri::command]
fn list_pending_decisions(
    store: State<Arc<Store>>,
    proposals: State<Arc<proposals::Proposals>>,
) -> Vec<serde_json::Value> {
    proposals
        .pending(unix_now())
        .iter()
        .map(|p| proposals::proposal_json(&store, p))
        .collect()
}

/// What approving a proposal hands back: enough for the caller to build the `fleet-spawn`
/// event the frontend mounts. Split out of the `approve_root_proposal` command so the
/// sweep-before-trust and resolve-before-emit ordering is testable without a Tauri
/// `AppHandle` -- same shape as `root_mcp.rs`'s `dispatch_work_inner`.
#[derive(Debug)]
struct ApprovedDispatch {
    project_id: String,
    session: Session,
    task: String,
}

/// Approve a proposal: create the session and hand back what the caller needs to tell the
/// frontend to mount it. On success, exactly one session exists for this proposal and it
/// is marked `Approved`; on failure (unknown/expired/already-answered), no session from
/// this call survives -- a lost race against a concurrent approver is rolled back rather
/// than left as an orphaned record (see the `remove_session` call below).
///
/// `agent` is resolved by the CALLER (`src/routing.ts`'s `pickTarget`), because only the
/// frontend holds the live usage snapshot that says which account still has quota -- the
/// same split CLAUDE.md pins between `routing.rs` and `routing.ts`.
fn approve_root_proposal_inner(
    store: &Store,
    proposals: &proposals::Proposals,
    id: &str,
    agent: &str,
    model: Option<String>,
    now: u64,
) -> Result<ApprovedDispatch, String> {
    // `Proposals::get` alone never expires anything -- only `register`/`pending` sweep.
    // Without this, approving a card nobody answered for a day would happily spawn work
    // from a proposal that `EXPIRY_SECS` exists to have already retired.
    proposals.sweep(now);
    let p = proposals.get(id).ok_or("unknown proposal")?;
    if p.outcome != proposals::Outcome::Pending {
        return Err("this proposal was already answered".into());
    }
    // STRICT, not `serde_json::from_value`: `AgentId`'s Deserialize is deliberately
    // lenient (an unknown persisted value degrades to Claude rather than costing the
    // whole `state.json`), so reading the id that way would turn a chat-invented agent
    // into a silent Claude spawn under a card that promised something else.
    let agent_id = <crate::agent::AgentId as store::PersistedEnum>::from_wire(agent)
        .ok_or_else(|| format!("unknown agent {agent}"))?;
    let project = store
        .list()
        .into_iter()
        .find(|x| x.id == p.project_id)
        .ok_or("unknown project")?;
    let mut session = store
        .add_session(
            &project.id,
            // Named from the brief's first line, as a phone-started session is: three
            // approvals used to give three rows called "Dispatched", and the auto-namer
            // only renames "Session N".
            root_chat::title_from(&p.task).unwrap_or_else(|| "Dispatched".to_string()),
            true,
            agent_id,
            DISPATCH_ROLE,
        )
        .ok_or("could not create session")?;
    if let Some(m) = model.filter(|m| !m.is_empty()) {
        store.set_session_model(&session.id, Some(m.clone()));
        // Keep the in-hand copy in sync: it is what gets emitted in `fleet-spawn` below,
        // and the frontend mounts straight off that payload rather than re-reading the
        // store -- a stale `model: None` there would silently spawn without the pin.
        session.model = Some(m);
    }
    // Claim the proposal BEFORE the caller emits, so a phone answering at the same moment
    // never gets its own `fleet-spawn`. `resolve` can still lose that race even though we
    // already created `session` above -- `Store::add_session` has no way to check-and-set
    // atomically against `Proposals`. A lost race must not leave the loser's session
    // sitting in the project forever (a live, untasked worker in its own worktree that
    // nothing ever spawned), so roll it back before returning the error.
    if !proposals.resolve(
        id,
        proposals::Outcome::Approved {
            session_id: session.id.clone(),
        },
    ) {
        store.remove_session(&project.id, &session.id);
        return Err("this proposal was already answered".into());
    }
    Ok(ApprovedDispatch {
        project_id: project.id,
        session,
        task: p.task,
    })
}

#[tauri::command]
fn approve_root_proposal(
    app: tauri::AppHandle,
    id: String,
    agent: String,
    model: Option<String>,
    store: State<Arc<Store>>,
    proposals: State<Arc<proposals::Proposals>>,
) -> Result<String, String> {
    let out = approve_root_proposal_inner(&store, &proposals, &id, &agent, model, unix_now())?;
    // Rust cannot mint a terminal Channel, so the frontend completes the spawn -- the same
    // path bridge.rs's `spawn_reply` uses.
    let _ = app.emit(
        "fleet-spawn",
        // `focus`: the person just clicked "Start it", so this tab comes to the front. A
        // session an orchestrator or a phone starts sends no `focus` and opens quietly.
        serde_json::json!({
            "projectId": out.project_id,
            "session": out.session,
            "task": out.task,
            "focus": true,
        }),
    );
    Ok(out.session.id)
}

#[tauri::command]
fn deny_root_proposal(
    id: String,
    reason: Option<String>,
    proposals: State<Arc<proposals::Proposals>>,
) {
    proposals.resolve(&id, proposals::Outcome::Denied { reason });
}

#[tauri::command]
fn set_project_color(id: String, color: Option<String>, store: State<Arc<Store>>) -> bool {
    store.set_project_color(&id, color)
}

// ---- Agents engine (see agents_host.rs) ------------------------------------------

/// Where the agents engine is, starting it if needed. Async: a start waits for the engine
/// to listen, and detecting `claude` reads the login shell's PATH.
#[tauri::command(async)]
fn agents_endpoint(
    host: State<Arc<agents_host::AgentsHost>>,
) -> Result<agents_host::Endpoint, String> {
    host.endpoint()
}

/// What a project's Lead needs to reach Conduit (see `fleet_caller.rs`, `lead_news.rs`).
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeadEndpoint {
    /// The fleet server, as this project's Lead. Carries the Lead's key: never logged.
    pub fleet_url: String,
    /// Where the agents engine polls for news of the sessions the Lead is driving.
    pub news_url: String,
    /// A Conductor session runs this project, so the Lead may only read.
    pub has_conductor: bool,
}

fn lead_endpoint_for(
    store: &Store,
    mcp_port: u16,
    project_id: &str,
) -> Result<LeadEndpoint, String> {
    let snap = store
        .project_snapshot(project_id)
        .ok_or("no such project")?;
    if mcp_port == 0 {
        return Err("the fleet server is not running".into());
    }
    Ok(LeadEndpoint {
        fleet_url: fleet::lead_url(mcp_port, project_id),
        news_url: fleet::lead_news_url(mcp_port, project_id),
        has_conductor: snap
            .sessions
            .iter()
            .any(|s| s.role == store::SessionRole::Conductor),
    })
}

/// The addresses the window hands the agents engine when a project's Lead chat is opened.
/// Async with the rest of the agents commands; it only reads.
#[tauri::command(async)]
fn lead_endpoint(
    project_id: String,
    store: State<Arc<Store>>,
    fleet: State<Arc<crate::fleet::FleetState>>,
) -> Result<LeadEndpoint, String> {
    lead_endpoint_for(
        &store,
        fleet.mcp_port.load(std::sync::atomic::Ordering::SeqCst),
        &project_id,
    )
}

/// Stop the agents engine (the feature was switched off). Async: it waits for the exit.
#[tauri::command(async)]
fn agents_stop(host: State<Arc<agents_host::AgentsHost>>) {
    host.stop();
}

// ---- Product commands (sidebar groups of projects; see store.rs) ----------------

#[tauri::command]
fn list_products(store: State<Arc<Store>>) -> Vec<store::Product> {
    store.list_products()
}

#[tauri::command]
fn add_product(
    name: String,
    profile_id: Option<String>,
    store: State<Arc<Store>>,
) -> store::Product {
    store.add_product(&name, profile_id)
}

#[tauri::command]
fn rename_product(id: String, name: String, store: State<Arc<Store>>) -> bool {
    store.rename_product(&id, &name)
}

#[tauri::command]
fn set_product_color(id: String, color: Option<String>, store: State<Arc<Store>>) -> bool {
    store.set_product_color(&id, color)
}

#[tauri::command]
fn remove_product(id: String, store: State<Arc<Store>>) -> bool {
    store.remove_product(&id)
}

#[tauri::command]
fn set_project_product(
    project_id: String,
    product_id: Option<String>,
    store: State<Arc<Store>>,
) -> bool {
    store.set_project_product(&project_id, product_id)
}

#[tauri::command]
fn move_projects_block(
    ids: Vec<String>,
    anchor: Option<String>,
    after: bool,
    store: State<Arc<Store>>,
) -> bool {
    store.move_projects_block(&ids, anchor.as_ref(), after)
}

// ---- Profile commands ---------------------------------------------------------

#[tauri::command]
fn list_profiles(store: State<Arc<Store>>) -> Vec<store::Profile> {
    store.list_profiles()
}

#[tauri::command]
fn add_profile(name: String, store: State<Arc<Store>>) -> store::Profile {
    store.add_profile(&name)
}

#[tauri::command]
fn remove_profile(
    id: String,
    app: tauri::AppHandle,
    store: State<Arc<Store>>,
    reg: State<Arc<window_registry::WindowRegistry>>,
    pty: State<Arc<PtyManager>>,
) -> bool {
    // If a secondary window is showing this profile, detach its sessions and tear it down
    // ourselves, BEFORE the store mutation below. The window's `Destroyed` handler fires
    // asynchronously and could otherwise land AFTER `store.remove_profile` -- at which
    // point this dangling id would normalize to Default (`sessions_for_profile`) and its
    // `profile_of` lookup would mis-detach DEFAULT's sessions instead of this profile's.
    //
    // "main" is exempt from all of this: it is never destroyed here (it stays open,
    // showing the removed profile's projects/chats now fallen back to Default), so no
    // Destroyed event will ever fire for this call and there is nothing to preempt --
    // detaching its sessions here would kill their PTYs while they're still on screen,
    // which is exactly the keep-alive-terminal bug this module's doc comment warns about.
    if let Some(label) = reg.label_for(&Some(id.clone())) {
        if label != "main" {
            // Detach while `id` still names a real profile and normalizes to itself
            // rather than Default.
            for sid in store.sessions_for_profile(&Some(id.clone())) {
                pty.detach(&sid);
            }
            // Remove the registry entry synchronously, so that by the time the async
            // Destroyed handler runs, `profile_of(&label)` misses (the label is gone)
            // and its own detach loop is skipped rather than mis-firing on Default.
            reg.remove(&label);
            if let Some(w) = app.get_webview_window(&label) {
                let _ = w.destroy();
            }
        }
    }
    // Only now the store mutation: profile removed, its projects/chats fall back to
    // Default.
    store.remove_profile(&id)
}

/// Rename a profile. A secondary window showing it takes the new name in its title.
#[tauri::command]
fn rename_profile(
    id: String,
    name: String,
    app: tauri::AppHandle,
    store: State<Arc<Store>>,
    reg: State<Arc<window_registry::WindowRegistry>>,
) -> bool {
    if !store.rename_profile(&id, &name) {
        return false;
    }
    if let Some(label) = reg.label_for(&Some(id)) {
        if label != "main" {
            if let Some(w) = app.get_webview_window(&label) {
                let _ = w.set_title(&profile_window_title(Some(name.trim())));
            }
        }
    }
    true
}

#[tauri::command]
fn get_active_profile(store: State<Arc<Store>>) -> Option<String> {
    store.active_profile()
}

#[tauri::command]
fn set_active_profile(
    id: Option<String>,
    window: tauri::Window,
    store: State<Arc<Store>>,
    reg: State<Arc<window_registry::WindowRegistry>>,
) -> bool {
    // Only "main" may change the global active profile -- a secondary profile window's
    // identity is fixed to the profile it was opened for (the registry entry), and letting
    // it rewrite the global would make every other window's Default view jump underneath it.
    if window.label() != "main" {
        return false;
    }
    let ok = store.set_active_profile(id.clone());
    if ok {
        // Keep the registry's "main" entry in lock-step with the store. This command is
        // the ONLY place `active_profile_id` changes at runtime, and only in switch mode
        // -- window mode never calls it (the ProfileBar routes every pick through
        // `open_profile_window` instead; see Sidebar.tsx/store.ts's `WINDOWED` gates), so
        // `main`'s registry entry (set once at boot) never needs refreshing there. In
        // switch mode it does: without this, switching profiles mid-session leaves
        // "main" registered under its BOOT-time profile forever, and `label_for` would
        // keep reporting a miss for the newly active profile even though "main" is
        // showing it -- e.g. the cli-open sink's normal (non-pending-open) fallthrough
        // would needlessly fall to `focused_label`/`"main"` instead of finding "main"
        // directly. NOT load-bearing for the pending-open path itself, which is gated on
        // `WindowModeFlag` (window mode only) rather than trusting `label_for` misses in
        // switch mode -- see that flag's own doc comment for why a stale-or-not registry
        // entry is unreliable there regardless.
        reg.register("main", id);
    }
    ok
}

// ---- Profile window commands --------------------------------------------------

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WindowProfileInfo {
    label: String,
    profile_id: Option<String>,
    is_main: bool,
}

/// Reported once, early, by every window's frontend on boot with the `WINDOWED` constant
/// (`profileWindowMode` localStorage pref) — see `WindowModeFlag`'s doc comment for why
/// the cli-open sink needs this signal from the ONE place that actually knows the mode.
#[tauri::command]
fn set_profile_window_mode(windowed: bool, flag: State<Arc<window_registry::WindowModeFlag>>) {
    flag.set(windowed);
}

#[tauri::command]
fn window_profile(
    window: tauri::Window,
    reg: State<Arc<window_registry::WindowRegistry>>,
) -> WindowProfileInfo {
    let label = window.label().to_string();
    let profile_id = reg.profile_of(&label).flatten();
    WindowProfileInfo {
        is_main: label == "main",
        label,
        profile_id,
    }
}

/// Normalize an `open_profile_window` request into the profile it should show: `None`
/// passes through as Default, `Some(id)` must match a known profile or the window would
/// open with no way to tell which (now nonexistent) profile it was meant to filter to.
/// Pure so it's unit-testable without a `Store`.
fn resolve_open_target(
    profiles: &[store::Profile],
    id: &Option<String>,
) -> Result<Option<String>, String> {
    match id {
        None => Ok(None),
        Some(id) => {
            if profiles.iter().any(|p| &p.id == id) {
                Ok(Some(id.clone()))
            } else {
                Err(format!("unknown profile: {id}"))
            }
        }
    }
}

/// Title for a secondary profile window: "Conduit (<profile name>)", so the OS window
/// switcher can tell two Conduits apart. `None` is the implicit Default profile.
fn profile_window_title(name: Option<&str>) -> String {
    format!("Conduit ({})", name.unwrap_or("Default"))
}

/// Create or focus the window for `target` (a resolved profile, `None` = Default),
/// returning the label it ended up at. Shared by the `open_profile_window` command and
/// the cli-open sink's pending-open path (`hooks.rs`) so both go through the exact same
/// claim-or-build logic and a race between them resolves the same way `claim` already
/// guarantees for two concurrent `open_profile_window` calls.
pub(crate) fn open_or_focus_profile_window(
    app: &tauri::AppHandle,
    reg: &Arc<window_registry::WindowRegistry>,
    target: &Option<String>,
) -> Result<String, String> {
    let label = window_registry::profile_window_label(target);
    // `claim` is check-then-insert under ONE lock: two concurrent calls for the same
    // profile can't both see "nothing registered" and both try to build a window under
    // the same label (the old label_for-then-register split had exactly that race).
    match reg.claim(&label, target) {
        window_registry::Claim::Existing(label) => {
            if let Some(w) = app.get_webview_window(&label) {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            // Else: another call is still building this label, or the entry is stale.
            // Do nothing rather than remove/rebuild here -- Task 4's Destroyed handler
            // is what reaps a truly-dead entry, so a stale claim is transient.
            Ok(label)
        }
        window_registry::Claim::Claimed(label) => {
            // `claim` already inserted `label -> target` before returning; that insert
            // landing before `build()` is load-bearing -- the new webview's first
            // `window_profile` IPC call must find its own registry entry, or it reports
            // isMain: false / profileId: null on first paint.
            // Titled per profile so the window switcher / Mission Control can tell two
            // Conduits apart; only main keeps the bare "Conduit" (tauri.conf.json).
            let name = target.as_ref().and_then(|id| {
                app.state::<Arc<Store>>()
                    .list_profiles()
                    .into_iter()
                    .find(|p| &p.id == id)
                    .map(|p| p.name)
            });
            let builder =
                tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::default())
                    .title(profile_window_title(name.as_deref()))
                    .inner_size(1100.0, 720.0)
                    .min_inner_size(980.0, 600.0)
                    .theme(Some(tauri::Theme::Dark))
                    .disable_drag_drop_handler();
            #[cfg(target_os = "macos")]
            let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay);
            builder.build().map_err(|e| {
                reg.remove(&label);
                format!("open window: {e}")
            })?;
            Ok(label)
        }
    }
}

// `(async)` is required, not a speed-up: `WebviewWindowBuilder::build` deadlocks on Windows
// when called from a synchronous command (WebView2 creation waits on the UI thread the
// command is blocking) -- documented on the builder itself. `claim` already makes two
// concurrent opens of one profile safe, which is what running off-thread needs.
#[tauri::command(async)]
fn open_profile_window(
    app: tauri::AppHandle,
    profile_id: Option<String>,
    reg: State<Arc<window_registry::WindowRegistry>>,
    store: State<Arc<Store>>,
) -> Result<(), String> {
    let target = resolve_open_target(&store.list_profiles(), &profile_id)?;
    open_or_focus_profile_window(&app, reg.inner(), &target)?;
    Ok(())
}

/// One window's drain of every `conduit <path> [--agent <id>] [--worktree <slug>]
/// [--name <text>] [--prompt-file <file>]` invocation the cli-open sink queued for it
/// while it had no live window yet (Finding 1's pending-open path). Each is a resolved
/// `OpenPayload` carrying the prompt TEXT (read when `/open` accepted the request), the
/// slug and the name. Called once per window right after `load()` resolves, alongside
/// the live `cli-open` listener that handles the same payload shape for a window that was
/// already open. Draining removes the entries, so a payload's prompt is handed out once.
#[tauri::command]
fn take_pending_opens(
    window: tauri::Window,
    pending: State<Arc<window_registry::PendingOpens>>,
) -> Vec<cli_open::OpenPayload> {
    pending.take(window.label())
}

#[tauri::command]
fn close_window(app: tauri::AppHandle, label: String) {
    // Destroying the LAST window is a quit, and a quit must go through the quit-confirm
    // path (`CloseRequested`'s single-window branch: running-agent check, then dirty-buffer
    // confirm) -- never a bare programmatic destroy that bypasses both. That hazard is what
    // this guard exists to close, and it is a property of "is this the last window", not of
    // the label: refusing only `label == "main"` let a dirty `main` with a secondary window
    // still open hit `CloseRequested`'s multi-window branch (which emits `close-window` at
    // `main`'s own label, same as any other window), run the frontend's confirm, and then
    // have THIS command silently refuse the destroy anyway -- the user confirms a dialog and
    // main just stays open with no feedback. With another window alive, closing this one
    // (main or a secondary) is not a quit: `Destroyed` (`on_window_event`) still reaps its
    // registry entry and per-label dirty guard, and nothing downstream requires "main"
    // specifically to keep existing -- the hook server's cli-open target-window fallback
    // already tries any live window when its preferred target (main included) is gone.
    //
    // The `len()` check and the `destroy()` below are NOT atomic with each other -- there
    // is no lock spanning them. Correctness today rests entirely on this command being a
    // plain (non-`async`) `#[tauri::command]`: Tauri v2 dispatches those synchronously on
    // the same windowing event loop thread that also creates and destroys webview windows,
    // so nothing can create or destroy another window between this check and this destroy
    // call. DO NOT mark this command `async` (or move the destroy off this thread) without
    // first adding a lock/mutex spanning the check-then-act pair -- doing so would silently
    // reopen a real race where two closing windows could each see `len() > 1` and both
    // proceed to destroy, leaving zero windows open with neither call having gone through
    // the quit-confirm path this guard exists to protect.
    if app.webview_windows().len() <= 1 {
        return;
    }
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.destroy();
    }
}

// ---- Project task board commands ---------------------------------------------

/// Resolve a project id to its on-disk repo root, using the same `Store` accessor
/// `load_projects` uses to read the project list.
fn project_root(store: &Store, project_id: &str) -> Result<String, String> {
    store
        .list()
        .into_iter()
        .find(|p| p.id == project_id)
        .map(|p| p.path)
        .ok_or_else(|| format!("project not found: {project_id}"))
}

fn emit_board_changed(app: &tauri::AppHandle, project_id: &str) {
    let _ = app.emit(
        "board-changed",
        serde_json::json!({ "projectId": project_id }),
    );
}

#[tauri::command]
fn list_board(
    store: State<Arc<Store>>,
    board: State<Arc<TaskBoard>>,
    project_id: String,
) -> Result<BoardSnapshot, String> {
    let root = project_root(&store, &project_id)?;
    board.ensure_scaffold(&root)?;
    // Opening the board at least once enables the fleet MCP server (and `task_*`) for
    // every session this project spawns from now on -- see `gets_fleet_mcp` in `pty_spawn`.
    store.set_board_enabled(&project_id, true);
    Ok(board.snapshot(&root))
}

/// Toggle a project's task-board flag directly (e.g. if the UI ever wants to disable it
/// again). `list_board` already turns this on the first time the board is opened.
#[tauri::command]
fn set_board_enabled(project_id: String, enabled: bool, store: State<Arc<Store>>) {
    store.set_board_enabled(&project_id, enabled);
}

#[tauri::command]
fn board_add_card(
    app: tauri::AppHandle,
    store: State<Arc<Store>>,
    board: State<Arc<TaskBoard>>,
    project_id: String,
    title: String,
    body: String,
    column: String,
) -> Result<Card, String> {
    let root = project_root(&store, &project_id)?;
    let card = board.add_card(&root, &title, &body, &column, "human")?;
    emit_board_changed(&app, &project_id);
    Ok(card)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
fn board_move_card(
    app: tauri::AppHandle,
    store: State<Arc<Store>>,
    board: State<Arc<TaskBoard>>,
    project_id: String,
    id: String,
    column: String,
    after: Option<String>,
    before: Option<String>,
) -> Result<Card, String> {
    let root = project_root(&store, &project_id)?;
    let card = board.move_card(&root, &id, &column, after.as_deref(), before.as_deref())?;
    emit_board_changed(&app, &project_id);
    Ok(card)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
fn board_edit_card(
    app: tauri::AppHandle,
    store: State<Arc<Store>>,
    board: State<Arc<TaskBoard>>,
    project_id: String,
    id: String,
    title: Option<String>,
    body: Option<String>,
    labels: Option<Vec<String>>,
) -> Result<Card, String> {
    let root = project_root(&store, &project_id)?;
    let card = board.edit_card(&root, &id, title.as_deref(), body.as_deref(), labels)?;
    emit_board_changed(&app, &project_id);
    Ok(card)
}

#[tauri::command]
fn board_delete_card(
    app: tauri::AppHandle,
    store: State<Arc<Store>>,
    board: State<Arc<TaskBoard>>,
    project_id: String,
    id: String,
) -> Result<(), String> {
    let root = project_root(&store, &project_id)?;
    board.delete_card(&root, &id)?;
    emit_board_changed(&app, &project_id);
    Ok(())
}

#[tauri::command]
fn board_set_columns(
    app: tauri::AppHandle,
    store: State<Arc<Store>>,
    board: State<Arc<TaskBoard>>,
    project_id: String,
    columns: Vec<Column>,
) -> Result<(), String> {
    let root = project_root(&store, &project_id)?;
    board.set_columns(&root, columns)?;
    emit_board_changed(&app, &project_id);
    Ok(())
}

#[tauri::command]
fn board_release_card(
    app: tauri::AppHandle,
    store: State<Arc<Store>>,
    board: State<Arc<TaskBoard>>,
    project_id: String,
    id: String,
) -> Result<(), String> {
    let root = project_root(&store, &project_id)?;
    board.delete_card_claim(&root, &id)?;
    emit_board_changed(&app, &project_id);
    Ok(())
}

#[tauri::command]
fn board_start_workflow(
    app: tauri::AppHandle,
    store: State<Arc<Store>>,
    board: State<Arc<TaskBoard>>,
    project_id: String,
    id: String,
) -> Result<Card, String> {
    let root = project_root(&store, &project_id)?;
    board.ensure_agents(&root).ok();
    board.ensure_knowledge(&root).ok();
    let card = board.start_workflow(&root, &id, "human")?;
    emit_board_changed(&app, &project_id);
    Ok(card)
}

#[tauri::command]
fn board_resolve_gate(
    app: tauri::AppHandle,
    store: State<Arc<Store>>,
    board: State<Arc<TaskBoard>>,
    project_id: String,
    id: String,
    approved: bool,
) -> Result<Card, String> {
    let root = project_root(&store, &project_id)?;
    let card = board.resolve_gate(&root, &id, approved, "human")?;
    emit_board_changed(&app, &project_id);
    Ok(card)
}

/// Read-only continuity view for a project's board: which of its sessions are present
/// (per continuity, matched by agent_label == Conduit session id) and pending handoffs
/// scoped to any of its cards. Best-effort -- see `continuity_read::view_for_project`.
#[tauri::command(async)]
fn list_continuity(
    store: State<Arc<Store>>,
    project_id: String,
) -> Result<continuity_read::ContinuityView, String> {
    let session_ids: Vec<String> = store
        .list()
        .into_iter()
        .find(|p| p.id == project_id)
        .map(|p| p.sessions.into_iter().map(|s| s.id).collect())
        .unwrap_or_default();
    Ok(continuity_read::view_for_project(&project_id, &session_ids))
}

/// Answer a pending AskUserQuestion from its card. `false` = it already resolved
/// (handed off or timed out) -- the card says so; nothing was sent.
#[tauri::command]
fn ask_answer(
    asks: State<Arc<asks::Asks>>,
    id: String,
    answers: serde_json::Map<String, serde_json::Value>,
) -> Result<bool, String> {
    let Some(view) = asks.get(&id) else {
        return Ok(false);
    };
    asks::validate_answers(&view.questions, &answers)?;
    Ok(asks.resolve(
        &id,
        asks::AskOutcome::Answered {
            answers,
            by: asks::By::Desktop,
        },
    ))
}

#[tauri::command]
fn ask_handoff(asks: State<Arc<asks::Asks>>, id: String) -> bool {
    asks.resolve(&id, asks::AskOutcome::HandOff)
}

#[tauri::command]
fn ask_pending(asks: State<Arc<asks::Asks>>) -> Vec<asks::AskView> {
    asks.pending()
}

#[tauri::command]
fn set_ask_gate(gate: State<Arc<asks::AskGate>>, open: bool) {
    gate.set(open);
}

/// Catch-up for a reload or a newly opened window: the permissions `/permission` is holding.
#[tauri::command]
fn permission_pending(broker: State<Arc<broker::Broker>>) -> Vec<broker::PermissionView> {
    broker.pending()
}

/// Allow or deny a pending permission from its desktop card. `false` = it already resolved
/// (decided on a phone, in the terminal, cancelled or timed out) -- nothing was sent.
#[tauri::command]
fn permission_respond(broker: State<Arc<broker::Broker>>, id: String, allow: bool) -> bool {
    let decision = if allow {
        broker::Decision::Allow
    } else {
        broker::Decision::Deny
    };
    broker.resolve(&id, decision, asks::By::Desktop)
}

/// How long a project's resolved git toplevels are reused (see `ToplevelCache`).
const TOPLEVEL_TTL: std::time::Duration = std::time::Duration::from_secs(30);

/// The project root plus every worktree, each its own git toplevel (and so its own
/// continuity cwd_hash). A path that isn't a checkout simply drops out. Memoized per
/// project for `TOPLEVEL_TTL`: every continuity read needs it and each miss forks one
/// `git rev-parse` per worktree.
fn project_toplevels(project: &store::Project) -> Vec<String> {
    static CACHE: std::sync::LazyLock<std::sync::Mutex<continuity_read::ToplevelCache>> =
        std::sync::LazyLock::new(|| {
            std::sync::Mutex::new(continuity_read::ToplevelCache::new(TOPLEVEL_TTL))
        });
    let mut dirs: Vec<String> = vec![project.path.clone()];
    dirs.extend(
        project
            .sessions
            .iter()
            .filter_map(|s| s.worktree_path.clone()),
    );
    let resolve = |dirs: &[String]| {
        let mut tops: Vec<String> = dirs.iter().filter_map(|d| git::toplevel(d)).collect();
        tops.sort();
        tops.dedup();
        tops
    };
    match CACHE.lock() {
        Ok(mut cache) => {
            cache.get_or_compute(&project.id, &dirs, std::time::Instant::now(), resolve)
        }
        Err(_) => resolve(&dirs),
    }
}

fn continuity_graph_inner(store: &Store, project_id: &str) -> continuity_graph::GraphSnapshot {
    let projects = store.list();
    let Some(project) = projects.iter().find(|p| p.id == project_id) else {
        return continuity_graph::GraphSnapshot::default();
    };
    let ids: Vec<(String, Option<String>)> = project
        .sessions
        .iter()
        .map(|s| (s.id.clone(), s.worktree_path.clone()))
        .collect();
    let foreign: std::collections::HashMap<String, String> = projects
        .iter()
        .filter(|p| p.id != project_id)
        .flat_map(|p| p.sessions.iter().map(move |s| (s.id.clone(), p.id.clone())))
        .collect();
    continuity_graph::graph_from_db(
        &continuity_read::db_path(),
        &ids,
        &project_toplevels(project),
        &foreign,
    )
}

/// The Continuity view's graph for a project. Best-effort, read-only. Async + blocking
/// pool: a sync command runs on the main thread, and this forks git and reads SQLite
/// several times per `continuity-changed`.
#[tauri::command]
async fn continuity_graph(
    app: tauri::AppHandle,
    project_id: String,
) -> continuity_graph::GraphSnapshot {
    let store = app.state::<Arc<Store>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || continuity_graph_inner(&store, &project_id))
        .await
        .unwrap_or_default()
}

fn continuity_tables_inner(
    store: &Store,
    project_id: &str,
    tab: String,
) -> continuity_tables::TablesView {
    let Some(project) = store.list().into_iter().find(|p| p.id == project_id) else {
        return continuity_tables::TablesView {
            tab,
            ..Default::default()
        };
    };
    let session_ids: Vec<String> = project.sessions.iter().map(|s| s.id.clone()).collect();
    continuity_tables::tables_from_db(
        &continuity_read::db_path(),
        &session_ids,
        &project_toplevels(&project),
        &tab,
    )
}

/// Rows for one Continuity-view table tab (decisions / handoffs / tasks / files / activity),
/// scoped exactly like the feed. Best-effort -- see `continuity_tables::tables_from_db`.
/// Off the main thread for the same reason as `continuity_graph`.
#[tauri::command]
async fn continuity_tables(
    app: tauri::AppHandle,
    project_id: String,
    tab: String,
) -> continuity_tables::TablesView {
    let store = app.state::<Arc<Store>>().inner().clone();
    let fallback = tab.clone();
    tauri::async_runtime::spawn_blocking(move || continuity_tables_inner(&store, &project_id, tab))
        .await
        .unwrap_or_else(|_| continuity_tables::TablesView {
            tab: fallback,
            ..Default::default()
        })
}

/// Read-only continuity feed for a project: the decisions and messages recorded by the
/// sessions that belong to it. Scoped by Conduit session id (exact) plus the git toplevel
/// of the project and each of its worktrees (for sessions started outside Conduit).
/// Best-effort -- see `continuity_feed::feed_for_project`.
#[tauri::command(async)]
fn continuity_feed(
    store: State<Arc<Store>>,
    project_id: String,
) -> Result<continuity_feed::ContinuityFeed, String> {
    let Some(project) = store.list().into_iter().find(|p| p.id == project_id) else {
        return Ok(continuity_feed::ContinuityFeed::default());
    };
    let session_ids: Vec<String> = project.sessions.iter().map(|s| s.id.clone()).collect();

    let toplevels = project_toplevels(&project);

    Ok(continuity_feed::feed_for_project(
        &session_ids,
        &toplevels,
        CONTINUITY_FEED_LIMIT,
    ))
}

/// Rows per table in one `continuity_feed` read. A memory panel, not an archive browser --
/// deep history lives in continuity itself.
const CONTINUITY_FEED_LIMIT: usize = 100;

/// `model` is a concrete model id chosen by a route. It is applied HERE rather than in a
/// second call from the frontend so the session is never briefly persisted without it --
/// and so nothing can spawn in between reading a model that was not chosen.
///
/// The parameter list of a `#[tauri::command]` IS its IPC payload, so folding these into a
/// struct would change what the frontend sends for no behavioural gain; every other
/// wide command in this file takes the same allow.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
fn add_session(
    project_id: String,
    name: String,
    use_worktree: bool,
    agent: crate::agent::AgentId,
    role: Option<SessionRole>,
    // Feature C: MCP registry names this session may load. None = inherit everything
    // (today's behavior). See `Session::mcp_servers` for why None != Some(<everything>).
    mcp_servers: Option<Vec<String>>,
    // Start the session as an Agent Teams lead. Optional so a caller written before the
    // feature still creates a plain session. Honoured for Claude only.
    agent_teams: Option<bool>,
    model: Option<String>,
    // `conduit open --worktree <slug>`: use this slug instead of the one derived from the
    // name. Ignored without `use_worktree`; an invalid slug is dropped (derived one stays).
    worktree_slug: Option<String>,
    // The endpoint the new session should run on, as a provider slug or a preset name.
    // Resolved to a slug here so what is stored is the same spelling a live switch writes.
    provider: Option<String>,
    store: State<Arc<Store>>,
) -> Option<Session> {
    let mut session = store.add_session(
        &project_id,
        name,
        use_worktree,
        agent,
        role.unwrap_or_default(),
    )?;
    // Both applied as follow-up writes rather than `add_session` parameters: that function
    // has 40+ call sites (nearly all tests) and none of the others carries either. The
    // returned session must carry them too -- the frontend merges THIS object into its
    // project list, and a stale None there would make the very first spawn inherit
    // everything (allowlist) or ignore the routed model.
    if let Some(list) = mcp_servers {
        store.set_session_mcp_servers(&session.id, Some(list.clone()));
        session.mcp_servers = Some(list);
    }
    if model.is_some() {
        store.set_session_model(&session.id, model.clone());
        session.model = model;
    }
    // Claude only, decided here rather than trusted from the caller: the setting is a
    // Claude Code switch, and a flag stored on another agent's session would be a lie the
    // UI later reads back.
    if agent_teams == Some(true) && agent == crate::agent::AgentId::Claude {
        store.set_session_agent_teams(&session.id, true);
        session.agent_teams = true;
    }
    if use_worktree {
        if let Some(slug) = worktree_slug.filter(|s| crate::worktree::valid_slug(s)) {
            let path = store
                .list()
                .into_iter()
                .find(|p| p.id == project_id)
                .map(|p| p.path)?;
            session = store.set_session_worktree_slug(&session.id, &path, &slug)?;
        }
    }
    // Same reason as the model: this is what lets ONE agent start another under conditions
    // it chose -- a Hermes session on a local model launching a worker on OpenRouter -- and
    // a session persisted even briefly without it would spawn on the wrong endpoint first.
    if let Some(p) = provider.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        let slug = resolve_provider_slug(&store, agent, p);
        store.set_session_provider(&session.id, Some(slug.clone()));
        session.provider = Some(slug);
    }
    Some(session)
}

/// Turn what a caller NAMED into the slug this agent's switcher speaks.
///
/// A caller types what they know -- `openrouter`, `ollama`, a preset. The pinned value has
/// to be what `pooled_provider_slugs` produces, or `session_endpoint` will never match it
/// and the session silently spawns on the agent's default instead. Matching on the preset
/// first and the slug second means both spellings work; an unrecognized name is passed
/// through rather than dropped, so a first-class provider the agent knows but Conduit does
/// not still reaches it.
fn resolve_provider_slug(store: &Arc<Store>, agent: crate::agent::AgentId, named: &str) -> String {
    let pool = store.endpoint_pool(agent);
    let slugs = crate::agent::adapter_for(agent).pooled_provider_slugs(&pool);
    for (e, slug) in pool.iter().zip(slugs.iter()) {
        let hit = e.preset.eq_ignore_ascii_case(named)
            || slug
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(named));
        if hit {
            if let Some(s) = slug {
                return s.clone();
            }
        }
    }
    named.to_string()
}

#[tauri::command]
fn rename_session(project_id: String, session_id: String, name: String, store: State<Arc<Store>>) {
    store.rename_session(&project_id, &session_id, name);
}

#[tauri::command]
fn rename_project(project_id: String, name: String, store: State<Arc<Store>>) {
    store.rename_project(&project_id, name);
}

#[tauri::command]
fn reorder_project(project_id: String, to_index: usize, store: State<Arc<Store>>) {
    store.reorder_project(&project_id, to_index);
}

#[tauri::command]
fn reorder_session(
    project_id: String,
    session_id: String,
    to_index: usize,
    store: State<Arc<Store>>,
) {
    store.reorder_session(&project_id, &session_id, to_index);
}

/// How many fleet records the Activity tab is handed for one project.
const FLEET_BOARD_SHOWN: usize = 200;

/// What a project's sessions reported to each other this run: the brief each started
/// session was given, each result handed back (`fleet_result`) and the notes between
/// sharing sessions (`fleet_note`). Agents could read these; no screen could.
#[tauri::command]
fn fleet_board(
    project_id: String,
    board: State<Arc<crate::board::BoardState>>,
) -> Vec<crate::board::BoardRecord> {
    board.recent(&project_id, FLEET_BOARD_SHOWN)
}

/// The limits the fleet server enforces, for Settings → Orchestration. The numbers are
/// the constants themselves, so the page cannot show a limit other than the one in force.
#[tauri::command]
fn fleet_limits() -> serde_json::Value {
    serde_json::json!({
        "maxWorkers": crate::fleet::MAX_WORKERS,
        "spawnsPerMinute": crate::fleet::MAX_SPAWNS_PER_MINUTE_PER_CONDUCTOR,
        "stopConfirmSecs": crate::fleet::STOP_CONFIRM_SECS,
    })
}

/// The frontend's reply to a Conductor `fleet_stop` confirmation prompt.
#[tauri::command]
fn conductor_confirm_response(
    request_id: String,
    approved: bool,
    fleet: State<Arc<crate::fleet::FleetState>>,
) -> bool {
    // False when the request is no longer waiting (it timed out, or another window
    // answered first): the window then says that its answer changed nothing.
    match fleet
        .pending_confirms
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&request_id)
    {
        Some(tx) => tx.send(approved).is_ok(),
        None => false,
    }
}

#[tauri::command]
fn set_project_layout(project_id: String, layout: ProjectLayout, store: State<Arc<Store>>) {
    store.set_layout(&project_id, layout);
}

// ---- Claude account registry (Feature 2: account switching) ------------------

#[tauri::command]
fn list_accounts(store: State<Arc<Store>>) -> Vec<crate::store::Account> {
    store.list_accounts()
}

/// Per-agent global default accounts (agent -> account id), e.g. `{ "claude": "…" }`.
#[tauri::command]
fn get_default_accounts(
    store: State<Arc<Store>>,
) -> std::collections::HashMap<crate::agent::AgentId, String> {
    store.default_accounts()
}

/// Auto-detected candidate accounts (not yet registered), for the "Detect" button.
#[tauri::command(async)]
fn discover_accounts(store: State<Arc<Store>>) -> Vec<crate::store::Account> {
    store.discover_accounts()
}

#[tauri::command]
fn add_account(
    label: String,
    config_dir: String,
    store: State<Arc<Store>>,
) -> Result<crate::store::Account, String> {
    store.add_account(label, config_dir)
}

/// Ids of registered accounts whose folder is not on disk right now. Its own command, not
/// a field on `Account`: that struct is what `state.json` stores.
#[tauri::command(async)]
fn accounts_missing(store: State<Arc<Store>>) -> Vec<String> {
    crate::phone_accounts::missing_accounts(&store.list_accounts())
}

/// The three commands below can move sessions to another account without naming them.
/// Each is async and goes through `carrying_conversations`, which copies the Claude
/// conversation of every session that moved (transcripts can be tens of MB: never on the
/// UI thread). Each answers how many conversations were copied.
#[tauri::command(async)]
fn remove_account(
    account_id: String,
    store: State<Arc<Store>>,
    agy_usage: State<Arc<crate::agy_usage::AgyUsageState>>,
    auth: State<Arc<crate::claude_usage::ClaudeAuth>>,
) -> usize {
    let carried =
        crate::phone_accounts::carrying_conversations(&store, || store.remove_account(&account_id));
    // Evict the removed account's cached usage/token so its row/limits don't linger.
    agy_usage.evict(&account_id);
    auth.evict(&account_id);
    carried
}

#[tauri::command(async)]
fn set_default_account(
    agent: crate::agent::AgentId,
    account_id: Option<String>,
    store: State<Arc<Store>>,
) -> usize {
    crate::phone_accounts::carrying_conversations(&store, || {
        store.set_default_account(agent, account_id)
    })
}

#[tauri::command(async)]
fn set_project_default_account(
    project_id: String,
    agent: crate::agent::AgentId,
    account_id: Option<String>,
    store: State<Arc<Store>>,
) -> usize {
    crate::phone_accounts::carrying_conversations(&store, || {
        store.set_project_default_account(&project_id, agent, account_id)
    })
}

#[tauri::command]
fn set_account_agents(
    account_id: String,
    agents: Vec<crate::agent::AgentId>,
    store: State<Arc<Store>>,
) {
    store.set_account_agents(&account_id, agents);
}

/// Async: moving a Claude session to another account copies its conversation's transcript
/// into the new account's config dir (`phone_accounts::move_session_account`), and a
/// transcript can be tens of MB -- never on the UI thread.
#[tauri::command(async)]
fn set_session_account(session_id: String, account_id: Option<String>, store: State<Arc<Store>>) {
    crate::phone_accounts::move_session_account(&store, &session_id, account_id);
}

/// Pin or clear one session's model. `None` clears it, which is how a session goes back to
/// whatever its agent would pick on its own -- distinct from pinning an empty string.
/// Takes effect at the session's NEXT spawn: the model rides on the command line, so a
/// running agent keeps the one it launched with.
#[tauri::command]
fn set_session_model(session_id: String, model: Option<String>, store: State<Arc<Store>>) {
    store.set_session_model(&session_id, model);
}

/// Pin or clear one session's reasoning effort. Same next-spawn semantics as the model.
#[tauri::command]
fn set_session_effort(session_id: String, effort: Option<String>, store: State<Arc<Store>>) {
    store.set_session_effort(&session_id, effort);
}

/// What `switch_session_model` did, so the UI can say so honestly rather than claiming a
/// live switch it did not perform.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSwitch {
    /// True when the agent's own in-session command was sent, so the conversation continues.
    pub live: bool,
    /// The command sent, for the UI to echo. Empty when nothing was sent.
    pub command: String,
    /// Why it could not be live. Empty when it was.
    pub reason: String,
}

/// Change a running session's model WITHOUT losing its conversation.
///
/// The model, endpoint and credentials are read once at process start, so Conduit cannot
/// push a change into a live agent. But every mature TUI here already solves that for
/// itself -- `/model` -- and driving the agent's own command preserves context by
/// construction instead of by us trying to reproduce it. Restarting is the FALLBACK, and a
/// poor one for this purpose: it is exactly the thing a mid-task "drop to a cheap model"
/// must not do.
///
/// The choice is persisted either way, so a later restart (or a reap) comes back on the
/// model the user picked rather than reverting to the one it launched with.
///
/// `live: false` is returned rather than silently restarting: tearing down a running agent
/// is the caller's decision to make, not a side effect of asking to change model.
#[tauri::command]
fn switch_session_model(
    session_id: String,
    model: String,
    provider: Option<String>,
    effort: Option<String>,
    store: State<Arc<Store>>,
    pty: State<Arc<PtyManager>>,
) -> ModelSwitch {
    apply_model_switch(
        &store,
        &pty,
        &session_id,
        &model,
        provider.as_deref(),
        effort.as_deref(),
    )
}

/// The body of `switch_session_model`, shared with the mobile bridge's `sessionset` so a
/// phone and the desktop change a model through exactly one path.
pub(crate) fn apply_model_switch(
    store: &Store,
    pty: &PtyManager,
    session_id: &str,
    model: &str,
    provider: Option<&str>,
    effort: Option<&str>,
) -> ModelSwitch {
    let session_id = session_id.to_string();
    let provider = provider.map(str::to_string);
    let effort = effort.map(str::to_string);
    let model = model.trim().to_string();
    // Persist first: whatever happens to the live process, the next spawn must agree with
    // what the user just chose.
    store.set_session_model(&session_id, (!model.is_empty()).then(|| model.clone()));
    // The endpoint is persisted too, or the next start would quietly move the session back
    // to the agent's active endpoint with a model that endpoint may not serve.
    if let Some(p) = provider.as_deref() {
        store.set_session_provider(&session_id, (!p.trim().is_empty()).then(|| p.to_string()));
    }
    if let Some(e) = effort.as_deref() {
        store.set_session_effort(&session_id, (!e.trim().is_empty()).then(|| e.to_string()));
    }
    if model.is_empty() {
        return ModelSwitch {
            live: false,
            command: String::new(),
            reason: "Cleared — the agent's default applies at the next start.".into(),
        };
    }
    let agent = store.session_agent(&session_id);
    let Some(cmd) = crate::agent::adapter_for(agent).model_switch_command(
        &model,
        provider.as_deref(),
        effort.as_deref(),
    ) else {
        return ModelSwitch {
            live: false,
            command: String::new(),
            reason: "This agent has no in-session model command; restart to apply.".into(),
        };
    };
    // A session with no live PTY has nothing to send to -- and that is not an error: the
    // stored pin is all a stopped session needs.
    if !pty.has(&session_id) {
        return ModelSwitch {
            live: false,
            command: cmd,
            reason: "Not running — applies when the session starts.".into(),
        };
    }
    match pty.write(&session_id, &crate::pty::paste_and_submit(&cmd)) {
        Ok(()) => ModelSwitch {
            live: true,
            command: cmd,
            reason: String::new(),
        },
        Err(e) => ModelSwitch {
            live: false,
            command: cmd,
            reason: e,
        },
    }
}

// ---- Trust boundaries (Feature 4: multi-agent silo / controlled sharing) ------

#[tauri::command]
fn get_trust_settings(store: State<Arc<Store>>) -> crate::store::TrustSettings {
    store.trust_settings()
}

#[tauri::command]
fn set_trust_settings(settings: crate::store::TrustSettings, store: State<Arc<Store>>) {
    store.set_trust_settings(settings);
}

/// Set a session's trust (clearance / silo / local_only / channels / tier / seed). If the
/// session is running, also flip its remote-stream suppression live, so marking it sensitive
/// stops any paired phone from receiving further output immediately.
#[tauri::command]
fn set_session_trust(
    session_id: String,
    trust: crate::store::SessionTrust,
    store: State<Arc<Store>>,
    pty: State<Arc<PtyManager>>,
) -> Result<(), String> {
    let siloed = trust.silo;
    // Refused (an isolated Conductor, isolation without a worktree, a Conductor that must
    // stay private): nothing changed, and the window shows the sentence.
    store.set_session_trust(&session_id, trust)?;
    pty.set_remote_suppressed(&session_id, siloed);
    Ok(())
}

/// Move a stopped session to another project: the person's own "Move to project", under
/// the rules the `session_move` tool enforces (`app_control::move_refusal`) and through the
/// same body (`app_mcp::move_with_conversation`). The windows follow off `session-moved`,
/// exactly as for an agent's move. Async: carrying a transcript copies a file.
#[tauri::command(async)]
fn move_session_to_project(
    session_id: String,
    project_id: String,
    app: tauri::AppHandle,
    store: State<Arc<Store>>,
) -> Result<(), String> {
    let projects = store.list();
    let (from, s) = projects
        .iter()
        .find_map(|p| {
            p.sessions
                .iter()
                .find(|s| s.id == session_id)
                .map(|s| (p, s))
        })
        .ok_or_else(|| "That session is no longer here.".to_string())?;
    let to = projects
        .iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| "That project is no longer here.".to_string())?;
    // No session is asking: the empty id matches none, so the "your own session" rule
    // never applies to the person.
    let nobody = app_control::Caller {
        session_id: String::new(),
        project_id: String::new(),
    };
    if let Some(why) = app_control::move_refusal(&nobody, from, s, to) {
        return Err(why);
    }
    app_mcp::move_with_conversation(&store, from, s, to)?;
    let _ = app.emit(
        "session-moved",
        serde_json::json!({
            "sessionId": s.id, "fromProjectId": from.id, "toProjectId": to.id,
        }),
    );
    Ok(())
}

/// Scan text for secret / credential markers, entirely in-process (never sent to any cloud
/// agent). Assists — but does not replace — the manual "mark sensitive" decision.
#[tauri::command]
fn scan_sensitivity(text: String) -> Vec<crate::store::SensitivityHit> {
    crate::store::scan_sensitivity(&text)
}

// ---- OpenCode local provider (local GPU / self-hosted endpoint) ----------------

#[tauri::command]
fn get_opencode_settings(store: State<Arc<Store>>) -> crate::store::OpenCodeSettings {
    store.opencode_settings()
}

#[tauri::command]
fn set_opencode_settings(settings: crate::store::OpenCodeSettings, store: State<Arc<Store>>) {
    store.set_opencode_settings(settings);
}

/// Hold the endpoint API key in memory for this app run. An empty/blank key clears it.
/// Deliberately NOT persisted anywhere; it reaches an `opencode` child only via its env.
#[tauri::command]
fn set_opencode_key(key: String, store: State<Arc<Store>>) {
    store.set_opencode_key(Some(key));
}

#[tauri::command]
fn clear_opencode_key(store: State<Arc<Store>>) {
    store.set_opencode_key(None);
}

/// Whether a key is currently held (the UI shows set/not-set, never the key itself).
#[tauri::command]
fn opencode_key_set(store: State<Arc<Store>>) -> bool {
    store.opencode_key().is_some()
}

// ---- Per-agent endpoints (the generalization of the four commands above) ----------

#[tauri::command]
fn get_provider_settings(
    agent: crate::agent::AgentId,
    store: State<Arc<Store>>,
) -> crate::store::ProviderSettings {
    store.provider_settings(agent)
}

/// Every agent's endpoint settings at once, so the settings UI and the per-session Model
/// tab render from ONE read rather than one round trip per agent.
#[tauri::command]
fn get_all_provider_settings(
    store: State<Arc<Store>>,
) -> std::collections::HashMap<crate::agent::AgentId, crate::store::ProviderSettings> {
    store.all_provider_settings()
}

#[tauri::command]
fn set_provider_settings(
    agent: crate::agent::AgentId,
    settings: crate::store::ProviderSettings,
    store: State<Arc<Store>>,
) {
    store.set_provider_settings(agent, settings);
}

/// Hold one agent's endpoint API key in memory for this app run. A blank key clears it.
/// Deliberately NOT persisted anywhere; it reaches a child only via its process env.
#[tauri::command]
fn set_provider_key(agent: crate::agent::AgentId, key: String, store: State<Arc<Store>>) {
    store.set_provider_key(agent, Some(key));
}

#[tauri::command]
fn clear_provider_key(agent: crate::agent::AgentId, store: State<Arc<Store>>) {
    store.set_provider_key(agent, None);
}

/// Which agents currently hold a key. Set membership only -- never a key itself.
#[tauri::command]
fn provider_keys_set(store: State<Arc<Store>>) -> Vec<crate::agent::AgentId> {
    crate::agent::all_adapters()
        .iter()
        .map(|a| a.id())
        .filter(|id| store.provider_key(*id).is_some())
        .collect()
}

/// The endpoint one session should spawn on: the one it was switched to, else the agent's
/// active default.
///
/// The pin is stored as the agent's own provider SLUG, because that is what the live switch
/// sends and storing two different spellings of the same choice is how they drift.
/// Why this private session must wait for the person before it starts (memory stage 3):
/// empty when it may start. The local endpoint counts only where Conduit configures one.
pub(crate) fn spawn_start_reasons(
    store: &Arc<Store>,
    session_id: &str,
) -> Vec<crate::store::StartReason> {
    use crate::agent::AgentId;
    let agent = store.session_agent(session_id);
    let local_only = store.is_session_local_only(session_id);
    let doors = crate::session_doors::doors(&store.door_input(session_id));
    if !doors.ask_for_own_memory {
        return Vec::new();
    }
    let local_endpoint = match agent {
        AgentId::Hermes => {
            let e = session_endpoint(store, AgentId::Hermes, session_id);
            e.is_ready() && e.is_local()
        }
        AgentId::OpenCode => {
            let e = store.opencode_settings();
            e.is_ready() && e.is_local()
        }
        _ => false,
    };
    crate::store::private_start_reasons(
        agent,
        local_only,
        doors.ask_for_own_memory,
        &store.session_start_consent(session_id),
        local_endpoint,
    )
}

/// What a Claude session's file tools may not read (memory stage 3): gathered from disk and
/// the store here, decided by `memory_access::read_denies`.
fn claude_read_denies(
    store: &Store,
    memory: &memory::Memory,
    session_id: &str,
) -> crate::memory_access::Denied {
    use crate::memory_scope::Scope;
    let Some(facts) = store.memory_facts(session_id) else {
        return Default::default();
    };
    let settings = memory.settings();
    let readable = crate::docs_mcp::memory_caller(store, session_id)
        .map(|c| crate::memory_access::readable(&settings, &c))
        .unwrap_or_default();
    let root = crate::store::data_dir().join("memory");
    let names = |dir: std::path::PathBuf| -> Vec<String> {
        std::fs::read_dir(dir)
            .map(|rd| {
                rd.filter_map(Result::ok)
                    .filter(|e| e.path().is_dir())
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default()
    };
    let unreadable_vaults: Vec<String> = settings
        .scopes
        .iter()
        .filter_map(|(key, s)| {
            let scope = Scope::parse(key)?;
            let path = s.vault_path.clone()?;
            (!readable.contains(&scope)).then_some(path)
        })
        .collect();
    let account_dirs: Vec<String> = store
        .list_accounts()
        .into_iter()
        .map(|a| a.config_dir)
        .collect();
    let claude_roots = crate::root_chat::claude_config_roots(&account_dirs);
    let root_names: Vec<String> = claude_roots
        .iter()
        .map(|r| r.to_string_lossy().into_owned())
        .collect();
    let data_dir = crate::store::data_dir().to_string_lossy().into_owned();
    let mut trees: Vec<String> = Vec::new();
    let mut files: Vec<String> = Vec::new();
    for root in &claude_roots {
        files.push(root.join("history.jsonl").to_string_lossy().into_owned());
    }
    for home in crate::root_chat::agy_homes(&account_dirs) {
        trees.push(
            home.join(".gemini")
                .join("antigravity-cli")
                .join("conversations")
                .to_string_lossy()
                .into_owned(),
        );
    }
    trees.push(
        crate::room_transcripts::mirror_dir()
            .to_string_lossy()
            .into_owned(),
    );
    let home = dirs::home_dir();
    // An isolated session is kept out of every other session's folders and of every stored
    // conversation (memory addendum 1.4); any other session out of private sessions' only.
    let isolated = store.is_session_isolated(session_id);
    let mut private_codex = isolated;
    let mut private_hermes = isolated;
    if isolated {
        trees.extend(isolated_transcript_trees(&claude_roots));
    }
    let projects = store.list();
    for (p, s) in sessions_to_deny(&projects, session_id, isolated) {
        {
            match s.agent {
                crate::agent::AgentId::Codex => private_codex = true,
                crate::agent::AgentId::Hermes => private_hermes = true,
                _ => {}
            }
            let conversations: Vec<String> = std::iter::once(s.id.clone())
                .chain(s.agent_conversation_id.clone())
                .collect();
            let (t, f) = crate::memory_access::private_session_denies(
                &crate::memory_access::PrivateSessionPaths {
                    id: &s.id,
                    worktree: s.worktree_path.as_deref().filter(|w| !w.is_empty()),
                    project_path: &p.path,
                    conversations: &conversations,
                    claude_roots: &root_names,
                    data_dir: &data_dir,
                },
            );
            trees.extend(t);
            files.extend(f);
        }
    }
    if let Some(h) = &home {
        if private_codex {
            trees.push(
                h.join(".codex")
                    .join("sessions")
                    .to_string_lossy()
                    .into_owned(),
            );
            files.push(
                h.join(".codex")
                    .join("history.jsonl")
                    .to_string_lossy()
                    .into_owned(),
            );
        }
        if private_hermes {
            let hermes = std::env::var("HERMES_HOME")
                .ok()
                .filter(|v| !v.is_empty())
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| h.join(".hermes"));
            trees.push(hermes.join("sessions").to_string_lossy().into_owned());
        }
    }
    let own_folders: Vec<String> = facts
        .worktree
        .iter()
        .cloned()
        .chain(std::iter::once(facts.project_path.clone()))
        .collect();
    crate::memory_access::read_denies(&crate::memory_access::DenyInput {
        memory_root: root.to_string_lossy().into_owned(),
        readable,
        scope_dirs: names(root.join("scopes")),
        compartments: names(root.join("private")),
        unreadable_vaults,
        own_session: session_id.to_string(),
        own_private: facts.private,
        own_folders,
        private_trees: trees,
        private_files: files,
    })
}

/// Every Claude transcript store, whole: an isolated session reads none of them, and its deny
/// list is written once, at its spawn, so naming today's sessions one by one would leave
/// every session started after it readable (stage 3b review I1). Its own conversation is
/// Claude's to read internally; the Read tool never needs it.
fn isolated_transcript_trees(claude_roots: &[std::path::PathBuf]) -> Vec<String> {
    claude_roots
        .iter()
        .flat_map(|r| ["projects", "file-history", "todos"].map(|d| r.join(d)))
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// The sessions whose worktree, transcripts and files a Claude session's file tools are
/// denied: every other private session, or, for an isolated session, every other session.
fn sessions_to_deny<'a>(
    projects: &'a [crate::store::Project],
    me: &str,
    isolated: bool,
) -> Vec<(&'a crate::store::Project, &'a crate::store::Session)> {
    projects
        .iter()
        .flat_map(|p| p.sessions.iter().map(move |s| (p, s)))
        .filter(|(_, s)| s.id != me && (isolated || crate::store::is_private(s)))
        .collect()
}

/// The main window's answer to `phone-deliver`: the message went with the start, the session
/// is only running now (`only_started`), or neither, and why.
#[tauri::command(async)]
fn phone_delivered(
    key: String,
    ok: bool,
    only_started: bool,
    message: String,
    worker: State<Arc<phone_delivery::Worker>>,
    fleet: State<Arc<fleet::FleetState>>,
) {
    let answer = match (ok, only_started) {
        (true, _) => phone_delivery::Answer::Delivered,
        (_, true) => phone_delivery::Answer::OnlyStarted,
        _ => phone_delivery::Answer::Failed(message),
    };
    worker.answered(&key, answer);
    fleet.notify_changed();
}

/// The main window has its sessions and hears `phone-deliver` (or no longer does).
#[tauri::command]
fn phone_deliver_ready(
    ready: bool,
    window: tauri::Window,
    listens: State<phone_world::WindowListens>,
    fleet: State<Arc<fleet::FleetState>>,
) {
    if window.label() == "main" {
        listens.set(ready);
        fleet.notify_changed();
    }
}

/// The reasons a private session asks before it starts, for the window's question.
#[tauri::command(async)]
fn session_start_reasons(
    session_id: String,
    store: State<Arc<Store>>,
) -> Vec<crate::store::StartReason> {
    spawn_start_reasons(&store, &session_id)
}

/// The person's yes to starting a private session whose agent uses a cloud model or keeps
/// its own memory. Kept on the session until it is marked private again.
#[tauri::command]
fn session_allow_cloud(session_id: String, store: State<Arc<Store>>) {
    allow_start(&store, &session_id);
}

/// The person's yes covers the reasons asked about now, and only those.
fn allow_start(store: &Arc<Store>, session_id: &str) {
    let reasons = spawn_start_reasons(store, session_id);
    store.add_session_start_consent(session_id, &reasons);
}

fn session_endpoint(
    store: &Arc<Store>,
    agent: crate::agent::AgentId,
    session_id: &str,
) -> crate::store::ProviderSettings {
    let active = store.provider_settings(agent);
    let Some(pinned) = store.session_provider(session_id) else {
        return active;
    };
    let pool = store.endpoint_pool(agent);
    let slugs = crate::agent::adapter_for(agent).pooled_provider_slugs(&pool);
    pool.into_iter()
        .zip(slugs)
        .find(|(_, slug)| slug.as_deref() == Some(pinned.as_str()))
        .map(|(e, _)| e)
        .unwrap_or(active)
}

/// One pooled endpoint as the UI renders it. Never carries a key -- only whether one is
/// held, which is all a form needs to decide between "Add key" and "Replace key".
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointView {
    /// The whole endpoint, not a projection of it. The UI activates a pooled endpoint by
    /// sending this back as the agent's settings, so anything dropped here (`enabled`,
    /// `pinLocal`, `outputLimit`) would be silently reset the moment a row was clicked.
    pub settings: crate::store::ProviderSettings,
    /// True for the endpoint a new session of this agent spawns on.
    pub active: bool,
    pub has_key: bool,
    /// What `/model --provider <slug>` accepts for this endpoint, or None when this agent
    /// cannot be moved to it without a restart. The UI renders a chip for Some and a
    /// "restart to apply" row for None -- see `ProviderAdapter::pooled_provider_slugs`.
    pub provider_slug: Option<String>,
}

/// Every endpoint configured for one agent, with the slug each can be switched to live.
#[tauri::command]
fn endpoint_pool(agent: crate::agent::AgentId, store: State<Arc<Store>>) -> Vec<EndpointView> {
    endpoint_pool_for(&store, agent)
}

fn endpoint_pool_for(store: &Arc<Store>, agent: crate::agent::AgentId) -> Vec<EndpointView> {
    let pool = store.endpoint_pool(agent);
    let active = store.provider_settings(agent).base_url.trim().to_string();
    let slugs = crate::agent::adapter_for(agent).pooled_provider_slugs(&pool);
    pool.into_iter()
        .enumerate()
        .map(|(i, e)| EndpointView {
            active: !active.is_empty() && e.base_url.trim() == active,
            has_key: store.provider_key_for(agent, &e.base_url).is_some(),
            provider_slug: slugs.get(i).cloned().flatten(),
            settings: e,
        })
        .collect()
}

/// Every agent's pool at once, so the settings tab renders from ONE read rather than one
/// round trip per agent -- the same shape `get_all_provider_settings` has.
#[tauri::command]
fn all_endpoint_pools(
    store: State<Arc<Store>>,
) -> std::collections::HashMap<crate::agent::AgentId, Vec<EndpointView>> {
    store
        .all_endpoint_pools()
        .into_keys()
        .map(|agent| {
            let views = endpoint_pool_for(&store, agent);
            (agent, views)
        })
        .collect()
}

/// Replace one agent's endpoint pool. The UI edits a list and sends the list back; see
/// `Store::set_endpoint_pool` for why there is no per-entry add/remove.
#[tauri::command]
fn set_endpoint_pool(
    agent: crate::agent::AgentId,
    endpoints: Vec<crate::store::ProviderSettings>,
    store: State<Arc<Store>>,
) {
    store.set_endpoint_pool(agent, endpoints);
}

/// Hold the key for ONE endpoint in memory for this app run. A blank key clears it.
/// Per endpoint rather than per agent because a pool routinely holds a keyed cloud endpoint
/// beside a keyless local one. Never persisted; reaches a child only via its process env.
#[tauri::command]
fn set_endpoint_key(
    agent: crate::agent::AgentId,
    base_url: String,
    key: String,
    store: State<Arc<Store>>,
) {
    store.set_provider_key_for(agent, &base_url, Some(key));
}

#[tauri::command]
fn clear_endpoint_key(agent: crate::agent::AgentId, base_url: String, store: State<Arc<Store>>) {
    store.set_provider_key_for(agent, &base_url, None);
}

// `(async)` on a sync fn: run it on the thread pool instead of inline on the IPC (main)
// thread. Destroying a session SIGKILLs a child, reaps it, tears down its tmux session and
// rewrites state.json -- seconds of work in the worst case, and every one of them a frozen
// window if it happens on the main thread. Same reasoning for `pty_kill` and the two
// worktree commands below; the delete path calls all four in a row.
#[tauri::command(async)]
fn remove_session(
    project_id: String,
    session_id: String,
    store: State<Arc<Store>>,
    pty: State<Arc<PtyManager>>,
    fleet: State<Arc<crate::fleet::FleetState>>,
    jobs: State<Arc<jobs::Jobs>>,
) {
    // Memory first, while the session still exists: its end is recorded and what it recorded
    // is bundled for its project (a deleted session's records would otherwise be stranded).
    memory_session_ending(&store, &session_id);
    fleet.news.forget(&session_id);
    fleet.lead_news.forget_session(&session_id);
    jobs.kill_owned_by(&session_id);
    pty.kill(&session_id);
    pty.kill_shells(&session_id);
    // A Hermes session owns a generated overlay directory under the data dir. Deleting the
    // session without it would leave one directory per session ever created. Unconditional
    // (and ignoring failure) because it is a cheap no-op for every other agent.
    crate::hermes::remove_managed_config(&session_id);
    crate::session_files::remove_for(&session_id);
    store.remove_session(&project_id, &session_id);
}

// ---- Session hibernate (stop without delete) ---------------------------------
//
// A session's PTYs used to live exactly as long as the session record: nothing but
// deletion, project removal, `fleet_stop` or app exit ever killed an agent. That made a
// finished session cost ~600 MB (the agent plus its MCP servers) until the user threw its
// history away. These three commands separate "stop the processes" from "delete the
// session"; the conversation comes back through the adapters' existing resume path.

/// Which of `session_ids` a bulk "stop idle sessions" should stop: those with a live PTY
/// that the fleet does not report as running. A session with no live PTY is skipped -- it
/// costs nothing, and marking it stopped would silently opt it out of restore-on-open.
fn idle_stop_targets(
    session_ids: &[String],
    alive: &std::collections::HashSet<String>,
    running: &std::collections::HashSet<String>,
) -> Vec<String> {
    session_ids
        .iter()
        .filter(|id| alive.contains(*id) && !running.contains(*id))
        .cloned()
        .collect()
}

/// Kill a session's agent PTY and its companion shell, and persist the intent so the
/// restore-on-open path leaves it alone. The transcript, worktree and session record are
/// untouched -- the next spawn resumes the conversation (`claude --resume <id>`, agy
/// `--conversation=<id>`). Idempotent: stopping an already-stopped session is a no-op.
#[tauri::command(async)]
fn stop_session(
    session_id: String,
    keep_shells: Option<bool>,
    store: State<Arc<Store>>,
    pty: State<Arc<PtyManager>>,
    fleet: State<Arc<crate::fleet::FleetState>>,
) {
    let keep = keep_shells.unwrap_or(false);
    retire_session_with(&store, &pty, &fleet, &session_id, keep);
}

/// `retire`, never `kill`: the session is coming back, so its scrollback snapshot has to
/// outlive the teardown. `kill` means destroy and deletes it. `keep_shells`: only the agent is
/// replaced, and what he runs in the shells beside it is his.
fn retire_processes(pty: &PtyManager, session_id: &str, keep_shells: bool) {
    pty.retire(session_id);
    if !keep_shells {
        pty.retire_shells(session_id);
    }
}

/// What "stop" means, for the sidebar's command above and for an agent's `session_stop`
/// (`app_mcp.rs`), so the two end in the same state.
pub(crate) fn retire_session(
    store: &Store,
    pty: &PtyManager,
    fleet: &crate::fleet::FleetState,
    session_id: &str,
) {
    retire_session_with(store, pty, fleet, session_id, false);
}

fn retire_session_with(
    store: &Store,
    pty: &PtyManager,
    fleet: &crate::fleet::FleetState,
    session_id: &str,
    keep_shells: bool,
) {
    retire_processes(pty, session_id, keep_shells);
    // The status mirror is hook-driven; with the agent gone no hook will ever clear a
    // stale "running", which would keep the quit guard warning about a dead process.
    fleet.set_running(session_id, false);
    store.set_session_agent_state(session_id, Some("idle"));
    store.set_session_stopped(session_id, true);
    // Memory: the session's end is recorded and its records bundled for its project, as
    // when the agent reports its own end (an agent killed here may never send it).
    memory_session_ending(store, session_id);
}

/// Every way a session ends in the app (stop, idle stop, delete) tells memory once.
fn memory_session_ending(store: &Store, session_id: &str) {
    if let (Some(memory), Some(facts)) = (
        memory::installed(),
        store
            .memory_facts(session_id)
            .map(|f| crate::pty::with_transcript(store, f)),
    ) {
        memory.session_stopped(facts);
    }
}

/// Clear the stopped flag. Spawning stays with the frontend -- `TerminalView` owns the
/// cols/rows a spawn needs -- so this only records intent.
#[tauri::command]
fn start_session(session_id: String, store: State<Arc<Store>>) {
    store.set_session_stopped(&session_id, false);
}

/// Pin or unpin "keep running" (exempt from the idle auto-stop). The store is the truth
/// so a phone and the desktop agree; see `Session::keep_running`.
#[tauri::command(async)]
fn set_session_keep_running(session_id: String, keep: bool, store: State<Arc<Store>>) -> bool {
    store.set_session_keep_running(&session_id, keep)
}

/// Flip auto-approve (Conduit answers the session's permission prompts with Allow; agy
/// only, see `agy_prompts.rs`) and return the NEW value. Flipped in Rust, not from the
/// window's copy, because a phone may have changed it since the window last loaded.
#[tauri::command(async)]
fn toggle_session_auto_approve(session_id: String, store: State<Arc<Store>>) -> Option<bool> {
    if store.session_agent(&session_id) != agent::AgentId::Antigravity {
        return None;
    }
    let on = !store.session_auto_approve(&session_id);
    store
        .set_session_auto_approve(&session_id, on)
        .then_some(on)
}

/// Stop every idle session in one project. Returns the ids actually stopped, so the UI can
/// report a count instead of guessing.
#[tauri::command(async)]
fn stop_idle_sessions(
    project_id: String,
    store: State<Arc<Store>>,
    pty: State<Arc<PtyManager>>,
    fleet: State<Arc<crate::fleet::FleetState>>,
) -> Vec<String> {
    let session_ids: Vec<String> = store
        .list()
        .into_iter()
        .find(|p| p.id == project_id)
        .map(|p| p.sessions.into_iter().map(|s| s.id).collect())
        .unwrap_or_default();
    let alive: std::collections::HashSet<String> = pty.session_ids().into_iter().collect();
    let running: std::collections::HashSet<String> = fleet.running_sessions().into_iter().collect();
    let targets = idle_stop_targets(&session_ids, &alive, &running);
    for id in &targets {
        // Same contract as stop_session: retire, don't destroy (and memory hears of it).
        retire_session(&store, &pty, &fleet, id);
    }
    targets
}

/// Suggest a short session title from the first prompt. Tries a tiny `claude -p`
/// (Haiku) call for a clean title, and falls back to a local heuristic on any
/// error/empty output so the caller always gets something usable.
#[tauri::command]
async fn suggest_session_name(prompt: String) -> String {
    let fallback = heuristic_name(&prompt);
    let p = prompt.clone();
    match tauri::async_runtime::spawn_blocking(move || claude_title(&p)).await {
        Ok(Some(name)) => name,
        _ => fallback,
    }
}

/// First few words of the first non-empty line, length-capped.
fn heuristic_name(prompt: &str) -> String {
    let first = prompt
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let mut name: String = first
        .split_whitespace()
        .take(6)
        .collect::<Vec<_>>()
        .join(" ");
    if name.chars().count() > 32 {
        name = name
            .chars()
            .take(32)
            .collect::<String>()
            .trim_end()
            .to_string();
    }
    if name.is_empty() {
        "Session".to_string()
    } else {
        name
    }
}

/// The titler's `claude` invocation. A title needs no tools and leaves nothing behind:
/// `--strict-mcp-config` with no `--mcp-config` starts ZERO MCP servers (without it every
/// title launched the user's whole stdio fleet, measured at 9 processes on one machine),
/// and `--no-session-persistence` keeps one throwaway transcript per title out of the
/// transcript store.
const TITLER_COMMAND: &str = "claude -p --model haiku --strict-mcp-config --no-session-persistence";

/// A title arrives in seconds; past this the attempt is abandoned and its tree killed.
const TITLER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(45);

/// Pipe an instruction to `claude -p --model haiku` and sanitize the title.
/// Returns None on spawn failure / non-zero exit / empty output.
fn claude_title(prompt: &str) -> Option<String> {
    use crate::agent::UserPath;
    use std::io::Write;
    use std::process::{Command, Stdio};

    let instruction = format!(
        "Reply with ONLY a short title, 2 to 5 words, Title Case, no quotes and no trailing \
         punctuation, summarizing this coding task. Task:\n{prompt}"
    );

    // Launch through an interactive login shell — exactly like pty.rs does — so the
    // GUI-launched app inherits the user's real PATH. Spawning `claude` directly uses
    // the bare Finder/Dock PATH (/usr/bin:/bin:/usr/sbin:/sbin), which doesn't include
    // where `claude` actually lives (~/.nvm, ~/.local, Homebrew, …), so the titler
    // silently fails and every session falls back to the first-words heuristic.
    // Windows runs the titler through cmd.exe (resolves the `claude.cmd` shim via PATHEXT);
    // other platforms use an interactive login shell so a GUI-launched app inherits the
    // user's real PATH (nvm/Homebrew). Same reasoning as pty.rs.
    #[cfg(windows)]
    let mut builder = {
        let shell = std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_string());
        let mut c = Command::new(shell);
        c.args(["/C", TITLER_COMMAND]);
        c
    };
    #[cfg(not(windows))]
    let mut builder = {
        let shell = crate::pty::login_shell();
        let mut c = Command::new(shell);
        c.args(["-i", "-l", "-c", TITLER_COMMAND]);
        c
    };
    // Its own scratch directory, never Conduit's working directory: that is
    // `C:\Program Files\Conduit` for an installed app (or System32 after an MSI relaunch),
    // and a `claude` started there reads that folder as its project.
    let scratch = crate::store::data_dir().join("titler");
    let _ = std::fs::create_dir_all(&scratch);
    builder.current_dir(&scratch);
    // See pty.rs: strip the package-manager-injected `npm_config_prefix` so nvm
    // initializes and `claude` is on PATH even when Conduit was launched via pnpm.
    // `user_path` covers the Windows half of the same problem: cmd.exe has no rc file to
    // re-derive PATH from, so it would otherwise trust whatever environment launched us —
    // and an MSI auto-update launches us from a service, without the user's PATH.
    builder
        .env_remove("npm_config_prefix")
        .user_path()
        .no_window()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // Title against the same account the sessions use (Feature 1 interim env selector).
    if let Ok(dir) = std::env::var("CONDUIT_CLAUDE_CONFIG_DIR") {
        if !dir.is_empty() {
            builder.env("CLAUDE_CONFIG_DIR", dir);
        }
    }
    let mut child = builder.spawn().ok()?;

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(instruction.as_bytes());
        // stdin dropped here → EOF, so `claude -p` reads the full prompt.
    }

    // Read stdout on a thread and wait with a deadline. The old unbounded
    // `wait_with_output` meant a `claude` stuck on startup (auth, network) kept its
    // process alive for as long as Conduit ran.
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        use std::io::Read;
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let deadline = std::time::Instant::now() + TITLER_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            _ => {
                // Over time (or unwaitable): end the whole tree and give up on the title. The
                // reader is not joined -- if a straggler still holds the pipe it would block.
                crate::pty::kill_process_tree(&mut child);
                return None;
            }
        }
    };
    let output = reader.join().ok()?;
    if !status.success() {
        return None;
    }

    let title = sanitize_title(&String::from_utf8_lossy(&output));
    if title.is_empty() {
        None
    } else {
        Some(title)
    }
}

/// First non-empty line, stripped of wrapping quotes, length/word capped.
fn sanitize_title(raw: &str) -> String {
    let line = raw
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .trim_matches(|c| c == '"' || c == '\'' || c == '`')
        .trim();
    let mut title: String = line
        .split_whitespace()
        .take(6)
        .collect::<Vec<_>>()
        .join(" ");
    if title.chars().count() > 40 {
        title = title
            .chars()
            .take(40)
            .collect::<String>()
            .trim_end()
            .to_string();
    }
    title
}

// ---- Git (read-only) ---------------------------------------------------------

#[tauri::command(async)]
fn git_branch(dir: String) -> Option<String> {
    git::current_branch(&dir)
}

#[tauri::command(async)]
fn git_changes(dir: String) -> Vec<git::Change> {
    git::changes(&dir)
}

#[tauri::command(async)]
fn git_commits(dir: String) -> Vec<git::Commit> {
    git::commits(&dir, 8)
}

#[tauri::command(async)]
fn git_graph(dir: String) -> Vec<git::GraphCommit> {
    git::graph(&dir, 80)
}

/// Diff original (left) side: file content at HEAD. `(async)`: `git show` on a big
/// file shouldn't stall the main thread.
#[tauri::command(async)]
fn git_show_head(dir: String, path: String) -> Result<String, String> {
    git::show_head(&dir, &path)
}

#[tauri::command(async)]
fn git_diff_hunks(dir: String, path: String) -> Result<Vec<git::Hunk>, String> {
    git::diff_hunks(&dir, &path)
}

/// The editor opened a file of a language a server exists for. `(async)`: a cold server
/// takes seconds to start. Called only after the person allowed language servers for the
/// project: a server runs code the repository names.
#[tauri::command(async)]
fn lsp_open(
    project: String,
    path: String,
    language: String,
    text: String,
    host: State<Arc<lsp_host::LspHost>>,
) -> lsp_host::Status {
    host.inner().open(&project, &path, &language, &text)
}

#[tauri::command(async)]
fn lsp_change(
    path: String,
    version: i64,
    text: String,
    host: State<Arc<lsp_host::LspHost>>,
) -> Result<(), String> {
    host.change(&path, version, &text)
}

#[tauri::command(async)]
fn lsp_close(path: String, host: State<Arc<lsp_host::LspHost>>) {
    host.close(&path)
}

#[tauri::command(async)]
fn lsp_request(
    path: String,
    method: String,
    params: serde_json::Value,
    host: State<Arc<lsp_host::LspHost>>,
) -> Result<serde_json::Value, String> {
    host.request(&path, &method, params)
}

/// Who last changed one line. Asked for by the person, never polled.
#[tauri::command(async)]
fn git_blame_line(dir: String, path: String, line: u32) -> Result<git::Blame, String> {
    git::blame_line(&dir, &path, line)
}

/// Quick Open corpus: `git ls-files` in a repo, bounded walk elsewhere.
#[tauri::command(async)]
fn list_project_files(dir: String) -> Vec<String> {
    match git::ls_files(&dir) {
        Ok(files) if !files.is_empty() => files,
        _ => fsops::walk_files(&dir, git::LS_FILES_CAP / 2),
    }
}

/// Search across a project's files (the Search tab). `overrides` are the window's edited
/// buffers by absolute path; `id` lets a newer search end this one.
#[tauri::command(async)]
fn text_search(
    window: tauri::Window,
    dir: String,
    query: text_search::Query,
    replacement: Option<String>,
    overrides: std::collections::HashMap<String, String>,
    id: u64,
) -> Result<text_search::Outcome, String> {
    text_search::search(
        &dir,
        &query,
        replacement.as_deref(),
        &overrides,
        window.label(),
        id,
    )
}

#[tauri::command(async)]
fn text_replace_in_files(
    dir: String,
    query: text_search::Query,
    replacement: String,
    targets: Vec<text_search::Target>,
) -> Result<Vec<text_search::Replaced>, String> {
    text_search::replace_in_files(&dir, &query, &replacement, &targets)
}

/// The same replace, on text the window holds (an open buffer). Returns the new text and
/// the number of matches replaced.
#[tauri::command(async)]
fn text_replace_in_text(
    text: String,
    query: text_search::Query,
    replacement: String,
    only: Option<usize>,
) -> Result<(String, usize), String> {
    let re = text_search::build_regex(&query)?;
    Ok(text_search::replace_text(
        &text,
        &re,
        &replacement,
        query.regex,
        only,
    ))
}

// ---- Git (mutating — confirm-guarded in the UI) --------------------------------

#[tauri::command(async)]
fn git_discard_file(dir: String, path: String) -> Result<String, String> {
    git_mut::discard_file(&dir, &path)
}

// ---- New Project / Clone Repository --------------------------------------------

#[tauri::command(async)]
fn create_project_dir(parent: String, name: String, git_init: bool) -> Result<String, String> {
    project_new::create_project(&parent, &name, git_init)
}

/// `clone-progress` is a plain broadcast (`app.emit`, not `emit_to`), and the dialog is
/// the only listener today -- but a second dialog in another window (or a second clone
/// run in the same one, opened/cancelled/reopened while the first is still streaming)
/// would otherwise see the wrong run's lines with no way to tell them apart. `requestId`
/// is round-tripped from the invoke so the dialog can filter its own listener by it.
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CloneProgress {
    line: String,
    request_id: String,
}

/// Long-running; `(async)` puts it on the blocking pool so the read loop never
/// touches the main thread. Progress reaches the dialog as `clone-progress` events,
/// throttled so a fast transfer doesn't flood the event bus.
#[tauri::command(async)]
fn clone_project_repo(
    app: tauri::AppHandle,
    url: String,
    parent: String,
    name: String,
    request_id: String,
) -> Result<String, String> {
    let mut last = None::<std::time::Instant>;
    project_new::run_clone(&url, &parent, &name, &mut |line| {
        let due = last.is_none_or(|t| t.elapsed() >= std::time::Duration::from_millis(100));
        if due {
            last = Some(std::time::Instant::now());
            let _ = app.emit(
                "clone-progress",
                CloneProgress {
                    line,
                    request_id: request_id.clone(),
                },
            );
        }
    })
}

// ---- Format Document -----------------------------------------------------------

#[tauri::command(async)]
fn format_content(
    dir: String,
    path: String,
    content: String,
) -> Result<format::FormatResult, String> {
    format::format_content(&dir, &path, &content)
}

#[tauri::command(async)]
fn resolve_prettier_options(path: String) -> Option<format::PrettierConfig> {
    format::resolve_prettier_config(std::path::Path::new(&path))
}

// ---- Hot exit -------------------------------------------------------------------

#[tauri::command]
fn hotexit_save(
    window: tauri::Window,
    entries: Vec<hotexit::HotExitEntry>,
    state: State<hotexit::HotExitState>,
) -> Result<(), String> {
    state.save_for(window.label(), &entries)
}

#[tauri::command(async)]
fn hotexit_load() -> Vec<hotexit::HotExitEntry> {
    hotexit::load()
}

// ---- Worktree lifecycle ------------------------------------------------------

// Both shell out to git against a whole checkout -- `remove` deletes every file in it --
// so both run on the thread pool. See the note on `remove_session`.
#[tauri::command(async)]
fn worktree_is_dirty(worktree_path: String) -> bool {
    worktree::is_dirty(&worktree_path)
}

#[tauri::command(async)]
fn worktree_remove(repo_path: String, worktree_path: String, force: bool) -> Result<(), String> {
    worktree::remove(&repo_path, &worktree_path, force)
}

// ---- Read-only filesystem (Files tab + viewer) ------------------------------

#[tauri::command(async)]
fn list_dir(dir: String) -> Vec<fsops::DirEntry> {
    fsops::list_dir(&dir)
}

#[tauri::command(async)]
fn dir_exists(path: String) -> bool {
    fsops::dir_exists(&path)
}

#[tauri::command(async)]
fn read_file(path: String) -> fsops::FileContent {
    fsops::read_file(&path)
}

/// `expected` is the stat the editor read the buffer at; absent means the person chose to
/// write over whatever is there. Async: it fsyncs, and the main thread carries keystrokes.
#[tauri::command(async)]
fn write_file(
    path: String,
    content: String,
    expected: Option<fsops::ExpectedStat>,
) -> Result<fsops::FileStat, String> {
    fsops::write_file_checked(&path, &content, expected)
}

/// Tick or untick File → Auto Save. The operating system flips the tick by itself when
/// the item is clicked; the window then says what the setting really is.
#[tauri::command]
fn set_auto_save_menu(app: tauri::AppHandle, checked: bool) {
    if let Some(item) = app.try_state::<menu::AutoSaveItem<tauri::Wry>>() {
        let _ = item.0.set_checked(checked);
    }
}

/// Grey out View → Canvas, Task Board and Continuity View while their view is switched
/// off in Settings. The window calls this once it has read the three switches and on
/// every change; the menu is one per app, and the switches are per machine.
#[tauri::command]
fn set_view_menu(app: tauri::AppHandle, canvas: bool, board: bool, continuity: bool) {
    if let Some(items) = app.try_state::<menu::ViewPageItems<tauri::Wry>>() {
        let _ = items.canvas.set_enabled(canvas);
        let _ = items.board.set_enabled(board);
        let _ = items.continuity.set_enabled(continuity);
    }
}

#[tauri::command(async)]
fn stat_file(path: String) -> fsops::FileStat {
    fsops::stat_file(&path)
}

#[tauri::command]
fn create_file(path: String) -> Result<(), String> {
    fsops::create_file(&path)
}

#[tauri::command]
fn create_dir(path: String) -> Result<(), String> {
    fsops::create_dir(&path)
}

#[tauri::command]
fn rename_path(from: String, to: String) -> Result<(), String> {
    fsops::rename_path(&from, &to)
}

#[tauri::command]
fn delete_path(path: String) -> Result<(), String> {
    fsops::delete_path(&path)
}

#[tauri::command(async)]
fn read_file_base64(path: String) -> Result<fsops::FileBase64, String> {
    fsops::read_file_base64(&path)
}

/// Save an image exported from a viewer (a diagram or picture) to the path the user picked
/// in the save dialog.
#[tauri::command(async)]
fn write_file_base64(path: String, data: String) -> Result<fsops::FileStat, String> {
    fsops::write_file_base64(&path, &data)
}

#[tauri::command(async)]
fn resolve_terminal_path(base: String, token: String) -> Option<fsops::ResolvedPath> {
    fsops::resolve_terminal_path(&base, &token)
}

// ---- Quit guard ----------------------------------------------------------------

#[tauri::command]
fn set_dirty_count(window: tauri::Window, count: usize, dirty: State<DirtyGuard>) {
    dirty.0.insert(window.label().to_string(), count);
}

/// Actually quit, invoked by the frontend after the dirty-buffer confirm. Preserves
/// the PTY-cleanup-before-exit ordering of the direct quit path.
#[tauri::command]
fn quit_app(app: tauri::AppHandle, pty: State<Arc<PtyManager>>) {
    pty.kill_all();
    app.state::<Arc<jobs::Jobs>>().kill_all();
    app.state::<Arc<plugin_proc::PluginProcs>>().kill_all_now();
    plugin_service::stop_all_for_quit(&app);
    app.state::<Arc<lsp_host::LspHost>>().kill_all();
    app.state::<Arc<root_chat::RootChatState>>().kill_all();
    if let Some(m) = app.try_state::<Arc<memory::Memory>>() {
        m.checkpoint_all();
    }
    if let Some(m) = app.try_state::<Arc<memory::Memory>>() {
        m.checkpoint_all();
    }
    app.exit(0);
}

/// End every session cleanly before an update installer takes over. On Windows the
/// updater exits the app itself the moment `install()` runs (`std::process::exit`), so
/// neither `ExitRequested` nor `quit_app` ever fires and nothing tree-kills the agents. The
/// frontend calls this between `download()` and `install()`. Activity was persisted as it
/// happened, so the sessions that were working come back on the next launch.
#[tauri::command(async)]
fn prepare_for_update(app: tauri::AppHandle, pty: State<Arc<PtyManager>>) {
    // On Windows the installer exits the process without a RunEvent::Exit.
    diag::log_stats("before update");
    pty.kill_all();
    app.state::<Arc<jobs::Jobs>>().kill_all();
    app.state::<Arc<plugin_proc::PluginProcs>>().kill_all_now();
    plugin_service::stop_all_for_quit(&app);
    app.state::<Arc<lsp_host::LspHost>>().kill_all();
    app.state::<Arc<root_chat::RootChatState>>().kill_all();
    app.state::<Arc<machines::Machines>>().shut_down();
    app.state::<Arc<agents_host::AgentsHost>>().stop();
    plugin_app::clear_loading_marker();
}

/// A file that carries a per-session key: readable by the owner only where the OS allows.
fn write_owner_only(path: &std::path::Path, text: &str) -> std::io::Result<()> {
    std::fs::write(path, text)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

// ---- Notifications -----------------------------------------------------------

#[tauri::command]
fn notify_user(app: tauri::AppHandle, title: String, subtitle: Option<String>, body: String) {
    notify::send(&app, &title, subtitle.as_deref(), &body);
}

// `(async)` runs this blocking command on a worker thread instead of the main
// thread, so the login-shell PATH probe never freezes the webview.
#[tauri::command(async)]
fn detect_agents() -> Vec<crate::agent::AgentInfo> {
    crate::agent::detect_agents()
}

/// Write or remove an MCP server for a given agent by shelling out to that
/// agent's own `mcp add`/`mcp remove` CLI (user scope). Mirrors the
/// login-shell handling used by `detect_agents` and the PTY spawner,
/// including the `npm_config_prefix` scrub so nvm-managed binaries are found.
#[tauri::command(async)]
fn mcp_apply(
    agent: crate::agent::AgentId,
    action: String,
    server: crate::agent::McpServer,
) -> Result<(), String> {
    use crate::agent::UserPath;
    let adapter = crate::agent::adapter_for(agent);
    let cmd = match action.as_str() {
        "add" => adapter.mcp_add_command(&server),
        "remove" => adapter.mcp_remove_command(&server.name),
        _ => return Err(format!("unknown action {action}")),
    }
    .ok_or_else(|| {
        format!(
            "{} can't write MCP for transport {}",
            adapter.binary(),
            server.transport
        )
    })?;
    // Windows resolves the agent's `.cmd` shim through cmd.exe; other platforms go through
    // an interactive login shell for PATH parity with detect_agents / the PTY spawner.
    #[cfg(windows)]
    let out = {
        let shell = std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_string());
        std::process::Command::new(shell)
            .args(["/C", &cmd])
            .env_remove("npm_config_prefix")
            .user_path()
            .no_window()
            .output()
            .map_err(|e| format!("spawn {}: {e}", adapter.binary()))?
    };
    #[cfg(not(windows))]
    let out = {
        let shell = crate::pty::login_shell();
        let cmd = format!("{}{cmd}", crate::agent::posix_path_fallback());
        std::process::Command::new(shell)
            .args(["-i", "-l", "-c", &cmd])
            .env_remove("npm_config_prefix")
            .user_path()
            .no_window()
            .output()
            .map_err(|e| format!("spawn {}: {e}", adapter.binary()))?
    };
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Install an agent's CLI by running its official installer, on explicit user action. Mirrors
/// `mcp_apply`'s shell handling (scrub `npm_config_prefix`, `no_window`). Windows runs through
/// Windows PowerShell (present on every box) so one path serves both the npm installs AND the
/// vendor PowerShell one-liner (agy's `irm … | iex`); other platforms use an interactive login
/// shell for PATH parity with `detect_agents` / the PTY spawner. Returns the installer's combined
/// output; the caller then re-runs `detect_agents`. Install != ready: every agent still needs
/// sign-in on first launch inside its session.
#[tauri::command(async)]
fn install_agent(agent: crate::agent::AgentId) -> Result<String, String> {
    use crate::agent::UserPath;
    let adapter = crate::agent::adapter_for(agent);
    let cmd = adapter
        .install_command()
        .ok_or_else(|| format!("No known installer for {}.", adapter.binary()))?;
    #[cfg(windows)]
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &cmd])
        .env_remove("npm_config_prefix")
        .user_path()
        .no_window()
        .output()
        .map_err(|e| format!("spawn installer: {e}"))?;
    #[cfg(not(windows))]
    let out = {
        let shell = crate::pty::login_shell();
        let cmd = format!("{}{cmd}", crate::agent::posix_path_fallback());
        std::process::Command::new(&shell)
            .args(["-i", "-l", "-c", &cmd])
            .env_remove("npm_config_prefix")
            .user_path()
            .no_window()
            .output()
            .map_err(|e| format!("spawn installer: {e}"))?
    };
    let combined = crate::agent::strip_job_control_noise(&format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    ));
    if out.status.success() {
        Ok(combined.trim().to_string())
    } else if combined.trim().is_empty() {
        Err(format!("installer exited with {}", out.status))
    } else {
        Err(combined.trim().to_string())
    }
}

/// Open a directory in VS Code. Tries the `code` CLI first (cross-platform), then each
/// platform's own fallback: cmd.exe's PATHEXT on Windows, the bundle id / app name on macOS,
/// the snap and Flatpak installs on Linux.
#[tauri::command(async)]
fn open_in_vscode(dir: String) -> Result<(), String> {
    use std::process::Command;

    let ran = |mut cmd: Command| cmd.status().map(|s| s.success()).unwrap_or(false);

    if ran({
        let mut c = Command::new("code");
        c.arg(&dir).no_window();
        c
    }) {
        return Ok(());
    }

    #[cfg(windows)]
    {
        // `code` is a `.cmd` shim on Windows, which `Command::new("code")` above won't
        // resolve (std only tries `.exe`); go through cmd.exe so PATHEXT applies.
        let shell = std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_string());
        if ran({
            let mut c = Command::new(shell);
            c.args(["/C", "code", &dir]).no_window();
            c
        }) {
            return Ok(());
        }
    }

    #[cfg(target_os = "macos")]
    {
        for args in [
            vec!["-b", "com.microsoft.VSCode", dir.as_str()],
            vec!["-a", "Visual Studio Code", dir.as_str()],
        ] {
            if ran({
                let mut c = Command::new("open");
                c.args(args);
                c
            }) {
                return Ok(());
            }
        }
    }

    // Linux: the .deb/.rpm put `code` in /usr/bin, which the PATH check above finds. A snap
    // lives in /snap/bin, absent from PATH in some GUI sessions, and a Flatpak has no `code`
    // on PATH at all -- it is launched through `flatpak run`.
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if ran({
            let mut c = Command::new("/snap/bin/code");
            c.arg(&dir).no_window();
            c
        }) {
            return Ok(());
        }
        if ran({
            let mut c = Command::new("flatpak");
            c.args(["run", "com.visualstudio.code", &dir]).no_window();
            c
        }) {
            return Ok(());
        }
    }

    #[cfg(target_os = "macos")]
    let hint = "Install the `code` command (VS Code → Cmd+Shift+P → \"Shell Command: Install \
                'code' command in PATH\") or make sure VS Code is installed.";
    #[cfg(not(target_os = "macos"))]
    let hint = "Make sure VS Code is installed and its `code` command is on your PATH.";
    Err(format!("Couldn't launch VS Code. {hint}"))
}

/// Open an http(s) URL in the user's default browser. Mirrors `open_in_vscode`'s
/// shell-out approach (no `tauri-plugin-opener`/`shell` dependency): Windows via cmd's
/// `start`, macOS via `open`, Linux via `xdg-open`. Only http(s) URLs are ever passed
/// to the shell.
#[tauri::command(async)]
fn open_external(url: String) -> Result<(), String> {
    use std::process::Command;

    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("refusing to open a non-http(s) url".into());
    }

    #[cfg(windows)]
    let res = {
        // Use rundll32's URL handler rather than `cmd /C start`: cmd would re-parse query
        // metacharacters (& | ^ < >) in the URL, truncating it and possibly running part
        // of it as a command. rundll32 takes the URL as a single argument, no re-parse.
        Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &url])
            .no_window()
            .status()
    };
    #[cfg(target_os = "macos")]
    let res = Command::new("open").arg(&url).status();
    #[cfg(all(unix, not(target_os = "macos")))]
    let res = Command::new("xdg-open").arg(&url).status();

    match res {
        Ok(s) if s.success() => Ok(()),
        Ok(s) => Err(format!("opener exited with {s}")),
        Err(e) => Err(format!("failed to launch opener: {e}")),
    }
}

/// Reveal a file or directory in the OS file manager, selecting it where the
/// platform supports selection (Finder `open -R`, Explorer `/select,`). Same
/// shell-out doctrine as `open_external`: args passed positionally, never through
/// a shell.
#[tauri::command(async)]
fn reveal_path(path: String) -> Result<(), String> {
    use std::process::Command;

    if !Path::new(&path).exists() {
        return Err("path does not exist".into());
    }

    #[cfg(target_os = "macos")]
    {
        match Command::new("open")
            .args(["-R", &path])
            .no_window()
            .status()
        {
            Ok(s) if s.success() => Ok(()),
            Ok(s) => Err(format!("opener exited with {s}")),
            Err(e) => Err(format!("failed to launch opener: {e}")),
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // raw_arg, not arg: std would quote the WHOLE "/select,…" token when the path
        // contains a space, and Explorer's nonstandard comma-splitting parser then
        // fails to select (or opens Documents). Quote only the path; Windows file
        // names cannot contain '"'. explorer.exe exits nonzero even on success, so
        // only launch failures are reported.
        let mut c = Command::new("explorer.exe");
        c.raw_arg(format!("/select,\"{path}\""));
        c.no_window()
            .status()
            .map(|_| ())
            .map_err(|e| format!("failed to launch explorer: {e}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // xdg-open has no selection concept; open the containing directory.
        let parent = Path::new(&path)
            .parent()
            .unwrap_or_else(|| Path::new("/"))
            .to_path_buf();
        match Command::new("xdg-open").arg(parent).no_window().status() {
            Ok(s) if s.success() => Ok(()),
            Ok(s) => Err(format!("opener exited with {s}")),
            Err(e) => Err(format!("failed to launch opener: {e}")),
        }
    }
}

/// The text-extraction child (`memory_text::extract_in_child`): this binary run with
/// `--extract-text`, before anything of the app starts.
pub fn extract_text_entry() -> Option<i32> {
    memory_text::child_entry()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// The helper and client modes of this binary (`sudo_helper.rs`). Checked by `main` before
/// any GUI starts: `Some(exit code)` when this process is one of them.
pub fn sudo_entry() -> Option<i32> {
    #[cfg(target_os = "linux")]
    {
        let args: Vec<String> = std::env::args().skip(1).collect();
        match args.first().map(String::as_str) {
            Some(sudo_helper::HELPER_FLAG) => return Some(sudo_helper::helper_main(&args[1..])),
            Some(sudo_helper::CLIENT_FLAG) => return Some(sudo_helper::client_main(&args[1..])),
            _ => {}
        }
    }
    None
}

/// "sudo for sessions" for the Settings row and the cards. `supported` is false off Linux.
#[tauri::command]
fn sudo_status(app: tauri::AppHandle) -> serde_json::Value {
    #[cfg(target_os = "linux")]
    if let Some(relay) = app.try_state::<Arc<sudo_relay::SudoRelay>>() {
        let s = relay.status();
        return serde_json::json!({ "supported": true, "unlocked": s.unlocked, "projectIds": s.project_ids });
    }
    let _ = app;
    serde_json::json!({ "supported": false, "unlocked": false, "projectIds": [] })
}

/// Requests waiting for a card, for a window that opens after they were raised.
#[tauri::command]
fn sudo_pending(app: tauri::AppHandle) -> Vec<serde_json::Value> {
    #[cfg(target_os = "linux")]
    if let Some(relay) = app.try_state::<Arc<sudo_relay::SudoRelay>>() {
        return relay
            .pending()
            .into_iter()
            .filter_map(|v| serde_json::to_value(v).ok())
            .collect();
    }
    let _ = app;
    Vec::new()
}

/// A desktop card's answer. Async: an unlock waits for sudo to check the password.
#[tauri::command(async)]
fn sudo_answer(
    app: tauri::AppHandle,
    id: String,
    allow: bool,
    password: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if let Some(relay) = app.try_state::<Arc<sudo_relay::SudoRelay>>() {
        return relay.answer(&id, allow, password, asks::By::Desktop);
    }
    let _ = (app, id, allow, password);
    Err("sudo for sessions is not available here.".into())
}

/// Lock now: the helper stops taking commands and exits once running ones end.
#[tauri::command]
fn sudo_lock(app: tauri::AppHandle) {
    #[cfg(target_os = "linux")]
    if let Some(relay) = app.try_state::<Arc<sudo_relay::SudoRelay>>() {
        relay.lock();
        let _ = tauri::Emitter::emit(&app, "sudo-changed", ());
    }
    let _ = app;
}

pub fn run() {
    // Local log file + panic hook first, so a failure anywhere below is on disk.
    diag::init();
    #[cfg(target_os = "macos")]
    open_files::raise();
    // One Conduit per data dir. A second launch (an installer's "launch now" racing the
    // user's own click) otherwise ran a full, windowless second app -- its own hook
    // server, bridge and MCP ports -- reading and writing the SAME state.json. The
    // plugin must be registered FIRST so the second process exits before any other
    // plugin's setup runs. Its lock is keyed on the bundle identifier alone (mutex /
    // socket / D-Bus name), with no override on Windows or macOS, so a dev build
    // isolated by CONDUIT_DATA_DIR_NAME would be swallowed by the installed app; it is
    // therefore skipped whenever that override is set (dev builds and the e2e harness).
    let builder = tauri::Builder::default();
    let builder = if std::env::var_os("CONDUIT_DATA_DIR_NAME").is_none() {
        builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let window = app
                .get_webview_window("main")
                .or_else(|| app.webview_windows().into_values().next());
            if let Some(w) = window {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
    } else {
        builder
    };
    let builder = builder
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_clipboard_manager::init());

    // The GUI end-to-end harness, and ONLY there. The gate is the feature rather than
    // `debug_assertions` (which is what the vendor's guide uses) because the harness
    // launches a BUNDLED app and bundling goes through a release profile — under
    // debug_assertions the plugin would be missing from the very binary under test.
    #[cfg(feature = "wdio")]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());

    // One device registry, shared by the settings commands and the bridge's auth.
    let mobile_devices = Arc::new(mobile_devices::MobileDevices::load(
        store::data_dir().join("mobile-devices.json"),
    ));

    let bridge_controller = Arc::new(bridge::BridgeController::new(mobile_devices.clone()));
    // Before the listener is up, so a helper never finds the port without the token.
    bridge_controller.publish_local_token(&store::data_dir());

    // sudo for sessions (Linux): the shim goes first on every session's PATH.
    #[cfg(target_os = "linux")]
    let sudo_relay = {
        let relay = Arc::new(sudo_relay::SudoRelay::new(&store::data_dir()));
        if let Some(bin) = relay.install_shim(&store::data_dir()) {
            sudo_relay::set_shim_dir(bin);
        }
        relay
    };
    #[cfg(target_os = "linux")]
    let builder = builder.manage(sudo_relay);

    builder
        .manage(Arc::new(PtyManager::new()))
        .manage(phone_world::WindowListens::default())
        .manage(Arc::new(agents_host::AgentsHost::new()))
        .manage(crate::ide_host::IdeHost::new())
        .manage(Arc::new(Store::new()))
        .manage(bridge_controller)
        .manage(mobile_devices)
        .manage(Arc::new(pairing::Pairing::default()))
        .manage(Arc::new(HookState::default()))
        .manage(Arc::new(crate::fleet::FleetState::default()))
        .manage(Arc::new(crate::jobs::Jobs::default()))
        .manage(Arc::new(plugin_proc::PluginProcs::new()))
        .manage(Arc::new(plugin_mcp::Tools::new()))
        .manage(Arc::new(crate::lsp_host::LspHost::default()))
        .manage(Arc::new(
            machines::Machines::load(&crate::store::data_dir()),
        ))
        .manage(Arc::new(crate::board::BoardState::default()))
        .manage(Arc::new(TaskBoard::default()))
        .manage(Arc::new(claude_usage::ClaudeAuth::default()))
        .manage(Arc::new(agy_usage::AgyUsageState::default()))
        .manage(Arc::new(agy_usage::AgyContextState::default()))
        .manage(Arc::new(agy_usage::AgyResumeState::default()))
        .manage(Arc::new(root_chat::RootChatState::default()))
        .manage(Arc::new(hookbus::HookBus::default()))
        .manage(Arc::new(broker::Broker::default()))
        .manage(Arc::new(vault_watch::VaultState::new(
            store::data_dir().join("docs.json"),
        )))
        .manage(Arc::new(docs_journal::Journal::in_data_dir(
            &store::data_dir(),
        )))
        .manage(memory::install(Arc::new(memory::Memory::new(
            store::data_dir(),
        ))))
        .manage(Arc::new(asks::Asks::default()))
        .manage(Arc::new(asks::AskGate::default()))
        .manage(Arc::new(proposals::Proposals::default()))
        .manage(Arc::new(phone_inbox::Inbox::load(
            store::data_dir().join("phone-inbox.json"),
        )))
        .manage(Arc::new(window_registry::WindowRegistry::default()))
        .manage(Arc::new(window_registry::PendingOpens::default()))
        .manage(Arc::new(window_registry::WindowModeFlag::default()))
        .manage(DirtyGuard::default())
        .manage(hotexit::HotExitState::default())
        .on_window_event(|window, event| {
            let app = window.app_handle();
            let label = window.label().to_string();
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    if app.webview_windows().len() > 1 {
                        // Not the last window: closing detaches, never quits. Only this
                        // window's OWN dirty buffers gate it -- a dirty main window must
                        // never block a profile window from closing, or vice versa;
                        // running agents in EITHER window keep running regardless.
                        if app.state::<DirtyGuard>().for_label(&label) > 0 {
                            api.prevent_close();
                            let _ = app.emit_to(&label, "menu", "close-window");
                        }
                    } else {
                        // Last window = the app quit path, exactly as before (summed
                        // dirty across every window, since they're all going away
                        // together) plus any actively running agent. Clean+idle closes
                        // instantly; the frontend decides the exact prompt from "quit".
                        let dirty = app.state::<DirtyGuard>().total();
                        let running = live_running_agent(app);
                        if dirty > 0 || running {
                            api.prevent_close();
                            let _ = app.emit_to(&label, "menu", "quit");
                        }
                    }
                }
                tauri::WindowEvent::Destroyed => {
                    // The one place a registry entry is reaped and a profile's sessions
                    // are detached from this window's PTYs -- runs for EVERY window,
                    // main included, since Task 3's `claim` logic depends on a dead
                    // window's profile becoming reopenable. Read `profile_of` BEFORE
                    // `remove`: once removed it would answer "unknown label" and the
                    // detach loop below would silently detach nothing.
                    let reg = app.state::<Arc<window_registry::WindowRegistry>>();
                    if let Some(profile) = reg.profile_of(&label) {
                        let store = app.state::<Arc<Store>>();
                        let pty = app.state::<Arc<PtyManager>>();
                        // `sessions_for_profile` returns an owned Vec after its internal
                        // lock is dropped, so nothing here holds the registry or store
                        // lock across `detach` -- which itself locks per-session state
                        // its reader thread also touches.
                        for sid in store.sessions_for_profile(&profile) {
                            pty.detach(&sid);
                        }
                    }
                    reg.remove(&label);
                    app.state::<DirtyGuard>().0.remove(&label);
                    // The main window serves plugin tools: once it is gone, what it
                    // registered is stale and every waiting call fails at once.
                    if label == "main" {
                        app.state::<phone_world::WindowListens>().set(false);
                        app.state::<Arc<plugin_mcp::Tools>>().clear_all();
                    }
                    // The programs this window's plugins started die with it. Off this
                    // thread: on Windows a kill runs `taskkill` and waits for it.
                    let procs = app.state::<Arc<plugin_proc::PluginProcs>>().inner().clone();
                    std::thread::spawn(move || procs.kill_window(&label));
                }
                _ => {}
            }
        })
        .setup(|app| {
            {
                // A language server's news (diagnostics, "it stopped") goes to every window.
                let handle = app.handle().clone();
                app.state::<Arc<lsp_host::LspHost>>()
                    .set_sink(Arc::new(move |name, payload| {
                        let _ = handle.emit(name, payload);
                    }));
            }
            let fleet = app.state::<Arc<crate::fleet::FleetState>>().inner().clone();
            let board = app.state::<Arc<crate::board::BoardState>>().inner().clone();
            let hook_state = app.state::<Arc<HookState>>().inner().clone();
            let bus = app.state::<Arc<hookbus::HookBus>>().inner().clone();
            let broker = app.state::<Arc<broker::Broker>>().inner().clone();
            let pty = app.state::<Arc<PtyManager>>().inner().clone();
            let store = app.state::<Arc<Store>>().inner().clone();
            let tasks = app.state::<Arc<TaskBoard>>().inner().clone();
            // Request bodies a crash left in `<dataDir>/plugin-tmp/`.
            plugin_net::sweep_tmp();
            // Install/update folders a crash left in `<dataDir>/plugins/`.
            plugin_git::sweep(&plugins::plugins_dir());
            // App plugins' background programs: started now that the store has loaded (none
            // in a no-plugins launch), then re-checked every `RECHECK_SECS`.
            plugin_service::start(app.handle());
            vault_watch::start(
                app.handle().clone(),
                app.state::<Arc<vault_watch::VaultState>>().inner().clone(),
            );

            // Windows: never let a child inherit Conduit's own working directory. For the
            // installed app that is `C:\Program Files\Conduit`, and after an MSI update it can
            // be System32; any spawn that forgets `current_dir` would otherwise start an agent
            // there and it would treat that folder as its project. The data dir is ours.
            // Also write the hook relays before the first session installs hooks that call them.
            #[cfg(windows)]
            {
                let _ = std::env::set_current_dir(crate::store::data_dir());
                crate::hooks::write_hook_relays();
            }

            // Wire the store-saved broadcast. Fires after every persisted store write.
            let gen = Arc::new(std::sync::atomic::AtomicU64::new(0));
            let handle = app.handle().clone();
            store.set_on_save(Box::new(move || {
                let _ = handle.emit(
                    "store-saved",
                    gen.fetch_add(1, std::sync::atomic::Ordering::SeqCst),
                );
            }));
            let agy_usage = app
                .state::<Arc<crate::agy_usage::AgyUsageState>>()
                .inner()
                .clone();
            let agy_context = app
                .state::<Arc<crate::agy_usage::AgyContextState>>()
                .inner()
                .clone();
            let agy_resume = app
                .state::<Arc<crate::agy_usage::AgyResumeState>>()
                .inner()
                .clone();
            let reg = app
                .state::<Arc<window_registry::WindowRegistry>>()
                .inner()
                .clone();
            reg.register("main", store.active_profile());
            let pending_opens = app
                .state::<Arc<window_registry::PendingOpens>>()
                .inner()
                .clone();
            let window_mode = app
                .state::<Arc<window_registry::WindowModeFlag>>()
                .inner()
                .clone();
            let asks_state = app.state::<Arc<asks::Asks>>().inner().clone();
            let ask_gate = app.state::<Arc<asks::AskGate>>().inner().clone();
            // agy prompts as permission cards (agy fires no permission hook).
            agy_prompts::start(app.handle().clone());
            // Dialogs read off the screen, for agents whose hooks cannot report them.
            #[cfg(not(windows))]
            screen_watch::start(app.handle().clone());
            {
                // The Jobs panel refetches on this; a job starting or ending is the only
                // thing that changes its list.
                let app_for_jobs = app.handle().clone();
                app.state::<Arc<jobs::Jobs>>().set_notifier(move || {
                    let _ = app_for_jobs.emit("jobs-changed", ());
                });
            }
            hooks::start(
                app.handle().clone(),
                hook_state,
                bus,
                broker,
                fleet.clone(),
                store.clone(),
                pty.clone(),
                board.clone(),
                agy_usage,
                agy_context,
                agy_resume,
                reg,
                pending_opens,
                window_mode,
                asks_state,
                ask_gate,
            );
            {
                let bridge = app.state::<Arc<bridge::BridgeController>>().inner().clone();
                // Before `start`: the last phone leaving must be able to hand off asks.
                bridge.wire_asks(
                    app.state::<Arc<asks::Asks>>().inner().clone(),
                    app.state::<Arc<asks::AskGate>>().inner().clone(),
                );
                bridge.wire_permissions(app.state::<Arc<broker::Broker>>().inner().clone());
                // Before `start`: a phone's first frame may be a message.
                app.manage(phone_delivery::start(
                    app.state::<Arc<phone_inbox::Inbox>>().inner().clone(),
                    Arc::new(phone_world::AppWorld::new(app.handle().clone())),
                    app.state::<Arc<fleet::FleetState>>().inner().clone(),
                ));
                bridge.start(app.handle().clone());
            }
            continuity_watch::start(app.handle().clone());
            // No root-chat turn is running yet: any per-turn MCP config on disk is a
            // crash leftover holding user MCP tokens.
            std::thread::spawn(root_chat::remove_all_mcp_configs);
            // Rooms made before Conduit kept its own copy of a conversation get one now,
            // while Claude still has the transcript (it deletes them after 30 days).
            {
                let store = app.state::<Arc<Store>>().inner().clone();
                std::thread::spawn(move || root_chat::backfill_room_transcripts(&store));
            }

            // IDE announce: hand the host to the PTY manager (teardown needs it) and
            // sweep OUR stale lock files — every lock dir Conduit could have written
            // (ambient + each registered account), a Conduit-named lock whose port no
            // longer answers. Off the main thread; each probe is a 300 ms TCP connect.
            {
                let ide = app.state::<Arc<crate::ide_host::IdeHost>>().inner().clone();
                // Checker results reach the editor as squiggles. Broadcast: every window
                // may have the file open.
                let diag_app = app.handle().clone();
                ide.diagnostics().set_sink(Arc::new(move |dir, files| {
                    let _ = diag_app.emit(
                        "ide-diagnostics",
                        serde_json::json!({"dir": dir, "files": files}),
                    );
                }));
                pty.set_ide_host(ide);
                let mut lock_dirs: Vec<std::path::PathBuf> = Vec::new();
                let ambient_cfg = std::env::var("CLAUDE_CONFIG_DIR")
                    .ok()
                    .filter(|s| !s.is_empty());
                if let Some(home) = dirs::home_dir() {
                    lock_dirs.push(crate::ide_host::lock_dir(ambient_cfg.as_deref(), &home));
                    for account in store.list_accounts() {
                        lock_dirs.push(crate::ide_host::lock_dir(Some(&account.config_dir), &home));
                    }
                }
                std::thread::spawn(move || {
                    let probe = |port: u16| {
                        std::net::TcpStream::connect_timeout(
                            &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
                            std::time::Duration::from_millis(300),
                        )
                        .is_ok()
                    };
                    for dir in lock_dirs {
                        crate::ide_host::sweep_lock_dir(&dir, &probe);
                    }
                });
            }

            // Sweep tmux sessions whose Conduit session no longer exists. Persistence
            // means a tmux session outlives the app, so one whose owner was deleted while
            // the app was closed would otherwise hold its agent (and whatever it spawned)
            // running forever with nothing able to reattach. Off the main thread: the
            // probe shells out, and boot should not wait on it.
            #[cfg(not(windows))]
            {
                let store_for_sweep = store.clone();
                let pty_for_sweep = pty.clone();
                std::thread::spawn(move || {
                    let Some(tmux) = pty_for_sweep.tmux_path() else {
                        return;
                    };
                    let live: Vec<String> = store_for_sweep
                        .list()
                        .into_iter()
                        .flat_map(|p| p.sessions)
                        .flat_map(|s| [format!("{}::term", s.id), s.id])
                        .collect();
                    crate::tmux::sweep_orphans(tmux, &live);

                    // Session budget. The orphan sweep above only removes sessions whose
                    // Conduit session was deleted; this retires ones that still exist but
                    // have been abandoned long enough to be costing the host memory it
                    // needs. Nothing is reaped on a healthy machine -- see session_budget.
                    let cfg = crate::session_budget::Config::from_env();
                    loop {
                        let now = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_secs() as i64)
                            .unwrap_or(0);
                        let reaped = crate::session_budget::sweep(tmux, &cfg, now);
                        // Logged unconditionally. A reap is rare, silent, and indistinguishable
                        // after the fact from a session that lost its tmux server -- so with no
                        // record there is nothing to tell "the budget acted" from "the budget
                        // never ran", which is exactly the question a host hoarding agents
                        // raises. One line per reap is not noise at this rate.
                        if !reaped.is_empty() {
                            crate::diag::info(
                                "reap",
                                format!(
                                    "retired {} idle tmux session(s): {}",
                                    reaped.len(),
                                    reaped.join(" ")
                                ),
                            );
                        }
                        std::thread::sleep(std::time::Duration::from_secs(cfg.interval_sec));
                    }
                });
            }

            // Cold-restore scrollback: keep each terminal's recent output on disk so a
            // launch after a REBOOT (no tmux left to reattach to) doesn't come back empty.
            // Also sweeps snapshots belonging to sessions that no longer exist.
            {
                let store_for_sb = store.clone();
                let pty_for_sb = pty.clone();
                std::thread::spawn(move || {
                    let live: Vec<String> = store_for_sb
                        .list()
                        .into_iter()
                        .flat_map(|p| p.sessions)
                        .flat_map(|s| [format!("{}::term", s.id), s.id])
                        .collect();
                    crate::scrollback::sweep(&live);
                    crate::session_files::sweep(&live);
                    crate::session_files::remove_env_files_in(&crate::store::data_dir());
                    loop {
                        std::thread::sleep(std::time::Duration::from_secs(20));
                        pty_for_sb.save_scrollback();
                    }
                });
            }

            // Stale-working watchdog. A session leaves `running` only when something says
            // so, and several exits say nothing at all -- Esc during a tool call (Claude
            // aborts the tool and never runs `Stop`), a killed CLI, a slept machine. The
            // sweep is the single decider (see `status_rules`); the broadcast is what keeps
            // the frontend's own `live` map from disagreeing with `fleet_list`.
            {
                let fleet_for_sweep = fleet.clone();
                let app_for_sweep = app.handle().clone();
                let store_for_stale = store.clone();
                let pty_for_sweep = app.state::<Arc<PtyManager>>().inner().clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_secs(60));
                    let swept = fleet_for_sweep.sweep_stale_working();
                    // A session that just stopped reading as `running` may be a Conductor
                    // with worker news held for the end of its turn. `kick` is a no-op for
                    // anything with nothing queued.
                    for id in &swept {
                        crate::fleet_news::kick(
                            pty_for_sweep.clone(),
                            fleet_for_sweep.clone(),
                            id.clone(),
                        );
                    }
                    // A stale "running" must not survive into state.json either, or the next
                    // launch would resume a session nothing was happening in.
                    for id in &swept {
                        store_for_stale.set_session_agent_state(id, Some("idle"));
                    }
                    if !swept.is_empty() {
                        let _ = app_for_sweep.emit("session-stale", swept);
                    }
                });
            }

            {
                let machines = app.state::<Arc<machines::Machines>>().inner().clone();
                let app_for_machines = app.handle().clone();
                machines.set_on_change(Box::new(move || {
                    let _ = app_for_machines.emit("machines-changed", ());
                }));
                machines_mcp::start(store.clone(), machines);
            }

            // Hired agents' memory joins the ledger once (memory addendum 2.3).
            if let Some(memory) = memory::installed() {
                std::thread::spawn(move || memory.import_hired_agents_once());
            }
            // Documents a person drops in a vault become records (memory stage 6).
            if let Some(memory) = memory::installed() {
                let s = store.clone();
                memory_ingest::start_loop(memory, move || {
                    let projects = s.list();
                    let mut scopes = vec![memory_scope::Scope::Global];
                    scopes.extend(
                        s.list_profiles()
                            .into_iter()
                            .map(|p| memory_scope::Scope::Profile(p.id)),
                    );
                    scopes.extend(
                        projects
                            .iter()
                            .map(|p| memory_scope::Scope::Project(p.id.clone())),
                    );
                    let private = projects
                        .iter()
                        .flat_map(|p| p.sessions.iter())
                        .filter(|x| store::is_private(x))
                        .filter_map(|x| x.worktree_path.clone().map(std::path::PathBuf::from))
                        .collect();
                    (scopes, private)
                });
            }
            // Memory's pages name sessions and projects; the names come from the store.
            if let Some(memory) = memory::installed() {
                let (s1, s2) = (store.clone(), store.clone());
                memory.set_namer(memory::Namer {
                    // A session that is private now has no name on any page (spec 6.7).
                    session: Arc::new(move |id: &str| {
                        s1.list().iter().find_map(|p| {
                            p.sessions
                                .iter()
                                .find(|s| s.id == id && !(s.silo || s.local_only))
                                .map(|s| s.name.clone())
                        })
                    }),
                    project: Arc::new(move |id: &str| {
                        s2.list()
                            .iter()
                            .find(|p| p.id == id)
                            .map(|p| p.name.clone())
                    }),
                });
            }

            // Docs: agents the user let in reach the vault through its own server.
            {
                let app_for_docs = app.handle().clone();
                docs_mcp::start(docs_mcp::Ctx {
                    store: store.clone(),
                    vault: app.state::<Arc<vault_watch::VaultState>>().inner().clone(),
                    journal: app.state::<Arc<docs_journal::Journal>>().inner().clone(),
                    memory: Some(app.state::<Arc<memory::Memory>>().inner().clone()),
                    limiter: Arc::new(docs_mcp::Limiter::default()),
                    emit: Arc::new(move |name, payload| {
                        let _ = app_for_docs.emit(name, payload);
                    }),
                });
            }
            {
                // App control: every real session can operate Conduit itself.
                let app_for_control = app.handle().clone();
                app_mcp::start(app_mcp::Ctx::new(
                    store.clone(),
                    app.state::<Arc<PtyManager>>().inner().clone(),
                    app.state::<Arc<crate::fleet::FleetState>>().inner().clone(),
                    Arc::new(move |name, payload| {
                        let _ = app_for_control.emit(name, payload);
                    }),
                ));
            }

            {
                // Plugin tools: agents call tools approved plugins register, answered by
                // the MAIN window. Which plugins may run reads their bundles from disk, so
                // it comes from the memo `pty_spawn` shares (`contributors_cached`).
                let app_for_tools = app.handle().clone();
                let store_for_allowed = store.clone();
                let store_for_callers = store.clone();
                plugin_mcp::start(plugin_mcp::Ctx {
                    tools: app.state::<Arc<plugin_mcp::Tools>>().inner().clone(),
                    allowed: Arc::new(move || {
                        plugin_agent::contributors_cached(&store_for_allowed)
                            .into_iter()
                            .map(|c| c.id)
                            .collect()
                    }),
                    is_caller: Arc::new(move |session| {
                        app_control::caller_for(&store_for_callers.list(), session).is_some()
                    }),
                    emit: Arc::new(move |payload| {
                        app_for_tools.get_webview_window("main").is_some()
                            && app_for_tools
                                .emit_to("main", plugin_mcp::EVENT, payload)
                                .is_ok()
                    }),
                    call_timeout: std::time::Duration::from_secs(plugin_mcp::CALL_SECS),
                });
            }

            let proposals = app.state::<Arc<proposals::Proposals>>().inner().clone();
            root_mcp::start(
                app.handle().clone(),
                store.clone(),
                pty.clone(),
                fleet.clone(),
                proposals,
            );

            fleet_mcp::start(app.handle().clone(), store, pty, fleet, board, tasks);

            // Native menu bar. Custom items forward to the frontend as a single "menu"
            // event (payload = item id); Quit kills PTYs before exiting (see menu.rs).
            let menu = menu::build(app.handle())?;
            app.set_menu(menu)?;
            app.on_menu_event(|app, event| menu::on_event(app, event.id().as_ref()));

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            cli_shim_status,
            install_cli_shim,
            remove_cli_shim,
            pty_spawn,
            pty_write,
            pty_resize,
            pty_kill,
            pty_detach,
            pty_kill_shells,
            worktree_root,
            stop_session,
            session_start_reasons,
            phone_delivered,
            session_allow_cloud,
            start_session,
            set_session_keep_running,
            toggle_session_auto_approve,
            stop_idle_sessions,
            ide_diff_verdict,
            ide_editor_context,
            ide_selection,
            ide_set_diagnostics_prefs,
            ide_diagnostics_snapshot,
            ide_file_saved,
            ide_at_mention,
            turn_review::turn_changes,
            pty_is_running,
            pty_kept_alive,
            tmux_available,
            setup_facts,
            browser_fact,
            browser_lib_install,
            browser_lib_remove,
            session_context,
            session_subagents,
            search_transcripts,
            claude_conversation_drift,
            adopt_claude_conversation,
            set_session_persistence,
            set_keep_agents_in_project,
            set_shell_short_prompt,
            remove_stray_nul_files,
            busy_sessions,
            phone_viewing,
            phone_deliver_ready,
            jobs_list,
            job_output,
            job_kill,
            any_agent_running,
            load_projects,
            add_project,
            remove_project,
            list_root_chats,
            add_root_chat,
            rename_root_chat,
            set_root_chat_settings,
            set_root_chat_scope,
            root_chat_options_list,
            remove_root_chat,
            list_pending_decisions,
            approve_root_proposal,
            deny_root_proposal,
            list_profiles,
            add_profile,
            remove_profile,
            rename_profile,
            get_active_profile,
            set_active_profile,
            window_profile,
            set_profile_window_mode,
            open_profile_window,
            take_pending_opens,
            close_window,
            set_project_color,
            agents_endpoint,
            lead_endpoint,
            agents_stop,
            list_products,
            add_product,
            rename_product,
            set_product_color,
            remove_product,
            set_project_product,
            move_projects_block,
            root_chat::root_chat_send,
            root_chat::root_chat_stop,
            root_chat::root_chat_history,
            root_chat::root_chat_running,
            list_board,
            set_board_enabled,
            board_add_card,
            board_move_card,
            board_edit_card,
            board_delete_card,
            board_set_columns,
            board_release_card,
            board_start_workflow,
            board_resolve_gate,
            list_continuity,
            continuity_feed,
            continuity_graph,
            continuity_tables,
            ask_answer,
            ask_handoff,
            ask_pending,
            set_ask_gate,
            permission_pending,
            permission_respond,
            add_session,
            detect_agents,
            rename_session,
            rename_project,
            reorder_project,
            reorder_session,
            conductor_confirm_response,
            fleet_limits,
            fleet_board,
            set_project_layout,
            list_accounts,
            accounts_missing,
            get_default_accounts,
            discover_accounts,
            add_account,
            remove_account,
            set_default_account,
            set_project_default_account,
            set_account_agents,
            set_session_account,
            set_session_model,
            set_session_effort,
            switch_session_model,
            get_trust_settings,
            set_trust_settings,
            set_session_trust,
            move_session_to_project,
            scan_sensitivity,
            get_opencode_settings,
            set_opencode_settings,
            set_opencode_key,
            clear_opencode_key,
            opencode_key_set,
            get_provider_settings,
            get_all_provider_settings,
            set_provider_settings,
            set_provider_key,
            clear_provider_key,
            provider_keys_set,
            endpoint_pool,
            all_endpoint_pools,
            set_endpoint_pool,
            set_endpoint_key,
            clear_endpoint_key,
            openrouter_usage::openrouter_usage,
            agent_profile::agent_profile,
            agent_profile::write_agent_memory,
            agent_profile::write_agent_skill,
            local_llm::detect_local_providers,
            local_llm::list_local_models,
            local_llm::probe_tool_call,
            remove_session,
            suggest_session_name,
            git_branch,
            git_changes,
            git_commits,
            git_graph,
            git_show_head,
            git_diff_hunks,
            git_blame_line,
            lsp_open,
            lsp_change,
            lsp_close,
            lsp_request,
            git_discard_file,
            create_project_dir,
            clone_project_repo,
            list_project_files,
            text_search,
            text_replace_in_files,
            text_replace_in_text,
            format_content,
            resolve_prettier_options,
            hotexit_save,
            hotexit_load,
            worktree_is_dirty,
            worktree_remove,
            list_dir,
            dir_exists,
            read_file,
            write_file,
            set_auto_save_menu,
            set_view_menu,
            stat_file,
            create_file,
            create_dir,
            rename_path,
            delete_path,
            read_file_base64,
            write_file_base64,
            set_dirty_count,
            quit_app,
            prepare_for_update,
            resolve_terminal_path,
            memory::memory_changes,
            memory::memory_change_texts,
            memory::memory_change_keep,
            memory::memory_change_undo,
            memory::memory_usage,
            memory::memory_proposals,
            memory::memory_recent,
            memory::memory_vaults,
            memory::vault_show_scope,
            memory::memory_retract,
            memory::memory_settings,
            memory::memory_set_scope,
            memory::memory_reader_model,
            memory::memory_set_reader_model,
            memory::memory_private_sessions,
            memory::memory_private_records,
            memory::memory_promote_private,
            memory::memory_render,
            memory::memory_record_person,
            memory::memory_proposal_texts,
            memory::memory_proposal_accept,
            memory::memory_search_person,
            memory::memory_purge,
            memory::memory_proposal_reject,
            vault_commands::vault_status,
            vault_commands::vault_open_in_system_app,
            vault_commands::vault_create_note_with,
            vault_commands::vault_registered,
            vault_commands::vault_attach,
            vault_commands::vault_create,
            vault_commands::vault_index,
            vault_commands::vault_settings,
            vault_commands::vault_set_visible,
            vault_commands::vault_agent_access,
            vault_commands::vault_set_agent_access,
            vault_commands::vault_agent_log,
            vault_commands::vault_agent_restore,
            vault_commands::vault_refresh,
            vault_commands::vault_read,
            vault_commands::vault_create_note,
            vault_commands::vault_create_folder,
            vault_commands::vault_rename,
            vault_commands::vault_trash,
            vault_commands::vault_search,
            vault_commands::vault_asset,
            vault_commands::vault_download,
            vault_commands::vault_absolute_path,
            vault_commands::vault_write,
            vault_commands::vault_create_named,
            vault_commands::vault_save_attachment,
            vault_commands::vault_open_in_obsidian,
            vault_commands::vault_open_privacy_settings,
            notify_user,
            open_in_vscode,
            open_external,
            reveal_path,
            claude_status::fetch_claude_status,
            tailscale::tailscale_status,
            machines::machines_list,
            machines::machines_waiting,
            machines::machines_tailnet,
            machines::machine_create,
            machines::machine_update,
            machines::machine_remove,
            machines::machine_set_password,
            machines::machine_forget_password,
            machines::machine_check,
            machines::machine_runs,
            machines::machine_answer,
            sudo_status,
            sudo_pending,
            sudo_answer,
            sudo_lock,
            mobile_devices::mobile_settings,
            mobile_devices::mobile_set_enabled,
            mobile_devices::mobile_set_mirroring,
            mobile_devices::mobile_revoke_device,
            pairing::pair_start,
            pairing::pair_cancel,
            pairing::pair_pending,
            pairing::pair_respond,
            tailscale::tailscale_open_app,
            claude_usage::fetch_claude_usage,
            transcript::session_transcript,
            transcript_tail::session_tail,
            routing::agent_routes,
            routing::set_agent_route,
            routing::task_kinds,
            orchestration_policy::orchestration_policy_view,
            orchestration_policy::set_orchestration_overlay,
            orchestration_policy::export_orchestration_policy,
            orchestration_policy::preview_orchestration_import,
            orchestration_policy::import_orchestration_policy,
            commandcode_config::command_code_config,
            commandcode_config::set_command_code_config,
            commandcode_config::command_code_models,
            commandcode_usage::fetch_command_code_usage,
            codex_usage::fetch_codex_usage,
            claude_usage::connect_claude_plan_usage,
            agy_usage::fetch_agy_usage,
            agy_usage::agy_usage_tracking_enabled,
            agy_usage::set_agy_usage_tracking,
            mcp_apply,
            install_agent,
            telemetry::telemetry_ping,
            telemetry::telemetry_preview,
            telemetry::telemetry_forget,
            diag::diagnostics,
            diag::log_frontend_error,
            updates::update_should_notify,
            clipboard::clipboard_read_for_paste,
            clipboard::clipboard_write_text,
            plugins::list_plugins,
            plugins::read_plugin_source,
            plugins::set_plugin_enabled,
            plugins::set_plugin_grants,
            plugins::remove_plugin,
            plugin_git::plugin_install_git,
            plugin_git::plugin_update_git,
            plugins::open_plugins_dir,
            plugin_app::approve_app_plugin,
            plugin_app::read_app_plugin,
            plugin_app::set_plugin_dev,
            plugin_app::app_plugin_hash,
            plugin_app::plugin_load_data,
            plugin_app::plugin_save_data,
            plugin_app::plugin_boot_state,
            plugin_app::plugin_loading_mark,
            plugin_app::plugin_loading_clear,
            plugin_app::plugin_safe_restart,
            plugin_native::plugin_paths,
            plugin_native::plugin_fs_read_text,
            plugin_native::plugin_fs_read_bytes,
            plugin_native::plugin_fs_write_text,
            plugin_native::plugin_fs_write_bytes,
            plugin_native::plugin_fs_list,
            plugin_native::plugin_fs_stat,
            plugin_native::plugin_fs_mkdir,
            plugin_native::plugin_fs_remove,
            plugin_proc::plugin_exec,
            plugin_proc::plugin_spawn,
            plugin_proc::plugin_proc_write,
            plugin_proc::plugin_proc_close_stdin,
            plugin_proc::plugin_proc_kill,
            plugin_proc::plugin_kill_all,
            plugin_proc::plugin_kill_window,
            plugin_service::plugin_service_status,
            plugin_service::plugin_service_recent,
            plugin_service::plugin_service_log,
            plugin_service::plugin_service_send,
            plugin_service::plugin_service_restart,
            plugin_service::plugin_service_sync,
            plugin_net::plugin_http,
            plugin_net::plugin_secret_set,
            plugin_net::plugin_secret_get,
            plugin_net::plugin_secret_delete,
            plugin_mcp::plugin_tools_set,
            plugin_mcp::plugin_tools_clear,
            plugin_mcp::plugin_tools_reset,
            plugin_mcp::plugin_tool_result,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Conduit")
        .run(|app_handle, event| match event {
            tauri::RunEvent::ExitRequested { .. } => {
                app_handle.state::<Arc<PtyManager>>().kill_all();
                app_handle.state::<Arc<jobs::Jobs>>().kill_all();
                app_handle
                    .state::<Arc<plugin_proc::PluginProcs>>()
                    .kill_all_now();
                plugin_service::stop_all_for_quit(app_handle);
                app_handle.state::<Arc<lsp_host::LspHost>>().kill_all();
                app_handle.state::<Arc<machines::Machines>>().shut_down();
                if let Some(m) = app_handle.try_state::<Arc<memory::Memory>>() {
                    m.checkpoint_all();
                }
                app_handle.state::<Arc<agents_host::AgentsHost>>().stop();
                app_handle
                    .state::<Arc<root_chat::RootChatState>>()
                    .kill_all();
            }
            tauri::RunEvent::Exit => {
                plugin_app::clear_loading_marker();
                diag::log_stats("shutdown");
            }
            _ => {}
        });
}

#[cfg(test)]
mod endpoint_tests {
    use super::*;
    use crate::agent::AgentId;
    use crate::store::ProviderSettings;

    fn private_session(store: &Arc<Store>, agent: AgentId) -> String {
        let p = store.add_project("/tmp/consent".into(), None);
        let s = store
            .add_session(
                &p.id,
                "s".into(),
                false,
                agent,
                crate::store::SessionRole::Worker,
            )
            .unwrap();
        store
            .set_session_trust(
                &s.id,
                crate::store::SessionTrust {
                    silo: true,
                    local_only: true,
                    ..Default::default()
                },
            )
            .unwrap();
        s.id
    }

    #[test]
    fn a_local_only_claude_session_without_consent_is_held() {
        let store = store_with_pool();
        let id = private_session(&store, AgentId::Claude);
        assert_eq!(
            spawn_start_reasons(&store, &id),
            vec![crate::store::StartReason::CloudModel]
        );
    }

    #[test]
    fn an_isolated_session_is_denied_every_transcript_store_not_only_todays() {
        let roots = vec![
            std::path::PathBuf::from("/h/.claude"),
            std::path::PathBuf::from("/a/acct/.claude"),
        ];
        let t = isolated_transcript_trees(&roots);
        for want in [
            "/h/.claude/projects",
            "/h/.claude/file-history",
            "/h/.claude/todos",
            "/a/acct/.claude/projects",
        ] {
            assert!(
                t.iter().any(|p| p.replace('\\', "/") == want),
                "{want} in {t:?}"
            );
        }
    }

    #[test]
    fn an_isolated_session_is_denied_every_other_sessions_folders() {
        let projects: Vec<crate::store::Project> = serde_json::from_value(serde_json::json!([
            { "id": "p1", "name": "p", "path": "/p", "sessions": [
                { "id": "me", "name": "a", "isolated": true },
                { "id": "shared", "name": "b" },
                { "id": "secret", "name": "c", "silo": true }
            ]},
            { "id": "p2", "name": "q", "path": "/q", "sessions": [ { "id": "far", "name": "d" } ] }
        ]))
        .unwrap();
        let ids = |iso: bool| -> Vec<String> {
            sessions_to_deny(&projects, "me", iso)
                .into_iter()
                .map(|(_, s)| s.id.clone())
                .collect()
        };
        assert_eq!(ids(true), vec!["shared", "secret", "far"]);
        assert_eq!(ids(false), vec!["secret"]);
    }

    #[test]
    fn an_isolated_session_on_an_agent_with_its_own_memory_asks_first() {
        let store = store_with_pool();
        let p = store.add_project("/tmp/consent-iso".into(), None).id;
        let s = store
            .add_session(
                &p,
                "iso".into(),
                true,
                AgentId::Hermes,
                crate::store::SessionRole::Worker,
            )
            .unwrap();
        store
            .set_session_trust(
                &s.id,
                crate::store::SessionTrust {
                    isolated: Some(true),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            spawn_start_reasons(&store, &s.id),
            vec![crate::store::StartReason::OwnMemory]
        );
    }

    #[test]
    fn a_local_only_claude_session_after_consent_starts() {
        let store = store_with_pool();
        let id = private_session(&store, AgentId::Claude);
        allow_start(&store, &id);
        assert!(spawn_start_reasons(&store, &id).is_empty());
    }

    #[test]
    fn a_yes_to_one_reason_does_not_cover_a_new_one() {
        let store = store_with_pool();
        store.set_provider_settings(
            AgentId::Hermes,
            ep("ollama", "http://127.0.0.1:11434/v1", "qwen3:30b-a3b"),
        );
        let id = private_session(&store, AgentId::Hermes);
        assert_eq!(
            spawn_start_reasons(&store, &id),
            vec![crate::store::StartReason::OwnMemory]
        );
        allow_start(&store, &id);
        assert!(spawn_start_reasons(&store, &id).is_empty());
        // Hermes moves to a cloud endpoint: that is a new reason, asked again.
        store.set_provider_settings(
            AgentId::Hermes,
            ep("openrouter", "https://openrouter.ai/api/v1", "openai/gpt-5"),
        );
        assert_eq!(
            spawn_start_reasons(&store, &id),
            vec![crate::store::StartReason::CloudModel]
        );
    }

    #[test]
    fn a_local_only_opencode_session_on_a_local_endpoint_starts() {
        let store = store_with_pool();
        store.set_opencode_settings(ep("ollama", "http://127.0.0.1:11434/v1", "qwen3"));
        let id = private_session(&store, AgentId::OpenCode);
        assert!(spawn_start_reasons(&store, &id).is_empty());
        store.set_opencode_settings(ep("openrouter", "https://openrouter.ai/api/v1", "x"));
        assert_eq!(
            spawn_start_reasons(&store, &id),
            vec![crate::store::StartReason::CloudModel]
        );
    }

    fn ep(preset: &str, url: &str, model: &str) -> ProviderSettings {
        ProviderSettings {
            enabled: true,
            preset: preset.into(),
            base_url: url.into(),
            model: model.into(),
            ..Default::default()
        }
    }

    /// A real `Store` on a throwaway directory. Mirrors `store::tests::temp_dir` rather
    /// than sharing it: that helper lives inside store.rs's own `mod tests`.
    fn store_with_pool() -> Arc<Store> {
        let dir = std::env::temp_dir().join(format!(
            "conduit_ep_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = Arc::new(Store::for_test(&dir));
        store.set_endpoint_pool(
            AgentId::Hermes,
            vec![
                ep("openrouter", "https://openrouter.ai/api/v1", "openai/gpt-5"),
                ep("ollama", "http://127.0.0.1:11434/v1", "qwen3:30b-a3b"),
            ],
        );
        store
    }

    /// A caller types what it knows. Both the preset name a human would write on the CLI
    /// and the slug a live switch produces must land on the SAME stored value -- otherwise
    /// `session_endpoint` never matches it and the session quietly spawns on the default.
    #[test]
    fn a_named_provider_resolves_to_the_agents_own_slug() {
        let store = store_with_pool();
        assert_eq!(
            resolve_provider_slug(&store, AgentId::Hermes, "openrouter"),
            "custom:conduit-openrouter"
        );
        assert_eq!(
            resolve_provider_slug(&store, AgentId::Hermes, "custom:conduit-ollama"),
            "custom:conduit-ollama"
        );
        // Unknown names pass through rather than being dropped: a first-class provider the
        // agent knows and Conduit does not should still reach it.
        assert_eq!(
            resolve_provider_slug(&store, AgentId::Hermes, "anthropic"),
            "anthropic"
        );
        // An agent that cannot be switched has no slugs, so nothing is rewritten.
        assert_eq!(
            resolve_provider_slug(&store, AgentId::OpenCode, "openrouter"),
            "openrouter"
        );
    }

    /// The other half of the live switch: a session that was moved comes back on the
    /// endpoint it was moved TO, not on the agent's current default.
    #[test]
    fn a_switched_session_respawns_on_its_own_endpoint() {
        let store = store_with_pool();
        store.set_provider_settings(
            AgentId::Hermes,
            ep("openrouter", "https://openrouter.ai/api/v1", "openai/gpt-5"),
        );
        let p = store.add_project("/tmp/proj".to_string(), None);
        let sess = store
            .add_session(
                &p.id,
                "s".into(),
                false,
                AgentId::Hermes,
                Default::default(),
            )
            .expect("session");

        // Never switched -> the agent's active endpoint.
        assert_eq!(
            session_endpoint(&store, AgentId::Hermes, &sess.id).preset,
            "openrouter"
        );

        store.set_session_provider(&sess.id, Some("custom:conduit-ollama".into()));
        assert_eq!(
            session_endpoint(&store, AgentId::Hermes, &sess.id).preset,
            "ollama",
            "a switched session keeps its endpoint across a restart"
        );

        // An endpoint deleted since the switch degrades to the default, never to nothing:
        // a session with no endpoint at all would silently lose its routing.
        store.set_endpoint_pool(
            AgentId::Hermes,
            vec![ep(
                "openrouter",
                "https://openrouter.ai/api/v1",
                "openai/gpt-5",
            )],
        );
        assert_eq!(
            session_endpoint(&store, AgentId::Hermes, &sess.id).preset,
            "openrouter"
        );
    }
}

#[cfg(test)]
mod tests {
    // ---- lead_endpoint ----

    fn lead_endpoint_store(tag: &str) -> (Store, String) {
        let dir = std::env::temp_dir().join(format!(
            "conduit_lead_endpoint_{tag}_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = Store::for_test(&dir);
        let project = store.add_project("/repo".into(), store.active_profile());
        (store, project.id)
    }

    #[test]
    fn lead_endpoint_gives_the_one_builders_addresses() {
        let (store, project) = lead_endpoint_store("ok");
        let got = lead_endpoint_for(&store, 8475, &project).unwrap();
        assert_eq!(got.fleet_url, fleet::lead_url(8475, &project));
        assert_eq!(got.news_url, fleet::lead_news_url(8475, &project));
        assert!(!got.has_conductor);
        store
            .add_session(
                &project,
                "Conductor".into(),
                false,
                agent::AgentId::Claude,
                SessionRole::Conductor,
            )
            .unwrap();
        assert!(
            lead_endpoint_for(&store, 8475, &project)
                .unwrap()
                .has_conductor
        );
    }

    #[test]
    fn lead_endpoint_refuses_an_unknown_project_and_a_server_that_is_not_up() {
        let (store, project) = lead_endpoint_store("refuse");
        assert_eq!(
            lead_endpoint_for(&store, 8475, "nope"),
            Err("no such project".to_string())
        );
        assert_eq!(
            lead_endpoint_for(&store, 0, &project),
            Err("the fleet server is not running".to_string())
        );
    }

    #[test]
    fn lead_endpoint_reaches_the_window_in_camel_case() {
        let (store, project) = lead_endpoint_store("wire");
        let wire =
            serde_json::to_value(lead_endpoint_for(&store, 8475, &project).unwrap()).unwrap();
        let mut keys: Vec<&String> = wire.as_object().unwrap().keys().collect();
        keys.sort();
        assert_eq!(keys, ["fleetUrl", "hasConductor", "newsUrl"]);
    }

    use super::*;

    #[test]
    fn opts_into_mailbox_requires_channels_and_no_mission() {
        assert!(
            !opts_into_mailbox(false, &[]),
            "no channels -> not opted in"
        );
        assert!(
            opts_into_mailbox(false, &["project".to_string()]),
            "channels + no mission -> opted in"
        );
        assert!(
            !opts_into_mailbox(true, &["project".to_string()]),
            "a fleet mission already grants fleet MCP -- this predicate is mailbox-opt-in specifically"
        );
    }

    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }
    fn id_set(v: &[&str]) -> std::collections::HashSet<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    /// Starting an exited agent again for a phone's message must not end the dev server he
    /// runs in the shell beside it.
    #[cfg(unix)]
    #[test]
    fn only_a_real_stop_ends_the_shells_too() {
        let pty = PtyManager::new();
        for keep in [true, false] {
            let _a = pty.insert_test_session("s", &["/bin/cat"]);
            let _b = pty.insert_test_session("s::term", &["/bin/cat"]);
            retire_processes(&pty, "s", keep);
            assert!(!pty.wait_process("s", std::time::Duration::ZERO));
            assert_eq!(pty.wait_process("s::term", std::time::Duration::ZERO), keep);
        }
        pty.kill("s::term");
    }

    #[test]
    fn idle_targets_stops_alive_and_not_running() {
        let got = idle_stop_targets(&ids(&["a", "b"]), &id_set(&["a", "b"]), &id_set(&["b"]));
        assert_eq!(got, ids(&["a"]), "b is running, so only a is stopped");
    }

    #[test]
    fn idle_targets_skips_sessions_with_no_pty() {
        // `c` was never spawned: it costs nothing, and marking it stopped would silently
        // opt it out of restore-on-open.
        let got = idle_stop_targets(&ids(&["a", "c"]), &id_set(&["a"]), &id_set(&[]));
        assert_eq!(got, ids(&["a"]));
    }

    #[test]
    fn idle_targets_empty_project_stops_nothing() {
        assert!(idle_stop_targets(&[], &id_set(&[]), &id_set(&[])).is_empty());
    }

    fn test_profile(id: &str) -> store::Profile {
        store::Profile {
            id: id.to_string(),
            name: id.to_string(),
        }
    }

    #[test]
    fn resolve_open_target_none_is_default() {
        let profiles = [test_profile("a")];
        assert_eq!(resolve_open_target(&profiles, &None), Ok(None));
    }

    #[test]
    fn profile_window_title_names_the_profile() {
        assert_eq!(
            profile_window_title(Some("Streaming")),
            "Conduit (Streaming)"
        );
        assert_eq!(profile_window_title(None), "Conduit (Default)");
    }

    #[test]
    fn resolve_open_target_known_id_passes_through() {
        let profiles = [test_profile("a"), test_profile("b")];
        assert_eq!(
            resolve_open_target(&profiles, &Some("b".to_string())),
            Ok(Some("b".to_string()))
        );
    }

    #[test]
    fn resolve_open_target_unknown_id_is_refused() {
        let profiles = [test_profile("a")];
        assert!(resolve_open_target(&profiles, &Some("ghost".to_string())).is_err());
    }

    /// The invariant that keeps root chat from escalating: a dispatched session is a
    /// WORKER. A Conductor would hold fleet's whole orchestration surface, which root
    /// chat is deliberately not given.
    #[test]
    fn dispatched_sessions_are_always_workers() {
        assert_eq!(DISPATCH_ROLE, store::SessionRole::Worker);
    }

    fn approve_test_dir(tag: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("conduit_lib_approve_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn approving_a_pending_proposal_creates_a_worker_session_and_resolves_it() {
        let dir = approve_test_dir("happy");
        let store = Store::for_test(&dir);
        let project = store.add_project("/repo".into(), store.active_profile());
        let proposals = proposals::Proposals::default();
        let p = proposals
            .register(
                "chat-1",
                &project.id,
                "ship the thing",
                None,
                None,
                None,
                1_700_000_000,
            )
            .unwrap();

        let out = approve_root_proposal_inner(
            &store,
            &proposals,
            &p.id,
            "claude",
            Some("opus".to_string()),
            1_700_000_100,
        )
        .expect("approves");
        assert_eq!(out.project_id, project.id);
        assert_eq!(out.session.role, SessionRole::Worker);
        assert_eq!(out.session.model.as_deref(), Some("opus"));
        assert_eq!(out.task, "ship the thing");
        // Named from the brief, not a fixed word: three approvals are three names.
        assert_eq!(out.session.name, "ship the thing");

        match proposals.get(&p.id).unwrap().outcome {
            proposals::Outcome::Approved { session_id } => {
                assert_eq!(session_id, out.session.id)
            }
            other => panic!("expected approved, got {other:?}"),
        }
    }

    /// `AgentId`'s `Deserialize` is deliberately LENIENT -- an unknown persisted value
    /// degrades to Claude rather than costing the whole `state.json` (see
    /// `store::PersistedEnum`). Reading the approve-time agent that way turned a
    /// chat-invented id into a silent Claude spawn under a card that promised something
    /// else, so this path must read it STRICTLY instead.
    #[test]
    fn approving_with_an_agent_this_build_cannot_spawn_is_refused_not_defaulted_to_claude() {
        let dir = approve_test_dir("bogus_agent");
        let store = Store::for_test(&dir);
        let project = store.add_project("/repo".into(), store.active_profile());
        let proposals = proposals::Proposals::default();
        let p = proposals
            .register(
                "chat-1",
                &project.id,
                "ship the thing",
                None,
                Some("gpt5-turbo".into()),
                None,
                1_700_000_000,
            )
            .unwrap();

        let err = approve_root_proposal_inner(
            &store,
            &proposals,
            &p.id,
            "gpt5-turbo",
            None,
            1_700_000_100,
        )
        .unwrap_err();
        assert!(err.contains("unknown agent gpt5-turbo"), "{err}");
        // Nothing was created, and the proposal is still answerable with a real agent.
        assert!(store.list()[0].sessions.is_empty());
        assert!(matches!(
            proposals.get(&p.id).unwrap().outcome,
            proposals::Outcome::Pending
        ));
        // Every real agent id still approves.
        for a in [
            "claude",
            "codex",
            "gemini",
            "opencode",
            "antigravity",
            "commandcode",
        ] {
            assert!(
                <crate::agent::AgentId as store::PersistedEnum>::from_wire(a).is_some(),
                "{a} must stay approvable"
            );
        }
        assert!(approve_root_proposal_inner(
            &store,
            &proposals,
            &p.id,
            "codex",
            None,
            1_700_000_100
        )
        .is_ok());
    }

    /// The defect Task 3's review caught: `Proposals::get` alone never sweeps expiry --
    /// only `register`/`pending` do. Reading a proposal's outcome straight off `get` would
    /// see it still `Pending` days after `EXPIRY_SECS` closed, and approving it would
    /// happily spawn work from a stale card. `approve_root_proposal_inner` must sweep
    /// before it trusts the outcome.
    #[test]
    fn approving_an_expired_proposal_is_refused_and_creates_no_session() {
        let dir = approve_test_dir("expired");
        let store = Store::for_test(&dir);
        let project = store.add_project("/repo".into(), store.active_profile());
        let proposals = proposals::Proposals::default();
        let p = proposals
            .register(
                "chat-1",
                &project.id,
                "ship the thing",
                None,
                None,
                None,
                1_700_000_000,
            )
            .unwrap();

        let later = 1_700_000_000 + proposals::EXPIRY_SECS + 1;
        let err = approve_root_proposal_inner(&store, &proposals, &p.id, "claude", None, later)
            .unwrap_err();
        assert!(err.contains("already answered"), "{err}");

        // No session was created for the expired proposal.
        assert!(store.list()[0].sessions.is_empty());
        // The sweep inside approve is what marked it -- not left dangling as "pending".
        assert!(matches!(
            proposals.get(&p.id).unwrap().outcome,
            proposals::Outcome::Expired
        ));
        // And a second attempt (e.g. a stale UI retry) is refused the same way, not by
        // panicking on an already-resolved proposal.
        let err2 = approve_root_proposal_inner(&store, &proposals, &p.id, "claude", None, later)
            .unwrap_err();
        assert!(err2.contains("already answered"), "{err2}");
    }

    #[test]
    fn approve_refuses_a_proposal_already_resolved_by_someone_else() {
        let dir = approve_test_dir("race");
        let store = Store::for_test(&dir);
        let project = store.add_project("/repo".into(), store.active_profile());
        let proposals = proposals::Proposals::default();
        let p = proposals
            .register(
                "chat-1",
                &project.id,
                "ship the thing",
                None,
                None,
                None,
                1_700_000_000,
            )
            .unwrap();
        // A denial (e.g. from a phone) landed first.
        proposals.resolve(&p.id, proposals::Outcome::Denied { reason: None });

        let err =
            approve_root_proposal_inner(&store, &proposals, &p.id, "claude", None, 1_700_000_100)
                .unwrap_err();
        assert!(err.contains("already answered"), "{err}");
        assert!(
            store.list()[0].sessions.is_empty(),
            "a proposal someone else already answered must not spawn a session"
        );
    }

    /// Two approvers racing the same proposal must not both leave a session behind: the
    /// loser's `resolve` fails after it already created a real, persisted `Worker` session
    /// (`store.add_session` and `Proposals` can't be updated atomically together), and
    /// without a rollback that session sits in `project.sessions` forever -- a live,
    /// untasked worker in its own worktree that nothing ever spawned or told what to do.
    ///
    /// Asserts on COUNTS, not on which thread happened to win, so the test is
    /// deterministic despite the concurrency: exactly one `Ok`, and exactly one session in
    /// the project no matter how many threads raced. The session-count assertion is the
    /// one that matters -- it fails both if the claim-before-emit guard is missing
    /// (duplicate winners) and if the rollback is missing (an orphaned loser record).
    #[test]
    fn only_one_concurrent_approval_wins_and_no_orphan_session_survives() {
        let dir = approve_test_dir("concurrent");
        let store = Arc::new(Store::for_test(&dir));
        let project = store.add_project("/repo".into(), store.active_profile());
        let proposals = Arc::new(proposals::Proposals::default());
        let p = proposals
            .register(
                "chat-1",
                &project.id,
                "ship the thing",
                None,
                None,
                None,
                1_700_000_000,
            )
            .unwrap();

        const RACERS: usize = 8;
        let handles: Vec<_> = (0..RACERS)
            .map(|_| {
                let store = store.clone();
                let proposals = proposals.clone();
                let id = p.id.clone();
                std::thread::spawn(move || {
                    approve_root_proposal_inner(
                        &store,
                        &proposals,
                        &id,
                        "claude",
                        None,
                        1_700_000_100,
                    )
                })
            })
            .collect();
        let results: Vec<Result<ApprovedDispatch, String>> =
            handles.into_iter().map(|h| h.join().unwrap()).collect();

        let ok_count = results.iter().filter(|r| r.is_ok()).count();
        assert_eq!(ok_count, 1, "exactly one racer should win: {results:?}");
        for err in results.iter().filter_map(|r| r.as_ref().err()) {
            assert!(err.contains("already answered"), "{err}");
        }

        let sessions = store
            .list()
            .into_iter()
            .find(|x| x.id == project.id)
            .unwrap()
            .sessions;
        assert_eq!(
            sessions.len(),
            1,
            "a lost race must not leave an orphaned session record: {sessions:?}"
        );
    }

    #[test]
    fn list_pending_decisions_reports_the_project_name() {
        let dir = approve_test_dir("pending_list");
        let store = Store::for_test(&dir);
        let project = store.add_project("/repo".into(), store.active_profile());
        let proposals = proposals::Proposals::default();
        proposals
            .register(
                "chat-1",
                &project.id,
                "ship the thing",
                Some("implementation".into()),
                None,
                None,
                1_700_000_000,
            )
            .unwrap();

        let rows: Vec<serde_json::Value> = proposals
            .pending(1_700_000_100)
            .iter()
            .map(|p| proposals::proposal_json(&store, p))
            .collect();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["projectId"], project.id);
        assert_eq!(rows[0]["projectName"], project.name);
        assert_eq!(rows[0]["kind"], "implementation");
    }

    #[test]
    fn dirty_guard_sums_across_labels_and_reads_one_label() {
        let guard = DirtyGuard::default();
        guard.0.insert("main".to_string(), 2);
        guard.0.insert("profile-a".to_string(), 3);

        assert_eq!(guard.total(), 5);
        assert_eq!(guard.for_label("main"), 2);
        assert_eq!(guard.for_label("profile-a"), 3);
        // A label never written reads as clean, not missing-and-panicking.
        assert_eq!(guard.for_label("profile-b"), 0);
    }
}
