//! Project/session tree + JSON persistence. Ports AppStore.swift + Models.swift.
//!
//! Persists to ~/Library/Application Support/ConduitTauri/state.json — deliberately
//! namespaced away from the Swift app's `Conduit/state.json` so the two apps can run
//! side by side without trampling each other's (different-shaped) state.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::agent::AgentId;

/// A string enum persisted inside `state.json`.
///
/// These deserialize LENIENTLY — an unrecognized value becomes the type's `Default` instead
/// of failing — and that is a data-safety rule, not politeness. serde aborts the WHOLE
/// document on one bad value; a `Store` that fails to load is an EMPTY store; and an empty
/// store makes every live tmux session an orphan, so the startup sweep kills every running
/// agent. One unrecognized string — which is all a downgrade past a newly added agent is —
/// would otherwise take the sidebar and every running session with it.
///
/// The cost is the right way round: a value we cannot read becomes the safest variant of its
/// type (`worker`, `public`, `claude`) rather than deleting everything around it.
pub trait PersistedEnum: Sized + Default {
    /// Parse a persisted value. `None` for anything this build does not know.
    fn from_wire(s: &str) -> Option<Self>;
}

/// `Deserialize` body for a [`PersistedEnum`]. Reads a string, never fails on its content.
///
/// Goes on the TYPE rather than a field's `deserialize_with`, because `AgentId` is also a
/// map KEY (`default_accounts`) and a field attribute would not cover that position.
pub fn deserialize_lenient<'de, D, T>(d: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: PersistedEnum,
{
    let raw = String::deserialize(d)?;
    Ok(T::from_wire(&raw).unwrap_or_default())
}

/// Whether a session is a normal worker or the project's orchestrating Conductor.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum SessionRole {
    #[default]
    Worker,
    Conductor,
}

impl PersistedEnum for SessionRole {
    fn from_wire(s: &str) -> Option<Self> {
        match s {
            "worker" => Some(SessionRole::Worker),
            "conductor" => Some(SessionRole::Conductor),
            _ => None,
        }
    }
}

impl<'de> Deserialize<'de> for SessionRole {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        deserialize_lenient(d)
    }
}

/// Confidentiality level of a session, lowest to highest. Ordered so a clearance comparison
/// (`caller >= target`) gates reads: an agent may only read a session at or below its own
/// clearance. Part of the opt-in trust-boundary regime (see [`TrustSettings`], [`can_read`]);
/// ignored entirely when private mode is off.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
#[serde(rename_all = "lowercase")]
pub enum Clearance {
    #[default]
    Public,
    Internal,
    Confidential,
}

impl PersistedEnum for Clearance {
    fn from_wire(s: &str) -> Option<Self> {
        match s {
            "public" => Some(Clearance::Public),
            "internal" => Some(Clearance::Internal),
            "confidential" => Some(Clearance::Confidential),
            _ => None,
        }
    }
}

impl<'de> Deserialize<'de> for Clearance {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        deserialize_lenient(d)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub use_worktree: bool,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub agent: crate::agent::AgentId,
    #[serde(default)]
    pub role: SessionRole,
    /// Which registered Claude account this session runs under. None => inherit the global
    /// default account (or Conduit's own env when no default is set).
    #[serde(default)]
    pub account_id: Option<String>,
    // ---- Trust boundaries (Feature 4; only enforced when TrustSettings.private_mode) -------
    /// Confidentiality level. Reads are gated by `caller.clearance >= target.clearance`.
    #[serde(default)]
    pub clearance: Clearance,
    /// Asymmetric silo: this session may read others (per policy) but NO other session may
    /// read its output. Enforced in the fleet MCP `fleet_peek` gate and by suppressing its
    /// remote (mobile-bridge) stream -- never dependent on a soft persona instruction.
    #[serde(default)]
    pub silo: bool,
    /// This session must run against a local model and receive no cloud/network MCP. Set on
    /// siloed sensitive-data agents (OpenCode + Ollama). The model-pinning half composes with
    /// the local-OpenCode feature; Phase 1 enforces "no cloud MCP" + remote-stream suppression.
    #[serde(default)]
    pub local_only: bool,
    /// The reasons (`StartReason::wire`) the person said yes to when starting this private
    /// session (`private_start_reasons`). A reason not in the list is asked again, so a yes
    /// about the agent's own memory does not cover a later move to a cloud model. Strings,
    /// not the enum, so an unknown value can never make `state.json` fail to parse.
    /// Forgotten when the session is marked private again (`set_session_trust`). Absent when
    /// empty, so an older build reads the file.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub start_consent: Vec<String>,
    /// Named collaboration channels this session belongs to. Reserved for the Phase 3 policy
    /// editor; not yet consulted by `can_read` / `can_inject`.
    #[serde(default)]
    pub channels: Vec<String>,
    /// A CONCRETE model id pinned for this session (`sonnet`, `google/gemini-3.7-flash`),
    /// as chosen by a route. Takes precedence over `model_tier`, which is the fleet's
    /// coarse cheap/standard/hard and needs a per-agent lookup to become a model. Only
    /// acted on for adapters whose `supports_model_flags()` is true.
    #[serde(default)]
    pub model: Option<String>,
    /// Preferred model tier: "cheap" | "standard" | "hard" (SPEC-B, §7.5). Mapped to a
    /// concrete per-adapter model id by `agent::model_for_tier`.
    #[serde(default)]
    pub model_tier: Option<String>,
    /// The ENDPOINT this session is on, as the agent's own provider slug
    /// (`custom:conduit-openrouter`, or a first-class name like `openrouter`).
    ///
    /// Set when the user moves a running session to another endpoint. Without it the live
    /// switch would be a half-truth: `/model --provider` moves the running process, but the
    /// next start reads the AGENT's active endpoint and would silently put the session back
    /// where it came from -- with a model pinned that the original endpoint may not even
    /// serve. `None` = follow the agent's active endpoint, which is every session that has
    /// never been switched.
    #[serde(default)]
    pub provider: Option<String>,
    /// Effort level: "low" | "medium" | "high" | "xhigh" | "max" (SPEC-B, §7.2). Only
    /// Claude has a per-invocation effort control today (verified: `claude --help` lists
    /// `--effort <level>` with exactly these five values) -- other adapters record this
    /// but don't act on it (`agent::clamp_effort`'s doc comment explains why).
    #[serde(default)]
    pub effort: Option<String>,
    /// The agent's own conversation id, for agents whose resume id we can't pin the way we pin
    /// Claude's (which reuses `id`). Captured after the first launch (agy: the newest
    /// `conversations/<uuid>.db`) and passed back on the next spawn to reopen that exact
    /// conversation (agy: `--conversation=<id>`). None = start fresh + capture. A pointer, not
    /// a secret.
    #[serde(default)]
    pub agent_conversation_id: Option<String>,
    /// User stopped this session's processes without deleting it. The session, its
    /// transcript and its worktree are untouched; only the PTYs are gone. Persisted so
    /// hibernation survives a restart -- otherwise the eager restore-on-open path in
    /// `Terminal.tsx` would relaunch it on the next project open, undoing the decision.
    /// This records INTENT; whether a PTY exists is `PtyManager::has`.
    #[serde(default)]
    pub stopped: bool,
    /// MCP servers this session may load, by registry name. None = inherit whatever the
    /// agent would load on its own (user scope, project `.mcp.json`, plugins) -- today's
    /// behavior exactly. Some(list) = load exactly these and nothing else, via a generated
    /// `--mcp-config` plus `--strict-mcp-config`. Some(vec![]) is meaningful: no MCP at all.
    /// None and Some(<every server>) are deliberately NOT the same: strict mode also
    /// suppresses a repo's own `.mcp.json`.
    #[serde(default)]
    pub mcp_servers: Option<Vec<String>>,
    /// The IDE-announce listener's port (2026-09-23 spec). Persisted so a warm tmux
    /// re-attach re-binds the SAME port — the still-running claude's
    /// CLAUDE_CODE_SSE_PORT then stays valid across an app restart. The auth token is
    /// deliberately NOT here (Secrets rule): fresh per start, and claude re-reads it
    /// from the lock file when it reconnects. skip_serializing_if keeps pre-feature
    /// state.json files byte-identical.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ide_port: Option<u16>,
    /// The agent's last reported activity -- `running`, `needsInput`, `done` or `idle` --
    /// persisted so a relaunch can tell a session that was mid-turn when Conduit closed
    /// (the only kind that resumes on its own) from one that had finished. Written by the
    /// hook listener on every status CHANGE rather than once at quit: a crash, an End task
    /// and a Windows update install all exit without running any cleanup, and the last
    /// write before them is then already the right answer. Absent until the first event,
    /// and skip_serializing_if keeps older state.json files byte-identical.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_state: Option<String>,
    /// Pinned "keep running": the idle auto-stop (`useAutoStopIdle`) never retires it, for
    /// work the process tree cannot reveal (an agent waiting on a remote job). Lived in the
    /// desktop's localStorage until the phone needed to read and set it; the desktop migrates
    /// its legacy pins here once. Skipped when false so older state.json files stay
    /// byte-identical.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub keep_running: bool,
    /// Auto-approve: Conduit answers this session's permission prompts with Allow itself
    /// (`agy_prompts.rs`; agy only for now -- its own `--mode auto` still prompts, measured).
    /// Skipped when false so older state.json files stay byte-identical.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub auto_approve: bool,
    /// Agent Teams (Claude only): the session starts with Claude Code's experimental agent
    /// teams switched on, so it can lead a team of teammates (see
    /// `hooks::agent_teams_settings`). Set at creation, read at every spawn. Skipped when
    /// false so older state.json files stay byte-identical.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub agent_teams: bool,
    /// The session that started this one: a fleet worker's Conductor. Absent when there is
    /// none (every session made by a person, and a worker a project Lead started). Skipped
    /// when absent so a state.json without parents is what an older build writes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_session_id: Option<String>,
    /// Isolated (memory addendum 1): the session reads nothing but its own work and what is
    /// addressed to it. Independent of privacy, which says who may read IT. Never a
    /// Conductor, always in its own worktree. Not containment: Conduit withholds its own
    /// doors and Claude's file tools refuse the rest. Skipped when false.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub isolated: bool,
    /// A Conductor that has started a private worker: its conversation holds what that worker
    /// produced, so it may not be made shared again, even after the worker is gone
    /// (addendum 1.3). Skipped when false.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub kept_private: bool,
}

/// Nothing outside Conduit's privacy rules may read this session: `silo || local_only`.
pub fn is_private(s: &Session) -> bool {
    s.silo || s.local_only
}

/// A private Conductor and a worker it started (addendum 1.3). Decided at the moment of the
/// read: a Conductor that is not private right now has no group.
pub fn in_private_group(reader: &Session, target: &Session) -> bool {
    is_private(reader)
        && reader.role == SessionRole::Conductor
        && target.parent_session_id.as_deref() == Some(reader.id.as_str())
}

/// The one rule for a session reading another session's output (addendum 1.2): itself
/// always; an isolated reader nothing else; a private Conductor its own workers; a private
/// target nobody outside its group; otherwise the clearance ceiling under private mode.
pub fn session_reads(private_mode: bool, reader: &Session, target: &Session) -> bool {
    if reader.id == target.id {
        return true;
    }
    if reader.isolated {
        return false;
    }
    if in_private_group(reader, target) {
        return true;
    }
    if is_private(target) {
        return false;
    }
    !private_mode || can_read(reader, target)
}

/// `session_reads` for board records (results, notes, missions), which keep the clearance
/// ceiling in both modes (`can_read`).
pub fn session_reads_board(reader: &Session, target: &Session) -> bool {
    session_reads(true, reader, target)
}

/// Refusals of a trust update (addendum 1; `src/isolation.ts` holds the same sentences).
pub const ISOLATED_CONDUCTOR: &str = "A Conductor cannot be isolated: it must read its workers.";
pub const ISOLATED_NEEDS_WORKTREE: &str =
    "An isolated session needs its own worktree, and this one runs in the project folder.";
pub const KEEPS_PRIVATE: &str = "This Conductor started private workers, and its conversation now holds what they produced, so it stays private.";

/// The trust a new fleet worker starts with. A worker is never less private than the session
/// that started it: with a parent it takes the parent's clearance, silo and local-only flags,
/// so a private Conductor cannot hand private work to a shared worker. Without a parent (a
/// Lead's worker) those stay at their defaults. The tier and effort are the caller's own.
pub fn inherited_trust(
    parent: Option<&Session>,
    model_tier: Option<String>,
    effort: Option<String>,
) -> SessionTrust {
    let mut trust = SessionTrust {
        model_tier,
        effort,
        ..Default::default()
    };
    if let Some(p) = parent {
        trust.clearance = p.clearance;
        trust.silo = p.silo;
        trust.local_only = p.local_only;
    }
    trust
}

/// Directed READ policy: may `caller` read `target`'s output? The single source of truth for
/// the silo, consulted only when private mode is on. Phase 1 semantics: a session may read
/// itself; a siloed target is NEVER readable by anyone else (the asymmetric silo); otherwise
/// reads are gated by a clearance ceiling. Channel membership is reserved for Phase 3.
pub fn can_read(caller: &Session, target: &Session) -> bool {
    if caller.id == target.id {
        return true;
    }
    if target.silo {
        return false; // asymmetric: no readback of a siloed session, ever
    }
    caller.clearance >= target.clearance
}

/// May `caller` read `target`'s output, given whether private mode is on? A session may
/// always read itself. A siloed target is never readable by anyone else, whatever
/// `private_mode` says: "sensitive" means the same with private mode on or off. Private mode
/// switches only the clearance ceiling (`can_read`).
pub fn may_read_session(private_mode: bool, caller: &Session, target: &Session) -> bool {
    if caller.id == target.id {
        return true;
    }
    if target.silo {
        return false;
    }
    !private_mode || can_read(caller, target)
}

/// Directed INJECT policy: may `caller` type into `target`? Phase 1 keeps the existing
/// self-block; channel/clearance-aware injection is Phase 3. The confidentiality guarantee
/// does not rely on this gate -- siloed data never reaches a cloud agent because `can_read`
/// stops the orchestrator from reading it in the first place.
pub fn can_inject(caller: &Session, target: &Session) -> bool {
    caller.id != target.id
}

/// A trust update applied to one session via `set_session_trust` (the "mark sensitive" action
/// and, later, the policy editor).
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SessionTrust {
    #[serde(default)]
    pub clearance: Clearance,
    #[serde(default)]
    pub silo: bool,
    #[serde(default)]
    pub local_only: bool,
    #[serde(default)]
    pub channels: Vec<String>,
    #[serde(default)]
    pub model_tier: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    /// None keeps the stored value: callers that know nothing of isolation (the phone, a
    /// worker's inherited trust) never clear it.
    #[serde(default)]
    pub isolated: Option<bool>,
}

/// What a private session's start is refused with until the person says yes. The reasons
/// travel separately (`session_start_reasons`); `src/cloudConsent.ts` holds the same text.
pub const CLOUD_CONSENT_NEEDED: &str = "This private session needs your yes before it starts.";

/// Why a private session asks before it starts.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum StartReason {
    /// Marked local only, but the agent has no local model here: its work goes to a cloud.
    CloudModel,
    /// The agent keeps a memory of its own that Conduit cannot switch off (memory spec 6.12).
    OwnMemory,
}

impl StartReason {
    /// The name stored in `Session::start_consent` (the same as its JSON spelling).
    pub fn wire(self) -> &'static str {
        match self {
            StartReason::CloudModel => "cloudModel",
            StartReason::OwnMemory => "ownMemory",
        }
    }
}

/// Why a private session (`silo || local_only`) must ask the person before it starts; empty
/// when it may start. `local_endpoint` is whether the agent runs on a local endpoint
/// Conduit configures (OpenCode and Hermes only).
pub fn private_start_reasons(
    agent: crate::agent::AgentId,
    local_only: bool,
    own_memory_off: bool,
    consented: &[String],
    local_endpoint: bool,
) -> Vec<StartReason> {
    use crate::agent::AgentId::*;
    // A private or isolated session (`session_doors::Doors::ask_for_own_memory`).
    if !own_memory_off {
        return Vec::new();
    }
    let mut out = Vec::new();
    if local_only && !(matches!(agent, OpenCode | Hermes) && local_endpoint) {
        out.push(StartReason::CloudModel);
    }
    if matches!(agent, Hermes | Gemini | Antigravity | CommandCode) {
        out.push(StartReason::OwnMemory);
    }
    out.retain(|r| !consented.iter().any(|c| c == r.wire()));
    out
}

/// A hit from the local sensitivity scanner. Surfaced to the UI as an ASSIST for the manual
/// "mark sensitive" action -- never the sole trigger for siloing, and never sent to any cloud
/// agent (the scan runs entirely in-process).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SensitivityHit {
    pub kind: &'static str,
    pub hint: &'static str,
}

/// True if `text` contains `prefix` immediately followed by at least `min_tail` token
/// characters (alnum / - / _) -- i.e. a plausible secret, not just a bare prefix word.
fn contains_token(text: &str, prefix: &str, min_tail: usize) -> bool {
    text.match_indices(prefix).any(|(i, _)| {
        text[i + prefix.len()..]
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .count()
            >= min_tail
    })
}

/// True if `text` has a credential-looking assignment: a key like password/secret/api_key
/// followed (past quotes/space) by `=` or `:` and a non-empty value.
fn has_credential_assignment(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    const KEYS: [&str; 5] = ["password", "passwd", "secret", "api_key", "apikey"];
    KEYS.iter().any(|k| {
        lower.match_indices(k).any(|(i, _)| {
            let rest = lower[i + k.len()..]
                .trim_start_matches(|c: char| c == '"' || c == '\'' || c.is_whitespace());
            rest.strip_prefix('=')
                .or_else(|| rest.strip_prefix(':'))
                .is_some_and(|v| {
                    v.trim_start()
                        .chars()
                        .next()
                        .is_some_and(|c| !c.is_whitespace())
                })
        })
    })
}

/// Scan text for high-signal secret / credential markers, entirely locally. Returns a
/// deduplicated list of hit categories. Pattern-based (no regex dependency, keeping the Rust
/// side lean) and tuned for precision over recall since it only assists a manual decision.
pub fn scan_sensitivity(text: &str) -> Vec<SensitivityHit> {
    let mut hits: Vec<SensitivityHit> = Vec::new();
    let mut push = |kind, hint| {
        if !hits.iter().any(|h| h.kind == kind) {
            hits.push(SensitivityHit { kind, hint });
        }
    };
    if text.contains("-----BEGIN") && text.contains("PRIVATE KEY") {
        push("private-key", "PEM private key block");
    }
    if text.contains("AKIA") || text.contains("ASIA") {
        push("aws-access-key", "AWS access-key id prefix");
    }
    if text.contains("sk-ant-") || contains_token(text, "sk-", 20) {
        push("api-key", "secret API key (sk-...)");
    }
    if ["ghp_", "gho_", "ghs_", "github_pat_"]
        .iter()
        .any(|p| text.contains(p))
    {
        push("github-token", "GitHub token");
    }
    if ["xoxb-", "xoxp-", "xoxa-"].iter().any(|p| text.contains(p)) {
        push("slack-token", "Slack token");
    }
    if contains_token(text, "AIza", 30) {
        push("google-api-key", "Google API key");
    }
    if has_credential_assignment(text) {
        push("credential", "password / secret assignment");
    }
    hits
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WsTab {
    pub kind: String, // "session" | "file"
    #[serde(rename = "ref")]
    pub r#ref: String,
    /// Preview (transient, italic) tab — replaced by the next preview open in its
    /// group. Must exist here or serde strips it from persisted layouts.
    #[serde(default)]
    pub preview: bool,
    /// Owning project, set ONLY when this tab borrows a session from ANOTHER project so
    /// two projects can sit side by side in one set of panes. `None` means "the project
    /// whose layout this is", which is what every tab written before the feature is — so
    /// old state files load unchanged. Skipped when absent so new state files do not grow
    /// a null on every tab.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EditorGroup {
    pub id: String,
    #[serde(default)]
    pub tabs: Vec<WsTab>,
    #[serde(default)]
    pub active_ref: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLayout {
    #[serde(default)]
    pub groups: Vec<EditorGroup>,
    #[serde(default)]
    pub active_group_id: Option<String>,
    #[serde(default)]
    pub weights: Vec<f64>,
    /// The pane grid: a tree of splits whose leaves are group ids. Kept as loose JSON on
    /// purpose. Only the frontend walks it (`src/grid.ts`, which repairs or ignores a bad
    /// one); a typed recursive enum here would be one more way for `state.json` to fail to
    /// parse, and a store that fails to parse costs every running session (the orphan
    /// sweep). Absent means one row of `groups`, and it is skipped when absent so a layout
    /// with no vertical split is what an older build writes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid: Option<serde_json::Value>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub sessions: Vec<Session>,
    #[serde(default)]
    pub layout: Option<ProjectLayout>,
    /// Per-agent default account for sessions in this project (agent -> account id). A new
    /// session with no explicit account and this project's agent inherits it, ahead of the
    /// global default. Empty = inherit the global default. `#[serde(default)]` so legacy
    /// state (no field) loads. See the multi-account design doc.
    #[serde(default)]
    pub default_accounts: HashMap<AgentId, String>,
    /// Whether this project's task board has been opened at least once. Gates the fleet MCP
    /// server (and `task_*` tools) into every session spawned for this project -- not just
    /// Conductor/mission/mailbox sessions -- once a human has opened the board (`list_board`
    /// flips this on). `#[serde(default)]` so legacy state (no field) loads as `false`.
    #[serde(default)]
    pub board_enabled: bool,
    /// This project's routing overrides (task kind -> fallback chain). SPARSE: only the
    /// kinds actually overridden are stored, so everything else keeps inheriting the global
    /// scope and the built-in defaults -- including later improvements to them. Empty =
    /// inherit everything. See routing.rs.
    #[serde(default)]
    pub routes: crate::routing::AgentRoutes,
    /// Profile this project belongs to (sidebar visibility filter). `None` = the implicit
    /// Default profile. Assigned at creation from the active profile; a dangling id (its
    /// profile was removed) renders under Default. `#[serde(default)]` so legacy state loads.
    #[serde(default)]
    pub profile_id: Option<String>,
    /// A user-CHOSEN accent colour (CSS colour string). `None` = not chosen, and the
    /// frontend derives one (or none, with auto-colouring off). Only a colour the user
    /// picked becomes state — the derived accent stays derived (see layout.ts).
    #[serde(default)]
    pub color: Option<String>,
    /// The product (a sidebar group of projects) this project is under. `None` = loose,
    /// and then the key is not written at all, so a state.json with no products in use is
    /// byte-for-byte what an older build writes. An id naming no record in `products` is
    /// drawn as loose (the frontend's rule), never hidden.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub product_id: Option<String>,
}

/// A product: a named, coloured group of projects in the sidebar. Grouping only — it has
/// no sessions, no chat and no folder of its own. It has no position either: it is drawn
/// where its first member sits in `projects`, so there is one order, not two.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Product {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub color: Option<String>,
    /// The profile it was made in. Only decides where an EMPTY product shows; one with
    /// members shows wherever a member does.
    #[serde(default)]
    pub profile_id: Option<String>,
}

/// A named sidebar workspace (profiles MVP, 2026-08-27): the sidebar shows only the
/// projects and root chats whose `profile_id` matches the active profile. A visibility
/// filter, NOT an isolation boundary — hidden sessions keep running. The Default profile
/// is implicit (`profile_id == None`) and never stored as a record.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
}

/// A root-level chat: a headless, read-only `claude -p` conversation that lives above all
/// projects (design doc 2026-08-26). `id` doubles as the pinned Claude session id — the
/// first send uses `--session-id <id>`, later sends `--resume <id>` — so there is no
/// separate captured session id.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RootChat {
    pub id: String,
    pub title: String,
    /// Registered account whose config dir holds this chat's transcript. Pinned at
    /// creation (the global Claude default at that moment) and never rebound — switching
    /// would orphan the resume chain. None = the default `~/.claude` tree.
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub created_at: u64,
    /// Same semantics as `Project::profile_id`: the profile this chat is visible under.
    #[serde(default)]
    pub profile_id: Option<String>,
    /// Which projects this chat is about (`ChatScope`). None = every project, which is
    /// what every chat made before scopes existed means.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<ChatScope>,
    /// A phone has driven this chat. Sticky: such a chat never reads a private session,
    /// whatever private mode says, because the phone link refuses private sessions
    /// everywhere else and a chat must not become the way around that.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub phone: bool,
    /// Which agent runs the turns: Claude (`claude -p`) or Antigravity (`agy` print mode).
    /// Fixed at creation -- the two keep their history in different stores, so switching
    /// would orphan the conversation. Anything but `antigravity` runs as Claude.
    #[serde(default, skip_serializing_if = "is_claude")]
    pub agent: AgentId,
    /// `--model` for every turn (an alias or a full id). None = the agent's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// `--effort` for every turn (low|medium|high|xhigh|max). None = the agent's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// Deep research: effort raised to at least `high` and a research brief in the charter.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub research: bool,
    /// User-scope MCP servers (names from the profile's `.claude.json`) this chat loads
    /// beside Conduit's own. Claude chats only.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mcps: Vec<String>,
    /// An Antigravity chat's own conversation id, captured from its first turn's `init`
    /// event and replayed as `--conversation`. Claude chats resume by `id` instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agy_conversation_id: Option<String>,
    /// This chat has read a private (silo / local-only) session through root MCP -- or a
    /// chat that had. Sticky: the content is in its transcript for good, so a REMOTE phone
    /// never lists, reads, drives or streams it again (the phone link refuses private
    /// sessions everywhere, and a desktop chat must not be the way around that).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub peeked_private: bool,
}

fn is_claude(a: &AgentId) -> bool {
    *a == AgentId::Claude
}

/// What a new root chat runs with (see the matching `RootChat` fields).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RootChatOptions {
    pub agent: AgentId,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub research: bool,
    pub mcps: Vec<String>,
}

/// The projects a root chat may see and act on: the union of whole profiles and single
/// projects. `all_profiles` is everything. An empty scope sees nothing.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatScope {
    #[serde(default)]
    pub all_profiles: bool,
    /// Profile ids; `null` is the Default profile.
    #[serde(default)]
    pub profiles: Vec<Option<String>>,
    /// Project ids added one by one.
    #[serde(default)]
    pub projects: Vec<String>,
}

/// Is `project` inside `scope`? `known` = the profile ids that exist: a project pointing at
/// a deleted profile counts as Default, the same normalization `sessions_for_profile` uses.
pub fn project_in_scope(
    scope: Option<&ChatScope>,
    project: &Project,
    known: &HashSet<String>,
) -> bool {
    let Some(scope) = scope else {
        return true;
    };
    if scope.all_profiles || scope.projects.contains(&project.id) {
        return true;
    }
    let profile = project.profile_id.clone().filter(|id| known.contains(id));
    scope
        .profiles
        .iter()
        .any(|p| p.clone().filter(|id| known.contains(id)) == profile)
}

