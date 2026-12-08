import { describe, expect, it } from "vitest";
import { navKey } from "./navKey";

const k = (o: Partial<Parameters<typeof navKey>[0]>) => ({
  key: "", code: "", metaKey: false, altKey: false, ctrlKey: false, shiftKey: false, ...o,
});
const ctx = (o: Partial<Parameters<typeof navKey>[1]> = {}) => ({
  mac: true, inTerminal: false, inEditor: false, inTextField: false, ...o,
});
const cmdL = k({ metaKey: true, key: "[", code: "BracketLeft" });
const cmdR = k({ metaKey: true, key: "]", code: "BracketRight" });
const altL = k({ altKey: true, key: "ArrowLeft", code: "ArrowLeft" });
const altR = k({ altKey: true, key: "ArrowRight", code: "ArrowRight" });

describe("navKey on macOS", () => {
  it("Cmd+[ and Cmd+] navigate", () => {
    expect(navKey(cmdL, ctx())).toBe("back");
    expect(navKey(cmdR, ctx())).toBe("forward");
  });
  it("work in a terminal", () => {
    expect(navKey(cmdL, ctx({ inTerminal: true, inTextField: true }))).toBe("back");
    expect(navKey(cmdR, ctx({ inTerminal: true, inTextField: true }))).toBe("forward");
  });
  it("not in an editor or a text field", () => {
    expect(navKey(cmdL, ctx({ inEditor: true }))).toBeNull();
    expect(navKey(cmdR, ctx({ inEditor: true, inTextField: true }))).toBeNull();
    expect(navKey(cmdL, ctx({ inTextField: true }))).toBeNull();
  });
  it("extra modifiers make it null", () => {
    expect(navKey({ ...cmdL, shiftKey: true }, ctx())).toBeNull();
    expect(navKey({ ...cmdL, ctrlKey: true }, ctx())).toBeNull();
    // US layout: Option+[ types a curly quote, so this is not "back".
    expect(navKey(k({ metaKey: true, altKey: true, key: "\u201c", code: "BracketLeft" }), ctx())).toBeNull();
  });
  it("German-style layout: Cmd+Option+5 types [ and navigates", () => {
    expect(navKey(k({ metaKey: true, altKey: true, key: "[", code: "Digit5" }), ctx())).toBe("back");
    expect(navKey(k({ metaKey: true, altKey: true, key: "]", code: "Digit6" }), ctx())).toBe("forward");
    expect(navKey(k({ metaKey: true, altKey: true, ctrlKey: true, key: "[", code: "Digit5" }), ctx())).toBeNull();
  });
  it("ignores auto-repeat", () => {
    expect(navKey({ ...cmdL, repeat: true }, ctx())).toBeNull();
    expect(navKey({ ...altL, repeat: true }, ctx({ mac: false }))).toBeNull();
  });
  it("Alt+Arrow does not navigate on macOS", () => {
    expect(navKey(altL, ctx())).toBeNull();
  });
  it("matches by physical key on a layout that moves the brackets", () => {
    expect(navKey(k({ metaKey: true, key: "ö", code: "BracketLeft" }), ctx())).toBe("back");
  });
});

describe("navKey on Windows and Linux", () => {
  const w = (o: Partial<Parameters<typeof navKey>[1]> = {}) => ctx({ mac: false, ...o });
  it("Alt+Left and Alt+Right navigate", () => {
    expect(navKey(altL, w())).toBe("back");
    expect(navKey(altR, w())).toBe("forward");
  });
  it("not in a terminal, an editor or a text field", () => {
    expect(navKey(altL, w({ inTerminal: true }))).toBeNull();
    expect(navKey(altL, w({ inTerminal: true, inTextField: true }))).toBeNull();
    expect(navKey(altR, w({ inEditor: true }))).toBeNull();
    expect(navKey(altR, w({ inTextField: true }))).toBeNull();
  });
  it("extra modifiers make it null", () => {
    expect(navKey({ ...altL, shiftKey: true }, w())).toBeNull();
    expect(navKey({ ...altL, ctrlKey: true }, w())).toBeNull();
    expect(navKey({ ...altL, metaKey: true }, w())).toBeNull();
  });
  it("Cmd+[ does not navigate", () => {
    expect(navKey(cmdL, w())).toBeNull();
  });
});
