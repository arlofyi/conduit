import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { WANTED_VERSION, availability, browserReady, chromePlaces } from "./availability";
import paths from "./chromePaths.json";

const LIB = "/d/agents/browser-lib";
const MAC_CHROME = "/Applications/Google Chrome.app";

/** A machine with exactly these files, and `current` naming this version. */
const machine = (files: string[], current: string | null, more: Partial<Parameters<typeof availability>[0]> = {}) =>
  availability({
    libDir: LIB,
    platform: "darwin",
    env: {},
    home: "/Users/u",
    exists: (path) => files.includes(path),
    read: (path) => (path === `${LIB}/current` ? current : null),
    ...more,
  });

const installed = (version: string) => `${LIB}/${version}/package/package.json`;

describe("whether the browser can be used", () => {
  it("is ready with Chrome and the wanted library", () => {
    const found = machine([MAC_CHROME, installed(WANTED_VERSION)], `${WANTED_VERSION}\n`);
    expect(found).toEqual({ chrome: true, library: true, libraryVersion: WANTED_VERSION, wantedVersion: WANTED_VERSION });
    expect(browserReady(found)).toBe(true);
  });

  it("finds Chrome in the home Applications folder on macOS", () => {
    expect(machine(["/Users/u/Applications/Google Chrome.app"], null).chrome).toBe(true);
  });

  it("finds Chrome under Program Files on Windows, whatever the case of the variable's name", () => {
    const at = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    expect(machine([at], null, { platform: "win32", env: { PROGRAMFILES: "C:\\Program Files" } }).chrome).toBe(true);
  });

  it("skips a Windows place whose variable is not set, and never looks at a path without its root", () => {
    const asked: string[] = [];
    machine([], null, { platform: "win32", env: {}, exists: (path) => (asked.push(path), false) });
    expect(asked.filter((path) => path.includes("Chrome"))).toEqual([]);
  });

  it("finds Chrome on Linux, and says no on a platform it has no list for", () => {
    expect(machine(["/usr/bin/google-chrome-stable"], null, { platform: "linux" }).chrome).toBe(true);
    expect(machine(["/usr/bin/google-chrome-stable"], null, { platform: "freebsd" }).chrome).toBe(false);
  });

  it("is not ready without Chrome, or without the library", () => {
    expect(browserReady(machine([installed(WANTED_VERSION)], WANTED_VERSION))).toBe(false);
    expect(browserReady(machine([MAC_CHROME], null))).toBe(false);
  });

  it("says which version is there when it is not the one wanted", () => {
    const found = machine([MAC_CHROME, installed("1.0.0")], "1.0.0");
    expect(found.library).toBe(false);
    expect(found.libraryVersion).toBe("1.0.0");
  });

  it("does not believe current when the library it names is not there", () => {
    const found = machine([MAC_CHROME], WANTED_VERSION);
    expect(found.library).toBe(false);
    expect(found.libraryVersion).toBeNull();
  });

  it("does not believe a current that is a path", () => {
    for (const current of ["../x", "a/b", "a\\b", "..", ""]) {
      const found = machine([MAC_CHROME, `${LIB}/${current}/package/package.json`], current);
      expect(found.library, current).toBe(false);
      expect(found.libraryVersion, current).toBeNull();
    }
  });

  it("has a list of places for each of the three platforms", () => {
    expect(Object.keys(paths).sort()).toEqual(["darwin", "linux", "win32"]);
    expect(chromePlaces("darwin", {}, "/Users/u")).toEqual([MAC_CHROME, "/Users/u/Applications/Google Chrome.app"]);
  });

  it("wants the version the engine was written against", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    expect(pkg.dependencies["playwright-core"]).toBe(WANTED_VERSION);
  });
});
