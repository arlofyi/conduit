import { describe, expect, it } from "vitest";
import { resolveRoute, type Exists, type Route } from "./router/routes";
import {
  coverExit,
  existsForApply,
  coverExitRoute,
  followActiveTab,
  isWorkspaceRoute,
  mirrorOf,
  projectRoute,
  routeOfGlobalView,
  sameMirror,
  type Mirror,
} from "./routeMirror";

const PREFS = { boardEnabled: true, continuityViewEnabled: true };

const base = (over: Partial<Mirror> = {}): Mirror => ({
  selectedProjectId: "p1",
  selectedRootChatId: null,
  globalView: null,
  canvasOpen: false,
  centerMode: {},
  ...over,
});

describe("mirrorOf", () => {
  it("home clears the project and every cover, and keeps the remembered modes", () => {
    const prev = base({ selectedRootChatId: "c1", centerMode: { p1: "board" } });
    expect(mirrorOf({ name: "home" }, prev)).toEqual({
      selectedProjectId: null,
      selectedRootChatId: null,
      globalView: null,
      canvasOpen: false,
      centerMode: { p1: "board" },
    });
  });

  it("a project route selects it and sets ONLY its own mode", () => {
    const prev = base({ selectedProjectId: "p1", centerMode: { p1: "board", p2: "continuity" } });
    const m = mirrorOf({ name: "project", projectId: "p2", mode: "panes" }, prev);
    expect(m.selectedProjectId).toBe("p2");
    expect(m.centerMode).toEqual({ p1: "board", p2: "terminals" });
  });

  it("maps board and continuity modes onto centerMode", () => {
    expect(mirrorOf({ name: "project", projectId: "p1", mode: "board" }, base()).centerMode).toEqual({
      p1: "board",
    });
    expect(
      mirrorOf({ name: "project", projectId: "p1", mode: "continuity" }, base()).centerMode,
    ).toEqual({ p1: "continuity" });
  });

  it("a project route carrying a session still only selects the project", () => {
    const m = mirrorOf({ name: "project", projectId: "p1", mode: "panes", sessionId: "s9" }, base());
    expect(m.selectedProjectId).toBe("p1");
    expect(m.centerMode).toEqual({ p1: "terminals" });
  });

  it("leaving a room for a project clears selectedRootChatId", () => {
    const prev = base({ selectedRootChatId: "c1" });
    const m = mirrorOf({ name: "project", projectId: "p1", mode: "panes" }, prev);
    expect(m.selectedRootChatId).toBeNull();
    expect(m.globalView).toBeNull();
    expect(m.canvasOpen).toBe(false);
  });

  it("a project route closes the canvas and a global view", () => {
    const m = mirrorOf(
      { name: "project", projectId: "p1", mode: "panes" },
      base({ canvasOpen: true, globalView: "now" }),
    );
    expect(m.canvasOpen).toBe(false);
    expect(m.globalView).toBeNull();
  });

  it("canvas keeps the last project and its mode, and clears the other covers", () => {
    const prev = base({ selectedRootChatId: "c1", globalView: null, centerMode: { p1: "board" } });
    expect(mirrorOf({ name: "canvas" }, prev)).toEqual({
      selectedProjectId: "p1",
      selectedRootChatId: null,
      globalView: null,
      canvasOpen: true,
      centerMode: { p1: "board" },
    });
  });

  it("a room keeps the last project and clears canvas and global view", () => {
    const prev = base({ canvasOpen: true, globalView: "docs" });
    expect(mirrorOf({ name: "room", chatId: "c7" }, prev)).toEqual({
      selectedProjectId: "p1",
      selectedRootChatId: "c7",
      globalView: null,
      canvasOpen: false,
      centerMode: {},
    });
  });

  it("Work with a task open mirrors as Work: the open task lives in the route alone", () => {
    const prev = base({ selectedRootChatId: "c1" });
    expect(mirrorOf({ name: "work", taskId: "task_1" }, prev)).toEqual(mirrorOf({ name: "work" }, prev));
    expect(mirrorOf({ name: "work", taskId: "task_1" }, prev).globalView).toBe("work");
  });

  it.each(["now", "work", "docs"] as const)("%s keeps the last project and clears the room", (v) => {
    const prev = base({ selectedRootChatId: "c1", canvasOpen: true });
    expect(mirrorOf({ name: v }, prev)).toEqual({
      selectedProjectId: "p1",
      selectedRootChatId: null,
      globalView: v,
      canvasOpen: false,
      centerMode: {},
    });
  });

  it("a plugin page keeps the last project and clears the covers", () => {
    const prev = base();
    const out = mirrorOf({ name: "plugin", pluginId: "a", viewId: "x" }, { ...prev, selectedProjectId: "p1", globalView: "now", selectedRootChatId: "c", canvasOpen: true });
    expect(out).toMatchObject({ selectedProjectId: "p1", globalView: null, selectedRootChatId: null, canvasOpen: false });
  });

  it("a plugin page is not a workspace route", () => {
    expect(isWorkspaceRoute({ name: "plugin", pluginId: "a", viewId: "x" })).toBe(false);
  });

  it("a cover moves a kept project that is gone to the first one left", () => {
    // removeProject used to pick projects[0] when the selected one went; under a cover
    // the mirror is the only writer, so the rule lives here.
    const prev = base({ selectedProjectId: "gone", selectedRootChatId: "c1" });
    expect(mirrorOf({ name: "room", chatId: "c1" }, prev, ["p2", "p3"]).selectedProjectId).toBe("p2");
    expect(mirrorOf({ name: "now" }, prev, []).selectedProjectId).toBeNull();
    // No list means nothing to check against: kept as is.
    expect(mirrorOf({ name: "now" }, prev).selectedProjectId).toBe("gone");
    // A kept project that still exists is never moved.
    expect(mirrorOf({ name: "canvas" }, base(), ["p2", "p1"]).selectedProjectId).toBe("p1");
  });

  it("returns the same centerMode object when the mode did not change", () => {
    const prev = base({ centerMode: { p1: "terminals" } });
    expect(mirrorOf({ name: "project", projectId: "p1", mode: "panes" }, prev).centerMode).toBe(
      prev.centerMode,
    );
  });
});

