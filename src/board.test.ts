import { describe, expect, it } from "vitest";
import {
  NO_COLUMN,
  addIntent,
  boardErrorText,
  canResolveGate,
  cardCounts,
  cardsByColumn,
  claimView,
  columnPlan,
  columnRows,
  columnsMoved,
  columnsProblem,
  dropNeighbours,
  editConflicts,
  editPatch,
  editProblem,
  newColumnId,
  parseLabels,
  releaseNeedsConfirm,
  rowsDirty,
  whoLabel,
  type ColumnRow,
} from "./board";
import type { BoardCard, BoardSnapshot } from "./store";

const card = (id: string, column: string, over: Partial<BoardCard> = {}): BoardCard => ({
  id, title: id, body: "", column, order: id, labels: [], createdBy: "human", createdAt: 1, updatedAt: 1,
  workflow: null, links: { workItem: null, pr: "", branch: "" }, comments: [], claim: null, ...over,
});
const COLS = [{ id: "backlog", name: "Backlog" }, { id: "todo", name: "Todo" }, { id: "done", name: "Done" }];
const snap = (cards: BoardCard[], columns = COLS): BoardSnapshot => ({ columns, cards });

describe("cards in columns", () => {
  it("puts a card whose column is not on the board under NO_COLUMN, never nowhere", () => {
    const m = cardsByColumn(snap([card("a", "todo"), card("b", "typo"), card("c", "todo")]));
    expect(m.todo.map((c) => c.id)).toEqual(["a", "c"]);
    expect(m[NO_COLUMN].map((c) => c.id)).toEqual(["b"]);
    expect(m.typo).toBeUndefined();
  });

  it("orders a drop between its new neighbours and never beside itself", () => {
    const col = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(dropNeighbours(col, "b", "x")).toEqual({ after: "a", before: "b" });
    expect(dropNeighbours(col, "a", "x")).toEqual({ after: null, before: "a" });
    expect(dropNeighbours(col, null, "x")).toEqual({ after: "c", before: null });
    expect(dropNeighbours([], null, "x")).toEqual({ after: null, before: null });
    // The last card dropped on the column's empty space: after the card before it.
    expect(dropNeighbours(col, null, "c")).toEqual({ after: "b", before: null });
    // Dropped on the card right after itself: `after` is not the dragged card.
    expect(dropNeighbours(col, "b", "a")).toEqual({ after: null, before: "b" });
    // Dropped on itself: stays where it is.
    expect(dropNeighbours(col, "b", "b")).toEqual({ after: "a", before: "c" });
  });
});

describe("the add-card input", () => {
  const s = { text: "Fix it", sending: false, failed: false, closed: false };
  it("submits once: the blur WebKit fires as the input is removed does nothing", () => {
    expect(addIntent("enter", s)).toBe("submit");
    expect(addIntent("blur", { ...s, sending: true })).toBe("ignore");
    expect(addIntent("blur", { ...s, closed: true })).toBe("ignore");
    expect(addIntent("enter", { ...s, sending: true })).toBe("ignore");
  });
  it("Escape closes, and the blur that follows adds nothing", () => {
    expect(addIntent("escape", s)).toBe("close");
    expect(addIntent("blur", { ...s, closed: true })).toBe("ignore");
  });
  it("blur adds typed text, closes an empty input, and never re-sends a failed add", () => {
    expect(addIntent("blur", s)).toBe("submit");
    expect(addIntent("blur", { ...s, text: "  " })).toBe("close");
    expect(addIntent("enter", { ...s, text: "" })).toBe("close");
    expect(addIntent("blur", { ...s, failed: true })).toBe("ignore");
    expect(addIntent("enter", { ...s, failed: true })).toBe("submit");
  });
});

