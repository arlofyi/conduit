import { describe, expect, it } from "vitest";
import { groupChanges, needsLookCount, proposalRows, unseenCount, type ChangeRow, type Proposal, conflictsOf } from "./changes";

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

function proposal(over: Partial<Proposal>): Proposal {
  return { scope: "project:p1", id: "x", seq: 1, at: 1, from: "session:s1", kind: "statements", items: [], ...over };
}

describe("proposalRows", () => {
  it("words each proposal by what it carries and where it would go, newest first", () => {
    const rows = proposalRows(
      [
        proposal({ id: "a", at: 1, items: [{ type: "decision", body: "Use SQLite" }, { type: "fact", body: "x" }] }),
        proposal({ id: "b", at: 2, scope: "global", kind: "note", from: "chat: R", items: [{ data: { path: "Plan.md", tool: "vault_edit" } }] }),
        proposal({ id: "c", at: 3, kind: "correction", items: [{ data: { page: "_conduit/Decisions.md" } }] }),
      ],
      { p1: "App" },
    );
    expect(rows.map((r) => r.id)).toEqual(["c", "b", "a"]);
    expect(rows[2].title).toBe("2 records from a session for App");
    expect(rows[1].title).toBe("chat: R proposes a change to Plan.md in your notes");
    expect(rows[0].title).toBe("Your edit to _conduit/Decisions.md in App");
  });
});

describe("needsLookCount", () => {
  it("adds open proposals to the unseen agent writes", () => {
    const rows = [row({}), row({})];
    expect(needsLookCount(rows, rows[0].seq, [proposal({})])).toBe(2);
  });
});

describe("a proposed decision that may conflict with one in force", () => {
  it("names each decision it may replace", () => {
    expect(
      conflictsOf({ data: { contradicts: [{ id: "d1", title: "Use SQLite for the ledger" }] } }),
    ).toEqual([{ id: "d1", title: "Use SQLite for the ledger" }]);
    expect(conflictsOf({ data: {} })).toEqual([]);
    expect(conflictsOf({})).toEqual([]);
    expect(conflictsOf({ data: { contradicts: [{ id: 3 }, "x", null] } })).toEqual([]);
  });
});
