//! Agent provider adapters: how to launch and detect each terminal coding agent.

use std::path::{Path, PathBuf};

/// Which coding-agent CLI a session runs. Persisted on each Session; serializes as a
/// lowercase string ("claude"/"codex"/"gemini"/"opencode"/"antigravity"/"commandcode"/"hermes"/"conduitcode").
/// Unknown/absent → Claude, and that back-compat promise is now KEPT rather than merely
/// documented: see `store::PersistedEnum` for what one unreadable value used to cost.
/// `Hash`/`Eq` let it key the per-agent default-account maps (serde emits it as a JSON string
/// key), which is also why the lenient read lives on the type and not on a field.
#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
#[serde(rename_all = "lowercase")]
pub enum AgentId {
    #[default]
    Claude,
    Codex,
    Gemini,
    OpenCode,
    Antigravity,
    CommandCode,
    Hermes,
    ConduitCode,
}

impl crate::store::PersistedEnum for AgentId {
    fn from_wire(s: &str) -> Option<Self> {
        match s {
            "claude" => Some(AgentId::Claude),
            "codex" => Some(AgentId::Codex),
            "gemini" => Some(AgentId::Gemini),
            "opencode" => Some(AgentId::OpenCode),
            "antigravity" => Some(AgentId::Antigravity),
            "commandcode" => Some(AgentId::CommandCode),
            "hermes" => Some(AgentId::Hermes),
            "conduitcode" => Some(AgentId::ConduitCode),
            _ => None,
        }
    }
}

impl<'de> serde::Deserialize<'de> for AgentId {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        crate::store::deserialize_lenient(d)
    }
}

/// Descriptor for a single MCP server passed to the CLI command builders.
#[derive(serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct McpServer {
    pub name: String,
    pub transport: String, // "stdio" | "http"
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub env: Vec<(String, String)>, // [(K, V)]
}

/// The `--disallowedTools` entries that keep a PRIVATE Claude session from calling a
/// connected service: `mcp__<name>` denies every tool of that server.
///
/// A service is hosted by someone else, and a private session (`silo || local_only`) is
/// one whose work must not leave this computer. The services are registered for every
/// session of the user (`claude mcp add -s user`), so the session is told not to call
/// them rather than not told they exist. Claude only: this is Claude's flag, and no other
/// agent has a measured equivalent. A name that is not plainly a name is dropped, so
/// nothing a user typed can become a second flag.
pub fn service_denies(is_claude: bool, private: bool, service_names: &[String]) -> Vec<String> {
    if !is_claude || !private {
        return Vec::new();
    }
    service_names
        .iter()
        .filter(|name| {
            !name.is_empty()
                && name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        })
        .map(|name| format!("mcp__{name}"))
        .collect()
}

/// The environment variable a Codex session's docs-server key rides in (memory stage 3).
pub const CODEX_DOCS_KEY_ENV: &str = "CONDUIT_DOCS_KEY";

/// Codex's `-c` overrides for memory (memory stage 3): the docs server by address, its key
/// from `CODEX_DOCS_KEY_ENV` as a bearer header (never in argv), and, for a private
/// session, Codex's own memories switched off. No value holds a quote: cmd.exe splits a
/// `-c` value at one (`hooks::codex_hook_overrides`), and Codex reads a value that is not
/// TOML as a plain string. A url with a quote, a space or `%` gives no server entries.
pub fn codex_memory_overrides(docs_url: Option<&str>, private: bool) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(url) = docs_url.filter(|u| {
        !u.is_empty()
            && !u.contains(['"', '\'', ' ', '%', '\\'])
            && !u.chars().any(char::is_control)
    }) {
        out.push(format!("mcp_servers.conduit-docs.url={url}"));
        out.push(format!(
            "mcp_servers.conduit-docs.bearer_token_env_var={CODEX_DOCS_KEY_ENV}"
        ));
    }
    if private {
        out.push("features.memories=false".into());
        out.push("memories.generate_memories=false".into());
        out.push("memories.use_memories=false".into());
    }
    out
}

/// Build a `--mcp-config` document for ONE session's allowlist. Emits the standard
/// `{"mcpServers": {...}}` shape: stdio servers as `{command, args, env}`, http servers as
/// `{"type": "http", "url": ...}`. `fleet_block` is `fleet::mcp_config_json`'s output for a
/// Conductor or fleet worker; merging it here is what keeps `--strict-mcp-config` from
/// stripping the fleet server out from under an orchestrating session.
///
/// Paired with `--strict-mcp-config`, this file becomes the session's ENTIRE MCP surface --
/// which is the point: an MCP server costs memory in every session that loads it, and
/// user-scope registration (`claude mcp add -s user`) loads all of them everywhere.
pub fn session_mcp_config_json(servers: &[McpServer], fleet_block: Option<&str>) -> String {
    let mut map = serde_json::Map::new();
    // The fleet block goes in first so an allowlisted server with a colliding name
    // overrides it rather than being silently dropped -- a user-named server winning its
    // own name is the less surprising of the two.
    if let Some(raw) = fleet_block {
        if let Ok(serde_json::Value::Object(obj)) = serde_json::from_str::<serde_json::Value>(raw) {
            if let Some(serde_json::Value::Object(inner)) = obj.get("mcpServers") {
                for (k, v) in inner {
                    map.insert(k.clone(), v.clone());
                }
            }
        }
    }
    for s in servers {
        let entry = if s.transport == "http" {
            serde_json::json!({ "type": "http", "url": s.url })
        } else {
            let env: serde_json::Map<String, serde_json::Value> = s
                .env
                .iter()
                .map(|(k, v)| (k.clone(), serde_json::Value::String(v.clone())))
                .collect();
            serde_json::json!({ "command": s.command, "args": s.args, "env": env })
        };
        map.insert(s.name.clone(), entry);
    }
    serde_json::json!({ "mcpServers": serde_json::Value::Object(map) }).to_string()
}

/// Add one more `{"mcpServers": {...}}` block (the machines server) to a config document
/// that may already exist. With no document, or one that will not parse, the result is the
/// block alone. A server already in the document under the same name keeps its entry
/// replaced by the block's: both are Conduit's own, and the block is the newer.
pub fn add_mcp_block(existing: Option<&str>, block: &str) -> String {
    let servers_of = |raw: &str| {
        serde_json::from_str::<serde_json::Value>(raw)
            .ok()
            .and_then(|v| v.get("mcpServers").and_then(|m| m.as_object()).cloned())
            .unwrap_or_default()
    };
    let mut map = existing.map(servers_of).unwrap_or_default();
    map.extend(servers_of(block));
    serde_json::json!({ "mcpServers": serde_json::Value::Object(map) }).to_string()
}

/// The MCP servers a plugin declares in its own `.mcp.json`, resolved so they can be
/// launched from a plain `--mcp-config` file instead of by the plugin loader.
///
/// This exists because `--strict-mcp-config` suppresses plugin-provided MCP servers.
/// (Verified empirically against Claude Code v2.1.222: with `--plugin-dir` alone, or with
/// `--plugin-dir --mcp-config`, a continuity tool call reaches its database; add
/// `--strict-mcp-config` and it never runs. The plugin's skills and hooks keep working, so
/// the failure is silent — the session still believes it has the tools.) A session that
/// trims its MCP list must not thereby lose the coordination tools its project enabled, so
/// the plugin's declarations are folded into the generated config.
///
/// Reading the plugin's own manifest keeps ONE source of truth: if continuity changes how
/// its server launches, this follows automatically. Two substitutions are applied:
/// `${CLAUDE_PLUGIN_ROOT}` becomes the real directory, and any `${user_config.*}` value is
/// dropped — Conduit never sets plugin user config, and passing the literal placeholder
/// through as an env value would be worse than omitting it (continuity treats every one of
/// them as optional and falls back to local mode).
pub fn plugin_mcp_servers(plugin_dir: &str, manifest_json: &str) -> Vec<McpServer> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(manifest_json) else {
        return Vec::new();
    };
    let Some(map) = v.get("mcpServers").and_then(|m| m.as_object()) else {
        return Vec::new();
    };
    let subst = |s: &str| s.replace("${CLAUDE_PLUGIN_ROOT}", plugin_dir);
    map.iter()
        .map(|(name, def)| {
            let env = def
                .get("env")
                .and_then(|e| e.as_object())
                .map(|e| {
                    e.iter()
                        .filter_map(|(k, val)| {
                            let raw = val.as_str()?;
                            let resolved = subst(raw);
                            // An unresolved placeholder is a value we cannot supply.
                            (!resolved.contains("${")).then(|| (k.clone(), resolved))
                        })
                        .collect()
                })
                .unwrap_or_default();
            McpServer {
                name: name.clone(),
                transport: if def.get("url").is_some() {
                    "http".to_string()
                } else {
                    "stdio".to_string()
                },
                command: def
                    .get("command")
                    .and_then(|c| c.as_str())
                    .map(subst)
                    .unwrap_or_default(),
                args: def
                    .get("args")
                    .and_then(|a| a.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str()).map(&subst).collect())
                    .unwrap_or_default(),
                url: def
                    .get("url")
                    .and_then(|u| u.as_str())
                    .map(subst)
                    .unwrap_or_default(),
                env,
            }
        })
        .collect()
}

/// Shell-quote a single token: return it bare if it's safe, otherwise single-quote it.
fn sh_quote(s: &str) -> String {
    if !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./:@=".contains(c))
    {
        s.to_string()
    } else {
        format!("'{}'", s.replace('\'', "'\\''"))
    }
}

/// The HOME-redirect env for a `.claude`-style account profile, shared by the Claude and
/// Antigravity adapters (agy reads `.gemini/antigravity-cli` under the same profile root).
///
/// A `.claude` account set up via a HOME-redirect launcher (e.g. a `claude-personal` shim)
/// keeps its `.claude.json` -- the record of the logged-in account, onboarding, and trust
/// state -- at the PROFILE ROOT, not inside `.claude`. `CLAUDE_CONFIG_DIR` only redirects the
/// `.claude` dir, so an interactive session would find the credentials but re-prompt
/// login/onboarding. Redirect HOME/USERPROFILE to the profile root instead (exactly what the
/// launcher does) so the full account state is read. Fall back to `CLAUDE_CONFIG_DIR` for a
/// non-`.claude` custom directory. Existence-guarded: a missing dir yields no env (inherit).
///
/// This is a faithful move of the block that used to live inline in `pty.rs`; keeping it a
/// free fn lets both adapters share it and lets a unit test assert byte-identical output.
pub fn claude_profile_env(config_dir: &str) -> Vec<(String, String)> {
    let p = Path::new(config_dir);
    if !p.exists() {
        return Vec::new();
    }
    let root = (p.file_name().and_then(|f| f.to_str()) == Some(".claude"))
        .then(|| p.parent().and_then(|r| r.to_str()))
        .flatten();
    match root {
        Some(root) => vec![
            ("USERPROFILE".to_string(), root.to_string()),
            ("HOME".to_string(), root.to_string()),
        ],
        None => vec![("CLAUDE_CONFIG_DIR".to_string(), config_dir.to_string())],
    }
}

/// Add tool-home variables to an account redirect that moved HOME/USERPROFILE.
///
/// The redirect points `~` at the profile root, which is right for Claude and wrong for
/// every other tool the agent then runs: rustup and cargo find no toolchain ("no default
/// is configured"), and git loses the user's global identity. Each tool keeps its real
/// home unless the profile has its own copy of that tool's state, and a variable the user
/// already set is never overridden.
pub fn with_real_tool_homes(mut env: Vec<(String, String)>) -> Vec<(String, String)> {
    let Some(root) = env
        .iter()
        .find(|(k, _)| k == "HOME")
        .map(|(_, v)| PathBuf::from(v))
    else {
        return env;
    };
    let Some(real_home) = dirs::home_dir() else {
        return env;
    };
    env.extend(tool_home_env(&real_home, &root, |var| {
        std::env::var_os(var).is_some()
    }));
    env
}

/// The pure half of [`with_real_tool_homes`]: which variables to set, given the real home,
/// the profile root and which variables are already set.
pub fn tool_home_env(
    real_home: &Path,
    profile_root: &Path,
    already_set: impl Fn(&str) -> bool,
) -> Vec<(String, String)> {
    if real_home == profile_root {
        return Vec::new();
    }
    // (variable, path under a home, what proves that home holds real state)
    let tools: [(&str, &str, &str); 3] = [
        ("RUSTUP_HOME", ".rustup", "toolchains"),
        ("CARGO_HOME", ".cargo", "bin"),
        ("GIT_CONFIG_GLOBAL", ".gitconfig", ""),
    ];
    tools
        .iter()
        .filter(|(var, _, _)| !already_set(var))
        .filter_map(|(var, rel, marker)| {
            let real = real_home.join(rel);
            let has = |base: &Path| {
                let path = base.join(rel);
                if marker.is_empty() {
                    path.exists()
                } else {
                    path.join(marker).exists()
                }
            };
            (has(real_home) && !has(profile_root))
                .then(|| (var.to_string(), real.to_string_lossy().into_owned()))
        })
        .collect()
}

/// The home-relative directory whose presence means "this agent is set up for the ambient
/// account", or None for an agent with no account concept.
///
/// Only used to decide whether to offer a "Default" usage row when nothing is registered.
/// Antigravity answers `.claude` rather than `.gemini`: a Conduit agy ACCOUNT is a
/// `.claude`-style profile root (see `claude_profile_env`), and agy's own state lives at
/// `.gemini/antigravity-cli` under that same root -- so `.claude` is what marks the root,
/// and changing it here would change which accounts agy offers, not just cosmetics.
pub fn default_profile_dir(agent: AgentId) -> Option<&'static str> {
    match agent {
        AgentId::Claude | AgentId::Antigravity => Some(".claude"),
        AgentId::CommandCode => Some(".commandcode"),
        AgentId::Hermes => Some(".hermes"),
        AgentId::ConduitCode => Some(".conduit"),
        AgentId::Codex | AgentId::Gemini | AgentId::OpenCode => None,
    }
}

/// Knows how to launch one agent CLI inside Conduit's `sh -c` cold-spawn script.
pub trait ProviderAdapter {
    fn id(&self) -> AgentId;
    /// The binary name to look for on PATH (also used by `detect_agents`).
    fn binary(&self) -> &'static str;
    /// Whether this adapter supports Conduit's `--worktree` isolation (Phase 1: Claude only).
    fn supports_worktree(&self) -> bool {
        false
    }
    /// Whether this CLI takes model and effort overrides per invocation, so a
    /// route (or a fleet tier) can pin them at spawn.
    ///
    /// Default false, and the bar for flipping it is a verified CLI flag or documented
    /// config override, not a plausible guess: a wrong argument here makes every
    /// session for that agent fail to launch. Claude and Command Code both list the pair;
    /// Codex uses `-m` and `-c model_reasoning_effort=<level>`; Gemini remains false
    /// until its effort override is verified.
    fn supports_model_flags(&self) -> bool {
        false
    }
    fn model_flag(&self) -> &'static str {
        "--model"
    }
    /// How THIS CLI spells the reasoning-effort flag.
    ///
    /// Claude, Command Code and the shared flag builder in `pty.rs` all assumed `--effort`,
    /// which is fine while every agent that takes one spells it that way. Hermes spells it
    /// `--reasoning` (verified in `hermes chat --help`), and an unknown flag is not a
    /// degradation -- argparse exits non-zero, so every Hermes session would fall through
    /// to its bare `||` fallback and silently lose the effort the user asked for. Only
    /// consulted when `supports_model_flags()` is true.
    fn effort_flag(&self) -> &'static str {
        "--effort"
    }
    fn effort_value(&self, effort: &str) -> String {
        effort.to_string()
    }
    /// The agent's OWN in-session command to change model mid-conversation, or None when
    /// it has none.
    ///
    /// This is what makes "switch model without losing context" possible at all. Model,
    /// endpoint and credentials are read once at process start, so Conduit cannot push a
    /// change into a running agent -- but every mature TUI here already solves that for
    /// itself with a slash command, and using the agent's own mechanism preserves the
    /// conversation by construction rather than by us trying to reproduce it.
    ///
    /// Restarting is the fallback, not the plan: it is correct but it throws the session's
    /// context away, which is exactly what a task-driven "downgrade this to a cheap model"
    /// must not do.
    ///
    /// `None` means this agent's picker cannot be driven from a command line (OpenCode's
    /// `/models` opens an interactive picker and takes no argument), so the caller restarts
    /// instead. Returning a guessed command would be worse than admitting it: an
    /// unrecognized slash command is pasted into the composer as literal text and sits
    /// there, which reads to the user as "nothing happened".
    fn model_switch_command(
        &self,
        _model: &str,
        _provider: Option<&str>,
        _effort: Option<&str>,
    ) -> Option<String> {
        None
    }
    /// Which of this agent's POOLED endpoints its own model command can switch to, and
    /// under what name. One `Option<String>` per entry, in order; `None` for an endpoint
    /// this agent cannot be moved to without a restart.
    ///
    /// Default: every entry `None`. That is the honest answer for every agent but Hermes --
    /// OpenCode's `/models` takes no argument, and the rest read their endpoint once at
    /// process start with no way to be told otherwise. Returning an invented slug would put
    /// an enabled button in front of the user that silently does nothing, which is the
    /// failure `model_switch_command`'s `None` case exists to avoid.
    fn pooled_provider_slugs(
        &self,
        pool: &[crate::store::ProviderSettings],
    ) -> Vec<Option<String>> {
        vec![None; pool.len()]
    }
    /// Extra env vars to set on the child process for this agent.
    fn env_overrides(&self) -> Vec<(&'static str, &'static str)> {
        Vec::new()
    }
    /// Env vars that make this agent run under the registered account whose config dir is
    /// `config_dir`. Empty vec = this agent has no account concept (the default), so a
    /// pinned account is a no-op for it. Called once at spawn from `pty.rs`; the returned
    /// values are applied to the child env and MUST NOT be logged (they are path-derived,
    /// not secret, but they identify the account). This is the single seam a future
    /// multi-account agent implements -- nothing in `pty.rs`, the resolver, or the usage
    /// plumbing needs to change to add one. Claude and Antigravity override it; every other
    /// adapter inherits the empty default. See the multi-account design doc.
    fn account_env(&self, _config_dir: &str) -> Vec<(String, String)> {
        Vec::new()
    }
    /// The lifecycle hooks this adapter installs at session spawn.
    /// Returns None for agents that have no hooks support yet.
    fn hooks_profile(&self) -> Option<crate::hooks::HooksProfile> {
        None
    }
    /// The status plugin this adapter installs at spawn. OpenCode has no shell-hook
    /// config, so it ships a JS plugin instead of a `hooks_profile()`. None for
    /// hook-based agents (Claude/Codex/Gemini).
    fn plugin_profile(&self) -> Option<crate::hooks::PluginProfile> {
        None
    }
    /// The agent command that runs after `cd <dir> &&`, including the `|| <bare>`
    /// fallback. `flags` carries already-quoted extra args (e.g. ` --worktree 'x'`).
    /// `projects_dir` is Claude's transcript store (used only by adapters that resume).
    /// `resume_token` is the agent's own captured conversation id: agy and Command Code can't
    /// pin one up front, and Claude's moves off the pinned `session_id` after a `/clear`.
    /// None = the adapter's default (start fresh, or Claude's pinned id).
    /// `prompt_arg` is the initial prompt as ONE ready-to-splice shell word, already quoted
    /// by the caller (`pty::build_script`): usually `"$CONDUIT_INITIAL_PROMPT"`, a variable
    /// the script read from the session's prompt file, because a 64 KB prompt inlined into
    /// the command (twice, with the `||` fallback) overruns cmd.exe's line limit, tmux's
    /// command size and Linux's per-argument cap. Adapters splice it verbatim, never quote it.
    fn build_invocation(
        &self,
        session_id: &str,
        projects_dir: Option<&Path>,
        flags: &str,
        prompt_arg: Option<&str>,
        resume_token: Option<&str>,
    ) -> String;
    /// Retry with structural flags intact when a model or effort pin is rejected.
    /// Other adapters already own their fallback and ignore the separate retry flags.
    fn build_invocation_with_retry_flags(
        &self,
        session_id: &str,
        projects_dir: Option<&Path>,
        flags: &str,
        _retry_flags: &str,
        prompt_arg: Option<&str>,
        resume_token: Option<&str>,
    ) -> String {
        self.build_invocation(session_id, projects_dir, flags, prompt_arg, resume_token)
    }
    /// A config file, RELATIVE TO THE SESSION'S WORKING DIRECTORY, that this CLI reads
    /// MCP servers from at startup -- the file-based equivalent of Claude's
    /// `--mcp-config <path>` flag, for an adapter that has no such flag.
    ///
    /// This is the seam that lets a non-Claude worker join the fleet's structured
    /// channels (`fleet_result`, `fleet_note`/`fleet_inbox`) instead of being limited to
    /// a lossy `fleet_peek` scrape. It is deliberately a WORKING-DIRECTORY-relative path,
    /// which is what makes it per-session: a fleet worker always runs in its own
    /// worktree, so a file written there is scoped to that one worker. Command Code's
    /// other MCP scopes are not usable for this -- `~/.commandcode/mcp.json` is global
    /// and its "local" scope keys off the project path, so both would hand every session
    /// in a project the same session-scoped callback URL.
    ///
    /// `None` (the default) means this adapter has no file-based MCP config, and a worker
    /// on it stays Tier 2/3. Only consulted for a session that has already qualified for
    /// fleet MCP, and only on the Conduit-driven worktree path -- see the call site in
    /// `lib.rs`, which explains why the shared project root is deliberately left alone.
    fn project_mcp_config_rel_path(&self) -> Option<&'static str> {
        None
    }
    /// Build the CLI command string to register an MCP server at user scope.
    /// Returns `None` if this adapter doesn't support the given transport yet.
    fn mcp_add_command(&self, _s: &McpServer) -> Option<String> {
        None
    }
    /// Build the CLI command string to remove an MCP server at user scope.
    /// Returns `None` for adapters that don't support MCP management.
    fn mcp_remove_command(&self, _name: &str) -> Option<String> {
        None
    }
    /// The OS-appropriate shell command that installs this agent's CLI, for Conduit's one-click
    /// in-app install (Settings → Agents / onboarding). `None` => no known auto-installer, so the
    /// UI shows a manual hint instead. The command is non-interactive and needs no elevation; it
    /// is run via the platform install shell (see `install_agent` in lib.rs). Note that install
    /// != ready: every agent still requires sign-in on first launch inside its session.
    fn install_command(&self) -> Option<String> {
        None
    }
}

