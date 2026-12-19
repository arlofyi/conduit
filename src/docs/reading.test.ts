// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"disableIframePageLoading": true, "disableJavaScriptEvaluation": true, "disableCSSFileLoading": true}}
//
// A note is the user's own file, but it may have been written by an agent or pulled from
// anywhere, and it is drawn inside a webview with Tauri IPC in reach. The sanitizer is
// the boundary; these tests pin what reaches the DOM.

import { describe, expect, it } from "vitest";
import { CALLOUT_TYPES, parseProperties, renderNote, type ReadingContext } from "./reading";

const ctx: ReadingContext = {
  path: "Notes/Here.md",
  files: ["Notes/Here.md", "Roadmap.md", "Notes/Other.md", "img/pic.png", "doc.pdf", "100% done 🙂.md"],
  aliases: { "Roadmap.md": ["The Plan"] },
};

function dom(html: string): HTMLElement {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
}

describe("links", () => {
  it("draws a resolved wikilink with its target and no href", () => {
    const a = dom(renderNote("See [[Roadmap]].", ctx)).querySelector("a.docs-link")!;
    expect(a.getAttribute("data-vault-target")).toBe("Roadmap.md");
    expect(a.getAttribute("data-unresolved")).toBe("false");
    expect(a.hasAttribute("href")).toBe(false);
    expect(a.textContent).toBe("Roadmap");
  });

  it("labels with the alias, and with the heading when there is one", () => {
    expect(dom(renderNote("[[Roadmap|the plan]]", ctx)).querySelector("a")!.textContent).toBe("the plan");
    const a = dom(renderNote("[[Roadmap#Q1]]", ctx)).querySelector("a")!;
    expect(a.textContent).toBe("Roadmap > Q1");
    expect(a.getAttribute("data-heading")).toBe("Q1");
    const same = dom(renderNote("[[#Details]]", ctx)).querySelector("a")!;
    expect(same.getAttribute("data-vault-target")).toBe("Notes/Here.md");
    expect(same.textContent).toBe("Details");
  });

  it("resolves through an alias and relative to the note", () => {
    expect(dom(renderNote("[[the plan]]", ctx)).querySelector("a")!.getAttribute("data-vault-target")).toBe("Roadmap.md");
    expect(dom(renderNote("[[Other]]", ctx)).querySelector("a")!.getAttribute("data-vault-target")).toBe("Notes/Other.md");
  });

  it("marks a link to a note that does not exist", () => {
    const a = dom(renderNote("[[Nope]]", ctx)).querySelector("a.docs-link")!;
    expect(a.getAttribute("data-unresolved")).toBe("true");
    expect(a.getAttribute("data-vault-target")).toBe("Nope");
  });

  it("treats a scheme-less markdown link as a vault link", () => {
    const a = dom(renderNote("[plan](Roadmap.md#Q1)", ctx)).querySelector("a.docs-link")!;
    expect(a.getAttribute("data-vault-target")).toBe("Roadmap.md");
    expect(a.getAttribute("data-heading")).toBe("Q1");
    expect(a.textContent).toBe("plan");
    expect(a.hasAttribute("href")).toBe(false);
  });

  it("keeps an external link external", () => {
    const a = dom(renderNote("[site](https://example.com/x)", ctx)).querySelector("a")!;
    expect(a.getAttribute("href")).toBe("https://example.com/x");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noreferrer");
    expect(a.classList.contains("docs-link")).toBe(false);
  });

  it("does not link inside code", () => {
    expect(renderNote("`[[Roadmap]]`", ctx)).not.toContain("data-vault-target");
    expect(renderNote("```\n[[Roadmap]] #tag ==x==\n```", ctx)).not.toMatch(/data-vault-target|docs-tag|<mark>/);
  });

  it("renders a note with odd name characters", () => {
    const a = dom(renderNote("[[100% done 🙂]]", ctx)).querySelector("a.docs-link")!;
    expect(a.getAttribute("data-unresolved")).toBe("false");
    expect(a.getAttribute("data-vault-target")).toBe("100% done 🙂.md");
  });
});