describe("sameMirror", () => {
  it("compares field by field", () => {
    expect(sameMirror(base(), base())).toBe(true);
    expect(sameMirror(base(), base({ canvasOpen: true }))).toBe(false);
    expect(sameMirror(base({ centerMode: { p1: "board" } }), base({ centerMode: { p1: "board" } }))).toBe(
      true,
    );
    expect(sameMirror(base({ centerMode: { p1: "board" } }), base({ centerMode: {} }))).toBe(false);
  });
});

describe("projectRoute", () => {
  it("comes back to the mode the project was left in", () => {
    expect(projectRoute("p1", { stored: "board", prefs: PREFS })).toEqual({
      name: "project",
      projectId: "p1",
      mode: "board",
    });
  });

  it("drops a remembered mode whose view is switched off", () => {
    expect(
      projectRoute("p1", { stored: "board", prefs: { ...PREFS, boardEnabled: false } }),
    ).toEqual({ name: "project", projectId: "p1", mode: "panes" });
    expect(
      projectRoute("p1", { stored: "continuity", prefs: { ...PREFS, continuityViewEnabled: false } }),
    ).toEqual({ name: "project", projectId: "p1", mode: "panes" });
  });

  it("panes carries the active session, other modes never do", () => {
    expect(projectRoute("p1", { prefs: PREFS, activeSessionId: "s1" })).toEqual({
      name: "project",
      projectId: "p1",
      mode: "panes",
      sessionId: "s1",
    });
    expect(projectRoute("p1", { stored: "board", prefs: PREFS, activeSessionId: "s1" })).toEqual({
      name: "project",
      projectId: "p1",
      mode: "board",
    });
  });

  it("an explicit mode wins over the remembered one", () => {
    expect(projectRoute("p1", { stored: "board", prefs: PREFS, mode: "panes" })).toEqual({
      name: "project",
      projectId: "p1",
      mode: "panes",
    });
  });
});

describe("coverExitRoute", () => {
  it("goes back to the last project, in the mode it was left in", () => {
    expect(
      coverExitRoute({ projectId: "p1", stored: "continuity", activeSessionId: "s1" }, PREFS),
    ).toEqual({ name: "project", projectId: "p1", mode: "continuity" });
    expect(coverExitRoute({ projectId: "p1", stored: undefined, activeSessionId: "s1" }, PREFS)).toEqual({
      name: "project",
      projectId: "p1",
      mode: "panes",
      sessionId: "s1",
    });
  });

  it("goes home when there is no last project", () => {
    expect(coverExitRoute(null, PREFS)).toEqual({ name: "home" });
  });
});

