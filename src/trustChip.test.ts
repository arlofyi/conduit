import { describe, expect, it } from "vitest";
// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts)
import { readFileSync } from "node:fs";
import { trustChipOf } from "./trustChip";

describe("trustChipOf", () => {
  it("marks a siloed session in both modes: the silo applies whether or not private mode is on", () => {
    expect(trustChipOf({ silo: true, clearance: "public" }, false)).toBe("silo");
    expect(trustChipOf({ silo: true, clearance: "confidential" }, true)).toBe("silo");
  });

  it("shows a clearance only with private mode on, the one thing that switch still does", () => {
    expect(trustChipOf({ silo: false, clearance: "confidential" }, true)).toBe("conf");
    expect(trustChipOf({ silo: false, clearance: "internal" }, true)).toBe("internal");
    expect(trustChipOf({ silo: false, clearance: "confidential" }, false)).toBeNull();
    expect(trustChipOf({ silo: false }, true)).toBeNull();
  });
});

// Silo and local-only apply with private mode on or off (stage 0). The screens must not
// say otherwise; these are the sentences the stage 0 review found still saying it.
describe("private-mode wording", () => {
  const stale: [string, string][] = [
    ["src/components/Sidebar.tsx", "for the silo to take effect"],
    ["src/components/TrustPanel.tsx", "With private mode on, a session you mark"],
    ["src/components/Settings.tsx", "when off, every"],
    ["src/components/EndpointEditor.tsx", "Under private mode its routing is dropped"],
    ["src/components/NewSessionDialog.tsx", "under private mode it stays on local endpoints"],
    ["src/components/OpenCodePanel.tsx", "privateMode ? \" (sensitive sessions"],
  ];
  for (const [file, phrase] of stale) {
    it(`${file} no longer says the silo needs private mode`, () => {
      expect(readFileSync(file, "utf8")).not.toContain(phrase);
    });
  }
});
