import { describe, expect, it } from "vitest";
import { BROWSER_NOT_SET_UP, BrowserNotSetUp } from "../../browser/availability";
import { HttpError } from "../errors";
import { inAppBrowserRoutes } from "./browser";

const state = { running: false, tabs: [], activeId: null, drivenBy: null };

function routes(ready: boolean) {
  const found = { chrome: true, library: ready, libraryVersion: ready ? "1" : null, wantedVersion: "1" };
  const app = inAppBrowserRoutes({ browser: { state: () => state }, browserAvailability: () => found } as never);
  // The whole app turns a thrown HttpError into its answer (http/server.ts). So does this.
  app.onError((error, c) => (error instanceof HttpError ? c.json(error.toBody(), error.status) : c.text("fault", 500)));
  return app;
}

describe("the browser's routes", () => {
  it("always say whether the browser can be used", async () => {
    const res = await routes(false).request("/api/browser/availability");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ chrome: true, library: false, libraryVersion: null, wantedVersion: "1" });
  });

  it("answer as usual when it can", async () => {
    const res = await routes(true).request("/api/browser");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ browser: state });
  });

  it("refuse everything else, in one sentence the window knows, when it cannot", async () => {
    const closed = [["GET", "/api/browser"], ["POST", "/api/browser/tabs"], ["POST", "/api/browser/view"], ["DELETE", "/api/browser/tabs/t1"]] as const;
    for (const [method, path] of closed) {
      const res = await routes(false).request(path, { method });
      expect(res.status, path).toBe(404);
      expect(await res.json(), path).toEqual({ error: { code: "browser_unavailable", message: BROWSER_NOT_SET_UP } });
    }
  });

  it("says the same when the driver is there but will not load", async () => {
    const found = { chrome: true, library: true, libraryVersion: "1", wantedVersion: "1" };
    const app = inAppBrowserRoutes({
      browser: { state: () => state, open: async () => Promise.reject(new BrowserNotSetUp()) },
      browserAvailability: () => found,
    } as never);
    app.onError((error, c) => (error instanceof HttpError ? c.json(error.toBody(), error.status) : c.text("fault", 500)));

    const res = await app.request("/api/browser/tabs", { method: "POST", body: "{}" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "browser_unavailable", message: BROWSER_NOT_SET_UP } });
  });
});

describe("saying the browser's dock is open", () => {
  const routesWith = (shown: boolean[]) => {
    const found = { chrome: true, library: true, libraryVersion: "1", wantedVersion: "1" };
    const app = inAppBrowserRoutes({ browser: { state: () => state, show: (now: boolean) => void shown.push(now) }, browserAvailability: () => found } as never);
    app.onError((error, c) => (error instanceof HttpError ? c.json(error.toBody(), error.status) : c.text("fault", 500)));
    return app;
  };
  const post = (app: ReturnType<typeof routesWith>, body: unknown) =>
    app.request("/api/browser/shown", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

  it("tells the browser", async () => {
    const shown: boolean[] = [];
    const app = routesWith(shown);
    expect((await post(app, { shown: true })).status).toBe(204);
    expect((await post(app, { shown: false })).status).toBe(204);
    expect(shown).toEqual([true, false]);
  });

  it("refuses anything but yes or no", async () => {
    const shown: boolean[] = [];
    expect((await post(routesWith(shown), { shown: "yes" })).status).toBe(400);
    expect(shown).toEqual([]);
  });
});

describe("the browser's gate in the whole app", () => {
  it("closes the browser's own routes and nothing after them", async () => {
    const { createApp } = await import("../server");
    const app = createApp({
      config: { embedded: true, allowedOrigins: ["tauri://localhost"], port: 8559 },
      passThroughSecret: "p".repeat(64),
      pageSecret: "s".repeat(64),
      connectors: {},
      sessions: { terminals: () => ({}) },
      browser: { state: () => state },
      browserAvailability: () => ({ chrome: false, library: false, libraryVersion: null, wantedVersion: "1" }),
      token: "the-token",
      toolsToken: "the-tools-token",
    } as never);
    const ask = (path: string) => app.request(path, { headers: { "x-rooms-token": "the-token" } });

    expect(((await (await ask("/api/browser")).json()) as { error: { code: string } }).error.code).toBe("browser_unavailable");
    // Routes mounted after the browser's (settings, tasks, conversations) and a path nobody has.
    for (const path of ["/api/conversations/c1/nothing-here", "/api/nothing-here"]) {
      const res = await ask(path);
      expect(res.status, path).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code, path).toBe("not_found");
    }
  });
});
