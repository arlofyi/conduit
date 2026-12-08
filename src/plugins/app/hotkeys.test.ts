import { describe, expect, it } from "vitest";
import { matchesHotkey, parseHotkey } from "./hotkeys";

describe("hotkeys", () => {
  it("parses and matches per platform", () => {
    const h = parseHotkey("Mod+Shift+L")!;
    expect(h).toEqual({ mod: true, shift: true, alt: false, key: "l" });
    expect(matchesHotkey(h, { key: "L", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, true)).toBe(true);
    expect(matchesHotkey(h, { key: "L", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, false)).toBe(false);
    expect(matchesHotkey(h, { key: "l", metaKey: false, ctrlKey: true, shiftKey: true, altKey: false }, false)).toBe(true);
    expect(matchesHotkey(h, { key: "l", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, true)).toBe(false);
  });
  it("rejects a hotkey with no key or an unknown word", () => {
    expect(parseHotkey("Mod+Shift")).toBeNull();
    expect(parseHotkey("Hyper+L")).toBeNull();
    expect(parseHotkey("")).toBeNull();
  });
  it("refuses a hotkey with neither Mod nor Alt", () => {
    expect(parseHotkey("a")).toBeNull();
    expect(parseHotkey("Enter")).toBeNull();
    expect(parseHotkey("Shift+A")).toBeNull();
  });
  it("accepts Alt or Mod", () => {
    expect(parseHotkey("Alt+A")).toEqual({ mod: false, shift: false, alt: true, key: "a" });
    expect(parseHotkey("Mod+A")).toEqual({ mod: true, shift: false, alt: false, key: "a" });
  });
  it("Mod+Space matches the space bar's key", () => {
    const h = parseHotkey("Mod+Space")!;
    expect(h.key).toBe(" ");
    expect(matchesHotkey(h, { key: " ", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, true)).toBe(true);
  });
});
