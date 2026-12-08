import { describe, expect, it } from "vitest";
import { makeRequire, pickExport, wrapSource } from "./requireShim";

describe("requireShim", () => {
  it("resolves host modules and refuses others by name", () => {
    const req = makeRequire({ react: 1 });
    expect(req("react")).toBe(1);
    expect(() => req("fs")).toThrow('Cannot require "fs" in a Conduit plugin');
  });
  it("wraps the source as a default-exported function with a source url", () => {
    const w = wrapSource("module.exports = 1", "hello");
    expect(w.startsWith("export default function (module, exports, require) {\n")).toBe(true);
    expect(w).toContain("//# sourceURL=conduit-plugin://hello/main.js");
  });
  it("prefers a default export", () => {
    class A {}
    expect(pickExport({ default: A })).toBe(A);
    expect(pickExport(A)).toBe(A);
  });
});
