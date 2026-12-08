import {
  isClosed,
  taskKey,
  TASK_BODY_MAX_LENGTH,
  TASK_COMMENT_MAX_LENGTH,
  TASK_PRIORITIES,
  TASK_STATUS_LABELS,
  TASK_STATUSES,
  TASK_TITLE_MAX_LENGTH,
  YOU,
  type Project,
  type Task,
  type TaskActor,
} from "@rooms/shared";
import { z } from "zod";
import type { Db } from "../store/db";
import { listProjects } from "../store/projects";
import { mostPressingFirst, taskLine, type HandleOf } from "../work/taskLines";
import { WorkRefused, type Work } from "../work/work";
import type { AppTool } from "./runtime";

/**
 * The tracker, as an agent uses it:
 *
 *   list_tasks       find tasks by state, owner, project or words
 *   read_task        one task in full
 *   create_task      make a task, or a subtask under one
 *   update_task      move it, give it to someone, change what it says
 *   comment_on_task  say what was done or found
 *
 * An agent names a task by its key (T-12) and anyone else by handle. It never
 * sees an id. Everything it does is recorded in the task's history under its
 * own name. It cannot delete a task: that is for the person.
 */

/** The most lines one list_tasks call returns. A longer list is not read, it is skimmed. */
const TASKS_LISTED = 40;

const key = z.string().describe("A task's key, as listed to you: T-12");
const state = z.enum(TASK_STATUSES).describe("backlog, todo, doing (In progress), review (In review), done or cancelled");
const priority = z.enum(TASK_PRIORITIES);
const owner = z.string().describe('Who it is with: "me", "you" for the person, "nobody", or a handle without the @.');
const due = z.string().describe('A day as YYYY-MM-DD, or "none" to clear it.');

const refuse = (message: string) => new WorkRefused("invalid", message);

