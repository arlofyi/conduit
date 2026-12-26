import { markdownLanguage } from "@codemirror/lang-markdown";
import { describe, expect, it } from "vitest";
import { allTables, previewMarks, tableBlocks, tableRowLine, tablesToDraw, type Mark } from "./preview";

const FILES = ["Roadmap.md", "Notes/Other.md", "img/pic.png", "doc.pdf"];
const resolve = (t: string): string | null => {
  const want = t.toLowerCase().replace(/\.md$/, "");
  return FILES.find((f) => f.toLowerCase().replace(/\.md$/, "").split("/").pop() === want.split("/").pop()) ?? null;
};

/** Marks for a doc; `|` in the source marks the cursor (removed before parsing). */
function marks(src: string, window?: { from: number; to: number }): { doc: string; marks: Mark[] } {
  const cursor = src.indexOf("|cursor|");
  const doc = src.replace("|cursor|", "");
  const selection = cursor < 0 ? [{ from: doc.length + 5, to: doc.length + 5 }] : [{ from: cursor, to: cursor }];
  return {
    doc,
    marks: previewMarks({
      doc,
      tree: markdownLanguage.parser.parse(doc),
      from: window?.from ?? 0,
      to: window?.to ?? doc.length,
      selection: cursor < 0 ? [] : selection,
      resolve,
    }),
  };
}

const hidden = (doc: string, ms: Mark[]) =>
  ms
    .filter((m): m is Extract<Mark, { kind: "hide" }> => m.kind === "hide")
    .map((m) => doc.slice(m.from, m.to));
const lines = (ms: Mark[]) =>
  ms.filter((m): m is Extract<Mark, { kind: "line" }> => m.kind === "line").map((m) => `${m.at}:${m.cls}`);
const styles = (doc: string, ms: Mark[]) =>
  ms
    .filter((m): m is Extract<Mark, { kind: "style" }> => m.kind === "style")
    .map((m) => `${m.cls}=${doc.slice(m.from, m.to)}`);

describe("headings", () => {
  it("hides the marks and sizes the line when the cursor is elsewhere", () => {
    const { doc, marks: ms } = marks("## Title\n\ntext");
    expect(hidden(doc, ms)).toEqual(["## "]);
    expect(lines(ms)).toContain("0:cm-docs-h2");
  });
  it("shows the marks on the cursor's line, still sized", () => {
    const { doc, marks: ms } = marks("## Ti|cursor|tle\n\ntext");
    expect(hidden(doc, ms)).toEqual([]);
    expect(lines(ms)).toContain("0:cm-docs-h2");
  });
});

describe("inline styles", () => {
  it("hides emphasis marks and styles what is inside", () => {
    const { doc, marks: ms } = marks("a **bold** *it* ~~gone~~ `code` ==hi== z");
    expect(hidden(doc, ms)).toEqual(["**", "**", "*", "*", "~~", "~~", "`", "`", "==", "=="]);
    expect(styles(doc, ms)).toEqual(
      expect.arrayContaining([
        "cm-docs-strong=**bold**",
        "cm-docs-em=*it*",
        "cm-docs-strike=~~gone~~",
        "cm-docs-code-inline=`code`",
        "cm-docs-highlight=hi",
      ]),
    );
  });
  it("shows the source of the one the selection touches", () => {
    const { doc, marks: ms } = marks("a **bo|cursor|ld** *it*");
    expect(hidden(doc, ms)).toEqual(["*", "*"]);
  });
  it("leaves == inside code alone", () => {
    const { doc, marks: ms } = marks("`a ==b== c`");
    expect(styles(doc, ms).some((s) => s.startsWith("cm-docs-highlight"))).toBe(false);
  });
});

describe("links", () => {
  it("draws a wikilink as its name and says where it goes", () => {
    const { doc, marks: ms } = marks("See [[Roadmap]] now");
    expect(hidden(doc, ms)).toEqual(["[[", "]]"]);
    const link = ms.find((m) => m.kind === "link");
    expect(link).toMatchObject({ target: "Roadmap.md", unresolved: false, external: null, heading: null });
    expect(doc.slice(link!.from as number, (link as { to: number }).to)).toBe("Roadmap");
  });
  it("draws an aliased wikilink as its alias", () => {
    const { doc, marks: ms } = marks("[[Roadmap#Q1|the plan]]");
    expect(hidden(doc, ms)).toEqual(["[[Roadmap#Q1|", "]]"]);
    expect(ms.find((m) => m.kind === "link")).toMatchObject({ target: "Roadmap.md", heading: "Q1" });
  });
  it("marks a link to a note that does not exist", () => {
    const { marks: ms } = marks("[[Nope]]");
    expect(ms.find((m) => m.kind === "link")).toMatchObject({ target: "Nope", unresolved: true });
  });
  it("shows the whole source under the cursor, still a link", () => {
    const { doc, marks: ms } = marks("[[Road|cursor|map|x]]");
    expect(hidden(doc, ms)).toEqual([]);
    expect(ms.some((m) => m.kind === "link")).toBe(true);
  });
  it("draws a markdown link to a note and an external one", () => {
    const { doc, marks: ms } = marks("[plan](Roadmap.md) and [site](https://x.y/a)");
    expect(hidden(doc, ms)).toEqual(["[", "](Roadmap.md)", "[", "](https://x.y/a)"]);
    const links = ms.filter((m) => m.kind === "link");
    expect(links[0]).toMatchObject({ target: "Roadmap.md", external: null });
    expect(links[1]).toMatchObject({ external: "https://x.y/a" });
  });
  it("makes a bare url a link without hiding any of it", () => {
    const { doc, marks: ms } = marks("go to https://bare.io now");
    expect(hidden(doc, ms)).toEqual([]);
    expect(ms.find((m) => m.kind === "link")).toMatchObject({ external: "https://bare.io" });
  });
  it("finds no link or tag inside code", () => {
    const { marks: ms } = marks("`[[Roadmap]] #tag`\n\n```\n[[Roadmap]] #tag\n```\n");
    expect(ms.some((m) => m.kind === "link" || m.kind === "tag")).toBe(false);
  });
});

