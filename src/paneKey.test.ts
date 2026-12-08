import { describe, expect, it } from "vitest";
import { paneKey, type KeyLike } from "./paneKey";

const k = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("paneKey", () => {
  it("splits right and down on macOS", () => {
    expect(paneKey(k("\\", { metaKey: true, code: "Backslash" }), true)).toEqual({ kind: "split", side: "right" });
    expect(paneKey(k("|", { metaKey: true, shiftKey: true, code: "Backslash" }), true)).toEqual({
      kind: "split",
      side: "bottom",
    });
  });
  it("moves focus with Opt+Cmd+Arrow on macOS", () => {
    expect(paneKey(k("ArrowLeft", { metaKey: true, altKey: true }), true)).toEqual({ kind: "focus", side: "left" });
    expect(paneKey(k("ArrowDown", { metaKey: true, altKey: true }), true)).toEqual({ kind: "focus", side: "bottom" });
  });
  it("leaves plain and other-modifier presses alone on macOS", () => {
    expect(paneKey(k("\\"), true)).toBeNull();
    expect(paneKey(k("ArrowLeft", { metaKey: true }), true)).toBeNull(); // line start in a field
    expect(paneKey(k("ArrowLeft", { altKey: true }), true)).toBeNull(); // word left in a shell
    expect(paneKey(k("\\", { metaKey: true, ctrlKey: true }), true)).toBeNull();
  });
  it("never takes Ctrl+\\ off Windows and Linux: it is SIGQUIT in a terminal", () => {
    expect(paneKey(k("\\", { ctrlKey: true, code: "Backslash" }), false)).toBeNull();
    expect(paneKey(k("\\", { ctrlKey: true, altKey: true, code: "Backslash" }), false)).toEqual({
      kind: "split",
      side: "right",
    });
    expect(paneKey(k("|", { ctrlKey: true, altKey: true, shiftKey: true, code: "Backslash" }), false)).toEqual({
      kind: "split",
      side: "bottom",
    });
    expect(paneKey(k("ArrowUp", { ctrlKey: true, altKey: true }), false)).toEqual({ kind: "focus", side: "top" });
    expect(paneKey(k("ArrowUp", { ctrlKey: true }), false)).toBeNull();
  });
});
