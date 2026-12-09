import { describe, expect, it } from "vitest";
import { readingMs, toastLifeMs, TOAST_ERROR_MS, TOAST_MAX_MS, TOAST_MS } from "./toastLife";

describe("toastLifeMs", () => {
  it("keeps a plain toast as long as it always was", () => {
    expect(toastLifeMs(false)).toBe(TOAST_MS);
    expect(TOAST_MS).toBe(4000);
  });
  it("gives a toast with a button longer, so the button can be reached", () => {
    expect(toastLifeMs(true)).toBeGreaterThanOrEqual(2 * TOAST_MS);
  });
  it("keeps an error up long enough to act on", () => {
    expect(toastLifeMs(false, "error", "Could not save.")).toBe(TOAST_ERROR_MS);
    expect(TOAST_ERROR_MS).toBeGreaterThanOrEqual(2 * TOAST_MS);
  });
  it("gives a long message its reading time, up to the cap", () => {
    const restarted =
      '"fix-auth" couldn\'t reopen its previous conversation, so Claude started a new one. ' +
      "The previous one is still on disk. Open the session and run /resume to go back to it.";
    expect(toastLifeMs(false, "info", restarted)).toBe(readingMs(restarted));
    expect(readingMs(restarted)).toBeGreaterThan(TOAST_ERROR_MS);
    expect(toastLifeMs(false, "info", "word ".repeat(500))).toBe(TOAST_MAX_MS);
    expect(toastLifeMs(false, "info", "Saved")).toBe(TOAST_MS);
  });
});
