import { skipUnlessPainting } from "./sidebar";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { E2E_DATA_DIR } from "../wdio.conf";

/**
 * Pages are real pages: going to Now unmounts the workspace, and coming back to the project
 * reattaches the SAME companion shell (its process kept running in Rust meanwhile).
 *
 * `src/router/*.test.ts` covers the route table and history. What only this can check is the
 * wiring: the sidebar rows navigating, the workspace leaving the DOM, `pty_detach` / the
 * re-attach leaving the shell alive, and the back shortcut landing on the page we left.
 *
 * Only the companion shell is asserted on. A session record has to exist for the shell to
 * exist, so the app may start that session's agent; the project is a fresh NON-git
 * `mkdtemp` directory, so nothing it does can reach the developer's real continuity DB.
 *
 * The shell's text is read with `tmux capture-pane` on the app's private socket
 * (`conduit-<data dir name>`, `cdt-<session id>__term`), because xterm paints to a canvas
 * and has no text in the DOM. Typing goes through the same `pty_write` command the terminal
 * uses. Without tmux (always on Windows) the spec skips itself.
 */

type Session = { id: string; name: string };
type Project = { id: string; name: string; sessions: Session[] };

const env = { ...process.env, CONDUIT_DATA_DIR_NAME: E2E_DATA_DIR };
const SOCKET = `conduit-${E2E_DATA_DIR.replace(/[^A-Za-z0-9]/g, "-")}`;
const MAC = process.platform === "darwin";

const invoke = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
  browser.execute(
    (c: string, a: Record<string, unknown> | undefined) => (window as any).__TAURI__.core.invoke(c, a),
    cmd,
    args,
  ) as Promise<T>;

const hash = (): Promise<string> => browser.execute(() => window.location.hash) as Promise<string>;

const workspaceCount = (): Promise<number> =>
  browser.execute(() => document.querySelectorAll(".workspace").length) as Promise<number>;

const clickNav = (label: string) =>
  browser.execute((want: string) => {
    Array.from(document.querySelectorAll<HTMLElement>(".nav-row"))
      .find((r) => (r.textContent ?? "").includes(want))
      ?.click();
  }, label);

const clickSessionRow = (name: string) =>
  browser.execute((want: string) => {
    Array.from(document.querySelectorAll<HTMLElement>(".session-row"))
      .find((r) => (r.textContent ?? "").includes(want))
      ?.click();
  }, name);

/** The shell's screen plus its scrollback, or "" while the tmux session does not exist yet. */
function shellText(sessionId: string): string {
  const r = spawnSync(
    "tmux",
    ["-L", SOCKET, "capture-pane", "-p", "-S", "-", "-t", `cdt-${sessionId}__term`],
    { encoding: "utf8" },
  );
  return r.status === 0 ? r.stdout : "";
}

const type = (sessionId: string, line: string) =>
  invoke("pty_write", { sessionId: `${sessionId}::term`, data: `${line}\r` });

describe("pages are real pages", () => {
  let session: Session;

  before(async function () {
    if (process.platform === "win32" || spawnSync("tmux", ["-V"]).status !== 0) {
      console.warn("[e2e] skipping the routing spec: it reads the companion shell through tmux, which is not available");
      this.skip();
    }
    const status = (await invoke<{ path: string | null }>("install_cli_shim")) ?? { path: null };
    if (!status.path) throw new Error("install_cli_shim did not report a path");
    // realpath: macOS's tmpdir is a symlink and the app reports the resolved directory.
    const project = join(realpathSync(mkdtempSync(join(tmpdir(), "conduit-e2e-route-"))), "route-project");
    mkdirSync(project, { recursive: true });
    execFileSync(status.path, [project, "--agent", "claude", "--name", "route-session"], { env });
    await browser.waitUntil(
      async () =>
        (await browser.execute(() =>
          Array.from(document.querySelectorAll(".session-row")).some((r) =>
            (r.textContent ?? "").includes("route-session"),
          ),
        )) as boolean,
      { timeout: 30_000, timeoutMsg: "the session never appeared in the sidebar" },
    );
    const projects = await invoke<Project[]>("load_projects");
    const found = projects.find((p) => p.name === "route-project")?.sessions[0];
    if (!found) throw new Error("the session was not created");
    session = found;
  });

  it("shows the project with its companion shell", async function () {
    await skipUnlessPainting(this);
    await browser.waitUntil(async () => (await hash()).startsWith("#/project/"), {
      timeout: 15_000,
      timeoutMsg: "the project page never became the route",
    });
    // The right panel opens on its Terminal tab; its shell is spawned on mount.
    await browser.waitUntil(() => shellText(session.id) !== "", {
      timeout: 30_000,
      timeoutMsg: "the companion shell never started",
    });
    await type(session.id, "echo ROUTE_MARK_1");
    await browser.waitUntil(() => shellText(session.id).includes("ROUTE_MARK_1"), {
      timeout: 15_000,
      timeoutMsg: "the shell never printed the first marker",
    });
    expect(await workspaceCount()).toBeGreaterThan(0);
  });

  it("leaves the workspace when you go to Now", async () => {
    await clickNav("Now");
    await browser.waitUntil(async () => (await hash()) === "#/now", {
      timeout: 5_000,
      timeoutMsg: "clicking Now did not route to #/now",
    });
    await browser.waitUntil(async () => (await workspaceCount()) === 0, {
      timeout: 5_000,
      timeoutMsg: "the workspace was still in the DOM on the Now page",
    });
  });

  it("comes back to the same, still-running shell", async function () {
    await skipUnlessPainting(this);
    await clickSessionRow("route-session");
    await browser.waitUntil(async () => (await hash()).startsWith("#/project/"), {
      timeout: 10_000,
      timeoutMsg: "clicking the session did not return to the project",
    });
    // The process lived in Rust while no terminal was mounted: its history is intact, and
    // it still takes input once the new mount has attached.
    expect(shellText(session.id)).toContain("ROUTE_MARK_1");
    await type(session.id, "echo ROUTE_MARK_2");
    await browser.waitUntil(() => shellText(session.id).includes("ROUTE_MARK_2"), {
      timeout: 15_000,
      timeoutMsg: "the shell did not answer after the page came back",
    });
  });

  it("goes back to Now with the back shortcut", async () => {
    // Move focus off the terminal and any field: Alt+Left is not claimed inside a terminal,
    // and a text field keeps its own keys. Cmd+[ works anywhere but a field or an editor.
    // The remounted shell may take focus back after a blur, so re-check right before the keys.
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          return !document.activeElement?.closest(".xterm");
        })) as boolean,
      { timeout: 5_000, timeoutMsg: "focus stayed inside the terminal" },
    );
    await browser.keys(MAC ? ["Meta", "["] : ["Alt", "ArrowLeft"]);
    await browser.waitUntil(async () => (await hash()) === "#/now", {
      timeout: 5_000,
      timeoutMsg: "the back shortcut did not return to #/now",
    });
  });

  after(() => {
    // Only this spec's own tmux sessions, by name, on the e2e data dir's private socket.
    if (!session) return;
    for (const name of [`cdt-${session.id}`, `cdt-${session.id}__term`]) {
      spawnSync("tmux", ["-L", SOCKET, "kill-session", "-t", name]);
    }
  });
});
