import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { E2E_DATA_DIR, e2eDataDir } from "../wdio.conf";

/**
 * The Now page, in the real window: a session's status reaching the right section, the
 * tally and the sidebar count agreeing with the cards, the keys, the peek panel and the
 * quiet state.
 *
 * `nowList.test.ts` covers every rule. What only this can check is the wiring: the hook
 * stream reaching a card, a key pressing the control it stands for, and focus coming back.
 *
 * Status is driven as `status-seen.e2e.ts` drives it: by posting the hook events a real
 * agent would to the app's own hook server. The sessions start a real `claude` in a fresh
 * non-git temp directory, so nothing is recorded into the developer's continuity DB.
 */

type ShimStatus = { installed: boolean; path: string | null };
type Session = { id: string; name: string };
type Project = { id: string; name: string; sessions: Session[] };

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

const goNow = () =>
  browser.execute(() => {
    window.location.hash = "#/now";
  });

/** Which section a session's card is in, and the card's text. */
const card = (sessionId: string): Promise<{ kind: string | null; text: string }> =>
  browser.execute((id: string) => {
    const el = document.querySelector<HTMLElement>(`[data-now-card][data-session="${id}"]`);
    return { kind: el?.getAttribute("data-now-card") ?? null, text: el?.textContent ?? "" };
  }, sessionId) as Promise<{ kind: string | null; text: string }>;

/** What the page counts: its tally, its session cards per section, the sidebar's number. */
const counts = (): Promise<{ tally: Record<string, number>; cards: Record<string, number>; sidebar: number; quiet: boolean; summary: string }> =>
  browser.execute(() => {
    const tally: Record<string, number> = {};
    document.querySelectorAll<HTMLElement>("[data-now-tally]").forEach((c) => {
      tally[c.getAttribute("data-now-tally")!] = Number(c.firstElementChild?.textContent ?? "NaN");
    });
    const cards: Record<string, number> = { needs: 0, working: 0, finished: 0, earlier: 0 };
    document.querySelectorAll<HTMLElement>("[data-now-card]").forEach((c) => {
      cards[c.getAttribute("data-now-card")!] += 1;
    });
    return {
      tally,
      cards,
      sidebar: Number(document.querySelector(".nav-count.needs")?.textContent?.trim() ?? "0"),
      quiet: !!document.querySelector("[data-now-quiet]"),
      summary: document.querySelector("[data-now-summary]")?.textContent ?? "",
    };
  }) as never;

const focusedSession = () =>
  browser.execute(() => (document.activeElement as HTMLElement | null)?.getAttribute?.("data-session") ?? null) as Promise<string | null>;

/** A key pressed on whatever has focus, as a person's keyboard would send it. */
const press = (key: string) =>
  browser.execute((k: string) => {
    const target = (document.activeElement as HTMLElement | null) ?? document.body;
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  }, key);

const setFocused = (focused: boolean) =>
  browser.execute((f: boolean) => {
    window.dispatchEvent(new Event(f ? "focus" : "blur"));
  }, focused);

/** Longer than the done-holdoff (3 s): a tool hook inside it is read as the old turn's. */
const PAST_HOLDOFF_MS = 3_500;

