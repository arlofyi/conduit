import { describe, expect, it } from "vitest";
import { channelLive, onMountAction } from "./terminalMount";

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

describe("channelLive", () => {
  const live = {
    disposed: false,
    issuedGen: 2 as number | null,
    runtimeGen: 2,
    mountSeq: 5,
    latestMountSeq: 5,
  };

  it("drops data until the spawn has been issued", () => {
    expect(channelLive({ ...live, issuedGen: null })).toBe(false);
  });

  it("keeps data when issued at the current gen and the channel is the latest", () => {
    expect(channelLive(live)).toBe(true);
  });

  it("drops data once the runtime gen has moved on after the issue", () => {
    expect(channelLive({ ...live, runtimeGen: 3 })).toBe(false);
  });

  it("drops data when this mount has made a newer channel", () => {
    expect(channelLive({ ...live, latestMountSeq: 6 })).toBe(false);
  });

  it("drops data once the mount is disposed", () => {
    expect(channelLive({ ...live, disposed: true })).toBe(false);
  });

  it("an attach queued behind a failed start is live at the gen it was ISSUED at", () => {
    // attach() was called at gen 3; the in-flight headless start failed and markEnded moved
    // the runtime to 4; the queued attach then became the real spawn, issued at 4.
    const calledAt = 3;
    const runtimeGen = 4;
    expect(channelLive({ ...live, issuedGen: runtimeGen, runtimeGen })).toBe(true);
    expect(calledAt).not.toBe(runtimeGen);
  });
});
