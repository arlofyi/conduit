import { describe, expect, it } from "vitest";
import type { CanvasNode } from "./canvas";
import { amend, boardKey, barAt, edgeSides, facingSides, lookAt, movingWith, nextSpot, record, redo, snap, startHistory, tidy, undo } from "./canvasFlow";

const at = (x: number, y: number, width = 100, height = 100) => ({ x, y, width, height });
const node = (id: string, type: string, r: ReturnType<typeof at>): CanvasNode => ({ id, type, ...r });
const key = (k: string, more = {}) => boardKey({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...more });

describe("connector sides", () => {
  it("face each other", () => {
    expect(facingSides(at(0, 0), at(300, 20))).toEqual({ from: "right", to: "left" });
    expect(facingSides(at(300, 0), at(0, 0))).toEqual({ from: "left", to: "right" });
    expect(facingSides(at(0, 0), at(20, 300))).toEqual({ from: "bottom", to: "top" });
  });
  it("join a wide card above another top to bottom, though the centres are far apart", () => {
    expect(facingSides(at(0, 0, 1000), at(0, 200))).toEqual({ from: "bottom", to: "top" });
  });
  it("are the file's where it names one, and a wrong value is not one", () => {
    const e = { id: "e", fromNode: "a", toNode: "b", fromSide: "top", toSide: "middle" };
    expect(edgeSides(e, at(0, 0), at(300, 0))).toEqual({ from: "top", to: "left" });
  });
});

describe("dragging a section", () => {
  const nodes = [node("g", "group", at(0, 0, 500, 500)), node("in", "text", at(10, 10)), node("half", "text", at(450, 10)), node("inner", "group", at(200, 200))];
  it("takes what lies wholly inside it", () => {
    expect([...movingWith(["g"], nodes)].sort()).toEqual(["g", "in", "inner"]);
  });
  it("and dragging a card takes only the card", () => {
    expect([...movingWith(["in"], nodes)]).toEqual(["in"]);
  });
});

describe("snapping", () => {
  it("lines up the nearest edge or centre and draws the line across both", () => {
    const s = snap(at(103, 200), [at(100, 0)], 6);
    expect(s.dx).toBe(-3);
    expect(s.dy).toBe(0);
    expect(s.guides).toEqual([{ axis: "x", at: 100, from: 0, to: 300 }]);
  });
  it("does nothing beyond its reach", () => {
    expect(snap(at(120, 230), [at(0, 0)], 6)).toEqual({ dx: 0, dy: 0, guides: [] });
  });
});

describe("the next card", () => {
  it("goes beside, past what is already there", () => {
    expect(nextSpot(at(0, 0), "right", [], 24)).toEqual({ x: 124, y: 0 });
    expect(nextSpot(at(0, 0), "right", [at(130, 10)], 24)).toEqual({ x: 248, y: 0 });
    expect(nextSpot(at(0, 0), "top", [], 24)).toEqual({ x: 0, y: -124 });
  });
});

describe("looking at the whole board", () => {
  it("centres it, shrinks it to fit and never magnifies", () => {
    expect(lookAt(at(0, 0), 1000, 730)).toEqual({ zoom: 1, x: 450, y: 295 });
    expect(lookAt({ x: -100, y: 0, width: 1904, height: 10 }, 1000, 730).zoom).toBe(0.5);
  });
});

describe("the bar over a selection", () => {
  const bar = { width: 380, height: 38 };
  it("stays over the middle, and is pushed in from an edge", () => {
    expect(barAt({ x: 300, y: 200, width: 100, height: 100 }, bar, { width: 700 })).toEqual({ shift: 0, below: false });
    expect(barAt({ x: 20, y: 200, width: 100, height: 100 }, bar, { width: 700 }).shift).toBe(128);
    expect(barAt({ x: 640, y: 200, width: 100, height: 100 }, bar, { width: 700 }).shift).toBe(-188);
  });
  it("goes under a card at the top, and shows its start when there is no room", () => {
    expect(barAt({ x: 300, y: 10, width: 100, height: 100 }, bar, { width: 700 }).below).toBe(true);
    expect(barAt({ x: 0, y: 200, width: 100, height: 100 }, bar, { width: 200 }).shift).toBe(148);
  });
});

describe("tidying up", () => {
  it("keeps the rows as they read and lines the columns up", () => {
    const cards = [
      { id: "b", ...at(140, 12) },
      { id: "a", ...at(0, 0, 80) },
      { id: "c", ...at(9, 150) },
    ];
    expect(Object.fromEntries(tidy(cards))).toEqual({ a: { x: 0, y: 0 }, b: { x: 124, y: 0 }, c: { x: 0, y: 124 } });
    expect(tidy([]).size).toBe(0);
  });
});

describe("board keys", () => {
  it("bare letters pick tools, with a modifier they do not", () => {
    expect(key("s")).toEqual({ kind: "tool", tool: "sticky" });
    expect(key("s", { metaKey: true })).toBeNull();
    expect(key("c", { metaKey: true })).toEqual({ kind: "copy" });
    expect(key("x")).toBeNull();
  });
  it("undo, redo and the view keys", () => {
    expect(key("z", { metaKey: true })).toEqual({ kind: "undo" });
    expect(key("Z", { metaKey: true, shiftKey: true })).toEqual({ kind: "redo" });
    expect(key("!", { shiftKey: true, code: "Digit1" })).toEqual({ kind: "fit" });
  });
});

describe("history", () => {
  it("goes back and forward, and an edit forgets what was undone", () => {
    let h = record(record(startHistory(0), 1), 2);
    h = undo(h);
    expect(h.now).toBe(1);
    expect(redo(h).now).toBe(2);
    h = record(h, 9);
    expect(redo(h)).toBe(h);
    expect(undo(undo(undo(h))).now).toBe(0);
    expect(undo(amend(record(startHistory(0), 1), 2)).now).toBe(0);
  });
});
