import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { e2eDataDir } from "../wdio.conf";

/**
 * Puts a session's row on screen. The sidebar folds a project with nothing running into
 * Quiet, and a spec's project is exactly that (its session is stopped, or was just made),
 * so a spec that looked for the row straight away found none. The selected project is
 * never quiet, so this goes to the session's project by its route and waits for the row.
 * Going there starts nothing: arriving at a route never starts a session.
 */
export async function showSessionRow(sessionName: string): Promise<void> {
  await browser.waitUntil(
    async () =>
      (await browser.execute(async (want: string) => {
        const projects = (await (window as any).__TAURI__.core.invoke("load_projects")) as {
          id: string;
          sessions: { name: string }[];
        }[];
        const project = projects.find((p) => p.sessions.some((s) => s.name === want));
        if (!project) return false;
        if (!location.hash.startsWith(`#/project/${project.id}`)) location.hash = `#/project/${project.id}`;
        return Array.from(document.querySelectorAll(".session-row")).some((r) =>
          (r.textContent ?? "").includes(want),
        );
      }, sessionName)) as boolean,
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
