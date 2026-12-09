import { nowRoutes, timelineRoutes } from "@rooms/shared";
import { afterEach, describe, expect, it } from "vitest";
import { EMBEDDED_BLOCKED_PATHS, isBlockedWhenEmbedded, loadConfig } from "./config";

const KEYS = ["CONDUIT_EMBEDDED", "ROOMS_ALLOWED_ORIGINS", "CONDUIT_PARENT_PID", "CONDUIT_CLAUDE_PATH", "ROOMS_SIDECAR_PORT"];
afterEach(() => KEYS.forEach((key) => delete process.env[key]));

describe("the sidecar's settings", () => {
  it("is Rooms' own sidecar when nothing says otherwise", () => {
    const config = loadConfig();
    expect(config.embedded).toBe(false);
    expect(config.parentPid).toBeNull();
    expect(config.claudePath).toBeNull();
    expect(config.port).toBe(8530);
    expect(config.allowedOrigins).toEqual(["http://localhost:1420", "http://127.0.0.1:1420", "tauri://localhost"]);
  });

  it("takes what Conduit hands it when it runs inside Conduit", () => {
    process.env.CONDUIT_EMBEDDED = "1";
    process.env.ROOMS_ALLOWED_ORIGINS = " tauri://localhost , http://localhost:1421,, ";
    process.env.CONDUIT_PARENT_PID = "4242";
    process.env.CONDUIT_CLAUDE_PATH = "/Users/me/.local/bin/claude";
    process.env.ROOMS_SIDECAR_PORT = "8561";
    const config = loadConfig();
    expect(config.embedded).toBe(true);
    expect(config.allowedOrigins).toEqual(["tauri://localhost", "http://localhost:1421"]);
    expect(config.parentPid).toBe(4242);
    expect(config.claudePath).toBe("/Users/me/.local/bin/claude");
    expect(config.port).toBe(8561);
  });

  it("is embedded only for the exact flag, and ignores a parent pid that is not a pid", () => {
    process.env.CONDUIT_EMBEDDED = "true";
    process.env.CONDUIT_PARENT_PID = "soon";
    const config = loadConfig();
    expect(config.embedded).toBe(false);
    expect(config.parentPid).toBeNull();
    process.env.CONDUIT_PARENT_PID = "0";
    expect(loadConfig().parentPid).toBeNull();
  });
});

describe("what is closed inside Conduit", () => {
  it("closes sessions, terminals and the browser, whole path segments only", () => {
    for (const path of ["/api/sessions", "/api/sessions/s1/terminal", "/api/session-tools/x", "/api/browser", "/api/browser/open"]) {
      expect(isBlockedWhenEmbedded(path), path).toBe(true);
    }
    for (const path of ["/api/agents", "/api/schedules", "/api/conversations/c1/messages", "/api/events", "/api/projects", "/api/sessionsX", "/api/browsers"]) {
      expect(isBlockedWhenEmbedded(path), path).toBe(false);
    }
    expect(EMBEDDED_BLOCKED_PATHS.length).toBeGreaterThan(0);
  });

  // Both read every session's transcript or history, private sessions included.
  it("closes the two routes that read sessions for Rooms' Now page and timeline", () => {
    for (const path of ["/api/now", "/api/timeline"]) {
      expect(isBlockedWhenEmbedded(path), path).toBe(true);
    }
    // What Conduit's own Now page reads stays open, and a look-alike path is not caught.
    for (const path of ["/api/schedules", "/api/nowhere", "/api/timelines", "/api/tasks"]) {
      expect(isBlockedWhenEmbedded(path), path).toBe(false);
    }
  });

  // The list is only as good as the routes it names: each must be a path the shared
  // route builders really produce, or a rename would leave the route open again.
  it("names the paths the route builders produce", () => {
    expect(nowRoutes.now()).toBe("/api/now");
    expect(timelineRoutes.timeline(24).split("?")[0]).toBe("/api/timeline");
  });
});
