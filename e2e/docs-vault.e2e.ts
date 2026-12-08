import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Docs against the REAL window: attach a vault, browse it, read a note with Obsidian
 * syntax, follow a link, search, edit a note and read the file back, create a note, and
 * see a change made outside Conduit.
 *
 * The vault is a fresh `mkdtemp` folder that this spec attaches by command, so the app
 * never reads the developer's own vault here (Obsidian's registry is only consulted when
 * Docs opens with nothing attached). Nothing in it is a git checkout and no agent runs.
 */

const invoke = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
  browser.execute(
    (c: string, a: Record<string, unknown> | undefined) => (window as any).__TAURI__.core.invoke(c, a),
    cmd,
    args,
  ) as Promise<T>;

const count = (sel: string) =>
  browser.execute((s: string) => document.querySelectorAll(s).length, sel) as Promise<number>;

const textOf = (sel: string) =>
  browser.execute((s: string) => document.querySelector(s)?.textContent ?? null, sel) as Promise<string | null>;

const waitFor = (fn: () => Promise<boolean>, msg: string, timeout = 15_000) =>
  browser.waitUntil(fn, { timeout, timeoutMsg: msg, interval: 200 });

const domClick = (sel: string, text?: string) =>
  browser.execute(
    (s: string, t: string | undefined) => {
      const el = Array.from(document.querySelectorAll(s)).find(
        (e) => t == null || (e.textContent ?? "").trim() === t,
      ) as HTMLElement | undefined;
      el?.click();
      return !!el;
    },
    sel,
    text,
  ) as Promise<boolean>;

/** Pick an entry of the Live Preview / Source / Reading menu for the open note. */
const setMode = async (label: string) => {
  await domClick(".docs-mode");
  await waitFor(async () => (await count(".docs-menu button")) >= 3, "the mode menu did not open");
  const picked = await browser.execute((l: string) => {
    const el = Array.from(document.querySelectorAll(".docs-menu button")).find((b) =>
      (b.textContent ?? "").trim().endsWith(l),
    ) as HTMLElement | undefined;
    el?.click();
    return !!el;
  }, label);
  expect(picked).toBe(true);
  await waitFor(async () => ((await textOf(".docs-mode")) ?? "").startsWith(label), `the note did not switch to ${label}`);
};

/** The text CodeMirror is showing for the visible note. */
const editorText = () =>
  browser.execute(() => {
    const host = Array.from(document.querySelectorAll(".docs-editor")).find(
      (e) => (e as HTMLElement).style.display !== "none",
    );
    return host?.querySelector(".cm-content")?.textContent ?? "";
  }) as Promise<string>;

const treeNames = () =>
  browser.execute(() =>
    Array.from(document.querySelectorAll(".docs-tree-row .docs-tree-name")).map((e) => e.textContent ?? ""),
  ) as Promise<string[]>;

/** A 1x1 PNG. */
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const shot = async (name: string) => {
  const dir = process.env.DOCS_E2E_SHOTS;
  if (dir) await browser.saveScreenshot(join(dir, `${name}.png`));
};