describe("tags, lists, tasks", () => {
  it("marks a tag", () => {
    const { doc, marks: ms } = marks("work #area/planning ok");
    const tag = ms.find((m) => m.kind === "tag") as Extract<Mark, { kind: "tag" }>;
    expect(tag.tag).toBe("area/planning");
    expect(doc.slice(tag.from, tag.to)).toBe("#area/planning");
  });
  it("draws a bullet for a list item and a checkbox for a task", () => {
    const { doc, marks: ms } = marks("- item\n- [ ] todo\n- [x] done\n");
    const bullets = ms.filter((m) => m.kind === "bullet") as Extract<Mark, { kind: "bullet" }>[];
    expect(bullets.map((b) => doc.slice(b.from, b.to))).toEqual(["-"]);
    const boxes = ms.filter((m) => m.kind === "checkbox") as Extract<Mark, { kind: "checkbox" }>[];
    expect(boxes.map((b) => [doc.slice(b.from, b.to), b.checked])).toEqual([
      ["[ ]", false],
      ["[x]", true],
    ]);
    // The task's own "- " is hidden so only the box shows.
    expect(hidden(doc, ms)).toEqual(["- ", "- "]);
  });
  it("leaves the cursor's list line as source", () => {
    const { marks: ms } = marks("- [ ] to|cursor|do\n- item\n");
    expect(ms.filter((m) => m.kind === "checkbox")).toHaveLength(0);
    expect(ms.filter((m) => m.kind === "bullet")).toHaveLength(1);
  });
});

describe("blocks", () => {
  it("marks quote lines and hides their markers", () => {
    const { doc, marks: ms } = marks("> one\n> two\n\nafter");
    expect(lines(ms)).toEqual(expect.arrayContaining(["0:cm-docs-quote", "6:cm-docs-quote"]));
    expect(hidden(doc, ms)).toEqual(["> ", "> "]);
  });
  it("marks a callout with its tone and title line", () => {
    const { doc, marks: ms } = marks("> [!warning] Careful\n> body\n\nafter");
    expect(lines(ms)).toEqual(
      expect.arrayContaining([
        "0:cm-docs-callout cm-docs-callout-warning",
        "0:cm-docs-callout-title",
        "21:cm-docs-callout cm-docs-callout-warning",
      ]),
    );
    expect(hidden(doc, ms)).toContain("[!warning] ");
    expect(lines(ms).some((l) => l.endsWith("cm-docs-quote"))).toBe(false);
  });
  it("keeps the type word as the title when none is written", () => {
    const { doc, marks: ms } = marks("> [!tip]\n> body\n");
    expect(hidden(doc, ms)).toEqual(expect.arrayContaining(["[!", "]"]));
    expect(styles(doc, ms)).toContain("cm-docs-callout-type=tip");
  });
  it("marks every line of a fenced block and hides nothing in it", () => {
    const { doc, marks: ms } = marks("```js\nconst a = `x`;\n**no**\n```\n");
    expect(lines(ms).filter((l) => l.includes("cm-docs-code"))).toHaveLength(4);
    expect(lines(ms)).toEqual(expect.arrayContaining(["0:cm-docs-code cm-docs-fence"]));
    expect(hidden(doc, ms)).toEqual([]);
  });
  it("marks frontmatter lines and reads nothing inside as markdown", () => {
    const { doc, marks: ms } = marks("---\ntitle: **x** [[Roadmap]] #t\n---\n# Real\n");
    expect(lines(ms)).toEqual(
      expect.arrayContaining(["0:cm-docs-frontmatter", "4:cm-docs-frontmatter", "32:cm-docs-frontmatter"]),
    );
    expect(ms.some((m) => m.kind === "link" || m.kind === "tag")).toBe(false);
    expect(hidden(doc, ms)).toEqual(["# "]);
  });
  it("marks a rule", () => {
    const { marks: ms } = marks("a\n\n---\n\nb");
    expect(lines(ms)).toContain("3:cm-docs-hr");
  });
});