pub struct ClaudeAdapter;

impl ProviderAdapter for ClaudeAdapter {
    fn id(&self) -> AgentId {
        AgentId::Claude
    }
    fn binary(&self) -> &'static str {
        "claude"
    }
    fn install_command(&self) -> Option<String> {
        // Anthropic's own installer on macOS and Linux: it needs no Node.js, which a stock
        // Ubuntu does not have, and it puts `claude` in `~/.local/bin`. Windows keeps npm.
        if cfg!(windows) {
            Some("npm install -g @anthropic-ai/claude-code".into())
        } else {
            Some("curl -fsSL https://claude.ai/install.sh | bash".into())
        }
    }
    fn supports_worktree(&self) -> bool {
        true
    }
    fn supports_model_flags(&self) -> bool {
        true
    }
    fn account_env(&self, config_dir: &str) -> Vec<(String, String)> {
        claude_profile_env(config_dir)
    }
    fn build_invocation(
        &self,
        session_id: &str,
        projects_dir: Option<&Path>,
        flags: &str,
        prompt_arg: Option<&str>,
        resume_token: Option<&str>,
    ) -> String {
        // Claude pins its FIRST conversation to Conduit's own id (`--session-id`), but the
        // conversation does not stay there: `/clear`, a plan accepted with "clear context",
        // an in-TUI `/resume`, or a failed resume that fell through to the bare `|| claude`
        // each start a conversation under a NEW id. The SessionStart hook captures that id
        // as `resume_token` (see hooks.rs), and it wins whenever its transcript is still on
        // disk. Resuming the pinned id instead is what reopened a conversation the user had
        // cleared away, every time Conduit restarted.
        //
        // An initial prompt rides as a positional so the worker starts working
        // immediately (fleet_spawn, `conduit --prompt-file`). Applied to both branches.
        // `prompt_arg` arrives already quoted for the platform's shell (see the trait doc).
        let prompt = prompt_arg.map(|p| format!(" {p}")).unwrap_or_default();
        if let Some(token) = resume_token
            .filter(|t| projects_dir.is_some_and(|d| crate::pty::transcript_exists(t, d)))
        {
            let token = crate::pty::quote_arg(token);
            return format!("claude{flags} --resume {token}{prompt} || claude{flags}{prompt}");
        }
        let id = crate::pty::quote_arg(session_id);
        if projects_dir.is_some_and(|d| crate::pty::transcript_exists(session_id, d)) {
            format!("claude{flags} --resume {id}{prompt} || claude{flags}{prompt}")
        } else {
            format!("claude{flags} --session-id {id}{prompt} || claude{flags}{prompt}")
        }
    }
    fn hooks_profile(&self) -> Option<crate::hooks::HooksProfile> {
        Some(crate::hooks::claude_profile())
    }
    /// `/model <name>`. Claude has no provider concept and its effort is a launch flag,
    /// so both are ignored here rather than being smuggled into the command as flags the
    /// slash parser would reject.
    fn model_switch_command(
        &self,
        model: &str,
        _provider: Option<&str>,
        _effort: Option<&str>,
    ) -> Option<String> {
        Some(format!("/model {model}"))
    }
    fn mcp_add_command(&self, s: &McpServer) -> Option<String> {
        let env: String = s
            .env
            .iter()
            .map(|(k, v)| format!(" -e {}={}", sh_quote(k), sh_quote(v)))
            .collect();
        match s.transport.as_str() {
            "stdio" => {
                let args: String = s.args.iter().map(|a| format!(" {}", sh_quote(a))).collect();
                Some(format!(
                    "claude mcp add -s user{env} {} -- {}{}",
                    sh_quote(&s.name),
                    sh_quote(&s.command),
                    args
                ))
            }
            "http" => Some(format!(
                "claude mcp add -s user --transport http {} {}",
                sh_quote(&s.name),
                sh_quote(&s.url)
            )),
            _ => None,
        }
    }
    fn mcp_remove_command(&self, name: &str) -> Option<String> {
        Some(format!("claude mcp remove -s user {}", sh_quote(name)))
    }
}

pub struct GeminiAdapter;

impl ProviderAdapter for GeminiAdapter {
    fn id(&self) -> AgentId {
        AgentId::Gemini
    }
    fn binary(&self) -> &'static str {
        "gemini"
    }
    fn install_command(&self) -> Option<String> {
        Some("npm install -g @google/gemini-cli".into())
    }
    // SPEC-A Tier 2, Phase 4G — **BLOCKED, per the design's own fail-closed rule
    // (2026-07-05): the `gemini` binary is not found on this dev machine (`command -v
    // gemini` / `where gemini` both empty).** Standalone Gemini CLI is reported EOL
    // (retired 2026-06-18) with `agy`/Antigravity as its successor (Phase 4); this dev
    // box has neither confirmed working, so the design's explicit instruction applies:
    // "gemini is EOL / won't launch -> fail closed: do not ship a broken adapter. Leave
    // GeminiAdapter::build_invocation at the constant, mark blocked." `agy` (Phase 4)
    // covers the Google-model routing slot in the interim. Do NOT implement the
    // `--skip-trust --prompt-interactive` rewrite (design doc §2.6) against this
    // unconfirmed binary -- a human with a working `gemini` install must run the Phase
    // 3/task-3a spike first and record the outcome here before this changes.
    fn build_invocation(
        &self,
        _session_id: &str,
        _projects_dir: Option<&Path>,
        _flags: &str,
        _prompt_arg: Option<&str>,
        _resume_token: Option<&str>,
    ) -> String {
        "gemini || gemini".to_string()
    }
    fn hooks_profile(&self) -> Option<crate::hooks::HooksProfile> {
        use crate::hooks::{HookRow, HooksProfile};
        Some(HooksProfile {
            config_rel_path: ".gemini/settings.json",
            structured_todos: true,
            rows: vec![
                HookRow {
                    event: "BeforeTool",
                    matcher: None,
                    verb: "pretool",
                },
                HookRow {
                    event: "AfterTool",
                    matcher: Some("write_todos"),
                    verb: "todos",
                },
                HookRow {
                    event: "AfterTool",
                    matcher: None,
                    verb: "tooluse",
                },
                HookRow {
                    event: "BeforeAgent",
                    matcher: None,
                    verb: "prompt",
                },
                HookRow {
                    event: "AfterAgent",
                    matcher: None,
                    verb: "stop",
                },
                HookRow {
                    event: "SessionStart",
                    matcher: None,
                    verb: "sessionstart",
                },
                HookRow {
                    event: "PreCompress",
                    matcher: None,
                    verb: "precompact",
                },
                HookRow {
                    event: "Notification",
                    matcher: None,
                    verb: "notification",
                },
            ],
        })
    }
    fn mcp_add_command(&self, s: &McpServer) -> Option<String> {
        let env: String = s
            .env
            .iter()
            .map(|(k, v)| format!(" -e {}={}", sh_quote(k), sh_quote(v)))
            .collect();
        match s.transport.as_str() {
            "stdio" => {
                let args: String = s.args.iter().map(|a| format!(" {}", sh_quote(a))).collect();
                Some(format!(
                    "gemini mcp add -s user{env} {} {}{}",
                    sh_quote(&s.name),
                    sh_quote(&s.command),
                    args
                ))
            }
            "http" => Some(format!(
                "gemini mcp add -s user --transport http {} {}",
                sh_quote(&s.name),
                sh_quote(&s.url)
            )),
            _ => None,
        }
    }
    fn mcp_remove_command(&self, name: &str) -> Option<String> {
        Some(format!("gemini mcp remove {}", sh_quote(name)))
    }
}

pub struct CodexAdapter;

impl ProviderAdapter for CodexAdapter {
    fn id(&self) -> AgentId {
        AgentId::Codex
    }
    fn binary(&self) -> &'static str {
        "codex"
    }
    fn supports_model_flags(&self) -> bool {
        true
    }
    fn model_flag(&self) -> &'static str {
        "-m"
    }
    fn effort_flag(&self) -> &'static str {
        "-c"
    }
    fn effort_value(&self, effort: &str) -> String {
        format!("model_reasoning_effort={effort}")
    }
    fn install_command(&self) -> Option<String> {
        Some("npm install -g @openai/codex".into())
    }
    // SPEC-A Tier 2: with a mission, run the mission headlessly (capturing a
    // schema-constrained structured result to `.conduit/result.json`), curl that result
    // to Conduit's own hook endpoint as the `result` verb, then ALWAYS continue into an
    // interactive `codex` so the worker stays a durable, human-visible terminal (design
    // doc §2.5). Without a mission (manual/non-fleet session), unchanged: launch fresh.
    //
    // **Spike NOT run (`codex` is not installed on this dev machine, 2026-07-05) --
    // implemented verbatim per design doc §2.5, NOT independently verified against a live
    // binary.** Three assumptions this depends on, per the design's own list, need a
    // human to confirm before relying on this in production:
    //   (a) `--output-last-message` + `--output-schema` together actually produce
    //       schema-valid JSON, not plain text, on the installed `codex` build;
    //   (b) `codex exec` doesn't hang on an interactive approval prompt in a non-TTY
    //       context (may need `-a never`/`--full-auto` or similar -- flag name unverified);
    //   (c) on Windows, the `&`-joined `cmd /K` chain below runs all three legs in order
    //       regardless of any leg's exit code (the reason `&` was chosen over `&&`/`||`).
    // If (a)/(b) fail: drop `--output-schema`, curl the plain-text `--output-last-message`
    // wrapped client-side as `{"status":"unknown","summary":"<raw text>",
    // "artifactPaths":[],"tokens":null}`, and note the degraded structuring here.
    #[cfg_attr(windows, allow(unused_variables))]
    fn build_invocation(
        &self,
        session_id: &str,
        projects_dir: Option<&Path>,
        flags: &str,
        prompt_arg: Option<&str>,
        resume_token: Option<&str>,
    ) -> String {
        // Without separate pin metadata, keep all flags on the retry. The PTY builder
        // supplies the pre-pin base explicitly through the method below.
        self.build_invocation_with_retry_flags(
            session_id,
            projects_dir,
            flags,
            flags,
            prompt_arg,
            resume_token,
        )
    }
    #[cfg_attr(windows, allow(unused_variables))]
    fn build_invocation_with_retry_flags(
        &self,
        session_id: &str,
        _projects_dir: Option<&Path>,
        flags: &str,
        retry_flags: &str,
        prompt_arg: Option<&str>,
        _resume_token: Option<&str>,
    ) -> String {
        let Some(quoted) = prompt_arg else {
            return format!("codex{flags} || codex{retry_flags}");
        };
        // `.conduit/result.schema.json` (and, on Windows, `.conduit\result.cmd`) are
        // provisioned by the same worktree-setup step that installs this adapter's
        // HooksProfile -- see `hooks::write_codex_result_schema`/`write_codex_result_script`
        // and their call site in `lib.rs`'s Conduit-driven worktree branch.
        #[cfg(windows)]
        {
            // The curl call lives in the pre-written `.conduit\result.cmd` (a real file,
            // no shell-escaping needed since Rust writes its bytes directly, not through a
            // shell) so this outer invocation only ever chains three SIMPLE tokens with
            // `&` (cmd.exe's actual separator) -- never an embedded quote-heavy command
            // (pty.rs's own doc comment warns that's fragile under cmd's re-parse). `&`
            // (not `&&`/`||`) runs every leg regardless of the previous leg's exit code:
            // a failed `codex exec` must still be followed by the interactive fallback,
            // and a failed curl must not abort the sequence either.
            format!(
                "codex{flags} exec --json --output-last-message .conduit\\result.json --output-schema .conduit\\result.schema.json {quoted} & call .conduit\\result.cmd & codex{flags} || codex{retry_flags}"
            )
        }
        #[cfg(not(windows))]
        {
            let tail = format!(
                "curl -s -m 5 -X POST -H \"Content-Type: application/json\" --data-binary @.conduit/result.json \"http://127.0.0.1:${{CONDUIT_HOOK_PORT:-0}}/hook?session=${{CONDUIT_SESSION_ID:-{session_id}}}&event=result&key=${{CONDUIT_HOOK_KEY:-}}\" >/dev/null 2>&1 || true"
            );
            format!(
                "codex{flags} exec --json --output-last-message .conduit/result.json --output-schema .conduit/result.schema.json {quoted}; {tail}; codex{flags} || codex{retry_flags}"
            )
        }
    }
    fn hooks_profile(&self) -> Option<crate::hooks::HooksProfile> {
        use crate::hooks::{HookRow, HooksProfile};
        Some(HooksProfile {
            config_rel_path: ".codex/hooks.json",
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
                    event: "UserPromptSubmit",
                    matcher: None,
                    verb: "prompt",
                },
                HookRow {
                    event: "Stop",
                    matcher: None,
                    verb: "stop",
                },
                // SPEC-A Tier 2 (shared hook-channel infra): the structured hand-back for
                // an adapter with no MCP. Codex's rollout is unverified for >1 hook per
                // event (flagged in the design doc); if that turns out to be the case, the
                // fallback is folding this into the same command string as the `stop` row
                // above rather than two separate HookRows.
                HookRow {
                    event: "Stop",
                    matcher: None,
                    verb: "result",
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
            ],
        })
    }
    fn mcp_add_command(&self, s: &McpServer) -> Option<String> {
        let env: String = s
            .env
            .iter()
            .map(|(k, v)| format!(" --env {}={}", sh_quote(k), sh_quote(v)))
            .collect();
        match s.transport.as_str() {
            "stdio" => {
                let args: String = s.args.iter().map(|a| format!(" {}", sh_quote(a))).collect();
                Some(format!(
                    "codex mcp add{env} {} -- {}{}",
                    sh_quote(&s.name),
                    sh_quote(&s.command),
                    args
                ))
            }
            "http" => Some(format!(
                "codex mcp add --transport http {} {}",
                sh_quote(&s.name),
                sh_quote(&s.url)
            )),
            _ => None,
        }
    }
    fn mcp_remove_command(&self, name: &str) -> Option<String> {
        Some(format!("codex mcp remove {}", sh_quote(name)))
    }
}

pub struct OpenCodeAdapter;

impl ProviderAdapter for OpenCodeAdapter {
    fn id(&self) -> AgentId {
        AgentId::OpenCode
    }
    fn binary(&self) -> &'static str {
        "opencode"
    }
    fn install_command(&self) -> Option<String> {
        Some("npm install -g opencode-ai@latest".into())
    }
    // Fresh launch like Codex/Gemini: opencode generates its own session ids, so there is
    // no caller-pinned resume. `--prompt` seeds the message into the TUI session and then
    // STAYS interactive (unlike `opencode run "<msg>"`, which is a one-shot that exits) --
    // keeping fleet workers durable/human-visible per the design's invariant 6. `flags`
    // carries no OpenCode CLI text today (its MCP/local-model wiring is 100% env-var-based)
    // but stays available for future use.
    fn build_invocation(
        &self,
        _session_id: &str,
        _projects_dir: Option<&Path>,
        flags: &str,
        prompt_arg: Option<&str>,
        _resume_token: Option<&str>,
    ) -> String {
        let prompt = prompt_arg
            .map(|p| format!(" --prompt {p}"))
            .unwrap_or_default();
        format!("opencode{flags}{prompt} || opencode{flags}{prompt}")
    }
    fn plugin_profile(&self) -> Option<crate::hooks::PluginProfile> {
        Some(crate::hooks::PluginProfile {
            config_rel_path: ".opencode/plugin/conduit-status.js",
        })
    }
}

pub struct AntigravityAdapter;

impl ProviderAdapter for AntigravityAdapter {
    fn id(&self) -> AgentId {
        AgentId::Antigravity
    }
    fn binary(&self) -> &'static str {
        "agy"
    }
    // Antigravity has no official npm package; install is the vendor's script. Run on explicit
    // user action only (Conduit surfaces the exact command in the UI). Post-install, `agy`
    // forces an interactive Google Sign-In on first launch -- which happens in the PTY session.
    fn install_command(&self) -> Option<String> {
        #[cfg(windows)]
        {
            Some("irm https://antigravity.google/cli/install.ps1 | iex".into())
        }
        #[cfg(not(windows))]
        {
            Some("curl -fsSL https://antigravity.google/cli/install.sh | bash".into())
        }
    }
    // The Antigravity CLI (`agy`) is Google's headless terminal agent that signs in with a
    // Google account (i.e. a Gemini subscription), unlike the API-key `gemini` CLI. Fresh
    // launch like Gemini/OpenCode, no caller-pinned resume. Hooks and MCP are left to the
    // trait defaults (None) until `agy`'s integration surface is verified, so its sessions
    // run as plain terminals for now.
    //
    // SPEC-A Tier 3, §7.1 reconciliation spike: **NOT run — `agy` is not installed on this
    // dev machine (2026-07-05).** The design's own branching for this exact case ("neither
    // confirmed") says ship exactly the Tier-3/silent behavior below, no wasted work — so
    // that's what this is. Do NOT "helpfully" wire a flag here on the strength of the
    // unverified third-party claim that `agy` plugins live at
    // `~/.gemini/antigravity-cli/<name>/hooks.json` (design doc §1.3) — a human installing
    // `agy` and running `agy plugin import gemini` to actually inspect that directory is
    // the tracked, non-blocking follow-up spike; only promote this adapter to Tier 2/1 once
    // that's been done for real, per the branch it lands on.
    // `agy --help` lists `--model <id>` and `--effort low|medium|high|xhigh|max`; the phone's
    // session options pin them, and they apply at the next start (agy has no in-session
    // model command Conduit can drive).
    fn supports_model_flags(&self) -> bool {
        true
    }
    fn build_invocation(
        &self,
        session_id: &str,
        projects_dir: Option<&Path>,
        flags: &str,
        prompt_arg: Option<&str>,
        resume_token: Option<&str>,
    ) -> String {
        self.build_invocation_with_retry_flags(
            session_id,
            projects_dir,
            flags,
            flags,
            prompt_arg,
            resume_token,
        )
    }
    fn build_invocation_with_retry_flags(
        &self,
        _session_id: &str,
        _projects_dir: Option<&Path>,
        flags: &str,
        retry_flags: &str,
        prompt_arg: Option<&str>,
        resume_token: Option<&str>,
    ) -> String {
        // The first message rides `--prompt-interactive` ("run an initial prompt interactively
        // and continue the session"); without it a phone's first message never reached agy.
        // `prompt_arg` is already one ready-to-splice shell word. Every leg carries it: a leg
        // that failed to start never ran it.
        let p = prompt_arg
            .map(|q| format!(" --prompt-interactive {q}"))
            .unwrap_or_default();
        let (flags, retry_flags) = (format!("{flags}{p}"), format!("{retry_flags}{p}"));
        // agy can't pin our id, so we resume by the conversation id we captured after the first
        // launch (the newest `conversations/<uuid>.db`). `--conversation=<id>` reopens that exact
        // conversation; `|| agy` falls back to a fresh session if the id is stale/gone. We avoid
        // `--continue` (it's global and cross-contaminates concurrent agy sessions).
        // A pinned model/effort agy rejects makes it exit non-zero: the middle leg retries the
        // SAME conversation without the pins before giving up on it -- otherwise a bad pin
        // would silently cost the conversation, not just the pin.
        match resume_token {
            Some(id) => {
                let conv = format!("agy --conversation={}", crate::pty::quote_arg(id));
                if flags == retry_flags {
                    format!("{conv}{flags} || agy{retry_flags}")
                } else {
                    format!("{conv}{flags} || {conv}{retry_flags} || agy{retry_flags}")
                }
            }
            None => format!("agy{flags} || agy{retry_flags}"),
        }
    }
    fn account_env(&self, config_dir: &str) -> Vec<(String, String)> {
        // agy reads its config from `.gemini/antigravity-cli` under the SAME profile root a
        // `.claude` account redirects to, so the HOME redirect is identical to Claude's.
        claude_profile_env(config_dir)
    }
}

