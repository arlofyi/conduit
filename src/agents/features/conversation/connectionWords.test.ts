import { describe, expect, it } from "vitest";
import { connectionLine } from "./connectionWords";

describe("connectionLine", () => {
  it("says nothing while the link is up or first being made", () => {
    expect(connectionLine("live")).toBeNull();
    expect(connectionLine("connecting")).toBeNull();
  });
  it("says so when the link dropped", () => {
    expect(connectionLine("reconnecting")).toMatch(/Reconnecting/);
  });
});