describe("images", () => {
  it("draws an embedded image under its line and hides the source", () => {
    const { doc, marks: ms } = marks("before\n![[pic.png|300]]\nafter");
    const img = ms.find((m) => m.kind === "image");
    expect(img).toMatchObject({ path: "img/pic.png", width: 300, at: doc.indexOf("\nafter") });
    expect(hidden(doc, ms)).toEqual(["![[pic.png|300]]"]);
  });
  it("keeps drawing it while the cursor is in its source", () => {
    const { doc, marks: ms } = marks("![[pic|cursor|.png]]");
    expect(ms.some((m) => m.kind === "image")).toBe(true);
    expect(hidden(doc, ms)).toEqual([]);
  });
  it("draws a markdown image from the vault, and treats other embeds as links", () => {
    const { marks: ms } = marks("![alt](pic.png)\n\n![[doc.pdf]]\n\n![[Roadmap]]");
    expect(ms.filter((m) => m.kind === "image")).toHaveLength(1);
    expect(ms.filter((m) => m.kind === "link")).toHaveLength(2);
  });
  it("never draws a remote image", () => {
    for (const src of ["![a](https://example.com/p.png)", "![a](HTTPS://EXAMPLE.com/p.png)", "![[https://example.com/p.png]]"]) {
      expect(marks(src).marks.some((m) => m.kind === "image")).toBe(false);
    }
  });
});

describe("cost", () => {
  it("produces marks only inside the visible window", () => {
    const line = "## Heading with **bold** and [[Roadmap]] #tag\n";
    const doc = line.repeat(5000);
    const from = line.length * 2500;
    const to = from + line.length * 40;
    const ms = previewMarks({
      doc,
      tree: markdownLanguage.parser.parse(doc),
      from,
      to,
      selection: [],
      resolve,
    });
    expect(ms.length).toBeGreaterThan(40);
    expect(ms.length).toBeLessThan(40 * 12);
    for (const m of ms) {
      const at = "at" in m ? m.at : m.from;
      expect(at).toBeGreaterThanOrEqual(from - line.length);
      expect(at).toBeLessThanOrEqual(to + line.length);
    }
  });
  it("never throws on odd input", () => {
    for (const s of ["", "---", "---\n---", "[[", "![[", "> [!", "==", "`", "- [", "#", "> ", "```"]) {
      expect(() => marks(s)).not.toThrow();
    }
  });
});

describe("tables", () => {
  const TABLE = "| Metric | Value |\n|--------|-------|\n| Rate | $325/hr |\n| Users | A, B |";
  const blocks = (doc: string, cursor?: number) =>
    tableBlocks(doc, markdownLanguage.parser.parse(doc), cursor === undefined ? [] : [{ from: cursor, to: cursor }]);

  it("draws a table the cursor is not in, as whole lines", () => {
    const doc = `## Key Numbers\n\n${TABLE}\n\nAfter.`;
    const found = blocks(doc);
    expect(found).toHaveLength(1);
    expect(found[0].source).toBe(TABLE);
    expect(doc.slice(found[0].from, found[0].to)).toBe(TABLE);
    expect(blocks(doc, 3)).toHaveLength(1);
  });

  it("shows the source of the table being edited, and still draws the others", () => {
    const doc = `${TABLE}\n\ntext\n\n${TABLE}`;
    expect(blocks(doc)).toHaveLength(2);
    const inFirst = blocks(doc, 5);
    expect(inFirst).toHaveLength(1);
    expect(inFirst[0].from).toBeGreaterThan(TABLE.length);
    // The very end of a table's last line still counts as in it.
    expect(blocks(doc, TABLE.length)).toHaveLength(1);
  });

  it("is not fooled by pipes that are not a table", () => {
    expect(blocks("a | b\nc | d")).toEqual([]);
    expect(blocks("```\n" + TABLE + "\n```")).toEqual([]);
    expect(blocks("no pipes here")).toEqual([]);
    expect(blocks(`---\ntitle: x\n---\n${TABLE}`)).toHaveLength(1);
  });

  it("re-checks the cursor against tables already found, without reading the note again", () => {
    const doc = `${TABLE}\n\ntext\n\n${TABLE}`;
    const all = allTables(doc, markdownLanguage.parser.parse(doc));
    expect(all).toHaveLength(2);
    expect(tablesToDraw(all, [])).toHaveLength(2);
    expect(tablesToDraw(all, [{ from: 5, to: 5 }]).map((t) => t.from)).toEqual([all[1].from]);
    // A selection across both hides neither's source from being edited.
    expect(tablesToDraw(all, [{ from: 0, to: doc.length }])).toEqual([]);
  });

  it("knows which source line a drawn row is", () => {
    expect(tableRowLine(0)).toBe(0);
    expect(tableRowLine(1)).toBe(2);
    expect(tableRowLine(3)).toBe(4);
  });
});
