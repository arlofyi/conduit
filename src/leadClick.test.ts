import { describe, expect, it } from "vitest";
import {
  leadIsOpen,
  leadProjectOf,
  leadSessions,
  leadView,
  offersConductor,
  projectNameClick,
  viewAfterProjectRemoved,
} from "./leadClick";

describe("the Lead as a global view", () => {
  it("round-trips a project id", () => {
    expect(leadView("p1")).toBe("lead:p1");
    expect(leadProjectOf(leadView("p1"))).toBe("p1");
  });

  it("reads no project out of any other view", () => {
    for (const view of [null, "now", "work", "docs", "agent:p1", "lead:"]) {
      expect(leadProjectOf(view)).toBeNull();
    }
  });

  it("is open only for a Lead view of that project", () => {
    expect(leadIsOpen("lead:p1", "p1")).toBe(true);
    expect(leadIsOpen("lead:p2", "p1")).toBe(false);
    expect(leadIsOpen("agent:p1", "p1")).toBe(false);
    expect(leadIsOpen(null, "p1")).toBe(false);
  });

  it("keeps an id that itself contains a colon whole", () => {
    expect(leadProjectOf("lead:a:b")).toBe("a:b");
  });
});

describe("a click on a project's name", () => {
  it("opens the Lead where there is one", () => {
    expect(projectNameClick(true)).toBe("lead");
  });

  it("folds the project where there is none, as it always did", () => {
    expect(projectNameClick(false)).toBe("fold");
  });
});

describe("the Conductor option", () => {
  it("is offered where there is no Lead", () => {
    expect(offersConductor(false, false)).toBe(true);
  });

  it("is not offered beside a Lead", () => {
    expect(offersConductor(true, false)).toBe(false);
  });

  it("is still offered when the dialog was asked for with it chosen", () => {
    expect(offersConductor(true, true)).toBe(true);
  });
});

describe("removing a project", () => {
  it("closes that project's Lead", () => {
    expect(viewAfterProjectRemoved("lead:p1", "p1")).toBeNull();
  });

  it("leaves every other view alone", () => {
    expect(viewAfterProjectRemoved("lead:p2", "p1")).toBe("lead:p2");
    expect(viewAfterProjectRemoved("now", "p1")).toBe("now");
    expect(viewAfterProjectRemoved("agent:p1", "p1")).toBe("agent:p1");
    expect(viewAfterProjectRemoved(null, "p1")).toBeNull();
  });
});

describe("the project's sessions, for the Lead's cards", () => {
  const sessions = [
    { id: "a", name: "probe" },
    { id: "b", name: "fix-auth" },
    { id: "c", name: "docs", stopped: true },
    { id: "d", name: "new" },
  ];
  const live = { a: { status: "running" }, b: { status: "needsInput" }, c: { status: "running" } };

  it("words each state as the sidebar does", () => {
    expect(leadSessions(sessions, live).map((s) => s.state)).toEqual(["Working", "Needs you", "Stopped", "Idle"]);
  });

  it("marks only the one waiting on the person", () => {
    expect(leadSessions(sessions, live).filter((s) => s.needsYou).map((s) => s.id)).toEqual(["b"]);
  });

  it("reads an unknown status as idle", () => {
    expect(leadSessions([{ id: "x", name: "x" }], { x: { status: "who-knows" } })[0]?.state).toBe("Idle");
  });
});
