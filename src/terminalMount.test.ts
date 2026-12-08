import { describe, expect, it } from "vitest";
import { onMountAction } from "./terminalMount";

const base = {
  shellOnly: false,
  stopped: false,
  parked: false,
  dirReady: true,
  spawned: false,
  spawnedDir: null as string | null,
  workingDirectory: "/repo",
};

describe("onMountAction", () => {
  it("waits while the directory is not ready", () => {
    expect(onMountAction({ ...base, shellOnly: true, dirReady: false })).toBe("wait");
  });

  it("a directory that is not ready wins over everything else", () => {
    expect(
      onMountAction({
        ...base,
        shellOnly: true,
        dirReady: false,
        spawned: true,
        spawnedDir: "/gone",
      }),
    ).toBe("wait");
  });

  it("a stopped session shows the stopped hint", () => {
    expect(onMountAction({ ...base, stopped: true })).toBe("hint-stopped");
  });

  it("a stopped session is never attach, even if its runtime still says spawned", () => {
    expect(onMountAction({ ...base, stopped: true, spawned: true, spawnedDir: "/repo" })).toBe(
      "hint-stopped",
    );
    expect(onMountAction({ ...base, stopped: true, parked: true })).toBe("hint-stopped");
  });

  it("a parked agent shows the parked hint", () => {
    expect(onMountAction({ ...base, parked: true })).toBe("hint-parked");
  });

  it("a parked flag does not hold back a companion shell", () => {
    expect(onMountAction({ ...base, shellOnly: true, parked: true })).toBe("attach");
  });

  it("a shell whose process runs in another directory is respawned", () => {
    expect(
      onMountAction({ ...base, shellOnly: true, spawned: true, spawnedDir: "/repo/wt" }),
    ).toBe("respawn-shell");
  });

  it("a shell running in the right directory attaches", () => {
    expect(
      onMountAction({ ...base, shellOnly: true, spawned: true, spawnedDir: "/repo" }),
    ).toBe("attach");
  });

  it("an agent is never respawned for a directory difference", () => {
    expect(onMountAction({ ...base, spawned: true, spawnedDir: "/elsewhere" })).toBe("attach");
  });

  it("a session not yet spawned attaches (which spawns it)", () => {
    expect(onMountAction(base)).toBe("attach");
    expect(onMountAction({ ...base, shellOnly: true })).toBe("attach");
  });
});
