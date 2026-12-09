import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { e2eDataDir } from "../wdio.conf";

/**
 * A plugin with a background program, end to end: `examples/plugins/hello-service` approved
 * through the dialog (which shows the program it runs), its service running, a palette
 * command that sends it a line and shows the answer, and turning the plugin off ending the
 * process. It also opens Install from Git and checks Rust's refusal of an `http://` address
 * (no network in this harness, so nothing is downloaded).
 *
 * Unix only: the example's service is a shell script. Specs share one app instance and one
 * data directory, so nothing here assumes a clean Plugins list, and the spec leaves the
 * plugin switched off so no service outlives it.
 */

const PLUGIN = "hello-service";
const NAME = "Hello service";
const SWITCH = `[role="switch"][aria-label="Enable ${NAME}"]`;

const text = (selector: string): Promise<string[]> =>
  browser.execute(
    (sel: string) => Array.from(document.querySelectorAll(sel)).map((e) => (e.textContent ?? "").trim()),
    selector,
  ) as Promise<string[]>;

const count = (selector: string): Promise<number> =>
  browser.execute((sel: string) => document.querySelectorAll(sel).length, selector) as Promise<number>;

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

const waitFor = (cond: () => Promise<boolean>, msg: string, timeout = 10_000) =>
  browser.waitUntil(cond, { timeout, timeoutMsg: msg });

const switchOn = (): Promise<boolean> =>
  browser.execute(
    (sel: string) => document.querySelector<HTMLElement>(sel)?.getAttribute("aria-checked") === "true",
    SWITCH,
  ) as Promise<boolean>;

const row = async (): Promise<string | undefined> =>
  (await text(".plugin-row")).find((t) => t.startsWith(NAME));

const pluginDir = () => join(e2eDataDir(), "plugins", PLUGIN);

/** Where Conduit keeps the approved copies of this example's files, one folder per hash. */
const approvedCopies = () => join(e2eDataDir(), "plugin-agent", PLUGIN);

/** This example's service processes, as { pid, command }. A service runs the APPROVED copy
 *  (`sh <data dir>/plugin-agent/hello-service/<hash>/files/service.sh`), never the live
 *  plugin folder, so both spellings are looked for and `liveFolderRuns` must stay empty. */
function serviceProcesses(): { pid: number; command: string }[] {
  const out = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  return out
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(.*)$/.exec(l))
    .filter(
      (m): m is RegExpExecArray =>
        !!m &&
        ((m[2].includes(`${approvedCopies()}/`) && m[2].includes("/files/service.sh")) ||
          m[2].includes(`${pluginDir()}/service.sh`)),
    )
    .map((m) => ({ pid: Number(m[1]), command: m[2] }));
}

/** Service processes started from the live plugin folder: there must be none. */
const liveFolderRuns = () => serviceProcesses().filter((p) => p.command.includes(`${pluginDir()}/service.sh`));

/** The pids that were running when the plugin was approved: these exact ones must be gone. */
let runPids: number[] = [];

async function openPluginsPage(): Promise<void> {
  expect(await click(".settings-btn")).toBe(true);
  await waitFor(async () => (await text(".settings-nav-item")).includes("Plugins"), "Settings did not open");
  expect(await click(".settings-nav-item", "Plugins")).toBe(true);
  await waitFor(async () => (await text(".plugins-list")).length === 1, "the Plugins page never rendered");
}

async function closeSettings(): Promise<void> {
  await browser.keys("Escape");
  await waitFor(async () => (await text(".settings-nav-item")).length === 0, "Settings did not close");
}

async function openPalette(query: string): Promise<void> {
  await browser.execute(() => (window as any).__TAURI__.event.emit("menu", "command-palette"));
  await $(".palette").waitForExist({ timeout: 15_000 });
  await setReactInput(".palette-input", query);
  await browser.pause(300);
}

async function paletteLabels(query: string): Promise<string[]> {
  await openPalette(query);
  const labels = await text(".palette-row .palette-file");
  await browser.keys("Escape");
  await waitFor(async () => (await text(".palette")).length === 0, "the palette did not close");
  return labels;
}