describe("the Now page", () => {
  let a: Session;
  let b: Session;

  before(async () => {
    const status = (await browser.execute(() =>
      (window as any).__TAURI__.core.invoke("install_cli_shim"),
    )) as ShimStatus;
    if (!status?.path) throw new Error("install_cli_shim did not report a path");
    const project = join(mkdtempSync(join(tmpdir(), "conduit-e2e-now-")), "now-project");
    mkdirSync(project, { recursive: true });
    execFileSync(status.path, [project], { env });
    await browser.waitUntil(
      async () =>
        (await browser.execute(() =>
          Array.from(document.querySelectorAll(".project-block .name")).some(
            (e) => (e.textContent ?? "").trim() === "now-project",
          ),
        )) as boolean,
      { timeout: 30_000, timeoutMsg: "the project never appeared" },
    );
    for (const name of ["now-alpha", "now-beta"]) {
      execFileSync(status.path, [project, "--agent", "claude", "--name", name], { env });
      await browser.waitUntil(
        async () => {
          const projects = await invoke<Project[]>("load_projects");
          return !!projects.find((p) => p.name === "now-project")?.sessions.some((s) => s.name === name);
        },
        { timeout: 30_000, timeoutMsg: `session ${name} never appeared` },
      );
    }
    const projects = await invoke<Project[]>("load_projects");
    const sessions = projects.find((p) => p.name === "now-project")?.sessions ?? [];
    a = sessions.find((s) => s.name === "now-alpha")!;
    b = sessions.find((s) => s.name === "now-beta")!;
    if (!a || !b) throw new Error("the two sessions were not created");
    await setFocused(true);
    await goNow();
    await browser.waitUntil(async () => (await browser.execute(() => !!document.querySelector("[data-now-page]"))) as boolean, {
      timeout: 10_000,
      timeoutMsg: "the Now page never showed",
    });
  });

  it("lists a session that needs you, and the sidebar count matches the cards", async () => {
    await hook(a.id, "prompt");
    await hook(a.id, "notification", { message: "needs your input" });
    await browser.waitUntil(async () => (await card(a.id)).kind === "needs", {
      timeout: 10_000,
      timeoutMsg: "the session never appeared under Needs you",
    });
    const c = await counts();
    expect(c.cards.needs).toBeGreaterThan(0);
    expect(c.sidebar).toBe(c.cards.needs);
    expect(c.tally.needs).toBe(c.cards.needs);
    expect(c.summary).toContain("waiting on you");
  });

  it("shows a running session as a Working tile with what it is doing", async () => {
    await hook(b.id, "prompt");
    await hook(b.id, "pretool", { tool_name: "Bash", tool_input: { command: "pnpm test", description: "Run the tests" } });
    await browser.waitUntil(async () => (await card(b.id)).kind === "working", {
      timeout: 10_000,
      timeoutMsg: "the session never appeared under Working",
    });
    // The tile says something about the tool, not just "Working".
    await browser.waitUntil(async () => /test|Bash|Run/i.test((await card(b.id)).text), {
      timeout: 5_000,
      timeoutMsg: "the tile never showed the session's activity",
    });
    const c = await counts();
    expect(c.tally.working).toBe(c.cards.working);
  });

  it("moves between cards with J and K, and Enter opens the session", async () => {
    // From nothing focused, J lands on the first card; K at the top stays there.
    await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur?.());
    await press("j");
    const first = await focusedSession();
    expect(first).not.toBeNull();
    await press("j");
    const second = await focusedSession();
    expect(second).not.toBe(first);
    await press("k");
    expect(await focusedSession()).toBe(first);

    // Land on beta's tile and open it.
    await browser.execute((id: string) => {
      document.querySelector<HTMLElement>(`[data-now-card][data-session="${id}"]`)?.focus();
    }, b.id);
    await press("Enter");
    await browser.waitUntil(
      async () => ((await browser.execute(() => window.location.hash)) as string).endsWith(`/s/${b.id}`),
      { timeout: 10_000, timeoutMsg: "Enter did not open the session's route" },
    );
    await goNow();
    await browser.waitUntil(async () => (await card(a.id)).kind !== null, { timeout: 10_000 });
  });

  it("opens the peek panel with P, and Escape closes it and returns focus", async () => {
    await browser.execute((id: string) => {
      document.querySelector<HTMLElement>(`[data-now-card][data-session="${id}"]`)?.focus();
    }, a.id);
    await press("p");
    await browser.waitUntil(async () => (await browser.execute(() => !!document.querySelector("[data-now-peek]"))) as boolean, {
      timeout: 5_000,
      timeoutMsg: "P did not open the peek panel",
    });
    // No terminal is mounted by a peek.
    expect(await browser.execute(() => document.querySelectorAll("[data-now-page] .xterm").length)).toBe(0);
    await press("Escape");
    await browser.waitUntil(async () => !((await browser.execute(() => !!document.querySelector("[data-now-peek]"))) as boolean), {
      timeout: 5_000,
      timeoutMsg: "Escape did not close the peek panel",
    });
    await browser.waitUntil(async () => (await focusedSession()) === a.id, {
      timeout: 5_000,
      timeoutMsg: "focus did not return to the card the peek was opened from",
    });
  });

  it("lists a finished session, keeps it while Now shows, and Mark seen removes it", async () => {
    await hook(b.id, "stop");
    await browser.waitUntil(async () => (await card(b.id)).kind === "finished", {
      timeout: 10_000,
      timeoutMsg: "the session never appeared under Finished",
    });
    // Being on Now is not being in front of the session: it stays past the holdoff.
    await browser.pause(PAST_HOLDOFF_MS);
    expect((await card(b.id)).kind).toBe("finished");
    const c = await counts();
    expect(c.tally.finished).toBe(c.cards.finished);

    await browser.execute((id: string) => {
      document.querySelector<HTMLElement>(`[data-now-card][data-session="${id}"]`)?.focus();
    }, b.id);
    await press("e");
    await browser.waitUntil(async () => (await card(b.id)).kind !== "finished", {
      timeout: 5_000,
      timeoutMsg: "Mark seen did not remove the finished session",
    });
  });

  it("says All quiet when nothing waits, runs or has finished unseen", async () => {
    // Settle every busy card on the page, ours and any another spec left behind: a turn
    // that ends, then seen.
    const busy = (await browser.execute(() =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-now-card="needs"], [data-now-card="working"]')).map(
        (c) => c.getAttribute("data-session")!,
      ),
    )) as string[];
    for (const id of busy) {
      await hook(id, "prompt");
      await hook(id, "stop");
    }
    await browser.waitUntil(async () => {
      const c = await counts();
      return c.cards.needs === 0 && c.cards.working === 0;
    }, { timeout: 10_000, timeoutMsg: "the busy sessions never settled" });
    await browser.execute(() => {
      document.querySelectorAll<HTMLElement>('[data-now-card="finished"] [data-now-action="seen"]').forEach((b) => b.click());
    });
    await browser.waitUntil(async () => (await counts()).quiet, {
      timeout: 10_000,
      timeoutMsg: "the page never said All quiet",
    });
    const c = await counts();
    expect(c.tally.needs).toBe(0);
    expect(c.tally.working).toBe(0);
    expect(c.tally.finished).toBe(0);
    expect(c.sidebar).toBe(0);
    expect(c.summary).toContain("All quiet");
  });
});
