import { describe, expect, it } from "vitest";
import type { Exists, Route } from "./router/routes";
import { initialRoute, savedRoutePath } from "./startup";

const IDS = ["p-alpha", "p-beta", "p-gamma"];

const exists = (over: Partial<Exists> = {}, ids: string[] = IDS): Exists => ({
  project: (id) => ids.includes(id),
  session: (pid, id) => ids.includes(pid) && id === "s-live",
  room: (id) => id === "c-live",
  boardEnabled: true,
  continuityEnabled: true,
  canvasEnabled: true,
  ...over,
});

const HOME: Route = { name: "home" };

describe("initialRoute", () => {
  it("reopens the project you were last on, not the topmost one", () => {
    expect(initialRoute("/project/p-gamma", "last", exists())).toEqual({
      name: "project",
      projectId: "p-gamma",
      mode: "panes",
    });
  });

  it("opens nothing when the remembered project is gone", () => {
    // Deleted, or removed from Conduit on another machine. Silently opening a DIFFERENT
    // project (and spawning its sessions) is the failure mode being fixed, so this is a
    // deliberate home rather than a fallback to the first project.
    expect(initialRoute("/project/p-deleted", "last", exists())).toEqual(HOME);
    expect(initialRoute("/project/p-deleted/s/s-live", "last", exists())).toEqual(HOME);
  });

  it("opens nothing on a first launch with no memory", () => {
    expect(initialRoute(null, "last", exists())).toEqual(HOME);
    expect(initialRoute("", "last", exists())).toEqual(HOME);
    expect(initialRoute("garbage", "last", exists())).toEqual(HOME);
  });

  it("opens nothing when asked to, even with a valid memory", () => {
    expect(initialRoute("/project/p-beta", "none", exists())).toEqual(HOME);
    expect(initialRoute("/now", "none", exists())).toEqual(HOME);
  });

  it("survives an empty project list", () => {
    expect(initialRoute("/project/p-alpha", "last", exists({}, []))).toEqual(HOME);
    expect(initialRoute(null, "none", exists({}, []))).toEqual(HOME);
  });

  it("reopens a remembered view, room or session that still exists", () => {
    expect(initialRoute("/project/p-beta/board", "last", exists())).toEqual({
      name: "project",
      projectId: "p-beta",
      mode: "board",
    });
    expect(initialRoute("/project/p-beta/s/s-live", "last", exists())).toEqual({
      name: "project",
      projectId: "p-beta",
      mode: "panes",
      sessionId: "s-live",
    });
    expect(initialRoute("/rooms/c-live", "last", exists())).toEqual({ name: "room", chatId: "c-live" });
    expect(initialRoute("/work", "last", exists())).toEqual({ name: "work" });
  });

  it("degrades a remembered route that no longer fully exists", () => {
    expect(initialRoute("/project/p-beta/board", "last", exists({ boardEnabled: false }))).toEqual({
      name: "project",
      projectId: "p-beta",
      mode: "panes",
    });
    expect(initialRoute("/project/p-beta/s/s-gone", "last", exists())).toEqual({
      name: "project",
      projectId: "p-beta",
      mode: "panes",
    });
    expect(initialRoute("/rooms/c-gone", "last", exists())).toEqual(HOME);
    expect(initialRoute("/canvas", "last", exists({ canvasEnabled: false }))).toEqual(HOME);
  });

  it("a route already in the address bar (a dev reload) wins over the memory", () => {
    const here: Route = { name: "project", projectId: "p-alpha", mode: "continuity" };
    expect(initialRoute("/project/p-gamma", "last", exists(), here)).toEqual(here);
    expect(initialRoute("/project/p-gamma", "none", exists(), here)).toEqual(here);
  });

  it("an address-bar route that is home or gone does not win", () => {
    expect(initialRoute("/project/p-gamma", "last", exists(), HOME)).toEqual({
      name: "project",
      projectId: "p-gamma",
      mode: "panes",
    });
    expect(
      initialRoute("/project/p-gamma", "last", exists(), {
        name: "project",
        projectId: "p-deleted",
        mode: "panes",
      }),
    ).toEqual({ name: "project", projectId: "p-gamma", mode: "panes" });
  });
});

describe("savedRoutePath", () => {
  it("prefers the saved route", () => {
    expect(savedRoutePath("/now", "p-alpha")).toBe("/now");
    expect(savedRoutePath("/", "p-alpha")).toBe("/");
  });

  it("migrates the old last-project memory once, when no route was saved", () => {
    expect(savedRoutePath(null, "p-alpha")).toBe("/project/p-alpha");
    expect(savedRoutePath(null, "a b/c")).toBe("/project/a%20b%2Fc");
  });

  it("is null when nothing was remembered", () => {
    expect(savedRoutePath(null, null)).toBeNull();
    expect(savedRoutePath(null, "")).toBeNull();
  });
});
