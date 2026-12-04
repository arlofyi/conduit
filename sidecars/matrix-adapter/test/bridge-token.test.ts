import { describe, expect, it } from "vitest";
import { conduitDataDir, readLocalToken } from "../src/bridge.js";
import { authFrame } from "../src/protocol.js";

describe("the bridge's local token", () => {
  it("is sent as the auth frame bridge.rs parses", () => {
    expect(JSON.parse(authFrame("abc"))).toEqual({ type: "auth", token: "abc" });
  });

  it("looks in Conduit's data directory, as store::data_dir resolves it", () => {
    expect(conduitDataDir({}, "darwin", "/Users/sam")).toBe(
      "/Users/sam/Library/Application Support/ConduitTauri",
    );
    expect(conduitDataDir({ CONDUIT_DATA_DIR_NAME: "ConduitTauri-dev" }, "darwin", "/Users/sam")).toBe(
      "/Users/sam/Library/Application Support/ConduitTauri-dev",
    );
    expect(conduitDataDir({}, "linux", "/home/sam")).toBe("/home/sam/.local/share/ConduitTauri");
    expect(conduitDataDir({ XDG_DATA_HOME: "/data" }, "linux", "/home/sam")).toBe("/data/ConduitTauri");
  });

  it("takes an explicit token over the file, and has none when neither exists", () => {
    expect(readLocalToken({ CONDUIT_BRIDGE_TOKEN: " tok " })).toBe("tok");
    expect(readLocalToken({ CONDUIT_DATA_DIR_NAME: "conduit-no-such-data-dir-for-tests" })).toBeNull();
  });
});
