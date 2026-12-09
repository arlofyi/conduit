import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BrowserNotSetUp } from "./availability";
import { BrowserRefused, createInAppBrowser } from "./browser";

const launch = vi.hoisted(() => ({ fails: new Error("unset") as Error }));
vi.mock("playwright-core", () => ({ chromium: { launchPersistentContext: async () => Promise.reject(launch.fails) } }));

const browser = () => createInAppBrowser({ dataDir: mkdtempSync(join(tmpdir(), "browser-start-")), notice: () => undefined });

describe("a browser that will not start", () => {
  it("says the driver is not set up, in those words alone, when that is why", async () => {
    launch.fails = new BrowserNotSetUp();
    const failed = await browser().open().catch((cause: unknown) => cause);
    expect(failed).toBeInstanceOf(BrowserNotSetUp);
    expect((failed as Error).message).not.toMatch(/Google Chrome installed/);
  });

  it("says Chrome is needed for any other reason", async () => {
    launch.fails = new Error("spawn ENOENT");
    const failed = await browser().open().catch((cause: unknown) => cause);
    expect(failed).toBeInstanceOf(BrowserRefused);
    expect((failed as Error).message).toMatch(/It needs Google Chrome installed on this computer\. spawn ENOENT/);
  });
});

describe("whether the person has the browser on show", () => {
  it("is so while its dock is open, before any page is", () => {
    const mine = browser();
    expect(mine.watched()).toBe(false);

    mine.show(true);
    expect(mine.watched()).toBe(true);

    mine.show(false);
    expect(mine.watched()).toBe(false);
  });
});