describe("embeds", () => {
  it("draws an image embed with no src and its width", () => {
    const img = dom(renderNote("![[pic.png|300]]", ctx)).querySelector("img.docs-embed-img")!;
    expect(img.getAttribute("data-vault-asset")).toBe("img/pic.png");
    expect(img.getAttribute("width")).toBe("300");
    expect(img.hasAttribute("src")).toBe(false);
  });

  it("draws a markdown image from the vault the same way", () => {
    const img = dom(renderNote("![alt](../img/pic.png)", ctx)).querySelector("img.docs-embed-img")!;
    expect(img.getAttribute("data-vault-asset")).toBe("img/pic.png");
    expect(img.getAttribute("alt")).toBe("alt");
  });

  it("parks a remote image, markdown or raw HTML", () => {
    for (const src of ["![a](https://example.com/p.png)", '<img src="https://example.com/p.png">']) {
      const img = dom(renderNote(src, ctx)).querySelector("img")!;
      expect(img.hasAttribute("src")).toBe(false);
      expect(img.getAttribute("data-remote-src")).toBe("https://example.com/p.png");
      expect(img.hasAttribute("data-vault-asset")).toBe(false);
    }
  });

  it("parks a remote image whose address carries characters the browser drops", () => {
    for (const src of ["![a](<ht\ttp://example.com/p.png>)", '<img src="ht&#9;tps://example.com/p.png">',
      '<img src="&#1;https://example.com/p.png">']) {
      const img = dom(renderNote(src, ctx)).querySelector("img");
      expect(img?.hasAttribute("src") ?? false, src).toBe(false);
    }
  });

  it("never loads a protocol-relative image", () => {
    const img = dom(renderNote('<img src="//example.com/a.png">', ctx)).querySelector("img");
    expect(img?.hasAttribute("src") ?? false).toBe(false);
  });

  it("draws a note embed as a slot for the reader to fill", () => {
    const d = dom(renderNote("![[Roadmap#Q1]]", ctx)).querySelector(".docs-embed-note")!;
    expect(d.getAttribute("data-vault-embed")).toBe("Roadmap.md");
    expect(d.getAttribute("data-heading")).toBe("Q1");
    const b = dom(renderNote("![[Roadmap#^abc]]", ctx)).querySelector(".docs-embed-note")!;
    expect(b.getAttribute("data-block")).toBe("abc");
  });

  it("links to an embedded file it cannot draw", () => {
    const a = dom(renderNote("![[doc.pdf]]", ctx)).querySelector("a.docs-link")!;
    expect(a.getAttribute("data-vault-target")).toBe("doc.pdf");
  });

  it("says when an embed points at nothing", () => {
    expect(dom(renderNote("![[missing.png]]", ctx)).querySelector(".docs-embed-missing")!.textContent).toBe("missing.png");
  });
});

describe("obsidian marks", () => {
  it("draws tags", () => {
    const tags = dom(renderNote("Work on #planning and #area/work", ctx)).querySelectorAll("a.docs-tag");
    expect(tags).toHaveLength(2);
    expect(tags[1].getAttribute("data-tag")).toBe("area/work");
    expect(tags[1].textContent).toBe("#area/work");
  });

  it("does not make a tag of a number, a mid-word hash or a heading marker", () => {
    const html = renderNote("# Title\n\nIssue #123 and a#b", ctx);
    expect(html).not.toContain("docs-tag");
    expect(dom(html).querySelector("h1")!.textContent).toBe("Title");
  });

  it("draws highlights and drops comments", () => {
    const html = renderNote("a ==bright== b %%hidden%% c", ctx);
    expect(dom(html).querySelector("mark")!.textContent).toBe("bright");
    expect(html).not.toContain("hidden");
  });

  it("draws task items as inert checkboxes", () => {
    const boxes = dom(renderNote("- [x] done\n- [ ] todo", ctx)).querySelectorAll("input");
    expect(boxes).toHaveLength(2);
    expect(boxes[0].getAttribute("type")).toBe("checkbox");
    expect(boxes[0].hasAttribute("disabled")).toBe(true);
    expect(boxes[0].hasAttribute("checked")).toBe(true);
    expect(boxes[1].hasAttribute("checked")).toBe(false);
  });
});