/// A registered agent account: a profile dir that holds its own credentials (a `.claude`
/// dir, whose profile root may ALSO carry a `.gemini/antigravity-cli` agy login). Selecting
/// it for a session redirects that agent's config at spawn (see `ProviderAdapter::account_env`).
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub label: String,
    pub config_dir: String,
    /// Which agents this account is signed in for (drives assignment eligibility + the usage
    /// bar). Auto-detected from the profile on add/discover, user-editable. Empty on legacy
    /// state is normalized to `[Claude]` at load. See `detect_account_agents`.
    #[serde(default)]
    pub agents: Vec<AgentId>,
}

/// Which agents an account profile is auto-tagged for on add/discover. We deliberately
/// auto-tag **Claude only**: a `.claude` dir is reliable proof of a Claude profile, but a
/// sibling `.gemini/antigravity-cli` dir is NOT proof the user has an agy account signed in
/// there -- Conduit writes exactly that directory itself when agy usage tracking is enabled
/// (the status-line helper). Auto-tagging on it produced wrong "agy in Personal" tags, so
/// Antigravity is left for the user to tag explicitly in Settings -> Agent accounts. agy has
/// no plaintext credential file to detect against (its login lives in the OS keyring).
pub fn detect_account_agents(_config_dir: &str) -> Vec<AgentId> {
    vec![AgentId::Claude]
}

/// Opt-in trust-boundary settings (Feature 4). `private_mode` switches only the clearance
/// ceiling (`may_read_session`): a session's silo and local_only flags apply whether it is on
/// or off. A siloed session is never readable by another and never streams to a phone; a
/// local-only session must run on a local endpoint.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrustSettings {
    #[serde(default)]
    pub private_mode: bool,
}

/// Endpoint settings for ONE agent: route its sessions at a chosen OpenAI-compatible
/// endpoint — a local/self-hosted server (Ollama, LM Studio, vLLM, llama.cpp, OpenWebUI),
/// a cloud aggregator (OpenRouter), or a custom URL. Non-secret and persisted in
/// state.json; the API key is deliberately NOT here — it lives only in
/// `Store::provider_key` and reaches the child solely through its process env at spawn.
///
/// This was `OpenCodeSettings`, one global slot for one agent. The shape is byte-identical
/// on the wire so existing `state.json` files keep parsing (see `PersistState::opencode`),
/// and the alias below keeps the old name working for OpenCode's own call sites.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSettings {
    /// Master switch. Off = the agent spawns untouched (its own config applies).
    #[serde(default)]
    pub enabled: bool,
    /// Preset id: "ollama" | "lmstudio" | "vllm" | "llamacpp" | "openwebui" |
    /// "openrouter" | "custom". Only affects labels and how models are listed; the spawn
    /// config is uniform.
    #[serde(default)]
    pub preset: String,
    /// Full OpenAI-compatible base URL (e.g. http://localhost:11434/v1).
    #[serde(default)]
    pub base_url: String,
    /// Model id exactly as the server reports it (e.g. "qwen3:30b-a3b").
    #[serde(default)]
    pub model: String,
    /// Optional per-model limits forwarded to OpenCode ("limit": {context, output}).
    #[serde(default)]
    pub context_limit: Option<u32>,
    #[serde(default)]
    pub output_limit: Option<u32>,
    /// Allowlist the injected provider (`enabled_providers: ["conduit"]`) so the agent
    /// cannot fall back to other providers even if it has credentials for them.
    ///
    /// The wire name stays `pinLocal` although the meaning widened to "use only this
    /// endpoint" (under OpenRouter it pins a cloud aggregator, not a local server).
    /// Renaming the key would silently reset the setting for everyone who had it on.
    #[serde(default)]
    pub pin_local: bool,
}

/// The old name, kept so OpenCode's own call sites read as they did.
pub type OpenCodeSettings = ProviderSettings;

/// Presets that are genuinely LOCAL inference, i.e. no request leaves the machine.
/// `openrouter` and `custom` are deliberately absent: a custom URL may point anywhere,
/// and treating "the user typed a URL" as local is how a siloed session would get
/// quietly routed through a cloud aggregator.
pub const LOCAL_PRESETS: &[&str] = &["ollama", "lmstudio", "vllm", "llamacpp", "openwebui"];

impl ProviderSettings {
    /// Whether this endpoint keeps inference on the machine. This is what a `local_only`
    /// session checks (private mode or not) — NOT `enabled`, and NOT `pin_local`, which only
    /// says "don't fall back elsewhere" and is equally true of a cloud aggregator.
    pub fn is_local(&self) -> bool {
        LOCAL_PRESETS.contains(&self.preset.as_str())
    }

    /// Enough to build a spawn config from: a switch that is on, and both halves of the
    /// route present. An `enabled` block with no model is not a half-configured route to
    /// guess at — the agent spawns untouched instead.
    pub fn is_ready(&self) -> bool {
        self.enabled && !self.base_url.trim().is_empty() && !self.model.trim().is_empty()
    }
}

/// Root of state.json. Was a bare `Vec<Project>`; promoted to an object so the account
/// registry persists alongside projects. Legacy array files migrate on load.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersistState {
    #[serde(default)]
    pub projects: Vec<Project>,
    #[serde(default)]
    pub accounts: Vec<Account>,
    /// Legacy single global default (pre-multi-agent). Kept so an older Conduit still reads a
    /// default, and so new state migrates it into `default_accounts[Claude]` on load. On save
    /// it mirrors `default_accounts[Claude]`.
    #[serde(default)]
    pub default_account: Option<String>,
    /// Per-agent global default account (agent -> account id). Source of truth going forward.
    #[serde(default)]
    pub default_accounts: HashMap<AgentId, String>,
    #[serde(default)]
    pub trust: TrustSettings,
    /// Legacy single slot (pre-multi-agent providers). Kept so an older Conduit still
    /// finds OpenCode's endpoint where it left it, and so new state migrates it into
    /// `agent_providers[OpenCode]` on load. On save it mirrors that entry -- the same
    /// contract `default_account` has with `default_accounts[Claude]`.
    #[serde(default)]
    pub opencode: OpenCodeSettings,
    /// Per-agent ACTIVE endpoint (agent -> settings): what a new session spawns on.
    #[serde(default)]
    pub agent_providers: HashMap<AgentId, ProviderSettings>,
    /// Every endpoint configured for an agent, the active one included.
    ///
    /// One active endpoint was not enough to switch PROVIDER mid-session: an agent's own
    /// `/model --provider` can only reach providers already present in its config, so a
    /// session that launched against Ollama could never be moved to OpenRouter without a
    /// restart -- which is exactly the context loss live switching exists to avoid. The
    /// pool is what Conduit writes into the agent's config so every one of them resolves.
    ///
    /// `#[serde(default)]`, and seeded from `agent_providers` on load, so a state.json
    /// written before the pool existed keeps working and gains a one-entry pool.
    #[serde(default)]
    pub agent_endpoints: HashMap<AgentId, Vec<ProviderSettings>>,
    #[serde(default)]
    pub plugins: Vec<crate::plugins::PluginRecord>,
    #[serde(default)]
    pub root_chats: Vec<RootChat>,
    /// Global routing overrides, layered over the built-in defaults and under any project's.
    #[serde(default)]
    pub routes: crate::routing::AgentRoutes,
    #[serde(
        default,
        deserialize_with = "crate::orchestration_policy::deserialize_persisted_safe"
    )]
    pub orchestration_policy: crate::orchestration_policy::PolicyDocument,
    #[serde(default)]
    pub profiles: Vec<Profile>,
    /// Sidebar groups of projects. `#[serde(default)]`: absent in every older state.json.
    #[serde(default)]
    pub products: Vec<Product>,
    /// The profile the sidebar was last filtered to; restored on launch. None = Default.
    #[serde(default)]
    pub active_profile_id: Option<String>,
}

pub struct Store {
    projects: Mutex<Vec<Project>>,
    accounts: Mutex<Vec<Account>>,
    /// Per-agent global default account. Replaces the single `default_account`; that legacy
    /// field is migrated in on load and mirrored out (as the Claude slot) on save.
    default_accounts: Mutex<HashMap<AgentId, String>>,
    trust: Mutex<TrustSettings>,
    agent_providers: Mutex<HashMap<AgentId, ProviderSettings>>,
    agent_endpoints: Mutex<HashMap<AgentId, Vec<ProviderSettings>>>,
    plugins: Mutex<Vec<crate::plugins::PluginRecord>>,
    root_chats: Mutex<Vec<RootChat>>,
    routes: Mutex<crate::routing::AgentRoutes>,
    orchestration_policy: Mutex<crate::orchestration_policy::PolicyDocument>,
    policy_write: Mutex<()>,
    profiles: Mutex<Vec<Profile>>,
    products: Mutex<Vec<Product>>,
    active_profile_id: Mutex<Option<String>>,
    /// The local-endpoint API key, held in memory for the app's lifetime only. Never part
    /// of `PersistState`/`save()`, never logged; injected into the child's env at spawn.
    /// Keyed per (agent, BASE URL) via `key_slot`, not per agent. An agent's pool routinely
    /// holds a keyed cloud endpoint beside a keyless local one, and may hold two cloud
    /// endpoints with two different keys; collapsing them onto the agent would hand one
    /// endpoint's key to another, which surfaces as an unexplainable 401. The URL is the
    /// identity because an endpoint IS its URL -- the preset is only a label.
    provider_keys: Mutex<HashMap<(AgentId, String), String>>,
    save_path: PathBuf,
    /// Callback fired after every successful persisted store write. Used to emit broadcast
    /// events to all windows (e.g., `store-saved`). Never persisted, only set at startup.
    on_save: OnceLock<Box<dyn Fn() + Send + Sync>>,
    /// Bumped after every successful persisted write: a cheap "did anything change" the
    /// mobile bridge polls to push a fresh project list (a phone delete, a desktop rename).
    saves: AtomicU64,
}

/// A read-only view of the project that owns a given Conductor, plus its sessions.
/// Used by the fleet MCP server to answer `fleet_list` / scope `fleet_spawn`.
pub struct FleetSnapshot {
    pub project_id: String,
    pub project_path: String,
    pub sessions: Vec<Session>,
}

/// Conduit's data directory, honoring the CONDUIT_DATA_DIR_NAME override so a
/// dev/test build can run alongside the installed app. Creates it if missing.
pub fn data_dir() -> PathBuf {
    let dir_name =
        std::env::var("CONDUIT_DATA_DIR_NAME").unwrap_or_else(|_| "ConduitTauri".to_string());
    let base = dirs::data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join(dir_name);
    let _ = fs::create_dir_all(&base);
    base
}

/// Push a discovery candidate for `dir` if it is an existing directory not already
/// registered or listed. Used by `Store::discover_accounts`.
fn push_candidate(out: &mut Vec<Account>, registered: &[String], label: &str, dir: PathBuf) {
    if !dir.is_dir() {
        return;
    }
    let config_dir = dir.to_string_lossy().into_owned();
    if registered.iter().any(|r| r == &config_dir) || out.iter().any(|a| a.config_dir == config_dir)
    {
        return;
    }
    out.push(Account {
        id: Uuid::new_v4().to_string(),
        label: label.to_string(),
        agents: detect_account_agents(&config_dir),
        config_dir,
    });
}

/// Push `dir` as a discovery candidate if it is a Claude profile, labeled from `dir`'s own
/// folder name (".claude-personal" -> "Personal"). Two layouts count:
/// - HOME-redirect: `dir` holds a `.claude` subdirectory (a `claude-personal` launcher that
///   sets HOME). The candidate is that inner `.claude`.
/// - Flat `CLAUDE_CONFIG_DIR`: `dir` itself holds `.claude.json` directly (an alias like
///   `CLAUDE_CONFIG_DIR=~/.claude-arlo claude`). The candidate is `dir`, which
///   `agent::claude_profile_env` maps back to `CLAUDE_CONFIG_DIR` because it is not named
///   `.claude`.
fn scan_profile_dir(out: &mut Vec<Account>, registered: &[String], dir: &std::path::Path) {
    let inner = dir.join(".claude");
    let candidate = if inner.is_dir() {
        inner
    } else if dir.file_name().and_then(|f| f.to_str()) != Some(".claude")
        && dir.join(".claude.json").is_file()
    {
        dir.to_path_buf()
    } else {
        return;
    };
    let label = dir
        .file_name()
        .and_then(|f| f.to_str())
        .map(pretty_label)
        .unwrap_or_else(|| "Account".to_string());
    push_candidate(out, registered, &label, candidate);
}

/// Turn a split-profile folder name (".claude-personal", "claude-work", ...) into a short
/// human label ("Personal", "Work"). Falls back to "Account".
fn pretty_label(profile: &str) -> String {
    let s = profile
        .trim_start_matches('.')
        .trim_start_matches("claude-")
        .trim_start_matches("claude")
        .trim_matches(|c| c == '-' || c == '_');
    if s.is_empty() {
        return "Account".to_string();
    }
    let mut chars = s.chars();
    match chars.next() {
        Some(f) => f.to_uppercase().collect::<String>() + chars.as_str(),
        None => "Account".to_string(),
    }
}

/// How stale the rolling `state.json.bak` may get before `save` refreshes it. Long enough
/// that a burst of saves costs one extra copy, short enough that a restore loses minutes.
const BACKUP_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(5 * 60);

/// Parse a persisted state document: the current object shape, else the legacy bare
/// `Vec<Project>` array (rewritten to the object shape on the next save). An array can't
/// deserialize into a struct and vice-versa, so the two branches are unambiguous.
fn parse_state(data: &[u8]) -> Option<PersistState> {
    serde_json::from_slice::<PersistState>(data)
        .ok()
        .or_else(|| {
            serde_json::from_slice::<Vec<Project>>(data)
                .ok()
                .map(|projects| PersistState {
                    projects,
                    ..Default::default()
                })
        })
}

/// Load state.json, falling back to the rolling backup when it EXISTS but will not parse.
///
/// An unparseable store loads as an EMPTY one, and an empty store is how the startup orphan
/// sweep comes to kill every live tmux session (see CLAUDE.md, "Where session persistence's
/// safety net lives") -- the backup is the difference between losing the last few minutes of
/// edits and losing every project, session and running agent. A missing state.json is a
/// first launch, not damage, and never consults the backup.
fn load_state(save_path: &std::path::Path) -> PersistState {
    fs::read(save_path)
        .ok()
        .and_then(|data| parse_state(&data))
        .or_else(|| {
            if !save_path.exists() {
                return None;
            }
            let bak = backup_path(save_path);
            let restored = fs::read(&bak).ok().and_then(|data| parse_state(&data));
            if restored.is_some() {
                crate::diag::warn(
                    "store",
                    format!("state.json is unreadable; restored from {}", bak.display()),
                );
            }
            restored
        })
        .unwrap_or_default()
}

fn backup_path(save_path: &std::path::Path) -> PathBuf {
    save_path.with_extension("json.bak")
}

fn write_synced(path: &std::path::Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut f = fs::File::create(path)?;
    f.write_all(data)?;
    f.sync_all()
}

/// Copy the CURRENT state.json (the last good save, about to be replaced) to the rolling
/// backup when the backup is missing or older than [`BACKUP_MAX_AGE`]. Only a document that
/// parses is ever promoted, so a corrupt state.json can never overwrite a good backup.
fn rotate_backup(save_path: &std::path::Path) {
    let bak = backup_path(save_path);
    let fresh = fs::metadata(&bak)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|age| age < BACKUP_MAX_AGE);
    if fresh {
        return;
    }
    let Ok(current) = fs::read(save_path) else {
        return;
    };
    if parse_state(&current).is_none() {
        return;
    }
    if let Err(e) = write_synced(&bak, &current) {
        crate::diag::warn("store", format!("failed to refresh state backup: {e}"));
    }
}

/// Give every agent that has an ACTIVE endpoint at least that one endpoint in its pool.
///
/// A `state.json` written before the pool existed carries a configured active endpoint and
/// no pool at all. Without this the endpoints list would render empty beside a session that
/// is demonstrably talking to something, and the first pool write would drop the endpoint
/// the user is actually on.
///
/// An agent that already HAS a pool is left alone -- newer state wins, exactly as
/// `adopt_legacy_opencode` below does and for the same reason: a migration that overwrites
/// is a migration that silently unconfigures someone.
///
/// Pure so it can be tested; `Store::new` reads `data_dir()` and cannot be pointed at a
/// fixture.
fn seed_endpoint_pool(
    mut pool: HashMap<AgentId, Vec<ProviderSettings>>,
    active: &HashMap<AgentId, ProviderSettings>,
) -> HashMap<AgentId, Vec<ProviderSettings>> {
    for (agent, settings) in active {
        // An unconfigured slot is not an endpoint. Seeding it would put a blank row in the
        // list for every agent the user has never set up.
        if settings.base_url.trim().is_empty() {
            continue;
        }
        pool.entry(*agent).or_insert_with(|| vec![settings.clone()]);
    }
    pool
}

/// The `provider_keys` map key: an endpoint is identified by its agent AND its URL.
/// See that field's own comment for why neither half alone will do. The URL is trimmed so
/// a key stored from a padded paste and a later lookup agree.
fn key_slot(agent: AgentId, base_url: &str) -> (AgentId, String) {
    (agent, base_url.trim().to_string())
}

/// Fold the legacy single `opencode` slot into the per-agent endpoint map.
///
/// A `state.json` written before per-agent endpoints carries only `opencode`. Dropping it
/// would silently unconfigure the user's endpoint on upgrade -- their OpenCode sessions
/// would quietly go back to whatever the cloud default is, with no message. Newer state
/// wins: an `agent_providers` that already names OpenCode is left alone, exactly as the
/// `default_account` -> `default_accounts[Claude]` migration beside it does.
///
/// Pure so it can be tested; `Store::new` reads `data_dir()` and cannot be pointed at a
/// fixture.
fn adopt_legacy_opencode(
    mut per_agent: HashMap<AgentId, ProviderSettings>,
    legacy: ProviderSettings,
) -> HashMap<AgentId, ProviderSettings> {
    per_agent.entry(AgentId::OpenCode).or_insert(legacy);
    per_agent
}

/// Windows paths are case-insensitive and may use either separator. Mirrors
/// `WINDOWS_PATH` in `src/cliOpen.ts`.
fn is_windows_path(p: &str) -> bool {
    let b = p.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
}

/// Rust port of `normalize` in `src/cliOpen.ts`: trims, then for a Windows-shaped path
/// unifies separators and lowercases, then strips trailing separators (never reducing a
/// root to the empty string). `project_profile_for_path` calls this on BOTH sides of the
/// comparison -- a project's own stored path is exactly as likely to carry a trailing
/// slash as the CLI's argument is.
fn normalize_cli_path(path: &str) -> String {
    let mut p = path.trim().to_string();
    if p.is_empty() {
        return p;
    }
    if is_windows_path(&p) {
        p = p.replace('\\', "/").to_lowercase();
    }
    while p.len() > 1 && (p.ends_with('/') || p.ends_with('\\')) {
        p.pop();
    }
    p
}

impl Store {
    pub fn new() -> Self {
        let save_path = data_dir().join("state.json");

        let state = load_state(&save_path);

        // Normalize legacy accounts: an account persisted before the `agents` tag existed gets
        // its set detected from disk (falling back to [Claude]) so it is eligible for the right
        // agents in the UI/resolver.
        let mut accounts = state.accounts;
        for a in accounts.iter_mut() {
            if a.agents.is_empty() {
                a.agents = detect_account_agents(&a.config_dir);
            }
        }

        // Migrate the legacy single default into the per-agent map's Claude slot, unless the
        // new map already carries one (newer state wins).
        let mut default_accounts = state.default_accounts;
        if let Some(legacy) = state.default_account {
            default_accounts.entry(AgentId::Claude).or_insert(legacy);
        }

        Store {
            projects: Mutex::new(state.projects),
            accounts: Mutex::new(accounts),
            default_accounts: Mutex::new(default_accounts),
            trust: Mutex::new(state.trust),
            agent_providers: Mutex::new(adopt_legacy_opencode(
                state.agent_providers.clone(),
                state.opencode.clone(),
            )),
            agent_endpoints: Mutex::new(seed_endpoint_pool(
                state.agent_endpoints,
                &adopt_legacy_opencode(state.agent_providers, state.opencode),
            )),
            plugins: Mutex::new(state.plugins),
            root_chats: Mutex::new(state.root_chats),
            routes: Mutex::new(state.routes),
            orchestration_policy: Mutex::new(state.orchestration_policy),
            policy_write: Mutex::new(()),
            profiles: Mutex::new(state.profiles),
            products: Mutex::new(state.products),
            active_profile_id: Mutex::new(state.active_profile_id),
            provider_keys: Mutex::new(HashMap::new()),
            save_path,
            on_save: OnceLock::new(),
            saves: AtomicU64::new(0),
        }
    }

    pub fn set_on_save(&self, f: Box<dyn Fn() + Send + Sync>) {
        let _ = self.on_save.set(f);
    }

    /// How many successful persisted writes this run has made (see `saves`).
    pub fn save_generation(&self) -> u64 {
        self.saves.load(Ordering::SeqCst)
    }

    fn save(&self, projects: &[Project]) -> bool {
        // Atomic write: serialize, write a temp file, then rename over the target so
        // a crash mid-write can't corrupt state.json. Errors are surfaced to stderr.
        // Assemble the full persisted object (projects + account registry); the caller
        // already holds the projects lock, so lock only the other two mutexes here.
        let default_accounts = self
            .default_accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        // ONE lock, read once. Locking `agent_providers` twice inside the struct literal
        // below would SELF-DEADLOCK: a `MutexGuard` temporary lives until the end of the
        // enclosing statement, so the first guard is still held when the second `.lock()`
        // runs, and `std::sync::Mutex` is not reentrant. That hung every test that saves.
        let agent_providers = self
            .agent_providers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        // Read into a local for the reason given just above: a `.lock()` inside the struct
        // literal would still be held when the next one runs.
        let agent_endpoints = self
            .agent_endpoints
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let state = PersistState {
            projects: projects.to_vec(),
            accounts: self
                .accounts
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
            // Mirror the Claude slot into the legacy field so an older Conduit still reads a
            // default; `default_accounts` is the source of truth.
            default_account: default_accounts.get(&AgentId::Claude).cloned(),
            default_accounts,
            trust: self.trust.lock().unwrap_or_else(|e| e.into_inner()).clone(),
            routes: self
                .routes
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
            // Mirror OpenCode's entry into the legacy slot so an older Conduit still
            // finds its endpoint; `agent_providers` is the source of truth. Written first
            // so the borrow ends before the move on the next line.
            opencode: agent_providers
                .get(&AgentId::OpenCode)
                .cloned()
                .unwrap_or_default(),
            agent_providers,
            agent_endpoints,
            orchestration_policy: self
                .orchestration_policy
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
            plugins: self
                .plugins
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
            root_chats: self
                .root_chats
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
            profiles: self
                .profiles
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
            products: self
                .products
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
            active_profile_id: self
                .active_profile_id
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
        };
        let data = match serde_json::to_vec_pretty(&state) {
            Ok(d) => d,
            Err(e) => {
                crate::diag::error("store", format!("failed to serialize state: {e}"));
                return false;
            }
        };
        let tmp = self.save_path.with_extension("json.tmp");
        // Flushed to disk BEFORE the rename: without the fsync a kernel panic or power loss
        // can land the rename ahead of the data and leave a zero-length state.json.
        if let Err(e) = write_synced(&tmp, &data) {
            crate::diag::error("store", format!("failed to write state: {e}"));
            return false;
        }
        rotate_backup(&self.save_path);
        // Rename over the target. On Windows a transient lock (AV scan / Search indexer /
        // sync client) can make this fail with ERROR_SHARING_VIOLATION even though a POSIX
        // rename-over-open never does; retry briefly before giving up. macOS/Linux keep the
        // single-rename path so their behavior is unchanged.
        let mut success = false;
        #[cfg(windows)]
        {
            for attempt in 0..10 {
                match fs::rename(&tmp, &self.save_path) {
                    Ok(()) => {
                        success = true;
                        break;
                    }
                    Err(e) => {
                        if attempt == 9 {
                            let _ = fs::remove_file(&tmp);
                            crate::diag::error(
                                "store",
                                format!("failed to persist state after retries: {e}"),
                            );
                        } else {
                            std::thread::sleep(std::time::Duration::from_millis(20));
                        }
                    }
                }
            }
        }
        #[cfg(not(windows))]
        {
            if let Err(e) = fs::rename(&tmp, &self.save_path) {
                crate::diag::error("store", format!("failed to persist state: {e}"));
            } else {
                success = true;
            }
        }
        if success {
            self.saves.fetch_add(1, Ordering::SeqCst);
            if let Some(f) = self.on_save.get() {
                f();
            }
        }
        success
    }

    pub fn list(&self) -> Vec<Project> {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn add_project(&self, path: String, profile_id: Option<String>) -> Project {
        let name = PathBuf::from(&path)
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.clone());
        let project = Project {
            id: Uuid::new_v4().to_string(),
            name,
            path,
            sessions: Vec::new(),
            layout: None,
            default_accounts: HashMap::new(),
            board_enabled: false,
            routes: Default::default(),
            // Stamped from the caller's argument, not the global -- a project created
            // from a secondary profile window must belong to THAT window's profile even
            // if another window has since changed the global active profile.
            profile_id,
            color: None,
            product_id: None,
        };
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        projects.push(project.clone());
        self.save(&projects);
        project
    }

