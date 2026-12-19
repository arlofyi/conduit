import { describe, expect, it } from "vitest";
import { groupChanges, unseenCount, type ChangeRow } from "./changes";

let seq = 0;
function row(over: Partial<ChangeRow>): ChangeRow {
  seq += 1;
  return { seq, id: `r${seq}`, at: seq, who: "chat: R", tool: "vault_write", path: "a.md", before: "h0", after: `h${seq}`, settled: null, ...over };
}

describe("groupChanges", () => {
  it("an agent replacing text nobody's agent wrote needs a look", () => {
    const r = row({ before: "person" });
    expect(groupChanges([r])).toEqual({ needsLook: [r], routine: [] });
  });

  it("an agent editing its own earlier write is routine", () => {
    const first = row({ tool: "vault_create", before: null, after: "h1x" });
    const second = row({ tool: "vault_edit", before: "h1x", after: "h2x" });
    const out = groupChanges([second, first]);
    expect(out.needsLook).toEqual([]);
    expect(out.routine).toEqual([second, first]);
  });

  it("an append is routine, and a settled row is in neither list", () => {
    const app = row({ tool: "vault_append" });
    const kept = row({ settled: "kept" });
    expect(groupChanges([kept, app])).toEqual({ needsLook: [], routine: [app] });
  });

  it("the same text on another note does not count as the agent's own", () => {
    const other = row({ path: "b.md", tool: "vault_create", before: null, after: "same" });
    const here = row({ path: "a.md", tool: "vault_write", before: "same" });
    expect(groupChanges([here, other]).needsLook).toEqual([here]);
  });
});

describe("unseenCount", () => {
  it("counts unsettled rows newer than the last one seen", () => {
    const rows = [row({}), row({ settled: "undone" }), row({})];
    expect(unseenCount(rows, rows[0].seq)).toBe(1);
    expect(unseenCount(rows, 0)).toBe(2);
  });
});