/// The Command Code CLI's binary name on this platform.
///
/// The package installs four aliases -- `cmd`, `cmdc`, `command-code`, `commandcode` --
/// and on Windows the first one is unusable. `C:\Windows\System32\cmd.exe` sits ahead of
/// the npm prefix on PATH, and Conduit spawns Windows sessions as
/// `cmd.exe /K "cd /d <dir> && <agent> ..."`, so an agent named `cmd` would open a nested
/// command interpreter inside its own shell rather than the agent.
///
/// This is not Conduit working around the vendor: Command Code's own bundle carries
/// `getBinaryCommand(){return"win32"===process.platform?"cmdc":"cmd"}`. Matching it exactly
/// is deliberate -- if this ever needs to change, change it to `cmdc` on BOTH platforms
/// (that alias exists everywhere), never back to a bare `cmd` on Windows.
pub const COMMAND_CODE_BIN: &str = if cfg!(windows) { "cmdc" } else { "cmd" };

/// The HOME-redirect env for a `.commandcode` account profile.
///
/// Command Code resolves its config root from `HOME`/`USERPROFILE` and keeps everything --
/// `auth.json`, `config.json`, `settings.json`, `projects/` -- under `<root>/.commandcode`.
/// It documents no config-dir override variable, so redirecting the home is the ONLY way to
/// point a session at a different account, exactly as with Claude and agy.
///
/// Unlike `claude_profile_env` there is no non-`.claude` fallback branch to mirror: with no
/// override variable to fall back TO, a directory that is not a `.commandcode` profile
/// cannot be honoured, and silently inheriting the ambient account would be worse than
/// declining. An empty vec means "no redirect" and the session runs as the default account.
pub fn command_code_profile_env(config_dir: &str) -> Vec<(String, String)> {
    match command_code_account_dir(config_dir).and_then(|d| d.parent().map(Path::to_path_buf)) {
        Some(root) => vec![
            ("USERPROFILE".to_string(), root.display().to_string()),
            ("HOME".to_string(), root.display().to_string()),
        ],
        // No redirect: the session runs as the ambient account. `command_code_profile_dir`
        // says the same thing, which is the point -- see its doc comment.
        None => Vec::new(),
    }
}

/// The `.commandcode` profile an account NAMES, or None when it names something else.
///
/// The account registry stores one directory per account and tags it with several agents,
/// and that directory is `.claude`-rooted (see `default_profile_dir`). Command Code has no
/// config-dir override variable, so a `.claude` path cannot be honoured for it -- only a
/// literal `.commandcode` profile can.
fn command_code_account_dir(config_dir: &str) -> Option<std::path::PathBuf> {
    let p = Path::new(config_dir);
    (p.exists() && p.file_name().and_then(|f| f.to_str()) == Some(".commandcode"))
        .then(|| p.to_path_buf())
}

/// The `.commandcode` directory a session using this account will ACTUALLY read.
///
/// **This exists so the spawn path and the usage meter cannot disagree**, which is the bug
/// it replaces: an account tagged for Command Code but pointing at a `.claude` directory got
/// no HOME redirect (so its sessions ran, correctly, as the ambient account) while the meter
/// looked for `auth.json` INSIDE that `.claude` directory, found none, and reported the
/// account as signed out forever. Both now derive from `command_code_account_dir`, so
/// "which profile" has exactly one answer.
///
/// None only when the home directory itself cannot be resolved.
pub fn command_code_profile_dir(config_dir: Option<&str>) -> Option<std::path::PathBuf> {
    config_dir
        .filter(|d| !d.is_empty())
        .and_then(command_code_account_dir)
        .or_else(|| dirs::home_dir().map(|h| h.join(".commandcode")))
}

pub struct CommandCodeAdapter;

impl ProviderAdapter for CommandCodeAdapter {
    fn id(&self) -> AgentId {
        AgentId::CommandCode
    }
    fn binary(&self) -> &'static str {
        COMMAND_CODE_BIN
    }
    fn install_command(&self) -> Option<String> {
        Some("npm install -g command-code".into())
    }
    // Command Code manages its own worktrees (`-w/--worktree`). Two worktree managers over
    // one directory is a question worth deciding deliberately, not by default, so Conduit's
    // isolation stays off until it is.
    fn supports_worktree(&self) -> bool {
        false
    }
    // `cmdc --help` lists `-m, --model <model>` and `--effort <level>`.
    fn supports_model_flags(&self) -> bool {
        true
    }
    fn account_env(&self, config_dir: &str) -> Vec<(String, String)> {
        command_code_profile_env(config_dir)
    }
    fn hooks_profile(&self) -> Option<crate::hooks::HooksProfile> {
        Some(crate::hooks::command_code_profile())
    }
    /// Command Code loads `<cwd>/.mcp.json` at startup (its "project" MCP scope), in the
    /// same `{"mcpServers": {...}}` shape Claude's `--mcp-config` file uses -- its
    /// `inferTransport` reads either `transport` or `type`, so `fleet::mcp_config_json`
    /// serves both verbatim. That is what gives a Command Code worker `fleet_result` and
    /// the mailbox rather than leaving it on a terminal scrape.
    fn project_mcp_config_rel_path(&self) -> Option<&'static str> {
        Some(".mcp.json")
    }
    /// Command Code implements Claude's slash surface, `/model` included.
    fn model_switch_command(
        &self,
        model: &str,
        _provider: Option<&str>,
        _effort: Option<&str>,
    ) -> Option<String> {
        Some(format!("/model {model}"))
    }
    /// Resume by the id Command Code chose for itself.
    ///
    /// There is no `--session-id` to PIN one the way Claude has, so Conduit cannot decide
    /// the id up front. `--session <path|id>` resumes an id Command Code already owns, and
    /// that id reaches us through the `SessionStart` hook (see `command_code_profile`),
    /// keyed to this session by the hook URL -- so unlike agy, no filesystem heuristic is
    /// involved and `resume_token` is simply correct or absent.
    ///
    /// `|| <bare>` only guards the resume branch: a stale id (the session was cleared, or
    /// the account changed) must still open a usable terminal. A fresh start has nothing to
    /// fall back FROM, so it is emitted as a single invocation rather than a pointless
    /// `cmd || cmd`.
    fn build_invocation(
        &self,
        _session_id: &str,
        _projects_dir: Option<&Path>,
        flags: &str,
        prompt_arg: Option<&str>,
        resume_token: Option<&str>,
    ) -> String {
        let bin = COMMAND_CODE_BIN;
        let prompt = prompt_arg.map(|p| format!(" {p}")).unwrap_or_default();
        match resume_token {
            Some(tok) => {
                let id = crate::pty::quote_arg(tok);
                format!("{bin}{flags} --session {id}{prompt} || {bin}{flags}{prompt}")
            }
            None => format!("{bin}{flags}{prompt}"),
        }
    }
    fn mcp_add_command(&self, s: &McpServer) -> Option<String> {
        let bin = COMMAND_CODE_BIN;
        let env: String = s
            .env
            .iter()
            .map(|(k, v)| format!(" -e {}={}", sh_quote(k), sh_quote(v)))
            .collect();
        match s.transport.as_str() {
            "stdio" => {
                let args: String = s.args.iter().map(|a| format!(" {}", sh_quote(a))).collect();
                Some(format!(
                    "{bin} mcp add -s user{env} {} -- {}{}",
                    sh_quote(&s.name),
                    sh_quote(&s.command),
                    args
                ))
            }
            "http" => Some(format!(
                "{bin} mcp add -s user --transport http {} {}",
                sh_quote(&s.name),
                sh_quote(&s.url)
            )),
            _ => None,
        }
    }
    fn mcp_remove_command(&self, name: &str) -> Option<String> {
        Some(format!(
            "{} mcp remove -s user {}",
            COMMAND_CODE_BIN,
            sh_quote(name)
        ))
    }
}

/// The per-spawn OpenCode local-provider payload: an inline config for the
/// child's OPENCODE_CONFIG_CONTENT env var, plus the endpoint API key that rides in a
/// SEPARATE env var (CONDUIT_OC_APIKEY) referenced from the config as an `{env:...}`
/// placeholder. Nothing here is ever written to disk or logged.
#[derive(Clone, Debug, PartialEq)]
pub struct OpenCodeSpawnConfig {
    pub config_json: String,
    pub api_key: Option<String>,
}

/// Human label for an endpoint preset id, shown as the provider name inside OpenCode,
/// and as a pooled endpoint's display name in Hermes' overlay. One spelling, one place.
pub(crate) fn preset_label(preset: &str) -> &'static str {
    match preset {
        "ollama" => "Ollama",
        "lmstudio" => "LM Studio",
        "vllm" => "vLLM",
        "llamacpp" => "llama.cpp",
        "openwebui" => "OpenWebUI",
        "openrouter" => "OpenRouter",
        _ => "Custom endpoint",
    }
}

/// Build the inline OpenCode config that routes a session to the user's local/self-hosted
/// endpoint. Injected via OPENCODE_CONFIG_CONTENT, which deep-merges ABOVE the user's
/// global and project opencode.json (only managed/MDM config outranks it), so it wins
/// without touching their files. Returns None when the feature is off or incomplete —
/// the session then spawns exactly as before this feature.
///
/// The provider id is a fixed "conduit" (not the preset name) so the merge can never
/// collide with a provider the user defined themselves. `small_model` is pinned too so
/// title-generation etc. can't silently route to a different model. `pin_local` emits
/// `enabled_providers: ["conduit"]` — an allowlist that keeps OpenCode from loading ANY
/// other provider even when other credentials exist in its auth store.
///
/// The endpoint no longer has to be local: the same `@ai-sdk/openai-compatible` provider
/// serves OpenRouter (`https://openrouter.ai/api/v1`) exactly as it serves Ollama. That
/// widens what `pin_local` MEANS — "use only this endpoint", which under a local preset
/// also means "nothing leaves the machine" and under OpenRouter does not. So it is no
/// longer sufficient on its own for a trust-boundary silo: the caller checks
/// `ProviderSettings::is_local()` for that, and this flag keeps its narrow job.
pub fn build_opencode_config(
    s: &crate::store::OpenCodeSettings,
    api_key: Option<&str>,
    pin_local: bool,
) -> Option<OpenCodeSpawnConfig> {
    if !s.enabled {
        return None;
    }
    let base_url = s.base_url.trim();
    let model_id = s.model.trim();
    if base_url.is_empty() || model_id.is_empty() {
        return None;
    }

    let mut options = serde_json::json!({ "baseURL": base_url });
    if api_key.is_some() {
        // Keep the placeholder in the JSON — the real key lives in exactly one child env
        // var, so it is trivially redactable and never duplicated into the config blob.
        options["apiKey"] = serde_json::json!("{env:CONDUIT_OC_APIKEY}");
    }

    let mut model_entry = serde_json::json!({ "name": model_id });
    // OpenCode's schema requires BOTH keys once `limit` exists ("Missing key ...
    // limit.output" otherwise — verified against opencode 1.17.13). So: emit `limit`
    // only when the context window is known, defaulting output to a safe 8192; a lone
    // output with an invented context would mislead OpenCode's compaction, so it's
    // omitted instead.
    if let Some(c) = s.context_limit {
        model_entry["limit"] = serde_json::json!({
            "context": c,
            "output": s.output_limit.unwrap_or(8192),
        });
    }

    let model_ref = format!("conduit/{model_id}");
    let mut root = serde_json::json!({
        "$schema": "https://opencode.ai/config.json",
        "provider": {
            "conduit": {
                "npm": "@ai-sdk/openai-compatible",
                "name": format!("{} via Conduit", preset_label(&s.preset)),
                "options": options,
                "models": { model_id: model_entry },
            }
        },
        "model": model_ref,
        "small_model": model_ref,
    });
    if pin_local {
        root["enabled_providers"] = serde_json::json!(["conduit"]);
    }

    Some(OpenCodeSpawnConfig {
        config_json: root.to_string(),
        api_key: api_key.map(str::to_string),
    })
}

/// Merge the fleet MCP server into an OpenCode spawn config (or start a fresh one).
/// Independent of `build_opencode_config`/local-model routing -- callable whenever this
/// OpenCode session is a fleet worker, regardless of `OpenCodeSettings.enabled`. Wired as
/// a "remote" (streamable-HTTP) server, matching Conduit's fleet MCP server's own
/// transport (`fleet_mcp.rs`, `"type": "http"` on the Claude side).
///
/// This is a DIFFERENT mechanism from the user-editable MCP matrix (`mcp_apply` /
/// `McpServer`, `lib.rs`) that still reports `supportsMcp: false` for OpenCode per
/// `docs/superpowers/specs/2026-06-30-opencode-integration-tier-2-design.md` -- that
/// remains unsupported and unchanged. This is a single, ephemeral, Conduit-injected `mcp`
/// key that exists only for the lifetime of one fleet-worker spawn, never surfaced in or
/// managed by the MCP matrix UI.
///
/// **Verified spike (2026-07-05), not just asserted:** against the installed opencode
/// 1.17.13, `OPENCODE_CONFIG_CONTENT` with a top-level `"mcp"` key containing a
/// `"remote"`-type server is recognized end-to-end. `opencode debug config` echoed the
/// injected `mcp.fleet` block verbatim in its resolved config. Pointed at a throwaway
/// Python HTTP responder that mirrors this file's own `fleet_mcp.rs` protocol exactly
/// (JSON-RPC 2.0, GET->405, idempotent `initialize`), `opencode mcp list` reported
/// "✓ fleet connected", and the responder's log showed the full real handshake: two
/// `initialize` calls (one from a manual probe, one from opencode itself --
/// `clientInfo: {name: "opencode", version: "1.17.13"}`, `protocolVersion: 2025-11-25`),
/// then `notifications/initialized`, then `tools/list`. This is the same
/// initialize-twice/GET-405 shape the original `claude` MCP spike (conductor design, Task
/// 0) already validated Conduit's server against -- OpenCode's client behaves compatibly.
/// See the Phase 2 plan doc for the exact commands run.
pub fn inject_fleet_mcp(
    base: Option<OpenCodeSpawnConfig>,
    mcp_port: u16,
    conductor_id: &str,
) -> OpenCodeSpawnConfig {
    let mut root: serde_json::Value = base
        .as_ref()
        .and_then(|c| serde_json::from_str(&c.config_json).ok())
        .unwrap_or_else(|| serde_json::json!({ "$schema": "https://opencode.ai/config.json" }));
    // Merged, never replaced: the docs server may already be there (`inject_docs`).
    if !root["mcp"].is_object() {
        root["mcp"] = serde_json::json!({});
    }
    root["mcp"]["fleet"] = serde_json::json!({
        "type": "remote",
        "url": crate::fleet::mcp_url(mcp_port, conductor_id),
        "enabled": true,
    });
    OpenCodeSpawnConfig {
        config_json: root.to_string(),
        api_key: base.and_then(|c| c.api_key),
    }
}

/// Memory for an OpenCode session (memory stage 3): the docs server as a remote MCP server,
/// merged beside any other, and the brief file added to `instructions`. The config travels
/// in `OPENCODE_CONFIG_CONTENT` (the environment), so its address keeps its key.
pub fn inject_docs(
    base: Option<OpenCodeSpawnConfig>,
    docs_url: &str,
    brief_file: Option<&str>,
) -> OpenCodeSpawnConfig {
    let mut root: serde_json::Value = base
        .as_ref()
        .and_then(|c| serde_json::from_str(&c.config_json).ok())
        .filter(serde_json::Value::is_object)
        .unwrap_or_else(|| serde_json::json!({ "$schema": "https://opencode.ai/config.json" }));
    if !root["mcp"].is_object() {
        root["mcp"] = serde_json::json!({});
    }
    root["mcp"]["conduit-docs"] = serde_json::json!({
        "type": "remote",
        "url": docs_url,
        "enabled": true,
    });
    if let Some(file) = brief_file {
        let mut list = root["instructions"].as_array().cloned().unwrap_or_default();
        if !list.iter().any(|v| v.as_str() == Some(file)) {
            list.push(serde_json::json!(file));
        }
        root["instructions"] = serde_json::Value::Array(list);
    }
    OpenCodeSpawnConfig {
        config_json: root.to_string(),
        api_key: base.and_then(|c| c.api_key),
    }
}

/// SPEC-B, §7.5: pinned model IDs per (agent, model_tier), not aliases -- aliases drift.
/// `tier` is `"cheap"` | `"standard"` | `"hard"`. `None` for an unrecognized tier/agent
/// pair, or for a case the design deliberately leaves unpinned (OpenCode's "cheap" means
/// "route to the user's configured local model or a Zen free tier" -- a DIFFERENT
/// mechanism, `build_opencode_config`/`OpenCodeSettings`, not a fixed model id string) --
/// callers keep the CLI's own default rather than guessing in either case.
pub fn model_for_tier(agent: AgentId, tier: &str) -> Option<&'static str> {
    match (agent, tier) {
        (AgentId::Claude, "cheap") => Some("claude-haiku-4-5-20251001"),
        (AgentId::Claude, "standard") => Some("claude-sonnet-5"),
        (AgentId::Claude, "hard") => Some("claude-opus-4-8"),
        (AgentId::OpenCode, "standard") => Some("anthropic/claude-sonnet-5"),
        (AgentId::OpenCode, "hard") => Some("anthropic/claude-opus-4-8"),
        (AgentId::Codex, "cheap") => Some("gpt-6-luna"),
        (AgentId::Codex, "standard") => Some("gpt-6-sol"),
        (AgentId::Codex, "hard") => Some("gpt-6-astra"),
        // Gemini 3 Flash beats Gemini 3 Pro on SWE-bench Verified (78% vs 76.2%) -- the
        // cheaper model is the better agentic-coding choice, so "hard" is the only tier
        // that reaches Pro; never default to Pro for cost "safety."
        (AgentId::Gemini, "cheap") | (AgentId::Antigravity, "cheap") => Some("gemini-3-flash"),
        (AgentId::Gemini, "standard") | (AgentId::Antigravity, "standard") => {
            Some("gemini-3.5-flash")
        }
        (AgentId::Gemini, "hard") | (AgentId::Antigravity, "hard") => Some("gemini-3.1-pro"),
        // Command Code fronts ~58 models from one subscription, so its tiers are the one
        // place a tier can mean "a different VENDOR", not just a smaller model. The ids
        // are taken verbatim from `routing::default_routes`, which already states an
        // opinion about which Command Code model suits which kind of work -- an opinion
        // about an agent lives in one place, so a tier here must not invent a second one.
        // `cheap` is Command Code's own default model rather than a Claude one: routing a
        // fleet's mechanical work through a Claude model on Command Code would spend a
        // frontier budget on exactly the work its capability card says not to.
        (AgentId::CommandCode, "cheap") => Some("deepseek/deepseek-v4-flash"),
        (AgentId::CommandCode, "standard") => Some("claude-sonnet-5"),
        (AgentId::CommandCode, "hard") => Some("claude-opus-5"),
        // Hermes' tiers are deliberately UNPINNED. Its model id is meaningless without
        // the provider beside it -- `qwen3:30b` on a local Ollama and
        // `anthropic/claude-sonnet-5` on OpenRouter are both valid `model.default` values
        // for the same install, and which one is right depends on an endpoint Conduit
        // stores per agent (`ProviderSettings`), not on a tier. Naming a fixed id here
        // would route a local-only session at a cloud model the moment a tier was set.
        // Same call OpenCode's "cheap" makes, for the same reason.
        _ => None,
    }
}