describe("followActiveTab", () => {
  const on = { name: "project", projectId: "p1", mode: "panes", sessionId: "s1" } as const;

  it("follows the active session of the project on screen", () => {
    expect(followActiveTab(on, "p1", "s2")).toEqual({ ...on, sessionId: "s2" });
  });

  it("a file tab means no session in the URL", () => {
    expect(followActiveTab(on, "p1", null)).toEqual({
      name: "project",
      projectId: "p1",
      mode: "panes",
    });
  });

  it("does nothing when the URL already agrees", () => {
    expect(followActiveTab(on, "p1", "s1")).toBeNull();
    expect(followActiveTab({ name: "project", projectId: "p1", mode: "panes" }, "p1", null)).toBeNull();
  });

  it("ignores another project's layout, a non-pane mode and every cover", () => {
    expect(followActiveTab(on, "p2", "s9")).toBeNull();
    expect(followActiveTab({ name: "project", projectId: "p1", mode: "board" }, "p1", "s2")).toBeNull();
    expect(followActiveTab({ name: "room", chatId: "c1" }, "p1", "s2")).toBeNull();
    expect(followActiveTab({ name: "canvas" }, "p1", "s2")).toBeNull();
    expect(followActiveTab({ name: "home" }, "p1", "s2")).toBeNull();
  });
});

describe("coverExit (leaving a room or Now/Work/Docs)", () => {
  const ex = (over: Partial<Exists> = {}): Exists => ({
    project: (id) => id === "p1" || id === "p2",
    session: (_p, id) => id === "s1",
    room: () => true,
    boardEnabled: true,
    continuityEnabled: true,
    canvasEnabled: true,
    agentsEnabled: true,
    pluginPage: () => false,
    ...over,
  });
  const active = (pid: string) => (pid === "p1" ? "s1" : null);
  const all = () => true;

  it("canvas -> room -> close lands back on the canvas", () => {
    expect(coverExit({ name: "canvas" }, base(), ex(), active, all)).toEqual({ name: "canvas" });
  });

  it("a project's board -> now -> close lands on that project's board", () => {
    const last: Route = { name: "project", projectId: "p2", mode: "board" };
    expect(coverExit(last, base({ centerMode: { p2: "board" } }), ex(), active, all)).toEqual(last);
  });

  it("a panes route comes back with the layout's CURRENT active session", () => {
    const last: Route = { name: "project", projectId: "p1", mode: "panes", sessionId: "old" };
    expect(coverExit(last, base(), ex(), active, all)).toEqual({
      name: "project",
      projectId: "p1",
      mode: "panes",
      sessionId: "s1",
    });
  });

  it("home -> now -> close lands home", () => {
    expect(coverExit({ name: "home" }, base(), ex(), active, all)).toEqual({ name: "home" });
  });

  it("falls back to the mirrored last project when the last workspace is gone", () => {
    const gone: Route = { name: "project", projectId: "p-removed", mode: "panes" };
    expect(coverExit(gone, base({ selectedProjectId: "p1" }), ex(), active, all)).toEqual({
      name: "project",
      projectId: "p1",
      mode: "panes",
      sessionId: "s1",
    });
    // Canvas switched off since: same fallback, in the project's remembered mode.
    expect(
      coverExit(
        { name: "canvas" },
        base({ selectedProjectId: "p2", centerMode: { p2: "continuity" } }),
        ex({ canvasEnabled: false }),
        active,
        all,
      ),
    ).toEqual({ name: "project", projectId: "p2", mode: "continuity" });
    // A board that was switched off does not resolve to itself either.
    expect(
      coverExit(
        { name: "project", projectId: "p2", mode: "board" },
        base({ selectedProjectId: "p2", centerMode: { p2: "board" } }),
        ex({ boardEnabled: false }),
        active,
        all,
      ),
    ).toEqual({ name: "project", projectId: "p2", mode: "panes" });
  });

  it("goes home when nothing is known", () => {
    expect(coverExit(null, base({ selectedProjectId: null }), ex(), active, all)).toEqual({ name: "home" });
    expect(
      coverExit(null, base({ selectedProjectId: "p-removed" }), ex(), active, all),
    ).toEqual({ name: "home" });
  });
});

describe("coverExit never lands on a project the profile hides", () => {
  const ex: Exists = {
    project: (id) => id === "p1" || id === "p2",
    session: () => false,
    room: () => true,
    boardEnabled: true,
    continuityEnabled: true,
    canvasEnabled: true,
    agentsEnabled: true,
    pluginPage: () => false,
  };
  const none = () => null;
  const hidden: Route = { name: "project", projectId: "p1", mode: "board" };

  it("a hidden last-workspace project falls back to the visible last project", () => {
    // setActiveProfile hid p1; the mirror already repaired the kept project to p2.
    expect(
      coverExit(hidden, base({ selectedProjectId: "p2" }), ex, none, (id) => id === "p2"),
    ).toEqual({ name: "project", projectId: "p2", mode: "panes" });
  });

  it("goes home when no visible project is left", () => {
    expect(coverExit(hidden, base({ selectedProjectId: "p1" }), ex, none, () => false)).toEqual({
      name: "home",
    });
  });

  it("the canvas belongs to no project, so a profile change keeps it", () => {
    expect(coverExit({ name: "canvas" }, base(), ex, none, () => false)).toEqual({ name: "canvas" });
  });
});