describe("claims", () => {
  const sessions = [{ id: "s-1", name: "Parser fix" }, { id: "s-2", name: "  " }];
  it("names the holder", () => {
    expect(whoLabel("human", sessions)).toBe("you");
    expect(whoLabel("s-1", sessions)).toBe("Parser fix");
    expect(whoLabel("s-2", sessions)).toBe("s-2");
    expect(whoLabel("0123456789abcdef", sessions)).toBe("01234567…");
  });
  it("says whether another session could take the card", () => {
    const claim = { by: "s-1", at: 0, leaseUntil: 10 * 60_000 };
    const held = claimView(claim, { status: "active" }, 7 * 60_000);
    expect(held.leaseHeld).toBe(true);
    expect(held.line).toBe("working now · lease runs 3 minutes more");
    const out = claimView(claim, { status: "gone" }, 11 * 60_000);
    expect(out.leaseHeld).toBe(false);
    expect(out.line).toContain("lease ran out");
    expect(claimView(claim, null, 9.5 * 60_000).line).toBe("lease runs under a minute more");
  });
  it("asks before releasing unless the claim is plainly dead", () => {
    const claim = { by: "s-1", at: 0, leaseUntil: 1000 };
    expect(releaseNeedsConfirm(claimView(claim, { status: "gone" }, 2000))).toBe(false);
    expect(releaseNeedsConfirm(claimView(claim, null, 2000))).toBe(false);
    expect(releaseNeedsConfirm(claimView(claim, { status: "idle" }, 2000))).toBe(true);
    expect(releaseNeedsConfirm(claimView(claim, { status: "gone" }, 500))).toBe(true);
  });
});

describe("stage gate", () => {
  it("offers an answer only where Rust takes one", () => {
    expect(canResolveGate("business_clarification")).toBe(true);
    expect(canResolveGate("verification")).toBe(true);
    expect(canResolveGate("blocked")).toBe(false);
    expect(canResolveGate("implementation")).toBe(false);
  });
});

describe("editing a card", () => {
  const base = { title: "Title", body: "Body", labels: ["a"] };
  it("sends only what changed", () => {
    expect(editPatch(base, { ...base })).toBeNull();
    expect(editPatch(base, { ...base, title: " Title " })).toBeNull();
    expect(editPatch(base, { ...base, body: "Body 2" })).toEqual({ title: null, body: "Body 2", labels: null });
    expect(editPatch(base, { title: "New ", body: "Body", labels: ["a", "b"] })).toEqual({
      title: "New", body: null, labels: ["a", "b"],
    });
  });
  it("refuses an empty title", () => {
    expect(editProblem({ ...base, title: "  " })).not.toBeNull();
    expect(editProblem(base)).toBeNull();
  });
  it("names a field someone else changed under the edit, and only one the save would overwrite", () => {
    const patch = editPatch(base, { ...base, body: "Mine" })!;
    expect(editConflicts(base, base, patch)).toEqual([]);
    expect(editConflicts(base, { ...base, body: "Theirs" }, patch)).toEqual(["body"]);
    // They changed the title; this save does not send a title.
    expect(editConflicts(base, { ...base, title: "Theirs" }, patch)).toEqual([]);
    // They made the same change.
    expect(editConflicts(base, { ...base, body: "Mine" }, patch)).toEqual([]);
    const labels = editPatch(base, { ...base, labels: ["x"] })!;
    expect(editConflicts(base, { ...base, labels: ["a", "z"] }, labels)).toEqual(["labels"]);
  });
  it("reads labels", () => {
    expect(parseLabels("web, naming ,web,, ")).toEqual(["web", "naming"]);
    expect(parseLabels("")).toEqual([]);
  });
});

