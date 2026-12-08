import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { e2eDataDir } from "../wdio.conf";

/**
 * A full-access plugin that adds to the app's UI, end to end: `examples/plugins/hello-views`
 * approved through the dialog, then its sidebar row and page, its Settings page, its
 * right-column tab, its theme, and finally turned off while its page is showing.
 *
 * Specs share one app instance and one data directory, so nothing here assumes a clean
 * Plugins list (the hello-app spec may have left its plugin listed) and the spec leaves
 * the app as it found it: the theme restored and the plugin switched off.
 *
 * The project for the right-column tab comes from the New Project dialog, as in
 * `new-project.e2e.ts`: a folder in a fresh temp directory (the dialog git-initializes
 * it), with no session, so no agent is started.
 *
 * Every element the plugin draws carries a `hello-views-` class, so the assertions do not
 * depend on the app's layout.
 */

type Project = { id: string; name: string };

const PLUGIN = "hello-views";
const NAME = "Hello views";
const SWITCH = `[role="switch"][aria-label="Enable ${NAME}"]`;
const SETTINGS_SECTION = `.settings-nav-item[data-section="plugin:${PLUGIN}:hello"]`;
const PROJECT = "plugin-views-e2e";

const invoke = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
  browser.execute(
    (c: string, a: Record<string, unknown> | undefined) => (window as any).__TAURI__.core.invoke(c, a),
    cmd,
    args,
  ) as Promise<T>;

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

