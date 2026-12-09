import { describe, expect, it } from "vitest";
import { likeDefaults, mcpStateFrom, readJson } from "./storedShape";
import { canvasFromStored } from "./canvas";

describe("readJson", () => {
  const guard = (v: unknown) => (typeof v === "number" ? v : null);
  it("answers the fallback for everything that is not the value", () => {
    expect(readJson(null, guard, 7)).toBe(7);
    expect(readJson("", guard, 7)).toBe(7);
    expect(readJson("{not json", guard, 7)).toBe(7);
    expect(readJson('"text"', guard, 7)).toBe(7);
    expect(readJson("null", guard, 7)).toBe(7);
    expect(readJson("3", guard, 7)).toBe(3);
  });
  it("survives a guard that throws", () => {
    expect(readJson("null", (v) => (v as { a: { b: number } }).a.b, 7)).toBe(7);
  });
});

describe("the MCP registry", () => {
  it("is not a registry unless it is an object with a list of servers", () => {
    // Each of these used to reach the store's initializer as the registry itself.
    for (const raw of ["null", "5", '"x"', "[]", "{}", '{"servers":{}}', '{"servers":null,"enabled":{}}']) {
      expect(readJson(raw, mcpStateFrom, null), raw).toBeNull();
    }
  });
  it("reads a good registry unchanged", () => {
    const good = {
      servers: [
        { name: "fs", transport: "stdio", command: "npx", args: ["-y", "fs"], env: [["A", "1"]] },
        { name: "web", transport: "http", url: "http://x", serviceId: "sentry" },
      ],
      enabled: { fs: ["claude", "codex"] },
    };
    expect(mcpStateFrom(JSON.parse(JSON.stringify(good)))).toEqual(good);
  });
  it("gives `enabled` a shape even when it is missing or wrong", () => {
    expect(mcpStateFrom({ servers: [] })).toEqual({ servers: [], enabled: {} });
    expect(mcpStateFrom({ servers: [], enabled: [] })).toEqual({ servers: [], enabled: {} });
    expect(mcpStateFrom({ servers: [], enabled: { fs: "claude", web: ["claude", 5, null] } })).toEqual({
      servers: [],
      enabled: { web: ["claude"] },
    });
  });
  it("drops what could not be applied and keeps the rest", () => {
    const read = mcpStateFrom({
      servers: [
        null,
        "fs",
        { name: "", transport: "stdio" },
        { name: "nope", transport: "carrier-pigeon" },
        { name: "fs", transport: "stdio", command: 5, args: ["ok", 1], env: [["A", "1"], ["B"], "C"], url: null },
        { name: "fs", transport: "http" },
      ],
      enabled: {},
    });
    expect(read?.servers).toEqual([{ name: "fs", transport: "stdio", env: [["A", "1"]] }]);
  });
});

describe("likeDefaults", () => {
  const defaults = { layout: "selected", windows: { fiveHour: true, weekly: true }, lowThresholdPct: 20 };
  const allowed = { layout: ["selected", "stacked"] };
  it("is the defaults for anything that is not an object", () => {
    for (const v of [null, 5, "x", [], undefined]) expect(likeDefaults(defaults, v, allowed)).toEqual(defaults);
  });
  it("takes a stored field only when it has the default's type and an allowed value", () => {
    expect(
      likeDefaults(defaults, { layout: "stacked", windows: { weekly: false }, lowThresholdPct: 35, extra: 1 }, allowed),
    ).toEqual({ layout: "stacked", windows: { fiveHour: true, weekly: false }, lowThresholdPct: 35 });
    expect(
      likeDefaults(defaults, { layout: "sideways", windows: "all", lowThresholdPct: "35" }, allowed),
    ).toEqual(defaults);
    expect(likeDefaults(defaults, { layout: 5, windows: { fiveHour: "yes", weekly: null } }, allowed)).toEqual(defaults);
  });
  it("never hands back the defaults object itself", () => {
    const out = likeDefaults(defaults, null);
    expect(out).not.toBe(defaults);
    expect(likeDefaults(defaults, {}).windows).not.toBe(defaults.windows);
  });
});

describe("the stored canvas", () => {
  it("is unreadable when it is not an object", () => {
    for (const v of [null, 5, "x", []]) expect(canvasFromStored(v)).toBeNull();
  });
  it("fills what a malformed value is missing", () => {
    expect(canvasFromStored({})).toEqual({ nodes: [], pan: { x: 0, y: 0 }, zoom: 1 });
    expect(canvasFromStored({ pan: null, zoom: "big", nodes: {}, notes: 5, sections: {} })).toEqual({
      nodes: [], pan: { x: 0, y: 0 }, zoom: 1,
    });
    expect(canvasFromStored({ pan: { x: 1 }, zoom: 0 })).toEqual({ nodes: [], pan: { x: 0, y: 0 }, zoom: 1 });
  });
  it("keeps whole nodes, notes and sections and drops the rest", () => {
    const read = canvasFromStored({
      pan: { x: 10, y: -4 },
      zoom: 0.5,
      nodes: [
        { ref: "s1", projectId: "p1", x: 1, y: 2, w: 600, h: 400 },
        { ref: "s2", x: 1, y: 2 },
        { ref: "s3", projectId: "p1", x: "1", y: 2 },
        null,
        { ref: "s4", projectId: "p1", x: 5, y: 6, w: "wide" },
      ],
      notes: [{ id: "n1", x: 0, y: 0, w: 10, h: 10, text: "hi", linkedRef: "s1" }, { id: "n2", text: "no box" }, 7],
      sections: [{ id: "a", x: 0, y: 0, w: 10, h: 10, title: "A", color: 2 }, { id: "b", title: 5 }],
      future: { kept: true },
    });
    expect(read).toEqual({
      pan: { x: 10, y: -4 },
      zoom: 0.5,
      nodes: [
        { ref: "s1", projectId: "p1", x: 1, y: 2, w: 600, h: 400 },
        { ref: "s4", projectId: "p1", x: 5, y: 6 },
      ],
      notes: [{ id: "n1", x: 0, y: 0, w: 10, h: 10, text: "hi", linkedRef: "s1" }],
      sections: [{ id: "a", x: 0, y: 0, w: 10, h: 10, title: "A", color: 2 }],
      future: { kept: true },
    });
  });
});
