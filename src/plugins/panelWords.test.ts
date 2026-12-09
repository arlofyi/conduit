import { describe, expect, it } from "vitest";
import { failureLine, removeQuestion, restartChoice, SAFE_MODE_NOTICE } from "./panelWords";

describe("removeQuestion", () => {
  it("names the plugin and the folder that is deleted", () => {
    expect(removeQuestion({ id: "hello-app", name: "Hello" }, "/Users/a/Library/Application Support/ConduitTauri/plugins")).toBe(
      "Remove Hello? This deletes /Users/a/Library/Application Support/ConduitTauri/plugins/hello-app and everything in it. It cannot be undone.",
    );
  });

  it("uses the folder's own separator on Windows", () => {
    expect(removeQuestion({ id: "x" }, "C:\\Users\\a\\AppData\\Roaming\\ConduitTauri\\plugins\\")).toContain(
      "C:\\Users\\a\\AppData\\Roaming\\ConduitTauri\\plugins\\x and everything",
    );
  });

  it("still says a folder is deleted when the path is not known", () => {
    expect(removeQuestion({ id: "x", name: null }, null)).toBe(
      "Remove x? This deletes its folder, x, in the plugins folder and everything in it. It cannot be undone.",
    );
  });

  it("warns that a developer-mode plugin's folder is its source", () => {
    expect(removeQuestion({ id: "x", dev: true }, null)).toContain("that folder is its source");
    expect(removeQuestion({ id: "x", dev: false }, null)).not.toContain("source");
  });

  it("keeps a name on one line", () => {
    expect(removeQuestion({ id: "x", name: "A\nB" }, null)).toContain("Remove A B?");
  });
});

describe("failureLine", () => {
  it("gives the reason, or says so plainly when there is none", () => {
    expect(failureLine("remove Hello", new Error("Permission denied (os error 13)"))).toBe(
      "Could not remove Hello: Conduit is not allowed to change it. Check the folder's permissions.",
    );
    expect(failureLine("restart", "No such file or directory (os error 2)")).not.toMatch(/os error/);
    expect(failureLine("turn on Hello", "invalid plugin id")).toBe("Could not turn on Hello: invalid plugin id");
    expect(failureLine("remove Hello", "busy")).toBe("Could not remove Hello: busy");
    expect(failureLine("open the plugins folder", "")).toBe("Could not open the plugins folder.");
  });
});

describe("restartChoice", () => {
  it("offers the way out of a launch without plugins, never the way back in", () => {
    expect(restartChoice(false)).toEqual({ label: "Restart without plugins", safe: true });
    expect(restartChoice(true)).toEqual({ label: "Restart with plugins", safe: false });
    expect(SAFE_MODE_NOTICE).toMatch(/Restart Conduit to turn them back on/);
  });
});
