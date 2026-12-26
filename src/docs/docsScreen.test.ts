import { describe, expect, it } from "vitest";
import { docsScreen } from "./docsScreen";

describe("docsScreen", () => {
  it("shows What changed whether or not a vault is attached (review I2)", () => {
    expect(docsScreen("attached", true)).toBe("changes");
    expect(docsScreen("none", true)).toBe("changes");
    expect(docsScreen("unreadable", true)).toBe("changes");
  });

  it("otherwise shows the vault, or the gate that offers memory too", () => {
    expect(docsScreen("attached", false)).toBe("vault");
    expect(docsScreen("none", false)).toBe("gate");
    expect(docsScreen("choose", false)).toBe("gate");
    expect(docsScreen(null, false)).toBe("loading");
  });
});
