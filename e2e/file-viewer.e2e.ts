import { showSessionRow } from "./sidebar";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * File links and viewers, in the real window: a Markdown file opens formatted with its own
 * picture and a drawn Mermaid diagram, the diagram opens in the viewer, a link to another
 * file opens that file, and a file name in the rich chat view opens the file it names --
 * found by its loose name (`store.ts` -> `src/store.ts`).
 *
 * Hermetic like ide-review: the session runs under an ACCOUNT whose config dir is a temp
 * directory holding a hand-written transcript, and the project is a fresh non-git
 * `mkdtemp` dir (see CLAUDE.md, "Testing reality").
 */

type Session = { id: string; name: string };
type Project = { id: string; name: string; sessions: Session[] };

const invoke = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
  browser.execute(
    (c: string, a: Record<string, unknown> | undefined) =>
      (window as any).__TAURI__.core.invoke(c, a),
    cmd,
    args,
  ) as Promise<T>;

const emit = (event: string, payload: unknown): Promise<void> =>
  browser.execute(
    (e: string, p: unknown) => (window as any).__TAURI__.event.emit(e, p),
    event,
    payload,
  ) as Promise<void>;

const count = (selector: string): Promise<number> =>
  browser.execute((sel: string) => document.querySelectorAll(sel).length, selector) as Promise<
    number
  >;

const activeTabText = (): Promise<string> =>
  browser.execute(
    () => Array.from(document.querySelectorAll(".tab.active")).map((t) => t.textContent ?? "").join("|"),
  ) as Promise<string>;

/** Open this spec's own session (other specs' sessions share the sidebar). */
const openSession = async (sessionName: string): Promise<void> => {
  await showSessionRow(sessionName);
  await browser.execute((n: string) => {
    const row = Array.from(document.querySelectorAll(".session-row")).find((r) =>
      (r.textContent ?? "").includes(n),
    ) as HTMLElement | undefined;
    if (!row) throw new Error(`no session row named ${n}`);
    row.click();
  }, sessionName);
};

const clickFirst = (selector: string): Promise<void> =>
  browser.execute((sel: string) => {
    const el = document.querySelector(sel) as HTMLElement | null;
    if (!el) throw new Error(`nothing matches ${sel}`);
    el.click();
  }, selector) as Promise<void>;

// A 1x1 PNG.
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

