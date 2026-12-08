import { describe, expect, it } from "vitest";
import {
  SHELLS_KEY,
  addShell,
  allShells,
  closeShell,
  firstShellId,
  parseShells,
  pruneShells,
  renameShell,
  shellOwner,
  shellsOf,
} from "./shells";

const names = (m: Parameters<typeof shellsOf>[0], s: string) => shellsOf(m, s).map((x) => x.name);

describe("defaults", () => {
  it("has the storage key and first id", () => {
    expect(SHELLS_KEY).toBe("conduit.shells");
    expect(firstShellId("s1")).toBe("s1::term");
  });
  it("gives a missing or empty session the default shell", () => {
    expect(shellsOf({}, "s1")).toEqual([{ id: "s1::term", name: "shell 1" }]);
    expect(shellsOf({ s1: [] }, "s1")).toEqual([{ id: "s1::term", name: "shell 1" }]);
    expect(shellsOf({}, "constructor")).toEqual([{ id: "constructor::term", name: "shell 1" }]);
  });
});

describe("parseShells", () => {
  it("handles null input and bad JSON", () => {
    expect(parseShells(null)).toEqual({ map: {}, corrupt: false });
    expect(parseShells("null")).toEqual({ map: {}, corrupt: false });
    expect(parseShells("{oops")).toEqual({ map: {}, corrupt: true });
  });
  it("flags non-object top levels as corrupt", () => {
    for (const raw of ["[]", '"x"', "7", "true"]) expect(parseShells(raw)).toEqual({ map: {}, corrupt: true });
  });
  it("keeps valid entries and trims and caps names", () => {
    const long = "x".repeat(60);
    const raw = JSON.stringify({
      a: [
        { id: "a::term", name: "  main  " },
        { id: "a::term-k1", name: long },
        { id: "a::term-k2", name: "   " },
      ],
    });
    const { map, corrupt } = parseShells(raw);
    expect(corrupt).toBe(false);
    expect(map.a).toEqual([
      { id: "a::term", name: "main" },
      { id: "a::term-k1", name: "x".repeat(40) },
      { id: "a::term-k2", name: "shell" },
    ]);
  });
  it("drops foreign, malformed and non-string-name entries", () => {
    const raw = JSON.stringify({
      a: [
        { id: "b::term", name: "x" },
        { id: "a::term-UPPER", name: "x" },
        { id: "a::term-", name: "x" },
        { id: "a::term-" + "k".repeat(17), name: "x" },
        { id: "a::term-ok", name: 5 },
        { id: "a::term-ok2" },
        { id: 3, name: "x" },
        null,
        "str",
        [],
        { id: "a::term-fine", name: "good" },
      ],
    });
    expect(parseShells(raw).map.a).toEqual([{ id: "a::term-fine", name: "good" }]);
  });
  it("keeps an empty list for a session whose entries were all dropped", () => {
    const { map } = parseShells('{"a":[{"id":"b::term","name":"x"}]}');
    expect(map.a).toEqual([]);
    expect(shellsOf(map, "a")).toEqual([{ id: "a::term", name: "shell 1" }]);
  });
  it("skips non-array entries, keeps first of duplicate ids", () => {
    const raw = JSON.stringify({
      a: { id: "a::term", name: "x" },
      b: [
        { id: "b::term", name: "first" },
        { id: "b::term", name: "second" },
      ],
    });
    const { map } = parseShells(raw);
    expect("a" in map).toBe(false);
    expect(map.b).toEqual([{ id: "b::term", name: "first" }]);
  });
  it("does not leak prototype keys", () => {
    const { map } = parseShells('{"__proto__":[{"id":"__proto__::term","name":"x"}],"ok":[]}');
    expect(Object.keys(map)).toEqual(["ok"]);
    expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).term).toBeUndefined();
  });
});

