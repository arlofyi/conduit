import { describe, expect, it } from "vitest";
import { CONVERSATION_KEEPS_PX, NARROWEST_PX, dockWidth, readWidth } from "./dockWidth";

describe("how wide the dock is dragged", () => {
  const shared = { right: 1200, width: 1000 };

  it("runs from the pointer to the right-hand side", () => {
    expect(dockWidth(700, shared)).toBe(500);
  });

  it("is never narrower than its contents can be used at", () => {
    expect(dockWidth(1100, shared)).toBe(NARROWEST_PX);
    expect(NARROWEST_PX).toBe(360);
  });

  it("always leaves the conversation room to be read", () => {
    expect(dockWidth(100, shared)).toBe(1000 - CONVERSATION_KEEPS_PX);
    expect(CONVERSATION_KEEPS_PX).toBe(340);
  });

  it("believes a stored width only when it is a usable number", () => {
    expect(readWidth(480)).toBe(480);
    expect(readWidth(100)).toBeNull();
    expect(readWidth("480")).toBeNull();
    expect(readWidth(null)).toBeNull();
  });
});