describe("file links and viewers", () => {
  const name = "file-viewer-project";
  let projectDir: string;
  let project: Project;
  let session: Session;

  before(async () => {
    const root = mkdtempSync(join(tmpdir(), "conduit-e2e-files-"));
    projectDir = join(root, name);
    mkdirSync(join(projectDir, "docs", "img"), { recursive: true });
    mkdirSync(join(projectDir, "src"), { recursive: true });
    writeFileSync(join(projectDir, "src", "store.ts"), "export const x = 1;\n");
    writeFileSync(join(projectDir, "docs", "img", "dot.png"), PIXEL);
    writeFileSync(
      join(projectDir, "docs", "guide.md"),
      [
        "# Guide",
        "",
        "![dot](img/dot.png)",
        "",
        "```mermaid",
        "graph TD",
        "  A[Start] --> B[Done]",
        "```",
        "",
        "See [the store](../src/store.ts).",
        "",
      ].join("\n"),
    );

    const config = join(root, "claude-config");
    const transcripts = join(config, "projects", projectDir.replace(/[^A-Za-z0-9]/g, "-"));
    mkdirSync(transcripts, { recursive: true });

    project = await invoke<Project>("add_project", { path: projectDir });
    const account = await invoke<{ id: string }>("add_account", { label: "E2E", configDir: config });
    session = await invoke<Session>("add_session", {
      projectId: project.id,
      name: "Linker",
      useWorktree: false,
      agent: "claude",
      role: null,
      mcpServers: null,
      model: null,
    });
    await invoke("set_session_account", { sessionId: session.id, accountId: account.id });
    await invoke("stop_session", { sessionId: session.id });
    writeFileSync(
      join(transcripts, `${session.id}.jsonl`),
      JSON.stringify({
        type: "user",
        origin: { kind: "human" },
        message: { role: "user", content: "where is it?" },
      }) +
        "\n" +
        JSON.stringify({
          type: "assistant",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "It lives in `store.ts`, see also https://example.com/a.ts" }],
          },
        }) +
        "\n",
    );

    // The rich session view is opt-in; turn it on before the reload picks everything up.
    await browser.execute(() => localStorage.setItem("conduit.richSessionView", "1"));
    await browser.execute(() => location.reload());
    await browser.waitUntil(async () => (await count(".session-row")) > 0, {
      timeout: 20_000,
      timeoutMsg: "the session row never appeared",
    });
  });

  it("opens Markdown formatted, with its picture and a drawn diagram", async () => {
    // The editor shows the SELECTED project's layout; opening its session selects it.
    await openSession("Linker");
    await browser.waitUntil(async () => (await count(".tab")) > 0, {
      timeout: 10_000,
      timeoutMsg: "selecting the session opened no tab",
    });
    await emit("app-open-file", { projectId: project.id, path: join(projectDir, "docs", "guide.md") });
    await $(".md-preview h1").waitForExist({ timeout: 15_000 });
    await browser.waitUntil(async () => (await count(".md-preview img[src^='data:image/png']")) === 1, {
      timeout: 10_000,
      timeoutMsg: "the document's own picture never loaded",
    });
    await browser.waitUntil(async () => (await count(".md-preview .mermaid-diagram svg")) === 1, {
      timeout: 20_000,
      timeoutMsg: "the Mermaid diagram was never drawn",
    });
  });

  it("opens the diagram in the viewer and closes it with Esc", async () => {
    await clickFirst(".md-preview .mermaid-diagram");
    await $(".lightbox img").waitForExist({ timeout: 5_000 });
    // "Save PNG" draws the diagram on a canvas. WebKit taints a canvas that drew a
    // foreignObject, so this is what htmlLabels:false buys: the export must not throw.
    const png = (await browser.executeAsync((done: (r: string) => void) => {
      const svg = document.querySelector(".md-preview .mermaid-diagram svg")!.outerHTML;
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement("canvas");
          c.width = 200;
          c.height = 200;
          c.getContext("2d")!.drawImage(img, 0, 0, 200, 200);
          done(c.toDataURL("image/png").slice(0, 22));
        } catch (e) {
          done(`threw: ${String(e)}`);
        }
      };
      img.onerror = () => done("the SVG did not load as an image");
      img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
    })) as string;
    expect(png).toBe("data:image/png;base64,");
    expect(await (await $("button=Save PNG…")).isExisting()).toBe(true);
    await browser.keys("Escape");
    await browser.waitUntil(async () => (await count(".lightbox")) === 0, {
      timeout: 5_000,
      timeoutMsg: "Esc did not close the viewer",
    });
  });

  it("follows a link to another file of the project", async () => {
    await clickFirst(".md-preview a[href='../src/store.ts']");
    await browser.waitUntil(async () => (await activeTabText()).includes("store.ts"), {
      timeout: 10_000,
      timeoutMsg: "the linked file never opened",
    });
  });

  it("opens a file named loosely in the chat view", async () => {
    await openSession("Linker");
    const chat = await $("button*=Chat");
    await chat.waitForExist({ timeout: 10_000 });
    await chat.click();
    await browser.waitUntil(async () => (await count(".hq-assistant .file-link")) === 1, {
      timeout: 15_000,
      timeoutMsg: "the file name in the reply was not a link (the URL must not be one)",
    });
    // Close the store.ts tab first, so opening it again is what is measured.
    await browser.execute(() => {
      const tab = Array.from(document.querySelectorAll(".tab")).find((t) =>
        (t.textContent ?? "").includes("store.ts"),
      );
      (tab?.querySelector(".tab-close") as HTMLElement | null)?.click();
    });
    await clickFirst(".hq-assistant .file-link");
    await browser.waitUntil(async () => (await activeTabText()).includes("store.ts"), {
      timeout: 10_000,
      timeoutMsg: "clicking store.ts in the chat did not open src/store.ts",
    });
  });

  afterEach(async function () {
    const dir = process.env.CONDUIT_E2E_SHOTS;
    if (dir && this.currentTest?.state === "failed") {
      await browser.saveScreenshot(`${dir}/${this.currentTest.title.replace(/\W+/g, "-")}.png`);
    }
  });

  after(async () => {
    await browser.execute(() => localStorage.removeItem("conduit.richSessionView"));
    await invoke("stop_session", { sessionId: session.id }).catch(() => {});
  });
});
