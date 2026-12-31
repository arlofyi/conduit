import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { e2eDataDir } from "../wdio.conf";

/** One look for the session's row; when it is not there, opens the next closed Quiet fold. */
const lookForRow = (sessionName: string): Promise<boolean> =>
  browser.execute((want: string) => {
    const shown = Array.from(document.querySelectorAll(".session-row")).some((r) =>
      (r.textContent ?? "").includes(want),
    );
    if (!shown) document.querySelector<HTMLElement>('.quiet-toggle[aria-expanded="false"]')?.click();
    return shown;
  }, sessionName) as Promise<boolean>;

/**
 * Opens the sidebar's Quiet folds until the session's row is on screen, as a person would, and
 * leaves the page as it is. A project with nothing running folds away whole, and a session that
 * is not in front (another page is, or a file's tab) folds away inside its project.
 */
export async function unfoldSessionRow(sessionName: string): Promise<void> {
  await browser.waitUntil(() => lookForRow(sessionName), {
    timeout: 20_000,
    interval: 300,
    timeoutMsg: `the row of session ${sessionName} never appeared`,
  });
}

/**
 * Goes to the session's project and puts its row on screen. Going there starts nothing:
 * arriving at a route never starts a session.
 */
export async function showSessionRow(sessionName: string): Promise<void> {
  await browser.waitUntil(
    async () => {
      await browser.execute(async (want: string) => {
        const projects = (await (window as any).__TAURI__.core.invoke("load_projects")) as {
          id: string;
          sessions: { name: string }[];
        }[];
        const project = projects.find((p) => p.sessions.some((s) => s.name === want));
        if (project && !location.hash.startsWith(`#/project/${project.id}`)) location.hash = `#/project/${project.id}`;
      }, sessionName);
      return lookForRow(sessionName);
    },
    { timeout: 20_000, interval: 300, timeoutMsg: `the row of session ${sessionName} never appeared` },
  );
}

/**
 * The key a session's own hooks send (`CONDUIT_HOOK_KEY`): HMAC-SHA256 of
 * `<dataDir>/mcp-secret` over "hook:<session id>", in hex, as `url_key.rs` derives it.
 * A post without it may not set the conversation a session resumes.
 */
export function hookKey(sessionId: string): string {
  const secret = readFileSync(join(e2eDataDir(), "mcp-secret"), "utf8").trim();
  return createHmac("sha256", secret).update(`hook:${sessionId}`).digest("hex");
}

/**
 * Whether the app's window is painting. With the screen locked or the display asleep the
 * page is `hidden`: no animation frame fires, so a terminal shown for the first time does
 * not start its shell and a dialog never finishes closing. A test that needs either skips
 * itself with `skipUnlessPainting`, so a locked screen reads as "not checked", never as a
 * product failure. Measured 2026-12-09: 0 frames in a second, `visibilityState: "hidden"`.
 */
export async function windowPaints(): Promise<boolean> {
  return (await browser.execute(
    () =>
      new Promise<boolean>((done) => {
        let painted = false;
        requestAnimationFrame(() => {
          painted = true;
        });
        setTimeout(() => done(painted), 1000);
      }),
  )) as boolean;
}

/** Call first in a `function ()` test that needs a painting window. */
export async function skipUnlessPainting(test: Mocha.Context): Promise<void> {
  if (await windowPaints()) return;
  console.warn("[e2e] skipped: the app window is not painting (screen locked or display asleep)");
  test.skip();
}
