import { skipUnlessPainting } from "./sidebar";
/**
 * The Work page: Conduit's task tracker, kept by the agents engine.
 *
 * The engine is a separate binary that is built, never committed
 * (`cd sidecars/agents && pnpm install && bun run build.ts`, which writes
 * `src-tauri/binaries/conduit-agents-<triple>`; the app looks there, see
 * `agents_host::find_binary`). So this spec has two halves and runs the one that fits the
 * app under test:
 *
 *   no engine   the page must say so in words, with "Try again", and never sit on a skeleton
 *   an engine   the real flow: quick add, the card on the board, the task opened by its own
 *               address, a comment, a state change from the keyboard, the list, a search
 *               that hides it, and delete
 *
 * `src/agents/features/work/*.test.ts` and `src/workSessions.test.ts` cover the rules. What
 * only this can check is the wiring: the route, the engine answering, the live list.
 * Nothing here starts a session or an agent, so no model is called.
 */

const invoke = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
  browser.execute(
    (c: string, a: Record<string, unknown> | undefined) => (window as any).__TAURI__.core.invoke(c, a),
    cmd,
    args,
  ) as Promise<T>;

const hash = (): Promise<string> => browser.execute(() => window.location.hash) as Promise<string>;

const go = (path: string) => browser.execute((p: string) => void (window.location.hash = p), path);

/** The Work page's own text. `.agents-root` is also on dialogs, which are drawn on <body>. */
const pageText = (): Promise<string> =>
  browser.execute(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".agents-root"))
      .map((el) => el.innerText)
      .join("\n"),
  ) as Promise<string>;

const clickNav = (label: string) =>
  browser.execute((want: string) => {
    Array.from(document.querySelectorAll<HTMLElement>(".nav-row"))
      .find((r) => (r.textContent ?? "").includes(want))
      ?.click();
  }, label);

/** Clicks the first button (or radio) whose text or label contains `want`. False when there is none. */
const click = (want: string): Promise<boolean> =>
  browser.execute((w: string) => {
    const el = Array.from(document.querySelectorAll<HTMLElement>('button, [role="radio"]')).find(
      (b) => (b.getAttribute("aria-label") ?? "").includes(w) || (b.textContent ?? "").includes(w),
    );
    el?.click();
    return Boolean(el);
  }, want) as Promise<boolean>;

/** Types into a React-controlled field: the native setter, then the event React listens for. */
const typeInto = (label: string, value: string): Promise<boolean> =>
  browser.execute(
    (l: string, v: string) => {
      const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${l}"]`);
      if (!el) return false;
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    },
    label,
    value,
  ) as Promise<boolean>;

/** Presses a key in a field (by its label), or on the window when no label is given. */
const press = (key: string, label?: string) =>
  browser.execute(
    (k: string, l: string | undefined) => {
      const target = l ? document.querySelector(`[aria-label="${l}"]`) : window;
      target?.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    },
    key,
    label,
  );

/** The ids of the tasks drawn right now whose card or row shows `title`. */
const tasksTitled = (title: string): Promise<string[]> =>
  browser.execute(
    (t: string) =>
      Array.from(document.querySelectorAll<HTMLElement>('[id^="task-"]'))
        .filter((el) => (el.textContent ?? "").includes(t))
        .map((el) => el.id.slice("task-".length)),
    title,
  ) as Promise<string[]>;

/** The column (board) or group (list) a task is drawn under. */
const groupOf = (taskId: string): Promise<string | null> =>
  browser.execute(
    (id: string) => document.getElementById(`task-${id}`)?.closest("section")?.getAttribute("aria-label") ?? null,
    taskId,
  ) as Promise<string | null>;

const TITLE = `E2E wire the tracker ${Date.now()}`;