    pub fn remove_project(&self, project_id: &str) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        projects.retain(|p| p.id != project_id);
        self.save(&projects);
    }

    /// Session ids of every project belonging to `profile` (dangling ids = Default).
    ///
    /// Same normalization `Project.profile_id` gets everywhere else it's read: a profile
    /// id that no longer names a record in `profiles` folds back to Default (`None`)
    /// rather than forming its own orphan bucket, so a project stranded by something
    /// other than `remove_profile` (which clears the field itself) still matches
    /// `sessions_for_profile(&None)`.
    pub fn sessions_for_profile(&self, profile: &Option<String>) -> Vec<String> {
        let known: HashSet<String> = self.list_profiles().into_iter().map(|p| p.id).collect();
        let normalize = |id: &Option<String>| id.clone().filter(|i| known.contains(i));
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|p| normalize(&p.profile_id) == normalize(profile))
            .flat_map(|p| p.sessions.iter().map(|s| s.id.clone()))
            .collect()
    }

    /// Rust port of `matchProjectByPath` (`src/cliOpen.ts`): an EXACT match after
    /// normalization, never a prefix/subdirectory containment rule -- a project's path
    /// never matches one of its own children (`is_child` is a different question this
    /// function does not answer). Outer `None` = no open project owns `path` (the
    /// cli-open sink then falls back to the focused window); inner `Option<String>` is
    /// that project's profile, normalized against `list_profiles()` the same way
    /// `sessions_for_profile` normalizes a dangling id to Default -- so the result is
    /// directly usable by `WindowRegistry::label_for`.
    pub fn project_profile_for_path(&self, path: &str) -> Option<Option<String>> {
        let want = normalize_cli_path(path);
        if want.is_empty() || want == "/" {
            return None;
        }
        // Lock order matches `sessions_for_profile`: `list_profiles()` first (and
        // dropped), then `projects`.
        let known: HashSet<String> = self.list_profiles().into_iter().map(|p| p.id).collect();
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let profile_id = projects
            .iter()
            .find(|p| normalize_cli_path(&p.path) == want)?
            .profile_id
            .clone();
        Some(profile_id.filter(|id| known.contains(id)))
    }

    // ---- Root chats -----------------------------------------------------------------
    // Lock order: mutate `root_chats`, DROP that lock, then take `projects` for `save()`
    // — save() locks accounts/default_accounts/etc. internally and must never run while
    // the caller still holds `root_chats` (matches how the account methods sequence).

    pub fn list_root_chats(&self) -> Vec<RootChat> {
        self.root_chats
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn add_root_chat(&self, profile_id: Option<String>) -> RootChat {
        self.add_root_chat_with(profile_id, None, false)
    }

    /// A new chat with a scope, and whether a phone created it (see `RootChat::phone`).
    pub fn add_root_chat_with(
        &self,
        profile_id: Option<String>,
        scope: Option<ChatScope>,
        phone: bool,
    ) -> RootChat {
        self.add_root_chat_opts(profile_id, scope, phone, RootChatOptions::default())
    }

    /// A new chat with its agent, model, effort, research and MCP choices. The account is
    /// the CHAT'S AGENT's global default at this moment (an Antigravity chat's history lives
    /// under the agy login's home, not Claude's).
    pub fn add_root_chat_opts(
        &self,
        profile_id: Option<String>,
        scope: Option<ChatScope>,
        phone: bool,
        opts: RootChatOptions,
    ) -> RootChat {
        let agent = if opts.agent == AgentId::Antigravity {
            AgentId::Antigravity
        } else {
            AgentId::Claude
        };
        let account_id = self
            .default_accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&agent)
            .cloned();
        let chat = RootChat {
            id: Uuid::new_v4().to_string(),
            title: "New Chat".to_string(),
            account_id,
            created_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0),
            // Stamped from the caller's argument, not the global -- see `add_project`.
            profile_id,
            scope,
            phone,
            agent,
            model: opts.model,
            effort: opts.effort,
            research: opts.research,
            mcps: opts.mcps,
            agy_conversation_id: None,
            peeked_private: false,
        };
        self.root_chats
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(chat.clone());
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        self.save(&projects);
        chat
    }

    pub fn rename_root_chat(&self, id: &str, name: &str) -> bool {
        let renamed = {
            let mut chats = self.root_chats.lock().unwrap_or_else(|e| e.into_inner());
            match chats.iter_mut().find(|c| c.id == id) {
                Some(c) => {
                    c.title = name.to_string();
                    true
                }
                None => false,
            }
        };
        if renamed {
            let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
            self.save(&projects);
        }
        renamed
    }

    /// Removes the chat record only. The Claude transcript on disk is deliberately left
    /// alone — it belongs to Claude's own store, and palette search still finds it.
    pub fn remove_root_chat(&self, id: &str) -> bool {
        let removed = {
            let mut chats = self.root_chats.lock().unwrap_or_else(|e| e.into_inner());
            let before = chats.len();
            chats.retain(|c| c.id != id);
            chats.len() != before
        };
        if removed {
            let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
            self.save(&projects);
        }
        removed
    }

    /// Change a chat's scope (None = every project). False if there is no such chat.
    pub fn set_root_chat_scope(&self, id: &str, scope: Option<ChatScope>) -> bool {
        self.update_root_chat(id, |c| c.scope = scope)
    }

    /// Mark a chat as driven from a phone (sticky; see `RootChat::phone`).
    pub fn mark_root_chat_phone(&self, id: &str) {
        self.update_root_chat(id, |c| c.phone = true);
    }

    /// Record that a chat has read private-session content (see `RootChat::peeked_private`).
    /// Saves only on the first mark: `update_root_chat` skips an unchanged chat.
    pub fn mark_root_chat_peeked_private(&self, id: &str) {
        self.update_root_chat(id, |c| c.peeked_private = true);
    }

    /// Change a chat's model / effort / research / MCP choices (each `None` = unchanged;
    /// an empty model or effort clears it). The agent is fixed. Returns the updated chat.
    pub fn set_root_chat_settings(
        &self,
        id: &str,
        model: Option<Option<String>>,
        effort: Option<Option<String>>,
        research: Option<bool>,
        mcps: Option<Vec<String>>,
    ) -> Option<RootChat> {
        let found = self.update_root_chat(id, |c| {
            if let Some(m) = model {
                c.model = m;
            }
            if let Some(e) = effort {
                c.effort = e;
            }
            if let Some(r) = research {
                c.research = r;
            }
            if let Some(m) = mcps {
                c.mcps = m;
            }
        });
        found.then(|| self.root_chat(id)).flatten()
    }

    /// Record an Antigravity chat's conversation id (captured from its first turn).
    pub fn set_root_chat_agy_conversation(&self, id: &str, conversation_id: &str) {
        let cid = conversation_id.to_string();
        self.update_root_chat(id, |c| c.agy_conversation_id = Some(cid));
    }

    fn update_root_chat(&self, id: &str, f: impl FnOnce(&mut RootChat)) -> bool {
        let changed = {
            let mut chats = self.root_chats.lock().unwrap_or_else(|e| e.into_inner());
            match chats.iter_mut().find(|c| c.id == id) {
                Some(c) => {
                    let before = format!("{c:?}");
                    f(c);
                    Some(before != format!("{c:?}"))
                }
                None => None,
            }
        };
        if changed == Some(true) {
            let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
            self.save(&projects);
        }
        changed.is_some()
    }

    /// The projects a chat may see: everything for an unscoped (or unknown) chat.
    pub fn projects_for_chat(&self, chat_id: &str) -> Vec<Project> {
        let scope = self.root_chat(chat_id).and_then(|c| c.scope);
        let known: HashSet<String> = self.list_profiles().into_iter().map(|p| p.id).collect();
        self.list()
            .into_iter()
            .filter(|p| project_in_scope(scope.as_ref(), p, &known))
            .collect()
    }

    pub fn root_chat(&self, id: &str) -> Option<RootChat> {
        self.root_chats
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|c| c.id == id)
            .cloned()
    }

    /// The chat's transcript home: its pinned account's config dir. None = default tree.
    pub fn root_chat_config_dir(&self, id: &str) -> Option<String> {
        let account_id = self.root_chat(id)?.account_id?;
        self.accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|a| a.id == account_id)
            .map(|a| a.config_dir.clone())
    }

    // ---- Profiles ---------------------------------------------------------------------
    // Same lock order rule as root chats: mutate `profiles`/`active_profile_id`, DROP
    // those locks, then take `projects` for `save()`.

    pub fn list_profiles(&self) -> Vec<Profile> {
        self.profiles
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn active_profile(&self) -> Option<String> {
        self.active_profile_id
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn add_profile(&self, name: &str) -> Profile {
        let profile = Profile {
            id: Uuid::new_v4().to_string(),
            name: name.trim().to_string(),
        };
        self.profiles
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(profile.clone());
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        self.save(&projects);
        profile
    }

    /// Rename a profile. False for an unknown id or a name that is empty once trimmed;
    /// nothing is written then. The id is what projects and chats hold, so nothing else
    /// changes.
    pub fn rename_profile(&self, id: &str, name: &str) -> bool {
        let name = name.trim();
        if name.is_empty() {
            return false;
        }
        let renamed = {
            let mut profiles = self.profiles.lock().unwrap_or_else(|e| e.into_inner());
            match profiles.iter_mut().find(|p| p.id == id) {
                Some(p) => {
                    p.name = name.to_string();
                    true
                }
                None => false,
            }
        };
        // Same lock order as the other profile writes: `profiles` dropped, then `projects`.
        if renamed {
            let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
            self.save(&projects);
        }
        renamed
    }

    /// Set (Some) or clear (None = Default) the active profile. An unknown id is refused so
    /// a stale frontend can't filter the sidebar to a profile that no longer exists.
    pub fn set_active_profile(&self, id: Option<String>) -> bool {
        if let Some(ref id) = id {
            let known = self
                .profiles
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .any(|p| &p.id == id);
            if !known {
                return false;
            }
        }
        *self
            .active_profile_id
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = id;
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        self.save(&projects);
        true
    }

    /// Remove a profile record. Its projects and root chats fall back to the Default
    /// profile (their `profile_id` is cleared), and so does the active id if it pointed
    /// here — nothing is ever deleted or hidden by removing a profile.
    pub fn remove_profile(&self, id: &str) -> bool {
        let removed = {
            let mut profiles = self.profiles.lock().unwrap_or_else(|e| e.into_inner());
            let before = profiles.len();
            profiles.retain(|p| p.id != id);
            profiles.len() != before
        };
        if !removed {
            return false;
        }
        {
            let mut active = self
                .active_profile_id
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if active.as_deref() == Some(id) {
                *active = None;
            }
        }
        {
            let mut chats = self.root_chats.lock().unwrap_or_else(|e| e.into_inner());
            for c in chats.iter_mut() {
                if c.profile_id.as_deref() == Some(id) {
                    c.profile_id = None;
                }
            }
        }
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        for p in projects.iter_mut() {
            if p.profile_id.as_deref() == Some(id) {
                p.profile_id = None;
            }
        }
        self.save(&projects);
        true
    }

    // ---- Products: sidebar groups of projects --------------------------------------
    // Lock order: `projects` before `products`, never the reverse. `save` reads `products`
    // while its caller holds `projects`, so a method that held `products` and then waited
    // for `projects` would deadlock against any concurrent save. A method that only needs
    // `products` takes it and DROPS it before touching `projects`.

    pub fn list_products(&self) -> Vec<Product> {
        self.products
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn add_product(&self, name: &str, profile_id: Option<String>) -> Product {
        let product = Product {
            id: Uuid::new_v4().to_string(),
            name: name.trim().to_string(),
            color: None,
            profile_id,
        };
        self.products
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(product.clone());
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        self.save(&projects);
        product
    }

    /// Change one product in place. False when it does not exist or `change` declines.
    fn update_product(&self, id: &str, change: impl FnOnce(&mut Product) -> bool) -> bool {
        let changed = {
            let mut products = self.products.lock().unwrap_or_else(|e| e.into_inner());
            products.iter_mut().find(|p| p.id == id).is_some_and(change)
        };
        if changed {
            let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
            self.save(&projects);
        }
        changed
    }

    /// An empty name is refused: a product is found by its name and nothing else.
    pub fn rename_product(&self, id: &str, name: &str) -> bool {
        let name = name.trim();
        if name.is_empty() {
            return false;
        }
        self.update_product(id, |p| {
            p.name = name.to_string();
            true
        })
    }

    pub fn set_product_color(&self, id: &str, color: Option<String>) -> bool {
        self.update_product(id, |p| {
            p.color = color;
            true
        })
    }

    /// Remove the GROUP. Its projects and their sessions stay, as loose projects.
    pub fn remove_product(&self, id: &str) -> bool {
        let removed = {
            let mut products = self.products.lock().unwrap_or_else(|e| e.into_inner());
            let before = products.len();
            products.retain(|p| p.id != id);
            products.len() != before
        };
        if !removed {
            return false;
        }
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        for p in projects.iter_mut() {
            if p.product_id.as_deref() == Some(id) {
                p.product_id = None;
            }
        }
        self.save(&projects);
        true
    }

    /// Put a project under a product (`Some`) or make it loose (`None`). A product that
    /// does not exist is refused, so a stale window cannot file a project under nothing.
    pub fn set_project_product(&self, project_id: &str, product_id: Option<String>) -> bool {
        // `projects` first, THEN `products`: the order `save` takes them in, and the one
        // that makes the check and the write a single step. Checked before taking
        // `projects`, a product removed in between would be assigned anyway, and
        // `remove_product` (which clears members under `projects`) would already be past it.
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref id) = product_id {
            let known = self
                .products
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .any(|p| &p.id == id);
            if !known {
                return false;
            }
        }
        let Some(project) = projects.iter_mut().find(|p| p.id == project_id) else {
            return false;
        };
        project.product_id = product_id;
        self.save(&projects);
        true
    }

    /// Move several projects as ONE block to just before (or `after`) the project
    /// `anchor`; `None` moves them to the end. The block keeps the order its projects
    /// already have in the list, whatever order `ids` names them in. This is how a
    /// product is dragged: a product has no position of its own, its members do.
    /// False, and nothing moves, when no id is known, or the anchor is unknown or is
    /// itself in the block.
    pub fn move_projects_block(
        &self,
        ids: &[String],
        anchor: Option<&String>,
        after: bool,
    ) -> bool {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        if anchor.is_some_and(|a| ids.contains(a) || !projects.iter().any(|p| &p.id == a)) {
            return false;
        }
        let before: Vec<String> = projects.iter().map(|p| p.id.clone()).collect();
        let (block, mut rest): (Vec<Project>, Vec<Project>) =
            projects.drain(..).partition(|p| ids.contains(&p.id));
        if block.is_empty() {
            *projects = rest;
            return false;
        }
        let at = match anchor {
            // Present: checked above, and it is not in the block.
            Some(a) => {
                rest.iter().position(|p| &p.id == a).unwrap_or(rest.len()) + usize::from(after)
            }
            None => rest.len(),
        };
        rest.splice(at..at, block);
        *projects = rest;
        // Dropped back where it was: no disk write.
        if projects.iter().map(|p| &p.id).ne(before.iter()) {
            self.save(&projects);
        }
        true
    }

    /// Set (Some) or clear (None) a project's user-chosen accent colour.
    pub fn set_project_color(&self, project_id: &str, color: Option<String>) -> bool {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let Some(project) = projects.iter_mut().find(|p| p.id == project_id) else {
            return false;
        };
        project.color = color;
        self.save(&projects);
        true
    }

    /// Rename a project's display label only. Does not touch `path` or anything on disk.
    pub fn rename_project(&self, project_id: &str, name: String) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(project) = projects.iter_mut().find(|p| p.id == project_id) {
            project.name = name;
        }
        self.save(&projects);
    }

    /// Move a project to `to_index` in the sidebar order. `to_index` is the insertion
    /// index in the list WITHOUT the moved project (clamped to the end). Returns false
    /// for an unknown project id.
    pub fn reorder_project(&self, project_id: &str, to_index: usize) -> bool {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let Some(from) = projects.iter().position(|p| p.id == project_id) else {
            return false;
        };
        let project = projects.remove(from);
        let to = to_index.min(projects.len());
        projects.insert(to, project);
        // A no-op move (dropped back where it was) needs no disk write.
        if to != from {
            self.save(&projects);
        }
        true
    }

    /// Move a session's record to the END of another project, keeping its id. Returns the
    /// project it left; `None` (and nothing changed) for an unknown session or project, or
    /// when it is already there. `channels` are cleared: the mailbox is project-scoped.
    ///
    /// Only the record moves. A session's cwd, worktree and resume transcript are rooted in
    /// its project, so the caller decides whether a move is allowed and carries the
    /// transcript (`app_control::move_refusal`, `carry_conversation`).
    pub fn move_session(&self, session_id: &str, to_project_id: &str) -> Option<String> {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let from = projects
            .iter()
            .position(|p| p.sessions.iter().any(|s| s.id == session_id))?;
        let to = projects.iter().position(|p| p.id == to_project_id)?;
        if from == to {
            return None;
        }
        let at = projects[from]
            .sessions
            .iter()
            .position(|s| s.id == session_id)?;
        let mut session = projects[from].sessions.remove(at);
        session.channels.clear();
        projects[to].sessions.push(session);
        let left = projects[from].id.clone();
        self.save(&projects);
        Some(left)
    }

    /// Move a session to `to_index` within its own project (same post-removal insertion
    /// semantics as `reorder_project`). For a move to ANOTHER project see `move_session`.
    pub fn reorder_session(&self, project_id: &str, session_id: &str, to_index: usize) -> bool {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let Some(project) = projects.iter_mut().find(|p| p.id == project_id) else {
            return false;
        };
        let Some(from) = project.sessions.iter().position(|s| s.id == session_id) else {
            return false;
        };
        let session = project.sessions.remove(from);
        let to = to_index.min(project.sessions.len());
        project.sessions.insert(to, session);
        if to != from {
            self.save(&projects);
        }
        true
    }

    pub fn add_session(
        &self,
        project_id: &str,
        name: String,
        use_worktree: bool,
        agent: crate::agent::AgentId,
        role: SessionRole,
    ) -> Option<Session> {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let project = projects.iter_mut().find(|p| p.id == project_id)?;
        // At most one Conductor per project.
        if role == SessionRole::Conductor
            && project
                .sessions
                .iter()
                .any(|s| s.role == SessionRole::Conductor)
        {
            return None;
        }
        let id = Uuid::new_v4().to_string();
        // The Conductor runs in the project root (it orchestrates, it doesn't edit code),
        // so it never gets a worktree even if `use_worktree` is passed.
        let (worktree_path, branch) = if use_worktree && role != SessionRole::Conductor {
            let slug = crate::worktree::slug(&name, &id);
            (
                Some(crate::worktree::worktree_path(&project.path, &slug)),
                Some(crate::worktree::branch_name(&slug)),
            )
        } else {
            (None, None)
        };
        let session = Session {
            id,
            name,
            use_worktree,
            worktree_path,
            branch,
            agent,
            role,
            account_id: None,
            ..Default::default()
        };
        project.sessions.push(session.clone());
        self.save(&projects);
        Some(session)
    }

    /// Pin a concrete model on a session. Set by the routing picker at creation, before the
    /// session is ever spawned -- so unlike `model_tier` (which the fleet may set later),
    /// this is always in place by the time `spawn` reads it.
    ///
    /// `None` clears the pin and the session falls back to its tier, then to the agent's own
    /// configured model.
    /// Pin (Some) or clear (None) this session's reasoning effort. Only acted on at
    /// spawn, and only for an adapter whose `supports_model_flags()` is true -- the flag's
    /// spelling is the adapter's (`ProviderAdapter::effort_flag`).
    pub fn set_session_effort(&self, session_id: &str, effort: Option<String>) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        for p in projects.iter_mut() {
            if let Some(s) = p.sessions.iter_mut().find(|s| s.id == session_id) {
                s.effort = effort
                    .map(|e| e.trim().to_string())
                    .filter(|e| !e.is_empty());
                break;
            }
        }
        let snapshot = projects.clone();
        drop(projects);
        self.save(&snapshot);
    }

    /// Pin the endpoint a session is on. See `Session::provider` for why a live switch is
    /// incomplete without this.
    pub fn set_session_provider(&self, session_id: &str, provider: Option<String>) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        for p in projects.iter_mut() {
            if let Some(s) = p.sessions.iter_mut().find(|s| s.id == session_id) {
                s.provider = provider
                    .map(|v| v.trim().to_string())
                    .filter(|v| !v.is_empty());
                break;
            }
        }
        let snapshot = projects.clone();
        drop(projects);
        self.save(&snapshot);
    }

    /// The endpoint slug pinned on a session, if any.
    pub fn session_provider(&self, session_id: &str) -> Option<String> {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flat_map(|p| &p.sessions)
            .find(|s| s.id == session_id)
            .and_then(|s| s.provider.clone())
    }

    /// Record which session started this one (`Session::parent_session_id`).
    pub fn set_session_parent(&self, session_id: &str, parent_id: &str) {
        {
            let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
            let Some(s) = projects
                .iter_mut()
                .flat_map(|p| &mut p.sessions)
                .find(|s| s.id == session_id)
            else {
                return;
            };
            if s.parent_session_id.as_deref() == Some(parent_id) {
                return;
            }
            s.parent_session_id = Some(parent_id.to_string());
        }
        self.persist();
    }

    pub fn set_session_model(&self, session_id: &str, model: Option<String>) {
        {
            let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
            let Some(s) = projects
                .iter_mut()
                .flat_map(|p| &mut p.sessions)
                .find(|s| s.id == session_id)
            else {
                return;
            };
            if s.model == model {
                return;
            }
            s.model = model;
        }
        self.persist();
    }

    /// Replace a worktree session's derived slug with an explicit one (`conduit open
    /// --worktree <slug>`): recomputes `worktree_path` and `branch` from it. A session with no
    /// worktree (`use_worktree` false, or a Conductor) is returned unchanged. The caller has
    /// already validated `slug` with `worktree::valid_slug`. `None` when the session is unknown.
    ///
    /// Two sessions on one slug would share a worktree folder and a branch, each agent
    /// editing under the other. The slug is caller-chosen, so a second `--worktree` with a
    /// slug another session in the project already uses keeps its derived slug instead,
    /// with one log line.
    pub fn set_session_worktree_slug(
        &self,
        session_id: &str,
        project_path: &str,
        slug: &str,
    ) -> Option<Session> {
        let updated = {
            let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
            let project = projects
                .iter_mut()
                .find(|p| p.sessions.iter().any(|s| s.id == session_id))?;
            let path = crate::worktree::worktree_path(project_path, slug);
            let taken = project
                .sessions
                .iter()
                .any(|s| s.id != session_id && s.worktree_path.as_deref() == Some(path.as_str()));
            let s = project.sessions.iter_mut().find(|s| s.id == session_id)?;
            if s.worktree_path.is_some() {
                if taken {
                    crate::diag::warn(
                        "store",
                        format!("worktree slug {slug} is already used by another session; keeping the derived one"),
                    );
                } else {
                    s.worktree_path = Some(path);
                    s.branch = Some(crate::worktree::branch_name(slug));
                }
            }
            s.clone()
        };
        self.persist();
        Some(updated)
    }

    /// Whether any project owns this session id — the membership test for "is this ours".
    ///
    /// Cheap on purpose (a bool, no clone): the hook listener calls it on EVERY posted
    /// event, and `pretool` alone fires several times per turn. `fleet_snapshot` answers
    /// the same question but clones the whole project's session list to do it.
    pub fn has_session(&self, session_id: &str) -> bool {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        projects
            .iter()
            .any(|p| p.sessions.iter().any(|s| s.id == session_id))
    }

    /// The agent for a session id, searching all projects. Defaults to Claude for an
    /// unknown id (back-compat / shell-only companions that were never persisted).
    pub fn session_agent(&self, session_id: &str) -> crate::agent::AgentId {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        projects
            .iter()
            .flat_map(|p| &p.sessions)
            .find(|s| s.id == session_id)
            .map(|s| s.agent)
            .unwrap_or_default()
    }

    /// A session's working directory: its worktree path if it has one, else the
    /// containing project's path. Used by the mobile bridge to run git queries
    /// (diff review) against the right repo. None if the session is unknown.
    pub fn session_dir(&self, session_id: &str) -> Option<String> {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        projects.iter().find_map(|p| {
            p.sessions.iter().find(|s| s.id == session_id).map(|s| {
                s.worktree_path
                    .clone()
                    .filter(|w| !w.is_empty())
                    .unwrap_or_else(|| p.path.clone())
            })
        })
    }

    // ---- Plugin records (persisted enabled-state + granted permissions) --------

    pub fn list_plugins(&self) -> Vec<crate::plugins::PluginRecord> {
        self.plugins
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Atomically find-or-insert the record for `id`, apply `f` under a single
    /// lock (no read-modify-write race), then persist. Mirrors the single-lock
    /// mutate idiom used by the account/default setters below.
    pub fn update_plugin_record(
        &self,
        id: &str,
        f: impl FnOnce(&mut crate::plugins::PluginRecord),
    ) {
        {
            let mut v = self.plugins.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(existing) = v.iter_mut().find(|r| r.id == id) {
                f(existing);
            } else {
                let mut rec = crate::plugins::PluginRecord {
                    id: id.to_string(),
                    ..Default::default()
                };
                f(&mut rec);
                v.push(rec);
            }
        }
        self.persist();
    }

    pub fn remove_plugin_record(&self, id: &str) {
        {
            let mut v = self.plugins.lock().unwrap_or_else(|e| e.into_inner());
            v.retain(|r| r.id != id);
        }
        self.persist();
    }

    // ---- Account registry (Feature 2: Claude account switching) ----------------

    /// Re-serialize the full state to disk after an account/default change. Callers must
    /// NOT hold the accounts / default_account locks (save() re-locks them).
    fn persist(&self) -> bool {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        self.save(&projects)
    }

    pub fn orchestration_policy(&self) -> crate::orchestration_policy::PolicyDocument {
        self.orchestration_policy
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Validate before replacing memory, and restore the prior value if the atomic save fails.
    pub fn set_orchestration_policy(
        &self,
        next: crate::orchestration_policy::PolicyDocument,
    ) -> Result<(), String> {
        next.validate()?;
        let _write = self.policy_write.lock().unwrap_or_else(|e| e.into_inner());
        self.replace_policy_locked(next)
    }

    /// Change exactly one scope while serializing policy writes, preserving other projects.
    pub fn set_orchestration_overlay(
        &self,
        project_id: Option<&str>,
        overlay: crate::orchestration_policy::PolicyOverlay,
    ) -> Result<crate::orchestration_policy::PolicyDocument, String> {
        overlay.validate()?;
        let _write = self.policy_write.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = self.orchestration_policy();
        match project_id {
            Some(id) => {
                if !self.list().iter().any(|p| p.id == id) {
                    return Err("Project not found".into());
                }
                if overlay == Default::default() {
                    next.projects.remove(id);
                } else {
                    next.projects.insert(id.to_string(), overlay);
                }
            }
            None => next.global = overlay,
        }
        next.validate()?;
        self.replace_policy_locked(next.clone())?;
        Ok(next)
    }

    fn replace_policy_locked(
        &self,
        next: crate::orchestration_policy::PolicyDocument,
    ) -> Result<(), String> {
        let previous = {
            let mut current = self
                .orchestration_policy
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            std::mem::replace(&mut *current, next)
        };
        if !self.persist() {
            *self
                .orchestration_policy
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = previous;
            return Err("Could not save policy; prior policy restored".into());
        }
        Ok(())
    }

    /// Resolve a session's account config dir along the chain
    /// session.account_id -> project.default_accounts[agent] -> default_accounts[agent],
    /// mapped to that account's `config_dir`. None means the child inherits Conduit's own env
    /// (unconfigured / single-account behavior). The per-agent keying means a project can
    /// hold both a default Claude account and a default agy account without collision.
    pub fn session_account_config_dir(&self, session_id: &str) -> Option<String> {
        let (agent, explicit, project_default) = {
            let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
            let mut found = None;
            for p in projects.iter() {
                if let Some(s) = p.sessions.iter().find(|s| s.id == session_id) {
                    found = Some((
                        s.agent,
                        s.account_id.clone(),
                        p.default_accounts.get(&s.agent).cloned(),
                    ));
                    break;
                }
            }
            found?
        };
        let account_id = explicit.or(project_default).or_else(|| {
            self.default_accounts
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&agent)
                .cloned()
        })?;
        let accounts = self.accounts.lock().unwrap_or_else(|e| e.into_inner());
        accounts
            .iter()
            .find(|a| a.id == account_id)
            .map(|a| a.config_dir.clone())
    }

    /// Resolve which account id a session runs under, along the same chain as
    /// `session_account_config_dir` (session -> project default -> global default) but
    /// returning the account id (None = the environment default). Used to key agy usage
    /// snapshots by account.
    pub fn session_account_id(&self, session_id: &str) -> Option<String> {
        let (agent, explicit, project_default) = {
            let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
            let mut found = None;
            for p in projects.iter() {
                if let Some(s) = p.sessions.iter().find(|s| s.id == session_id) {
                    found = Some((
                        s.agent,
                        s.account_id.clone(),
                        p.default_accounts.get(&s.agent).cloned(),
                    ));
                    break;
                }
            }
            found?
        };
        explicit.or(project_default).or_else(|| {
            self.default_accounts
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&agent)
                .cloned()
        })
    }

    /// The config dir for a specific registered account id, or None if it no longer exists.
    pub fn account_config_dir_by_id(&self, account_id: &str) -> Option<String> {
        self.accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|a| a.id == account_id)
            .map(|a| a.config_dir.clone())
    }

    /// Accounts whose usage the panel should show for `agent`: every registered account tagged
    /// for it. As a fallback for single-account users who have registered NOTHING for this
    /// agent, the environment default (`~/.claude`, id = None) is included when that dir
    /// exists. Once the user has registered any account for the agent, the env default is not
    /// shown -- a merely *detected* `~/.claude` they never added is noise (a dead "Default" row
    /// that leaves the Connect-all button stuck). Each entry is
    /// `(account id or None, label, config dir or None)`.
    pub fn usage_targets(&self, agent: AgentId) -> Vec<(Option<String>, String, Option<String>)> {
        let accounts = self.accounts.lock().unwrap_or_else(|e| e.into_inner());
        let mut out: Vec<(Option<String>, String, Option<String>)> = accounts
            .iter()
            .filter(|a| a.agents.contains(&agent))
            .map(|a| {
                (
                    Some(a.id.clone()),
                    a.label.clone(),
                    Some(a.config_dir.clone()),
                )
            })
            .collect();
        if out.is_empty() {
            // No account registered for this agent, so fall back to the ambient one -- but
            // only if it actually exists, and the directory that proves it differs per
            // agent. This probe used to be a hardcoded `.claude`, which quietly meant a
            // Command Code user with no `~/.claude` got no default row at all.
            let home_exists = crate::agent::default_profile_dir(agent)
                .and_then(|name| dirs::home_dir().map(|h| h.join(name).is_dir()))
                .unwrap_or(false);
            if home_exists {
                out.push((None, "Default".to_string(), None));
            }
        }
        out
    }

    pub fn list_accounts(&self) -> Vec<Account> {
        self.accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// The full per-agent default map (agent -> account id). Used by the accounts UI.
    pub fn default_accounts(&self) -> HashMap<AgentId, String> {
        self.default_accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// The config dir of the global default account, or None if no default is set / it no
    /// longer resolves. Used by the (session-less) Claude usage panel so its local-token
    /// read AND its plan-usage token read follow the account the user actually selected --
    /// otherwise both silently read `~/.claude` (the first/only account) and show the wrong
    /// account's usage. Mirrors `session_account_config_dir`'s default-account branch, minus
    /// the per-session lookup (the usage panel is global, not tied to one session).
    pub fn default_account_config_dir(&self) -> Option<String> {
        self.default_account_config_dir_for(AgentId::Claude)
    }

    /// The config dir of the given agent's global default account, or None. Generalizes
    /// `default_account_config_dir` for the per-agent usage panels (phase 2).
    pub fn default_account_config_dir_for(&self, agent: AgentId) -> Option<String> {
        let account_id = self
            .default_accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&agent)
            .cloned()?;
        let accounts = self.accounts.lock().unwrap_or_else(|e| e.into_inner());
        accounts
            .iter()
            .find(|a| a.id == account_id)
            .map(|a| a.config_dir.clone())
    }

    /// Register an account. Errors on an empty / missing / duplicate config dir; else the
    /// new Account. The `.claude` dir need not be authenticated -- an empty one just drops
    /// the user into `claude`'s normal login flow inside the session.
    pub fn add_account(&self, label: String, config_dir: String) -> Result<Account, String> {
        let config_dir = config_dir.trim().to_string();
        if config_dir.is_empty() {
            return Err("A config directory is required.".into());
        }
        if !std::path::Path::new(&config_dir).is_dir() {
            return Err(format!("Directory does not exist: {config_dir}"));
        }
        let account = {
            let mut accounts = self.accounts.lock().unwrap_or_else(|e| e.into_inner());
            if accounts.iter().any(|a| a.config_dir == config_dir) {
                return Err("That config directory is already registered.".into());
            }
            let label = label.trim();
            let account = Account {
                id: Uuid::new_v4().to_string(),
                label: if label.is_empty() {
                    config_dir.clone()
                } else {
                    label.to_string()
                },
                agents: detect_account_agents(&config_dir),
                config_dir,
            };
            accounts.push(account.clone());
            account
        };
        self.persist();
        Ok(account)
    }

    /// Remove an account: drop it, clear it from every per-agent default (global and
    /// per-project), and null out any session that referenced it so no dangling id survives.
    pub fn remove_account(&self, account_id: &str) {
        {
            let mut accounts = self.accounts.lock().unwrap_or_else(|e| e.into_inner());
            accounts.retain(|a| a.id != account_id);
        }
        {
            let mut def = self
                .default_accounts
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            def.retain(|_, id| id != account_id);
        }
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        for p in projects.iter_mut() {
            p.default_accounts.retain(|_, id| id != account_id);
            for s in p.sessions.iter_mut() {
                if s.account_id.as_deref() == Some(account_id) {
                    s.account_id = None;
                }
            }
        }
        self.save(&projects);
    }

    /// Set (Some) or clear (None) the global default account for one agent.
    pub fn set_default_account(&self, agent: AgentId, account_id: Option<String>) {
        {
            let mut def = self
                .default_accounts
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match account_id {
                Some(id) => {
                    def.insert(agent, id);
                }
                None => {
                    def.remove(&agent);
                }
            }
        }
        self.persist();
    }

    /// Set (Some) or clear (None) a project's default account for one agent.
    pub fn set_project_default_account(
        &self,
        project_id: &str,
        agent: AgentId,
        account_id: Option<String>,
    ) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(p) = projects.iter_mut().find(|p| p.id == project_id) {
            match account_id {
                Some(id) => {
                    p.default_accounts.insert(agent, id);
                }
                None => {
                    p.default_accounts.remove(&agent);
                }
            }
        }
        self.save(&projects);
    }

    /// Overwrite which agents an account is signed in for (the editable tag set). Empty input
    /// is normalized to the detected set so an account is never left ineligible for all agents.
    /// Untagging also prunes this account from any default (global or per-project) for an agent
    /// it is no longer signed in for, so a Claude session can't be redirected into a profile the
    /// user just declared not-signed-in-for-Claude.
    pub fn set_account_agents(&self, account_id: &str, agents: Vec<AgentId>) {
        let new_agents = {
            let mut accounts = self.accounts.lock().unwrap_or_else(|e| e.into_inner());
            match accounts.iter_mut().find(|a| a.id == account_id) {
                Some(a) => {
                    a.agents = if agents.is_empty() {
                        detect_account_agents(&a.config_dir)
                    } else {
                        agents
                    };
                    a.agents.clone()
                }
                None => return,
            }
        };
        {
            let mut def = self
                .default_accounts
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            def.retain(|agent, id| id != account_id || new_agents.contains(agent));
        }
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        for p in projects.iter_mut() {
            p.default_accounts
                .retain(|agent, id| id != account_id || new_agents.contains(agent));
        }
        self.save(&projects);
    }

    pub fn set_session_account(&self, session_id: &str, account_id: Option<String>) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        for p in projects.iter_mut() {
            if let Some(s) = p.sessions.iter_mut().find(|s| s.id == session_id) {
                s.account_id = account_id;
                break;
            }
        }
        self.save(&projects);
    }

    /// Persist the user's stop/start intent for a session. Cheap and idempotent; the caller
    /// (`stop_session` / `start_session` in lib.rs) owns killing or spawning the processes.
    pub fn set_session_stopped(&self, session_id: &str, stopped: bool) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed = false;
        for p in projects.iter_mut() {
            if let Some(s) = p.sessions.iter_mut().find(|s| s.id == session_id) {
                if s.stopped != stopped {
                    s.stopped = stopped;
                    changed = true;
                }
                break;
            }
        }
        if changed {
            self.save(&projects);
        }
    }

    /// Pin or unpin "keep running" (see `Session::keep_running`). Saves only on a change.
    /// False when the session is unknown.
    pub fn set_session_keep_running(&self, session_id: &str, keep: bool) -> bool {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let Some(s) = projects
            .iter_mut()
            .flat_map(|p| &mut p.sessions)
            .find(|s| s.id == session_id)
        else {
            return false;
        };
        if s.keep_running != keep {
            s.keep_running = keep;
            self.save(&projects);
        }
        true
    }

    /// Turn auto-approve on or off (see `Session::auto_approve`). Saves only on a change.
    /// False when the session is unknown.
    pub fn set_session_auto_approve(&self, session_id: &str, on: bool) -> bool {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let Some(s) = projects
            .iter_mut()
            .flat_map(|p| &mut p.sessions)
            .find(|s| s.id == session_id)
        else {
            return false;
        };
        if s.auto_approve != on {
            s.auto_approve = on;
            self.save(&projects);
        }
        true
    }

    /// Mark a session as an Agent Teams lead (see `Session::agent_teams`). Saves only on a
    /// change. False when the session is unknown.
    pub fn set_session_agent_teams(&self, session_id: &str, on: bool) -> bool {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let Some(s) = projects
            .iter_mut()
            .flat_map(|p| &mut p.sessions)
            .find(|s| s.id == session_id)
        else {
            return false;
        };
        if s.agent_teams != on {
            s.agent_teams = on;
            self.save(&projects);
        }
        true
    }

    /// Whether the session starts with agent teams on.
    pub fn session_agent_teams(&self, session_id: &str) -> bool {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flat_map(|p| &p.sessions)
            .any(|s| s.id == session_id && s.agent_teams)
    }

    /// Whether the session auto-approves its permission prompts.
    pub fn session_auto_approve(&self, session_id: &str) -> bool {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flat_map(|p| &p.sessions)
            .any(|s| s.id == session_id && s.auto_approve)
    }

    /// Record the agent's latest activity (see `Session::agent_state`). Saves only on an
    /// actual change: tool hooks repeat `running` many times a turn, and each save rewrites
    /// and fsyncs state.json.
    pub fn set_session_agent_state(&self, session_id: &str, state: Option<&str>) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed = false;
        for p in projects.iter_mut() {
            if let Some(s) = p.sessions.iter_mut().find(|s| s.id == session_id) {
                if s.agent_state.as_deref() != state {
                    s.agent_state = state.map(str::to_string);
                    changed = true;
                }
                break;
            }
        }
        if changed {
            self.save(&projects);
        }
    }

    /// Replace a session's MCP allowlist. None restores inherit-everything.
    pub fn set_session_mcp_servers(&self, session_id: &str, servers: Option<Vec<String>>) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        for p in projects.iter_mut() {
            if let Some(s) = p.sessions.iter_mut().find(|s| s.id == session_id) {
                s.mcp_servers = servers;
                break;
            }
        }
        self.save(&projects);
    }

    /// A session's MCP allowlist, if it has one. None = inherit (no MCP flags at spawn).
    pub fn session_mcp_servers(&self, session_id: &str) -> Option<Vec<String>> {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        projects
            .iter()
            .flat_map(|p| p.sessions.iter())
            .find(|s| s.id == session_id)
            .and_then(|s| s.mcp_servers.clone())
    }

    /// Persist the agent's captured conversation id (agy) so the next spawn can resume it.
    /// No-op if unchanged (avoids churning state.json on every capture attempt).
    pub fn set_session_agent_conversation_id(&self, session_id: &str, conversation_id: &str) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed = false;
        for p in projects.iter_mut() {
            if let Some(s) = p.sessions.iter_mut().find(|s| s.id == session_id) {
                if s.agent_conversation_id.as_deref() != Some(conversation_id) {
                    s.agent_conversation_id = Some(conversation_id.to_string());
                    changed = true;
                }
                break;
            }
        }
        if changed {
            self.save(&projects);
        }
    }

    /// The already-captured conversation id for a session, if any (None for Claude, which
    /// keys resume off `Session.id`, and for an agy session not yet captured).
    pub fn session_agent_conversation_id(&self, session_id: &str) -> Option<String> {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flat_map(|p| &p.sessions)
            .find(|s| s.id == session_id)
            .and_then(|s| s.agent_conversation_id.clone())
    }

    /// Every session id in a project — the IDE host's context fan-out set (an editor
    /// context push is project-scoped; each of that project's sessions answers
    /// claude's read tools from it).
    pub fn project_session_ids(&self, project_id: &str) -> Vec<String> {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|p| p.id == project_id)
            .flat_map(|p| p.sessions.iter().map(|s| s.id.clone()))
            .collect()
    }

    /// The persisted IDE-announce port for a session (None = never announced).
    pub fn session_ide_port(&self, session_id: &str) -> Option<u16> {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flat_map(|p| &p.sessions)
            .find(|s| s.id == session_id)
            .and_then(|s| s.ide_port)
    }

    /// Record the IDE-announce port chosen at spawn so the next warm re-attach can
    /// re-bind it. No-op when unchanged, so routine respawns don't rewrite state.json.
    pub fn set_session_ide_port(&self, session_id: &str, port: u16) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed = false;
        for p in projects.iter_mut() {
            for s in p.sessions.iter_mut() {
                if s.id == session_id && s.ide_port != Some(port) {
                    s.ide_port = Some(port);
                    changed = true;
                }
            }
        }
        if changed {
            self.save(&projects);
        }
    }

    /// Clear a stale/dead captured conversation id (its db was deleted) so the next spawn
    /// starts fresh and re-captures instead of resuming a dead id forever.
    pub fn clear_session_agent_conversation_id(&self, session_id: &str) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed = false;
        for p in projects.iter_mut() {
            if let Some(s) = p.sessions.iter_mut().find(|s| s.id == session_id) {
                if s.agent_conversation_id.take().is_some() {
                    changed = true;
                }
                break;
            }
        }
        if changed {
            self.save(&projects);
        }
    }

    /// Every conversation id already claimed by a session OTHER than `except_session`. Passed to
    /// the agy capture so it never re-picks a conversation another session owns.
    pub fn all_agent_conversation_ids_except(&self, except_session: &str) -> HashSet<String> {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flat_map(|p| &p.sessions)
            .filter(|s| s.id != except_session)
            .filter_map(|s| s.agent_conversation_id.clone())
            .collect()
    }

    /// Whether some OTHER session already claims this conversation id. Guards against pointing
    /// two sessions at the same agy conversation (which would open one SQLite db concurrently).
    pub fn conversation_id_in_use(&self, conversation_id: &str, except_session: &str) -> bool {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flat_map(|p| &p.sessions)
            .any(|s| {
                s.id != except_session
                    && s.agent_conversation_id.as_deref() == Some(conversation_id)
            })
    }

    /// The id of the Claude conversation this session is CURRENTLY on: the captured
    /// `agent_conversation_id` when the conversation has moved on from the one Conduit
    /// pinned (a `/clear`, a plan accepted with "clear context", an in-TUI `/resume`, or a
    /// failed resume that fell through to a fresh `claude`), else the session's own id.
    ///
    /// Every reader of a Claude session's transcript keys off THIS, never `Session.id` --
    /// the pinned id is only where the session started, and after a `/clear` it names a
    /// conversation the user has left.
    pub fn claude_conversation_id(&self, session_id: &str) -> String {
        self.session_agent_conversation_id(session_id)
            .unwrap_or_else(|| session_id.to_string())
    }

    /// The Conduit session whose current conversation is `conversation_id`, if any -- the
    /// reverse of [`Self::claude_conversation_id`], for mapping a transcript back to its row.
    pub fn session_for_conversation(&self, conversation_id: &str) -> Option<String> {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let sessions = || projects.iter().flat_map(|p| &p.sessions);
        // A captured id wins over a pinned one: once a session has moved off its pinned id,
        // that id is a conversation it LEFT, not the one it is on.
        sessions()
            .find(|s| s.agent_conversation_id.as_deref() == Some(conversation_id))
            .or_else(|| {
                sessions().find(|s| s.id == conversation_id && s.agent_conversation_id.is_none())
            })
            .map(|s| s.id.clone())
    }

    /// Whether a Claude conversation id belongs to a session OTHER than `except_session`,
    /// either as that session's pinned id or as its captured one. Claude pins its first
    /// conversation to `Session.id`, so `conversation_id_in_use` (captured ids only) would
    /// miss the common case of a session whose conversation never moved.
    pub fn claude_conversation_claimed_elsewhere(
        &self,
        conversation_id: &str,
        except_session: &str,
    ) -> bool {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flat_map(|p| &p.sessions)
            .any(|s| {
                s.id != except_session
                    && (s.id == conversation_id
                        || s.agent_conversation_id.as_deref() == Some(conversation_id))
            })
    }

    // ---- Trust boundaries (Feature 4: multi-agent silo / controlled sharing) -----

    /// This scope's routing OVERRIDES, not the effective table -- the settings UI has to
    /// distinguish "inherited" from "pinned here", and an effective table has already lost
    /// that difference.
    pub fn global_routes(&self) -> crate::routing::AgentRoutes {
        self.routes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn project_routes(&self, project_id: &str) -> crate::routing::AgentRoutes {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| p.routes.clone())
            .unwrap_or_default()
    }

    /// Pin or clear one task kind's chain in the global scope. `None` CLEARS the override,
    /// which is how a scope goes back to inheriting -- distinct from pinning an empty chain,
    /// which would mean "this kind routes nowhere".
    pub fn set_global_route(
        &self,
        task: crate::routing::TaskKind,
        chain: Option<Vec<crate::routing::RouteTarget>>,
    ) {
        {
            let mut r = self.routes.lock().unwrap_or_else(|e| e.into_inner());
            match chain {
                Some(c) => {
                    r.by_task.insert(task, c);
                }
                None => {
                    r.by_task.remove(&task);
                }
            }
        }
        self.persist();
    }

    /// Pin or clear one task kind's chain for a project. `None` clears, as above.
    pub fn set_project_route(
        &self,
        project_id: &str,
        task: crate::routing::TaskKind,
        chain: Option<Vec<crate::routing::RouteTarget>>,
    ) {
        {
            let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
            let Some(p) = projects.iter_mut().find(|p| p.id == project_id) else {
                return;
            };
            match chain {
                Some(c) => {
                    p.routes.by_task.insert(task, c);
                }
                None => {
                    p.routes.by_task.remove(&task);
                }
            }
        }
        self.persist();
    }

    pub fn trust_settings(&self) -> TrustSettings {
        self.trust.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Whether the trust-boundary regime is active. The fleet MCP gates and the spawner's
    /// silo handling all short-circuit to their pre-Feature-4 behavior when this is false.
    pub fn is_private_mode(&self) -> bool {
        self.trust
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .private_mode
    }

    pub fn set_trust_settings(&self, settings: TrustSettings) {
        {
            let mut t = self.trust.lock().unwrap_or_else(|e| e.into_inner());
            *t = settings;
        }
        self.persist();
    }

    /// Apply a trust update to one session (the "mark sensitive" action; later, the policy
    /// editor). Overwrites the session's clearance / silo / local_only / channels / tier / seed.
    pub fn set_session_trust(&self, session_id: &str, trust: SessionTrust) -> Result<(), String> {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        // A private group (addendum 1.3) keeps its Conductor private however it formed: by
        // fleet_spawn (`kept_private`), by hand, or in a state.json older than the flag.
        let (has_private_child, private_parent) = {
            let all = || projects.iter().flat_map(|p| &p.sessions);
            let parent = all()
                .find(|x| x.id == session_id)
                .and_then(|m| m.parent_session_id.clone());
            (
                all().any(|x| x.parent_session_id.as_deref() == Some(session_id) && is_private(x)),
                parent.filter(|pid| {
                    all().any(|x| &x.id == pid && is_private(x) && x.role == SessionRole::Conductor)
                }),
            )
        };
        let Some(s) = projects
            .iter_mut()
            .flat_map(|p| p.sessions.iter_mut())
            .find(|s| s.id == session_id)
        else {
            return Ok(());
        };
        let isolated = trust.isolated.unwrap_or(s.isolated);
        if isolated && !s.isolated {
            if s.role == SessionRole::Conductor {
                return Err(ISOLATED_CONDUCTOR.into());
            }
            if !s.use_worktree {
                return Err(ISOLATED_NEEDS_WORKTREE.into());
            }
        }
        let private_after = trust.silo || trust.local_only;
        if !private_after && is_private(s) && (s.kept_private || has_private_child) {
            return Err(KEEPS_PRIVATE.into());
        }
        // The group forms now: remember it, so it outlives a worker's mark or the worker.
        if private_after && s.role == SessionRole::Conductor && has_private_child {
            s.kept_private = true;
        }
        let was_private = is_private(s);
        if (!was_private && private_after) || (!s.isolated && isolated) {
            s.start_consent.clear();
        }
        s.clearance = trust.clearance;
        s.silo = trust.silo;
        s.local_only = trust.local_only;
        s.channels = trust.channels;
        s.model_tier = trust.model_tier;
        s.effort = trust.effort;
        s.isolated = isolated;
        // A worker made private under a private Conductor joins its group.
        if let Some(pid) = private_parent.filter(|_| private_after) {
            if let Some(parent) = projects
                .iter_mut()
                .flat_map(|p| p.sessions.iter_mut())
                .find(|x| x.id == pid)
            {
                parent.kept_private = true;
            }
        }
        self.save(&projects);
        Ok(())
    }

    /// What `session_doors` decides a session's doors from. Unknown: a shared session.
    pub fn door_input(&self, session_id: &str) -> crate::session_doors::DoorInput {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        projects
            .iter()
            .flat_map(|p| &p.sessions)
            .find(|s| s.id == session_id)
            .map(|s| crate::session_doors::DoorInput {
                private: is_private(s),
                isolated: s.isolated,
                has_worktree: s.use_worktree,
            })
            .unwrap_or_default()
    }

    pub fn is_session_isolated(&self, session_id: &str) -> bool {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        projects
            .iter()
            .flat_map(|p| &p.sessions)
            .any(|s| s.id == session_id && s.isolated)
    }

    /// A Conductor started a private worker: it stays private from now on (addendum 1.3).
    pub fn mark_kept_private(&self, session_id: &str) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = projects
            .iter_mut()
            .flat_map(|p| p.sessions.iter_mut())
            .find(|s| s.id == session_id && !s.kept_private)
        {
            s.kept_private = true;
            self.save(&projects);
        }
    }

    /// The sessions `reader_id` started that it may read now (`session_reads_board`), each
    /// with whether it is private (its memory is then its sealed compartment).
    pub fn readable_children(&self, reader_id: &str) -> Vec<(String, bool)> {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let Some(p) = projects
            .iter()
            .find(|p| p.sessions.iter().any(|s| s.id == reader_id))
        else {
            return Vec::new();
        };
        let Some(reader) = p.sessions.iter().find(|s| s.id == reader_id) else {
            return Vec::new();
        };
        p.sessions
            .iter()
            .filter(|s| s.id != reader_id)
            .filter(|s| s.parent_session_id.as_deref() == Some(reader_id))
            .filter(|s| session_reads_board(reader, s))
            .map(|s| (s.id.clone(), is_private(s)))
            .collect()
    }

    /// What the memory work record needs about a session (`memory_record::SessionFacts`), or
    /// None for an unknown id. Private is `silo || local_only`.
    pub fn memory_facts(&self, session_id: &str) -> Option<crate::memory_record::SessionFacts> {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        projects.iter().find_map(|p| {
            let s = p.sessions.iter().find(|s| s.id == session_id)?;
            let dir_of = |x: &Session| {
                x.worktree_path
                    .clone()
                    .filter(|w| !w.is_empty())
                    .unwrap_or_else(|| p.path.clone())
            };
            let private = s.silo || s.local_only;
            let private_shares_checkout = !private
                && p.sessions
                    .iter()
                    .any(|o| o.id != s.id && (o.silo || o.local_only) && dir_of(o) == dir_of(s));
            Some(crate::memory_record::SessionFacts {
                session_id: s.id.clone(),
                project_id: p.id.clone(),
                project_path: p.path.clone(),
                worktree: s.worktree_path.clone().filter(|w| !w.is_empty()),
                agent: serde_json::to_value(s.agent)
                    .ok()
                    .and_then(|v| v.as_str().map(str::to_string))
                    .unwrap_or_default(),
                private,
                isolated: s.isolated,
                transcript: None,
                conversation_id: None,
                parent_session: s.parent_session_id.clone(),
                private_shares_checkout,
            })
        })
    }

    /// Whether a session is siloed. Read by the spawner to suppress its remote (bridge) stream.
    pub fn is_session_siloed(&self, session_id: &str) -> bool {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flat_map(|p| &p.sessions)
            .find(|s| s.id == session_id)
            .map(|s| s.silo)
            .unwrap_or(false)
    }

    /// Whether a session is marked local-only (trust boundaries). With private mode on or off this makes the
    /// OpenCode spawner pin the injected local provider as the ONLY enabled provider.
    /// The reasons the person allowed this private session to start for (`start_consent`).
    pub fn session_start_consent(&self, session_id: &str) -> Vec<String> {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flat_map(|p| &p.sessions)
            .find(|s| s.id == session_id)
            .map(|s| s.start_consent.clone())
            .unwrap_or_default()
    }

    /// Add the person's yes to `reasons` for this session.
    pub fn add_session_start_consent(&self, session_id: &str, reasons: &[StartReason]) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        for p in projects.iter_mut() {
            if let Some(s) = p.sessions.iter_mut().find(|s| s.id == session_id) {
                for r in reasons {
                    if !s.start_consent.iter().any(|c| c == r.wire()) {
                        s.start_consent.push(r.wire().to_string());
                    }
                }
                break;
            }
        }
        self.save(&projects);
    }

    pub fn is_session_local_only(&self, session_id: &str) -> bool {
        self.projects
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flat_map(|p| &p.sessions)
            .find(|s| s.id == session_id)
            .map(|s| s.local_only)
            .unwrap_or(false)
    }

    // ---- Per-agent endpoint providers ------------------------------------------------

    /// This agent's endpoint settings, or the default (disabled) when it has none.
    pub fn provider_settings(&self, agent: AgentId) -> ProviderSettings {
        self.agent_providers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&agent)
            .cloned()
            .unwrap_or_default()
    }

    /// Every configured agent endpoint, for the settings UI.
    pub fn all_provider_settings(&self) -> HashMap<AgentId, ProviderSettings> {
        self.agent_providers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn set_provider_settings(&self, agent: AgentId, settings: ProviderSettings) {
        let url = settings.base_url.trim().to_string();
        let previous = {
            let mut m = self
                .agent_providers
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            m.insert(agent, settings.clone())
        };
        // Keep the pool in step with the edit. Without this, editing the active endpoint
        // forks it: the pool keeps the OLD values and `endpoint_pool` appends the new ones
        // beside them, so one endpoint appears twice and the stale copy is still offered as
        // somewhere to switch to. The entry rewritten is the one that WAS active -- matching
        // on the new URL instead would leave a renamed endpoint behind as a ghost.
        let was = previous
            .map(|p| p.base_url.trim().to_string())
            .unwrap_or_default();
        {
            let mut pools = self
                .agent_endpoints
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let pool = pools.entry(agent).or_default();
            let slot = pool
                .iter()
                .position(|e| !was.is_empty() && e.base_url.trim() == was)
                .or_else(|| pool.iter().position(|e| e.base_url.trim() == url));
            match slot {
                Some(i) if !url.is_empty() => pool[i] = settings,
                // A cleared endpoint (no URL) drops out of the pool rather than sitting in
                // the list as an unaddressable row.
                Some(i) => {
                    pool.remove(i);
                }
                None if !url.is_empty() => pool.push(settings),
                None => {}
            }
            if pool.is_empty() {
                pools.remove(&agent);
            }
        }
        self.promote_unbound_key(agent, &url);
        self.persist();
    }

    /// Move a key that was set while this agent had NO endpoint onto the endpoint it just
    /// got. Keys are per (agent, URL), so a key typed before the URL lands in the agent's
    /// empty slot and would otherwise belong to nothing -- and the form that asks for a key
    /// before a URL is a perfectly reasonable one to fill in that order.
    ///
    /// Deliberately NOT a general "follow the active endpoint" rule. Moving a key whenever
    /// the active endpoint changes would carry a cloud key onto a local server the moment
    /// the user switched preset, which is the exact confusion per-endpoint keys exist to
    /// prevent. Only the empty slot is promoted, and only when the target has no key of its
    /// own, so this can fire at most once per agent.
    fn promote_unbound_key(&self, agent: AgentId, base_url: &str) {
        if base_url.is_empty() {
            return;
        }
        let mut m = self.provider_keys.lock().unwrap_or_else(|e| e.into_inner());
        let target = key_slot(agent, base_url);
        if m.contains_key(&target) {
            return;
        }
        if let Some(k) = m.remove(&key_slot(agent, "")) {
            m.insert(target, k);
        }
    }

    /// Every endpoint configured for this agent. Always contains the active one, so a caller
    /// can write the whole pool into an agent's config and know the session's own endpoint
    /// is among them.
    pub fn endpoint_pool(&self, agent: AgentId) -> Vec<ProviderSettings> {
        let mut pool = self
            .agent_endpoints
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&agent)
            .cloned()
            .unwrap_or_default();
        let active = self.provider_settings(agent);
        let url = active.base_url.trim().to_string();
        // The active endpoint is authoritative even if the pool has drifted. Including it
        // anyway beats writing a config that omits the very endpoint the session runs on.
        if !url.is_empty() && !pool.iter().any(|e| e.base_url.trim() == url) {
            pool.push(active);
        }
        pool
    }

    /// Every agent's pool, for the settings UI.
    pub fn all_endpoint_pools(&self) -> HashMap<AgentId, Vec<ProviderSettings>> {
        self.agent_endpoints
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Replace this agent's pool wholesale. The UI edits a list, so a list is what it sends;
    /// per-entry add/remove commands would need an entry identity that `ProviderSettings`
    /// does not carry.
    pub fn set_endpoint_pool(&self, agent: AgentId, endpoints: Vec<ProviderSettings>) {
        {
            let mut m = self
                .agent_endpoints
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if endpoints.is_empty() {
                m.remove(&agent);
            } else {
                m.insert(agent, endpoints);
            }
        }
        self.persist();
    }

    pub fn opencode_settings(&self) -> OpenCodeSettings {
        self.provider_settings(AgentId::OpenCode)
    }

    pub fn set_opencode_settings(&self, settings: OpenCodeSettings) {
        self.set_provider_settings(AgentId::OpenCode, settings);
    }

    /// Set (Some) or clear (None) the in-memory API key for ONE endpoint. Never persisted.
    /// Trimmed on the way in — a paste with padding would otherwise ride into the
    /// Authorization header verbatim and 401 with no way to inspect the held value.
    pub fn set_provider_key_for(&self, agent: AgentId, base_url: &str, key: Option<String>) {
        let slot = key_slot(agent, base_url);
        let mut m = self.provider_keys.lock().unwrap_or_else(|e| e.into_inner());
        match key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
            Some(k) => {
                m.insert(slot, k);
            }
            None => {
                m.remove(&slot);
            }
        }
    }

    /// The key held for ONE endpoint, if one was set this run.
    pub fn provider_key_for(&self, agent: AgentId, base_url: &str) -> Option<String> {
        self.provider_keys
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key_slot(agent, base_url))
            .cloned()
    }

    /// Set the key for this agent's ACTIVE endpoint. The agent-scoped form callers used
    /// before the pool existed, kept so one that only knows the agent still lands on the
    /// endpoint that agent is actually using.
    pub fn set_provider_key(&self, agent: AgentId, key: Option<String>) {
        let url = self.provider_settings(agent).base_url;
        self.set_provider_key_for(agent, &url, key);
    }

    /// The key for this agent's ACTIVE endpoint, if one was set this run.
    pub fn provider_key(&self, agent: AgentId) -> Option<String> {
        self.provider_key_for(agent, &self.provider_settings(agent).base_url)
    }

    /// Every pooled endpoint of this agent that has a key held for it, as (base_url, key).
    /// What the spawn path needs: the whole pool is written into the agent's config, so
    /// every provider in it needs its own credential or switching to it 401s.
    pub fn provider_keys_for_pool(&self, agent: AgentId) -> Vec<(String, String)> {
        self.endpoint_pool(agent)
            .into_iter()
            .filter_map(|e| {
                self.provider_key_for(agent, &e.base_url)
                    .map(|k| (e.base_url, k))
            })
            .collect()
    }

    pub fn set_opencode_key(&self, key: Option<String>) {
        self.set_provider_key(AgentId::OpenCode, key);
    }

    pub fn opencode_key(&self) -> Option<String> {
        self.provider_key(AgentId::OpenCode)
    }

    /// Auto-detect candidate Claude account dirs to prefill the accounts manager (does not
    /// register them): the canonical `~/.claude`, plus any `<profile>/.claude` one level
    /// under a `~/.claude-split*` folder (the pattern the personal-profile launcher uses).
    /// Skips already-registered dirs. No network, no credential reads.
    pub fn discover_accounts(&self) -> Vec<Account> {
        let home = match dirs::home_dir() {
            Some(h) => h,
            None => return Vec::new(),
        };
        let registered: Vec<String> = self
            .accounts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .map(|a| a.config_dir.clone())
            .collect();
        let mut out: Vec<Account> = Vec::new();
        // 1. The canonical ~/.claude.
        push_candidate(&mut out, &registered, "Default", home.join(".claude"));
        // 2. Scan home's immediate children (one level, no file reads): a profile root that
        //    directly holds a `.claude` (e.g. ~/.claude-personal/.claude), and any
        //    "claude"-ish CONTAINER (e.g. ~/.claude-split/) holding one profile per child.
        //    This generalizes past the old `.claude-split`-only assumption -- whatever the
        //    user names their profiles, a `<dir>/.claude` under home (or one level in) is
        //    found. Anything missed is still addable via the manual folder picker.
        if let Ok(entries) = fs::read_dir(&home) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                scan_profile_dir(&mut out, &registered, &path);
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if name.contains("claude") {
                    if let Ok(subs) = fs::read_dir(&path) {
                        for sub in subs.flatten() {
                            if sub.path().is_dir() {
                                scan_profile_dir(&mut out, &registered, &sub.path());
                            }
                        }
                    }
                }
            }
        }
        out
    }

    pub fn set_layout(&self, project_id: &str, layout: ProjectLayout) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(p) = projects.iter_mut().find(|p| p.id == project_id) {
            p.layout = Some(layout);
            self.save(&projects);
        }
    }

    /// Flip a project's task-board flag. Opening the board (`list_board`) turns this on so
    /// every FUTURE session spawned for the project gets the fleet MCP server (and thus
    /// `task_*`), not only Conductor/mission/mailbox sessions -- see `gets_fleet_mcp` in
    /// `lib.rs`. Already-spawned sessions are not retroactively reconnected.
    pub fn set_board_enabled(&self, project_id: &str, enabled: bool) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(p) = projects.iter_mut().find(|p| p.id == project_id) {
            p.board_enabled = enabled;
            self.save(&projects);
        }
    }

    /// Whether the project a session belongs to has its task board enabled (see
    /// `set_board_enabled`). False (not an error) for an unknown session.
    pub fn board_enabled_for_session(&self, session_id: &str) -> bool {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        projects
            .iter()
            .find(|p| p.sessions.iter().any(|s| s.id == session_id))
            .is_some_and(|p| p.board_enabled)
    }

    pub fn rename_session(&self, project_id: &str, session_id: &str, name: String) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(project) = projects.iter_mut().find(|p| p.id == project_id) {
            if let Some(session) = project.sessions.iter_mut().find(|s| s.id == session_id) {
                session.name = name;
            }
        }
        self.save(&projects);
    }

    pub fn remove_session(&self, project_id: &str, session_id: &str) {
        let mut projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(project) = projects.iter_mut().find(|p| p.id == project_id) {
            project.sessions.retain(|s| s.id != session_id);
        }
        self.save(&projects);
    }

    /// Resolve the project that owns `conductor_id` and return its sessions.
    pub fn fleet_snapshot(&self, conductor_id: &str) -> Option<FleetSnapshot> {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let project = projects
            .iter()
            .find(|p| p.sessions.iter().any(|s| s.id == conductor_id))?;
        Some(FleetSnapshot {
            project_id: project.id.clone(),
            project_path: project.path.clone(),
            sessions: project.sessions.clone(),
        })
    }

    /// The same snapshot, found by the PROJECT's id. For a caller that is not a session
    /// (a project's Lead; see `fleet_caller.rs`).
    pub fn project_snapshot(&self, project_id: &str) -> Option<FleetSnapshot> {
        let projects = self.projects.lock().unwrap_or_else(|e| e.into_inner());
        let project = projects.iter().find(|p| p.id == project_id)?;
        Some(FleetSnapshot {
            project_id: project.id.clone(),
            project_path: project.path.clone(),
            sessions: project.sessions.clone(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    impl Store {
        /// Test-only constructor bypassing `data_dir()`/disk I/O. `pub(crate)` so other
        /// modules' `#[cfg(test)]` code (e.g. `fleet_mcp.rs`'s SPEC-0 regression tests) can
        /// build a real `Store` without touching the user's actual state.json.
        pub(crate) fn for_test(dir: &std::path::Path) -> Self {
            Store {
                projects: Mutex::new(Vec::new()),
                accounts: Mutex::new(Vec::new()),
                default_accounts: Mutex::new(HashMap::new()),
                trust: Mutex::new(TrustSettings::default()),
                agent_providers: Mutex::new(HashMap::new()),
                agent_endpoints: Mutex::new(HashMap::new()),
                plugins: Mutex::new(Vec::new()),
                root_chats: Mutex::new(Vec::new()),
                routes: Mutex::new(Default::default()),
                orchestration_policy: Mutex::new(Default::default()),
                policy_write: Mutex::new(()),
                profiles: Mutex::new(Vec::new()),
                products: Mutex::new(Vec::new()),
                active_profile_id: Mutex::new(None),
                provider_keys: Mutex::new(HashMap::new()),
                save_path: dir.join("state.json"),
                on_save: OnceLock::new(),
                saves: AtomicU64::new(0),
            }
        }
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("conduit_store_{tag}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn old_state_has_inert_policy_and_invalid_write_preserves_state() {
        let old = br#"{"projects":[],"accounts":[],"routes":{}}"#;
        let parsed = parse_state(old).expect("legacy state parses");
        assert_eq!(
            parsed.orchestration_policy,
            crate::orchestration_policy::PolicyDocument::default()
        );
        let future = br#"{"projects":[],"orchestrationPolicy":{"version":2,"futureKey":true}}"#;
        assert!(
            parse_state(future).is_some(),
            "unsupported policy cannot erase sessions"
        );

        let dir = temp_dir("policy_rollback");
        let store = Store::for_test(&dir);
        let project = store.add_project("/repo".into(), None);
        let before = fs::read(dir.join("state.json")).unwrap();
        let mut invalid = store.orchestration_policy();
        invalid.projects.insert(
            project.id,
            crate::orchestration_policy::PolicyOverlay {
                quota_pause_percent: Some(101),
                ..Default::default()
            },
        );
        assert!(store.set_orchestration_policy(invalid).is_err());
        assert_eq!(fs::read(dir.join("state.json")).unwrap(), before);
    }

    #[test]
    fn policy_project_write_preserves_other_scope_and_round_trips() {
        let dir = temp_dir("policy_scopes");
        let store = Store::for_test(&dir);
        let a = store.add_project("/a".into(), None);
        let b = store.add_project("/b".into(), None);
        let overlay = crate::orchestration_policy::PolicyOverlay {
            context_display: Some(true),
            ..Default::default()
        };
        store
            .set_orchestration_overlay(Some(&a.id), overlay.clone())
            .unwrap();
        store
            .set_orchestration_overlay(Some(&b.id), overlay)
            .unwrap();
        store
            .set_orchestration_overlay(Some(&a.id), Default::default())
            .unwrap();
        let state = load_state(&dir.join("state.json"));
        assert!(!state.orchestration_policy.projects.contains_key(&a.id));
        assert_eq!(
            state.orchestration_policy.projects[&b.id].context_display,
            Some(true)
        );
        assert_eq!(state.projects.len(), 2);
    }

    #[test]
    fn policy_save_failure_rolls_back_memory() {
        let dir = temp_dir("policy_io_failure").join("missing_parent");
        let store = Store::for_test(&dir);
        let mut next = store.orchestration_policy();
        next.global.context_display = Some(true);
        assert!(store.set_orchestration_policy(next).is_err());
        assert_eq!(store.orchestration_policy(), Default::default());
        assert!(!dir.join("state.json").exists());
    }

    #[test]
    fn save_fires_on_save_hook() {
        use std::sync::{atomic::Ordering, Arc};
        let store = Store::for_test(&temp_dir("on_save"));
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let h = hits.clone();
        store.set_on_save(Box::new(move || {
            h.fetch_add(1, Ordering::SeqCst);
        }));
        store.add_profile("x");
        assert!(hits.load(Ordering::SeqCst) >= 1);
    }

    #[test]
    fn a_session_no_project_owns_is_not_ours() {
        // The membership test the hook listener gates on. Claude Code fires whatever hooks
        // its settings tree carries, so a `claude` started by a plain terminal or another
        // IDE will POST to Conduit's hook port too -- with no CONDUIT_SESSION_ID, hence
        // `session=unknown`. Acting on that is how a foreign agent's turn ends up as a
        // Conduit notification.
        let dir = temp_dir("has_session");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "Session 1".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        assert!(store.has_session(&s.id), "a session we created is ours");
        assert!(
            !store.has_session("unknown"),
            "the literal fallback id is not ours"
        );
        assert!(!store.has_session(&p.id), "a PROJECT id names no session");
        assert!(!store.has_session(""), "an empty id is not ours");
    }

    #[test]
    fn add_session_without_worktree_leaves_fields_empty() {
        let dir = temp_dir("plain");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "Session 1".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        assert!(!s.use_worktree);
        assert!(s.worktree_path.is_none());
        assert!(s.branch.is_none());
    }

    #[test]
    fn a_moved_session_lands_at_the_end_and_keeps_its_id() {
        let dir = temp_dir("move_session");
        let store = Store::for_test(&dir);
        let a = store.add_project("/repo-a".into(), store.active_profile());
        let b = store.add_project("/repo-b".into(), store.active_profile());
        let mk = |project: &str, name: &str| {
            store
                .add_session(
                    project,
                    name.into(),
                    false,
                    crate::agent::AgentId::Claude,
                    SessionRole::Worker,
                )
                .unwrap()
        };
        let moved = mk(&a.id, "mover");
        let stays = mk(&a.id, "stays");
        let already = mk(&b.id, "already there");
        store
            .set_session_trust(
                &moved.id,
                SessionTrust {
                    channels: vec!["team".into()],
                    ..Default::default()
                },
            )
            .unwrap();

        assert_eq!(store.move_session(&moved.id, &b.id), Some(a.id.clone()));

        let raw = fs::read(dir.join("state.json")).unwrap();
        let state: PersistState = serde_json::from_slice(&raw).unwrap();
        let ids = |i: usize| -> Vec<String> {
            state.projects[i]
                .sessions
                .iter()
                .map(|s| s.id.clone())
                .collect()
        };
        assert_eq!(ids(0), vec![stays.id.clone()]);
        assert_eq!(ids(1), vec![already.id.clone(), moved.id.clone()]);
        assert!(state.projects[1].sessions[1].channels.is_empty());
        assert_eq!(state.projects[1].sessions[1].name, "mover");
    }

    #[test]
    fn moving_to_the_same_or_an_unknown_project_changes_nothing() {
        let dir = temp_dir("move_session_noop");
        let store = Store::for_test(&dir);
        let a = store.add_project("/repo-a".into(), store.active_profile());
        let s = store
            .add_session(
                &a.id,
                "s".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        assert_eq!(store.move_session(&s.id, &a.id), None);
        assert_eq!(store.move_session(&s.id, "no-such-project"), None);
        assert_eq!(store.move_session("no-such-session", &a.id), None);
        assert_eq!(store.list()[0].sessions.len(), 1);
    }

    #[test]
    fn stopped_and_mcp_allowlist_survive_a_save_load_round_trip() {
        // Hibernation is only useful if it outlives a restart -- otherwise restore-on-open
        // relaunches what the user stopped. This is that guarantee, through real state.json.
        let dir = temp_dir("hibernate_roundtrip");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "Session 1".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        assert!(!s.stopped, "a new session starts live");
        assert!(s.mcp_servers.is_none(), "a new session inherits MCP");

        store.set_session_stopped(&s.id, true);
        store.set_session_mcp_servers(&s.id, Some(vec!["ctx7".into()]));

        let raw = fs::read(dir.join("state.json")).unwrap();
        let state: PersistState = serde_json::from_slice(&raw).unwrap();
        let loaded = &state.projects[0].sessions[0];
        assert!(loaded.stopped);
        assert_eq!(
            loaded.mcp_servers.as_deref(),
            Some(&["ctx7".to_string()][..])
        );

        store.set_session_stopped(&s.id, false);
        let raw = fs::read(dir.join("state.json")).unwrap();
        let state: PersistState = serde_json::from_slice(&raw).unwrap();
        assert!(
            !state.projects[0].sessions[0].stopped,
            "starting clears the flag"
        );
    }

    #[test]
    fn a_session_saved_before_hibernate_existed_loads_live_and_unrestricted() {
        // Back-compat: an existing state.json has neither field. It must load as a normal
        // live session that inherits every MCP server -- not as a stopped one, and not as
        // one with an empty allowlist (which would mean "no MCP servers at all").
        let legacy = r#"{"id":"s1","name":"Old","useWorktree":false,"agent":"claude"}"#;
        let s: Session = serde_json::from_str(legacy).unwrap();
        assert!(!s.stopped);
        assert!(s.mcp_servers.is_none());
    }

    #[test]
    fn reorder_project_moves_and_clamps() {
        let dir = temp_dir("reorder_p");
        let store = Store::for_test(&dir);
        let a = store.add_project("/a".into(), store.active_profile());
        let b = store.add_project("/b".into(), store.active_profile());
        let c = store.add_project("/c".into(), store.active_profile());
        // Move first to the middle (post-removal insertion index).
        assert!(store.reorder_project(&a.id, 1));
        let order: Vec<_> = store.list().iter().map(|p| p.id.clone()).collect();
        assert_eq!(order, vec![b.id.clone(), a.id.clone(), c.id.clone()]);
        // Out-of-range clamps to the end; unknown id is a no-op returning false.
        assert!(store.reorder_project(&b.id, 99));
        let order: Vec<_> = store.list().iter().map(|p| p.id.clone()).collect();
        assert_eq!(order, vec![a.id, c.id, b.id]);
        assert!(!store.reorder_project("nope", 0));
    }

    #[test]
    fn reorder_session_moves_within_project_only() {
        let dir = temp_dir("reorder_s");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let mk = |name: &str| {
            store
                .add_session(
                    &p.id,
                    name.into(),
                    false,
                    crate::agent::AgentId::Claude,
                    SessionRole::Worker,
                )
                .unwrap()
        };
        let s1 = mk("S1");
        let s2 = mk("S2");
        let s3 = mk("S3");
        assert!(store.reorder_session(&p.id, &s3.id, 0));
        let names: Vec<_> = store.list()[0]
            .sessions
            .iter()
            .map(|s| s.name.clone())
            .collect();
        assert_eq!(names, vec!["S3", "S1", "S2"]);
        // Clamp past the end.
        assert!(store.reorder_session(&p.id, &s3.id, 42));
        let names: Vec<_> = store.list()[0]
            .sessions
            .iter()
            .map(|s| s.name.clone())
            .collect();
        assert_eq!(names, vec!["S1", "S2", "S3"]);
        // Unknown project or session: no-op, false.
        assert!(!store.reorder_session("nope", &s1.id, 0));
        assert!(!store.reorder_session(&p.id, "nope", 0));
        let _ = s2;
    }

    #[test]
    fn add_session_with_worktree_computes_path_and_branch() {
        let dir = temp_dir("wt");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "My Feature".into(),
                true,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        assert!(s.use_worktree);
        let path = s.worktree_path.unwrap();
        // Normalize separators so this holds on Windows (`\`) too; the path is built with
        // `Path::join` (native separator).
        assert!(
            path.replace('\\', "/")
                .starts_with("/repo/.claude/worktrees/"),
            "got {path}"
        );
        assert!(s.branch.unwrap().starts_with("worktree-"));
    }

    #[test]
    fn explicit_worktree_slug_replaces_the_derived_one() {
        let dir = temp_dir("wt_slug");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "Fix: push".into(),
                true,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        let s = store
            .set_session_worktree_slug(&s.id, "/repo", "fix-push-01abcd")
            .unwrap();
        assert_eq!(
            s.worktree_path.as_deref(),
            Some(crate::worktree::worktree_path("/repo", "fix-push-01abcd").as_str())
        );
        assert_eq!(s.branch.as_deref(), Some("worktree-fix-push-01abcd"));
        // The write is persisted on the stored session, not just the returned copy.
        let stored = store
            .list()
            .into_iter()
            .flat_map(|p| p.sessions)
            .find(|x| x.id == s.id)
            .unwrap();
        assert_eq!(stored.branch.as_deref(), Some("worktree-fix-push-01abcd"));
    }

    #[test]
    fn a_slug_another_session_uses_keeps_the_derived_one() {
        let dir = temp_dir("wt_slug_taken");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let add = |name: &str| {
            store
                .add_session(
                    &p.id,
                    name.into(),
                    true,
                    crate::agent::AgentId::Claude,
                    SessionRole::Worker,
                )
                .unwrap()
        };
        let first = add("First");
        let first = store
            .set_session_worktree_slug(&first.id, "/repo", "fix-a")
            .unwrap();
        let second = add("Second");
        let derived = second.worktree_path.clone();
        let second = store
            .set_session_worktree_slug(&second.id, "/repo", "fix-a")
            .unwrap();
        assert_eq!(second.worktree_path, derived, "must not share a worktree");
        assert_ne!(second.branch, first.branch, "must not share a branch");
        // The first session still holds the slug.
        assert_eq!(first.branch.as_deref(), Some("worktree-fix-a"));

        // Re-applying a session's OWN slug is not a collision.
        let again = store
            .set_session_worktree_slug(&first.id, "/repo", "fix-a")
            .unwrap();
        assert_eq!(again.branch.as_deref(), Some("worktree-fix-a"));
    }

    #[test]
    fn explicit_slug_is_ignored_for_a_session_without_a_worktree() {
        let dir = temp_dir("wt_slug_none");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "Plain".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        let s = store
            .set_session_worktree_slug(&s.id, "/repo", "fix-push-01abcd")
            .unwrap();
        assert!(s.worktree_path.is_none());
        assert!(s.branch.is_none());
    }

    #[test]
    fn session_agent_returns_stored_agent_else_claude() {
        let dir = temp_dir("lookup");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "S".into(),
                false,
                crate::agent::AgentId::Codex,
                SessionRole::Worker,
            )
            .unwrap();
        assert_eq!(store.session_agent(&s.id), crate::agent::AgentId::Codex);
        assert_eq!(
            store.session_agent("missing"),
            crate::agent::AgentId::Claude
        );
    }

    #[test]
    fn add_session_defaults_agent_to_claude() {
        let dir = temp_dir("agent_default");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "Session 1".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        assert_eq!(s.agent, crate::agent::AgentId::Claude);
    }

    #[test]
    fn old_state_json_without_agent_deserializes_as_claude() {
        let json = r#"{"id":"x","name":"n","useWorktree":false}"#;
        let s: Session = serde_json::from_str(json).unwrap();
        assert_eq!(s.agent, crate::agent::AgentId::Claude);
    }

    #[test]
    fn start_reasons_follow_the_agent_and_the_endpoint() {
        use crate::agent::AgentId::*;
        use StartReason::*;
        let none: &[String] = &[];
        let cloud = ["cloudModel".to_string()];
        assert_eq!(
            private_start_reasons(Claude, true, true, none, false),
            vec![CloudModel]
        );
        assert!(private_start_reasons(Claude, false, false, none, false).is_empty());
        assert!(private_start_reasons(Claude, true, true, &cloud, false).is_empty());
        assert!(private_start_reasons(OpenCode, true, true, none, true).is_empty());
        assert_eq!(
            private_start_reasons(OpenCode, true, true, none, false),
            vec![CloudModel]
        );
        assert_eq!(
            private_start_reasons(Hermes, true, true, none, true),
            vec![OwnMemory]
        );
        assert_eq!(
            private_start_reasons(Hermes, false, true, none, false),
            vec![OwnMemory]
        );
        assert_eq!(
            private_start_reasons(Codex, true, true, none, true),
            vec![CloudModel]
        );
        assert_eq!(
            private_start_reasons(Gemini, true, true, none, false),
            vec![CloudModel, OwnMemory]
        );
        assert_eq!(
            private_start_reasons(Gemini, true, true, &cloud, false),
            vec![OwnMemory]
        );
    }

    #[test]
    fn marking_a_session_private_again_forgets_its_consent() {
        let dir = temp_dir("consent");
        let store = Store::for_test(&dir);
        let p = store.add_project("/tmp/p".into(), None);
        let s = store
            .add_session(
                &p.id,
                "s".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        let private = SessionTrust {
            local_only: true,
            silo: true,
            ..Default::default()
        };
        store.set_session_trust(&s.id, private.clone()).unwrap();
        store.add_session_start_consent(&s.id, &[StartReason::CloudModel]);
        store.set_session_trust(&s.id, private.clone()).unwrap();
        assert_eq!(store.session_start_consent(&s.id), vec!["cloudModel"]);
        store
            .set_session_trust(&s.id, SessionTrust::default())
            .unwrap();
        store.set_session_trust(&s.id, private).unwrap();
        assert!(store.session_start_consent(&s.id).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn start_consent_round_trips_and_is_absent_when_empty() {
        let json = r#"{"id":"x","name":"n","useWorktree":false}"#;
        let mut s: Session = serde_json::from_str(json).unwrap();
        assert!(!serde_json::to_string(&s).unwrap().contains("startConsent"));
        s.start_consent = vec!["cloudModel".into(), "somethingNew".into()];
        let out = serde_json::to_string(&s).unwrap();
        assert!(
            out.contains("\"startConsent\":[\"cloudModel\",\"somethingNew\"]"),
            "{out}"
        );
        let back: Session = serde_json::from_str(&out).unwrap();
        assert_eq!(
            back.start_consent.len(),
            2,
            "an unknown reason still parses"
        );
    }

    #[test]
    fn a_state_file_with_seed_memory_still_loads_and_no_longer_writes_it() {
        let json = r#"{"id":"x","name":"n","useWorktree":false,"seedMemory":"remember this"}"#;
        let s: Session = serde_json::from_str(json).unwrap();
        let out = serde_json::to_string(&s).unwrap();
        assert!(!out.contains("seedMemory"), "{out}");
    }

    #[test]
    fn old_state_json_without_account_deserializes_as_none() {
        let json = r#"{"id":"x","name":"n","useWorktree":false}"#;
        let s: Session = serde_json::from_str(json).unwrap();
        assert_eq!(s.account_id, None);
    }

    #[test]
    fn session_account_config_dir_resolves_session_then_default() {
        let dir = temp_dir("acct");
        let store = Store::for_test(&dir);
        // add_account validates the dir exists, so create two real dirs to register.
        let work_dir = dir.join("work-dot-claude");
        let personal_dir = dir.join("personal-dot-claude");
        fs::create_dir_all(&work_dir).unwrap();
        fs::create_dir_all(&personal_dir).unwrap();
        let work = store
            .add_account("Work".into(), work_dir.to_string_lossy().into_owned())
            .unwrap();
        let personal = store
            .add_account(
                "Personal".into(),
                personal_dir.to_string_lossy().into_owned(),
            )
            .unwrap();

        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "s".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();

        // No default and no session account -> None (inherit env).
        assert_eq!(store.session_account_config_dir(&s.id), None);
        // The global default applies.
        store.set_default_account(AgentId::Claude, Some(work.id.clone()));
        assert_eq!(
            store.session_account_config_dir(&s.id),
            Some(work_dir.to_string_lossy().into_owned())
        );
        // A session-specific account overrides the default.
        store.set_session_account(&s.id, Some(personal.id.clone()));
        assert_eq!(
            store.session_account_config_dir(&s.id),
            Some(personal_dir.to_string_lossy().into_owned())
        );
        // A duplicate config dir is rejected.
        assert!(store
            .add_account("Dup".into(), work_dir.to_string_lossy().into_owned())
            .is_err());
    }

    #[test]
    fn project_default_account_beats_global_and_is_per_agent() {
        let dir = temp_dir("acct_project_default");
        let store = Store::for_test(&dir);
        let a_dir = dir.join("a");
        let b_dir = dir.join("b");
        fs::create_dir_all(&a_dir).unwrap();
        fs::create_dir_all(&b_dir).unwrap();
        let a = store
            .add_account("A".into(), a_dir.to_string_lossy().into_owned())
            .unwrap();
        let b = store
            .add_account("B".into(), b_dir.to_string_lossy().into_owned())
            .unwrap();

        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "s".into(),
                false,
                AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();

        // Global default = A; project default = B. The project default wins.
        store.set_default_account(AgentId::Claude, Some(a.id.clone()));
        store.set_project_default_account(&p.id, AgentId::Claude, Some(b.id.clone()));
        assert_eq!(
            store.session_account_config_dir(&s.id),
            Some(b_dir.to_string_lossy().into_owned()),
            "project default must beat the global default"
        );

        // A default set for a DIFFERENT agent (agy) must not leak into a Claude session.
        store.set_project_default_account(&p.id, AgentId::Claude, None);
        store.set_default_account(AgentId::Claude, None);
        store.set_default_account(AgentId::Antigravity, Some(a.id.clone()));
        assert_eq!(
            store.session_account_config_dir(&s.id),
            None,
            "an agy default must not apply to a Claude session"
        );
    }

    #[test]
    fn usage_targets_include_registered_and_filter_by_agent() {
        // NOTE: the env-default (~/.claude) entry now depends on that dir actually existing on
        // the real machine, which a unit test can't control, so this asserts only the
        // deterministic parts: registered accounts appear and are filtered by agent tag.
        let dir = temp_dir("usage_targets");
        let store = Store::for_test(&dir);
        let a_dir = dir.join("a");
        fs::create_dir_all(&a_dir).unwrap();
        let a = store
            .add_account("A".into(), a_dir.to_string_lossy().into_owned())
            .unwrap();
        let t1 = store.usage_targets(AgentId::Claude);
        assert!(
            t1.iter()
                .any(|(id, _, _)| id.as_deref() == Some(a.id.as_str())),
            "a registered claude account is a claude usage target"
        );
        // The env-default, when present, always has a None id.
        assert!(t1
            .iter()
            .all(|(id, label, _)| id.is_some() || label == "Default"));

        // An account tagged only for agy is excluded from the claude targets.
        store.set_account_agents(&a.id, vec![AgentId::Antigravity]);
        let t2 = store.usage_targets(AgentId::Claude);
        assert!(
            !t2.iter()
                .any(|(id, _, _)| id.as_deref() == Some(a.id.as_str())),
            "agy-only account is not a claude usage target"
        );
    }

    #[test]
    fn untagging_agent_prunes_that_agents_defaults() {
        let dir = temp_dir("untag_prunes");
        let store = Store::for_test(&dir);
        let a_dir = dir.join("a");
        fs::create_dir_all(&a_dir).unwrap();
        let a = store
            .add_account("A".into(), a_dir.to_string_lossy().into_owned())
            .unwrap();
        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "s".into(),
                false,
                AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        store.set_default_account(AgentId::Claude, Some(a.id.clone()));
        store.set_project_default_account(&p.id, AgentId::Claude, Some(a.id.clone()));
        assert!(store.session_account_config_dir(&s.id).is_some());
        // Untag Claude from the account: both the global and project Claude defaults drop it,
        // so the Claude session no longer resolves to that (now not-signed-in) profile.
        store.set_account_agents(&a.id, vec![AgentId::Antigravity]);
        assert_eq!(store.session_account_config_dir(&s.id), None);
        assert_eq!(store.session_account_id(&s.id), None);
    }

    #[test]
    fn session_account_id_resolves_chain() {
        let dir = temp_dir("session_acct_id");
        let store = Store::for_test(&dir);
        let a_dir = dir.join("a");
        fs::create_dir_all(&a_dir).unwrap();
        let a = store
            .add_account("A".into(), a_dir.to_string_lossy().into_owned())
            .unwrap();
        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "s".into(),
                false,
                AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        assert_eq!(store.session_account_id(&s.id), None, "nothing set -> None");
        store.set_project_default_account(&p.id, AgentId::Claude, Some(a.id.clone()));
        assert_eq!(
            store.session_account_id(&s.id).as_deref(),
            Some(a.id.as_str())
        );
    }

    #[test]
    fn agent_conversation_id_round_trips_and_is_idempotent() {
        let dir = temp_dir("agent_conv_id");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "s".into(),
                false,
                AgentId::Antigravity,
                SessionRole::Worker,
            )
            .unwrap();
        assert_eq!(store.session_agent_conversation_id(&s.id), None);
        store.set_session_agent_conversation_id(&s.id, "conv-uuid-1");
        assert_eq!(
            store.session_agent_conversation_id(&s.id).as_deref(),
            Some("conv-uuid-1")
        );
        // Re-setting the same value is a no-op (short-circuits the save) but stays correct.
        store.set_session_agent_conversation_id(&s.id, "conv-uuid-1");
        assert_eq!(
            store.session_agent_conversation_id(&s.id).as_deref(),
            Some("conv-uuid-1")
        );
    }

    #[test]
    fn a_claude_session_follows_its_conversation_past_a_clear() {
        let dir = temp_dir("claude_conv_follow");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), None);
        let a = store
            .add_session(
                &p.id,
                "a".into(),
                false,
                AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        let b = store
            .add_session(
                &p.id,
                "b".into(),
                false,
                AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();

        // Never moved: the conversation IS the pinned id, both directions.
        assert_eq!(store.claude_conversation_id(&a.id), a.id);
        assert_eq!(
            store.session_for_conversation(&a.id).as_deref(),
            Some(a.id.as_str())
        );

        // After a /clear the session is on a new conversation. Its pinned id is now one it
        // LEFT, so it must no longer map back to the session.
        store.set_session_agent_conversation_id(&a.id, "after-clear");
        assert_eq!(store.claude_conversation_id(&a.id), "after-clear");
        assert_eq!(
            store.session_for_conversation("after-clear").as_deref(),
            Some(a.id.as_str())
        );
        assert_eq!(store.session_for_conversation(&a.id), None);
        assert_eq!(store.session_for_conversation("unknown"), None);

        // Ownership counts a session's PINNED id too, not just captured ones: b's own id is
        // b's conversation even though b never captured anything.
        assert!(store.claude_conversation_claimed_elsewhere(&b.id, &a.id));
        assert!(store.claude_conversation_claimed_elsewhere("after-clear", &b.id));
        assert!(!store.claude_conversation_claimed_elsewhere("after-clear", &a.id));
        assert!(!store.claude_conversation_claimed_elsewhere("nobody", &a.id));
    }

    #[test]
    fn an_unreadable_state_file_restores_from_the_rolling_backup() {
        let dir = temp_dir("state_backup");
        let store = Store::for_test(&dir);
        let p = store.add_project("/first".into(), None); // save #1: no prior file, no backup
        store.add_project("/second".into(), None); // save #2: backs up the one-project file
        let save_path = dir.join("state.json");
        let bak = backup_path(&save_path);
        assert!(bak.exists(), "the second save should have taken a backup");
        assert!(
            !dir.join("state.json.tmp").exists(),
            "the temp file is renamed away"
        );

        // Torn / corrupt state.json: the load falls back to the backup instead of an empty
        // store (which the orphan sweep would read as "kill every live session").
        fs::write(&save_path, b"{\"projects\": [").unwrap();
        let loaded = load_state(&save_path);
        assert_eq!(loaded.projects.len(), 1);
        assert_eq!(loaded.projects[0].id, p.id);

        // A corrupt current file is never promoted over a good backup, however old it is.
        let before = fs::read(&bak).unwrap();
        fs::remove_file(&bak).unwrap();
        fs::write(&bak, &before).unwrap();
        let old = std::time::SystemTime::now() - BACKUP_MAX_AGE * 2;
        fs::File::options()
            .write(true)
            .open(&bak)
            .unwrap()
            .set_modified(old)
            .unwrap();
        rotate_backup(&save_path);
        assert_eq!(fs::read(&bak).unwrap(), before);

        // A missing state.json is a first launch: empty, and the backup is not consulted.
        fs::remove_file(&save_path).unwrap();
        assert!(load_state(&save_path).projects.is_empty());
    }

    #[test]
    fn scan_profile_dir_finds_both_layouts() {
        let tmp = std::env::temp_dir().join(format!("conduit-scan-{}", Uuid::new_v4()));
        // HOME-redirect: <root>/.claude
        let home_style = tmp.join(".claude-personal");
        fs::create_dir_all(home_style.join(".claude")).unwrap();
        // Flat CLAUDE_CONFIG_DIR: <dir>/.claude.json, no inner .claude
        let flat = tmp.join(".claude-arlo");
        fs::create_dir_all(&flat).unwrap();
        fs::write(flat.join(".claude.json"), "{}").unwrap();
        // Neither: a claude-ish folder with nothing account-shaped in it
        let junk = tmp.join(".claude-junk");
        fs::create_dir_all(junk.join("cache")).unwrap();

        let mut out = Vec::new();
        for d in [&home_style, &flat, &junk] {
            scan_profile_dir(&mut out, &[], d);
        }
        let got: Vec<(String, String)> = out
            .iter()
            .map(|a| (a.label.clone(), a.config_dir.clone()))
            .collect();
        assert_eq!(
            got,
            vec![
                (
                    "Personal".to_string(),
                    home_style.join(".claude").to_string_lossy().into_owned()
                ),
                ("Arlo".to_string(), flat.to_string_lossy().into_owned()),
            ]
        );
        // Already registered => not offered again.
        let mut again = Vec::new();
        scan_profile_dir(&mut again, &[flat.to_string_lossy().into_owned()], &flat);
        assert!(again.is_empty());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn detect_account_agents_auto_tags_claude_only() {
        // Auto-detection tags Claude only -- even when a `.gemini/antigravity-cli` dir exists
        // (which may just be Conduit's own status-line helper, not a real agy login). agy is
        // tagged manually by the user.
        let dir = temp_dir("detect_agents");
        let root = dir.join("profile");
        let claude = root.join(".claude");
        fs::create_dir_all(&claude).unwrap();
        fs::create_dir_all(root.join(".gemini").join("antigravity-cli")).unwrap();
        assert_eq!(
            detect_account_agents(&claude.to_string_lossy()),
            vec![AgentId::Claude],
            "agy must not be auto-tagged from a (possibly Conduit-created) .gemini dir"
        );
    }

    #[test]
    fn legacy_default_account_migrates_and_mirrors_on_save() {
        // Legacy state.json (single default_account, no default_accounts / agents).
        let dir = temp_dir("acct_legacy_migrate");
        fs::create_dir_all(&dir).unwrap();
        let cfg = dir.join(".claude");
        fs::create_dir_all(&cfg).unwrap();
        let legacy = format!(
            r#"{{"projects":[],"accounts":[{{"id":"acc1","label":"L","configDir":{:?}}}],"defaultAccount":"acc1"}}"#,
            cfg.to_string_lossy()
        );
        let save_path = dir.join("state.json");
        fs::write(&save_path, legacy).unwrap();

        // Build a Store pointed at that file by round-tripping through PersistState the way
        // `new()` does (for_test bypasses disk, so exercise the load+migrate logic directly).
        let data = fs::read(&save_path).unwrap();
        let state: PersistState = serde_json::from_slice(&data).unwrap();
        assert_eq!(state.default_account.as_deref(), Some("acc1"));
        assert!(
            state.default_accounts.is_empty(),
            "legacy has no per-agent map"
        );
        // The account had no `agents` tag; it must normalize to at least [Claude].
        assert!(state.accounts[0].agents.is_empty());
        assert_eq!(
            detect_account_agents(&state.accounts[0].config_dir),
            vec![AgentId::Claude]
        );
    }

    #[test]
    fn session_role_defaults_to_worker_for_old_state() {
        // A persisted session from before `role` existed must load as Worker.
        let json = r#"{"id":"s1","name":"old","useWorktree":false}"#;
        let s: Session = serde_json::from_str(json).expect("deserialize");
        assert_eq!(
            s.role,
            SessionRole::Worker,
            "missing role must default to Worker"
        );
    }

    #[test]
    fn fleet_snapshot_returns_project_and_sessions() {
        let dir = temp_dir("fleet_snap");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let c = store
            .add_session(
                &p.id,
                "Conductor".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Conductor,
            )
            .unwrap();
        store.add_session(
            &p.id,
            "w1".into(),
            false,
            crate::agent::AgentId::Claude,
            SessionRole::Worker,
        );
        let snap = store
            .fleet_snapshot(&c.id)
            .expect("snapshot for conductor id");
        assert_eq!(snap.project_path, "/repo");
        assert_eq!(snap.sessions.len(), 2, "conductor + 1 worker");
        assert!(store.fleet_snapshot("nope").is_none());
    }

    #[test]
    fn add_session_rejects_second_conductor() {
        let dir = temp_dir("conductor_unique");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let c1 = store.add_session(
            &p.id,
            "Conductor".into(),
            false,
            crate::agent::AgentId::Claude,
            SessionRole::Conductor,
        );
        assert!(c1.is_some(), "first conductor should be created");
        let c2 = store.add_session(
            &p.id,
            "Conductor2".into(),
            false,
            crate::agent::AgentId::Claude,
            SessionRole::Conductor,
        );
        assert!(c2.is_none(), "second conductor must be rejected");
        let w = store.add_session(
            &p.id,
            "w".into(),
            false,
            crate::agent::AgentId::Claude,
            SessionRole::Worker,
        );
        assert!(w.is_some(), "workers are unaffected");
    }

    #[test]
    fn conductor_never_gets_a_worktree() {
        let dir = temp_dir("conductor_no_wt");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        // use_worktree=true is ignored for a Conductor.
        let c = store
            .add_session(
                &p.id,
                "Conductor".into(),
                true,
                crate::agent::AgentId::Claude,
                SessionRole::Conductor,
            )
            .unwrap();
        assert!(
            c.worktree_path.is_none(),
            "conductor must run in project root"
        );
        assert!(c.branch.is_none());
    }

    #[test]
    fn session_role_serializes_camel_lowercase() {
        let s = Session {
            id: "c1".into(),
            name: "cond".into(),
            use_worktree: false,
            worktree_path: None,
            branch: None,
            agent: crate::agent::AgentId::Claude,
            role: SessionRole::Conductor,
            account_id: None,
            ..Default::default()
        };
        let v = serde_json::to_string(&s).unwrap();
        assert!(v.contains(r#""role":"conductor""#), "got {v}");
    }

    // ---- Trust boundaries (Feature 4) ----

    fn mk(id: &str) -> Session {
        Session {
            id: id.into(),
            name: id.into(),
            ..Default::default()
        }
    }

    #[test]
    fn agent_state_is_absent_until_reported_and_survives_a_round_trip() {
        // A session that never reported must serialize exactly as before the field existed.
        let v = serde_json::to_value(mk("quiet")).unwrap();
        assert!(v.get("agentState").is_none(), "{v}");
        let mut s = mk("busy");
        s.agent_state = Some("running".into());
        let back: Session = serde_json::from_value(serde_json::to_value(&s).unwrap()).unwrap();
        assert_eq!(back.agent_state.as_deref(), Some("running"));
        // An older file (no key) still loads.
        let old: Session =
            serde_json::from_value(serde_json::json!({"id": "x", "name": "x"})).unwrap();
        assert_eq!(old.agent_state, None);
    }

    #[test]
    fn agent_teams_is_absent_when_false_and_round_trips() {
        let mut s: Session = serde_json::from_value(serde_json::json!({
            "id": "s", "name": "n", "createdAt": 1
        }))
        .unwrap();
        assert!(
            !s.agent_teams,
            "a session written before the feature leads no team"
        );
        let v = serde_json::to_value(&s).unwrap();
        assert!(v.get("agentTeams").is_none(), "{v}");
        s.agent_teams = true;
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["agentTeams"], true);
        let back: Session = serde_json::from_value(v).unwrap();
        assert!(back.agent_teams);
    }

    #[test]
    fn auto_approve_is_absent_when_false_and_round_trips() {
        let mut s: Session = serde_json::from_value(serde_json::json!({
            "id": "s", "name": "n", "createdAt": 1
        }))
        .unwrap();
        assert!(!s.auto_approve);
        let v = serde_json::to_value(&s).unwrap();
        assert!(v.get("autoApprove").is_none(), "{v}");
        s.auto_approve = true;
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["autoApprove"], true);
    }

    #[test]
    fn keep_running_is_absent_when_false_and_round_trips() {
        let v = serde_json::to_value(mk("plain")).unwrap();
        assert!(v.get("keepRunning").is_none(), "{v}");
        let mut s = mk("pinned");
        s.keep_running = true;
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["keepRunning"], true);
        let back: Session = serde_json::from_value(v).unwrap();
        assert!(back.keep_running);
        let old: Session =
            serde_json::from_value(serde_json::json!({"id": "x", "name": "x"})).unwrap();
        assert!(!old.keep_running);
    }

    #[test]
    fn can_read_allows_self_and_equal_public_clearance() {
        let a = mk("a");
        let b = mk("b");
        assert!(can_read(&a, &a), "a session can always read itself");
        assert!(can_read(&a, &b), "public reads public");
    }

    #[test]
    fn memory_facts_name_the_project_folder_and_privacy() {
        let dir = temp_dir("memory_facts");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), None);
        let s = store
            .add_session(
                &p.id,
                "a".into(),
                false,
                AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        let f = store.memory_facts(&s.id).unwrap();
        assert_eq!(f.project_id, p.id);
        assert_eq!(f.project_path, "/repo");
        assert_eq!(f.agent, "claude");
        assert!(!f.private);
        store
            .set_session_trust(
                &s.id,
                SessionTrust {
                    local_only: true,
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(store.memory_facts(&s.id).unwrap().private);
        assert!(store.memory_facts("nobody").is_none());
        // A shared session in the folder a private session also runs in knows it.
        let other = store
            .add_session(
                &p.id,
                "b".into(),
                false,
                AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        assert!(
            store
                .memory_facts(&other.id)
                .unwrap()
                .private_shares_checkout
        );
        assert!(!store.memory_facts(&s.id).unwrap().private_shares_checkout);
    }

    #[test]
    fn silo_is_never_readable_by_others_but_reads_others() {
        let conductor = mk("c");
        let mut opencode = mk("oc");
        opencode.silo = true;
        // The crown jewel: no other agent may read the siloed session.
        assert!(!can_read(&conductor, &opencode));
        // Asymmetry: the siloed session may still read non-siloed peers.
        assert!(can_read(&opencode, &conductor));
    }

    #[test]
    fn clearance_ceiling_blocks_reading_up() {
        let public = mk("p"); // Clearance::Public by default
        let mut confidential = mk("k");
        confidential.clearance = Clearance::Confidential;
        assert!(
            !can_read(&public, &confidential),
            "public cannot read confidential"
        );
        assert!(
            can_read(&confidential, &public),
            "confidential can read public"
        );
    }

    #[test]
    fn a_siloed_session_is_unreadable_with_private_mode_off() {
        let a = mk("a");
        let silo = Session {
            silo: true,
            ..mk("s")
        };
        assert!(!may_read_session(false, &a, &silo));
        assert!(may_read_session(false, &silo, &silo));
        assert!(!may_read_session(true, &a, &silo));
    }

    #[test]
    fn clearance_applies_only_under_private_mode() {
        let low = mk("l");
        let high = Session {
            clearance: Clearance::Confidential,
            ..mk("h")
        };
        assert!(may_read_session(false, &low, &high));
        assert!(!may_read_session(true, &low, &high));
    }

    #[test]
    fn can_inject_blocks_only_self() {
        let a = mk("a");
        let b = mk("b");
        assert!(!can_inject(&a, &a));
        assert!(can_inject(&a, &b));
    }

    #[test]
    fn clearance_orders_low_to_high() {
        assert!(Clearance::Public < Clearance::Internal);
        assert!(Clearance::Internal < Clearance::Confidential);
    }

    #[test]
    fn a_worker_inherits_its_parents_privacy() {
        let parent = Session {
            silo: true,
            local_only: true,
            clearance: Clearance::Confidential,
            ..mk("p")
        };
        let t = inherited_trust(Some(&parent), Some("cheap".into()), None);
        assert!(t.silo && t.local_only);
        assert_eq!(t.clearance, Clearance::Confidential);
        assert_eq!(t.model_tier.as_deref(), Some("cheap"));
    }

    #[test]
    fn a_worker_with_no_parent_session_gets_defaults() {
        let t = inherited_trust(None, None, None);
        assert!(!t.silo && !t.local_only);
        assert_eq!(t.clearance, Clearance::Public);
    }

    #[test]
    fn a_session_without_a_parent_writes_no_parent_key_and_old_state_loads() {
        const OLD_SESSION_JSON: &str = r#"{"id":"x","name":"n","useWorktree":false}"#;
        let s: Session = serde_json::from_str(OLD_SESSION_JSON).unwrap();
        assert!(s.parent_session_id.is_none());
        assert!(!serde_json::to_string(&s)
            .unwrap()
            .contains("parentSessionId"));
        let child = Session {
            parent_session_id: Some("p".into()),
            ..mk("c")
        };
        let back: Session = serde_json::from_str(&serde_json::to_string(&child).unwrap()).unwrap();
        assert_eq!(back.parent_session_id.as_deref(), Some("p"));
    }

    #[test]
    fn old_state_json_defaults_trust_fields() {
        // A session persisted before Feature 4 must load as public / non-silo.
        let json = r#"{"id":"x","name":"n","useWorktree":false}"#;
        let s: Session = serde_json::from_str(json).unwrap();
        assert_eq!(s.clearance, Clearance::Public);
        assert!(!s.silo);
        assert!(!s.local_only);
        assert!(s.channels.is_empty());
        assert!(s.model_tier.is_none());
        // A state.json with no `trust` key defaults private_mode = false (regime inert).
        let ps: PersistState = serde_json::from_str(r#"{"projects":[]}"#).unwrap();
        assert!(!ps.trust.private_mode);
    }

    #[test]
    fn scanner_flags_secrets_and_ignores_prose() {
        assert!(scan_sensitivity("just some prose about a cat and a hat").is_empty());
        assert!(scan_sensitivity("AKIA1234567890ABCDEF")
            .iter()
            .any(|h| h.kind == "aws-access-key"));
        assert!(scan_sensitivity("token: ghp_abcDEF1234567890")
            .iter()
            .any(|h| h.kind == "github-token"));
        assert!(scan_sensitivity("-----BEGIN RSA PRIVATE KEY-----")
            .iter()
            .any(|h| h.kind == "private-key"));
        assert!(scan_sensitivity("password = hunter2")
            .iter()
            .any(|h| h.kind == "credential"));
        // sk- needs a long token tail to count, so ordinary words don't false-positive.
        assert!(scan_sensitivity("sk-abcdefghijklmnopqrstuvwxyz012345")
            .iter()
            .any(|h| h.kind == "api-key"));
        assert!(scan_sensitivity("please ask-me later about the task")
            .iter()
            .all(|h| h.kind != "api-key"));
    }

    fn sess(id: &str) -> Session {
        Session {
            id: id.into(),
            name: id.into(),
            ..Default::default()
        }
    }

    #[test]
    fn a_build_that_knows_nothing_of_isolation_still_reads_the_file() {
        // `main` (d980430) has neither field; serde ignores keys it does not know as long as
        // the structs never refuse unknown keys, a serde attribute this source must never gain.
        let src = include_str!("store.rs");
        let needle = ["deny", "unknown", "fields"].join("_");
        assert!(!src.contains(&needle));
        let mut s = sess("a");
        s.isolated = true;
        s.kept_private = true;
        let mut v = serde_json::to_value(&s).unwrap();
        v["someFutureField"] = serde_json::json!(true);
        let back: Session = serde_json::from_value(v).unwrap();
        assert!(back.isolated);
        let t: SessionTrust =
            serde_json::from_value(serde_json::json!({"silo": true, "isolated": true})).unwrap();
        assert_eq!(t.isolated, Some(true));
        let old: SessionTrust = serde_json::from_value(serde_json::json!({"silo": true})).unwrap();
        assert_eq!(old.isolated, None, "an older caller keeps the stored value");
    }

    #[test]
    fn a_conductor_stays_private_however_its_group_formed() {
        let dir = temp_dir("group3b");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let add = |n: &str, role| {
            store
                .add_session(&p.id, n.into(), true, crate::agent::AgentId::Claude, role)
                .unwrap()
        };
        let c = add("c", SessionRole::Conductor);
        let w = add("w", SessionRole::Worker);
        store.set_session_parent(&w.id, &c.id);
        let private = SessionTrust {
            silo: true,
            ..Default::default()
        };
        // Worker marked by hand first, then the Conductor.
        store.set_session_trust(&w.id, private.clone()).unwrap();
        store.set_session_trust(&c.id, private.clone()).unwrap();
        assert_eq!(
            store.set_session_trust(&c.id, SessionTrust::default()),
            Err(KEEPS_PRIVATE.to_string())
        );
        // The group formed, so it outlives the worker's privacy.
        store
            .set_session_trust(&w.id, SessionTrust::default())
            .unwrap();
        assert_eq!(
            store.set_session_trust(&c.id, SessionTrust::default()),
            Err(KEEPS_PRIVATE.to_string())
        );
        // An older state.json: a private Conductor and a private worker, no flag at all.
        let c2 = add("c2", SessionRole::Worker);
        {
            let mut projects = store.projects.lock().unwrap();
            for s in projects.iter_mut().flat_map(|p| p.sessions.iter_mut()) {
                if s.id == c2.id {
                    s.role = SessionRole::Conductor;
                    s.silo = true;
                }
                if s.id == w.id {
                    s.parent_session_id = Some(c2.id.clone());
                    s.silo = true;
                }
            }
        }
        assert_eq!(
            store.set_session_trust(&c2.id, SessionTrust::default()),
            Err(KEEPS_PRIVATE.to_string())
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn isolated_is_absent_when_off_and_round_trips_when_on() {
        let old: Session =
            serde_json::from_value(serde_json::json!({"id": "a", "name": "a"})).unwrap();
        assert!(!old.isolated && !old.kept_private);
        let v = serde_json::to_value(sess("a")).unwrap();
        assert!(
            v.get("isolated").is_none() && v.get("keptPrivate").is_none(),
            "{v}"
        );
        let mut s = sess("a");
        s.isolated = true;
        s.kept_private = true;
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["isolated"], true);
        assert_eq!(v["keptPrivate"], true);
        let back: Session = serde_json::from_value(v).unwrap();
        assert!(back.isolated && back.kept_private);
    }

    #[test]
    fn the_session_read_rule_follows_the_addendum() {
        let mut conductor = sess("c");
        conductor.role = SessionRole::Conductor;
        conductor.silo = true;
        let mut worker = sess("w");
        worker.silo = true;
        worker.parent_session_id = Some("c".into());
        let mut sibling = sess("w2");
        sibling.silo = true;
        sibling.parent_session_id = Some("c".into());
        let mut stranger = sess("x");
        stranger.local_only = true;
        let shared = sess("s");
        let mut shared_child = sess("sc");
        shared_child.parent_session_id = Some("c".into());
        for pm in [false, true] {
            assert!(session_reads(pm, &conductor, &worker), "private group");
            assert!(session_reads_board(&conductor, &worker));
            assert!(!session_reads(pm, &conductor, &stranger), "not its worker");
            assert!(
                !session_reads(pm, &worker, &sibling),
                "workers do not read each other"
            );
            assert!(
                !session_reads(pm, &worker, &conductor),
                "a worker does not read its Conductor"
            );
            assert!(
                !session_reads(pm, &shared, &worker),
                "shared never reads private"
            );
            assert!(
                !session_reads(pm, &shared, &stranger),
                "local only is private"
            );
            assert!(
                session_reads(pm, &conductor, &shared_child),
                "a private session reads shared"
            );
            assert!(session_reads(pm, &worker, &worker), "itself");
            // A shared Conductor does not read its private worker.
            let mut shared_conductor = conductor.clone();
            shared_conductor.silo = false;
            assert!(!session_reads(pm, &shared_conductor, &worker));
            assert!(!session_reads_board(&shared_conductor, &worker));
            // Private but not a Conductor: no group.
            let mut private_worker_role = conductor.clone();
            private_worker_role.role = SessionRole::Worker;
            assert!(!session_reads(pm, &private_worker_role, &worker));
            // An isolated reader reads nothing but itself.
            let mut iso = shared.clone();
            iso.isolated = true;
            assert!(!session_reads(pm, &iso, &shared_child));
            assert!(!session_reads_board(&iso, &shared_child));
            assert!(session_reads(pm, &iso, &iso));
        }
    }

    #[test]
    fn trust_updates_refuse_what_the_addendum_forbids_and_keep_the_store() {
        let dir = temp_dir("trust3b");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        let add = |name: &str, wt: bool, role: SessionRole| {
            store
                .add_session(&p.id, name.into(), wt, crate::agent::AgentId::Claude, role)
                .unwrap()
        };
        let c = add("c", false, SessionRole::Conductor);
        let iso = |on| SessionTrust {
            isolated: Some(on),
            ..Default::default()
        };
        assert_eq!(
            store.set_session_trust(&c.id, iso(true)),
            Err(ISOLATED_CONDUCTOR.to_string())
        );
        let plain = add("plain", false, SessionRole::Worker);
        assert_eq!(
            store.set_session_trust(&plain.id, iso(true)),
            Err(ISOLATED_NEEDS_WORKTREE.to_string())
        );
        let wt = add("wt", true, SessionRole::Worker);
        store.set_session_trust(&wt.id, iso(true)).unwrap();
        assert!(store.is_session_isolated(&wt.id));
        // None keeps it.
        store
            .set_session_trust(
                &wt.id,
                SessionTrust {
                    silo: true,
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(store.is_session_isolated(&wt.id));
        // A Conductor that started a private worker stays private.
        let private = SessionTrust {
            silo: true,
            ..Default::default()
        };
        store.set_session_trust(&c.id, private.clone()).unwrap();
        store.mark_kept_private(&c.id);
        assert_eq!(
            store.set_session_trust(&c.id, SessionTrust::default()),
            Err(KEEPS_PRIVATE.to_string())
        );
        assert!(store.is_session_siloed(&c.id), "unchanged");
        store.set_session_trust(&c.id, private).unwrap();
        // Readable children: a private Conductor reads its private worker.
        let w = add("w", true, SessionRole::Worker);
        store.set_session_parent(&w.id, &c.id);
        store
            .set_session_trust(
                &w.id,
                SessionTrust {
                    silo: true,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(store.readable_children(&c.id), vec![(w.id.clone(), true)]);
        assert!(store.readable_children(&w.id).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn set_session_trust_marks_sensitive_and_persists_private_mode() {
        let dir = temp_dir("trust");
        let store = Store::for_test(&dir);
        assert!(!store.is_private_mode());
        store.set_trust_settings(TrustSettings { private_mode: true });
        assert!(store.is_private_mode());

        let p = store.add_project("/repo".into(), store.active_profile());
        let s = store
            .add_session(
                &p.id,
                "s".into(),
                false,
                crate::agent::AgentId::OpenCode,
                SessionRole::Worker,
            )
            .unwrap();
        assert!(!store.is_session_siloed(&s.id));
        store
            .set_session_trust(
                &s.id,
                SessionTrust {
                    clearance: Clearance::Confidential,
                    silo: true,
                    local_only: true,
                    channels: vec!["collab".into()],
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(store.is_session_siloed(&s.id));
        assert!(store.is_session_local_only(&s.id));
        assert!(!store.is_session_local_only("missing"));
    }

    #[test]
    fn endpoint_pool_seeds_from_the_active_endpoint_and_never_overwrites_one() {
        // A state.json written before the pool existed: an active endpoint, no pool.
        let mut active = HashMap::new();
        active.insert(
            AgentId::Hermes,
            ProviderSettings {
                enabled: true,
                preset: "openrouter".into(),
                base_url: "https://openrouter.ai/api/v1".into(),
                model: "anthropic/claude-sonnet-5".into(),
                ..Default::default()
            },
        );
        // An agent the user never configured must NOT gain a blank row.
        active.insert(AgentId::OpenCode, ProviderSettings::default());

        let seeded = seed_endpoint_pool(HashMap::new(), &active);
        assert_eq!(seeded.len(), 1, "only the configured agent is seeded");
        assert_eq!(seeded[&AgentId::Hermes].len(), 1);
        assert_eq!(
            seeded[&AgentId::Hermes][0].base_url,
            "https://openrouter.ai/api/v1"
        );

        // Newer state wins: an agent that already has a pool is left exactly as it is,
        // even though its active endpoint is not the first entry.
        let mut existing = HashMap::new();
        existing.insert(
            AgentId::Hermes,
            vec![ProviderSettings {
                preset: "ollama".into(),
                base_url: "http://localhost:11434/v1".into(),
                ..Default::default()
            }],
        );
        let kept = seed_endpoint_pool(existing, &active);
        assert_eq!(kept[&AgentId::Hermes].len(), 1);
        assert_eq!(kept[&AgentId::Hermes][0].preset, "ollama");
    }

    #[test]
    fn endpoint_keys_are_per_endpoint_not_per_agent() {
        let dir = temp_dir("ep_keys");
        let store = Store::for_test(&dir);
        let cloud = "https://openrouter.ai/api/v1";
        let local = "http://localhost:11434/v1";

        store.set_provider_key_for(AgentId::Hermes, cloud, Some("  sk-or-CLOUD \n".into()));
        store.set_provider_key_for(AgentId::Hermes, local, Some("local-KEY".into()));

        // Padding trimmed, and neither endpoint can see the other's key.
        assert_eq!(
            store.provider_key_for(AgentId::Hermes, cloud).as_deref(),
            Some("sk-or-CLOUD")
        );
        assert_eq!(
            store.provider_key_for(AgentId::Hermes, local).as_deref(),
            Some("local-KEY")
        );
        // The same URL under a DIFFERENT agent is a different slot: two agents may sit
        // behind one aggregator with two keys.
        assert_eq!(store.provider_key_for(AgentId::OpenCode, cloud), None);

        store.set_provider_key_for(AgentId::Hermes, cloud, None);
        assert_eq!(store.provider_key_for(AgentId::Hermes, cloud), None);
        assert_eq!(
            store.provider_key_for(AgentId::Hermes, local).as_deref(),
            Some("local-KEY"),
            "clearing one endpoint must not clear another"
        );
    }

    #[test]
    fn a_key_set_before_the_url_is_promoted_onto_it_once() {
        let dir = temp_dir("ep_promote");
        let store = Store::for_test(&dir);
        // The order a form is filled in: key first, endpoint second.
        store.set_provider_key(AgentId::Hermes, Some("sk-or-FIRST".into()));
        store.set_provider_settings(
            AgentId::Hermes,
            ProviderSettings {
                enabled: true,
                preset: "openrouter".into(),
                base_url: "https://openrouter.ai/api/v1".into(),
                model: "anthropic/claude-sonnet-5".into(),
                ..Default::default()
            },
        );
        assert_eq!(
            store
                .provider_key_for(AgentId::Hermes, "https://openrouter.ai/api/v1")
                .as_deref(),
            Some("sk-or-FIRST"),
            "a key with no endpoint yet follows the endpoint the agent then gets"
        );

        // Once promoted the empty slot is gone, so a LATER endpoint change cannot pick the
        // same key up again -- the promotion fires at most once per agent.
        store.set_provider_settings(
            AgentId::Hermes,
            ProviderSettings {
                enabled: true,
                preset: "ollama".into(),
                base_url: "http://localhost:11434/v1".into(),
                model: "qwen3:30b-a3b".into(),
                ..Default::default()
            },
        );
        assert_eq!(
            store.provider_key_for(AgentId::Hermes, "http://localhost:11434/v1"),
            None
        );
    }

    #[test]
    fn switching_the_active_endpoint_never_carries_a_key_across() {
        let dir = temp_dir("ep_noswap");
        let store = Store::for_test(&dir);
        let local = ProviderSettings {
            enabled: true,
            preset: "ollama".into(),
            base_url: "http://localhost:11434/v1".into(),
            model: "qwen3:30b-a3b".into(),
            ..Default::default()
        };
        store.set_provider_settings(AgentId::Hermes, local.clone());
        store.set_provider_key(AgentId::Hermes, Some("local-KEY".into()));

        // Swap the active endpoint to a cloud aggregator. The local key must NOT follow --
        // that is the confusion per-endpoint keys exist to prevent.
        store.set_provider_settings(
            AgentId::Hermes,
            ProviderSettings {
                enabled: true,
                preset: "openrouter".into(),
                base_url: "https://openrouter.ai/api/v1".into(),
                model: "anthropic/claude-sonnet-5".into(),
                ..Default::default()
            },
        );
        assert_eq!(store.provider_key(AgentId::Hermes), None, "no key carried");
        // ...and the local endpoint kept its own.
        assert_eq!(
            store
                .provider_key_for(AgentId::Hermes, "http://localhost:11434/v1")
                .as_deref(),
            Some("local-KEY")
        );
    }

    #[test]
    fn the_pool_always_contains_the_active_endpoint() {
        let dir = temp_dir("ep_pool_active");
        let store = Store::for_test(&dir);
        store.set_endpoint_pool(
            AgentId::Hermes,
            vec![ProviderSettings {
                preset: "ollama".into(),
                base_url: "http://localhost:11434/v1".into(),
                ..Default::default()
            }],
        );
        store.set_provider_settings(
            AgentId::Hermes,
            ProviderSettings {
                enabled: true,
                preset: "openrouter".into(),
                base_url: "https://openrouter.ai/api/v1".into(),
                model: "anthropic/claude-sonnet-5".into(),
                ..Default::default()
            },
        );
        let pool = store.endpoint_pool(AgentId::Hermes);
        assert_eq!(pool.len(), 2, "the new active endpoint joined the pool");
        assert!(pool.iter().any(|e| e.preset == "openrouter"));
        assert!(
            pool.iter().any(|e| e.preset == "ollama"),
            "and the old one stayed"
        );

        // Editing the ACTIVE endpoint rewrites its pool entry instead of forking it. A fork
        // would offer the stale copy as somewhere to switch to.
        store.set_provider_settings(
            AgentId::Hermes,
            ProviderSettings {
                enabled: true,
                preset: "openrouter".into(),
                base_url: "https://openrouter.ai/api/v1".into(),
                model: "openai/gpt-5".into(),
                ..Default::default()
            },
        );
        let pool = store.endpoint_pool(AgentId::Hermes);
        assert_eq!(pool.len(), 2, "an edit is not a new endpoint");
        assert_eq!(
            pool.iter()
                .find(|e| e.preset == "openrouter")
                .unwrap()
                .model,
            "openai/gpt-5"
        );

        // And the pool survives a save/load round trip.
        let raw = fs::read_to_string(dir.join("state.json")).unwrap();
        let ps: PersistState = serde_json::from_str(&raw).unwrap();
        assert_eq!(ps.agent_endpoints[&AgentId::Hermes].len(), 2);
    }

    #[test]
    fn opencode_settings_persist_but_key_never_touches_disk() {
        let dir = temp_dir("oc_settings");
        let store = Store::for_test(&dir);
        assert!(!store.opencode_settings().enabled, "defaults off");

        // Padding is trimmed on the way in (a padded paste would 401 silently).
        store.set_opencode_key(Some("  sk-local-test-XYZ \n".into()));
        store.set_opencode_settings(OpenCodeSettings {
            enabled: true,
            preset: "ollama".into(),
            base_url: "http://localhost:11434/v1".into(),
            model: "qwen3:30b-a3b".into(),
            context_limit: Some(262144),
            output_limit: Some(16384),
            pin_local: true,
        });
        assert_eq!(store.opencode_key().as_deref(), Some("sk-local-test-XYZ"));

        // Settings round-trip through the persisted file; the key must NOT be in it.
        let raw = fs::read_to_string(dir.join("state.json")).unwrap();
        assert!(
            !raw.contains("sk-local-test-XYZ"),
            "API key leaked into state.json"
        );
        let ps: PersistState = serde_json::from_str(&raw).unwrap();
        assert!(ps.opencode.enabled);
        assert_eq!(ps.opencode.model, "qwen3:30b-a3b");
        assert_eq!(ps.opencode.context_limit, Some(262144));
        assert!(ps.opencode.pin_local);

        // Clearing (or setting a blank) key empties the holder.
        store.set_opencode_key(Some("   ".into()));
        assert!(store.opencode_key().is_none());
    }

    #[test]
    fn a_legacy_opencode_block_migrates_into_the_per_agent_map() {
        // A state.json written before per-agent endpoints has only the legacy slot. It
        // must be ADOPTED, not dropped -- otherwise upgrading silently unconfigures the
        // user's endpoint and their OpenCode sessions quietly go back to the cloud.
        let raw = r#"{"projects":[],"opencode":{"enabled":true,"preset":"ollama",
            "baseUrl":"http://localhost:11434/v1","model":"qwen3:30b","pinLocal":true}}"#;
        let ps: PersistState = serde_json::from_str(raw).unwrap();
        assert!(
            ps.agent_providers.is_empty(),
            "the legacy file has no per-agent map at all"
        );

        let adopted = adopt_legacy_opencode(ps.agent_providers, ps.opencode);
        let oc = adopted
            .get(&AgentId::OpenCode)
            .expect("legacy block adopted");
        assert!(oc.enabled);
        assert_eq!(oc.model, "qwen3:30b");
        assert!(oc.pin_local);
    }

    #[test]
    fn newer_per_agent_state_wins_over_the_legacy_slot() {
        // Both present means the file was written by a version that knows both. The new
        // map is the source of truth; adopting the legacy block over it would resurrect a
        // stale endpoint the user has already replaced.
        let mut per_agent = HashMap::new();
        per_agent.insert(
            AgentId::OpenCode,
            ProviderSettings {
                model: "current".into(),
                ..Default::default()
            },
        );
        let adopted = adopt_legacy_opencode(
            per_agent,
            ProviderSettings {
                model: "stale".into(),
                ..Default::default()
            },
        );
        assert_eq!(adopted[&AgentId::OpenCode].model, "current");
    }

    #[test]
    fn opencode_is_mirrored_back_into_the_legacy_slot_on_save() {
        // An older Conduit reads `opencode`, not `agent_providers`. A downgrade must still
        // find the endpoint where it left it.
        let dir = temp_dir("provider_mirror");
        let store = Store::for_test(&dir);
        store.set_provider_settings(
            AgentId::OpenCode,
            ProviderSettings {
                enabled: true,
                preset: "openrouter".into(),
                base_url: "https://openrouter.ai/api/v1".into(),
                model: "anthropic/claude-sonnet-5".into(),
                ..Default::default()
            },
        );
        let ps: PersistState =
            serde_json::from_str(&fs::read_to_string(dir.join("state.json")).unwrap()).unwrap();
        assert_eq!(ps.opencode.model, "anthropic/claude-sonnet-5");
        assert_eq!(
            ps.agent_providers.get(&AgentId::OpenCode).unwrap().model,
            "anthropic/claude-sonnet-5",
            "and the per-agent map is the source of truth"
        );
    }

    #[test]
    fn a_second_agents_endpoint_does_not_disturb_opencodes() {
        let dir = temp_dir("provider_two");
        let store = Store::for_test(&dir);
        store.set_provider_settings(
            AgentId::OpenCode,
            ProviderSettings {
                enabled: true,
                preset: "ollama".into(),
                base_url: "http://127.0.0.1:11434/v1".into(),
                model: "qwen3:30b".into(),
                ..Default::default()
            },
        );
        store.set_provider_settings(
            AgentId::Hermes,
            ProviderSettings {
                enabled: true,
                preset: "openrouter".into(),
                base_url: "https://openrouter.ai/api/v1".into(),
                model: "x-ai/grok-4".into(),
                ..Default::default()
            },
        );
        assert_eq!(
            store.provider_settings(AgentId::OpenCode).model,
            "qwen3:30b"
        );
        assert_eq!(
            store.provider_settings(AgentId::Hermes).model,
            "x-ai/grok-4"
        );
        // Keys are per agent too -- two agents behind two endpoints need two credentials.
        store.set_provider_key(AgentId::Hermes, Some("sk-or-hermes".into()));
        assert_eq!(
            store.provider_key(AgentId::Hermes).as_deref(),
            Some("sk-or-hermes")
        );
        assert!(store.provider_key(AgentId::OpenCode).is_none());
    }

    #[test]
    fn is_local_is_the_silo_test_and_pin_local_is_not() {
        // `pin_local` means "don't fall back elsewhere", which a cloud aggregator satisfies
        // completely. Reading it as containment is the bug this distinction prevents.
        let cloud = ProviderSettings {
            enabled: true,
            preset: "openrouter".into(),
            base_url: "https://openrouter.ai/api/v1".into(),
            model: "anthropic/claude-sonnet-5".into(),
            pin_local: true,
            ..Default::default()
        };
        assert!(cloud.is_ready());
        assert!(!cloud.is_local(), "pinned, but not local");

        let local = ProviderSettings {
            preset: "ollama".into(),
            ..cloud.clone()
        };
        assert!(local.is_local());

        // Enabled but half-configured is not a route to guess at.
        let half = ProviderSettings {
            model: String::new(),
            ..cloud
        };
        assert!(!half.is_ready());
    }

    #[test]
    fn old_state_json_without_opencode_defaults_disabled() {
        let ps: PersistState = serde_json::from_str(r#"{"projects":[]}"#).unwrap();
        assert!(!ps.opencode.enabled);
        assert!(ps.opencode.base_url.is_empty());
        assert!(ps.opencode.context_limit.is_none());
    }

    #[test]
    fn plugin_record_round_trips_in_persist_state() {
        let mut st = PersistState::default();
        st.plugins.push(crate::plugins::PluginRecord {
            id: "com.acme.logger".into(),
            enabled: true,
            granted_permissions: vec!["hooks:session".into()],
            consented_version: "1.0.0".into(),
            ..Default::default()
        });
        let json = serde_json::to_string(&st).unwrap();
        let back: PersistState = serde_json::from_str(&json).unwrap();
        assert_eq!(back.plugins, st.plugins);
    }

    #[test]
    fn legacy_state_without_plugins_defaults_empty() {
        let back: PersistState = serde_json::from_str(r#"{"projects":[]}"#).unwrap();
        assert!(back.plugins.is_empty());
    }

    #[test]
    fn update_plugin_record_inserts_then_mutates_in_place() {
        let dir = temp_dir("plugin_upsert");
        let store = Store::for_test(&dir);
        // First call inserts a fresh record.
        store.update_plugin_record("com.acme.logger", |r| {
            r.enabled = true;
            r.granted_permissions = vec!["hooks:session".into()];
        });
        // Second call mutates the SAME record (no duplicate row).
        store.update_plugin_record("com.acme.logger", |r| {
            r.consented_version = "1.0.0".into();
        });
        let recs = store.list_plugins();
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].id, "com.acme.logger");
        assert!(recs[0].enabled);
        assert_eq!(
            recs[0].granted_permissions,
            vec!["hooks:session".to_string()]
        );
        assert_eq!(recs[0].consented_version, "1.0.0");
        // Persisted to disk and reloads.
        assert!(dir.join("state.json").exists());
    }

    #[test]
    fn project_color_set_clear_and_persist() {
        let dir = temp_dir("proj_color");
        let store = Store::for_test(&dir);
        let p = store.add_project("/repo".into(), store.active_profile());
        assert!(p.color.is_none(), "a new project has no chosen colour");
        assert!(store.set_project_color(&p.id, Some("#c4906c".into())));
        assert_eq!(
            store.list()[0].color.as_deref(),
            Some("#c4906c"),
            "chosen colour sticks"
        );
        // Round-trips through the persisted file, and a legacy project (no field) loads.
        let data = fs::read(dir.join("state.json")).unwrap();
        let back: PersistState = serde_json::from_slice(&data).unwrap();
        assert_eq!(back.projects[0].color.as_deref(), Some("#c4906c"));
        assert!(store.set_project_color(&p.id, None));
        assert!(
            store.list()[0].color.is_none(),
            "clearing returns to derived"
        );
        assert!(!store.set_project_color("nope", None));
    }

    #[test]
    fn a_state_from_before_products_loads_with_none() {
        let old = r#"{"projects":[{"id":"p1","name":"a","path":"/a"}]}"#;
        let state: PersistState = serde_json::from_str(old).unwrap();
        assert!(state.products.is_empty());
        assert_eq!(state.projects[0].product_id, None);
    }

    #[test]
    fn products_round_trip_and_a_loose_project_writes_no_product_key() {
        let dir = temp_dir("products_rt");
        let store = Store::for_test(&dir);
        let a = store.add_project("/a".into(), None);
        let b = store.add_project("/b".into(), None);
        let arlo = store.add_product("  Arlo ", Some("work".into()));
        assert_eq!(arlo.name, "Arlo");
        assert!(store.set_project_product(&a.id, Some(arlo.id.clone())));
        assert!(store.set_product_color(&arlo.id, Some("#abc".into())));
        assert!(store.rename_product(&arlo.id, " Arlo 2 "));

        let raw: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("state.json")).unwrap()).unwrap();
        let by_id = |id: &str| {
            raw["projects"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == id)
                .unwrap()
                .clone()
        };
        assert_eq!(by_id(&a.id)["productId"], arlo.id.as_str());
        assert!(by_id(&b.id).get("productId").is_none());
        assert_eq!(
            raw["products"],
            serde_json::json!([{"id": arlo.id, "name": "Arlo 2", "color": "#abc", "profileId": "work"}])
        );
        let reloaded: PersistState = serde_json::from_value(raw).unwrap();
        assert_eq!(reloaded.products.len(), 1);
        assert_eq!(
            reloaded.projects[0].product_id.as_deref(),
            Some(arlo.id.as_str())
        );
    }

    #[test]
    fn a_project_can_only_join_a_product_that_exists() {
        let dir = temp_dir("products_join");
        let store = Store::for_test(&dir);
        let a = store.add_project("/a".into(), None);
        assert!(!store.set_project_product(&a.id, Some("nope".into())));
        assert!(!store.set_project_product("no-project", None));
        assert_eq!(store.list()[0].product_id, None);
        let arlo = store.add_product("Arlo", None);
        assert!(store.set_project_product(&a.id, Some(arlo.id.clone())));
        assert!(store.set_project_product(&a.id, None));
        assert_eq!(store.list()[0].product_id, None);
        assert!(!store.rename_product("nope", "x"));
        assert!(!store.rename_product(&arlo.id, "   "));
        assert!(!store.set_product_color("nope", None));
    }

    #[test]
    fn removing_a_product_ungroups_its_projects_and_keeps_them() {
        let dir = temp_dir("products_rm");
        let store = Store::for_test(&dir);
        let a = store.add_project("/a".into(), None);
        let b = store.add_project("/b".into(), None);
        let arlo = store.add_product("Arlo", None);
        let other = store.add_product("Other", None);
        store.set_project_product(&a.id, Some(arlo.id.clone()));
        store.set_project_product(&b.id, Some(other.id.clone()));
        assert!(store.remove_product(&arlo.id));
        assert!(!store.remove_product(&arlo.id));
        let projects = store.list();
        assert_eq!(projects.len(), 2);
        assert_eq!(projects[0].product_id, None);
        assert_eq!(projects[1].product_id.as_deref(), Some(other.id.as_str()));
        assert_eq!(store.list_products().len(), 1);
    }

    #[test]
    fn a_block_of_projects_moves_together_keeping_its_own_order() {
        let dir = temp_dir("products_block");
        let store = Store::for_test(&dir);
        let ids: Vec<String> = ["/a", "/b", "/c", "/d", "/e"]
            .iter()
            .map(|p| store.add_project((*p).into(), None).id)
            .collect();
        let order = |s: &Store| -> String {
            s.list()
                .iter()
                .map(|p| p.path.trim_start_matches('/').to_string())
                .collect()
        };
        let (a, b, c, d, e) = (&ids[0], &ids[1], &ids[2], &ids[3], &ids[4]);
        // The block is given out of order and keeps the list's order, not the argument's.
        assert!(store.move_projects_block(&[d.clone(), b.clone()], Some(a), false));
        assert_eq!(order(&store), "bdace");
        assert!(store.move_projects_block(&[b.clone(), d.clone()], Some(c), true));
        assert_eq!(order(&store), "acbde");
        assert!(store.move_projects_block(std::slice::from_ref(a), None, false));
        assert_eq!(order(&store), "cbdea");
        // Unknown ids are ignored; nothing known to move is a refusal.
        assert!(store.move_projects_block(&["nope".into(), e.clone()], Some(c), false));
        assert_eq!(order(&store), "ecbda");
        assert!(!store.move_projects_block(&["nope".into()], Some(c), false));
        // An anchor inside the block, or one that does not exist, changes nothing.
        assert!(!store.move_projects_block(&[c.clone(), b.clone()], Some(b), true));
        assert!(!store.move_projects_block(
            std::slice::from_ref(c),
            Some(&"nope".to_string()),
            true
        ));
        assert_eq!(order(&store), "ecbda");
    }

    #[test]
    fn profiles_crud_and_creation_inheritance() {
        let dir = temp_dir("profiles");
        let store = Store::for_test(&dir);

        // Default profile: no records, no active id; creations carry no profile.
        assert!(store.list_profiles().is_empty());
        assert!(store.active_profile().is_none());
        let home = store.add_project("/home-proj".into(), store.active_profile());
        assert!(home.profile_id.is_none());

        // An unknown id is refused; Some(known) and None both stick.
        assert!(!store.set_active_profile(Some("nope".into())));
        let stream = store.add_profile("  Streaming ");
        assert_eq!(stream.name, "Streaming");
        assert!(store.set_active_profile(Some(stream.id.clone())));
        assert_eq!(store.active_profile().as_deref(), Some(stream.id.as_str()));

        // Creations while a profile is active inherit it — projects and root chats both.
        let p = store.add_project("/stream-proj".into(), store.active_profile());
        assert_eq!(p.profile_id.as_deref(), Some(stream.id.as_str()));
        let chat = store.add_root_chat(store.active_profile());
        assert_eq!(chat.profile_id.as_deref(), Some(stream.id.as_str()));

        // Round-trip: the persisted file carries profiles, the active id, and memberships.
        let data = fs::read(dir.join("state.json")).unwrap();
        let reloaded = serde_json::from_slice::<PersistState>(&data).unwrap();
        assert_eq!(reloaded.profiles.len(), 1);
        assert_eq!(
            reloaded.active_profile_id.as_deref(),
            Some(stream.id.as_str())
        );
        assert_eq!(
            reloaded
                .projects
                .iter()
                .find(|x| x.id == p.id)
                .unwrap()
                .profile_id
                .as_deref(),
            Some(stream.id.as_str())
        );

        // Removal: members fall back to Default (profile_id cleared), active id resets,
        // nothing is deleted.
        assert!(store.remove_profile(&stream.id));
        assert!(!store.remove_profile(&stream.id));
        assert!(store.active_profile().is_none());
        assert!(store.list().iter().all(|proj| proj.profile_id.is_none()));
        assert!(store
            .list_root_chats()
            .iter()
            .all(|c| c.profile_id.is_none()));
        assert_eq!(store.list().len(), 2);
        assert_eq!(store.list_root_chats().len(), 1);
    }

    #[test]
    fn sessions_for_profile_scopes_by_project_and_normalizes_dangling_ids() {
        let dir = temp_dir("sessions_for_profile");
        let store = Store::for_test(&dir);

        let profile = store.add_profile("Streaming");

        // A project created while `profile` is active belongs to it.
        assert!(store.set_active_profile(Some(profile.id.clone())));
        let proj_a = store.add_project("/proj-a".into(), store.active_profile());
        let sess_a = store
            .add_session(
                &proj_a.id,
                "a".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();

        // A project created with no active profile belongs to Default.
        assert!(store.set_active_profile(None));
        let proj_default = store.add_project("/proj-default".into(), store.active_profile());
        let sess_default = store
            .add_session(
                &proj_default.id,
                "d".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();

        // A project whose profile_id points at a profile that no longer exists (e.g. the
        // record was dropped some other way than `remove_profile`, which itself clears
        // it). It must normalize to Default, not vanish or its own bogus bucket.
        let proj_dangling = store.add_project("/proj-dangling".into(), store.active_profile());
        let sess_dangling = store
            .add_session(
                &proj_dangling.id,
                "g".into(),
                false,
                crate::agent::AgentId::Claude,
                SessionRole::Worker,
            )
            .unwrap();
        {
            let mut projects = store.projects.lock().unwrap();
            let p = projects
                .iter_mut()
                .find(|p| p.id == proj_dangling.id)
                .unwrap();
            p.profile_id = Some("ghost-profile".into());
        }

        let a_sessions = store.sessions_for_profile(&Some(profile.id.clone()));
        assert_eq!(a_sessions, vec![sess_a.id.clone()]);

        let default_sessions = store.sessions_for_profile(&None);
        assert!(default_sessions.contains(&sess_default.id));
        assert!(
            default_sessions.contains(&sess_dangling.id),
            "a dangling profile id must normalize to Default: {default_sessions:?}"
        );
        assert!(!default_sessions.contains(&sess_a.id));
    }

    #[test]
    fn project_profile_for_path_ports_match_project_by_path_vectors() {
        // Ported from src/cliOpen.test.ts's `matchProjectByPath` suite. `alpha` sits
        // under a real profile and `beta/` (trailing slash stored on the PROJECT side,
        // not just the query) under Default, so a hit can be told apart by which
        // profile comes back rather than every match reading as `Some(None)`.
        let dir = temp_dir("project_profile_for_path");
        let store = Store::for_test(&dir);
        let x = store.add_profile("X");
        store.add_project("/Users/u/code/alpha".into(), Some(x.id.clone()));
        store.add_project("/Users/u/code/beta/".into(), None);

        // Exact match.
        assert_eq!(
            store.project_profile_for_path("/Users/u/code/alpha"),
            Some(Some(x.id.clone()))
        );

        // Trailing slash on either side of the comparison.
        assert_eq!(
            store.project_profile_for_path("/Users/u/code/alpha/"),
            Some(Some(x.id.clone()))
        );
        assert_eq!(
            store.project_profile_for_path("/Users/u/code/beta"),
            Some(None)
        );

        // Non-member path -> None, so the caller falls back to the focused window.
        assert_eq!(store.project_profile_for_path("/Users/u/code/gamma"), None);

        // A prefix is never a subdirectory/containment match.
        assert_eq!(
            store.project_profile_for_path("/Users/u/code/alpha-2"),
            None
        );
        assert_eq!(store.project_profile_for_path("/Users/u/code"), None);

        // Empty and root paths never match.
        assert_eq!(store.project_profile_for_path(""), None);
        assert_eq!(store.project_profile_for_path("/"), None);
    }

    #[test]
    fn project_profile_for_path_is_case_insensitive_on_windows_paths() {
        let dir = temp_dir("project_profile_for_path_windows");
        let store = Store::for_test(&dir);
        store.add_project("C:\\Users\\u\\Code\\Alpha".into(), None);
        assert_eq!(
            store.project_profile_for_path("c:/users/u/code/alpha"),
            Some(None)
        );
    }

    #[test]
    fn project_profile_for_path_normalizes_a_dangling_profile_to_default() {
        let dir = temp_dir("project_profile_for_path_dangling");
        let store = Store::for_test(&dir);
        let proj = store.add_project("/proj".into(), Some("ghost-profile".into()));
        // `profile_id` names a profile record that was never created -- must normalize
        // to Default (None), the same rule `sessions_for_profile` applies, so
        // `WindowRegistry::label_for` never gets asked about an id no window is
        // registered under.
        assert_eq!(store.project_profile_for_path(&proj.path), Some(None));
    }

    #[test]
    fn add_project_stamps_argument_not_global() {
        // A project created from a secondary profile window must be stamped with THAT
        // window's profile, regardless of what the global active profile currently is --
        // another window could have changed it in between.
        let dir = temp_dir("add_project_stamps_argument");
        let store = Store::for_test(&dir);
        assert!(store.active_profile().is_none());
        let p = store.add_project("/tmp/x".into(), Some("p1".into()));
        assert_eq!(p.profile_id.as_deref(), Some("p1"));
    }

    #[test]
    fn add_root_chat_stamps_none_argument_over_active_global() {
        let dir = temp_dir("add_root_chat_stamps_none");
        let store = Store::for_test(&dir);
        let profile = store.add_profile("Work");
        assert!(store.set_active_profile(Some(profile.id.clone())));
        // The global says `profile`, but an explicit None argument must still win.
        let chat = store.add_root_chat(None);
        assert_eq!(chat.profile_id, None);
    }

    #[test]
    fn root_chat_crud_and_account_pinning() {
        let dir = temp_dir("root_chat");
        let store = Store::for_test(&dir);
        // Pin: the global Claude default at creation time travels onto the chat.
        store.set_default_account(crate::agent::AgentId::Claude, Some("acct-1".into()));
        let chat = store.add_root_chat(store.active_profile());
        assert_eq!(chat.title, "New Chat");
        assert_eq!(chat.account_id.as_deref(), Some("acct-1"));
        assert!(chat.created_at > 0);
        // Changing the default later does NOT rebind an existing chat.
        store.set_default_account(crate::agent::AgentId::Claude, Some("acct-2".into()));
        assert_eq!(
            store.root_chat(&chat.id).unwrap().account_id.as_deref(),
            Some("acct-1")
        );
        assert!(store.rename_root_chat(&chat.id, "Q3 Roadmap"));
        assert_eq!(store.root_chat(&chat.id).unwrap().title, "Q3 Roadmap");
        assert!(!store.rename_root_chat("nope", "x"));
        assert_eq!(store.list_root_chats().len(), 1);
        assert!(store.remove_root_chat(&chat.id));
        assert!(store.list_root_chats().is_empty());
        // Persisted to disk (save runs on every mutation).
        assert!(dir.join("state.json").exists());
    }

    #[test]
    fn a_chat_scope_selects_profiles_and_single_projects() {
        let known: HashSet<String> = ["work".to_string()].into_iter().collect();
        let mk = |id: &str, profile: Option<&str>| Project {
            id: id.into(),
            profile_id: profile.map(String::from),
            ..serde_json::from_value(serde_json::json!({"id": id, "name": id, "path": "/x"}))
                .unwrap()
        };
        let work = mk("w", Some("work"));
        let home = mk("h", None);
        let stranded = mk("s", Some("deleted-profile"));
        assert!(project_in_scope(None, &home, &known));
        let only_work = ChatScope {
            profiles: vec![Some("work".into())],
            ..Default::default()
        };
        assert!(project_in_scope(Some(&only_work), &work, &known));
        assert!(!project_in_scope(Some(&only_work), &home, &known));
        let default_plus_one = ChatScope {
            profiles: vec![None],
            projects: vec!["w".into()],
            ..Default::default()
        };
        assert!(project_in_scope(Some(&default_plus_one), &home, &known));
        assert!(project_in_scope(Some(&default_plus_one), &stranded, &known));
        assert!(project_in_scope(Some(&default_plus_one), &work, &known));
        assert!(!project_in_scope(
            Some(&ChatScope::default()),
            &home,
            &known
        ));
        let all = ChatScope {
            all_profiles: true,
            ..Default::default()
        };
        assert!(project_in_scope(Some(&all), &work, &known));
    }

    #[test]
    fn an_empty_scope_means_nothing_attached_and_none_means_everything() {
        let dir = temp_dir("empty-scope");
        let store = Store::for_test(&dir);
        let a = store.add_project("/a".into(), store.active_profile());
        store.add_project("/b".into(), store.active_profile());
        // What the phone sends for a new chat: nothing attached, so nothing visible.
        let empty = store.add_root_chat_with(None, Some(ChatScope::default()), true);
        assert!(store.projects_for_chat(&empty.id).is_empty());
        // The chat's own profile is NOT implied by an empty scope.
        let listed =
            store.add_root_chat_with(store.active_profile(), Some(ChatScope::default()), true);
        assert!(store.projects_for_chat(&listed.id).is_empty());
        // A chat from before scopes (None) still sees every project.
        let legacy = store.add_root_chat_with(None, None, false);
        assert_eq!(store.projects_for_chat(&legacy.id).len(), 2);
        // Attaching one project later (`rootchatscope`) makes exactly that one visible.
        assert!(store.set_root_chat_scope(
            &empty.id,
            Some(ChatScope {
                projects: vec![a.id.clone()],
                ..Default::default()
            })
        ));
        let seen: Vec<String> = store
            .projects_for_chat(&empty.id)
            .into_iter()
            .map(|p| p.id)
            .collect();
        assert_eq!(seen, vec![a.id]);
        // ...and detaching everything goes back to nothing.
        assert!(store.set_root_chat_scope(&empty.id, Some(ChatScope::default())));
        assert!(store.projects_for_chat(&empty.id).is_empty());
        // The wire form of an empty scope parses as Some(empty), never as None.
        let wire: Option<ChatScope> = serde_json::from_value(
            serde_json::json!({"allProfiles": false, "profiles": [], "projects": []}),
        )
        .unwrap();
        assert_eq!(wire, Some(ChatScope::default()));
    }

    #[test]
    fn an_old_root_chat_has_no_scope_and_was_never_on_a_phone() {
        let c: RootChat =
            serde_json::from_value(serde_json::json!({"id": "c", "title": "t"})).unwrap();
        assert!(c.scope.is_none() && !c.phone);
        let v = serde_json::to_value(&c).unwrap();
        assert!(v.get("scope").is_none() && v.get("phone").is_none());
    }

    #[test]
    fn an_old_root_chat_runs_claude_with_no_options_and_writes_none_back() {
        let c: RootChat =
            serde_json::from_value(serde_json::json!({"id": "c", "title": "t"})).unwrap();
        assert_eq!(c.agent, AgentId::Claude);
        assert!(c.model.is_none() && c.effort.is_none() && !c.research && c.mcps.is_empty());
        let v = serde_json::to_value(&c).unwrap();
        for k in [
            "agent",
            "model",
            "effort",
            "research",
            "mcps",
            "agyConversationId",
        ] {
            assert!(
                v.get(k).is_none(),
                "{k} must be skipped at its default: {v}"
            );
        }
        // An agent id this build does not know degrades to Claude instead of failing the load.
        let odd: RootChat =
            serde_json::from_value(serde_json::json!({"id": "c", "title": "t", "agent": "gpt-9"}))
                .unwrap();
        assert_eq!(odd.agent, AgentId::Claude);
        let agy: RootChat = serde_json::from_value(serde_json::json!({
            "id": "c", "title": "t", "agent": "antigravity", "model": "m", "effort": "high",
            "research": true, "mcps": ["x"], "agyConversationId": "u"
        }))
        .unwrap();
        let back = serde_json::to_value(&agy).unwrap();
        assert_eq!(back["agent"], "antigravity");
        assert_eq!(back["mcps"], serde_json::json!(["x"]));
        assert_eq!(back["agyConversationId"], "u");
    }

    #[test]
    fn root_chat_settings_change_only_what_was_sent() {
        let dir = temp_dir("root_chat_settings");
        let store = Store::for_test(&dir);
        let chat = store.add_root_chat_opts(
            None,
            None,
            true,
            RootChatOptions {
                agent: AgentId::Antigravity,
                model: Some("m1".into()),
                effort: Some("low".into()),
                ..Default::default()
            },
        );
        assert_eq!(chat.agent, AgentId::Antigravity);
        let c = store
            .set_root_chat_settings(&chat.id, None, Some(None), Some(true), None)
            .unwrap();
        assert_eq!(c.model.as_deref(), Some("m1"));
        assert!(c.effort.is_none());
        assert!(c.research);
        assert!(store
            .set_root_chat_settings("nope", None, None, None, None)
            .is_none());
        store.set_root_chat_agy_conversation(&chat.id, "conv");
        assert_eq!(
            store
                .root_chat(&chat.id)
                .unwrap()
                .agy_conversation_id
                .as_deref(),
            Some("conv")
        );
    }

    #[test]
    fn root_chat_config_dir_resolves_pinned_account() {
        let dir = temp_dir("root_chat_cfg");
        let store = Store::for_test(&dir);
        // add_account validates the dir exists, so register a real temp path.
        let profile = dir.join("claude-work");
        fs::create_dir_all(&profile).unwrap();
        let acct = store
            .add_account("Work".into(), profile.to_string_lossy().into_owned())
            .unwrap();
        store.set_default_account(crate::agent::AgentId::Claude, Some(acct.id.clone()));
        let chat = store.add_root_chat(store.active_profile());
        assert_eq!(
            store.root_chat_config_dir(&chat.id).as_deref(),
            Some(profile.to_string_lossy().as_ref())
        );
        // No default at creation -> no pinned account -> None (caller falls back to
        // pty::claude_projects_dir()).
        store.set_default_account(crate::agent::AgentId::Claude, None);
        let bare = store.add_root_chat(store.active_profile());
        assert!(store.root_chat_config_dir(&bare.id).is_none());
    }

    #[test]
    fn persist_state_root_chats_roundtrip_and_legacy_default() {
        let back: PersistState = serde_json::from_str(r#"{"projects":[]}"#).unwrap();
        assert!(
            back.root_chats.is_empty(),
            "legacy state loads without the field"
        );
        let st = PersistState {
            root_chats: vec![RootChat {
                id: "c1".into(),
                title: "Roadmap".into(),
                account_id: Some("a1".into()),
                created_at: 1_724_000_000,
                profile_id: None,
                scope: None,
                phone: false,
                ..Default::default()
            }],
            ..Default::default()
        };
        let json = serde_json::to_string(&st).unwrap();
        assert!(
            json.contains("\"accountId\":\"a1\""),
            "camelCase wire shape: {json}"
        );
        let back: PersistState = serde_json::from_str(&json).unwrap();
        assert_eq!(back.root_chats.len(), 1);
        assert_eq!(back.root_chats[0].title, "Roadmap");
    }

    #[test]
    fn peeked_private_is_sticky_and_absent_until_set() {
        let chat = RootChat {
            id: "c1".into(),
            ..Default::default()
        };
        let json = serde_json::to_string(&chat).unwrap();
        assert!(
            !json.contains("peekedPrivate"),
            "omitted while false: {json}"
        );
        let back: RootChat = serde_json::from_str(r#"{"id":"c1","title":"t"}"#).unwrap();
        assert!(!back.peeked_private, "an old chat has not peeked");
        let marked = RootChat {
            peeked_private: true,
            ..chat
        };
        let json = serde_json::to_string(&marked).unwrap();
        assert!(json.contains("\"peekedPrivate\":true"), "{json}");
        let back: RootChat = serde_json::from_str(&json).unwrap();
        assert!(back.peeked_private, "survives a round trip");
    }

    #[test]
    fn a_layout_written_before_cross_project_panes_still_loads() {
        // Every tab in every existing state.json lacks `projectId`. If that stopped
        // deserializing, the update would open to an empty workspace on every machine.
        let tab: WsTab = serde_json::from_str(r#"{"kind":"session","ref":"s1"}"#).unwrap();
        assert_eq!(tab.r#ref, "s1");
        assert!(!tab.preview);
        assert_eq!(
            tab.project_id, None,
            "an old tab is a LOCAL tab, not an orphan"
        );
    }

    #[test]
    fn a_borrowed_tab_survives_a_round_trip_and_a_local_one_stays_lean() {
        // The whole cross-project feature is one optional field; if serde drops it on
        // write, the split silently collapses to same-project on the next launch.
        let borrowed = WsTab {
            kind: "session".into(),
            r#ref: "s2".into(),
            preview: false,
            project_id: Some("proj-b".into()),
        };
        let json = serde_json::to_string(&borrowed).unwrap();
        assert!(json.contains(r#""projectId":"proj-b""#), "{json}");
        let back: WsTab = serde_json::from_str(&json).unwrap();
        assert_eq!(back.project_id.as_deref(), Some("proj-b"));

        // skip_serializing_if keeps the common case exactly as small as it was.
        let local = WsTab {
            kind: "session".into(),
            r#ref: "s1".into(),
            preview: false,
            project_id: None,
        };
        assert!(!serde_json::to_string(&local).unwrap().contains("projectId"));
    }

    #[test]
    fn a_layout_from_before_the_pane_grid_still_loads_and_grows_no_key() {
        // Every layout in every existing state.json has no `grid`. It must read as a
        // plain row, and writing it back must not add the key: a flat layout is what a
        // build from before the grid writes.
        let json = r#"{"groups":[{"id":"g1","tabs":[],"activeRef":null}],"activeGroupId":"g1","weights":[1.0]}"#;
        let old: ProjectLayout = serde_json::from_str(json).unwrap();
        assert!(old.grid.is_none());
        assert!(!serde_json::to_string(&old).unwrap().contains("grid"));
    }

    #[test]
    fn a_pane_grid_survives_a_round_trip_whatever_its_shape() {
        let json = r#"{"groups":[],"activeGroupId":null,"weights":[],"grid":{"dir":"col","children":[{"group":"a"},{"group":"b"}],"weights":[0.5,0.5]}}"#;
        let l: ProjectLayout = serde_json::from_str(json).unwrap();
        let back = serde_json::to_string(&l).unwrap();
        assert!(back.contains(r#""dir":"col""#), "{back}");
        // The frontend validates the tree. Rust must load ANY value there, because one
        // unparseable layout is an empty store, and an empty store is every live session
        // read as an orphan.
        for odd in ["7", r#""x""#, "[1,2]", r#"{"dir":"diagonal"}"#, "null"] {
            let json = format!(r#"{{"groups":[],"weights":[],"grid":{odd}}}"#);
            assert!(
                serde_json::from_str::<ProjectLayout>(&json).is_ok(),
                "grid {odd} must not fail the layout"
            );
        }
    }

    #[test]
    fn ide_port_absent_for_old_sessions_and_round_trips() {
        // IDE announce (2026-09-23 spec): the PORT persists so a warm re-attach can
        // re-bind it and keep a still-running claude's env valid. The TOKEN is
        // deliberately NOT persisted (Secrets rule) — fresh per start, claude re-reads
        // the lock file on reconnect.
        let old: Session = serde_json::from_str(r#"{"id":"s","name":"n"}"#).unwrap();
        assert_eq!(old.ide_port, None);
        assert!(
            !serde_json::to_string(&old).unwrap().contains("idePort"),
            "absent field must not serialize"
        );
        let mut s = old;
        s.ide_port = Some(61234);
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains(r#""idePort":61234"#), "{json}");
        let back: Session = serde_json::from_str(&json).unwrap();
        assert_eq!(back.ide_port, Some(61234));
    }

    #[test]
    fn every_persisted_enum_round_trips_through_its_own_wire_string() {
        // Serialize is derived, `from_wire` is hand-written, and nothing but this test stops
        // the two drifting the day a variant is added or renamed.
        fn round_trip<T>(values: &[T])
        where
            T: Serialize + PersistedEnum + std::fmt::Debug + PartialEq + Copy,
        {
            for v in values {
                let json = serde_json::to_string(v).unwrap();
                let wire = json.trim_matches('"');
                assert_eq!(
                    T::from_wire(wire),
                    Some(*v),
                    "{wire} does not parse back to {v:?}"
                );
            }
        }
        round_trip(&[SessionRole::Worker, SessionRole::Conductor]);
        round_trip(&[
            Clearance::Public,
            Clearance::Internal,
            Clearance::Confidential,
        ]);
        round_trip(&[
            AgentId::Claude,
            AgentId::Codex,
            AgentId::Gemini,
            AgentId::OpenCode,
            AgentId::Antigravity,
            AgentId::CommandCode,
            AgentId::Hermes,
            AgentId::ConduitCode,
        ]);
    }

    #[test]
    fn an_unknown_enum_value_becomes_the_default_rather_than_failing() {
        assert_eq!(
            serde_json::from_str::<AgentId>(r#""a-future-agent""#).unwrap(),
            AgentId::Claude
        );
        assert_eq!(
            serde_json::from_str::<SessionRole>(r#""overseer""#).unwrap(),
            SessionRole::Worker
        );
        assert_eq!(
            serde_json::from_str::<Clearance>(r#""top-secret""#).unwrap(),
            Clearance::Public
        );
    }

    #[test]
    fn one_unreadable_agent_string_does_not_cost_the_whole_state_file() {
        // The failure this prevents is not cosmetic. serde aborts the WHOLE document on one
        // bad value; a Store that fails to load is an EMPTY store; and an empty store makes
        // every live tmux session an orphan, so the startup sweep kills every running agent.
        // A downgrade past a newly added agent is all it takes to produce the bad value.
        let json = r#"{
            "projects": [{
                "id": "p1", "name": "proj", "path": "/tmp/p1",
                "sessions": [
                    {"id": "s1", "name": "known", "useWorktree": false, "agent": "claude"},
                    {"id": "s2", "name": "from the future", "useWorktree": false,
                     "agent": "quantum-code", "role": "overseer", "clearance": "cosmic"}
                ]
            }],
            "defaultAccounts": {"quantum-code": "acct-1"}
        }"#;
        let back: PersistState = serde_json::from_str(json).expect("state must still load");
        assert_eq!(back.projects.len(), 1, "the project survives");
        let sessions = &back.projects[0].sessions;
        assert_eq!(sessions.len(), 2, "both sessions survive");
        assert_eq!(sessions[0].agent, AgentId::Claude);
        // The unreadable one degrades to the safest variant of each field, and keeps its
        // identity -- which is what lets its tmux session still be recognized as live.
        assert_eq!(sessions[1].id, "s2");
        assert_eq!(sessions[1].agent, AgentId::Claude);
        assert_eq!(sessions[1].role, SessionRole::Worker);
        assert_eq!(sessions[1].clearance, Clearance::Public);
        // Also covers the MAP KEY position, which a field-level `deserialize_with` could not.
        assert_eq!(
            back.default_accounts
                .get(&AgentId::Claude)
                .map(String::as_str),
            Some("acct-1")
        );
    }
}
