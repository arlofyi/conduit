import { TASK_PRIORITIES, YOU, type CreateTaskRequest, type TaskPriority } from "@rooms/shared";
import { parseDayWord, type Day } from "./days";

/**
 * The one-line way to write a task:
 *
 *   Fix login redirect !high @cto #arlo due:fri +auth
 *
 *   !priority   urgent, high, normal or low
 *   @owner      an agent's handle, or @me
 *   #project    a project's or a product's handle
 *   due:day     today, tomorrow, a weekday, 3d, 2w, or 2026-12-31
 *   +label      any word
 *
 * A word that looks like one of these but names nothing ("@nobody") is left
 * in the title as you typed it, and reported back so the box can say so.
 */

export type QuickTokenKind = "priority" | "owner" | "project" | "due" | "label";

export interface QuickToken {
  kind: QuickTokenKind;
  /** The word as typed. */
  raw: string;
  /** What it resolved to: a priority, a participant id, a day, a label. */
  value: string;
}

export interface QuickAdd {
  title: string;
  tokens: QuickToken[];
  /** Words that began like a token and matched nothing. They stay in the title. */
  unknown: string[];
}

export interface QuickAddContext {
  /** Handle, lower case, to participant id, for everyone a task can be with. */
  owners: ReadonlyMap<string, string>;
  /** Handle, lower case, to id, for projects and products. */
  projects: ReadonlyMap<string, string>;
  today: Day;
}

const isPriority = (word: string): word is TaskPriority => (TASK_PRIORITIES as readonly string[]).includes(word);

function readToken(word: string, context: QuickAddContext): QuickToken | "unknown" | null {
  const lower = word.toLowerCase();

  if (lower.startsWith("due:")) {
    const day = parseDayWord(lower.slice(4), context.today);
    return day ? { kind: "due", raw: word, value: day } : "unknown";
  }

  // A lone mark, or a mark inside a word ("C#", "a+b"), is ordinary writing.
  const mark = word[0];
  const rest = lower.slice(1);
  if (rest.length === 0 || !"!@#+".includes(mark ?? "")) return null;

  switch (mark) {
    case "!":
      return isPriority(rest) ? { kind: "priority", raw: word, value: rest } : "unknown";
    case "@": {
      const owner = rest === "me" ? YOU : context.owners.get(rest);
      return owner ? { kind: "owner", raw: word, value: owner } : "unknown";
    }
    case "#": {
      const project = context.projects.get(rest);
      return project ? { kind: "project", raw: word, value: project } : "unknown";
    }
    default:
      return /^[\w-]+$/.test(rest) ? { kind: "label", raw: word, value: rest } : null;
  }
}

/** Reads a line into a title and what was said about it. The last word of each kind wins, labels add up. */
export function parseQuickAdd(line: string, context: QuickAddContext): QuickAdd {
  const titleWords: string[] = [];
  const tokens: QuickToken[] = [];
  const unknown: string[] = [];

  for (const word of line.trim().split(/\s+/).filter(Boolean)) {
    const token = readToken(word, context);

    if (token === null || token === "unknown") {
      titleWords.push(word);
      if (token === "unknown") unknown.push(word);
      continue;
    }

    // One priority, one owner, one project and one due date, so the later word replaces the earlier. Labels add up.
    const repeats = (other: QuickToken) =>
      other.kind === token.kind && (token.kind !== "label" || other.value === token.value);
    const existing = tokens.findIndex(repeats);
    if (existing !== -1) tokens.splice(existing, 1);
    tokens.push(token);
  }

  return { title: titleWords.join(" "), tokens, unknown };
}

/** The task a parsed line asks for, laid over whatever the place it was typed in already implies. */
export function toCreateRequest(parsed: QuickAdd, preset: Partial<CreateTaskRequest> = {}): CreateTaskRequest {
  const request: CreateTaskRequest = { ...preset, title: parsed.title };
  const labels = parsed.tokens.filter((token) => token.kind === "label").map((token) => token.value);
  if (labels.length > 0) request.labels = labels;

  for (const token of parsed.tokens) {
    if (token.kind === "priority") request.priority = token.value as TaskPriority;
    if (token.kind === "owner") request.assignee = token.value;
    if (token.kind === "project") request.projectId = token.value;
    if (token.kind === "due") request.dueOn = token.value;
  }

  return request;
}
