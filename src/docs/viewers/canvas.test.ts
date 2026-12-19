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
