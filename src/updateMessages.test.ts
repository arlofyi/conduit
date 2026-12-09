import { describe, expect, it } from "vitest";
import { aboutUpdateStatus, updateErrorText } from "./updateMessages";
import { autoThemeLabel, desktopOs, revealLabel, shiftShortcut } from "./platform";

const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; V2405A) AppleWebKit/537.36";
const NO_TARGET =
  'None of the fallback platforms `["linux-x86_64-deb", "linux-x86_64"]` were found in the response `platforms` object';

describe("desktopOs", () => {
  it("names each desktop webview, and does not mistake Android for Linux", () => {
    expect(desktopOs(LINUX)).toBe("linux");
    expect(desktopOs(MAC)).toBe("mac");
    expect(desktopOs(WIN)).toBe("windows");
    expect(desktopOs(ANDROID)).toBe("other");
  });
});

describe("platform labels", () => {
  it("never promises Finder off a Mac", () => {
    expect(revealLabel("mac")).toBe("Reveal in Finder");
    expect(revealLabel("windows")).toBe("Reveal in File Explorer");
    expect(revealLabel("linux")).toBe("Open containing folder");
    expect(autoThemeLabel("linux")).toBe("Auto · match system");
    expect(autoThemeLabel("mac")).toBe("Auto · match macOS");
  });
});

describe("updateErrorText", () => {
  it("explains a release with no Linux build, on Linux", () => {
    expect(updateErrorText(new Error(NO_TARGET), LINUX)).toMatch(/no Linux update yet/);
  });

  it("leaves the same error untouched elsewhere: there it is a real fault", () => {
    expect(updateErrorText(new Error(NO_TARGET), MAC)).toContain("fallback platforms");
  });

  it("passes any other Linux error through", () => {
    // Not a network error: those are worded (see below). Anything unrecognised is kept.
    expect(updateErrorText("signature did not verify", LINUX)).toBe("signature did not verify");
  });
});

describe("shiftShortcut", () => {
  it("writes the Mac glyphs only on a Mac", () => {
    expect(shiftShortcut(desktopOs(MAC), "K")).toBe("⇧⌘K");
    expect(shiftShortcut(desktopOs(LINUX), "K")).toBe("Ctrl+Shift+K");
    expect(shiftShortcut(desktopOs(WIN), "B")).toBe("Ctrl+Shift+B");
  });
});

describe("updateErrorText", () => {
  it("says the server was not reached instead of printing the transport error", () => {
    const text = updateErrorText(
      "error sending request for url (https://github.com/x/releases/latest/download/latest.json)",
      MAC,
    );
    expect(text).toBe("Could not reach the update server. Check the connection and try again.");
  });

  it("leaves an error it has no words for as it is", () => {
    expect(updateErrorText("signature mismatch", MAC)).toBe("signature mismatch");
  });
});

describe("aboutUpdateStatus", () => {
  const at = (n: number) => `T${n}`;

  it("does not claim to be up to date before any check", () => {
    const text = aboutUpdateStatus("idle", null, null, { kind: "never" }, at);
    expect(text).toBe("Not checked yet since Conduit started.");
    expect(text).not.toMatch(/up to date/i);
  });

  it("says up to date only after a check that found nothing newer, with the time", () => {
    expect(aboutUpdateStatus("idle", null, null, { kind: "current", at: 7 }, at)).toBe(
      "You're up to date. Checked at T7.",
    );
  });

  it("says a failed check failed, and why", () => {
    const text = aboutUpdateStatus(
      "idle",
      null,
      null,
      { kind: "failed", reason: "Could not reach the update server.", at: 9 },
      at,
    );
    expect(text).toBe("The last check, at T9, failed: Could not reach the update server.");
    expect(text).not.toMatch(/up to date/i);
  });

  it("keeps naming a version that was put off with Later", () => {
    const text = aboutUpdateStatus("idle", null, null, { kind: "postponed", version: "0.60.0", at: 1 }, at);
    expect(text).toContain("0.60.0");
    expect(text).not.toMatch(/up to date/i);
  });

  it("lets a live phase speak before the last result", () => {
    const last = { kind: "current", at: 1 } as const;
    expect(aboutUpdateStatus("checking", null, null, last, at)).toBe("Checking…");
    expect(aboutUpdateStatus("downloading", "0.60.0", null, last, at)).toBe("Downloading…");
    expect(aboutUpdateStatus("available", "0.60.0", null, last, at)).toBe("Conduit 0.60.0 is available.");
    expect(aboutUpdateStatus("error", "0.60.0", "disk full", last, at)).toBe("Update failed: disk full");
  });
});
