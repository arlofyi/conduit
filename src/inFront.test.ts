import { describe, expect, it } from "vitest";
import type { ProjectLayout } from "./store";
import type { Route } from "./router/routes";
import { continuityViewOpen, sessionInFront } from "./inFront";

// Two groups; the active one (g2) shows session s2, the other shows s1.
const layout: ProjectLayout = {
  groups: [
    { id: "g1", activeRef: "s1", tabs: [{ kind: "session", ref: "s1" }] },
    {
      id: "g2",
      activeRef: "s2",
      tabs: [
        { kind: "session", ref: "s2" },
        { kind: "file", ref: "/repo/a.ts" },
      ],
    },
  ],
  activeGroupId: "g2",
  weights: [0.5, 0.5],
};

const panes: Route = { name: "project", projectId: "p", mode: "panes" };

describe("sessionInFront", () => {
  it("is the active group's session on a focused project page in panes mode", () => {
    expect(sessionInFront(panes, layout, true)).toBe("s2");
  });

  it("follows the layout, not the route's session id", () => {
    const r: Route = { ...panes, sessionId: "s1" };
    expect(sessionInFront(r, layout, true)).toBe("s2");
  });

  it("is null when the active tab is a file", () => {
    const fileActive: ProjectLayout = {
      ...layout,
      groups: [layout.groups[0], { ...layout.groups[1], activeRef: "/repo/a.ts" }],
    };
    expect(sessionInFront(panes, fileActive, true)).toBeNull();
  });

  it("is null while the board or the Continuity view covers the panes", () => {
    expect(sessionInFront({ ...panes, mode: "board" }, layout, true)).toBeNull();
    expect(sessionInFront({ ...panes, mode: "continuity" }, layout, true)).toBeNull();
  });

  it("is null on every page that is not a project's panes", () => {
    const others: Route[] = [
      { name: "home" },
      { name: "canvas" },
      { name: "room", chatId: "c1" },
      { name: "now" },
      { name: "work" },
      { name: "docs" },
    ];
    for (const r of others) expect(sessionInFront(r, layout, true)).toBeNull();
  });

  it("is null when the window is not focused", () => {
    expect(sessionInFront(panes, layout, false)).toBeNull();
  });

  it("falls back to the first group when activeGroupId names no group", () => {
    const stale: ProjectLayout = { ...layout, activeGroupId: "gone" };
    expect(sessionInFront(panes, stale, true)).toBe("s1");
  });

  it("is null when the active group's activeRef matches none of its tabs", () => {
    const dangling: ProjectLayout = {
      ...layout,
      groups: [layout.groups[0], { ...layout.groups[1], activeRef: "s-closed" }],
    };
    expect(sessionInFront(panes, dangling, true)).toBeNull();
  });

  it("is null with no layout", () => {
    expect(sessionInFront(panes, undefined, true)).toBeNull();
  });
});

describe("continuityViewOpen", () => {
  it("is true only on a project page in Continuity mode", () => {
    expect(continuityViewOpen({ name: "project", projectId: "p", mode: "continuity" })).toBe(true);
  });

  it("is false in the project's other modes", () => {
    expect(continuityViewOpen(panes)).toBe(false);
    expect(continuityViewOpen({ name: "project", projectId: "p", mode: "board" })).toBe(false);
  });

  it("is false on every page that is not a project, whatever mode a project was left in", () => {
    const others: Route[] = [
      { name: "home" },
      { name: "canvas" },
      { name: "room", chatId: "c" },
      { name: "now" },
      { name: "work" },
      { name: "docs" },
    ];
    for (const r of others) expect(continuityViewOpen(r)).toBe(false);
  });
});