/// SPEC-B, §7.2: Claude's `xhigh` needs its Opus tier. Codex's served models
/// accept `xhigh` across tiers, so only clamp Claude's request.
pub fn clamp_effort<'a>(agent: AgentId, effort: &'a str, model_tier: Option<&str>) -> &'a str {
    if agent == AgentId::Claude && effort == "xhigh" && model_tier != Some("hard") {
        "high"
    } else {
        effort
    }
}

/// SPEC-E: a static capability card per agent, exposed via `fleet_capabilities` as an
/// LLM-facing routing trigger. Every card names its tier explicitly (design doc
/// invariant 9: a Tier-2/3 adapter's absence of a structured result/mailbox channel must
/// be STATED, never silently implied to work like Tier 1) via `structuredResult`/
/// `mailbox` booleans a routing decision (or a human reading the tool's output) can check
/// directly, not infer from prose.
pub fn capability_card(agent: AgentId) -> serde_json::Value {
    match agent {
        AgentId::Claude => serde_json::json!({
            "agent": "claude",
            "tier": 1,
            "structuredResult": true,
            "mailbox": true,
            "whenToUse": "Complex multi-file reasoning, GitHub-issue-shaped code fixes, orchestration itself (this is what the Conductor runs on) -- #1 on SWE-bench Verified.",
            "whenNotToUse": "Bulk/mechanical work a $0 local model (OpenCode) handles just as well. For homogeneous Claude parallelism, prefer your OWN native Task subagents over fleet_spawn entirely -- spawning a PTY worker for that just re-pays the multi-agent token multiplier for free."
        }),
        AgentId::OpenCode => serde_json::json!({
            "agent": "opencode",
            "tier": 1,
            "structuredResult": true,
            "mailbox": true,
            "whenToUse": "Cost-sensitive bulk/mechanical work routed to a $0 local model. Also type-heavy or mechanical edits on a typed codebase (TS, Rust) -- OpenCode feeds LSP diagnostics (compiler/type errors) back to the model after each edit, reducing correction round-trips.",
            "whenNotToUse": "Work needing the strongest available reasoning -- route that to Claude Opus or Codex instead."
        }),
        AgentId::Codex => serde_json::json!({
            "agent": "codex",
            "tier": 2,
            "structuredResult": true,
            "mailbox": false,
            "whenToUse": "Terminal / shell / DevOps / git-heavy work -- #1 on Terminal-Bench 2.1. Untrusted code or contributor PRs (kernel-level sandbox).",
            "whenNotToUse": "Anything needing horizontal mailbox participation -- Codex's hook payload has no way to originate a fleet_note, only a one-shot fleet_result."
        }),
        AgentId::Gemini => serde_json::json!({
            "agent": "gemini",
            "tier": 2,
            // Phase 4G shipped BLOCKED (no `gemini` binary to spike against here):
            // build_invocation is still the pre-existing "gemini || gemini" constant
            // with no result HookRow, so there is currently no code path by which a
            // Gemini worker could ever produce a fleet_result. Was `true` before an
            // audit caught the mismatch against this same card's own "BLOCKED" note
            // and the persona's routing advice -- flip back to `true` only once
            // Phase 4G's spike actually confirms and ships the hook-channel wiring.
            "structuredResult": false,
            "mailbox": false,
            "whenToUse": "Cost-optimized coding on a Google model -- prefer Gemini 3 FLASH over Pro (Flash is both cheaper and higher-scoring on SWE-bench Verified). NOTE: this adapter is currently BLOCKED/unverified on this dev machine (`gemini` binary not found) -- treat as unavailable until confirmed.",
            "whenNotToUse": "Anything needing fleet_note/fleet_inbox (no mailbox origination, same limitation as Codex). Anything expecting a fleet_result -- currently BLOCKED, no result path exists yet."
        }),
        AgentId::Antigravity => serde_json::json!({
            "agent": "antigravity",
            "tier": 3,
            "structuredResult": false,
            "mailbox": false,
            "whenToUse": "Cost-optimized coding on a Google model when Gemini CLI is unavailable (Gemini CLI is EOL; agy is its successor).",
            "whenNotToUse": "Anything where you need to know whether the worker succeeded without asking the human or reading fleet_peek -- agy is UNMONITORED: it will never call fleet_result."
        }),
        AgentId::CommandCode => serde_json::json!({
            "agent": "commandcode",
            "tier": 1,
            // Tier 1 as of the `.mcp.json` wiring: Command Code reads MCP servers from its
            // working directory, and a fleet worker's working directory is its own
            // worktree -- so it gets the SAME session-scoped fleet MCP server a Claude
            // worker does, and with it a real `fleet_result` and mailbox rather than a
            // `fleet_peek` scrape. It was Tier 2 while no such channel existed. The claim
            // is load-bearing (design-doc invariant 9), so it is tied to the seam that
            // implements it: `project_mcp_config_rel_path`. Both flags must go back to
            // false if that seam or the worktree path ever stops being wired.
            "structuredResult": true,
            "mailbox": true,
            "whenToUse": "Spreading load across ~58 models from one subscription -- Anthropic, OpenAI, Google, xAI and a large open-source set -- when the point is to NOT spend a Claude or Codex quota. Per-session model and reasoning effort are selectable (`--model`, `--effort`): pass `model` to fleet_spawn to pin any one of them exactly (`claude-opus-5`, `google/gemini-3.7-flash`, `deepseek/deepseek-v4-flash`), or `modelTier` for the coarse cheap/standard/hard mapping. A cheap open model can take mechanical work while the expensive quotas stay for work that needs them.",
            "whenNotToUse": "Conducting: the Conductor persona and its orchestration tools are Claude-only. Work that must run on one specific vendor's own subscription rather than through Command Code's."
        }),
        AgentId::ConduitCode => serde_json::json!({
            "agent": "conduitcode",
            // Tier 2 on arrival. It reads `<repo>/.mcp.json`, but only once the repo is
            // trusted, and nothing has verified a Conduit Code worker against the fleet
            // MCP server -- so both flags stay false rather than lying to the router.
            "tier": 2,
            "structuredResult": false,
            "mailbox": false,
            "whenToUse": "Work that should pick its own model per job: Conduit Code routes between Claude, GLM, local (Ollama) and OpenRouter models from one session, cheap first and a stronger model when its check keeps failing. Pass `model` to pin one (`zai/glm-5.3-flash`, `ollama/<id>`, `openrouter/<id>`, or `auto`).",
            "whenNotToUse": "Anything needing a fleet_result or the mailbox -- there is no verified result channel yet. Anything that must start from a brief: Conduit Code takes no prompt on its command line, so a dispatched task is not delivered and has to be sent afterwards with fleet_send."
        }),
        AgentId::Hermes => serde_json::json!({
            "agent": "hermes",
            // Tier 2, not 1, and the distinction is the design doc's invariant 9: Hermes
            // HAS `hermes mcp add`, so the MCP matrix manages it, but nothing has yet
            // verified that a Hermes worker can serve Conduit's session-scoped fleet MCP
            // server end to end the way OpenCode's spike verified OpenCode's. Claiming
            // `structuredResult` before that spike would be exactly the lie the invariant
            // forbids. Promote to 1 when, and only when, the spike is run.
            "tier": 2,
            "structuredResult": false,
            "mailbox": false,
            "whenToUse": "Work that should run on a model Conduit's other agents cannot reach: any OpenRouter model, or a local GPU, chosen per session. Hermes has the richest lifecycle surface of any adapter here (per-turn status AND a real needs-you badge from its approval prompts), so a long unattended run is more legible than on agy or Command Code.",
            "whenNotToUse": "Anything needing a fleet_result or the mailbox -- Hermes has no verified result channel yet, so treat it like Codex: give it self-contained work and read the outcome yourself."
        }),
    }
}

/// Every capability card, for `fleet_capabilities`.
pub fn capability_cards() -> Vec<serde_json::Value> {
    all_adapters()
        .iter()
        .map(|a| capability_card(a.id()))
        .collect()
}

/// Which Hermes home a registered account resolves to.
///
/// A Conduit account's `config_dir` is `.claude`-rooted (see `default_profile_dir`), so a
/// Hermes-tagged account hands this adapter a path Hermes cannot use directly. This is the
/// ONE place that decides what it becomes, exactly as `command_code_profile_dir` is for
/// Command Code -- the two disagreed once there (the session ran ambient while the meter
/// looked elsewhere) and it silently emptied the usage bar.
///
/// `<root>/.hermes` when it exists, else None (inherit the ambient home). Unlike Claude and
/// Command Code this does NOT redirect HOME: Hermes documents `HERMES_HOME` as its own
/// config-root override, so the blast radius stays one variable instead of the whole
/// home directory.
pub fn hermes_home_dir(config_dir: &str) -> Option<PathBuf> {
    let p = Path::new(config_dir);
    if !p.exists() {
        return None;
    }
    // Already a `.hermes` profile: take it as given.
    if p.file_name().and_then(|f| f.to_str()) == Some(".hermes") {
        return Some(p.to_path_buf());
    }
    // A `.claude`-rooted account: its sibling `.hermes`, when the user made one.
    let root = if p.file_name().and_then(|f| f.to_str()) == Some(".claude") {
        p.parent()?
    } else {
        p
    };
    let candidate = root.join(".hermes");
    candidate.is_dir().then_some(candidate)
}

/// The `HERMES_HOME` redirect for an account profile. Empty = inherit the ambient home.
pub fn hermes_profile_env(config_dir: &str) -> Vec<(String, String)> {
    match hermes_home_dir(config_dir) {
        Some(dir) => vec![(
            "HERMES_HOME".to_string(),
            dir.to_string_lossy().into_owned(),
        )],
        None => Vec::new(),
    }
}

pub struct HermesAdapter;

impl ProviderAdapter for HermesAdapter {
    fn id(&self) -> AgentId {
        AgentId::Hermes
    }
    fn binary(&self) -> &'static str {
        "hermes"
    }
    // Nous Research's own installer. Run on explicit user action only (Conduit surfaces the
    // exact command). Post-install, `hermes setup` still has to be run inside the PTY to
    // choose a provider -- install is not ready, same as every other agent here.
    fn install_command(&self) -> Option<String> {
        #[cfg(windows)]
        {
            Some("iex (irm https://hermes-agent.nousresearch.com/install.ps1)".into())
        }
        #[cfg(not(windows))]
        {
            Some("curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash".into())
        }
    }
    // Hermes manages its own worktrees (`-w/--worktree`). Same call as Command Code: two
    // worktree managers over one directory is a decision to make deliberately, not by
    // default.
    fn supports_worktree(&self) -> bool {
        false
    }
    // Verified against the installed CLI, not the docs: `hermes chat --help` lists
    // `-m MODEL, --model MODEL` and `--reasoning LEVEL` (none/minimal/low/medium/high/
    // xhigh/max/ultra -- a superset of Conduit's five, so no effort value needs clamping
    // for this adapter).
    fn supports_model_flags(&self) -> bool {
        true
    }
    /// Hermes is the one agent that can be moved between endpoints mid-conversation. Each
    /// pooled endpoint is written into the managed overlay as a `providers:` entry, and
    /// Hermes derives a stable `custom:<key>` slug from that entry's KEY -- which is what
    /// `/model <model> --provider <slug>` takes. Measured against the installed CLI; see
    /// `hermes::pool_key_env`.
    fn pooled_provider_slugs(
        &self,
        pool: &[crate::store::ProviderSettings],
    ) -> Vec<Option<String>> {
        let pairs: Vec<(crate::store::ProviderSettings, Option<String>)> =
            pool.iter().map(|e| (e.clone(), None)).collect();
        let entries = crate::hermes::pool_entries(&pairs);
        // `pool_entries` SKIPS an endpoint with no URL, so the two lists are not index-
        // aligned. Walk them together rather than zipping, or every entry after a blank one
        // would be handed its neighbour's slug.
        let mut it = entries.into_iter();
        let mut next = it.next();
        pool.iter()
            .map(|e| {
                if e.base_url.trim().is_empty() {
                    return None;
                }
                let slug = next
                    .as_ref()
                    .map(|n| crate::hermes::pool_provider_slug(&n.config_key));
                next = it.next();
                slug
            })
            .collect()
    }

    fn effort_flag(&self) -> &'static str {
        "--reasoning"
    }
    /// Hermes' `/model` is the richest of the three: it takes the model, `--provider` to
    /// switch backend, and `--reasoning` to set effort, all in ONE command and all
    /// session-scoped by default (verified in its slash-command reference).
    ///
    /// Session-scoped is what we want: a task-driven switch should not rewrite the user's
    /// `config.yaml` default, so `--global` is deliberately never sent.
    ///
    /// **`/model` can only switch between providers Hermes already has configured.** A
    /// provider Conduit has not written into the session's overlay will be refused by
    /// Hermes itself with its own message, which is the right place for that error -- far
    /// better than Conduit pre-judging it and silently doing nothing.
    fn model_switch_command(
        &self,
        model: &str,
        provider: Option<&str>,
        effort: Option<&str>,
    ) -> Option<String> {
        let mut cmd = format!("/model {model}");
        if let Some(p) = provider.map(str::trim).filter(|p| !p.is_empty()) {
            cmd.push_str(&format!(" --provider {p}"));
        }
        if let Some(e) = effort.map(str::trim).filter(|e| !e.is_empty()) {
            cmd.push_str(&format!(" --reasoning {e}"));
        }
        Some(cmd)
    }
    fn account_env(&self, config_dir: &str) -> Vec<(String, String)> {
        hermes_profile_env(config_dir)
    }
    /// Resume is PINNED, not captured.
    ///
    /// agy and Command Code both need their chosen id scraped back after the fact (agy from
    /// a filesystem baseline, Command Code from a `SessionStart` body) because neither lets
    /// a caller name the session up front. Hermes does:
    /// `-c <name> --create-if-missing` means "resume the session titled `<name>`, creating
    /// it if absent" (`hermes chat --help`: "if no session matches the name, create a new
    /// session with that title and proceed"). Passing Conduit's own session id as the title
    /// makes the first spawn and every later one the SAME command -- idempotent, with
    /// nothing to capture and no `Session.agent_conversation_id` involvement at all.
    ///
    /// Do not "unify" this with the resume_token path later for consistency: having nothing
    /// to capture is the feature.
    ///
    /// `chat` is explicit rather than relying on the bare `hermes` default, because the
    /// bare form's flag set is the top-level parser's and `--create-if-missing` lives on
    /// `chat`. `|| hermes chat` keeps the house guarantee that a rejected flag still opens
    /// a usable terminal instead of a dead pane.
    fn build_invocation(
        &self,
        session_id: &str,
        _projects_dir: Option<&Path>,
        flags: &str,
        prompt_arg: Option<&str>,
        _resume_token: Option<&str>,
    ) -> String {
        let id = crate::pty::quote_arg(session_id);
        // `-q` seeds the prompt as the first turn and STAYS interactive on a TTY -- the
        // same property OpenCode's `--prompt` has, and the reason neither uses the
        // one-shot form (`--oneshot`/`-z`), which would answer and exit.
        let prompt = prompt_arg.map(|p| format!(" -q {p}")).unwrap_or_default();
        format!("hermes chat -c {id} --create-if-missing{flags}{prompt} || hermes chat")
    }
    /// `hermes mcp add/remove` (verified: `hermes mcp --help`). Named-server management
    /// only -- the per-session allowlist Claude gets from `--mcp-config` has no Hermes
    /// equivalent, so `session_mcp_config_json` still does not apply here.
    fn mcp_add_command(&self, s: &McpServer) -> Option<String> {
        let env: String = s
            .env
            .iter()
            .map(|(k, v)| format!(" -e {}={}", sh_quote(k), sh_quote(v)))
            .collect();
        match s.transport.as_str() {
            "stdio" => {
                let args: String = s.args.iter().map(|a| format!(" {}", sh_quote(a))).collect();
                Some(format!(
                    "hermes mcp add{env} {} -- {}{}",
                    sh_quote(&s.name),
                    sh_quote(&s.command),
                    args
                ))
            }
            "http" => Some(format!(
                "hermes mcp add --transport http{env} {} {}",
                sh_quote(&s.name),
                sh_quote(&s.url)
            )),
            _ => None,
        }
    }
    fn mcp_remove_command(&self, name: &str) -> Option<String> {
        Some(format!("hermes mcp remove {}", sh_quote(name)))
    }
}

pub struct ConduitCodeAdapter;

/// Conduit Code (`npm install -g @conduitcode/cli`), the TUI harness from the same house.
///
/// Every flag here was read from `conduit-code --help` and the CLI's own argument parser
/// (0.1.1), which is `strict`: an unknown flag makes it exit, so nothing is guessed.
impl ProviderAdapter for ConduitCodeAdapter {
    fn id(&self) -> AgentId {
        AgentId::ConduitCode
    }
    /// `conduit-code`, never the package's second bin `conduit`: that name is Conduit's
    /// own CLI shim, and which of the two a bare `conduit` reaches depends on PATH order.
    fn binary(&self) -> &'static str {
        "conduit-code"
    }
    fn install_command(&self) -> Option<String> {
        Some("npm install -g @conduitcode/cli".into())
    }
    // `supports_worktree` stays at its default (false): it means "takes Claude's
    // `--worktree` flag", which pty.rs would then append, and this CLI's strict parser
    // rejects it. A fleet worker still gets a Conduit-made worktree (the non-flag arm in
    // `pty_spawn`) and runs with that directory as its cwd.
    //
    // `--model <id>` and `--effort low|medium|high|xhigh|max`, spelled as Claude spells
    // them, so the trait defaults for both flags are right.
    fn supports_model_flags(&self) -> bool {
        true
    }
    /// `/model` switches mid-session and takes the id as its argument.
    fn model_switch_command(
        &self,
        model: &str,
        _provider: Option<&str>,
        _effort: Option<&str>,
    ) -> Option<String> {
        Some(format!("/model {model}"))
    }
    /// Resume by the id Conduit Code chose for itself.
    ///
    /// There is no `--session-id` to pin Conduit's id, so `resume_token` is the id the CLI
    /// reported in its own `sessionstart` (see `hooks::captures_conversation_from_sessionstart`).
    /// An older CLI reports nothing, the token stays absent, and every launch is a fresh
    /// session -- there is deliberately no scan of `~/.conduit/sessions` to guess one.
    ///
    /// `prompt_arg` is ignored on purpose: the CLI takes no prompt on its command line, and
    /// its parser rejects a stray positional. `--trust` is never passed -- trusting a
    /// repository is the user's call, as it is with Claude.
    ///
    /// `|| <bare>` guards only the resume branch, for a session deleted from disk.
    fn build_invocation(
        &self,
        _session_id: &str,
        _projects_dir: Option<&Path>,
        flags: &str,
        _prompt_arg: Option<&str>,
        resume_token: Option<&str>,
    ) -> String {
        match resume_token {
            Some(tok) => {
                let id = crate::pty::quote_arg(tok);
                format!("conduit-code{flags} --resume {id} || conduit-code{flags}")
            }
            None => format!("conduit-code{flags}"),
        }
    }
}

/// Resolve the adapter for an agent id.
pub fn adapter_for(agent: AgentId) -> Box<dyn ProviderAdapter> {
    match agent {
        AgentId::Claude => Box::new(ClaudeAdapter),
        AgentId::Codex => Box::new(CodexAdapter),
        AgentId::Gemini => Box::new(GeminiAdapter),
        AgentId::OpenCode => Box::new(OpenCodeAdapter),
        AgentId::Antigravity => Box::new(AntigravityAdapter),
        AgentId::CommandCode => Box::new(CommandCodeAdapter),
        AgentId::Hermes => Box::new(HermesAdapter),
        AgentId::ConduitCode => Box::new(ConduitCodeAdapter),
    }
}

