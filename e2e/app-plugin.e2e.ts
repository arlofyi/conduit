import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { e2eDataDir } from "../wdio.conf";

/**
 * A full-access ("app runtime") plugin, end to end: listed, approved through the dialog,
 * run from the command palette, its data written next to it, and gated again when its
 * files change.
 *
 * The build under test is a bundled debug build, so the real content security policy
 * applies: the plugin loader (a Blob-URL import) is exercised under it, and the last test
 * reads the app's log for a violation.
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

const waitFor = (cond: () => Promise<boolean>, msg: string) =>
  browser.waitUntil(cond, { timeout: 10_000, timeoutMsg: msg });

const pluginDir = () => join(e2eDataDir(), "plugins", "hello-app");

const SWITCH = '[role="switch"][aria-label="Enable Hello"]';

/** The plugin's row, as one string: name, badge, version line, notices. */
const helloRow = async (): Promise<string | undefined> =>
  (await text(".plugin-row")).find((t) => t.startsWith("Hello"));

const helloSwitchOn = (): Promise<boolean> =>
  browser.execute(
    (sel: string) => document.querySelector<HTMLElement>(sel)?.getAttribute("aria-checked") === "true",
    SWITCH,
  ) as Promise<boolean>;

/** Opening Settings -> Plugins re-lists the plugins (the page refreshes on mount). */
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

describe("a full-access plugin", () => {
  before(() => {
    mkdirSync(join(e2eDataDir(), "plugins"), { recursive: true });
    cpSync(resolve("examples/plugins/hello-app"), pluginDir(), { recursive: true });
  });

  after(async () => {
    await browser.keys("Escape");
  });

  it("is listed as Full access and switched off", async () => {
    await openPluginsPage();
    await waitFor(async () => !!(await helloRow()), "hello-app was not listed");
    expect((await helloRow())!).toContain("Full access");
    expect(await helloSwitchOn()).toBe(false);
  });

  it("asks before turning on, and turns on after Turn on", async () => {
    expect(await click(SWITCH)).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 1, "the approval dialog did not open");
    expect((await text(".plugin-consent"))[0]).toContain("full access to Conduit and to this computer");
    expect(await click(".plugin-consent .ui-btn", "Turn on")).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 0, "the dialog did not close");
    await waitFor(helloSwitchOn, "the plugin did not switch on");
  });

  it("adds Hello: count to the palette, and running it shows a toast", async () => {
    await closeSettings();
    await waitFor(
      async () => (await paletteLabels("Hello")).includes("Hello: count"),
      "Hello: count is not in the palette",
    );
    await openPalette("Hello");
    expect(await click(".palette-row", "Hello: count")).toBe(true);
    await waitFor(
      async () => (await text(".toast")).some((t) => t.includes("Hello from a plugin (1)")),
      "the toast never appeared",
    );
  });

  it("keeps its count in data.json beside its files", async () => {
    const file = join(pluginDir(), "data.json");
    await browser.waitUntil(async () => existsSync(file), { timeout: 10_000, timeoutMsg: "no data.json" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ count: 1 });
  });

  it("says its files changed once they do", async () => {
    appendFileSync(join(pluginDir(), "main.js"), "\n// edited\n");
    await openPluginsPage();
    await waitFor(
      async () =>
        ((await helloRow()) ?? "").includes(
          "This plugin's files changed since you approved it. It is not running.",
        ),
      "the changed-files notice never showed",
    );
    // Opening the page reconciles: the plugin whose files moved is stopped.
    await closeSettings();
    await waitFor(
      async () => !(await paletteLabels("Hello")).includes("Hello: count"),
      "Hello: count is still in the palette after the files changed",
    );
    await openPluginsPage();
  });

  it("re-approves, then switching it off removes the command", async () => {
    expect(await click(".plugins-list .ui-btn", "Review and approve")).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 1, "the approval dialog did not open");
    expect(await click(".plugin-consent .ui-btn", "Turn on")).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 0, "the dialog did not close");
    await waitFor(
      async () => !((await helloRow()) ?? "").includes("files changed since you approved it"),
      "the changed-files notice stayed after re-approval",
    );
    expect(await click(SWITCH)).toBe(true);
    await waitFor(async () => !(await helloSwitchOn()), "the plugin did not switch off");
    await closeSettings();
    await waitFor(
      async () => !(await paletteLabels("Hello")).includes("Hello: count"),
      "Hello: count is still in the palette",
    );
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
