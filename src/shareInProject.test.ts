import { describe, expect, it } from "vitest";
import { shareMenuLabel, shareNotice, shareTiming } from "./shareInProject";

describe("share in project", () => {
  it("says in the menu that it applies on the next start", () => {
    expect(shareMenuLabel(false)).toBe("Share in project (applies on next start)");
    expect(shareMenuLabel(true)).toBe("Stop sharing in project (applies on next start)");
  });
  it("offers a restart only for a running session between turns", () => {
    expect(shareTiming({ stopped: true, hasProcess: true, status: "idle" })).toBe("next-start");
    expect(shareTiming({ stopped: false, hasProcess: false })).toBe("next-start");
    expect(shareTiming({ stopped: false, hasProcess: true, status: "idle" })).toBe("offer-restart");
    expect(shareTiming({ stopped: false, hasProcess: true, status: "done" })).toBe("offer-restart");
    expect(shareTiming({ stopped: false, hasProcess: true })).toBe("offer-restart");
    expect(shareTiming({ stopped: false, hasProcess: true, status: "running" })).toBe("after-turn");
    expect(shareTiming({ stopped: false, hasProcess: true, status: "needsInput" })).toBe("after-turn");
  });
  it("words each case", () => {
    expect(shareNotice("api", true, "next-start")).toBe(
      "api will share notes with this project's other sharing sessions the next time it starts.",
    );
    expect(shareNotice("api", false, "offer-restart")).toContain("once it is restarted. It keeps its conversation.");
    expect(shareNotice("api", true, "after-turn")).toContain("restart it when its turn ends");
  });
});