describe("callouts", () => {
  it("draws a plain callout with its type and title", () => {
    const c = dom(renderNote("> [!warning] Careful now\n> Body **text** [[Roadmap]]", ctx)).querySelector(".docs-callout")!;
    expect(c.tagName).toBe("DIV");
    expect(c.getAttribute("data-callout")).toBe("warning");
    expect(c.querySelector(".docs-callout-title")!.textContent).toBe("Careful now");
    expect(c.querySelector("strong")!.textContent).toBe("text");
    expect(c.querySelector("a.docs-link")).not.toBeNull();
  });

  it("uses the type as the title when none is given", () => {
    const c = dom(renderNote("> [!tip]\n> Body", ctx)).querySelector(".docs-callout")!;
    expect(c.querySelector(".docs-callout-title")!.textContent).toBe("Tip");
  });

  it("draws foldable callouts open or closed", () => {
    const open = dom(renderNote("> [!note]+ T\n> B", ctx)).querySelector("details.docs-callout")!;
    expect(open.hasAttribute("open")).toBe(true);
    expect(open.querySelector("summary")!.textContent).toBe("T");
    const closed = dom(renderNote("> [!note]- T\n> B", ctx)).querySelector("details.docs-callout")!;
    expect(closed.hasAttribute("open")).toBe(false);
  });

  it("maps aliases to a known tone and leaves an unknown type neutral", () => {
    expect(CALLOUT_TYPES.caution.tone).toBe(CALLOUT_TYPES.warning.tone);
    expect(CALLOUT_TYPES.error.tone).toBe(CALLOUT_TYPES.danger.tone);
    const c = dom(renderNote("> [!Made-Up] X\n> B", ctx)).querySelector(".docs-callout")!;
    expect(c.getAttribute("data-callout")).toBe("made-up");
  });

  it("leaves an ordinary quote a quote", () => {
    const el = dom(renderNote("> just a quote", ctx));
    expect(el.querySelector("blockquote")).not.toBeNull();
    expect(el.querySelector(".docs-callout")).toBeNull();
  });
});

describe("properties", () => {
  it("parses simple frontmatter", () => {
    expect(parseProperties('title: "My note"\ntags: [a, b]\naliases:\n  - One\n  - Two\ndone: true\nempty:')).toEqual([
      ["title", ["My note"]],
      ["tags", ["a", "b"]],
      ["aliases", ["One", "Two"]],
      ["done", ["true"]],
      ["empty", []],
    ]);
  });

  it("gives up on anything it does not understand", () => {
    expect(parseProperties("a:\n  nested:\n    deep: 1")).toBeNull();
    expect(parseProperties(": : :")).toBeNull();
  });

  it("draws frontmatter as a table before the body, and not as text", () => {
    const el = dom(renderNote("---\ntitle: Hello\ntags: [x]\n---\n# Body", ctx));
    const rows = el.querySelectorAll("table.docs-props tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("title");
    expect(rows[0].textContent).toContain("Hello");
    expect(el.querySelector("h1")!.textContent).toBe("Body");
    expect(el.textContent).not.toContain("---");
  });

  it("shows frontmatter it cannot parse as source", () => {
    const el = dom(renderNote("---\na:\n  b:\n    c: 1\n---\nBody", ctx));
    expect(el.querySelector("pre.docs-props-raw")!.textContent).toContain("c: 1");
    expect(el.querySelector("table.docs-props")).toBeNull();
  });
});

describe("safety", () => {
  it("never emits a script or an event handler", () => {
    const html = renderNote(
      `<script>x</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">j</a>[[a|<b onclick=x>y</b>]] > [!note] <img src=x onerror=1>`,
      ctx,
    );
    expect(html).not.toMatch(/<script|onerror|onclick|javascript:/i);
  });

  it("escapes link labels and targets", () => {
    const el = dom(renderNote('[[Nope"><img src=x>|<i>x</i>]]', ctx));
    expect(el.querySelector("i")).toBeNull();
    expect(el.querySelector("a.docs-link")!.textContent).toBe("<i>x</i>");
    expect(el.querySelector("img")).toBeNull();
  });

  it("escapes property values", () => {
    const el = dom(renderNote("---\ntitle: <img src=x onerror=1>\n---\n", ctx));
    expect(el.querySelector("table.docs-props img")).toBeNull();
    expect(el.querySelector("table.docs-props")!.textContent).toContain("<img");
  });

  it("drops iframes and forms a note carries", () => {
    const html = renderNote('<iframe src="https://x.y"></iframe><form><input name=a></form>ok', ctx);
    expect(html).not.toMatch(/<iframe|<form/i);
    expect(html).toContain("ok");
  });

  it("does not throw on odd input", () => {
    for (const s of ["", "---", "---\n---", "[[", "![[", "> [!", "==", "%%", "#", "\ufeff# T", "[".repeat(2000)]) {
      expect(() => renderNote(s, ctx)).not.toThrow();
    }
  });
});

describe("diagrams", () => {
  it("a mermaid fence reaches the reader as a code block the diagram renderer finds", () => {
    const el = dom(renderNote("```mermaid\ngraph TD\n  A --> B\n```", ctx));
    const code = el.querySelector("pre > code.language-mermaid");
    expect(code?.textContent).toContain("A --> B");
  });
});
