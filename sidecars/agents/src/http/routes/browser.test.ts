import { describe, expect, it } from "vitest";
import { BROWSER_NOT_SET_UP } from "../../browser/availability";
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
});
