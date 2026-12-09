import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { E2E_DATA_DIR, e2eDataDir } from "../wdio.conf";

/**
 * A screenshot tour of the real window, for a person (or an agent) to LOOK at. It asserts
 * almost nothing; it is not part of the suite (`*.manual.ts` is not matched by the spec
 * list). Run it with:
 *
 *   TOUR_DIR=/some/folder pnpm exec wdio run wdio.conf.ts --spec e2e/tour.manual.ts
 *
 * The folder gets one PNG per page and state. The sessions are real `claude` sessions in a
 * fresh non-git temp folder; their status is driven by posting hook events.
 */

type ShimStatus = { installed: boolean; path: string | null };
type Session = { id: string; name: string };
type Project = { id: string; name: string; sessions: Session[] };

const OUT = process.env.TOUR_DIR ?? join(tmpdir(), "conduit-tour");
const env = { ...process.env, CONDUIT_DATA_DIR_NAME: E2E_DATA_DIR };

const invoke = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
  browser.execute(
    (c: string, a: Record<string, unknown> | undefined) => (window as any).__TAURI__.core.invoke(c, a),
    cmd,
    args,
  ) as Promise<T>;

async function hook(sessionId: string, event: string, body: Record<string, unknown> = {}) {
  const endpoint = readFileSync(join(e2eDataDir(), "hook-endpoint.sh"), "utf8");
  const port = /CONDUIT_HOOK_PORT=(\d+)/.exec(endpoint)?.[1];
  if (!port) throw new Error(`no hook port in ${endpoint}`);
  await fetch(`http://127.0.0.1:${port}/hook?session=${sessionId}&event=${event}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const go = (path: string) => browser.execute((p: string) => void (window.location.hash = p), path);

const click = (want: string): Promise<boolean> =>
  browser.execute((w: string) => {
    const el = Array.from(document.querySelectorAll<HTMLElement>('button, [role="radio"], [role="tab"]')).find(
      (b) => (b.getAttribute("aria-label") ?? "").includes(w) || (b.textContent ?? "").trim().includes(w),
    );
    el?.click();
    return Boolean(el);
  }, want) as Promise<boolean>;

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

const press = (key: string, label?: string) =>
  browser.execute(
    (k: string, l: string | undefined) => {
      const target = l ? document.querySelector(`[aria-label="${l}"]`) : ((document.activeElement as HTMLElement | null) ?? window);
      target?.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    },
    key,
    label,
  );

let n = 0;
async function shot(name: string, settle = 900) {
  // A window in the background plays no CSS animation, so anything that fades in would be
  // photographed at its first, invisible frame.
  await browser.execute(() => {
    if (document.getElementById("tour-still")) return;
    const style = document.createElement("style");
    style.id = "tour-still";
    style.textContent = "*, *::before, *::after { animation: none !important; transition: none !important; }";
    document.head.appendChild(style);
  });
  await browser.pause(settle);
  n += 1;
  await browser.saveScreenshot(join(OUT, `${String(n).padStart(2, "0")}-${name}.png`));
}

/** What a page says and whether anything on it overflows sideways, for the log. */
async function facts(name: string) {
  const f = (await browser.execute(() => ({
    hash: window.location.hash,
    dialogs: document.querySelectorAll('[role="dialog"]').length,
    wide: document.documentElement.scrollWidth > window.innerWidth + 1,
    toasts: Array.from(document.querySelectorAll(".toast")).map((t) => (t.textContent ?? "").trim()),
  }))) as Record<string, unknown>;
  console.warn(`[tour] ${name}: ${JSON.stringify(f)}`);
}

describe("a tour of the app", () => {
  let sessions: Session[] = [];
  let projectId = "";

  before(async () => {
    mkdirSync(OUT, { recursive: true });
    await shot("welcome", 2500);
    await click("Skip setup");
    await shot("home-empty");

    const status = (await browser.execute(() =>
      (window as any).__TAURI__.core.invoke("install_cli_shim"),
    )) as ShimStatus;
    if (!status?.path) throw new Error("install_cli_shim did not report a path");
    const project = join(mkdtempSync(join(tmpdir(), "conduit-e2e-tour-")), "tour-project");
    mkdirSync(project, { recursive: true });
    execFileSync(status.path, [project], { env });
    await browser.waitUntil(
      async () => !!(await invoke<Project[]>("load_projects")).find((p) => p.name === "tour-project"),
      { timeout: 30_000, timeoutMsg: "the project never appeared" },
    );
    for (const name of ["Fix login redirect", "Write release notes", "Refactor billing", "Explore caching"]) {
      execFileSync(status.path, [project, "--agent", "claude", "--name", name], { env });
      await browser.waitUntil(
        async () =>
          !!(await invoke<Project[]>("load_projects"))
            .find((p) => p.name === "tour-project")
            ?.sessions.some((s) => s.name === name),
        { timeout: 30_000, timeoutMsg: `session ${name} never appeared` },
      );
    }
    const p = (await invoke<Project[]>("load_projects")).find((x) => x.name === "tour-project")!;
    projectId = p.id;
    sessions = p.sessions;
    await browser.execute(() => window.dispatchEvent(new Event("focus")));
  });

  it("the workspace", async () => {
    await browser.pause(6000);
    await facts("workspace");
    await shot("workspace-panes");
  });

  it("the Now page in its states", async () => {
    const [a, b, c] = sessions;
    await go("#/now");
    await shot("now-quiet");
    await hook(a.id, "prompt");
    await hook(a.id, "notification", { message: "Claude needs your permission to use Bash", notification_type: "permission_prompt" });
    await hook(b.id, "prompt");
    await hook(b.id, "pretool", { tool_name: "Edit" });
    await hook(c.id, "prompt");
    await browser.pause(300);
    await hook(c.id, "stop");
    await browser.pause(4000);
    await facts("now");
    await shot("now-busy");
    await browser.execute((id: string) => {
      document.querySelector<HTMLElement>(`[data-now-card][data-session="${id}"]`)?.focus();
    }, a.id);
    await press("p");
    await shot("now-peek");
    await press("Escape");
    // The finished one: a session on a permission prompt takes no typed reply.
    await browser.execute((id: string) => {
      document.querySelector<HTMLElement>(`[data-now-card][data-session="${id}"]`)?.focus();
    }, c.id);
    await press("r");
    await shot("now-reply");
    await press("Escape");
  });

  it("the Work page", async () => {
    await go("#/work");
    await browser.pause(4000);
    await facts("work-empty");
    await shot("work-empty");
    if (await click("New task")) {
      for (const line of [
        "Ship the pre-release build !urgent +release",
        "Look into the flaky sign-in test !high +bug",
        "Write the changelog for 0.61 +docs",
        "Try the new pane grid on a small screen !low",
      ]) {
        await browser.waitUntil(() => typeInto("New task", line), { timeout: 5_000, timeoutMsg: "no quick-add box" });
        await press("Enter", "New task");
        await browser.pause(700);
        await click("New task");
      }
      await press("Escape", "New task");
      await shot("work-board");
      await click("List");
      await shot("work-list");
      await click("Board");
      const first = (await browser.execute(() => document.querySelector<HTMLElement>('[id^="task-"]')?.id ?? "")) as string;
      if (first) {
        await browser.execute((id: string) => document.getElementById(id)?.click(), first);
        await facts("work-task");
        await shot("work-task", 1500);
        await browser.execute(() => window.history.back());
      }
      await go("#/now");
      await shot("now-with-tasks", 2500);
    }
  });

  it("the other pages", async () => {
    await go("#/docs");
    await shot("docs", 2000);
    // Both views are opt-in (Settings, General) and off in a new data directory.
    await browser.execute(() => {
      localStorage.setItem("conduit.canvasEnabled", "1");
      localStorage.setItem("conduit.boardEnabled", "1");
      location.reload();
    });
    await browser.pause(5000);
    await go("#/canvas");
    await shot("canvas", 1500);
    await go(`#/project/${projectId}/board`);
    await shot("task-board", 1500);
    await go(`#/lead/${projectId}`);
    await facts("lead");
    await shot("lead", 4000);
    await go(`#/project/${projectId}`);
    await shot("project-again", 1500);
  });

  it("Settings, page by page", async () => {
    await browser.execute(() => document.querySelector<HTMLElement>(".settings-btn")?.click());
    await browser.pause(800);
    const opened = (await browser.execute(() => document.querySelectorAll(".settings-nav-item").length)) as number;
    console.warn(`[tour] settings rows: ${opened}`);
    for (let i = 0; i < opened; i++) {
      const label = (await browser.execute((k: number) => {
        const row = document.querySelectorAll<HTMLElement>(".settings-nav-item")[k];
        row?.click();
        return (row?.textContent ?? "").trim();
      }, i)) as string;
      await shot(`settings-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, 700);
    }
    await press("Escape");
  });

  it("the dark theme", async () => {
    await browser.execute(() => {
      localStorage.setItem("conduit.theme", "warm-near-black");
      location.reload();
    });
    await browser.pause(5000);
    await go("#/now");
    await shot("dark-now", 1500);
    await go("#/work");
    await shot("dark-work", 2500);
    await go(`#/project/${projectId}`);
    await shot("dark-workspace", 2500);
  });

  it("the light theme", async () => {
    await browser.execute(() => {
      localStorage.setItem("conduit.theme", "warm-light");
      location.reload();
    });
    await browser.pause(5000);
    await go("#/now");
    await shot("light-now", 1500);
    await go("#/work");
    await shot("light-work", 2500);
    await go(`#/project/${projectId}`);
    await shot("light-workspace", 1500);
  });
});
