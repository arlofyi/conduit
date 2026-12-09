import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { e2eDataDir } from "../wdio.conf";

/**
 * A full-access plugin that uses the computer, end to end: `examples/plugins/hello-native`
 * approved through the dialog, then `Hello native: run` (a file written and read back in
 * its own folder, and `/bin/echo` run through `app.exec`) and `Hello native: off limits` (a
 * write to Conduit's own `state.json`, which must be refused and must leave the file as it
 * was). Finally the plugin is turned off.
 *
 * POSIX only: the example runs `/bin/echo` there and `cmd /C echo` on Windows, and nothing
 * here has been run on a Windows build, so the suite skips itself on Windows and says so.
 *
 * Specs share one app instance and one data directory, so nothing here assumes a clean
 * Plugins list (hello-app and hello-views may be listed) and the spec leaves the plugin
 * switched off.
 */

const PLUGIN = "hello-native";
const NAME = "Hello native";
const SWITCH = `[role="switch"][aria-label="Enable ${NAME}"]`;
const RUN = "Hello native: run";
const OFF_LIMITS = "Hello native: off limits";
const RUN_TOAST = "Native ok: hello from exec / written by a plugin";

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

const pluginDir = () => join(e2eDataDir(), "plugins", PLUGIN);
const stateFile = () => join(e2eDataDir(), "state.json");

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

/** Opens the palette the way the native accelerator does: the relayed "menu" event. */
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

async function runCommand(label: string): Promise<void> {
  await waitFor(async () => (await paletteLabels(NAME)).includes(label), `${label} is not in the palette`);
  await openPalette(NAME);
  expect(await click(".palette-row", label)).toBe(true);
}

describe("a plugin that uses the computer", function () {
  before(function () {
    if (process.platform === "win32") {
      console.warn("[e2e] skipping the plugin-native spec: it is POSIX only (the example runs /bin/echo)");
      this.skip();
    }
    mkdirSync(join(e2eDataDir(), "plugins"), { recursive: true });
    cpSync(resolve(`examples/plugins/${PLUGIN}`), pluginDir(), { recursive: true });
    // A hello.txt from an earlier run would make the file check pass without the plugin.
    rmSync(join(pluginDir(), "hello.txt"), { force: true });
  });

  // Best effort: a failure part-way must not leave the plugin running for the next spec.
  after(async () => {
    if (process.platform === "win32") return;
    try {
      await browser.keys("Escape");
      if ((await count(".palette")) > 0) await browser.keys("Escape");
      if ((await count(SWITCH)) === 0) await openPluginsPage();
      if (await switchOn()) {
        await click(SWITCH);
        await waitFor(async () => !(await switchOn()), "the plugin did not switch off");
      }
      if ((await count(".settings-nav-item")) > 0) await closeSettings();
    } catch (e) {
      console.warn(`[e2e] plugin-native cleanup: ${(e as Error).message}`);
    }
  });

  it("approves Hello native", async () => {
    await openPluginsPage();
    await waitFor(
      async () => (await text(".plugin-row .plugin-name")).some((t) => t.startsWith(NAME)),
      "hello-native was not listed",
    );
    expect(await switchOn()).toBe(false);
    expect(await click(SWITCH)).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 1, "the approval dialog did not open");
    expect(await click(".plugin-consent .ui-btn", "Turn on")).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 0, "the dialog did not close");
    await waitFor(switchOn, "the plugin did not switch on");
    await closeSettings();
  });

  it("writes and reads a file and runs a program: Hello native: run", async () => {
    await runCommand(RUN);
    // The first program a plugin runs resolves the login-shell PATH, which may take a
    // shell start (bounded at 10 s in plugin_proc.rs).
    await waitFor(
      async () => (await text(".toast")).some((t) => t.includes(RUN_TOAST)),
      "the Native ok toast never appeared",
      30_000,
    );
  });

  it("left hello.txt in its own folder", () => {
    const file = join(pluginDir(), "hello.txt");
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("written by a plugin");
  });

  it("is refused a write to Conduit's state.json, and the file is unchanged", async () => {
    const existed = existsSync(stateFile());
    const before = existed ? readFileSync(stateFile()) : null;
    await runCommand(OFF_LIMITS);
    await waitFor(
      async () => (await text(".toast.error")).some((t) => t.includes("off limits")),
      "the off limits toast never appeared",
    );
    expect((await text(".toast")).some((t) => t.includes("the guard did not hold"))).toBe(false);
    if (before) {
      expect(readFileSync(stateFile()).equals(before)).toBe(true);
    } else {
      // The app may create state.json itself meanwhile; the plugin's "x" must not be it.
      expect(existsSync(stateFile()) && readFileSync(stateFile(), "utf8") === "x").toBe(false);
    }
  });

  it("is turned off, and its commands go", async () => {
    await openPluginsPage();
    expect(await click(SWITCH)).toBe(true);
    await waitFor(async () => !(await switchOn()), "the plugin did not switch off");
    await closeSettings();
    await waitFor(async () => {
      const labels = await paletteLabels(NAME);
      return !labels.includes(RUN) && !labels.includes(OFF_LIMITS);
    }, "the Hello native commands are still in the palette");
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