describe("columns", () => {
  const rows = () => columnRows(COLS);
  const set = (r: ColumnRow[], key: string, p: Partial<ColumnRow>) => r.map((x) => (x.key === key ? { ...x, ...p } : x));

  it("makes an id from a name, unique, and never empty", () => {
    expect(newColumnId("In Progress", [])).toBe("in_progress");
    expect(newColumnId("Todo", ["todo", "todo_2"])).toBe("todo_3");
    expect(newColumnId("???", [])).toBe("column");
    expect(newColumnId("  QA / Review ", [])).toBe("qa_review");
  });

  it("is clean until something changes", () => {
    expect(rowsDirty(rows(), COLS)).toBe(false);
    expect(rowsDirty(set(rows(), "c:todo", { name: "To do" }), COLS)).toBe(true);
    expect(rowsDirty([rows()[1], rows()[0], rows()[2]], COLS)).toBe(true);
    expect(rowsDirty(set(rows(), "c:todo", { removed: true }), COLS)).toBe(true);
  });

  it("needs a column, names, and no two the same", () => {
    expect(columnsProblem(rows(), {})).toBeNull();
    expect(columnsProblem(rows().map((r) => ({ ...r, removed: true })), {})).toMatch(/at least one/);
    expect(columnsProblem(set(rows(), "c:todo", { name: " " }), {})).toMatch(/needs a name/);
    expect(columnsProblem(set(rows(), "c:todo", { name: "backlog" }), {})).toMatch(/Two columns/);
  });

  it("will not remove a column that holds cards until they have somewhere to go", () => {
    const counts = { todo: 2 };
    const removed = set(rows(), "c:todo", { removed: true });
    expect(columnsProblem(removed, counts)).toMatch(/Choose where the 2 cards/);
    expect(columnsProblem(set(removed, "c:todo", { moveTo: "c:done" }), counts)).toBeNull();
    // A destination that is itself removed is no destination.
    const both = set(set(removed, "c:todo", { moveTo: "c:done" }), "c:done", { removed: true });
    expect(columnsProblem(both, counts)).toMatch(/Choose where/);
    // An empty column goes without one.
    expect(columnsProblem(removed, {})).toBeNull();
  });

  it("plans the moves in board order, then the list, giving new columns their ids", () => {
    const s = snap([card("a", "todo"), card("b", "done"), card("c", "todo")]);
    const edited: ColumnRow[] = [
      ...set(rows(), "c:todo", { removed: true, moveTo: "n:0" }),
      { key: "n:0", id: null, name: " Next up ", removed: false, moveTo: null },
    ];
    expect(columnsProblem(edited, cardCounts(s))).toBeNull();
    expect(columnPlan(edited, s)).toEqual({
      columns: [{ id: "backlog", name: "Backlog" }, { id: "done", name: "Done" }, { id: "next_up", name: "Next up" }],
      moves: [{ cardId: "a", to: "next_up" }, { cardId: "c", to: "next_up" }],
    });
  });

  it("keeps a renamed column's id and gives a new one an id no kept column has", () => {
    const edited: ColumnRow[] = [
      ...set(rows(), "c:todo", { name: "Up next" }),
      { key: "n:0", id: null, name: "Done", removed: false, moveTo: null },
    ];
    const plan = columnPlan(set(edited, "c:done", { name: "Shipped" }), snap([]));
    expect(plan.columns).toEqual([
      { id: "backlog", name: "Backlog" }, { id: "todo", name: "Up next" },
      { id: "done", name: "Shipped" }, { id: "done_2", name: "Done" },
    ]);
  });

  it("notices a column list that changed elsewhere", () => {
    expect(columnsMoved(COLS, COLS.map((c) => ({ ...c })))).toBe(false);
    expect(columnsMoved(COLS, COLS.slice(0, 2))).toBe(true);
    expect(columnsMoved(COLS, [COLS[1], COLS[0], COLS[2]])).toBe(true);
  });
});

describe("errors", () => {
  it("puts Rust's codes in words", () => {
    expect(boardErrorText("claimed-by:s-1", () => "Parser fix")).toBe("Parser fix holds this card.");
    expect(boardErrorText("card not found: abc")).toMatch(/no longer exists/);
    expect(boardErrorText(new Error("a column needs a name"))).toBe("a column needs a name");
    expect(boardErrorText(new Error("disk full"))).toBe("The disk is full.");
    expect(boardErrorText("")).toBe("The board did not answer.");
    // The system's own text is never shown: a known cause in words, the rest not at all.
    expect(boardErrorText("Permission denied (os error 13)")).toMatch(/^Conduit is not allowed/);
    expect(boardErrorText("expected value at line 1 column 1")).toBe("The board did not answer.");
    expect(boardErrorText("illegal outcome Approved for stage Implementation")).toMatch(/no longer waiting on you/);
  });
});
