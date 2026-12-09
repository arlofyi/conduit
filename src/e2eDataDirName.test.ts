import { describe, expect, it } from "vitest";
import { e2eDataDirName } from "./e2eDataDirName";

describe("e2eDataDirName", () => {
  it("defaults for undefined and empty", () => {
    expect(e2eDataDirName(undefined)).toBe("ConduitTauri-e2e");
    expect(e2eDataDirName("")).toBe("ConduitTauri-e2e");
  });
  it("accepts a suffixed name", () => {
    expect(e2eDataDirName("ConduitTauri-e2e-plugins")).toBe("ConduitTauri-e2e-plugins");
  });
  it.each(["ConduitTauri", "ConduitTauri-dev", "ConduitTauri-e2e/../ConduitTauri", "ConduitTauri-e2e/x", "ConduitTauri-e2e.x", "x-e2e"])(
    "refuses %s",
    (v) => expect(() => e2eDataDirName(v)).toThrow(),
  );
});
