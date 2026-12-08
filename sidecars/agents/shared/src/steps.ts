/**
 * The steps a speaker takes on the way to a reply: each file it read, each
 * search it ran. They are shown as it works and kept with the finished
 * message, so you can see what an answer was made from.
 */

export type StepKind =
  | "read"
  | "find"
  | "search"
  | "web_search"
  | "web_page"
  // Steps taken in Rooms itself, with the app's own tools.
  | "ask"
  | "queue_briefs"
  | "read_brief"
  | "sessions"
  | "artifact"
  | "start_session"
  | "message_session"
  // Steps taken in the tracker.
  | "tasks"
  | "read_task"
  | "make_task"
  | "move_task"
  | "update_task"
  | "comment_task"
  // Steps taken in the docs.
  | "docs"
  | "read_doc"
  | "write_doc"
  | "edit_doc"
  // A hired agent writing down what it will need next time.
  | "notes"
  | "recall"
  // One of a connected service's own tools.
  | "tool"
  | "other";

export interface ReplyStep {
  kind: StepKind;
  /**
   * What it was done to: a path from the repo's root, a search pattern, a
   * query, a site, a lead's handle, "9 projects", a tool's name as words ("search issues"),
   * a task's key ("T-12"), a key and where it went ("T-12 to In review"), or a doc's title.
   */
  subject: string;
  /** For a search inside a repo: the folder it was limited to. */
  where?: string;
  /** For a session that was started or sent more work: its name, which is how it is found again. */
  label?: string;
  /**
   * Inside Conduit, for a session a project's Lead started or sent more work: Conduit's own
   * id for it. A name need not be unique, so this is what the session's card opens. It is
   * known only once Conduit has answered the call, so a step can gain it after it is first shown.
   */
  sessionId?: string;
}

/** How many lookups one reply may make before it has to answer with what it has (R-LEAD-16). */
export const REPLY_LOOKUPS = 8;

const VERBS: Record<StepKind, { doing: string; done: string }> = {
  read: { doing: "Reading", done: "Read" },
  find: { doing: "Looking for", done: "Looked for" },
  search: { doing: "Searching for", done: "Searched for" },
  web_search: { doing: "Searching the web for", done: "Searched the web for" },
  web_page: { doing: "Reading", done: "Read" },
  ask: { doing: "Asking", done: "Asked" },
  queue_briefs: { doing: "Starting briefs for", done: "Started briefs for" },
  read_brief: { doing: "Reading the brief of", done: "Read the brief of" },
  sessions: { doing: "Checking sessions in", done: "Checked sessions in" },
  artifact: { doing: "Writing", done: "Wrote" },
  start_session: { doing: "Starting a session in", done: "Started a session in" },
  message_session: { doing: "Sending work to a session in", done: "Sent work to a session in" },
  tasks: { doing: "Checking", done: "Checked" },
  read_task: { doing: "Reading", done: "Read" },
  make_task: { doing: "Making task", done: "Made task" },
  move_task: { doing: "Moving", done: "Moved" },
  update_task: { doing: "Updating", done: "Updated" },
  comment_task: { doing: "Commenting on", done: "Commented on" },
  docs: { doing: "Checking", done: "Checked" },
  read_doc: { doing: "Reading doc", done: "Read doc" },
  write_doc: { doing: "Writing doc", done: "Wrote doc" },
  edit_doc: { doing: "Editing doc", done: "Edited doc" },
  notes: { doing: "Updating", done: "Updated" },
  recall: { doing: "Recalling", done: "Recalled" },
  tool: { doing: "Running", done: "Ran" },
  other: { doing: "Using", done: "Used" },
};

const QUOTED: ReadonlySet<StepKind> = new Set(["search", "web_search"]);

/** A step in words: "Reading src/main.ts" while it happens, "Read src/main.ts" once it has. */
export function describeStep(step: ReplyStep, tense: "doing" | "done"): string {
  const subject = QUOTED.has(step.kind) ? `"${step.subject}"` : step.subject;
  const where = step.where ? ` in ${step.where}` : "";
  return `${VERBS[step.kind][tense]} ${subject}${where}`;
}

/**
 * All of a reply's steps in one line: "Searched twice, read 3 files".
 * Null when there were none, which is for the caller to put into words.
 */
export function summariseSteps(steps: readonly ReplyStep[]): string | null {
  const count = (...kinds: StepKind[]) => steps.filter((step) => kinds.includes(step.kind)).length;

  const searches = count("search", "find", "web_search");
  const files = count("read");
  const pages = count("web_page");
  const asked = count("ask");
  const briefs = count("read_brief");
  const others = count("other");
  const changedTasks = count("move_task", "update_task", "comment_task");

  const parts = [
    asked > 0 && `asked ${plural(asked, "lead")}`,
    searches > 0 && `searched ${times(searches)}`,
    files > 0 && `read ${plural(files, "file")}`,
    pages > 0 && `read ${plural(pages, "page")}`,
    briefs > 0 && `read ${plural(briefs, "brief")}`,
    count("sessions") > 0 && "checked sessions",
    count("queue_briefs") > 0 && "started briefs",
    count("artifact") > 0 && `wrote ${plural(count("artifact"), "artifact")}`,
    count("start_session") > 0 && `started ${plural(count("start_session"), "session")}`,
    count("message_session") > 0 && `sent work to ${plural(count("message_session"), "session")}`,
    count("tasks", "read_task") > 0 && "checked tasks",
    count("make_task") > 0 && `made ${plural(count("make_task"), "task")}`,
    changedTasks > 0 && `updated ${plural(changedTasks, "task")}`,
    count("docs", "read_doc") > 0 && "checked docs",
    count("write_doc") > 0 && `wrote ${plural(count("write_doc"), "doc")}`,
    count("edit_doc") > 0 && `edited ${plural(count("edit_doc"), "doc")}`,
    count("tool") > 0 && `ran ${plural(count("tool"), "tool")}`,
    others > 0 && `used ${plural(others, "other tool")}`,
  ].filter((part) => part !== false);

  if (parts.length === 0) return null;

  const line = parts.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

function times(n: number): string {
  if (n === 1) return "once";
  return n === 2 ? "twice" : `${n} times`;
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
