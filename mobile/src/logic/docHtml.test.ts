import { buildDocHtml, hasMermaid, injectImage, inlineScript, installDocRules, isLocalSrc, parseDocMessage, slug, type DocTheme, type MdParser } from "./docHtml";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const MarkdownIt = require("markdown-it");
const md = (): MdParser => {
  const m = new MarkdownIt({ html: false, typographer: true });
  installDocRules(m);
  return m;
};
const theme: DocTheme = { dark: true, bg: "#000", surface: "#111", text: "#eee", textMid: "#aaa", textDim: "#666", border: "#333", accent: "#c86", code: "#222" };

describe("installDocRules", () => {
  it("turns file paths in prose and inline code into file links", () => {
    const out = md().render("Edited src/store.ts and `README.md:4`, see https://x.io/a.ts");
    expect(out).toContain('<a class="file-link" data-file="src/store.ts">src/store.ts</a>');
    expect(out).toContain('<a class="file-link" data-file="README.md:4"><code>README.md:4</code></a>');
    expect(out).not.toContain('data-file="a.ts"');
  });

  it("leaves code blocks and existing links alone", () => {
    const out = md().render("```\nsrc/a.ts\n```\n\n[src/b.ts](https://x.io)");
    expect(out).not.toContain("file-link");
  });

  it("never renders raw HTML or a remote image, and parks relative ones", () => {
    const out = md().render('<script>x()</script>\n\n![arch](docs/arch.png) ![t](https://evil/t.png) ![j](javascript:x)');
    expect(out).not.toContain("<script>");
    expect(out).toContain('<img data-local-src="docs/arch.png" alt="arch">');
    expect(out).toContain('<span class="img-blocked">[t]</span>');
    expect(out).not.toContain("evil");
  });

  it("gives headings anchor ids", () => {
    expect(md().render("## Getting Started!")).toContain('<h2 id="getting-started">');
    expect(slug(" Ça va, Bien ")).toBe("ça-va-bien");
  });

  it("is idempotent per instance", () => {
    const m = md();
    installDocRules(m);
    expect(m.render("a/b.ts")).toBe('<p><a class="file-link" data-file="a/b.ts">a/b.ts</a></p>\n');
  });
});

describe("page", () => {
  it("allows no network and includes the diagram library only when asked", () => {
    const page = buildDocHtml({ bodyHtml: "<p>x</p>", theme, textScale: 1.5 });
    expect(page).toContain("default-src 'none'");
    expect(page).toContain("font-size:24px");
    expect(page).not.toContain("MERMAID");
    expect(buildDocHtml({ bodyHtml: "", theme, textScale: 1, mermaidLib: "var MERMAID=1" })).toContain("var MERMAID=1");
  });

  it("cannot be closed early by a script containing </script>", () => {
    expect(inlineScript('a="</script><b>"')).toBe('<script>a="<\\/script><b>"</script>');
  });

  it("finds mermaid fences", () => {
    expect(hasMermaid("x\n```mermaid\ngraph TD\n```")).toBe(true);
    expect(hasMermaid("~~~ mermaid\n")).toBe(true);
    expect(hasMermaid("```ts\nmermaid\n```")).toBe(false);
  });

  it("escapes what it injects", () => {
    expect(injectImage('a"b.png', null)).toBe('window.__conduit&&window.__conduit.image("a\\"b.png",null);true;');
  });

  it("classifies local image paths", () => {
    expect(isLocalSrc("a.png")).toBe(true);
    expect(isLocalSrc("//cdn/a.png")).toBe(false);
    expect(isLocalSrc("data:image/png;base64,x")).toBe(false);
  });
});

describe("parseDocMessage", () => {
  it("accepts only the known shapes", () => {
    expect(parseDocMessage('{"t":"file","token":"a.ts"}')).toEqual({ t: "file", token: "a.ts" });
    expect(parseDocMessage('{"t":"ready","images":["a.png",3]}')).toEqual({ t: "ready", images: ["a.png"] });
    expect(parseDocMessage('{"t":"image","data":"data:image/png;base64,AA","name":"d"}')).toEqual({ t: "image", data: "data:image/png;base64,AA", name: "d" });
    expect(parseDocMessage('{"t":"image","data":"data:image/svg+xml,<svg>"}')).toBeNull();
    expect(parseDocMessage('{"t":"nav"}')).toBeNull();
    expect(parseDocMessage("not json")).toBeNull();
  });
});
