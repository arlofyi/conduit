import { describe, expect, it } from "vitest";
import { AGENTS } from "./agents";
import { MEMORY_TOOLS_BY_AGENT, memoryReachSentence } from "./memoryAgents";

describe("which agents reach memory", () => {
  it("lists only agents that exist, each once", () => {
    const ids = AGENTS.map((a) => a.id);
    for (const id of Object.keys(MEMORY_TOOLS_BY_AGENT)) expect(ids).toContain(id);
    expect(Object.keys(MEMORY_TOOLS_BY_AGENT).sort()).toEqual([...ids].sort());
  });

  it("names the unmeasured agents as not yet", () => {
    for (const id of ["antigravity", "gemini", "conduitcode"] as const) {
      expect(MEMORY_TOOLS_BY_AGENT[id]).toBe(false);
    }
    for (const id of ["claude", "codex", "opencode", "hermes", "commandcode"] as const) {
      expect(MEMORY_TOOLS_BY_AGENT[id]).toBe(true);
    }
    const s = memoryReachSentence();
    expect(s).toContain("Claude Code");
    expect(s).toContain("Not yet:");
    expect(s).toContain("Gemini CLI");
  });

  it("says memory and privacy beyond Claude are experimental", () => {
    const s = memoryReachSentence();
    expect(s).toContain(
      "Memory and privacy for every agent other than Claude Code are experimental: tested with stand-ins, not yet with each agent's own program.",
    );
  });
});
