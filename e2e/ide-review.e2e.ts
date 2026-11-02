import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The IDE review surfaces, driven in the real window: the last-turn review built from a
 * transcript, and the openDiff review's queue, "answer in terminal" hide/show and the
 * sidebar + tab badges.
 *
 * Hermetic the same way conversation-continuity is: the session runs under an ACCOUNT
 * whose config dir is a temp directory, so its transcript (written here by hand) and the
 * `claude` that opening the session spawns both live there. The project is a fresh
 * non-git `mkdtemp` dir, so that `claude` writes nothing to the developer's real
 * continuity DB (see CLAUDE.md, "Testing reality").
 *
 * The openDiff side is fed by emitting the same `ide-open-diff` event the Rust IDE host
 * emits. Rust's half (the socket, the two-item FILE_SAVED reply, a dropped connection
 * forgetting its diffs) is covered over real sockets in `src-tauri/tests/ide_host.rs`;
 * what only this can check is what the user sees.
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

const line = (v: unknown) => JSON.stringify(v) + "\n";

const count = (selector: string): Promise<number> =>
  browser.execute((sel: string) => document.querySelectorAll(sel).length, selector) as Promise<
    number
  >;

const textOf = (selector: string): Promise<string> =>
  browser.execute(
    (sel: string) => document.querySelector(sel)?.textContent ?? "",
    selector,
  ) as Promise<string>;

/** Right-click the session's sidebar row and pick a menu item by its label. */
async function sessionMenu(sessionName: string, item: string): Promise<void> {
  await browser.execute((name: string) => {
    const row = Array.from(document.querySelectorAll(".session-row")).find((r) =>
      (r.textContent ?? "").includes(name),
    ) as HTMLElement | undefined;
    if (!row) throw new Error(`no session row named ${name}`);
    const r = row.getBoundingClientRect();
    row.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: r.left + 10,
        clientY: r.top + 5,
      }),
    );
  }, sessionName);
  const button = await $(`button=${item}`);
  await button.waitForExist({ timeout: 5_000 });
  await button.click();
}

describe("IDE review surfaces", () => {
  const name = "ide-review-project";
  const sessionName = "Reviewer";
  let projectDir: string;
  let session: Session;

  before(async () => {
    const root = mkdtempSync(join(tmpdir(), "conduit-e2e-ide-"));
    projectDir = join(root, name);
    mkdirSync(projectDir, { recursive: true });
    const config = join(root, "claude-config");
    const transcripts = join(config, "projects", projectDir.replace(/[^A-Za-z0-9]/g, "-"));
    mkdirSync(transcripts, { recursive: true });

    // The file as the turn left it, and a transcript saying how it got there.
    const file = join(projectDir, "greeting.ts");
    writeFileSync(file, "export const hi = 'HELLO';\n");

    const project = await invoke<Project>("add_project", { path: projectDir });
    const account = await invoke<{ id: string }>("add_account", {
      label: "E2E",
      configDir: config,
    });
    session = await invoke<Session>("add_session", {
      projectId: project.id,
      name: sessionName,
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
      line({
        type: "user",
        origin: { kind: "human" },
        message: { role: "user", content: "an earlier prompt" },
      }) +
        line({
          type: "user",
          message: { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "ok" }] },
          toolUseResult: {
            filePath: join(projectDir, "old-turn.ts"),
            originalFile: "x",
            structuredPatch: [],
          },
        }) +
        line({
          type: "user",
          origin: { kind: "human" },
          message: { role: "user", content: "make the greeting louder" },
        }) +
        line({
          type: "user",
          message: { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: "ok" }] },
          toolUseResult: {
            filePath: file,
            oldString: "'hello'",
            newString: "'HELLO'",
            originalFile: "export const hi = 'hello';\n",
            structuredPatch: [
              {
                oldStart: 1,
                oldLines: 1,
                newStart: 1,
                newLines: 1,
                lines: ["-export const hi = 'hello';", "+export const hi = 'HELLO';"],
              },
            ],
          },
        }),
    );
    // Pick the new project and session up from the Rust store.
    await browser.execute(() => location.reload());
    await browser.waitUntil(async () => (await count(".session-row")) > 0, {
      timeout: 20_000,
      timeoutMsg: "the session row never appeared",
    });
  });

  it("reviews the last turn from the session's menu", async () => {
    await sessionMenu(sessionName, "Review last turn");
    await $(".turn-review").waitForExist({ timeout: 15_000 });
    await browser.waitUntil(async () => (await count(".turn-review-files button")) === 1, {
      timeout: 15_000,
      timeoutMsg: "the turn's file list never rendered",
    });
    expect(await textOf(".turn-review-files")).toContain("greeting.ts");
    // Only the LAST turn: the earlier prompt's file is not listed.
    expect(await textOf(".turn-review-files")).not.toContain("old-turn.ts");
    expect(await textOf(".turn-review .diff-review-tab")).toContain("make the greeting louder");
    await $(".turn-review .monaco-diff-editor").waitForExist({ timeout: 10_000 });

    await $(".turn-review .diff-review-title").click();
    await browser.keys("Escape");
    await browser.waitUntil(async () => (await count(".turn-review")) === 0, {
      timeout: 5_000,
      timeoutMsg: "Esc did not close the review",
    });
  });

  it("queues, hides and badges openDiff reviews", async () => {
    const diff = (diffId: string) => ({
      sessionId: session.id,
      diffId,
      oldFilePath: join(projectDir, "greeting.ts"),
      newFilePath: join(projectDir, "greeting.ts"),
      newFileContents: `export const hi = '${diffId}';\n`,
      tabName: `tab-${diffId}`,
    });
    await emit("ide-open-diff", diff("e2e-1"));
    await emit("ide-open-diff", diff("e2e-2"));

    await $(".diff-review-overlay:not(.turn-review)").waitForExist({ timeout: 10_000 });
    expect(await textOf(".diff-review-queue")).toBe("1 of 2");
    expect(await count(".session-row .pill-diff")).toBe(1);
    expect(await count(".tab-diff")).toBeGreaterThan(0);

    // Answer in terminal: hidden, still parked, and the chip brings it back.
    await (await $("button=Answer in terminal")).click();
    await $(".diff-waiting-chip").waitForExist({ timeout: 5_000 });
    expect(await count(".diff-review-overlay")).toBe(0);
    expect(await count(".session-row .pill-diff")).toBe(1);
    await (await $("button=Show diff")).click();
    await $(".diff-review-overlay").waitForExist({ timeout: 5_000 });

    // A verdict moves the queue on (Rust has no such parked diff here, so the verdict
    // reaches nobody -- the frontend still settles it, which is what is under test).
    await (await $("button=Reject")).click();
    await browser.waitUntil(async () => (await count(".diff-review-queue")) === 0, {
      timeout: 5_000,
      timeoutMsg: "the second review never became the only one",
    });
    expect(await count(".diff-review-overlay")).toBe(1);

    // claude closing every tab (the user answered in the terminal) clears the rest.
    await emit("ide-diff-closed", { sessionId: session.id, tabName: null });
    await browser.waitUntil(async () => (await count(".diff-review-overlay")) === 0, {
      timeout: 5_000,
      timeoutMsg: "close_tab did not drop the review",
    });
    expect(await count(".session-row .pill-diff")).toBe(0);
    expect(await count(".tab-diff")).toBe(0);
  });

  after(async () => {
    await invoke("stop_session", { sessionId: session.id }).catch(() => {});
  });
});
