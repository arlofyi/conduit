import { describe, expect, it } from "vitest";
import { updateErrorText } from "./updateMessages";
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
    expect(updateErrorText("network unreachable", LINUX)).toBe("network unreachable");
  });
});

describe("shiftShortcut", () => {
  it("writes the Mac glyphs only on a Mac", () => {
    expect(shiftShortcut(desktopOs(MAC), "K")).toBe("⇧⌘K");
    expect(shiftShortcut(desktopOs(LINUX), "K")).toBe("Ctrl+Shift+K");
    expect(shiftShortcut(desktopOs(WIN), "B")).toBe("Ctrl+Shift+B");
  });
});
