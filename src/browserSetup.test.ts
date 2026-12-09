import { describe, expect, it } from "vitest";
import { browserSetting } from "./browserSetup";

const fact = (chrome: boolean, libraryVersion: string | null) => ({
  chrome,
  library: libraryVersion === "2",
  libraryVersion,
  wantedVersion: "2",
});

describe("what Settings says about the in-app browser", () => {
  it("says it is ready, and offers only to remove the driver", () => {
    expect(browserSetting(fact(true, "2"))).toEqual({ line: "Ready. Driver 2, with the Chrome on this computer.", action: null, canRemove: true, needsChrome: false });
  });

  it("offers the install when there is no driver", () => {
    expect(browserSetting(fact(true, null))).toMatchObject({ line: "Not set up. Conduit needs to download a small driver for Chrome.", action: "install", canRemove: false });
  });

  it("offers an update when an older driver is here, and it can still be removed", () => {
    expect(browserSetting(fact(true, "1"))).toMatchObject({ line: "Driver 1 is installed. This version of Conduit needs 2.", action: "update", canRemove: true });
  });

  it("says Chrome is missing, whatever else is true", () => {
    expect(browserSetting(fact(false, "2"))).toMatchObject({ line: "The driver is installed. Google Chrome was not found on this computer.", action: null, needsChrome: true });
    expect(browserSetting(fact(false, null))).toMatchObject({ action: "install", needsChrome: true });
    expect(browserSetting(fact(false, null)).line).toMatch(/Google Chrome was not found on this computer\.$/);
  });

  it("never names a kind of computer", () => {
    for (const f of [fact(true, "2"), fact(true, null), fact(true, "1"), fact(false, "2"), fact(false, null)]) {
      expect(browserSetting(f).line).not.toMatch(/\bMac\b/);
    }
  });
});
