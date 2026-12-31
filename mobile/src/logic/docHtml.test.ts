import { buildDocHtml,
  plainHtml, hasMermaid, injectImage, inlineScript, installDocRules, isLocalSrc, parseDocMessage, slug, type DocTheme, type MdParser, docScript } from "./docHtml";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const MarkdownIt = require("markdown-it");
const md = (): MdParser => {
  const m = new MarkdownIt({ html: false, typographer: true });
  installDocRules(m);
  return m;
};
const theme: DocTheme = { dark: true, bg: "#000", surface: "#111", text: "#eee", textMid: "#aaa", textDim: "#666", border: "#333", accent: "#c86", code: "#222" };

describe("a chat message opened to select from", () => {
  it("can be selected across everything in it, and reaches no network", () => {
    const page = buildDocHtml({ bodyHtml: "<p>a</p><pre><code>b</code></pre>", theme, textScale: 1 });
    expect(page).toMatch(/body\{[^}]*-webkit-user-select:text/);
    expect(page).not.toMatch(/user-select:\s*none/);
    expect(page).toContain("default-src 'none'");
  });

  it("his own words are shown as he wrote them", () => {
    expect(plainHtml("a <b>\n  **c** & d")).toBe('<div class="plain">a &lt;b&gt;\n  **c** &amp; d</div>');
    expect(buildDocHtml({ bodyHtml: plainHtml("x"), theme, textScale: 1 })).toMatch(/\.plain\{white-space:pre-wrap\}/);
  });

  it("what is selected stays easy to read: the page's own two colours, swapped", () => {
    expect(buildDocHtml({ bodyHtml: "", theme, textScale: 1 })).toContain("::selection{background:#c86;color:#000}");
  });
});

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

// The page script runs in a WebView; here it runs against the few DOM calls it makes.
describe("the page script's diagrams", () => {
  const THEME = { dark: false, bg: "#fff", surface: "#eee", text: "#000", textMid: "#444", textDim: "#888", border: "#ccc", accent: "#00f", code: "#f5f5f5" };
  type El = { tag: string; className: string; textContent: string; innerHTML: string; attrs: Record<string, string>; parentNode: El | null; nextSibling: null; children: El[] } & Record<string, unknown>;
  function el(tag: string): El {
    const e = {
      tag,
      className: "",
      textContent: "",
      innerHTML: "",
      attrs: {} as Record<string, string>,
      parentNode: null as El | null,
      nextSibling: null,
      children: [] as El[],
      setAttribute(k: string, v: string) {
        e.attrs[k] = v;
      },
      insertBefore(n: El) {
        n.parentNode = e as El;
        e.children.push(n);
      },
      replaceChild(n: El, old: El) {
        n.parentNode = e as El;
        e.children[e.children.indexOf(old)] = n;
      },
    };
    return e as unknown as El;
  }
  function run(sources: string[], mermaid: unknown) {
    const body = el("body");
    const codes = sources.map((src) => {
      const pre = el("pre");
      const code = el("code");
      code.textContent = src;
      code.parentNode = pre;
      pre.parentNode = body;
      body.children.push(pre);
      return code;
    });
    const posted: string[] = [];
    const document = {
      addEventListener() {},
      createElement: el,
      getElementById: () => null,
      querySelectorAll: (q: string) => (q.includes("language-mermaid") ? codes : []),
      documentElement: { style: {} },
    };
    const window = { mermaid, ReactNativeWebView: { postMessage: (m: string) => posted.push(m) } } as Record<string, unknown>;
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function("window", "document", docScript(THEME))(window, document);
    return { body, posted };
  }

  it("names each diagram by its own position, not by how many there are", async () => {
    const mermaid = { initialize() {}, render: (id: string) => Promise.resolve({ svg: `<svg id="${id}"/>` }) };
    const { body, posted } = run(["graph TD;A-->B", "graph TD;C-->D", "graph TD;E-->F"], mermaid);
    await new Promise((r) => setTimeout(r, 0));
    const figs = body.children.filter((c) => c.className === "mermaid-diagram");
    expect(figs.map((f) => f.attrs["data-name"])).toEqual(["diagram 1", "diagram 2", "diagram 3"]);
    expect(posted.map((m) => JSON.parse(m).t)).toEqual(["ready"]);
  });

  it("says so under each fence when the diagram library did not load", () => {
    const { body } = run(["graph TD;A-->B", "graph TD;C-->D"], undefined);
    const notes = body.children.filter((c) => c.className === "mermaid-error");
    expect(notes).toHaveLength(2);
    expect(notes[0].textContent).toContain("did not load");
  });

  it("says why one diagram failed and still draws the others", async () => {
    const mermaid = {
      initialize() {},
      render: (id: string) => (id === "m1" ? Promise.reject(new Error("Parse error on line 2\nmore")) : Promise.resolve({ svg: "<svg/>" })),
    };
    const { body } = run(["nonsense", "graph TD;A-->B"], mermaid);
    await new Promise((r) => setTimeout(r, 0));
    expect(body.children.filter((c) => c.className === "mermaid-error").map((n) => n.textContent)).toEqual(["Diagram not drawn: Parse error on line 2"]);
    expect(body.children.filter((c) => c.className === "mermaid-diagram").map((f) => f.attrs["data-name"])).toEqual(["diagram 2"]);
  });
});