describe("addShell / closeShell / renameShell", () => {
  it("numbers names one above the highest in use", () => {
    let m = {};
    const a = addShell(m, "s", "aa");
    expect(a.shell).toEqual({ id: "s::term-aa", name: "shell 2" });
    m = a.map;
    const b = addShell(m, "s", "bb");
    expect(b.shell.name).toBe("shell 3");
    m = closeShell(b.map, "s", "s::term");
    expect(names(m, "s")).toEqual(["shell 2", "shell 3"]);
    expect(addShell(m, "s", "cc").shell.name).toBe("shell 4");
  });
  it("rejects bad tokens and duplicate ids", () => {
    for (const t of ["", "AB", "a-b", "a b", "x".repeat(17), "a::b"]) expect(() => addShell({}, "s", t)).toThrow();
    const m = addShell({}, "s", "aa").map;
    expect(() => addShell(m, "s", "aa")).toThrow();
  });
  it("closing the last shell yields the default; unknown id is a no-op", () => {
    const m = addShell({}, "s", "aa").map;
    const one = closeShell(m, "s", "s::term");
    expect(shellsOf(closeShell(one, "s", "s::term-aa"), "s")).toEqual([{ id: "s::term", name: "shell 1" }]);
    expect(closeShell(m, "s", "nope")).toEqual(m);
  });
  it("renames, trims, caps, ignores empty", () => {
    const m = addShell({}, "s", "aa").map;
    expect(names(renameShell(m, "s", "s::term-aa", "  build  "), "s")).toEqual(["shell 1", "build"]);
    expect(names(renameShell(m, "s", "s::term-aa", "y".repeat(50)), "s")[1]).toBe("y".repeat(40));
    expect(renameShell(m, "s", "s::term-aa", "   ")).toEqual(m);
  });
  it("can rename the implicit first shell", () => {
    expect(names(renameShell({}, "s", "s::term", "main"), "s")).toEqual(["main"]);
  });
  it("never mutates its input", () => {
    const m = addShell({}, "s", "aa").map;
    const snap = JSON.stringify(m);
    addShell(m, "s", "bb");
    closeShell(m, "s", "s::term-aa");
    renameShell(m, "s", "s::term-aa", "z");
    pruneShells(m, new Set());
    expect(JSON.stringify(m)).toBe(snap);
  });
});

describe("pruneShells / allShells", () => {
  it("drops sessions that are not live", () => {
    const m = { a: [{ id: "a::term", name: "x" }], b: [{ id: "b::term", name: "y" }] };
    expect(Object.keys(pruneShells(m, new Set(["b"])))).toEqual(["b"]);
  });
  it("lists shells sorted by id, stable under reordering", () => {
    let m = addShell({}, "b", "aa").map;
    m = addShell(m, "a", "zz").map;
    const x = allShells(m, ["b", "a"]);
    const y = allShells(m, ["a", "b"]);
    expect(x).toEqual(y);
    expect(x.map((e) => e.shell.id)).toEqual(["a::term", "a::term-zz", "b::term", "b::term-aa"]);
    expect(x[0].sessionId).toBe("a");
  });
});

describe("shellOwner (the grammar Rust's shell_ids::owner reads)", () => {
  it("names the session of the first shell and of an added one", () => {
    expect(shellOwner("s1::term")).toBe("s1");
    expect(shellOwner("s1::term-a1")).toBe("s1");
    expect(shellOwner("abc-def::term-0123456789abcdef")).toBe("abc-def");
  });
  it("is null for anything that is not a shell id", () => {
    for (const id of [
      "s1", "", "::term", "::term-a", "s1::term-", "s1::term-A", "s1::term-a_b",
      "s1::term-0123456789abcdefg", "s1::terminal", "s1::term::term", "s1::term-a::term",
      "s1:term",
    ]) {
      expect(shellOwner(id)).toBeNull();
    }
  });
  it("agrees with every id addShell produces", () => {
    const { shell } = addShell({}, "sess", "k9");
    expect(shellOwner(shell.id)).toBe("sess");
    expect(shellOwner(firstShellId("sess"))).toBe("sess");
  });
});
