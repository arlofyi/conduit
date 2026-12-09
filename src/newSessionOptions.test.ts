import { describe, expect, it } from "vitest";
import { effortRows, endpointRows, sensitiveTrust, typedModel } from "./newSessionOptions";
import { AGENTS } from "./agents";

describe("a typed model", () => {
  it("is trimmed, and empty means the agent's default", () => {
    expect(typedModel("  opus ")).toEqual({ model: "opus", problem: null });
    expect(typedModel("   ")).toEqual({ model: null, problem: null });
  });
  it("is refused with a space in it", () => {
    expect(typedModel("gpt 5").problem).toBe("A model id has no spaces.");
    expect(typedModel("gpt 5").model).toBeNull();
  });
});

describe("effort", () => {
  it("is offered only where the agent takes the flag", () => {
    const meta = (id: string) => AGENTS.find((a) => a.id === id)!;
    expect(effortRows(meta("claude")).map((r) => r.value)).toEqual(["", "low", "medium", "high", "xhigh", "max"]);
    expect(effortRows(meta("codex"))).toEqual([]);
    expect(effortRows(meta("hermes")).length).toBeGreaterThan(1);
    expect(effortRows({ supportsModelFlags: false, effortLevels: ["low"] })).toEqual([]);
  });
});

describe("endpoints", () => {
  const label = (p: string) => p.toUpperCase();
  const row = (preset: string, slug: string | null, active = false) => ({
    providerSlug: slug,
    active,
    settings: { preset, baseUrl: "http://x" },
  });
  it("need an agent that has them and a real choice", () => {
    expect(endpointRows({ supportsEndpoint: false }, [row("a", "a", true), row("b", "b")], label)).toEqual([]);
    expect(endpointRows({ supportsEndpoint: true }, [row("a", "a", true)], label)).toEqual([]);
    expect(endpointRows({ supportsEndpoint: true }, undefined, label)).toEqual([]);
  });
  it("leave out an endpoint the agent has no name for", () => {
    // OpenCode's rows carry no slug: nothing there can be pinned to a session.
    expect(endpointRows({ supportsEndpoint: true }, [row("a", null, true), row("b", null)], label)).toEqual([]);
  });
  it("put the active endpoint first, as the default", () => {
    expect(
      endpointRows({ supportsEndpoint: true }, [row("ollama", "conduit-ollama"), row("openrouter", "conduit-openrouter", true)], label),
    ).toEqual([
      { value: "", label: "OPENROUTER (the default)" },
      { value: "conduit-ollama", label: "OLLAMA" },
    ]);
  });
});

describe("sensitive", () => {
  it("stores the menu's own marks and keeps the chosen effort", () => {
    expect(sensitiveTrust("high")).toMatchObject({ silo: true, localOnly: true, clearance: "confidential", effort: "high" });
  });
});