#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    pub id: AgentId,
    pub label: String,
    pub binary: String,
    pub found: bool,
    pub path: Option<String>,
    /// The one-click install command for this agent, or None when there's no known installer.
    /// The UI offers an "Install" button only for a not-found agent that has one.
    pub install_command: Option<String>,
}

impl AgentInfo {
    /// Build from the stdout of `command -v <binary>` (empty = not found).
    pub fn from_probe(
        id: AgentId,
        binary: &str,
        label: &str,
        probe_stdout: &str,
        install_command: Option<String>,
    ) -> Self {
        let path = probe_stdout.trim();
        AgentInfo {
            id,
            label: label.to_string(),
            binary: binary.to_string(),
            found: !path.is_empty(),
            path: (!path.is_empty()).then(|| path.to_string()),
            install_command,
        }
    }
}

/// All known agents, for the UI to label/detect. Order = display order.
pub fn all_adapters() -> Vec<Box<dyn ProviderAdapter>> {
    vec![
        Box::new(ClaudeAdapter),
        Box::new(CodexAdapter),
        Box::new(GeminiAdapter),
        Box::new(OpenCodeAdapter),
        Box::new(AntigravityAdapter),
        Box::new(CommandCodeAdapter),
        Box::new(HermesAdapter),
        Box::new(ConduitCodeAdapter),
    ]
}

fn label_for(id: AgentId) -> &'static str {
    match id {
        AgentId::Claude => "Claude Code",
        AgentId::Codex => "Codex CLI",
        AgentId::Gemini => "Gemini CLI",
        AgentId::OpenCode => "OpenCode",
        AgentId::Antigravity => "Antigravity (agy)",
        AgentId::CommandCode => "Command Code",
        AgentId::Hermes => "Hermes Agent",
        AgentId::ConduitCode => "Conduit Code",
    }
}

// ---------------------------------------------------------------------------
// Finding agent binaries when Conduit's own PATH cannot be trusted
// ---------------------------------------------------------------------------
//
// The POSIX arm below resolves agents through `$SHELL -i -l -c`, and that login shell
// re-derives PATH from the user's rc files — so however oddly the app was launched, the
// probe repairs itself. Windows has no equivalent step, and it used to simply trust the
// PATH it inherited.
//
// Inheriting is not safe, because of how updates are applied. `tauri-plugin-updater` runs
// the MSI, and msiexec — the Windows Installer SERVICE — relaunches the app with a minimal
// service environment whose PATH carries only the MACHINE entries. Every agent CLI lives in
// a USER entry (`%APPDATA%\npm`, `%LOCALAPPDATA%\agy\bin`), so after an auto-update every
// agent read "not installed": the New Session dialog disabled every agent tile AND its
// Create button, and "Re-scan PATH" could not help, because it re-probed the same broken
// environment. Sessions kept working throughout, which is what made it hard to see —
// `portable-pty` builds the child's environment itself and hands it the real user PATH.
//
// So the search path is rebuilt from the registry, where the user's PATH actually lives,
// instead of from whatever environment happened to start this process.
//
// The parsing/merging/lookup helpers are deliberately NOT `#[cfg(windows)]`: a helper only
// the Windows CI leg compiles is a helper only the Windows CI leg tests. (Same reasoning as
// `continuity::strip_verbatim_prefix`.)

/// Pull the `Path` value out of `reg query … /v Path` output:
///
/// ```text
/// HKEY_CURRENT_USER\Environment
///     Path    REG_EXPAND_SZ    C:\a;C:\b
/// ```
///
/// The value itself contains spaces, so only the name and the `REG_*` type are split off.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn parse_reg_path(stdout: &str) -> Option<String> {
    stdout.lines().find_map(|line| {
        let (name, rest) = line.trim().split_once(char::is_whitespace)?;
        if !name.eq_ignore_ascii_case("path") {
            return None;
        }
        let (ty, value) = rest.trim_start().split_once(char::is_whitespace)?;
        if !ty.starts_with("REG_") {
            return None;
        }
        let value = value.trim();
        (!value.is_empty()).then(|| value.to_string())
    })
}

/// Expand `%VAR%` references, which a `REG_EXPAND_SZ` PATH is full of
/// (`%USERPROFILE%\.local\bin`). An UNSET variable is left written as it was rather than
/// blanked, so a stray `%` can never silently delete a directory from the list.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn expand_env_refs(raw: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(start) = rest.find('%') {
        let (before, after) = rest.split_at(start);
        out.push_str(before);
        match after[1..].find('%') {
            Some(end) => {
                let name = &after[1..1 + end];
                match lookup(name) {
                    Some(v) => out.push_str(&v),
                    None => {
                        out.push('%');
                        out.push_str(name);
                        out.push('%');
                    }
                }
                rest = &after[end + 2..];
            }
            // An unpaired `%` is not a reference — keep the remainder verbatim.
            None => {
                out.push_str(after);
                return out;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Merge PATH fragments into one search list: order preserved, blanks dropped, duplicates
/// removed case-insensitively (Windows paths are case-insensitive, and the machine PATH is
/// normally already a prefix of the user's).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn merge_paths(parts: &[&str]) -> String {
    let mut seen: Vec<String> = Vec::new();
    let mut out: Vec<String> = Vec::new();
    for dir in parts
        .iter()
        .flat_map(|p| p.split(';'))
        .map(str::trim)
        .filter(|d| !d.is_empty())
    {
        let key = dir.trim_end_matches(['\\', '/']).to_ascii_lowercase();
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push(dir.to_string());
    }
    out.join(";")
}

/// Resolve `bin` against `path_var` the way `cmd.exe` will at spawn time: each directory in
/// turn, each `PATHEXT` extension in turn. Extensionless matches are ignored on purpose —
/// `cmd.exe` cannot launch them, so reporting one as "installed" would be a lie the New
/// Session dialog then acts on. `exists` is injected so the search ORDER is testable
/// without touching the filesystem.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn resolve_in(
    path_var: &str,
    pathext: &str,
    bin: &str,
    exists: impl Fn(&std::path::Path) -> bool,
) -> Option<String> {
    let exts: Vec<&str> = pathext
        .split(';')
        .map(str::trim)
        .filter(|e| !e.is_empty())
        .collect();
    for dir in path_var.split(';').map(str::trim).filter(|d| !d.is_empty()) {
        let base = std::path::Path::new(dir);
        for ext in &exts {
            let candidate = base.join(format!("{bin}{ext}"));
            if exists(&candidate) {
                return Some(candidate.to_string_lossy().into_owned());
            }
        }
    }
    None
}

/// Read one `Path` value from the registry. `reg.exe` lives in System32, which
/// `CreateProcess` locates even when PATH itself is unusable — which is the whole point.
#[cfg(windows)]
fn registry_path(key: &str) -> Option<String> {
    use crate::NoWindow;
    let out = std::process::Command::new("reg")
        .args(["query", key, "/v", "Path"])
        .no_window()
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    parse_reg_path(&String::from_utf8_lossy(&out.stdout))
}

/// The PATH a spawned session will actually have: the user's real one, rebuilt from the
/// registry rather than inherited. See the section note above for why inheriting is unsafe.
#[cfg(windows)]
pub fn effective_path() -> String {
    let inherited = std::env::var("PATH").unwrap_or_default();
    let expand = |s: String| expand_env_refs(&s, |k| std::env::var(k).ok());
    let user = expand(registry_path(r"HKCU\Environment").unwrap_or_default());
    let machine = expand(
        registry_path(r"HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment")
            .unwrap_or_default(),
    );
    // Last resort: the two roots the agent installers target. `%APPDATA%`/`%LOCALAPPDATA%`
    // survive even the stripped service environment, so these still hold if `reg` is denied.
    let extra = [
        std::env::var("APPDATA").ok().map(|d| format!(r"{d}\npm")),
        std::env::var("LOCALAPPDATA")
            .ok()
            .map(|d| format!(r"{d}\agy\bin")),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(";");
    merge_paths(&[&inherited, &user, &machine, &extra])
}

/// Give a child the user's real PATH. Mirrors `NoWindow`: apply it to any
/// `std::process::Command` that has to resolve an AGENT binary. A no-op off Windows, where
/// the interactive login shell already re-derives PATH.
pub trait UserPath {
    fn user_path(&mut self) -> &mut Self;
}

impl UserPath for std::process::Command {
    fn user_path(&mut self) -> &mut Self {
        #[cfg(windows)]
        {
            // `Command`'s env map is case-insensitive on Windows, so this overrides an
            // inherited `Path` rather than sitting beside it.
            self.env("PATH", effective_path());
        }
        self
    }
}

/// Windows: resolve each agent binary against the user's real PATH (see the section note
/// above), trying each `PATHEXT` extension exactly as `cmd.exe` will at spawn time. This
/// reads the filesystem directly instead of shelling out to `where` once per agent, so it
/// cannot be defeated by a broken inherited environment — and a re-scan is instant.
#[cfg(windows)]
pub fn detect_agents() -> Vec<AgentInfo> {
    let path = effective_path();
    let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
    all_adapters()
        .iter()
        .map(|a| {
            let bin = a.binary();
            let found = resolve_in(&path, &pathext, bin, |p| p.is_file()).unwrap_or_default();
            AgentInfo::from_probe(a.id(), bin, label_for(a.id()), &found, a.install_command())
        })
        .collect()
}

/// Folders agent installers put binaries in, which the user's login shell may not have on
/// PATH. Claude's own installer writes `~/.local/bin/claude`, and Ubuntu adds that folder in
/// `~/.profile` -- which bash skips when a `~/.bash_profile` exists, and which a shell set up
/// by hand may not do at all. Appended, never prepended: whatever the user's PATH resolves
/// first still wins. Pure: `nvm_bins` are the `~/.nvm/versions/node/*/bin` dirs, oldest first.
#[cfg_attr(windows, allow(dead_code))]
pub fn fallback_bin_dirs(
    home: &Path,
    nvm_bins: &[PathBuf],
    exists: impl Fn(&Path) -> bool,
) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = [
        ".local/bin",
        ".claude/local",
        "bin",
        ".npm-global/bin",
        ".bun/bin",
        ".volta/bin",
        ".cargo/bin",
        ".local/share/pnpm",
        ".opencode/bin",
        ".deno/bin",
    ]
    .iter()
    .map(|r| home.join(r))
    .collect();
    // Newest Node first: an agent is likelier installed under the current nvm default.
    dirs.extend(nvm_bins.iter().rev().cloned());
    dirs.extend(["/usr/local/bin", "/snap/bin"].iter().map(PathBuf::from));
    dirs.into_iter().filter(|d| exists(d)).collect()
}

/// The same folders as a list: where a program installed for the user usually is. Used to
/// find a language server and to give it a PATH that has `node` on it.
pub fn fallback_dirs() -> Vec<PathBuf> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    let mut nvm: Vec<PathBuf> = std::fs::read_dir(home.join(".nvm/versions/node"))
        .map(|rd| rd.flatten().map(|e| e.path().join("bin")).collect())
        .unwrap_or_default();
    nvm.sort();
    fallback_bin_dirs(&home, &nvm, |p| p.is_dir())
}

#[cfg(not(windows))]
/// `export PATH="$PATH":'<dir>':...; ` for the fallback folders that exist on this machine,
/// or "" when there are none. Prefixed to every POSIX shell command that has to find an
/// agent -- detection, install, MCP and the session spawn itself -- so a binary detection
/// finds is also one a session can start.
pub fn posix_path_fallback() -> String {
    let Some(home) = dirs::home_dir() else {
        return String::new();
    };
    let mut nvm: Vec<PathBuf> = std::fs::read_dir(home.join(".nvm/versions/node"))
        .map(|rd| rd.flatten().map(|e| e.path().join("bin")).collect())
        .unwrap_or_default();
    nvm.sort();
    path_export(&fallback_bin_dirs(&home, &nvm, |p| p.is_dir()))
}

#[cfg_attr(windows, allow(dead_code))]
fn path_export(dirs: &[PathBuf]) -> String {
    if dirs.is_empty() {
        return String::new();
    }
    let quoted: Vec<String> = dirs
        .iter()
        .map(|d| crate::pty::shell_quote(&d.to_string_lossy()))
        .collect();
    format!("export PATH=\"$PATH\":{}; ", quoted.join(":"))
}

