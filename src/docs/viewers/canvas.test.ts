import { describe, expect, it } from "vitest";
import { canEdit, colorOf, moveNode, parseCanvasFile, serializeCanvasFile, setText } from "./canvas";

// The shape Obsidian writes: JSON with tab indentation.
const obsidian = JSON.stringify(
  {
    nodes: [
      { id: "a", type: "text", text: "Hello [[Plan]]", x: 0, y: 0, width: 250, height: 60, color: "4", pluginField: { keep: true } },
      { id: "b", type: "file", file: "Plan.md", x: 300, y: 0, width: 400, height: 400 },
      { id: "g", type: "group", label: "Ideas", x: -20, y: -20, width: 800, height: 500 },
    ],
    edges: [{ id: "e", fromNode: "a", toNode: "b", fromSide: "right", toSide: "left", label: "see", future: 1 }],
    extra: "top-level",
  },
  null,
  "\t",
);

describe("canvas", () => {
  it("reads nodes and edges", () => {
    const c = parseCanvasFile(obsidian)!;
    expect(c.nodes.map((n) => n.id)).toEqual(["a", "b", "g"]);
    expect(c.edges[0].fromNode).toBe("a");
  });

  it("an_unedited_canvas_serializes_to_its_own_text and is editable", () => {
    expect(serializeCanvasFile(parseCanvasFile(obsidian)!)).toBe(obsidian);
    expect(canEdit(obsidian)).toBe(true);
    const spaces = JSON.stringify({ nodes: [], edges: [] }, null, 2) + "\n";
    expect(serializeCanvasFile(parseCanvasFile(spaces)!)).toBe(spaces);
  });

  it("unknown_fields_survive_an_edit, and moving_a_node_changes_only_its_x_and_y", () => {
    const moved = serializeCanvasFile(moveNode(parseCanvasFile(obsidian)!, "a", 10, 20));
    const back = JSON.parse(moved);
    expect(back.nodes[0]).toEqual({ ...JSON.parse(obsidian).nodes[0], x: 10, y: 20 });
    expect(back.extra).toBe("top-level");
    expect(back.edges[0].future).toBe(1);
    expect(moved.split("\n").filter((l, i) => l !== obsidian.split("\n")[i]).length).toBe(2);
    const texted = JSON.parse(serializeCanvasFile(setText(parseCanvasFile(obsidian)!, "a", "Bye")));
    expect(texted.nodes[0].text).toBe("Bye");
    expect(texted.nodes[0].pluginField).toEqual({ keep: true });
  });

  it("a_file_that_is_not_a_canvas_reads_as_null, and a reformatting file is not editable", () => {
    expect(parseCanvasFile("not json")).toBeNull();
    expect(parseCanvasFile('{"nodes": 3}')).toBeNull();
    expect(canEdit('{"nodes":[],"edges":[]}')).toBe(true);
    expect(canEdit('{\n\t"nodes": [{"id":"a","type":"text","text":"x","x":1.0,"y":0,"width":1,"height":1}],\n\t"edges": []\n}')).toBe(false);
  });

  it("maps preset colours and passes hex through, nothing else", () => {
    expect(colorOf("1")).toMatch(/var\(/);
    expect(colorOf("#ff8800")).toBe("#ff8800");
    expect(colorOf("red; background: url(x)")).toBeNull();
    expect(colorOf(undefined)).toBeNull();
  });
});

import { pressStartsDrag, shownText } from "./canvas";

// The layout Obsidian itself writes (one node per line, no spaces, no final line break).
const written =
  '{\n\t"nodes":[\n\t\t{"id":"754a8ef995f366bc","type":"group","x":-300,"y":-460,"width":610,"height":200,"label":"JSON Canvas"},\n\t\t{"id":"59e896bc8da20699","type":"text","text":"Learn more","x":40,"y":-440,"width":250,"height":160}\n\t],\n\t"edges":[\n\t\t{"id":"6fa11ab87f90b8af","fromNode":"754a8ef995f366bc","fromSide":"right","toNode":"59e896bc8da20699","toSide":"left"}\n\t]\n}';

describe("canvas as Obsidian writes it", () => {
  it("is editable and keeps its layout after an edit", () => {
    expect(canEdit(written)).toBe(true);
    const c = parseCanvasFile(written)!;
    expect(serializeCanvasFile(c)).toBe(written);
    const moved = serializeCanvasFile(moveNode(c, "59e896bc8da20699", 50, -440));
    const diff = moved.split("\n").filter((l, i) => l !== written.split("\n")[i]);
    expect(diff).toEqual(['\t\t{"id":"59e896bc8da20699","type":"text","text":"Learn more","x":50,"y":-440,"width":250,"height":160}']);
    expect(canEdit('{\n\t"nodes":[],\n\t"edges":[]\n}')).toBe(true);
  });

  it("a wrong-typed field is drawn as text or nothing, never thrown", () => {
    expect(shownText("hi")).toBe("hi");
    expect(shownText(5)).toBe("5");
    expect(shownText({ a: 1 })).toBe("");
    expect(shownText(undefined)).toBe("");
  });

  it("a press on a button, link or text box does not start a drag", () => {
    const at = (hit: string | null) => ({ closest: (sel: string) => (hit && sel.includes(hit) ? {} : null) });
    expect(pressStartsDrag(at(null))).toBe(true);
    expect(pressStartsDrag(at("button"))).toBe(false);
    expect(pressStartsDrag(at("a"))).toBe(false);
    expect(pressStartsDrag(at("textarea"))).toBe(false);
    expect(pressStartsDrag(null)).toBe(true);
  });
});

import { addEdge, addNode, copyInto, edgeEnds, newId, removeElements, resizeNode, setEdge, setLabel, setNodeColor, setShape, shapeOf } from "./canvas";

describe("editing a canvas", () => {
  const c = () => parseCanvasFile(obsidian)!;
  const back = (x: ReturnType<typeof c>) => JSON.parse(serializeCanvasFile(x));

  it("a new card goes on top, a new section underneath, and nothing else changes", () => {
    const card = addNode(c(), { id: "n", type: "text", text: "Hi", x: 1.4, y: 2.6, width: 10, height: 10 });
    expect(back(card).nodes.map((n: { id: string }) => n.id)).toEqual(["a", "b", "g", "n"]);
    expect(back(card).nodes[3]).toMatchObject({ x: 1, y: 3 });
    const section = addNode(c(), { id: "s", type: "group", x: 0, y: 0, width: 10, height: 10 });
    expect(back(section).nodes[0].id).toBe("s");
    expect(back(section).extra).toBe("top-level");
  });

  it("removing a card takes its connectors with it", () => {
    const gone = removeElements(c(), new Set(["b"]), new Set());
    expect(gone.edges).toEqual([]);
    expect(back(gone).nodes.map((n: { id: string }) => n.id)).toEqual(["a", "g"]);
    expect(back(removeElements(c(), new Set(), new Set(["e"]))).nodes.length).toBe(3);
  });

  it("an end or a colour that is the default is left out of the file", () => {
    expect(edgeEnds(c().edges[0])).toEqual({ from: "none", to: "arrow" });
    const both = setEdge(c(), "e", { fromEnd: "arrow", toEnd: "none", label: "" });
    expect(back(both).edges[0]).toEqual({ id: "e", fromNode: "a", toNode: "b", fromSide: "right", toSide: "left", future: 1, fromEnd: "arrow", toEnd: "none" });
    const plain = setEdge(both, "e", { fromEnd: "none", toEnd: "arrow" });
    expect("fromEnd" in back(plain).edges[0] || "toEnd" in back(plain).edges[0]).toBe(false);
    expect("color" in back(setNodeColor(c(), new Set(["a"]), null)).nodes[0]).toBe(false);
  });

  it("shapes are for text cards, and an unknown one is a plain card", () => {
    const s = setShape(c(), new Set(["a", "b"]), "diamond");
    expect(s.nodes.map(shapeOf)).toEqual(["diamond", null, null]);
    expect(shapeOf({ ...c().nodes[0], conduitShape: "blob" })).toBeNull();
    expect(back(setLabel(c(), "g", "New")).nodes[2].label).toBe("New");
    expect(back(resizeNode(c(), "a", { x: 1.2, y: 2, width: 300.6, height: 80 })).nodes[0]).toMatchObject({ x: 1, width: 301, height: 80 });
  });

  it("copies cards with the connectors between them and their unknown fields", () => {
    let i = 0;
    const from = c();
    const { canvas, ids } = copyInto(from, { nodes: from.nodes.slice(0, 2), edges: from.edges }, { x: 20, y: 20 }, () => `c${i++}`);
    expect(ids).toEqual(["c0", "c1"]);
    const out = back(canvas);
    expect(out.nodes[3]).toMatchObject({ id: "c0", x: 20, y: 20, pluginField: { keep: true } });
    expect(out.edges[1]).toMatchObject({ id: "c2", fromNode: "c0", toNode: "c1", future: 1 });
  });

  it("the first card in an empty canvas is written the way Obsidian writes", () => {
    const empty = parseCanvasFile("{}")!;
    const one = addEdge(addNode(empty, { id: "a", type: "text", text: "x", x: 0, y: 0, width: 1, height: 1 }), { id: "e", fromNode: "a", toNode: "a" });
    expect(serializeCanvasFile(one)).toContain('\t"nodes":[\n\t\t{"id":"a"');
    expect(canEdit(serializeCanvasFile(one))).toBe(true);
    expect(newId()).toMatch(/^[0-9a-f]{16}$/);
  });
});
