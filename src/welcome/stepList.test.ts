import { describe, expect, it } from "vitest";
import { WAITING_ON, firstSteps, nextStep, type StartProgress } from "./stepList";

const none: StartProgress = { projects: 0, sessions: 0, rooms: 0, conductors: 0, agents: 0 };

describe("firstSteps", () => {
  it("lists five steps in order", () => {
    expect(firstSteps(none).map((s) => s.id)).toEqual([
      "project",
      "session",
      "room",
      "conductor",
      "agent",
    ]);
  });

  it("leaves hiring out when the feature is absent", () => {
    expect(firstSteps({ ...none, agents: null }).map((s) => s.id)).toEqual([
      "project",
      "session",
      "room",
      "conductor",
    ]);
  });

  it("leaves the Conductor step out where the dialog does not offer one", () => {
    expect(firstSteps({ ...none, conductorNotOffered: true }).map((s) => s.id)).toEqual([
      "project",
      "session",
      "room",
      "agent",
    ]);
  });

  it("keeps a Conductor step that is already done, wherever it is", () => {
    const steps = firstSteps({ ...none, projects: 1, conductors: 1, conductorNotOffered: true });
    expect(steps.find((s) => s.id === "conductor")?.done).toBe(true);
  });

  it("with no project, sessions and conductors wait and the project is next", () => {
    const steps = firstSteps(none);
    expect(steps.filter((s) => s.waiting).map((s) => s.id)).toEqual(["session", "conductor"]);
    expect(nextStep(steps)?.id).toBe("project");
  });

  it("every step that can wait says what it waits on", () => {
    for (const step of firstSteps(none).filter((s) => s.waiting)) {
      expect(WAITING_ON[step.id], step.id).toBe("After a project is added");
    }
  });

  it("ticks from what exists and moves on", () => {
    const steps = firstSteps({ ...none, projects: 1, sessions: 2 });
    expect(steps.filter((s) => s.done).map((s) => s.id)).toEqual(["project", "session"]);
    expect(steps.some((s) => s.waiting)).toBe(false);
    expect(nextStep(steps)?.id).toBe("room");
  });

  it("a later step done early does not move what is next", () => {
    const steps = firstSteps({ ...none, rooms: 1 });
    expect(nextStep(steps)?.id).toBe("project");
  });

  it("nothing is next when all are done", () => {
    const all = { projects: 1, sessions: 1, rooms: 1, conductors: 1, agents: 1 };
    expect(nextStep(firstSteps(all))).toBeNull();
    expect(nextStep(firstSteps({ ...all, agents: null }))).toBeNull();
  });

  it("no copy mentions leads", () => {
    expect(JSON.stringify(firstSteps(none))).not.toMatch(/\blead/i);
  });
});