describe("an agent's chat and a project's Lead", () => {
  it("an agent route mirrors to `agent:<id>` as a cover: last project kept, no mode change", () => {
    const prev = base({
      selectedProjectId: "p1",
      selectedRootChatId: "c1",
      canvasOpen: true,
      centerMode: { p1: "board" },
    });
    const m = mirrorOf({ name: "agent", agentId: "a7" }, prev);
    expect(m).toEqual({
      selectedProjectId: "p1",
      selectedRootChatId: null,
      globalView: "agent:a7",
      canvasOpen: false,
      centerMode: { p1: "board" },
    });
    expect(m.centerMode).toBe(prev.centerMode);
  });

  it("an agent route repairs a kept project the profile hides, as the other covers do", () => {
    expect(mirrorOf({ name: "agent", agentId: "a" }, base({ selectedProjectId: "gone" }), ["p2"]).selectedProjectId).toBe("p2");
  });

  it("a lead route mirrors to `lead:<pid>` and selects that project, no mode change", () => {
    const prev = base({ selectedProjectId: "p1", centerMode: { p1: "board", p2: "continuity" } });
    const m = mirrorOf({ name: "lead", projectId: "p2" }, prev);
    expect(m).toEqual({
      selectedProjectId: "p2",
      selectedRootChatId: null,
      globalView: "lead:p2",
      canvasOpen: false,
      centerMode: { p1: "board", p2: "continuity" },
    });
    expect(m.centerMode).toBe(prev.centerMode);
  });

  it("a lead route for a project the profile hides keeps the (repaired) last project", () => {
    expect(mirrorOf({ name: "lead", projectId: "hidden" }, base({ selectedProjectId: "p1" }), ["p1"]).selectedProjectId).toBe("p1");
    expect(mirrorOf({ name: "lead", projectId: "p3" }, base(), ["p1", "p3"]).selectedProjectId).toBe("p3");
  });

  it("odd ids survive the spelling", () => {
    expect(mirrorOf({ name: "agent", agentId: "a:b/c" }, base()).globalView).toBe("agent:a:b/c");
    expect(mirrorOf({ name: "lead", projectId: "lead:x" }, base()).globalView).toBe("lead:lead:x");
  });

  it("neither is a workspace route, so leaving one uses coverExit", () => {
    expect(isWorkspaceRoute({ name: "agent", agentId: "a" })).toBe(false);
    expect(isWorkspaceRoute({ name: "lead", projectId: "p" })).toBe(false);
  });
});

describe("routeOfGlobalView (what openGlobalView navigates to)", () => {
  it("maps every spelling main passes", () => {
    expect(routeOfGlobalView("now")).toEqual({ name: "now" });
    expect(routeOfGlobalView("work")).toEqual({ name: "work" });
    expect(routeOfGlobalView("docs")).toEqual({ name: "docs" });
    expect(routeOfGlobalView("agent:a1")).toEqual({ name: "agent", agentId: "a1" });
    expect(routeOfGlobalView("lead:p1")).toEqual({ name: "lead", projectId: "p1" });
  });
  it("round-trips through the mirror", () => {
    for (const v of ["now", "work", "docs", "agent:x:y", "lead:p-1"] as const) {
      expect(mirrorOf(routeOfGlobalView(v), base()).globalView).toBe(v);
    }
  });
  it("an empty lead id names nothing: home", () => {
    expect(routeOfGlobalView("lead:")).toEqual({ name: "home" });
  });
  it("an empty agent id names nothing either: home (it would have no URL)", () => {
    expect(routeOfGlobalView("agent:")).toEqual({ name: "home" });
  });
});

describe("existsForApply (what applyRoute resolves against)", () => {
  const ex: Exists = {
    project: (id) => id === "p1",
    session: () => true,
    room: () => true,
    boardEnabled: true,
    continuityEnabled: true,
    canvasEnabled: true,
    agentsEnabled: true,
    pluginPage: () => false,
  };
  const page: Route = { name: "plugin", pluginId: "hello", viewId: "home" };

  it("a plugin page already showing stays itself on a re-apply, though its plugin is gone", () => {
    expect(resolveRoute(page, existsForApply(page, ex, true))).toBe(page);
  });

  it("a navigation to that unregistered page still goes home", () => {
    expect(resolveRoute(page, existsForApply(page, ex, false))).toEqual({ name: "home" });
  });

  it("a project route whose project is gone still resolves away on a re-apply", () => {
    const gone: Route = { name: "project", projectId: "p9", mode: "panes" };
    expect(existsForApply(gone, ex, true)).toBe(ex);
    expect(resolveRoute(gone, existsForApply(gone, ex, true))).toEqual({ name: "home" });
  });
});
