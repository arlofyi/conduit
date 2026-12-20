/**
 * Which agents a session's memory reaches (memory stage 3). Mirrors where Rust delivers the
 * docs server at spawn: Claude (`--mcp-config`), Codex (`-c` overrides), OpenCode
 * (`OPENCODE_CONFIG_CONTENT`), Hermes (its managed overlay; not yet seen working in a real
 * run) and Command Code (a Conduit-made worktree's `.mcp.json`). The rest have no measured
 * way in yet. Pure.
 */
import { AGENTS, type AgentId } from "./agents";

export const MEMORY_TOOLS_BY_AGENT: Record<AgentId, boolean> = {
  claude: true,
  codex: true,
  opencode: true,
  hermes: true,
  commandcode: true,
  antigravity: false,
  gemini: false,
  conduitcode: false,
};

/**
 * The owner's ruling of 2026-12-20: memory and privacy are measured with Claude's own program;
 * for every other agent they rest on stand-in tests.
 */
export const EXPERIMENTAL =
  "Memory and privacy for every agent other than Claude Code are experimental: tested with stand-ins, not yet with each agent's own program.";

/** One sentence for Settings: which agents get memory tools, and which not yet. */
export function memoryReachSentence(): string {
  const label = (id: AgentId) => AGENTS.find((a) => a.id === id)?.label ?? id;
  const ids = Object.keys(MEMORY_TOOLS_BY_AGENT) as AgentId[];
  const yes = ids.filter((id) => MEMORY_TOOLS_BY_AGENT[id]).map(label);
  const no = ids.filter((id) => !MEMORY_TOOLS_BY_AGENT[id]).map(label);
  return `Sessions read and record memory in ${yes.join(", ")} (Command Code in its own worktree). Not yet: ${no.join(", ")}. ${EXPERIMENTAL}`;
}
