import { describe, expect, it } from "vitest";
import {
  PERMISSION_SAYS,
  askPermission,
  readPermission,
  type NotifyApi,
} from "./notifyPermission";

const api = (over: Partial<NotifyApi>): NotifyApi => ({
  isGranted: async () => false,
  request: async () => "default",
  current: () => "default",
  ...over,
});

const broken = api({
  isGranted: async () => {
    throw new Error("no plugin");
  },
  request: async () => {
    throw new Error("no plugin");
  },
});

describe("notification permission", () => {
  it("granted when the plugin says so", async () => {
    expect(await readPermission(api({ isGranted: async () => true }))).toBe("granted");
  });

  it("undecided until asked", async () => {
    expect(await readPermission(api({}))).toBe("default");
  });

  it("denied is read from the webview, since the plugin only answers yes or no", async () => {
    expect(await readPermission(api({ current: () => "denied" }))).toBe("denied");
  });

  it("a plugin that throws is unavailable, on read and on ask", async () => {
    expect(await readPermission(broken)).toBe("unavailable");
    expect(await askPermission(broken)).toBe("unavailable");
  });

  it("a webview with no Notification at all is unavailable", async () => {
    const none = api({
      current: () => {
        throw new ReferenceError("Notification is not defined");
      },
    });
    expect(await readPermission(none)).toBe("unavailable");
  });

  it("asking returns what the person chose", async () => {
    expect(await askPermission(api({ request: async () => "granted" }))).toBe("granted");
    expect(await askPermission(api({ request: async () => "denied" }))).toBe("denied");
  });

  it("has wording for every state, and none of it mentions leads", () => {
    expect(Object.keys(PERMISSION_SAYS).sort()).toEqual([
      "default",
      "denied",
      "granted",
      "unavailable",
    ]);
    expect(Object.values(PERMISSION_SAYS).join(" ")).not.toMatch(/\blead|Rooms/i);
  });
});
