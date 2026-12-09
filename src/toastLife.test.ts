import { describe, expect, it } from "vitest";
import { toastLifeMs, TOAST_MS } from "./toastLife";

describe("toastLifeMs", () => {
  it("keeps a plain toast as long as it always was", () => {
    expect(toastLifeMs(false)).toBe(TOAST_MS);
    expect(TOAST_MS).toBe(4000);
  });
  it("gives a toast with a button longer, so the button can be reached", () => {
    expect(toastLifeMs(true)).toBeGreaterThanOrEqual(2 * TOAST_MS);
  });
});
