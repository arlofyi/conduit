import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { e2eDataDir } from "../wdio.conf";

/**
 * A plugin that equips agents, end to end: `examples/plugins/hello-agents` approved through
 * the dialog (which names its skill), the approved skills copied into
 * `<data dir>/plugin-agent/hello-agents/<approved hash>/`, an edit of the live skill that
 * stops the plugin and leaves the approved copy alone, and the plugin turned off. No agent runs here; the tool round
 * trip is covered by `src-tauri/tests/plugin_tools.rs`.
 *
 * Specs share one app instance and one data directory, so nothing here assumes a clean
 * Plugins list and the spec leaves the plugin switched off.
 */

const PLUGIN = "hello-agents";
const NAME = "Hello agents";
const SWITCH = `[role="switch"][aria-label="Enable ${NAME}"]`;
const CHANGED = "This plugin's files changed since you approved it. It is not running.";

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
/** Every snapshot of the plugin: one folder per bundle hash, named by it. */
const snapshotsDir = () => join(e2eDataDir(), "plugin-agent", PLUGIN);
const hashDirs = (): string[] =>
  existsSync(snapshotsDir()) ? readdirSync(snapshotsDir()).filter((n) => /^[0-9a-f]+$/.test(n)) : [];
/** The one snapshot there is (the approved one); undefined until there is exactly one. */
const snapshotDir = (): string | undefined => {
  const dirs = hashDirs();
  return dirs.length === 1 ? join(snapshotsDir(), dirs[0]) : undefined;
};
const liveSkill = () => join(pluginDir(), "skills", "hello", "SKILL.md");
const skillIn = (dir: string) => join(dir, "skills", "hello", "SKILL.md");

async function openPluginsPage(): Promise<void> {
  expect(await click(".settings-btn")).toBe(true);
  await waitFor(async () => (await text(".settings-nav-item")).includes("Plugins"), "Settings did not open");
  expect(await click(".settings-nav-item", "Plugins")).toBe(true);
  await waitFor(async () => (await text(".plugins-list")).length === 1, "the Plugins page never rendered");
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

async function closeSettings(): Promise<void> {
  await browser.keys("Escape");
  await waitFor(async () => (await text(".settings-nav-item")).length === 0, "Settings did not close");
}

describe("a plugin that equips agents", function () {
  let original = "";
  /** The approved snapshot folder, `plugin-agent/hello-agents/<hash>`. */
  let approvedDir = "";

  before(() => {
    // A copy from an earlier run would make the snapshot check pass without the plugin.
    rmSync(snapshotsDir(), { recursive: true, force: true });
    rmSync(pluginDir(), { recursive: true, force: true });
    mkdirSync(join(e2eDataDir(), "plugins"), { recursive: true });
    cpSync(resolve(`examples/plugins/${PLUGIN}`), pluginDir(), { recursive: true });
    original = readFileSync(liveSkill(), "utf8");
  });

  // Best effort: a failure part-way must not leave the plugin running for the next spec.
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
      console.warn(`[e2e] plugin-agents cleanup: ${(e as Error).message}`);
    }
  });

  it("names what it gives agents in the approval dialog", async () => {
    await openPluginsPage();
    await waitFor(
      async () => (await text(".plugin-row .plugin-name")).some((t) => t.startsWith(NAME)),
      "hello-agents was not listed",
    );
    expect(await switchOn()).toBe(false);
    expect(await click(SWITCH)).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 1, "the approval dialog did not open");
    const dialog = (await text(".plugin-consent"))[0];
    expect(dialog).toContain("It also gives the coding agents in your sessions:");
    expect(dialog).toContain("1 skill: hello");
  });

  it("approves it, copies the skills and registers its tool", async () => {
    expect(await click(".plugin-consent .ui-btn", "Turn on")).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 0, "the dialog did not close");
    await waitFor(switchOn, "the plugin did not switch on");
    // addTool did not throw: the example adds this command only after it, so it being in
    // the palette proves the plugin's onload ran past addTool (not that agents can call it).
    await closeSettings();
    await waitFor(async () => (await paletteLabels(NAME)).includes("Hello agents: tool ready"), "the tool-ready command is not in the palette");
    await waitFor(
      async () => { const d = snapshotDir(); return d !== undefined && existsSync(skillIn(d)); },
      "the skill snapshot was never written",
      15_000,
    );
    approvedDir = snapshotDir()!;
    expect(readFileSync(skillIn(approvedDir), "utf8")).toBe(original);
    const manifest = JSON.parse(readFileSync(join(approvedDir, ".claude-plugin", "plugin.json"), "utf8"));
    expect(manifest.name).toBe("conduit-plugin-hello-agents");
  });

  it("stops and asks again when a skill changes, and sessions keep the approved copy", async () => {
    appendFileSync(liveSkill(), "\nAlso wave.\n");
    await openPluginsPage();
    await waitFor(async () => ((await row()) ?? "").includes(CHANGED), "the changed-files notice never showed");
    // The plugin is unapproved now; the approved folder still holds the ORIGINAL text.
    expect(readFileSync(skillIn(approvedDir), "utf8")).toBe(original);
    await closeSettings();
  });

  it("can be turned off", async () => {
    await openPluginsPage();
    if (await switchOn()) {
      expect(await click(SWITCH)).toBe(true);
      await waitFor(async () => !(await switchOn()), "the plugin did not switch off");
    }
    expect(await switchOn()).toBe(false);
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
