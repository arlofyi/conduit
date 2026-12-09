import { describe, expect, it } from "vitest";
import { AGENTS, agentForNewSession, agentMeta } from "./agents";

describe("AGENTS", () => {
  it("lists Conduit Code with the flags its CLI really takes", () => {
    const a = agentMeta("conduitcode");
    expect(a).toMatchObject({
      id: "conduitcode",
      label: "Conduit Code",
      supportsWorktree: false,
      supportsMcp: false,
      supportsModelFlags: true,
    });
    expect(a.effortLevels).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(a.supportsEndpoint).toBeFalsy();
  });

  it("gives every agent its own id", () => {
    const ids = AGENTS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("agentForNewSession", () => {
  const scan = (found: string[]) =>
    AGENTS.map((a) => ({ id: a.id, found: found.includes(a.id) }));

  it("takes the stored default when it is installed", () => {
    expect(agentForNewSession("codex", scan(["claude", "codex"]))).toBe("codex");
  });

  it("takes the stored default while the scan has not answered", () => {
    expect(agentForNewSession("codex", null)).toBe("codex");
  });

  it("falls to the first installed agent when the default is missing", () => {
    expect(agentForNewSession("codex", scan(["claude"]))).toBe("claude");
  });

  it("keeps the stored default when nothing is installed", () => {
    expect(agentForNewSession("codex", scan([]))).toBe("codex");
  });
});