/** Click the element matching `selector` that CONTAINS a child `inner` with exact text. */
const clickByChild = (selector: string, inner: string, exact: string): Promise<boolean> =>
  browser.execute(
    (sel: string, child: string, want: string) => {
      const el = Array.from(document.querySelectorAll<HTMLElement>(sel)).find(
        (e) => (e.querySelector(child)?.textContent ?? "").trim() === want,
      );
      el?.click();
      return !!el;
    },
    selector,
    inner,
    exact,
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

const switchOn = (): Promise<boolean> =>
  browser.execute(
    (sel: string) => document.querySelector<HTMLElement>(sel)?.getAttribute("aria-checked") === "true",
    SWITCH,
  ) as Promise<boolean>;

/** `--accent` as the theme set it on the root element. */
const accent = (): Promise<string> =>
  browser.execute(() =>
    (
      document.documentElement.style.getPropertyValue("--accent") ||
      getComputedStyle(document.documentElement).getPropertyValue("--accent")
    )
      .trim()
      .toLowerCase(),
  ) as Promise<string>;

const navRowNames = (): Promise<string[]> => text(".nav-row .name");

async function openSettings(): Promise<void> {
  expect(await click(".settings-btn")).toBe(true);
  await waitFor(async () => (await text(".settings-nav-item")).includes("Plugins"), "Settings did not open");
}

async function openPluginsPage(): Promise<void> {
  await openSettings();
  expect(await click(".settings-nav-item", "Plugins")).toBe(true);
  await waitFor(async () => (await text(".plugins-list")).length === 1, "the Plugins page never rendered");
}

async function closeSettings(): Promise<void> {
  await browser.keys("Escape");
  await waitFor(async () => (await text(".settings-nav-item")).length === 0, "Settings did not close");
}

/** The theme switcher's rows and the one checked now, read with the popover open and
 *  left closed. */
async function themeRows(): Promise<{ labels: string[]; checked: string | null }> {
  expect(await click(".theme-btn")).toBe(true);
  await waitFor(async () => (await count(".theme-popover")) === 1, "the theme switcher did not open");
  const labels = await text(".theme-row .theme-row-label");
  const checked = (await browser.execute(() => {
    const row = Array.from(document.querySelectorAll(".theme-row")).find((r) => r.querySelector(".theme-check"));
    return row?.querySelector(".theme-row-label")?.textContent?.trim() ?? null;
  })) as string | null;
  expect(await click(".theme-btn")).toBe(true);
  await waitFor(async () => (await count(".theme-popover")) === 0, "the theme switcher did not close");
  return { labels, checked };
}

async function pickTheme(label: string): Promise<void> {
  expect(await click(".theme-btn")).toBe(true);
  await waitFor(async () => (await count(".theme-popover")) === 1, "the theme switcher did not open");
  expect(await clickByChild(".theme-row", ".theme-row-label", label)).toBe(true);
  await waitFor(async () => (await count(".theme-popover")) === 0, "the theme switcher did not close");
}

describe("a plugin that adds to the app", () => {
  /** The theme row that was checked before this spec, restored at the end. */
  let previousTheme: string | null = null;

  before(() => {
    mkdirSync(join(e2eDataDir(), "plugins"), { recursive: true });
    cpSync(resolve(`examples/plugins/${PLUGIN}`), join(e2eDataDir(), "plugins", PLUGIN), { recursive: true });
  });

  // Best effort: a failure part-way must not leave the next spec under a red theme or with
  // this plugin's rows in the sidebar.
  after(async () => {
    try {
      await browser.keys("Escape");
      if (previousTheme && (await browser.execute(() => !!document.documentElement.dataset.pluginTheme))) {
        await pickTheme(previousTheme);
      }
      if ((await count(SWITCH)) === 0 && (await navRowNames()).includes("Hello")) {
        await openPluginsPage();
        if (await switchOn()) await click(SWITCH);
        await closeSettings();
      }
    } catch (e) {
      console.warn(`[e2e] plugin-views cleanup: ${(e as Error).message}`);
    }
  });

  it("approves Hello views, and its sidebar row opens its page", async () => {
    await openPluginsPage();
    await waitFor(
      async () => (await text(".plugin-row .plugin-name")).some((t) => t.startsWith(NAME)),
      "hello-views was not listed",
    );
    expect(await switchOn()).toBe(false);
    expect(await click(SWITCH)).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 1, "the approval dialog did not open");
    expect(await click(".plugin-consent .ui-btn", "Turn on")).toBe(true);
    await waitFor(async () => (await text(".plugin-consent")).length === 0, "the dialog did not close");
    await waitFor(switchOn, "the plugin did not switch on");
    await closeSettings();

    await waitFor(async () => (await navRowNames()).includes("Hello"), "no Hello row in the sidebar");
    expect(await click(".nav-row", "Hello")).toBe(true);
    await waitFor(
      async () => (await text(".hello-views-page")).includes("Hello from a plugin page"),
      "the plugin page did not show",
    );
    expect(await browser.execute(() => window.location.hash)).toBe(`#/plugin/${PLUGIN}/home`);
    // The status item is up while the plugin runs. Its sibling `broken` throws on purpose:
    // that empties only its own slot, so `hello` shows and the sidebar survived, with its
    // built-in Now row and the plugin's Hello row.
    expect(await text(".plugin-status .hello-views-status")).toEqual(["hello"]);
    const rows = await navRowNames();
    expect(rows).toContain("Now");
    expect(rows).toContain("Hello");
  });

  it("lists its Settings page under a search, and opens it", async () => {
    await openSettings();
    await setReactInput('input[aria-label="Search settings"]', "Hello");
    await waitFor(async () => (await count(SETTINGS_SECTION)) === 1, "the Hello settings page was not found");
    expect(await text(SETTINGS_SECTION)).toEqual(["Hello"]);
    expect(await click(SETTINGS_SECTION)).toBe(true);
    await waitFor(
      async () => (await text(".hello-views-settings")).includes("Hello settings"),
      "the plugin's Settings page did not show",
    );
    await closeSettings();
  });

  it("adds a Hello tab to the right column of an open project", async () => {
    const parent = mkdtempSync(join(tmpdir(), "conduit-e2e-pviews-"));
    await browser.execute(() => (window as any).__TAURI__.event.emit("menu", "new-project"));
    await $(".np-dialog").waitForExist({ timeout: 5_000 });
    await setReactInput(".np-name", PROJECT);
    await setReactInput(".np-location", parent);
    await $(".np-submit").click();
    // Adding a project opens it.
    await browser.waitUntil(async () => (await browser.execute(() => window.location.hash)).startsWith("#/project/"), {
      timeout: 15_000,
      timeoutMsg: "the new project never opened",
    });
    const project = (await invoke<Project[]>("load_projects")).find((p) => p.name === PROJECT);
    if (!project) throw new Error("the project was not created");

    await waitFor(async () => (await text(".panel-tab")).includes("Hello"), "no Hello tab in the right column");
    expect(await click(".panel-tab", "Hello")).toBe(true);
    await waitFor(
      async () => (await text(".hello-views-tab")).some((t) => t.startsWith("Hello tab for")),
      "the Hello tab did not show",
    );
    expect(await text(".hello-views-tab")).toEqual([`Hello tab for ${project.id}`]);
    // Leave the column on a built-in tab, as the next spec expects to find it.
    expect(await click(".panel-tab", "Files")).toBe(true);
  });

  it("adds Hello Red to the theme switcher, and switching back restores the accent", async () => {
    const rows = await themeRows();
    expect(rows.labels).toContain("Hello Red");
    previousTheme = rows.checked;
    if (!previousTheme) throw new Error("no theme row was checked");
    const before = await accent();
    expect(before).not.toBe("#ff5555");

    await pickTheme("Hello Red");
    await waitFor(async () => (await accent()) === "#ff5555", "--accent did not become #ff5555");
    const attrs = (await browser.execute(() => ({
      theme: document.documentElement.dataset.theme ?? null,
      plugin: document.documentElement.dataset.pluginTheme ?? null,
    }))) as { theme: string | null; plugin: string | null };
    // data-theme stays the BASE built-in; the plugin theme rides its own attribute.
    expect(attrs).toEqual({ theme: "warm-near-black", plugin: `plugin:${PLUGIN}:red` });

    await pickTheme(previousTheme);
    await waitFor(async () => (await accent()) === before, "--accent was not restored");
    expect(await browser.execute(() => document.documentElement.dataset.pluginTheme ?? null)).toBe(null);
  });

  it("turned off on its own page: the page says so, and everything it added is gone", async () => {
    expect(await click(".nav-row", "Hello")).toBe(true);
    await waitFor(
      async () => (await text(".hello-views-page")).includes("Hello from a plugin page"),
      "the plugin page did not show",
    );

    await openPluginsPage();
    expect(await click(SWITCH)).toBe(true);
    await waitFor(async () => !(await switchOn()), "the plugin did not switch off");
    await closeSettings();

    // The route stays; the page says its plugin is not running, and the app is still up.
    expect(await browser.execute(() => window.location.hash)).toBe(`#/plugin/${PLUGIN}/home`);
    await waitFor(
      async () => (await text(".global-view p")).includes("This page's plugin is not running."),
      "the missing-plugin notice did not show",
    );
    expect(await count(".hello-views-page")).toBe(0);
    expect(await count(".sidebar")).toBe(1);

    expect(await navRowNames()).not.toContain("Hello");
    expect(await count(".hello-views-status")).toBe(0);
    expect(await text(".plugin-status")).not.toContain("hello");

    await openSettings();
    expect(await count(SETTINGS_SECTION)).toBe(0);
    await setReactInput('input[aria-label="Search settings"]', "Hello");
    await browser.pause(300);
    expect(await count(SETTINGS_SECTION)).toBe(0);
    await browser.keys("Escape"); // clears the search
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
