import type { TaskEvent, TaskEventKind } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import { describeEvent, type HistoryNames } from "./history";

const names: HistoryNames = {
  actor: (id) => (id === "you" ? "You" : "CTO"),
  project: () => "Arlo",
  task: () => "T-7",
};

const event = (kind: TaskEventKind, from: string | null, to: string | null, actor = "you"): TaskEvent => ({
  id: "tev_1",
  taskId: "task_1",
  actor,
  kind,
  from,
  to,
  body: null,
  at: "2026-11-22T10:00:00.000Z",
});

describe("describeEvent", () => {
  it.each<[TaskEvent, string]>([
    [event("status", "todo", "doing"), "moved this from To do to In progress"],
    [event("priority", "normal", "urgent"), "set the priority to Urgent"],
    [event("assignee", null, "agent_cto"), "gave this to CTO"],
    [event("assignee", null, "agent_cto", "agent_cto"), "took this"],
    [event("assignee", "agent_cto", null), "took this away from CTO"],
    [event("project", null, "proj_arlo"), "filed this under Arlo"],
    [event("due", "2026-11-25", null), "removed the due date"],
    [event("labels", '["ui"]', '["ui","auth"]'), "labelled this auth"],
    [event("labels", '["ui","auth"]', '["ui"]'), "removed the label auth"],
    [event("blocked", "[]", '["task_7"]'), "marked this blocked by T-7"],
    [event("session", null, "ses_1"), "started a session on this"],
  ])("words %#", (entry, words) => {
    expect(describeEvent(entry, names)).toBe(words);
  });

  it("reads a list stored as plain words too", () => {
    expect(describeEvent(event("labels", "", "ui, auth"), names)).toBe("labelled this ui, auth");
  });
});
