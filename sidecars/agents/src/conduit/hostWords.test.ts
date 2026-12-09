import { describe, expect, it } from "vitest";
import { hostWords } from "./hostWords";

describe("hostWords", () => {
  it("as Rooms' own sidecar, says what Rooms says", () => {
    expect(hostWords(false)).toEqual({ app: "Conduit Rooms", signInAgain: "Open it from the sidebar to do that." });
  });

  it("inside Conduit, never names Rooms and never points at the sidebar", () => {
    const words = hostWords(true);
    expect(words.app).toBe("Conduit");
    for (const text of Object.values(words)) {
      expect(text).not.toMatch(/Rooms/);
      expect(text).not.toMatch(/sidebar/i);
    }
    // The one place inside Conduit that has a Sign in button for a connected service.
    expect(words.signInAgain).toContain("Settings");
    expect(words.signInAgain).toContain("MCP servers");
  });
});
