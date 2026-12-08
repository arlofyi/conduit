import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { sessionOptions } from "./agentSdkRuntime";
import { createLeadLinks, FLEET_SERVER, isConduitAddress, LEAD_REPLY } from "./conduitLead";
import { allowingOutside, createRepoGuard } from "./repoGuard";
import type { WakeRequest } from "./runtime";

const FLEET_URL = "http://127.0.0.1:8475/mcp?lead=p1&key=secret-key";

function wake(extra: Partial<WakeRequest> = {}): WakeRequest {
  return {
    project: { id: "p1" } as WakeRequest["project"],
    reason: "direct",
    systemPrompt: "system",
    prompt: "prompt",
    access: { kind: "repo", roots: [process.cwd()], maxReads: LEAD_REPLY.lookups },
    limits: LEAD_REPLY.limits,
    ...extra,
  };
}

const withFleet = () =>
  sessionOptions(
    wake({ outside: { name: FLEET_SERVER, url: FLEET_URL, maxCalls: LEAD_REPLY.fleetCalls } }),
    new AbortController(),
  );

describe("a Lead turn given Conduit's fleet server", () => {
  it("has the server, and only as the one address it was handed", () => {
    expect(withFleet().mcpServers?.[FLEET_SERVER]).toEqual({ type: "http", url: FLEET_URL, alwaysLoad: true });
  });

  it("has the server's tools approved, since nothing can ask", () => {
    const options = withFleet();

    expect(options.allowedTools).toContain("mcp__conduit-fleet");
    expect(options.permissionMode).toBe("dontAsk");
    expect(options.strictMcpConfig).toBe(true);
  });

  it("has turns for its reads, its fleet calls and its answer", () => {
    expect(withFleet().maxTurns).toBe(40 + 30 + 4);
  });

  it("still reads files and nothing more on this machine", () => {
    expect(withFleet().tools).toEqual(["Read", "Glob", "Grep"]);
  });
});

describe("a turn that was given no outside server", () => {
  it("has none, and no approval for one", () => {
    const options = sessionOptions(wake(), new AbortController());

    expect(Object.keys(options.mcpServers ?? {})).not.toContain(FLEET_SERVER);
    expect(options.allowedTools).not.toContain("mcp__conduit-fleet");
  });
});

describe("the budget on calls to Conduit", () => {
  const guard = () => allowingOutside(createRepoGuard([process.cwd()], 5), FLEET_SERVER, 3);

  it("allows calls up to the budget and refuses the next, saying why", () => {
    const g = guard();

    for (let call = 0; call < 3; call += 1) {
      expect(g.check("mcp__conduit-fleet__fleet_list", {})).toEqual({ allow: true });
    }
    const over = g.check("mcp__conduit-fleet__fleet_list", {});
    expect(over.allow).toBe(false);
    expect(over.allow === false && over.reason).toMatch(/all 3 of your calls to Conduit/);
  });

  it("does not let another server's tools through", () => {
    expect(guard().check("mcp__other__anything", {}).allow).toBe(false);
    // A name that only starts like the server's is another server.
    expect(guard().check("mcp__conduit-fleet-evil__x", {}).allow).toBe(false);
  });

  it("does not count fleet calls against the reads", () => {
    const g = guard();

    for (let call = 0; call < 3; call += 1) g.check("mcp__conduit-fleet__fleet_list", {});
    expect(g.check("Read", { file_path: "package.json" })).toEqual({ allow: true });
  });
});

describe("the addresses Conduit hands over", () => {
  const link = { fleetUrl: FLEET_URL, newsUrl: "http://127.0.0.1:8475/lead-news?lead=p1&key=secret-key" };

  it("are kept per project and can be dropped", () => {
    const links = createLeadLinks();
    links.set("p1", link);

    expect(links.get("p1")).toEqual(link);
    expect(links.get("p2")).toBeNull();
    expect(links.all()).toEqual([{ projectId: "p1", link }]);

    links.drop("p1");
    expect(links.get("p1")).toBeNull();
  });

  it("cannot be read out of the holder by printing or serializing it", () => {
    const links = createLeadLinks();
    links.set("p1", link);

    expect(JSON.stringify(links)).not.toContain("secret-key");
    expect(inspect(links, { depth: 6 })).not.toContain("secret-key");
  });

  it("are only ever this computer's own", () => {
    expect(isConduitAddress(FLEET_URL)).toBe(true);
    expect(isConduitAddress("http://127.0.0.1.evil.example/mcp")).toBe(false);
    expect(isConduitAddress("https://example.com/mcp")).toBe(false);
    expect(isConduitAddress("http://localhost:8475/mcp")).toBe(false);
  });
});
