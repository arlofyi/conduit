import { describe, expect, it } from "vitest";
import {
  activeTabOr,
  clearSlotReports,
  firstSlotReport,
  menuItemsFor,
  pluginPageState,
  sidebarItemSelected,
  slotErrorKey,
} from "./select";

describe("plugin selection rules", () => {
  it("activeTabOr keeps a known tab and falls back from a gone plugin tab", () => {
    expect(activeTabOr("files", ["files", "changes"], [], "files")).toBe("files");
    expect(activeTabOr("plugin:a:t", ["files"], [{ id: "a:t" }], "files")).toBe("plugin:a:t");
    expect(activeTabOr("plugin:a:t", ["files"], [], "files")).toBe("files");
    expect(activeTabOr("nonsense", ["files"], [], "files")).toBe("files");
  });
  it("activeTabOr keeps a bottom built-in and rejects a plugin tab of the other zone", () => {
    const bottom = ["terminals", "session", "activity"] as const;
    expect(activeTabOr("terminals", bottom, [{ id: "a:t" }], "terminals")).toBe("terminals");
    expect(activeTabOr("plugin:a:top", bottom, [{ id: "a:t" }], "terminals")).toBe("terminals");
    expect(activeTabOr("activity", ["terminals", "session"], [], "terminals")).toBe("terminals");
  });
  it("menuItemsFor filters by kind and when, and survives a throwing when", () => {
    const t = { kind: "session", projectId: "p", sessionId: "s" } as const;
    const mk = (id: string, target: "session" | "project", when?: () => boolean) =>
      ({ id, pluginId: "a", target, label: id, when, run() {} });
    const out = menuItemsFor(
      [mk("1", "session"), mk("2", "project"), mk("3", "session", () => false), mk("4", "session", () => { throw new Error("x"); })],
      t,
    );
    expect(out.map((e) => e.id)).toEqual(["1"]);
  });
  it("pluginPageState finds a page or says missing", () => {
    const C = () => null;
    const e = { id: "a:x", pluginId: "a", viewId: "x", title: "X", component: C };
    expect(pluginPageState([e], "a", "x")).toEqual({ entry: e });
    expect(pluginPageState([e], "a", "y")).toEqual({ missing: true });
    expect(pluginPageState([e], "b", "x")).toEqual({ missing: true });
  });
  it("slotErrorKey", () => {
    expect(slotErrorKey("a", "status:x")).toBe("a:status:x");
  });

  it("a sidebar row is selected on its own page only", () => {
    const e = { id: "a:s", pluginId: "a", label: "S", onSelect() {}, pageViewId: "x" };
    expect(sidebarItemSelected(e, { name: "plugin", pluginId: "a", viewId: "x" })).toBe(true);
    expect(sidebarItemSelected(e, { name: "plugin", pluginId: "a", viewId: "y" })).toBe(false);
    expect(sidebarItemSelected(e, { name: "now" })).toBe(false);
    expect(sidebarItemSelected({ ...e, pageViewId: undefined }, { name: "plugin", pluginId: "a", viewId: "x" })).toBe(false);
  });
});

describe("slot error reports", () => {
  it("reports a key once, and again after its plugin's reports are cleared, but not a sibling's", () => {
    const a = slotErrorKey("a", "status:a:x");
    const ab = slotErrorKey("ab", "status:ab:x");
    expect(firstSlotReport(a)).toBe(true);
    expect(firstSlotReport(a)).toBe(false);
    expect(firstSlotReport(ab)).toBe(true);
    clearSlotReports("a");
    expect(firstSlotReport(a)).toBe(true);
    expect(firstSlotReport(ab)).toBe(false);
  });
});