/// Drop the two lines bash prints when `-i` runs without a terminal. They are harmless, and
/// they buried the real error in the install dialog.
#[cfg_attr(windows, allow(dead_code))]
pub fn strip_job_control_noise(out: &str) -> String {
    out.lines()
        .filter(|l| {
            !l.contains("cannot set terminal process group")
                && !l.contains("no job control in this shell")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Scan the user's LOGIN-shell PATH for every agent binary in a SINGLE shell
/// invocation. Shell init (`zsh -i -l` sourcing rc/nvm) dominates the cost — ~0.5s —
/// so one shell for all binaries is far cheaper than one shell per binary. Scrubs
/// npm_config_prefix so detection sees the same PATH the spawned sessions will.
#[cfg(not(windows))]
pub fn detect_agents() -> Vec<AgentInfo> {
    let shell = crate::pty::login_shell();
    let adapters = all_adapters();
    let bins: Vec<&str> = adapters.iter().map(|a| a.binary()).collect();
    // One shell prints "<binary>\t<resolved-path-or-empty>" for each binary.
    let script = format!(
        "{}for b in {}; do printf '%s\\t%s\\n' \"$b\" \"$(command -v \"$b\" 2>/dev/null)\"; done",
        posix_path_fallback(),
        bins.join(" ")
    );
    let stdout = std::process::Command::new(&shell)
        .args(["-i", "-l", "-c", &script])
        .env_remove("npm_config_prefix")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    adapters
        .iter()
        .map(|a| {
            let bin = a.binary();
            AgentInfo::from_probe(
                a.id(),
                bin,
                label_for(a.id()),
                probe_path(&stdout, bin),
                a.install_command(),
            )
        })
        .collect()
}

/// Extract the path the batched probe printed for `binary` ("" when not found).
/// (Only the POSIX `detect_agents` uses this; Windows resolves against the registry PATH.)
#[cfg_attr(windows, allow(dead_code))]
fn probe_path<'a>(stdout: &'a str, binary: &str) -> &'a str {
    stdout
        .lines()
        .find_map(|l| {
            l.split_once('\t')
                .filter(|(b, _)| *b == binary)
                .map(|(_, p)| p)
        })
        .unwrap_or("")
}

#[cfg(test)]
mod tool_home_tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d =
            std::env::temp_dir().join(format!("conduit-toolhome-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn tools_keep_the_real_home_when_the_profile_has_none() {
        let real = temp("real");
        let profile = temp("profile");
        std::fs::create_dir_all(real.join(".rustup/toolchains")).unwrap();
        std::fs::create_dir_all(real.join(".cargo/bin")).unwrap();
        std::fs::write(real.join(".gitconfig"), "[user]\n").unwrap();
        // A stray settings file is not a toolchain: rustup wrote one into the profile root
        // on a failed run, and that must not count as the profile having its own rustup.
        std::fs::create_dir_all(profile.join(".rustup")).unwrap();
        let env = tool_home_env(&real, &profile, |_| false);
        let vars: Vec<&str> = env.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(vars, ["RUSTUP_HOME", "CARGO_HOME", "GIT_CONFIG_GLOBAL"]);
        assert_eq!(env[0].1, real.join(".rustup").to_string_lossy());
    }

    #[test]
    fn a_profile_with_its_own_state_and_user_set_vars_are_left_alone() {
        let real = temp("real2");
        let profile = temp("profile2");
        std::fs::create_dir_all(real.join(".rustup/toolchains")).unwrap();
        std::fs::create_dir_all(real.join(".cargo/bin")).unwrap();
        std::fs::write(real.join(".gitconfig"), "").unwrap();
        std::fs::write(profile.join(".gitconfig"), "").unwrap();
        let env = tool_home_env(&real, &profile, |var| var == "CARGO_HOME");
        let vars: Vec<&str> = env.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(vars, ["RUSTUP_HOME"]);
        assert!(tool_home_env(&real, &real, |_| false).is_empty());
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn codex_gets_the_docs_server_without_its_key() {
        let o = codex_memory_overrides(Some("http://127.0.0.1:8444/mcp?session=s1"), false);
        assert_eq!(
            o,
            vec![
                "mcp_servers.conduit-docs.url=http://127.0.0.1:8444/mcp?session=s1".to_string(),
                format!("mcp_servers.conduit-docs.bearer_token_env_var={CODEX_DOCS_KEY_ENV}"),
            ]
        );
        assert!(!o.iter().any(|c| c.contains("key=")));
    }

    #[test]
    fn a_private_codex_session_has_its_memories_off() {
        let o = codex_memory_overrides(None, true);
        assert_eq!(
            o,
            vec![
                "features.memories=false".to_string(),
                "memories.generate_memories=false".to_string(),
                "memories.use_memories=false".to_string(),
            ]
        );
        assert!(codex_memory_overrides(None, false).is_empty());
    }

    #[test]
    fn codex_overrides_hold_no_quote() {
        for url in [
            "http://x/mcp?session=a\"b",
            "http://x/mcp?session=a b",
            "http://x/%41",
        ] {
            assert!(codex_memory_overrides(Some(url), false).is_empty(), "{url}");
        }
        for c in codex_memory_overrides(Some("http://127.0.0.1:1/mcp?session=s"), true) {
            assert!(!c.contains('"') && !c.contains('\''), "{c}");
        }
    }
    use super::*;

    #[test]
    fn a_private_claude_session_may_not_call_a_connected_service() {
        let names = vec!["sentry".to_string(), "linear-2".to_string()];
        assert_eq!(
            service_denies(true, true, &names),
            vec!["mcp__sentry".to_string(), "mcp__linear-2".to_string()]
        );
        // Not private, or not Claude: nothing is denied.
        assert!(service_denies(true, false, &names).is_empty());
        assert!(service_denies(false, true, &names).is_empty());
        // A name that could be read as more than a name is dropped, never passed on.
        let odd = vec![
            "ok".to_string(),
            "a b".to_string(),
            "x --flag".to_string(),
            String::new(),
        ];
        assert_eq!(
            service_denies(true, true, &odd),
            vec!["mcp__ok".to_string()]
        );
    }

    /// The directory every npm-installed agent CLI lands in — a USER PATH entry, and the
    /// one a service-launched process never sees.
    const NPM_DIR: &str = r"C:\Users\u\AppData\Roaming\npm";

    #[test]
    fn reg_query_path_value_survives_spaces_and_its_type_token() {
        let out = "\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    C:\\Program Files\\Git\\cmd;C:\\a\r\n";
        assert_eq!(
            parse_reg_path(out).as_deref(),
            Some(r"C:\Program Files\Git\cmd;C:\a")
        );
    }

    #[test]
    fn reg_query_without_a_path_value_is_none() {
        assert_eq!(parse_reg_path("HKEY_CURRENT_USER\\Environment\r\n"), None);
        // A different value must not be mistaken for Path.
        assert_eq!(parse_reg_path("    TEMP    REG_SZ    C:\\tmp\r\n"), None);
    }

    #[test]
    fn env_refs_expand_and_unknown_ones_survive_verbatim() {
        let lookup = |k: &str| (k == "HOME").then(|| r"C:\Users\u".to_string());
        assert_eq!(expand_env_refs(r"%HOME%\bin", lookup), r"C:\Users\u\bin");
        // Blanking an unset variable would silently DELETE a directory from the list.
        assert_eq!(expand_env_refs(r"%NOPE%\bin", lookup), r"%NOPE%\bin");
        // An unpaired `%` is not a reference.
        assert_eq!(expand_env_refs(r"C:\50%\bin", lookup), r"C:\50%\bin");
    }

    #[test]
    fn merged_path_dedupes_case_insensitively_and_keeps_order() {
        let merged = merge_paths(&[r"C:\Windows\System32;;C:\a", r"c:\windows\system32\;C:\b"]);
        assert_eq!(merged, r"C:\Windows\System32;C:\a;C:\b");
    }

    #[test]
    fn resolve_in_matches_cmd_exe_extension_and_directory_order() {
        let exists = |p: &std::path::Path| {
            matches!(
                p.file_name().and_then(|s| s.to_str()),
                Some("x.EXE") | Some("x.CMD")
            )
        };
        // PATHEXT order wins within a directory...
        let hit = resolve_in(r"C:\a", ".COM;.EXE;.CMD", "x", exists).unwrap();
        assert!(hit.ends_with("x.EXE"), "{hit}");
        // ...and directory order wins over it across directories.
        let hit = resolve_in(r"C:\first;C:\a", ".EXE", "x", |p| {
            exists(p) && p.parent().and_then(|s| s.to_str()) == Some(r"C:\a")
        })
        .unwrap();
        assert!(hit.ends_with("x.EXE"), "{hit}");
        // An extensionless file is NOT launchable by cmd.exe, so it is not a match.
        assert_eq!(
            resolve_in(r"C:\a", ".EXE", "y", |p| p
                .file_name()
                .and_then(|s| s.to_str())
                == Some("y")),
            None
        );
    }

    /// The regression: after an MSI auto-update the app inherits msiexec's service
    /// environment, whose PATH holds only the MACHINE entries. Probing THAT finds no agent
    /// at all — which disabled every tile and the Create button in the New Session dialog,
    /// and which "Re-scan PATH" could not fix. Rebuilding from the registry finds them.
    #[test]
    fn a_service_environment_path_misses_the_agents_the_registry_path_finds() {
        // PATHEXT is upper case (`.CMD`) while the shim on disk is `claude.cmd`; Windows
        // does not care, so neither does this stand-in for the filesystem.
        let installed = |p: &std::path::Path| {
            p.file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|f| f.eq_ignore_ascii_case("claude.cmd"))
                && p.parent().and_then(|s| s.to_str()) == Some(NPM_DIR)
        };
        let service_path = r"C:\WINDOWS\system32;C:\WINDOWS;C:\Program Files\nodejs\";
        assert_eq!(
            resolve_in(service_path, ".EXE;.CMD", "claude", installed),
            None,
            "the stripped environment is what the old probe trusted"
        );

        let repaired = merge_paths(&[service_path, NPM_DIR]);
        let hit = resolve_in(&repaired, ".EXE;.CMD", "claude", installed)
            .expect("the user's real PATH has the agent");
        assert!(hit.to_ascii_lowercase().ends_with("claude.cmd"), "{hit}");
    }

    #[test]
    fn account_env_redirects_claude_profile_root() {
        // A `.claude` dir under a temp profile root: HOME/USERPROFILE point at the ROOT (the
        // behavior the pty.rs inline block used to produce). Claude and Antigravity agree.
        let root = std::env::temp_dir().join(format!("conduit_acctenv_{}", std::process::id()));
        let claude = root.join(".claude");
        let _ = std::fs::create_dir_all(&claude);
        let dir = claude.to_string_lossy().into_owned();
        let root_str = root.to_string_lossy().into_owned();
        let expected = vec![
            ("USERPROFILE".to_string(), root_str.clone()),
            ("HOME".to_string(), root_str),
        ];
        assert_eq!(ClaudeAdapter.account_env(&dir), expected);
        assert_eq!(AntigravityAdapter.account_env(&dir), expected);
        // Other adapters have no account concept -> no env.
        assert!(CodexAdapter.account_env(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_spawn_redirect_and_the_usage_meter_resolve_the_same_profile() {
        let base = std::env::temp_dir().join("conduit_cc_profile_agreement");
        let profile = base.join(".commandcode");
        std::fs::create_dir_all(&profile).unwrap();

        // An account naming its own `.commandcode`: the session's HOME is redirected to the
        // parent, so the profile it reads is that directory -- and the meter agrees.
        let env = command_code_profile_env(profile.to_str().unwrap());
        assert_eq!(
            env.len(),
            2,
            "a real profile redirects HOME and USERPROFILE"
        );
        assert!(env.iter().all(|(_, v)| v == &base.display().to_string()));
        assert_eq!(
            command_code_profile_dir(Some(profile.to_str().unwrap())),
            Some(profile.clone())
        );

        // A `.claude`-rooted account -- what the registry ACTUALLY stores. No redirect is
        // possible (Command Code has no config-dir override), so the session runs ambient
        // and the meter must resolve ambient too. These two lines disagreeing is precisely
        // the bug that left the usage panel empty.
        let claude_rooted = base.join(".claude");
        std::fs::create_dir_all(&claude_rooted).unwrap();
        let cr = claude_rooted.to_str().unwrap();
        assert!(
            command_code_profile_env(cr).is_empty(),
            "a .claude directory cannot be honoured as a Command Code profile"
        );
        assert_eq!(
            command_code_profile_dir(Some(cr)),
            command_code_profile_dir(None)
        );

        // A path that does not exist is not a profile either.
        let ghost = base.join("nope").join(".commandcode");
        assert!(command_code_profile_env(ghost.to_str().unwrap()).is_empty());
        assert_eq!(
            command_code_profile_dir(Some(ghost.to_str().unwrap())),
            command_code_profile_dir(None)
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn command_code_binary_is_never_bare_cmd_on_windows() {
        // The whole reason this constant exists. On Windows a bare `cmd` resolves to
        // System32's command interpreter, and Conduit spawns sessions as
        // `cmd.exe /K "cd /d <dir> && <agent> ..."` -- so an agent named `cmd` opens a
        // nested shell instead of the agent, forever. Command Code's own bundle picks
        // `cmdc` on win32 for exactly this reason; this test pins the parity.
        if cfg!(windows) {
            assert_eq!(CommandCodeAdapter.binary(), "cmdc");
        } else {
            assert_eq!(CommandCodeAdapter.binary(), "cmd");
        }
        // Whatever the platform, the invocation must use the SAME name the PATH probe
        // looked for -- a mismatch would report the agent as installed and then fail to
        // launch it.
        let inv = CommandCodeAdapter.build_invocation("s1", None, "", None, None);
        assert!(
            inv.starts_with(CommandCodeAdapter.binary()),
            "invocation {inv} must start with the probed binary"
        );
    }

    #[test]
    fn command_code_resumes_only_when_it_has_an_id_of_its_own() {
        let a = CommandCodeAdapter;
        let bin = a.binary();

        // Fresh: nothing to resume and nothing to fall back FROM, so a single invocation
        // rather than a pointless `cmd || cmd`.
        assert_eq!(a.build_invocation("s1", None, "", None, None), bin);

        // Resume: `--session <id>` guarded by the bare fallback, because a stale id (the
        // conversation was cleared, or the account changed) must still open a terminal.
        let resumed = a.build_invocation("s1", None, "", None, Some("cc-abc123"));
        assert!(resumed.contains("--session"), "got {resumed}");
        assert!(resumed.contains("cc-abc123"), "got {resumed}");
        assert!(
            resumed.contains("|| "),
            "stale id must fall back: {resumed}"
        );

        // Conduit's session id is NOT the resume key here -- unlike Claude, Command Code
        // has no `--session-id` to pin one, so ours must never leak into the command.
        assert!(
            !resumed.contains("s1"),
            "Conduit's own id is not a Command Code session id: {resumed}"
        );
    }

    #[test]
    fn command_code_initial_prompt_rides_as_a_quoted_positional() {
        let a = CommandCodeAdapter;
        // A hostile prompt must reach the agent as ONE argument or not at all.
        let inv = a.build_invocation(
            "s1",
            None,
            "",
            Some(&crate::pty::quote_arg("fix it; rm -rf /")),
            None,
        );
        assert!(
            inv.contains(&crate::pty::quote_arg("fix it; rm -rf /")),
            "got {inv}"
        );
        // The prompt is repeated on the fallback branch too, so a stale resume does not
        // silently drop the task the user asked for.
        let resumed = a.build_invocation(
            "s1",
            None,
            "",
            Some(&crate::pty::quote_arg("do the thing")),
            Some("cc-1"),
        );
        let quoted = crate::pty::quote_arg("do the thing");
        assert_eq!(resumed.matches(&quoted).count(), 2, "got {resumed}");
    }

    #[test]
    fn command_code_account_env_redirects_a_commandcode_profile_root() {
        // Command Code resolves its config root from HOME/USERPROFILE and documents no
        // config-dir override, so the home redirect is the only way to pin an account.
        let root = std::env::temp_dir().join(format!("conduit_ccenv_{}", std::process::id()));
        let profile = root.join(".commandcode");
        let _ = std::fs::create_dir_all(&profile);
        let dir = profile.to_string_lossy().into_owned();
        let root_str = root.to_string_lossy().into_owned();
        assert_eq!(
            CommandCodeAdapter.account_env(&dir),
            vec![
                ("USERPROFILE".to_string(), root_str.clone()),
                ("HOME".to_string(), root_str),
            ]
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn command_code_account_env_declines_what_it_cannot_honour() {
        // No override variable exists to fall back to, so a directory that is not a
        // `.commandcode` profile yields NO env rather than a redirect that would point the
        // agent at a home with no account in it. Same for a path that does not exist.
        let custom = std::env::temp_dir().join(format!("conduit_cccustom_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&custom);
        assert!(CommandCodeAdapter
            .account_env(&custom.to_string_lossy())
            .is_empty());
        let _ = std::fs::remove_dir_all(&custom);
        assert!(
            CommandCodeAdapter
                .account_env(&custom.to_string_lossy())
                .is_empty(),
            "a missing dir inherits the ambient account rather than guessing"
        );
    }

    #[test]
    fn command_code_mcp_commands_target_user_scope() {
        let a = CommandCodeAdapter;
        let bin = a.binary();
        let stdio = McpServer {
            name: "demo".into(),
            transport: "stdio".into(),
            command: "npx".into(),
            args: vec!["-y".into(), "some-server".into()],
            url: String::new(),
            env: vec![("K".into(), "v".into())],
        };
        let cmd = a.mcp_add_command(&stdio).unwrap();
        assert!(
            cmd.starts_with(&format!("{bin} mcp add -s user")),
            "got {cmd}"
        );
        assert!(cmd.contains("-e K=v"), "got {cmd}");
        assert!(cmd.ends_with("-- npx -y some-server"), "got {cmd}");

        let http = McpServer {
            name: "remote".into(),
            transport: "http".into(),
            command: String::new(),
            args: vec![],
            url: "https://example.com/mcp".into(),
            env: vec![],
        };
        let cmd = a.mcp_add_command(&http).unwrap();
        assert!(cmd.contains("--transport http"), "got {cmd}");

        // An unknown transport is declined rather than guessed at.
        let weird = McpServer {
            name: "x".into(),
            transport: "sse".into(),
            command: String::new(),
            args: vec![],
            url: String::new(),
            env: vec![],
        };
        assert!(a.mcp_add_command(&weird).is_none());

        assert_eq!(
            a.mcp_remove_command("demo").unwrap(),
            format!("{bin} mcp remove -s user demo")
        );
    }

    #[test]
    fn account_env_falls_back_to_config_dir_for_custom_path() {
        // A non-`.claude` custom dir uses CLAUDE_CONFIG_DIR, not a HOME redirect.
        let custom =
            std::env::temp_dir().join(format!("conduit_acctcustom_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&custom);
        let dir = custom.to_string_lossy().into_owned();
        assert_eq!(
            ClaudeAdapter.account_env(&dir),
            vec![("CLAUDE_CONFIG_DIR".to_string(), dir.clone())]
        );
        let _ = std::fs::remove_dir_all(&custom);
    }

    #[test]
    fn account_env_empty_for_missing_dir() {
        // Nonexistent path -> no env (inherit), matching the old existence guard.
        assert!(ClaudeAdapter
            .account_env("/no/such/conduit/account/dir")
            .is_empty());
    }

    #[test]
    fn antigravity_resumes_with_conversation_token_else_fresh() {
        // No captured id -> a bare, fresh launch (unchanged behavior).
        assert_eq!(
            AntigravityAdapter.build_invocation("sid", None, "", None, None),
            "agy || agy"
        );
        // With a captured conversation id -> reopen that exact conversation, falling back to a
        // fresh session if the id is stale/gone. Assert by parts (quote_arg quoting differs by
        // platform), and confirm we never use the cross-contaminating `--continue`.
        let cmd = AntigravityAdapter.build_invocation(
            "sid",
            None,
            "",
            None,
            Some("d1d8a55b-cc27-4dd4-bc62-2f73015960d2"),
        );
        assert!(cmd.contains("--conversation="), "{cmd}");
        assert!(
            cmd.contains("d1d8a55b-cc27-4dd4-bc62-2f73015960d2"),
            "{cmd}"
        );
        assert!(cmd.ends_with("|| agy"), "{cmd}");
        assert!(!cmd.contains("--continue"), "{cmd}");
    }

    #[test]
    fn antigravity_runs_the_first_message_on_every_leg() {
        let q = "\"%CONDUIT_INITIAL_PROMPT%\"";
        let cmd = AntigravityAdapter.build_invocation_with_retry_flags(
            "sid",
            None,
            " --model m",
            "",
            Some(q),
            None,
        );
        assert_eq!(
            cmd,
            format!("agy --model m --prompt-interactive {q} || agy --prompt-interactive {q}")
        );
        // No first message: no flag.
        assert!(!AntigravityAdapter
            .build_invocation("sid", None, "", None, None)
            .contains("--prompt-interactive"));
    }

    #[test]
    fn antigravity_pins_model_and_effort_and_a_rejected_pin_keeps_the_conversation() {
        assert!(AntigravityAdapter.supports_model_flags());
        let pins = " --model gemini-3.8-flash-high --effort high";
        let fresh =
            AntigravityAdapter.build_invocation_with_retry_flags("sid", None, pins, "", None, None);
        assert_eq!(fresh, format!("agy{pins} || agy"));
        let id = "d1d8a55b-cc27-4dd4-bc62-2f73015960d2";
        let cmd = AntigravityAdapter.build_invocation_with_retry_flags(
            "sid",
            None,
            pins,
            "",
            None,
            Some(id),
        );
        let legs: Vec<&str> = cmd.split(" || ").collect();
        assert_eq!(legs.len(), 3, "{cmd}");
        // First the pinned launch, then the SAME conversation without pins, then fresh.
        assert!(legs[0].contains(id) && legs[0].ends_with(pins), "{cmd}");
        assert!(
            legs[1].contains(id) && !legs[1].contains("--model"),
            "{cmd}"
        );
        assert_eq!(legs[2], "agy");
    }

    #[test]
    fn detect_one_marks_found_when_path_nonempty() {
        let info = AgentInfo::from_probe(
            AgentId::Codex,
            "codex",
            "Codex CLI",
            "/opt/homebrew/bin/codex\n",
            None,
        );
        assert!(info.found);
        assert_eq!(info.path.as_deref(), Some("/opt/homebrew/bin/codex"));
        let missing = AgentInfo::from_probe(AgentId::Codex, "codex", "Codex CLI", "", None);
        assert!(!missing.found);
        assert!(missing.path.is_none());
    }

    #[test]
    fn probe_path_extracts_per_binary_path() {
        let out = "claude\t/usr/bin/claude\ncodex\t\n";
        assert_eq!(probe_path(out, "claude"), "/usr/bin/claude");
        assert_eq!(probe_path(out, "codex"), "");
        assert_eq!(probe_path(out, "missing"), "");
    }

    #[test]
    fn codex_spawns_fresh_with_fallback() {
        let cmd = CodexAdapter.build_invocation("sid", None, "", None, None);
        assert_eq!(cmd, "codex || codex");
        assert_eq!(CodexAdapter.id(), AgentId::Codex);
        assert_eq!(CodexAdapter.binary(), "codex");
        assert!(!CodexAdapter.supports_worktree());
        assert!(CodexAdapter.env_overrides().is_empty());
    }

    #[test]
    fn codex_without_prompt_is_unchanged() {
        // Regression guard: a manual/non-fleet Codex session's invocation must stay
        // exactly the pre-Tier-2 constant on every platform.
        assert_eq!(
            CodexAdapter.build_invocation("sid", None, "", None, None),
            "codex || codex"
        );
    }

    #[test]
    fn codex_routed_flags_fall_back_to_default_after_rejection() {
        assert!(CodexAdapter.supports_model_flags());
        let flags = " -m gpt-6-sol -c model_reasoning_effort=high";
        assert_eq!(
            CodexAdapter.build_invocation_with_retry_flags("sid", None, flags, "", None, None),
            format!("codex{flags} || codex")
        );
    }

    #[test]
    fn codex_retry_preserves_structural_flags_on_both_paths() {
        let base = " -c hooks.SessionStart=[]";
        let pinned = " -c hooks.SessionStart=[] -m gpt-6-sol -c model_reasoning_effort=high";
        let plain =
            CodexAdapter.build_invocation_with_retry_flags("sid", None, pinned, base, None, None);
        assert_eq!(plain, format!("codex{pinned} || codex{base}"));
        let prompted = CodexAdapter.build_invocation_with_retry_flags(
            "sid",
            None,
            pinned,
            base,
            Some("task"),
            None,
        );
        assert!(prompted.contains(&format!("codex{pinned} exec")));
        assert!(prompted.ends_with(&format!("codex{pinned} || codex{base}")));
    }

    #[test]
    fn codex_retry_keeps_inline_hooks() {
        let flags = " -c hooks.SessionStart=[]";
        assert_eq!(
            CodexAdapter.build_invocation("sid", None, flags, None, None),
            format!("codex{flags} || codex{flags}")
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn codex_with_prompt_chains_exec_then_interactive() {
        let cmd = CodexAdapter.build_invocation(
            "sid-1",
            None,
            "",
            Some(&crate::pty::quote_arg("say hello")),
            None,
        );
        assert!(cmd.contains("exec --json"), "{cmd}");
        assert!(
            cmd.contains("--output-schema .conduit/result.schema.json"),
            "{cmd}"
        );
        assert!(cmd.contains("event=result"), "{cmd}");
        // The interactive leg keeps its retry: a rejected pin falls back to plain `codex`.
        assert!(cmd.ends_with("; codex || codex"), "{cmd}");
    }

    #[cfg(not(windows))]
    #[test]
    fn codex_with_prompt_and_flags_keeps_structural_fallback() {
        let cmd = CodexAdapter.build_invocation(
            "sid-1",
            None,
            " --worktree 'wt'",
            Some(&crate::pty::quote_arg("hi")),
            None,
        );
        assert!(
            cmd.ends_with("; codex --worktree 'wt' || codex --worktree 'wt'"),
            "{cmd}"
        );
    }

    #[cfg(windows)]
    #[test]
    fn codex_with_prompt_uses_ampersand_chain_on_windows() {
        let cmd = CodexAdapter.build_invocation(
            "sid-1",
            None,
            "",
            Some(&crate::pty::quote_arg("say hello")),
            None,
        );
        // Every separator is `&` (cmd.exe's actual chain operator) -- never `;`, which
        // cmd.exe doesn't understand as a command separator at all.
        assert!(cmd.contains(" & call .conduit\\result.cmd & "), "{cmd}");
        assert!(
            cmd.contains("--output-schema .conduit\\result.schema.json"),
            "{cmd}"
        );
        // No embedded double-quote inlined into this single `cmd /K` argument -- the curl
        // call itself lives in the pre-written result.cmd file instead.
        assert!(!cmd.contains("curl"), "{cmd}");
        assert!(cmd.ends_with("codex"), "{cmd}");
    }

    #[cfg(windows)]
    #[test]
    fn codex_with_prompt_and_flags_keeps_windows_fallback() {
        let cmd = CodexAdapter.build_invocation("sid-1", None, " -m gpt-6-sol", Some("hi"), None);
        assert!(
            cmd.ends_with(" & codex -m gpt-6-sol || codex -m gpt-6-sol"),
            "{cmd}"
        );
    }

    #[test]
    fn codex_hooks_profile_result_row_added() {
        let rows = CodexAdapter.hooks_profile().unwrap().rows;
        assert!(
            rows.iter().any(|r| r.event == "Stop" && r.verb == "stop"),
            "existing stop row must survive"
        );
        assert!(
            rows.iter().any(|r| r.event == "Stop" && r.verb == "result"),
            "new result row must be present alongside it"
        );
    }

    #[test]
    fn claude_pins_a_new_session_when_no_transcript() {
        // projects_dir = None → no transcript → pin a new session id.
        let cmd = ClaudeAdapter.build_invocation("abc-123", None, "", None, None);
        // Quoting is OS-aware (POSIX single-quote vs cmd bare/double-quote).
        #[cfg(not(windows))]
        let expected = "claude --session-id 'abc-123' || claude";
        #[cfg(windows)]
        let expected = "claude --session-id abc-123 || claude";
        assert_eq!(cmd, expected);
    }

    #[test]
    fn claude_applies_flags_to_both_primary_and_fallback() {
        let cmd = ClaudeAdapter.build_invocation("id", None, " --worktree 'wt'", None, None);
        // The flags arg is pre-quoted by the caller; only the session id is quoted here,
        // and that quoting is OS-aware.
        #[cfg(not(windows))]
        let expected = "claude --worktree 'wt' --session-id 'id' || claude --worktree 'wt'";
        #[cfg(windows)]
        let expected = "claude --worktree 'wt' --session-id id || claude --worktree 'wt'";
        assert_eq!(cmd, expected);
    }

    #[test]
    fn claude_appends_initial_prompt_as_quoted_positional() {
        let cmd = ClaudeAdapter.build_invocation(
            "id",
            None,
            "",
            Some(&crate::pty::quote_arg("write a haiku")),
            None,
        );
        // The spaced prompt is quoted as a single positional; quoting is OS-aware.
        #[cfg(not(windows))]
        let expected = "claude --session-id 'id' 'write a haiku' || claude 'write a haiku'";
        #[cfg(windows)]
        let expected = "claude --session-id id \"write a haiku\" || claude \"write a haiku\"";
        assert_eq!(cmd, expected);
    }

    fn claude_projects_with(tag: &str, ids: &[&str]) -> std::path::PathBuf {
        let projects =
            std::env::temp_dir().join(format!("conduit_agent_claude_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&projects);
        let slug = projects.join("-repo");
        std::fs::create_dir_all(&slug).unwrap();
        for id in ids {
            std::fs::write(slug.join(format!("{id}.jsonl")), b"{}\n").unwrap();
        }
        projects
    }

    #[test]
    fn claude_resumes_the_conversation_it_moved_to_not_the_pinned_one() {
        // The session started as `pinned`, then a /clear moved it to `after-clear`. Both
        // transcripts exist; the captured one is where the user actually is.
        let projects = claude_projects_with("moved", &["pinned", "after-clear"]);
        let cmd = ClaudeAdapter.build_invocation(
            "pinned",
            Some(&projects),
            "",
            None,
            Some("after-clear"),
        );
        #[cfg(not(windows))]
        assert_eq!(cmd, "claude --resume 'after-clear' || claude");
        #[cfg(windows)]
        assert_eq!(cmd, "claude --resume after-clear || claude");
    }

    #[test]
    fn claude_falls_back_to_the_pinned_id_when_the_captured_transcript_is_gone() {
        // A captured id whose transcript was deleted must not be resumed (it would fail and
        // fall through to a fresh conversation) -- the pinned one is still there.
        let projects = claude_projects_with("gone", &["pinned"]);
        let cmd =
            ClaudeAdapter.build_invocation("pinned", Some(&projects), "", None, Some("deleted"));
        assert!(cmd.contains("--resume"), "got {cmd}");
        assert!(cmd.contains("pinned"), "got {cmd}");
        assert!(!cmd.contains("deleted"), "got {cmd}");

        // Neither exists: pin a fresh conversation to our own id, exactly as before.
        let empty = claude_projects_with("none", &[]);
        let cmd = ClaudeAdapter.build_invocation("pinned", Some(&empty), "", None, Some("x"));
        assert!(cmd.contains("--session-id"), "got {cmd}");
        assert!(!cmd.contains("--resume"), "got {cmd}");
    }

    #[test]
    fn claude_carries_flags_and_prompt_onto_a_captured_resume() {
        let projects = claude_projects_with("flags", &["after-clear"]);
        let cmd = ClaudeAdapter.build_invocation(
            "pinned",
            Some(&projects),
            " --worktree 'wt'",
            Some(&crate::pty::quote_arg("go")),
            Some("after-clear"),
        );
        #[cfg(not(windows))]
        assert_eq!(
            cmd,
            "claude --worktree 'wt' --resume 'after-clear' 'go' || claude --worktree 'wt' 'go'"
        );
        #[cfg(windows)]
        assert_eq!(
            cmd,
            "claude --worktree 'wt' --resume after-clear go || claude --worktree 'wt' go"
        );
    }

    #[test]
    fn claude_metadata() {
        assert_eq!(ClaudeAdapter.id(), AgentId::Claude);
        assert_eq!(ClaudeAdapter.binary(), "claude");
        assert!(ClaudeAdapter.supports_worktree());
        assert!(ClaudeAdapter.env_overrides().is_empty());
    }

    #[test]
    fn codex_profile_has_no_todos_and_uses_codex_path() {
        let p = ClaudeAdapter.hooks_profile().unwrap();
        assert_eq!(p.config_rel_path, ".claude/settings.local.json");
        let cp = CodexAdapter.hooks_profile().unwrap();
        assert_eq!(cp.config_rel_path, ".codex/hooks.json");
        assert!(!cp.structured_todos);
        assert!(
            cp.rows.iter().all(|r| r.verb != "todos"),
            "codex has no todos event"
        );
        let gp = GeminiAdapter.hooks_profile().unwrap();
        assert_eq!(gp.config_rel_path, ".gemini/settings.json");
        assert!(gp.structured_todos);
        assert!(gp
            .rows
            .iter()
            .any(|r| r.event == "AfterTool" && r.verb == "tooluse"));
    }

    #[test]
    fn gemini_spawns_fresh_and_has_no_worktree() {
        assert_eq!(GeminiAdapter.id(), AgentId::Gemini);
        assert_eq!(GeminiAdapter.binary(), "gemini");
        assert!(!GeminiAdapter.supports_worktree());
        assert_eq!(
            GeminiAdapter.build_invocation("sid", None, "", None, None),
            "gemini || gemini"
        );
        assert_eq!(adapter_for(AgentId::Gemini).id(), AgentId::Gemini);
    }

    #[test]
    fn gemini_phase_4g_blocked_manual_invocation_never_contains_skip_trust() {
        // Phase 4G is blocked (gemini not installed on this dev machine) -- build_invocation
        // is untouched. This is a forward-looking regression guard: whenever a future
        // change DOES implement the --skip-trust rewrite, a manual (no initial_prompt)
        // invocation must still never carry it (design doc §2.6's security-relevant
        // constraint -- --skip-trust must never apply outside a Conduit-provisioned
        // worktree).
        let cmd = GeminiAdapter.build_invocation("sid", None, "", None, None);
        assert!(!cmd.contains("--skip-trust"), "{cmd}");
    }

    #[test]
    fn opencode_metadata_and_plugin_profile() {
        assert_eq!(OpenCodeAdapter.id(), AgentId::OpenCode);
        assert_eq!(OpenCodeAdapter.binary(), "opencode");
        assert!(!OpenCodeAdapter.supports_worktree());
        assert_eq!(
            OpenCodeAdapter.build_invocation("sid", None, "", None, None),
            "opencode || opencode"
        );
        assert!(
            OpenCodeAdapter.hooks_profile().is_none(),
            "opencode uses a plugin, not a hooks profile"
        );
        let pp = OpenCodeAdapter
            .plugin_profile()
            .expect("opencode must supply a plugin profile");
        assert_eq!(pp.config_rel_path, ".opencode/plugin/conduit-status.js");
        assert_eq!(adapter_for(AgentId::OpenCode).id(), AgentId::OpenCode);
        assert!(all_adapters().iter().any(|a| a.id() == AgentId::OpenCode));
    }

    #[test]
    fn hook_agents_have_no_plugin_profile() {
        assert!(ClaudeAdapter.plugin_profile().is_none());
        assert!(CodexAdapter.plugin_profile().is_none());
        assert!(GeminiAdapter.plugin_profile().is_none());
    }

    #[test]
    fn agent_id_string_values_round_trip_for_fleet_spawn() {
        // fleet_spawn's `agent` argument (fleet_mcp.rs) is resolved via
        // `serde_json::from_value::<AgentId>(json!(agent_str))` -- this is the exact
        // mechanism that turns e.g. "antigravity" into `AgentId::Antigravity` (Phase 4:
        // "no code change needed [beyond the generic parsing Phase 2 already added], just
        // a test proving it").
        for (s, expected) in [
            ("claude", AgentId::Claude),
            ("codex", AgentId::Codex),
            ("gemini", AgentId::Gemini),
            ("opencode", AgentId::OpenCode),
            ("antigravity", AgentId::Antigravity),
        ] {
            let parsed: AgentId = serde_json::from_value(serde_json::json!(s)).unwrap();
            assert_eq!(parsed, expected, "agent string {s:?}");
        }
    }

    #[test]
    fn adapters_report_install_commands() {
        assert_eq!(
            ClaudeAdapter.install_command().as_deref(),
            Some(if cfg!(windows) {
                "npm install -g @anthropic-ai/claude-code"
            } else {
                "curl -fsSL https://claude.ai/install.sh | bash"
            })
        );
        assert_eq!(
            CodexAdapter.install_command().as_deref(),
            Some("npm install -g @openai/codex")
        );
        assert_eq!(
            GeminiAdapter.install_command().as_deref(),
            Some("npm install -g @google/gemini-cli")
        );
        assert_eq!(
            OpenCodeAdapter.install_command().as_deref(),
            Some("npm install -g opencode-ai@latest")
        );
        // Antigravity uses the vendor script (OS-specific); assert it offers one and flows
        // through detect into AgentInfo.
        assert!(AntigravityAdapter.install_command().is_some());
        let info = AgentInfo::from_probe(
            AgentId::OpenCode,
            "opencode",
            "OpenCode",
            "",
            OpenCodeAdapter.install_command(),
        );
        assert_eq!(
            info.install_command.as_deref(),
            Some("npm install -g opencode-ai@latest")
        );
    }

    #[test]
    fn a_live_model_switch_uses_each_agents_own_slash_command() {
        // Driving the agent's OWN command is what preserves the conversation; a restart
        // would apply the same model and throw the context away.
        assert_eq!(
            ClaudeAdapter
                .model_switch_command("opus", None, None)
                .as_deref(),
            Some("/model opus")
        );
        assert_eq!(
            CommandCodeAdapter
                .model_switch_command("claude-opus-5", None, None)
                .as_deref(),
            Some("/model claude-opus-5")
        );
    }

    #[test]
    fn hermes_switches_model_provider_and_effort_in_one_command() {
        assert_eq!(
            HermesAdapter
                .model_switch_command("x-ai/grok-4", Some("openrouter"), Some("high"))
                .as_deref(),
            Some("/model x-ai/grok-4 --provider openrouter --reasoning high")
        );
        // Absent parts are omitted, not sent empty -- `--provider ` with no value is a
        // parse error, not a no-op.
        assert_eq!(
            HermesAdapter
                .model_switch_command("qwen3:30b", None, None)
                .as_deref(),
            Some("/model qwen3:30b")
        );
        assert_eq!(
            HermesAdapter
                .model_switch_command("m", Some("  "), Some(""))
                .as_deref(),
            Some("/model m")
        );
    }

    #[test]
    fn claude_never_smuggles_a_provider_or_effort_into_its_slash_command() {
        // Claude has no provider concept and its effort is a LAUNCH flag. Appending either
        // would hand its slash parser flags it rejects, and a rejected slash command is
        // pasted into the composer as literal text -- which reads as "nothing happened".
        assert_eq!(
            ClaudeAdapter
                .model_switch_command("sonnet", Some("openrouter"), Some("high"))
                .as_deref(),
            Some("/model sonnet")
        );
    }

    #[test]
    fn an_agent_with_only_an_interactive_picker_reports_none() {
        // OpenCode's `/models` opens a picker and takes no argument, so the caller must
        // restart rather than paste a command that would sit in the composer as text.
        assert!(OpenCodeAdapter
            .model_switch_command("x", None, None)
            .is_none());
        assert!(AntigravityAdapter
            .model_switch_command("x", None, None)
            .is_none());
        assert!(CodexAdapter.model_switch_command("x", None, None).is_none());
        assert!(GeminiAdapter
            .model_switch_command("x", None, None)
            .is_none());
    }

    #[test]
    fn the_effort_flag_is_each_clis_own_spelling() {
        // An unknown flag does not degrade: argparse exits non-zero and the whole session
        // falls through to its bare `||` fallback with the effort silently lost.
        assert_eq!(HermesAdapter.effort_flag(), "--reasoning");
        assert_eq!(ClaudeAdapter.effort_flag(), "--effort");
        assert_eq!(CommandCodeAdapter.effort_flag(), "--effort");
    }

    #[test]
    fn hermes_pins_its_own_resume_title_and_never_captures_an_id() {
        // `-c <title> --create-if-missing` makes the first spawn and every later one the
        // same command, so there is nothing to capture. The resume_token argument is
        // deliberately ignored.
        let fresh = HermesAdapter.build_invocation("sess-1", None, "", None, None);
        let resumed =
            HermesAdapter.build_invocation("sess-1", None, "", None, Some("some-other-id"));
        assert_eq!(fresh, resumed, "a captured id must not change the command");
        // Quoted the platform's way: bare under cmd.exe, single-quoted under sh.
        assert!(
            fresh.contains(&format!("-c {}", crate::pty::quote_arg("sess-1"))),
            "{fresh}"
        );
        assert!(fresh.contains("--create-if-missing"), "{fresh}");
        // The house guarantee: a rejected flag still opens a usable terminal.
        assert!(fresh.ends_with("|| hermes chat"), "{fresh}");
    }

    #[test]
    fn hermes_seeds_a_prompt_interactively_not_as_a_one_shot() {
        // `-z/--oneshot` would answer and exit, which kills a fleet worker's terminal.
        let cmd = HermesAdapter.build_invocation("s", None, "", Some("do the thing"), None);
        assert!(cmd.contains("-q "), "{cmd}");
        assert!(!cmd.contains("--oneshot") && !cmd.contains(" -z "), "{cmd}");
    }

    #[test]
    fn hermes_carries_model_flags_through() {
        let cmd = HermesAdapter.build_invocation("s", None, " --model x-ai/grok-4", None, None);
        assert!(cmd.contains("--model x-ai/grok-4"), "{cmd}");
    }

    #[test]
    fn hermes_manages_its_own_worktrees_so_conduit_does_not() {
        // Two worktree managers over one directory is a decision not yet made -- same call
        // as Command Code.
        assert!(!HermesAdapter.supports_worktree());
        assert!(HermesAdapter.supports_model_flags());
    }

    #[test]
    fn hermes_account_redirects_only_its_own_home() {
        // Unlike Claude/agy/Command Code this must NOT touch HOME/USERPROFILE: Hermes
        // documents HERMES_HOME, so the blast radius stays one variable.
        let dir = std::env::temp_dir().join(format!("conduit_hermes_acct_{}", std::process::id()));
        let hermes_home = dir.join(".hermes");
        std::fs::create_dir_all(&hermes_home).unwrap();
        let env = HermesAdapter.account_env(dir.to_str().unwrap());
        assert_eq!(env.len(), 1, "exactly one variable: {env:?}");
        assert_eq!(env[0].0, "HERMES_HOME");
        assert!(env[0].1.ends_with(".hermes"), "{:?}", env[0].1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_hermes_account_with_no_hermes_home_inherits_the_ambient_one() {
        // Better to inherit than to point the session at a directory that does not exist.
        let dir = std::env::temp_dir().join(format!("conduit_hermes_bare_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(HermesAdapter.account_env(dir.to_str().unwrap()).is_empty());
        assert!(HermesAdapter.account_env("/definitely/not/here").is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hermes_tiers_stay_unpinned_because_a_model_id_needs_its_endpoint() {
        // `qwen3:30b` on a local Ollama and `anthropic/claude-sonnet-5` on OpenRouter are
        // both valid for the same install. Pinning one here would route a local-only
        // session at a cloud model the moment a tier was set.
        for tier in ["cheap", "standard", "hard"] {
            assert_eq!(model_for_tier(AgentId::Hermes, tier), None, "{tier}");
        }
    }

    fn oc_settings() -> crate::store::OpenCodeSettings {
        crate::store::OpenCodeSettings {
            enabled: true,
            preset: "ollama".into(),
            base_url: "http://localhost:11434/v1".into(),
            model: "qwen3:30b-a3b".into(),
            context_limit: Some(262144),
            output_limit: None,
            pin_local: false,
        }
    }

    #[test]
    fn opencode_config_local_no_key_no_pin() {
        let cfg = build_opencode_config(&oc_settings(), None, false).unwrap();
        assert!(cfg.api_key.is_none());
        let v: serde_json::Value = serde_json::from_str(&cfg.config_json).unwrap();
        let provider = &v["provider"]["conduit"];
        assert_eq!(provider["npm"], "@ai-sdk/openai-compatible");
        assert_eq!(provider["name"], "Ollama via Conduit");
        assert_eq!(provider["options"]["baseURL"], "http://localhost:11434/v1");
        assert!(
            provider["options"].get("apiKey").is_none(),
            "no key configured -> no apiKey entry at all"
        );
        assert_eq!(
            provider["models"]["qwen3:30b-a3b"]["limit"]["context"],
            262144
        );
        // OpenCode requires both limit keys; unset output falls back to 8192.
        assert_eq!(provider["models"]["qwen3:30b-a3b"]["limit"]["output"], 8192);
        assert_eq!(v["model"], "conduit/qwen3:30b-a3b");
        assert_eq!(v["small_model"], "conduit/qwen3:30b-a3b");
        assert!(
            v.get("enabled_providers").is_none(),
            "no pin -> other providers stay usable"
        );
    }

    #[test]
    fn opencode_config_remote_key_and_pin() {
        let mut s = oc_settings();
        s.preset = "openwebui".into();
        s.base_url = " http://gpu-box:3000/api ".into(); // whitespace is trimmed
        s.context_limit = None;
        s.output_limit = Some(8192);
        let cfg = build_opencode_config(&s, Some("secret-key"), true).unwrap();
        // The raw key rides ONLY in api_key (-> child env); the JSON carries a placeholder.
        assert_eq!(cfg.api_key.as_deref(), Some("secret-key"));
        assert!(!cfg.config_json.contains("secret-key"));
        let v: serde_json::Value = serde_json::from_str(&cfg.config_json).unwrap();
        assert_eq!(
            v["provider"]["conduit"]["options"]["apiKey"],
            "{env:CONDUIT_OC_APIKEY}"
        );
        assert_eq!(
            v["provider"]["conduit"]["options"]["baseURL"],
            "http://gpu-box:3000/api"
        );
        assert_eq!(v["provider"]["conduit"]["name"], "OpenWebUI via Conduit");
        // Output without a known context would force an invented context value into
        // OpenCode's schema (both keys required), so no limit is emitted at all.
        assert!(v["provider"]["conduit"]["models"]["qwen3:30b-a3b"]
            .get("limit")
            .is_none());
        assert_eq!(v["enabled_providers"], serde_json::json!(["conduit"]));
    }

    #[test]
    fn opencode_config_none_when_disabled_or_incomplete() {
        let mut s = oc_settings();
        s.enabled = false;
        assert!(build_opencode_config(&s, None, false).is_none());
        let mut s = oc_settings();
        s.model = "  ".into();
        assert!(build_opencode_config(&s, None, false).is_none());
        let mut s = oc_settings();
        s.base_url = String::new();
        assert!(build_opencode_config(&s, None, false).is_none());
    }

    #[test]
    fn opencode_appends_initial_prompt_via_prompt_flag() {
        let cmd = OpenCodeAdapter.build_invocation(
            "sid",
            None,
            "",
            Some(&crate::pty::quote_arg("do X")),
            None,
        );
        #[cfg(not(windows))]
        let expected = "opencode --prompt 'do X' || opencode --prompt 'do X'";
        #[cfg(windows)]
        let expected = "opencode --prompt \"do X\" || opencode --prompt \"do X\"";
        assert_eq!(cmd, expected);
    }

    fn stdio_server(name: &str) -> McpServer {
        McpServer {
            name: name.to_string(),
            transport: "stdio".into(),
            command: "npx".into(),
            args: vec!["-y".into(), "some-server".into()],
            url: String::new(),
            env: vec![("TOKEN".into(), "abc".into())],
        }
    }

    #[test]
    fn session_mcp_config_emits_stdio_server_with_args_and_env() {
        let json = session_mcp_config_json(&[stdio_server("ctx7")], None);
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        let s = &v["mcpServers"]["ctx7"];
        assert_eq!(s["command"], "npx");
        assert_eq!(s["args"][1], "some-server");
        assert_eq!(s["env"]["TOKEN"], "abc");
    }

    #[test]
    fn session_mcp_config_emits_http_server_as_typed_url() {
        let http = McpServer {
            name: "remote".into(),
            transport: "http".into(),
            command: String::new(),
            args: vec![],
            url: "https://example.test/mcp".into(),
            env: vec![],
        };
        let json = session_mcp_config_json(&[http], None);
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["mcpServers"]["remote"]["type"], "http");
        assert_eq!(v["mcpServers"]["remote"]["url"], "https://example.test/mcp");
    }

    #[test]
    fn session_mcp_config_empty_allowlist_is_valid_and_has_no_servers() {
        let json = session_mcp_config_json(&[], None);
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert!(v["mcpServers"].as_object().unwrap().is_empty());
    }

    /// The real shape of continuity's `.mcp.json`, trimmed to what matters here.
    const PLUGIN_MANIFEST: &str = r#"{
      "mcpServers": {
        "continuity": {
          "command": "node",
          "args": ["${CLAUDE_PLUGIN_ROOT}/mcp/launch.mjs"],
          "env": {
            "NODE_NO_WARNINGS": "1",
            "CONTINUITY_API_URL": "${user_config.apiUrl}"
          }
        }
      }
    }"#;

    #[test]
    fn add_mcp_block_keeps_what_was_there() {
        let block = r#"{"mcpServers":{"conduit-machines":{"type":"http","url":"http://x/mcp"}}}"#;
        let alone: serde_json::Value = serde_json::from_str(&add_mcp_block(None, block)).unwrap();
        assert_eq!(alone["mcpServers"].as_object().unwrap().len(), 1);
        let fleet = crate::fleet::mcp_config_json(8475, "s1");
        let both: serde_json::Value =
            serde_json::from_str(&add_mcp_block(Some(&fleet), block)).unwrap();
        assert!(both["mcpServers"]["conduit-fleet"]["url"].is_string());
        assert_eq!(
            both["mcpServers"]["conduit-machines"]["url"],
            "http://x/mcp"
        );
        let broken: serde_json::Value =
            serde_json::from_str(&add_mcp_block(Some("{nope"), block)).unwrap();
        assert_eq!(broken["mcpServers"].as_object().unwrap().len(), 1);
    }

    #[test]
    fn plugin_mcp_servers_resolves_the_plugin_root() {
        let got = plugin_mcp_servers("/opt/continuity-plugin", PLUGIN_MANIFEST);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].name, "continuity");
        assert_eq!(got[0].transport, "stdio");
        assert_eq!(got[0].command, "node");
        assert_eq!(got[0].args, vec!["/opt/continuity-plugin/mcp/launch.mjs"]);
    }

    #[test]
    fn plugin_mcp_servers_drops_env_we_cannot_supply() {
        // Conduit never sets plugin user config, so `${user_config.apiUrl}` would arrive as
        // a literal placeholder. Continuity treats it as optional and falls back to local
        // mode, so omitting it is right; passing the placeholder through is not.
        let got = plugin_mcp_servers("/opt/continuity-plugin", PLUGIN_MANIFEST);
        let env: std::collections::HashMap<_, _> = got[0].env.iter().cloned().collect();
        assert_eq!(env.get("NODE_NO_WARNINGS").map(String::as_str), Some("1"));
        assert!(
            !env.contains_key("CONTINUITY_API_URL"),
            "unresolved placeholder must be dropped, not passed through: {env:?}"
        );
    }

    #[test]
    fn plugin_mcp_servers_is_empty_for_a_plugin_that_declares_none() {
        assert!(plugin_mcp_servers("/opt/p", "{}").is_empty());
        assert!(plugin_mcp_servers("/opt/p", "not json").is_empty());
    }

    #[test]
    fn an_allowlisted_session_still_gets_the_plugin_server() {
        // The regression this guards: `--strict-mcp-config` suppresses plugin MCP, so
        // continuity has to ride in the generated config or a session that merely trimmed
        // its MCP list loses its coordination tools silently.
        let mut servers = vec![stdio_server("ctx7")];
        servers.extend(plugin_mcp_servers(
            "/opt/continuity-plugin",
            PLUGIN_MANIFEST,
        ));
        let json = session_mcp_config_json(&servers, None);
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert!(v["mcpServers"]["ctx7"].is_object());
        assert_eq!(
            v["mcpServers"]["continuity"]["args"][0],
            "/opt/continuity-plugin/mcp/launch.mjs"
        );
    }

    #[test]
    fn session_mcp_config_merges_the_fleet_block() {
        // A Conductor with an allowlist must keep its fleet tools: strict mode would
        // otherwise drop the very server that makes it a Conductor.
        let fleet = crate::fleet::mcp_config_json(1234, "cond-1");
        let json = session_mcp_config_json(&[stdio_server("ctx7")], Some(&fleet));
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert!(v["mcpServers"]["ctx7"].is_object());
        assert!(v["mcpServers"]["conduit-fleet"]["url"]
            .as_str()
            .unwrap()
            .contains("conductor=cond-1"));
    }

    #[test]
    fn fleet_and_docs_servers_both_survive_in_opencode_config() {
        let docs = "http://127.0.0.1:8444/mcp?session=s1&key=k";
        for order in [true, false] {
            let cfg = if order {
                inject_docs(Some(inject_fleet_mcp(None, 8475, "s1")), docs, None)
            } else {
                inject_fleet_mcp(Some(inject_docs(None, docs, None)), 8475, "s1")
            };
            let v: serde_json::Value = serde_json::from_str(&cfg.config_json).unwrap();
            assert!(v["mcp"]["fleet"]["url"].is_string(), "{v}");
            assert_eq!(v["mcp"]["conduit-docs"]["url"], docs, "{v}");
            assert_eq!(v["mcp"]["conduit-docs"]["type"], "remote");
        }
    }

    #[test]
    fn opencode_instructions_name_the_brief_file() {
        let base = OpenCodeSpawnConfig {
            config_json: r#"{"instructions":["AGENTS.local.md"]}"#.into(),
            api_key: Some("k".into()),
        };
        let cfg = inject_docs(
            Some(base),
            "http://x/mcp?session=s1&key=k",
            Some("/d/brief-s1.md"),
        );
        let v: serde_json::Value = serde_json::from_str(&cfg.config_json).unwrap();
        assert_eq!(
            v["instructions"],
            serde_json::json!(["AGENTS.local.md", "/d/brief-s1.md"])
        );
        assert_eq!(cfg.api_key.as_deref(), Some("k"));
    }

    #[test]
    fn inject_fleet_mcp_adds_mcp_key_without_disturbing_provider_config() {
        let base = build_opencode_config(&oc_settings(), None, false);
        let merged = inject_fleet_mcp(base, 8480, "cond-1");
        let v: serde_json::Value = serde_json::from_str(&merged.config_json).unwrap();
        assert_eq!(v["provider"]["conduit"]["npm"], "@ai-sdk/openai-compatible");
        assert_eq!(
            v["mcp"]["fleet"]["url"],
            crate::fleet::mcp_url(8480, "cond-1")
        );
        assert_eq!(v["mcp"]["fleet"]["type"], "remote");
        assert_eq!(v["mcp"]["fleet"]["enabled"], true);
    }

    #[test]
    fn inject_fleet_mcp_works_with_no_base_config() {
        // Local-model routing off (or agent != OpenCode's local path) -- fleet MCP must
        // still wire cleanly on top of nothing.
        let merged = inject_fleet_mcp(None, 8480, "cond-2");
        assert!(merged.api_key.is_none());
        let v: serde_json::Value = serde_json::from_str(&merged.config_json).unwrap();
        assert_eq!(
            v["mcp"]["fleet"]["url"],
            crate::fleet::mcp_url(8480, "cond-2")
        );
        assert!(
            v.get("provider").is_none(),
            "no provider config was ever given"
        );
    }

    #[test]
    fn inject_fleet_mcp_preserves_the_api_key() {
        let base = build_opencode_config(&oc_settings(), Some("secret-key"), true);
        let merged = inject_fleet_mcp(base, 8480, "cond-3");
        assert_eq!(merged.api_key.as_deref(), Some("secret-key"));
    }

    #[test]
    fn model_tier_cheap_maps_to_haiku() {
        assert_eq!(
            model_for_tier(AgentId::Claude, "cheap"),
            Some("claude-haiku-4-5-20251001")
        );
    }

    #[test]
    fn model_tier_hard_maps_to_opus() {
        assert_eq!(
            model_for_tier(AgentId::Claude, "hard"),
            Some("claude-opus-4-8")
        );
    }

    #[test]
    fn model_tier_bulk_opencode_has_no_fixed_id_by_design() {
        // "cheap" for OpenCode means "route to the local/Zen-free model already
        // configured" -- a different mechanism, not a fixed model id.
        assert_eq!(model_for_tier(AgentId::OpenCode, "cheap"), None);
        assert_eq!(
            model_for_tier(AgentId::OpenCode, "standard"),
            Some("anthropic/claude-sonnet-5")
        );
    }

    #[test]
    fn model_tier_maps_every_pinned_adapter_column() {
        assert_eq!(model_for_tier(AgentId::Codex, "cheap"), Some("gpt-6-luna"));
        assert_eq!(
            model_for_tier(AgentId::Codex, "standard"),
            Some("gpt-6-sol")
        );
        assert_eq!(model_for_tier(AgentId::Codex, "hard"), Some("gpt-6-astra"));
        assert_eq!(
            model_for_tier(AgentId::Gemini, "cheap"),
            Some("gemini-3-flash")
        );
        assert_eq!(
            model_for_tier(AgentId::Gemini, "hard"),
            Some("gemini-3.1-pro")
        );
        assert_eq!(
            model_for_tier(AgentId::Antigravity, "cheap"),
            Some("gemini-3-flash")
        );
    }

    #[test]
    fn model_tier_unrecognized_tier_or_agent_is_none() {
        assert_eq!(model_for_tier(AgentId::Claude, "ultra"), None);
    }

    #[test]
    fn effort_xhigh_clamped_to_high_on_non_hard_tier() {
        assert_eq!(
            clamp_effort(AgentId::Claude, "xhigh", Some("standard")),
            "high"
        );
        assert_eq!(clamp_effort(AgentId::Claude, "xhigh", None), "high");
    }

    #[test]
    fn effort_xhigh_passes_through_on_hard_tier() {
        assert_eq!(
            clamp_effort(AgentId::Claude, "xhigh", Some("hard")),
            "xhigh"
        );
        for tier in [None, Some("cheap"), Some("standard"), Some("hard")] {
            for effort in ["low", "medium", "high", "xhigh", "max"] {
                assert_eq!(clamp_effort(AgentId::Codex, effort, tier), effort);
            }
        }
    }

    #[test]
    fn effort_non_xhigh_values_are_never_clamped() {
        for e in ["low", "medium", "high", "max"] {
            assert_eq!(clamp_effort(AgentId::Claude, e, Some("cheap")), e);
        }
    }

    #[test]
    fn conduit_code_resumes_by_the_id_it_reported_and_falls_back_bare() {
        let a = ConduitCodeAdapter;
        assert_eq!(a.binary(), "conduit-code");
        assert_eq!(
            a.install_command().as_deref(),
            Some("npm install -g @conduitcode/cli")
        );
        assert_eq!(
            a.build_invocation("s", None, "", None, None),
            "conduit-code"
        );
        let id = crate::pty::quote_arg("abc-1");
        assert_eq!(
            a.build_invocation("s", None, " --model x", None, Some("abc-1")),
            format!("conduit-code --model x --resume {id} || conduit-code --model x")
        );
    }

    #[test]
    fn conduit_code_never_puts_a_prompt_or_trust_on_the_command_line() {
        let cmd = ConduitCodeAdapter.build_invocation("s", None, "", Some("'do it'"), Some("id"));
        assert!(!cmd.contains("do it") && !cmd.contains("--trust"), "{cmd}");
        let fresh = ConduitCodeAdapter.build_invocation("s", None, "", Some("'do it'"), None);
        assert_eq!(fresh, "conduit-code");
    }

    #[test]
    fn conduit_code_flags_and_seams() {
        let a = ConduitCodeAdapter;
        // `supports_worktree` means "has its own `--worktree` flag" (pty.rs appends it), and
        // this CLI's strict parser has none. Conduit-driven worktrees still apply to it.
        assert!(!a.supports_worktree() && a.supports_model_flags());
        assert_eq!((a.model_flag(), a.effort_flag()), ("--model", "--effort"));
        assert_eq!(
            a.model_switch_command("m", None, None).as_deref(),
            Some("/model m")
        );
        // Conduit writes no file for this agent: the CLI reports itself from the env.
        assert!(a.hooks_profile().is_none() && a.plugin_profile().is_none());
        assert!(a.project_mcp_config_rel_path().is_none());
        use crate::store::PersistedEnum;
        assert_eq!(
            AgentId::from_wire("conduitcode"),
            Some(AgentId::ConduitCode)
        );
        assert_eq!(
            serde_json::to_string(&AgentId::ConduitCode).unwrap(),
            r#""conduitcode""#
        );
    }

    #[test]
    fn capability_cards_are_tier_labeled_and_complete() {
        let cards = capability_cards();
        // Derived from the registry, not a literal: a hardcoded count only ever fails the
        // person ADDING an agent, who then bumps it -- which is precisely the moment the
        // check should be asking whether the new agent got a card at all.
        assert_eq!(cards.len(), all_adapters().len());
        let expected_tiers = [
            (AgentId::Claude, 1),
            (AgentId::OpenCode, 1),
            (AgentId::Codex, 2),
            (AgentId::Gemini, 2),
            (AgentId::CommandCode, 1),
            (AgentId::Antigravity, 3),
            (AgentId::Hermes, 2),
            (AgentId::ConduitCode, 2),
        ];
        assert_eq!(
            expected_tiers.len(),
            all_adapters().len(),
            "every registered adapter needs a tier expectation here"
        );
        for (agent, tier) in expected_tiers {
            let card = capability_card(agent);
            assert_eq!(card["tier"], tier, "agent={agent:?}");
            assert!(card["whenToUse"].is_string(), "agent={agent:?}");
            assert!(card["whenNotToUse"].is_string(), "agent={agent:?}");
            assert!(card["structuredResult"].is_boolean(), "agent={agent:?}");
            assert!(card["mailbox"].is_boolean(), "agent={agent:?}");
        }
    }

    #[test]
    fn capability_cards_state_tier_2_3_asymmetry_explicitly() {
        // Invariant 9: a Tier-2/3 adapter's absence of mailbox/structured-result must be
        // STATED, never silently implied to work like Tier 1.
        assert_eq!(capability_card(AgentId::Codex)["mailbox"], false);
        assert_eq!(capability_card(AgentId::Gemini)["mailbox"], false);
        assert_eq!(capability_card(AgentId::Antigravity)["mailbox"], false);
        assert_eq!(
            capability_card(AgentId::Antigravity)["structuredResult"],
            false
        );
        // Gemini shipped BLOCKED (Phase 4G, no result HookRow, build_invocation
        // unchanged) -- its card must not claim a structured-result path that does
        // not exist yet (an audit caught this mismatch; regression guard).
        assert_eq!(capability_card(AgentId::Gemini)["structuredResult"], false);
        // Tier 1 adapters get both.
        assert_eq!(capability_card(AgentId::Claude)["mailbox"], true);
        assert_eq!(capability_card(AgentId::OpenCode)["mailbox"], true);
    }

    /// The other half of invariant 9: a card claiming Tier 1 must be backed by a real
    /// channel. Command Code has no `--mcp-config` flag, so the ONLY thing that earns it
    /// `structuredResult`/`mailbox` is the working-directory MCP file -- tie the claim to
    /// the seam, so removing the seam fails here rather than shipping a lie to the router.
    #[test]
    fn command_code_tier_1_claim_is_backed_by_a_real_mcp_channel() {
        let card = capability_card(AgentId::CommandCode);
        assert_eq!(card["structuredResult"], true);
        assert_eq!(card["mailbox"], true);
        assert_eq!(
            CommandCodeAdapter.project_mcp_config_rel_path(),
            Some(".mcp.json"),
            "the file Command Code reads MCP servers from, relative to its cwd"
        );
        // Every OTHER adapter must stay None: Claude has a real flag, and inventing a
        // path for an agent that does not read one would write a dead file into a worktree.
        for a in all_adapters() {
            if a.id() != AgentId::CommandCode {
                assert_eq!(a.project_mcp_config_rel_path(), None, "agent={:?}", a.id());
            }
        }
    }

    /// Command Code is the one agent whose tiers cross VENDORS, so a wrong id here is not
    /// a smaller model, it is a failed launch. Every id is checked against the real
    /// `cmdc --list-models` catalogue.
    #[test]
    fn model_tier_command_code_spans_vendors_and_defaults_cheap_to_open_source() {
        assert_eq!(
            model_for_tier(AgentId::CommandCode, "cheap"),
            Some("deepseek/deepseek-v4-flash"),
            "mechanical work must not spend a frontier budget"
        );
        assert_eq!(
            model_for_tier(AgentId::CommandCode, "standard"),
            Some("claude-sonnet-5")
        );
        assert_eq!(
            model_for_tier(AgentId::CommandCode, "hard"),
            Some("claude-opus-5")
        );
        // The tiers must agree with the routing table -- one opinion per agent, not two.
        let routes = crate::routing::default_routes();
        for (task, tier) in [
            (crate::routing::TaskKind::Planning, "hard"),
            (crate::routing::TaskKind::Implementation, "standard"),
            (crate::routing::TaskKind::Bulk, "cheap"),
        ] {
            let pinned = routes.by_task[&task]
                .iter()
                .find(|t| t.agent == AgentId::CommandCode)
                .and_then(|t| t.model.as_deref());
            assert_eq!(
                pinned,
                model_for_tier(AgentId::CommandCode, tier),
                "routing and model_for_tier disagree for {task:?}"
            );
        }
    }

    #[test]
    fn mcp_command_builders_per_agent() {
        let s = crate::agent::McpServer {
            name: "context7".into(),
            transport: "stdio".into(),
            command: "npx".into(),
            args: vec!["-y".into(), "@upstash/context7-mcp".into()],
            url: String::new(),
            env: vec![("API_KEY".into(), "x".into())],
        };
        // Claude: user scope, env via -e, stdio after `--`
        assert_eq!(
            ClaudeAdapter.mcp_add_command(&s).unwrap(),
            "claude mcp add -s user -e API_KEY=x context7 -- npx -y @upstash/context7-mcp"
        );
        assert_eq!(
            ClaudeAdapter.mcp_remove_command("context7").unwrap(),
            "claude mcp remove -s user context7"
        );
        // Codex: home scope (no -s), env via --env
        assert_eq!(
            CodexAdapter.mcp_add_command(&s).unwrap(),
            "codex mcp add --env API_KEY=x context7 -- npx -y @upstash/context7-mcp"
        );
        // Gemini: user scope, env via -e
        assert!(GeminiAdapter
            .mcp_add_command(&s)
            .unwrap()
            .starts_with("gemini mcp add -s user"));
    }
}

#[cfg(test)]
mod fallback_path_tests {
    use super::*;

    #[test]
    fn fallback_dirs_keep_only_existing_folders_in_a_fixed_order() {
        let home = Path::new("/home/u");
        let nvm = vec![
            PathBuf::from("/home/u/.nvm/versions/node/v18.0.0/bin"),
            PathBuf::from("/home/u/.nvm/versions/node/v22.1.0/bin"),
        ];
        let present = [
            "/home/u/.local/bin",
            "/home/u/.bun/bin",
            "/home/u/.nvm/versions/node/v18.0.0/bin",
            "/home/u/.nvm/versions/node/v22.1.0/bin",
            "/snap/bin",
        ];
        let got = fallback_bin_dirs(home, &nvm, |p| present.iter().any(|x| Path::new(x) == p));
        let want: Vec<PathBuf> = [
            "/home/u/.local/bin",
            "/home/u/.bun/bin",
            "/home/u/.nvm/versions/node/v22.1.0/bin",
            "/home/u/.nvm/versions/node/v18.0.0/bin",
            "/snap/bin",
        ]
        .iter()
        .map(PathBuf::from)
        .collect();
        assert_eq!(got, want);
    }

    #[test]
    fn path_export_appends_quoted_dirs_and_is_empty_without_any() {
        assert_eq!(path_export(&[]), "");
        assert_eq!(
            path_export(&[
                PathBuf::from("/home/a b/.local/bin"),
                PathBuf::from("/snap/bin")
            ]),
            "export PATH=\"$PATH\":'/home/a b/.local/bin':'/snap/bin'; "
        );
    }

    #[test]
    fn job_control_noise_is_dropped_and_real_errors_kept() {
        let out = "bash: cannot set terminal process group (4613): Inappropriate ioctl for device\nbash: no job control in this shell\nCommand 'npm' not found";
        assert_eq!(strip_job_control_noise(out), "Command 'npm' not found");
    }
}
