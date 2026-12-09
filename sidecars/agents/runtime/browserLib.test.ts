import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BROWSER_NOT_SET_UP, BrowserNotSetUp } from "../src/browser/availability";
import { chromium } from "./browserLib";

/** A library folder as the installer leaves it: `<lib>/<version>/package`, and `current` naming the version. */
function library(indexJs: string | null): string {
  const lib = mkdtempSync(join(tmpdir(), "browser-lib-"));
  if (indexJs !== null) {
    mkdirSync(join(lib, "9.9.9", "package"), { recursive: true });
    writeFileSync(join(lib, "9.9.9", "package", "package.json"), JSON.stringify({ name: "playwright-core", main: "index.js" }));
    writeFileSync(join(lib, "9.9.9", "package", "index.js"), indexJs);
    writeFileSync(join(lib, "current"), "9.9.9\n");
  }
  return lib;
}

describe("the browser's driver, loaded from where it was installed", () => {
  const before = process.env.CONDUIT_BROWSER_LIB;
  afterEach(() => {
    if (before === undefined) delete process.env.CONDUIT_BROWSER_LIB;
    else process.env.CONDUIT_BROWSER_LIB = before;
  });

  it("says the browser is not set up when nothing is installed", async () => {
    process.env.CONDUIT_BROWSER_LIB = library(null);
    await expect(chromium.launchPersistentContext("profile", {})).rejects.toThrow(BROWSER_NOT_SET_UP);
  });

  it("says the same when no folder is named at all", async () => {
    delete process.env.CONDUIT_BROWSER_LIB;
    await expect(chromium.launchPersistentContext("profile", {})).rejects.toThrow(BROWSER_NOT_SET_UP);
  });

  it("says the same for a library that is broken, and goes on running", async () => {
    process.env.CONDUIT_BROWSER_LIB = library('throw new Error("boom");');
    await expect(chromium.launchPersistentContext("profile", {})).rejects.toThrow(BROWSER_NOT_SET_UP);
    // By its kind, not its words: the browser passes this one on as "not set up", never as "Chrome would not start".
    await expect(chromium.launchPersistentContext("profile", {})).rejects.toBeInstanceOf(BrowserNotSetUp);

    process.env.CONDUIT_BROWSER_LIB = library("module.exports = {};");
    await expect(chromium.launchPersistentContext("profile", {})).rejects.toThrow(BROWSER_NOT_SET_UP);
  });

  it("hands the call to the installed library", async () => {
    process.env.CONDUIT_BROWSER_LIB = library(
      "module.exports = { chromium: { launchPersistentContext: async (dir, options) => ({ dir, channel: options.channel }) } };",
    );
    expect(await chromium.launchPersistentContext("profile", { channel: "chrome" })).toEqual({ dir: "profile", channel: "chrome" });
  });

  it("does not let a failure of the library itself pass for not being set up", async () => {
    process.env.CONDUIT_BROWSER_LIB = library(
      'module.exports = { chromium: { launchPersistentContext: async () => { throw new Error("Chrome would not start"); } } };',
    );
    await expect(chromium.launchPersistentContext("profile", {})).rejects.toThrow("Chrome would not start");
  });
});
