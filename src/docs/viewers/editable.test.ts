import { describe, expect, it } from "vitest";
import { readOnlyReason } from "./editable";

describe("readOnlyReason", () => {
  it("edits a faithful file of ordinary size outside Conduit's pages", () => {
    expect(readOnlyReason("data/t.csv", "a,b\n", { faithful: true, tooLarge: false })).toBeNull();
  });

  it("never edits Conduit's generated pages (D2, 6.9)", () => {
    for (const p of ["_conduit/t.csv", "_Conduit/b.canvas", "_conduit. /x.csv"]) {
      expect(readOnlyReason(p, "a\n", { faithful: true, tooLarge: false }), p).toMatch(/Conduit writes/);
    }
  });

  it("says why when the file is too large or would change shape", () => {
    expect(readOnlyReason("t.csv", "", { faithful: true, tooLarge: true })).toMatch(/too large/);
    expect(readOnlyReason("t.csv", "", { faithful: false, tooLarge: false })).toMatch(/without changing its layout/);
  });
});