(process.platform === "win32" ? describe.skip : describe)("a plugin with a background program", function () {
  before(() => {
    // An orphan from an earlier crashed run would make "the process is gone" pass or fail by chance.
    for (const p of serviceProcesses()) {
      try { process.kill(p.pid, "SIGKILL"); } catch { /* already gone */ }
    }
    rmSync(pluginDir(), { recursive: true, force: true });
    mkdirSync(join(e2eDataDir(), "plugins"), { recursive: true });
    cpSync(resolve(`examples/plugins/${PLUGIN}`), pluginDir(), { recursive: true });
  });

  // Best effort: a failure part-way must not leave the service running for the next spec.
  after(async () => {
    try {
      await browser.keys("Escape");
      if ((await count(SWITCH)) === 0) await openPluginsPage();
      if (await switchOn()) {
        await click(SWITCH);
        await waitFor(async () => !(await switchOn()), "the plugin did not switch off");
      }
      if ((await count(".settings-nav-item")) > 0) await closeSettings();
    } catch (e) {
      console.warn(`[e2e] plugin-service cleanup: ${(e as Error).message}`);
    }
  });

  it("shows the program it will run in the approval dialog", async () => {
    await openPluginsPage();
    await waitFor(
      async () => (await text(".plugin-row .plugin-name")).some((t) => t.startsWith(NAME)),
      "hello-service was not listed",
    );
    expect(await switchOn()).toBe(false);
    expect(await click(SWITCH)).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 1, "the approval dialog did not open");
    const dialog = (await text(".plugin-consent"))[0];
    expect(dialog).toContain("It runs a program in the background for as long as it is on and Conduit is open:");
    expect(dialog).toContain("sh ${pluginDir}/service.sh");
  });

  it("runs the service once approved", async () => {
    expect(await click(".plugin-consent .ui-btn", "Turn on")).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 0, "the dialog did not close");
    await waitFor(switchOn, "the plugin did not switch on");
    // The service starts in the background, after the approval returns.
    await waitFor(
      async () => ((await row()) ?? "").includes("Service: running"),
      "the row never read Service: running",
      30_000,
    );
    runPids = serviceProcesses().map((p) => p.pid);
    expect(runPids.length).toBeGreaterThan(0);
    // It runs the approved copy, not the live folder.
    expect(liveFolderRuns()).toEqual([]);
  });

  it("answers a line sent from a palette command", async () => {
    await closeSettings();
    await waitFor(
      async () => (await paletteLabels("Hello service")).includes("Hello service: ping"),
      "Hello service: ping is not in the palette",
    );
    await openPalette("Hello service");
    // Record every toast from before the command runs: a toast may come and go between polls.
    // A string, not a function: the spec bundler wraps named functions in a `__name` helper
    // that does not exist inside the app's page.
    await browser.execute(`
      var seen = [];
      window.__serviceToasts = seen;
      var scan = function () {
        document.querySelectorAll(".toast").forEach(function (t) {
          var body = (t.textContent || "").trim();
          if (body && seen.indexOf(body) < 0) seen.push(body);
        });
      };
      new MutationObserver(scan).observe(document.body, { childList: true, subtree: true, characterData: true });
      scan();
    `);
    expect(await click(".palette-row", "Hello service: ping")).toBe(true);
    await waitFor(
      async () =>
        ((await browser.execute(() => (window as any).__serviceToasts)) as string[]).some((t) =>
          t.includes("echo:ping"),
        ),
      "no toast containing echo:ping",
      15_000,
    );
  });

  it("ends the process when the plugin is turned off", async () => {
    await openPluginsPage();
    expect(await click(SWITCH)).toBe(true);
    await waitFor(async () => !(await switchOn()), "the plugin did not switch off");
    await waitFor(
      async () => !((await row()) ?? "").includes("Service: running"),
      "the row still reads Service: running",
      15_000,
    );
    await waitFor(
      async () => serviceProcesses().every((p) => !runPids.includes(p.pid)),
      "the service process that was running is still there",
      15_000,
    );
    expect(serviceProcesses()).toEqual([]);
    await closeSettings();
  });

  it("opens Install from Git and shows Rust's refusal of an http address", async () => {
    await openPluginsPage();
    expect(await click(".plugins-panel .ui-btn", "Install from Git…")).toBe(true);
    await waitFor(async () => (await text(".plugin-install")).length === 1, "the install dialog did not open");
    await setReactInput(".plugin-install-url", "http://example.com/x");
    expect(await click(".plugin-install .ui-btn", "Install")).toBe(true);
    await waitFor(
      async () => (await text(".plugin-install-error")).includes("Only https:// addresses can be installed."),
      "Rust's refusal was not shown",
    );
    // The dialog stays open on an error, and nothing was installed.
    expect((await text(".plugin-install")).length).toBe(1);
    expect(await click(".plugin-install .ui-btn", "Cancel")).toBe(true);
    await waitFor(async () => (await text(".plugin-install")).length === 0, "the install dialog did not close");
    await closeSettings();
  });

  it("loaded under the real content security policy", () => {
    const log = join(e2eDataDir(), "logs", "conduit.log");
    // The app writes this log at start; a missing one would make the check pass vacuously.
    expect(existsSync(log)).toBe(true);
    const bad = readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => /securitypolicyviolation|Content Security Policy/i.test(l));
    expect(bad).toEqual([]);
  });
});