export function taskTools(db: Db, work: Work, speaker: Project): AppTool[] {
  const named = (asked: string) => asked.trim().replace(/^@/, "").toLowerCase();

  function handles(): HandleOf {
    const byId = new Map(listProjects(db).map((project) => [project.id, project.handle]));
    return (id) => byId.get(id) ?? null;
  }

  /** Who a word for an owner means. Null is nobody. */
  function ownerOf(word: string): TaskActor | null {
    const asked = named(word);
    if (asked === "me") return speaker.id;
    if (asked === "you" || asked === "person" || asked === "the person") return YOU;
    if (asked === "nobody" || asked === "none") return null;

    const agent = listProjects(db).find((project) => project.handle === asked && project.kind !== "connector");
    if (!agent) throw refuse(`There is no agent called @${asked}. A task is with "me", "you", "nobody" or one of the handles you were given.`);
    return agent.id;
  }

  function projectOf(handle: string): string {
    const asked = named(handle);
    const project = listProjects(db).find(
      (entry) => entry.handle === asked && (entry.kind === "project" || entry.kind === "product"),
    );
    if (!project) throw refuse(`There is no project or product called @${asked}.`);
    return project.id;
  }

  const dueOf = (word: string) => (named(word) === "none" || word.trim() === "" ? null : word.trim());

  /** A lead's own tasks are about its project unless it says otherwise. A hired agent belongs to none. */
  const ownProject = speaker.kind === "project" || speaker.kind === "product" ? speaker.id : null;

  function find(filters: { state?: string; owner?: string; project?: string; text?: string }): string {
    const wanted = filters.state ?? "open";
    const withOwner = filters.owner === undefined ? undefined : ownerOf(filters.owner);
    const inProject = filters.project === undefined ? undefined : projectOf(filters.project);
    const words = filters.text?.trim().toLowerCase();

    const found = work
      .list()
      .filter((task) => {
        if (wanted === "open") return !isClosed(task.status);
        if (wanted === "closed") return isClosed(task.status);
        return wanted === "all" || task.status === wanted;
      })
      .filter((task) => withOwner === undefined || task.assignee === withOwner)
      .filter((task) => inProject === undefined || task.projectId === inProject)
      .filter((task) => !words || `${task.title}\n${task.body}\n${task.labels.join(" ")}`.toLowerCase().includes(words))
      .sort(mostPressingFirst);

    if (found.length === 0) return "No tasks match.";

    const handleOf = handles();
    const lines = found.slice(0, TASKS_LISTED).map((task) => taskLine(task, handleOf));
    if (found.length > TASKS_LISTED) lines.push(`And ${found.length - TASKS_LISTED} more. Narrow the search to see them.`);
    return lines.join("\n");
  }

  const said = (task: Task) => `${taskKey(task)} "${task.title}"`;

  return [
    {
      name: "list_tasks",
      description:
        "Find tasks in the tracker the person and every agent share. With no filters it lists every open task, most pressing first. Each line gives the key, state, priority, due date, title, who it is with and its project.",
      input: {
        state: z
          .enum([...TASK_STATUSES, "open", "closed", "all"])
          .optional()
          .describe('One state, or "open" (the default), "closed" or "all".'),
        owner: owner.optional(),
        project: z.string().optional().describe("A project's or a product's handle, without the @."),
        text: z.string().optional().describe("Words to look for in titles, descriptions and labels."),
      },
      step: () => ({ kind: "tasks", subject: "the tracker" }),
      run: async (input) => find(input as Parameters<typeof find>[0]),
    },
    {
      name: "read_task",
      description: "Read one task in full: its description, subtasks, what it waits on, and its latest comments.",
      input: { key },
      step: ({ key: asked }) => ({ kind: "read_task", subject: keyAsWritten(asked) }),
      run: async ({ key: asked }) => work.describe(work.byKey(String(asked)), 8),
    },
    {
      name: "create_task",
      description:
        "Make a task in the tracker. Use it for work that will outlast this conversation or that you are giving to someone, not for something you answer on the spot. " +
        "Write the title as the outcome ('Checkout accepts Apple Pay'), and put in the description what done looks like and anything its owner needs to know. " +
        "Give `under` to make it a subtask of another task.",
      input: {
        title: z.string().min(3).max(TASK_TITLE_MAX_LENGTH),
        description: z.string().max(TASK_BODY_MAX_LENGTH).optional().describe("Markdown."),
        state: state.optional().describe("Left out, it is todo."),
        priority: priority.optional().describe("Left out, it is normal. Use urgent only for what cannot wait a day."),
        owner: owner.optional().describe('Who it is with: "me", "you" for the person, or a handle. Left out, nobody has it yet.'),
        project: z.string().optional().describe("The project or product it is about, by handle."),
        due: due.optional(),
        labels: z.array(z.string()).optional(),
        under: key.optional().describe("The key of the task this is a subtask of."),
      },
      step: ({ title }) => ({ kind: "make_task", subject: String(title).trim() }),
      run: async (input) => {
        const parent = input.under ? work.byKey(String(input.under)) : null;

        const task = work.create(
          {
            title: String(input.title),
            body: input.description as string | undefined,
            status: input.state as Task["status"] | undefined,
            priority: input.priority as Task["priority"] | undefined,
            assignee: input.owner === undefined ? null : ownerOf(String(input.owner)),
            // Left out, a subtask takes its parent's project and a lead's own task takes the lead's.
            projectId: input.project === undefined ? (parent ? undefined : ownProject) : projectOf(String(input.project)),
            dueOn: input.due === undefined ? null : dueOf(String(input.due)),
            labels: input.labels as string[] | undefined,
            parentId: parent?.id,
          },
          speaker.id,
        );

        return `Made ${said(task)}${parent ? ` under ${taskKey(parent)}` : ""}. Refer to it as ${taskKey(task)}.`;
      },
    },
    {
      name: "update_task",
      description:
        "Change a task: move it to another state, give it to someone, or change its title, description, priority, due date, labels or what it waits on. Send only what changes. " +
        "Move a task to done only when the work is finished and checked, not when it has been started or promised.",
      input: {
        key,
        state: state.optional(),
        priority: priority.optional(),
        owner: owner.optional(),
        title: z.string().min(3).max(TASK_TITLE_MAX_LENGTH).optional(),
        description: z.string().max(TASK_BODY_MAX_LENGTH).optional().describe("Replaces the whole description."),
        due: due.optional(),
        labels: z.array(z.string()).optional().describe("Replaces every label."),
        blocked_by: z.array(key).optional().describe("The keys of the tasks it waits on. Replaces the whole list. Empty clears it."),
      },
      step: ({ key: asked, state: moved }) =>
        moved
          ? { kind: "move_task", subject: `${keyAsWritten(asked)} to ${TASK_STATUS_LABELS[moved as Task["status"]] ?? moved}` }
          : { kind: "update_task", subject: keyAsWritten(asked) },
      run: async (input) => {
        const task = work.byKey(String(input.key));

        const updated = work.update(
          task.id,
          {
            status: input.state as Task["status"] | undefined,
            priority: input.priority as Task["priority"] | undefined,
            assignee: input.owner === undefined ? undefined : ownerOf(String(input.owner)),
            title: input.title as string | undefined,
            body: input.description as string | undefined,
            dueOn: input.due === undefined ? undefined : dueOf(String(input.due)),
            labels: input.labels as string[] | undefined,
            blockedBy: (input.blocked_by as string[] | undefined)?.map((blocker) => work.byKey(blocker).id),
          },
          speaker.id,
        );

        return `Updated. It now reads:\n${taskLine(updated, handles())}`;
      },
    },
    {
      name: "comment_on_task",
      description:
        "Add a comment to a task: what was done, what was found, or what it is waiting on. The person and every agent see it in the task's history. Do not use it to chat.",
      input: { key, comment: z.string().min(3).max(TASK_COMMENT_MAX_LENGTH).describe("Markdown.") },
      step: ({ key: asked }) => ({ kind: "comment_task", subject: keyAsWritten(asked) }),
      run: async ({ key: asked, comment }) => {
        const task = work.byKey(String(asked));
        work.comment(task.id, String(comment), speaker.id);
        return `Commented on ${said(task)}.`;
      },
    },
  ];
}

/** A key the way the tracker writes it, however the agent typed it: "t12" is shown as T-12. */
function keyAsWritten(asked: unknown): string {
  const number = /(\d+)/.exec(String(asked))?.[1];
  return number ? `T-${number}` : String(asked);
}
