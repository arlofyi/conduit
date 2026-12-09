import { describe, expect, it } from "vitest";
import { browserKey } from "./browserKey";

const key = (over: Partial<Parameters<typeof browserKey>[0]>) => ({ key: "b", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });

describe("the key that opens the browser beside a chat", () => {
  it("is Option+Command+B on macOS", () => {
    expect(browserKey(key({ metaKey: true, altKey: true }), true)).toBe(true);
    // With Option held, macOS reports the character the key types, not the letter.
    expect(browserKey(key({ key: "∫", code: "KeyB", metaKey: true, altKey: true }), true)).toBe(true);
  });

  it("is Ctrl+Alt+B elsewhere", () => {
    expect(browserKey(key({ ctrlKey: true, altKey: true }), false)).toBe(true);
    expect(browserKey(key({ ctrlKey: true, altKey: true, key: "B" }), false)).toBe(true);
  });

  it("is never the task board's key, or a plain letter", () => {
    expect(browserKey(key({ metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(browserKey(key({ metaKey: true, altKey: true, shiftKey: true }), true)).toBe(false);
    expect(browserKey(key({ metaKey: true }), true)).toBe(false);
    expect(browserKey(key({}), true)).toBe(false);
  });

  it("does not answer to the other platform's keys", () => {
    expect(browserKey(key({ ctrlKey: true, altKey: true }), true)).toBe(false);
    expect(browserKey(key({ metaKey: true, altKey: true }), false)).toBe(false);
  });

  it("is not AltGr+B, which Windows reports as Ctrl+Alt and which types a character on some layouts", () => {
    const altGr = { ...key({ ctrlKey: true, altKey: true }), getModifierState: (name: string) => name === "AltGraph" };
    expect(browserKey(altGr, false)).toBe(false);
    const plain = { ...key({ ctrlKey: true, altKey: true }), getModifierState: () => false };
    expect(browserKey(plain, false)).toBe(true);
  });
});
