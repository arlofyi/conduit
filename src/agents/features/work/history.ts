import {
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  type TaskEvent,
  type TaskPriority,
  type TaskStatus,
} from "@rooms/shared";
import { fromDay } from "./days";

/**
 * A task's history in the words a person would use: "moved this from To do
 * to In progress". Each line follows the name of whoever did it.
 */

export interface HistoryNames {
  /** A participant's name, or "You". */
  actor: (id: string) => string;
  project: (id: string) => string;
  /** A task's key, "T-12", from its id. */
  task: (id: string) => string;
}

const dayWords = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" });
const day = (value: string) => dayWords.format(fromDay(value));

const list = (value: string | null): string[] => {
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return value ? value.split(",").map((entry) => entry.trim()).filter(Boolean) : [];
  }
};

const added = (from: string[], to: string[]) => to.filter((entry) => !from.includes(entry));

/** What happened, without who did it. A comment has no line: its words are shown instead. */
export function describeEvent(event: TaskEvent, names: HistoryNames): string {
  const { from, to } = event;

  switch (event.kind) {
    case "created":
      return "made this task";
    case "comment":
      return "commented";
    case "title":
      return "renamed this";
    case "body":
      return "rewrote the description";
    case "status":
      return from
        ? `moved this from ${TASK_STATUS_LABELS[from as TaskStatus] ?? from} to ${TASK_STATUS_LABELS[to as TaskStatus] ?? to}`
        : `moved this to ${TASK_STATUS_LABELS[to as TaskStatus] ?? to}`;
    case "priority":
      return `set the priority to ${TASK_PRIORITY_LABELS[to as TaskPriority] ?? to}`;
    case "assignee":
      if (!to) return from ? `took this away from ${names.actor(from)}` : "left this with nobody";
      return to === event.actor ? "took this" : `gave this to ${names.actor(to)}`;
    case "project":
      return to ? `filed this under ${names.project(to)}` : "took this out of its project";
    case "due":
      return to ? `set this due on ${day(to)}` : "removed the due date";
    case "labels":
      return describeLists(list(from), list(to), "labelled this", "removed the label", (label) => label);
    case "blocked":
      return describeLists(list(from), list(to), "marked this blocked by", "cleared the block on", names.task);
    case "session":
      return to ? "started a session on this" : "unlinked the session";
  }
}

function describeLists(from: string[], to: string[], gained: string, lost: string, word: (entry: string) => string): string {
  const more = added(from, to);
  const fewer = added(to, from);

  if (more.length > 0) return `${gained} ${more.map(word).join(", ")}`;
  if (fewer.length > 0) return `${lost} ${fewer.map(word).join(", ")}`;
  return "changed nothing";
}