describe("Docs vault", () => {
  let vault: string;

  before(async () => {
    vault = mkdtempSync(join(tmpdir(), "conduit-e2e-vault-"));
    mkdirSync(join(vault, ".obsidian"));
    mkdirSync(join(vault, "Projects"));
    mkdirSync(join(vault, "img"));
    writeFileSync(join(vault, "img", "pic.png"), PIXEL);
    writeFileSync(
      join(vault, "Alpha.md"),
      [
        "---",
        "tags: [topic]",
        "aliases: [First]",
        "---",
        "# Alpha heading",
        "",
        "See [[Beta]] and #inline, then [[Missing note]].",
        "",
        "> [!tip] A hint",
        "> Callout body.",
        "",
        "- [x] done",
        "- [ ] todo",
        "",
        "![[pic.png]]",
        "",
        "![[Beta#Part two]]",
        "",
      ].join("\n"),
    );
    writeFileSync(join(vault, "Beta.md"), "# Beta heading\n\nBack to [[First]].\n\n## Part two\n\nEmbedded words.\n");
    writeFileSync(join(vault, "Projects", "Gamma.md"), "Gamma mentions a needle.\n");
    await waitFor(
      () => browser.execute(() => !!(window as any).__TAURI__?.core) as Promise<boolean>,
      "the Tauri bridge never appeared",
    );
    await invoke("vault_attach", { path: vault });
  });

  it("opens the attached vault and lists it as a tree", async () => {
    expect(await domClick(".nav-rows button", "Docs")).toBe(true);
    await waitFor(async () => (await count(".docs-tree-row")) >= 4, "the vault tree never drew");
    expect(await treeNames()).toEqual(["img", "Projects", "Alpha", "Beta"]);
    expect(await textOf(".docs-vault-count")).toBe("3 notes");
    await shot("1-tree");
  });

  it("draws a note with Obsidian syntax", async () => {
    await domClick(".docs-tree-row", "Alpha");
    await waitFor(async () => (await textOf(".docs-crumb-name")) === "Alpha", "the note never opened");
    // A note opens in the editor. Reading is the drawn page; the tab keeps the mode, so the
    // notes opened in this tab below are drawn too.
    await setMode("Reading");
    await waitFor(async () => (await textOf(".docs-note h1")) === "Alpha heading", "the note never drew");
    expect(await count(".docs-note table.docs-props tr")).toBe(2);
    // (The embedded section further down adds its own header link to Beta.)
    expect(
      await count('.docs-note a.docs-link[data-vault-target="Beta.md"][data-unresolved="false"]:not(.docs-embed-title)'),
    ).toBe(1);
    expect(await count('.docs-note a.docs-link[data-unresolved="true"]')).toBe(1);
    expect(await count('.docs-note a.docs-tag[data-tag="inline"]')).toBe(1);
    expect(await count('.docs-note .docs-callout[data-callout="tip"]')).toBe(1);
    expect(await count(".docs-note input[type=checkbox]")).toBe(2);
    // The image is filled in from the vault after the note draws; the content security
    // policy applies in this build, so a blocked image would never get here.
    await waitFor(
      () =>
        browser.execute(() => {
          const img = document.querySelector(".docs-note img.docs-embed-img") as HTMLImageElement | null;
          return !!img && img.complete && img.naturalWidth === 1;
        }) as Promise<boolean>,
      "the embedded image never loaded",
    );
    await waitFor(
      async () => ((await textOf(".docs-note .docs-embed-body")) ?? "").includes("Embedded words."),
      "the embedded note section never filled",
    );
    expect((await textOf(".docs-note .docs-embed-body")) ?? "").not.toContain("Back to");
    await shot("2-note");
  });

  it("follows a link, and shows where a note is linked from", async () => {
    await domClick('.docs-note a.docs-link[data-vault-target="Beta.md"]:not(.docs-embed-title)');
    await waitFor(async () => (await textOf(".docs-crumb-name")) === "Beta", "the link did not open Beta");
    // Beta links to Alpha through its alias; Alpha links (and embeds) Beta.
    await waitFor(
      async () => (await count('.docs-note a.docs-link[data-vault-target="Alpha.md"]')) === 1,
      "Beta's link back to Alpha never drew",
    );
    expect(((await textOf(".docs-noteside")) ?? "").includes("Alpha")).toBe(true);
    await domClick(".docs-nav[aria-label=Back]");
    await waitFor(async () => (await textOf(".docs-crumb-name")) === "Alpha", "Back did not return to Alpha");
  });

  it("searches every note", async () => {
    await domClick(".docs-side-tabs button", "Search");
    await waitFor(async () => (await count(".docs-search-input")) === 1, "the search tab never drew");
    const input = await $(".docs-search-input");
    await input.setValue("needle");
    await waitFor(async () => (await count(".docs-hit")) === 1, "search found nothing");
    expect(((await textOf(".docs-hit-name")) ?? "").startsWith("Gamma")).toBe(true);
    expect(await textOf(".docs-hit-line")).toBe("Gamma mentions a needle.");
    await domClick(".docs-side-tabs button", "Tags");
    await waitFor(async () => (await count(".docs-tag-row")) === 2, "tags never listed");
    await domClick(".docs-side-tabs button", "Files");
  });

  it("edits a note, saves it by itself, and follows a change made outside", async () => {
    const file = join(vault, "Beta.md");
    const before = readFileSync(file, "utf8");
    await domClick(".docs-tree-row", "Beta");
    await waitFor(async () => (await textOf(".docs-crumb-name")) === "Beta", "Beta did not open");
    await setMode("Live Preview");
    await waitFor(async () => (await editorText()).includes("Beta heading"), "the editor never showed the note");
    // Type the way a person does: into the focused editor, at its cursor.
    const typed = await browser.execute(() => {
      const host = Array.from(document.querySelectorAll(".docs-editor")).find(
        (e) => (e as HTMLElement).style.display !== "none",
      );
      const content = host?.querySelector(".cm-content") as HTMLElement | null;
      if (!content) return false;
      content.focus();
      return document.execCommand("insertText", false, "Typed in Conduit. ");
    });
    expect(typed).toBe(true);
    await waitFor(
      async () => readFileSync(file, "utf8").includes("Typed in Conduit. "),
      "the edit was never saved to the file",
      12_000,
    );
    // Nothing but the typed words changed: same line ends, same everything else.
    expect(readFileSync(file, "utf8").replace("Typed in Conduit. ", "")).toBe(before);
    expect(await count(".docs-bar")).toBe(0);

    // With no unsaved edits, a change made by another program replaces what is shown.
    writeFileSync(file, "# Beta heading\n\nRewritten outside.\n\n## Part two\n\nEmbedded words.\n");
    await waitFor(async () => (await editorText()).includes("Rewritten outside."), "the outside change never showed", 20_000);
    expect(await count(".docs-bar")).toBe(0);
    await shot("4-editor");
  });

  it("creates a note as a real file", async () => {
    await domClick(".docs-tree-foot button", "+ note");
    await waitFor(async () => existsSync(join(vault, "Untitled.md")), "no Untitled.md on disk");
    expect(readFileSync(join(vault, "Untitled.md"), "utf8")).toBe("");
    await waitFor(async () => (await count(".docs-rename")) === 1, "the new note was not offered for renaming");
    await browser.keys("Escape");
    await waitFor(async () => (await treeNames()).includes("Untitled"), "the new note is not in the tree");
  });

  it("moves a deleted note to the vault's own trash", async () => {
    const to = await invoke<string>("vault_trash", { path: "Untitled.md" });
    expect(to).toBe(".trash/Untitled.md");
    expect(existsSync(join(vault, ".trash", "Untitled.md"))).toBe(true);
    await waitFor(async () => !(await treeNames()).includes("Untitled"), "the trashed note is still in the tree");
  });

  it("notices a note written outside Conduit", async () => {
    writeFileSync(join(vault, "Outside.md"), "written by another app\n");
    await waitFor(async () => (await treeNames()).includes("Outside"), "the outside note never appeared", 20_000);
  });

  it("refuses a path that leaves the vault", async () => {
    const outcome = await browser.execute(async () => {
      const inv = (window as any).__TAURI__.core.invoke;
      const tries: [string, Record<string, unknown>][] = [
        ["vault_read", { path: "../outside.md" }],
        ["vault_read", { path: ".obsidian/app.json" }],
        ["vault_trash", { path: "../x" }],
        ["vault_rename", { from: "Alpha.md", to: "../Alpha.md" }],
      ];
      const out: string[] = [];
      for (const [cmd, args] of tries) {
        try {
          await inv(cmd, args);
          out.push("allowed");
        } catch {
          out.push("refused");
        }
      }
      return out;
    });
    expect(outcome).toEqual(["refused", "refused", "refused", "refused"]);
    expect(existsSync(join(vault, "Alpha.md"))).toBe(true);
  });

  it("opens a note by name with the quick switcher", async () => {
    await browser.execute(() =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "o", metaKey: true, bubbles: true, cancelable: true })),
    );
    await waitFor(async () => (await count(".palette-input")) === 1, "the quick switcher did not open");
    const input = await $(".palette-input");
    await input.setValue("gam");
    await waitFor(async () => ((await textOf(".palette-row.selected")) ?? "").startsWith("Gamma"), "Gamma not ranked first");
    await browser.keys("Enter");
    await waitFor(async () => (await textOf(".docs-crumb-name")) === "Gamma", "the switcher did not open Gamma");
    await shot("3-gamma");
  });

  it("draws the vault as a graph and opens a note from it", async () => {
    await domClick(".docs-graph-open");
    await waitFor(async () => (await textOf(".docs-crumb-name")) === "Graph", "the graph tab did not open");
    const canvas = ".docs-graph:not(.compact) .docs-graph-canvas";
    // Alpha, Beta, Gamma, Outside, and the note Alpha links to that does not exist.
    await waitFor(
      () =>
        browser.execute((sel: string) => {
          const c = document.querySelector(sel) as HTMLCanvasElement | null;
          return c?.dataset.nodes === "5" && c.dataset.idle === "true";
        }, canvas) as Promise<boolean>,
      "the graph never settled with its five nodes",
      30_000,
    );
    await shot("5-graph");
    // Something was painted: the canvas is not blank.
    const painted = await browser.execute((sel: string) => {
      const c = document.querySelector(sel) as HTMLCanvasElement;
      const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) return true;
      return false;
    }, canvas);
    expect(painted).toBe(true);
    // Click the node for Beta, where the graph says it is.
    const clicked = await browser.execute((sel: string) => {
      const c = document.querySelector(sel) as HTMLCanvasElement & { nodeScreen?: (id: string) => [number, number] | null };
      const at = c.nodeScreen?.("Beta.md");
      if (!at) return false;
      const init = { clientX: at[0], clientY: at[1], button: 0, bubbles: true, pointerId: 1 };
      c.dispatchEvent(new PointerEvent("pointerdown", init));
      c.dispatchEvent(new PointerEvent("pointerup", init));
      return true;
    }, canvas);
    expect(clicked).toBe(true);
    await waitFor(async () => (await textOf(".docs-crumb-name")) === "Beta", "clicking a node did not open its note");
    // Beside the note, its own small graph: Beta and the one note that links to it.
    await waitFor(
      () =>
        browser.execute(() => {
          const c = document.querySelector(".docs-graph.compact .docs-graph-canvas") as HTMLCanvasElement | null;
          return c?.dataset.nodes === "2";
        }) as Promise<boolean>,
      "the note's own graph never drew",
    );
    await shot("6-local-graph");
  });

  it("draws a table as a table in Live Preview, and shows its source when clicked", async () => {
    writeFileSync(
      join(vault, "Numbers.md"),
      "## Key Numbers\n\n| Metric | Value |\n|--------|-------|\n| Billing rate | **$325**/hr |\n| Sees | [[Alpha]] |\n\nAfter the table.\n",
    );
    await waitFor(async () => (await treeNames()).includes("Numbers"), "the new note never appeared", 20_000);
    await domClick(".docs-tree-row", "Numbers");
    await waitFor(async () => (await textOf(".docs-crumb-name")) === "Numbers", "Numbers did not open");
    await setMode("Live Preview");
    const table = ".docs-editor:not([style*='display: none']) .cm-docs-table table";
    await waitFor(async () => (await count(table)) === 1, "the table was not drawn");
    const drawn = await browser.execute((sel: string) => {
      const t = document.querySelector(sel) as HTMLTableElement;
      return {
        head: Array.from(t.querySelectorAll("th")).map((c) => c.textContent),
        rows: t.querySelectorAll("tbody tr").length,
        bold: t.querySelector("td strong")?.textContent ?? null,
        link: t.querySelector("td a.docs-link")?.getAttribute("data-vault-target") ?? null,
      };
    }, table);
    expect(drawn).toEqual({ head: ["Metric", "Value"], rows: 2, bold: "$325", link: "Alpha.md" });
    // The raw pipes are not on screen while the table is drawn.
    expect(await editorText()).not.toContain("|--------|");
    await shot("7-table");
    // Clicking a cell is how the table is edited: the source comes back.
    await browser.execute((sel: string) => {
      const cell = document.querySelector(`${sel} tbody tr td`) as HTMLElement;
      cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    }, table);
    await waitFor(async () => (await count(table)) === 0, "clicking the table did not show its source");
    // (Bold and link marks stay hidden on the rows the cursor is not on, as everywhere.)
    const source = await editorText();
    expect(source).toContain("|--------|-------|");
    expect(source).toContain("| Billing rate |");
    // Nothing was written by looking.
    expect(readFileSync(join(vault, "Numbers.md"), "utf8")).toContain("|--------|-------|");
  });
});
