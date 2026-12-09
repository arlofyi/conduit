import { describe, expect, it } from "vitest";
import { browserDockShows, browserSetupRows } from "./setupRows";

const found = (chrome: boolean, library: boolean, libraryVersion: string | null = null) => ({ chrome, library, libraryVersion, wantedVersion: "2" });

describe("what the browser still needs", () => {
  it("is nothing when Chrome and the driver are both here", () => {
    expect(browserSetupRows(found(true, true, "2"))).toEqual([]);
  });

  it("lists the driver first, then Chrome, each with its way forward", () => {
    expect(browserSetupRows(found(false, false)).map((row) => [row.id, row.action])).toEqual([
      ["library", "install"],
      ["chrome", "download-chrome"],
    ]);
  });

  it("asks for an update, not an install, when an older driver is here", () => {
    const [row] = browserSetupRows(found(true, false, "1"));
    expect(row).toMatchObject({ id: "library", action: "update" });
    expect(row!.line).toBe("Needs an update for this version of Conduit.");
  });

  it("says what each thing is in plain words, and never names a kind of computer", () => {
    const rows = browserSetupRows(found(false, false));
    expect(rows[0]).toMatchObject({ title: "Browser driver", line: "A small download Conduit needs to run Chrome for your agents." });
    expect(rows[1]).toMatchObject({ title: "Google Chrome", line: "The browser uses the Chrome installed on this computer." });
    for (const row of rows) expect(`${row.title} ${row.line}`).not.toMatch(/\bMac\b/);
  });
});

describe("what the browser's dock draws", () => {
  it("waits while it does not yet know", () => {
    expect(browserDockShows(undefined, false)).toBe("loading");
  });

  it("draws the browser when it can be used", () => {
    expect(browserDockShows(found(true, true, "2"), false)).toBe("browser");
  });

  it("draws the setup rows when something is missing", () => {
    expect(browserDockShows(found(true, false), false)).toBe("setup");
    expect(browserDockShows(found(false, true, "2"), false)).toBe("setup");
  });

  it("draws the setup rows the moment the engine refuses, even if it was ready a second ago", () => {
    // The driver was removed, or Chrome deleted, while the dock was open.
    expect(browserDockShows(found(true, true, "2"), true)).toBe("setup");
  });

  it("says so when the engine cannot be asked at all", () => {
    expect(browserDockShows(undefined, false, true)).toBe("unreachable");
  });
});
