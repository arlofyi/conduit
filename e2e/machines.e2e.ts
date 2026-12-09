import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { platform } from "node:os";
import { join } from "node:path";

import { e2eDataDir } from "../wdio.conf";

/**
 * Settings -> Machines, and the tools server behind it.
 *
 * `machines.rs` tests the rules against a stand-in ssh. Only this checks that the page
 * reaches them: a machine added in the form is listed, "Test" really goes
 * through `ssh` (the stand-in `wdio.conf.ts` puts first on PATH) and is written down, and
 * the MCP server is up and turns away a web page, a wrong key and a session that was
 * given no machine.
 */

const text = (selector: string): Promise<string[]> =>
  browser.execute(
    (sel: string) => Array.from(document.querySelectorAll(sel)).map((e) => (e.textContent ?? "").trim()),
    selector,
  ) as Promise<string[]>;

const click = (selector: string, exact?: string): Promise<boolean> =>
  browser.execute(
    (sel: string, want: string | null) => {
      const el = Array.from(document.querySelectorAll<HTMLElement>(sel)).find(
        (e) => want === null || (e.textContent ?? "").trim() === want,
      );
      el?.click();
      return !!el;
    },
    selector,
    exact ?? null,
  ) as Promise<boolean>;

/** Set a React-controlled input (see `new-project.e2e.ts`). */
const setReactInput = (selector: string, value: string): Promise<void> =>
  browser.execute(
    (sel: string, v: string) => {
      const el = document.querySelector(sel) as HTMLInputElement;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!;
      set.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    selector,
    value,
  ) as Promise<void>;

/** One POST to the tools server. Resolves with the status and body, or null when nothing listens. */
const post = (port: number, path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: string } | null>((resolve) => {
    const req = request(
      { host: "127.0.0.1", port, path, method: "POST", headers: { "Content-Type": "application/json", ...headers } },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data }));
      },
    );
    req.on("error", () => resolve(null));
    req.end(JSON.stringify(body));
  });

describe("Settings -> Machines", () => {
  before(async function () {
    if (platform() === "win32") return this.skip();
    expect(await click(".settings-btn")).toBe(true);
    await browser.waitUntil(async () => (await text(".settings-nav-item")).includes("Machines"), {
      timeout: 10_000,
      timeoutMsg: "Settings did not open, or has no Machines page",
    });
    expect(await click(".settings-nav-item", "Machines")).toBe(true);
    await browser.waitUntil(async () => (await text(".mach-panel")).length === 1, {
      timeout: 10_000,
      timeoutMsg: "the Machines page never rendered",
    });
  });

  after(async () => {
    await browser.keys("Escape");
  });

  it("adds a machine that asks first, for every project", async () => {
    expect(await click(".ui-section-actions .ui-btn", "Add machine")).toBe(true);
    await browser.waitUntil(async () => (await text(".mach-form")).length === 1, { timeoutMsg: "the new machine form never opened" });
    await setReactInput('.mach-form input[placeholder="workshop"]', "E2E Box");
    await setReactInput('.mach-form input[placeholder="workshop.tail1234.ts.net"]', "e2e-box.example");
    expect(await click(".mach-actions .ui-btn", "Add machine")).toBe(true);

    await browser.waitUntil(async () => (await text(".mach-row-name")).includes("e2e-box"), {
      timeout: 10_000,
      timeoutMsg: "the machine was not listed under its typeable name",
    });
    const tags = (await text(".mach-row-tags")).join(" ");
    expect(tags).toContain("Asks first");
    expect(tags).toContain("All projects");
  });

  it("tries the connection through ssh and writes it down", async () => {
    // The form is a dialog that closes on save; the machine's row opens it again.
    expect(await click(".mach-row")).toBe(true);
    await browser.waitUntil(async () => (await text(".mach-dialog .mach-form")).length === 1, { timeoutMsg: "the machine's dialog never opened" });
    expect(await click(".mach-actions .ui-btn", "Test")).toBe(true);
    await browser.waitUntil(async () => (await text(".mach-check")).some((t) => t.startsWith("Signed in as")), {
      timeout: 20_000,
      timeoutMsg: "the connection check never came back signed in",
    });
    await browser.waitUntil(async () => (await text(".mach-run-who")).includes("You"), {
      timeoutMsg: "the check was not written into Recent commands",
    });
    expect((await text(".mach-run-end")).some((t) => t === "Exit 0")).toBe(true);
  });

  it("serves the tools only to a session with the right key, and never to a web page", async () => {
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_machines", arguments: {} } };
    const secret = readFileSync(join(e2eDataDir(), "machines-secret"), "utf8").trim();
    const key = createHmac("sha256", secret).update("no-such-session").digest("hex");
    const path = `/mcp?session=no-such-session&key=${key}`;

    // The server takes the first free port in its range; a page's Origin is refused first.
    // Another Conduit on this computer (the installed app, a dev build) holds the lower
    // ports and refuses an Origin the same way, so the app under test is the one port
    // that also takes THIS data folder's key.
    let port = 0;
    for (let candidate = 8517; candidate <= 8537 && !port; candidate++) {
      if ((await post(candidate, path, call, { Origin: "http://evil.example" }))?.status !== 403) continue;
      if ((await post(candidate, path, call))?.status === 200) port = candidate;
    }
    expect(port).toBeGreaterThan(0);

    expect((await post(port, "/mcp?session=no-such-session&key=0000", call))?.status).toBe(401);

    const answered = await post(port, path, call);
    expect(answered?.status).toBe(200);
    const result = JSON.parse(answered!.body).result;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("This session has no machines.");

    const listed = await post(port, path, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(JSON.parse(listed!.body).result.tools.map((t: { name: string }) => t.name)).toEqual(["list_machines", "run_on_machine"]);
  });
});