describe("the Work page", () => {
  let moved = false;
  let engine = false;
  let taskId = "";

  before(async () => {
    // The welcome covers a fresh app, and the Work view's keys rightly stand down under it.
    await click("Skip setup");
    engine = await invoke("agents_endpoint").then(
      () => true,
      () => false,
    );
    console.warn(`[e2e] work spec: the app ${engine ? "has" : "has no"} agents engine`);
  });

  it("is a page of its own, reached from the sidebar", async () => {
    await clickNav("Work");
    await browser.waitUntil(async () => (await hash()) === "#/work", {
      timeout: 5_000,
      timeoutMsg: "clicking Work did not route to #/work",
    });
    expect((await browser.execute(() => document.querySelectorAll(".workspace").length)) as number).toBe(0);
  });

  it("says in words why there are no tasks when the build has no engine", async function () {
    if (engine) return this.skip();

    await browser.waitUntil(async () => (await pageText()).includes("could not be loaded"), {
      timeout: 20_000,
      timeoutMsg: "the page never said the tasks could not be loaded (still a skeleton?)",
    });
    const text = await pageText();
    expect(text).toContain("does not include the agents engine");
    expect(text).toContain("Try again");
    // Asking again gives the same honest answer, not a skeleton that never ends.
    await click("Try again");
    await browser.pause(1_500);
    expect(await pageText()).toContain("could not be loaded");
    expect((await browser.execute(() => document.querySelectorAll('[aria-busy="true"]').length)) as number).toBe(0);
  });

  it("makes a task from one line, and shows it on the board", async function () {
    if (!engine) return this.skip();

    await browser.waitUntil(() => click("New task"), {
      timeout: 30_000,
      timeoutMsg: "the Work toolbar never drew (the engine did not answer the first read)",
    });
    await browser.waitUntil(() => typeInto("New task", `${TITLE} !high +e2e`), {
      timeout: 5_000,
      timeoutMsg: "the quick-add box did not open",
    });
    await press("Enter", "New task");

    await browser.waitUntil(async () => (await tasksTitled(TITLE)).length === 1, {
      timeout: 10_000,
      timeoutMsg: "the new task never appeared on the board",
    });
    [taskId] = await tasksTitled(TITLE);
    // The one-line syntax was read: the words after the title are settings, not title.
    expect(await groupOf(taskId)).toBe("To do");
    const card = (await browser.execute((id: string) => document.getElementById(`task-${id}`)?.innerText ?? "", taskId)) as string;
    expect(card).toContain("e2e");
    expect(card).not.toContain("!high");
  });

  it("opens a task at its own address, and Back closes it", async function () {
    if (!engine) return this.skip();

    await browser.execute((id: string) => document.getElementById(`task-${id}`)?.click(), taskId);
    await browser.waitUntil(async () => (await hash()) === `#/work/t/${taskId}`, {
      timeout: 5_000,
      timeoutMsg: "opening the task did not put it in the address",
    });
    await browser.waitUntil(
      async () => (await browser.execute(() => document.querySelector("[data-task-dialog]") !== null)) as boolean,
      { timeout: 5_000, timeoutMsg: "the task did not open" },
    );
  });

  it("keeps a comment in the task's history", async function () {
    if (!engine) return this.skip();

    await typeInto("Comment", "First note from the e2e spec");
    await press("Enter", "Comment");
    await browser.waitUntil(
      async () =>
        (
          (await browser.execute(
            () => document.querySelector('section[aria-label="Activity"]')?.textContent ?? "",
          )) as string
        ).includes("First note from the e2e spec"),
      { timeout: 10_000, timeoutMsg: "the comment never appeared in the history" },
    );

    await browser.execute(() => window.history.back());
    await browser.waitUntil(async () => (await hash()) === "#/work", {
      timeout: 5_000,
      timeoutMsg: "Back did not close the task",
    });
  });

  it("shows the board with a notice for a task that is not there", async function () {
    if (!engine) return this.skip();

    await go("#/work/t/task_that_never_was");
    await browser.waitUntil(async () => (await pageText()).includes("That task is no longer here"), {
      timeout: 5_000,
      timeoutMsg: "an unknown task id did not get the notice",
    });
    expect(await tasksTitled(TITLE)).toEqual([taskId]);
    await click("Dismiss");
    await browser.waitUntil(async () => (await hash()) === "#/work", { timeout: 5_000 });
  });

  it("moves the task to another state from the keyboard", async function () {
    if (!engine) return this.skip();
    await skipUnlessPainting(this);

    // Wait out the task dialog's leave animation: the keys stand down while a dialog is up.
    await browser.waitUntil(
      async () => (await browser.execute(() => document.querySelector('[role="dialog"]') === null)) as boolean,
      { timeout: 5_000, timeoutMsg: "a dialog was still open" },
    );
    await browser.execute((id: string) => document.getElementById(`task-${id}`)?.focus(), taskId);
    await press("4"); // Backlog, To do, In progress, In review.
    await browser.waitUntil(async () => (await groupOf(taskId)) === "In review", {
      timeout: 10_000,
      timeoutMsg: "pressing 4 did not move the task to In review",
    });
    moved = true;
  });

  it("draws the same tasks as a list, and a search hides what does not match", async function () {
    if (!engine) return this.skip();

    await click("List");
    await browser.waitUntil(
      async () =>
        (await browser.execute(
          (id: string) =>
            (document.querySelector('[role="radio"][aria-checked="true"]')?.textContent ?? "").includes("List") &&
            document.getElementById(`task-${id}`) !== null,
          taskId,
        )) as boolean,
      { timeout: 5_000, timeoutMsg: "the list never drew the task" },
    );
    // "In review" only if the keyboard test above ran (it skips when the window is not painting).
    expect(await groupOf(taskId)).toBe(moved ? "In review" : "To do");

    await typeInto("Find a task", "no task is called this");
    await browser.waitUntil(async () => (await tasksTitled(TITLE)).length === 0, {
      timeout: 5_000,
      timeoutMsg: "the search did not hide the task",
    });
    await typeInto("Find a task", TITLE);
    await browser.waitUntil(async () => (await tasksTitled(TITLE)).length === 1, {
      timeout: 5_000,
      timeoutMsg: "the search did not find the task by its title",
    });
    await typeInto("Find a task", "");
    await click("Board");
  });

  it("deletes the task, after asking once", async function () {
    if (!engine) return this.skip();

    await go(`#/work/t/${taskId}`);
    await browser.waitUntil(() => click("Delete this task"), { timeout: 5_000, timeoutMsg: "the task did not open" });
    await browser.waitUntil(() => click("Delete for good"), { timeout: 3_000, timeoutMsg: "delete did not ask first" });

    await browser.waitUntil(async () => (await tasksTitled(TITLE)).length === 0, {
      timeout: 10_000,
      timeoutMsg: "the deleted task was still drawn",
    });
    await browser.waitUntil(async () => (await hash()) === "#/work", {
      timeout: 5_000,
      timeoutMsg: "deleting the open task did not close it",
    });
  });
});
