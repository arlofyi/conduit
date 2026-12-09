import {
  TASK_BODY_MAX_LENGTH,
  TASK_COMMENT_MAX_LENGTH,
  TASK_LABEL_MAX_LENGTH,
  TASK_LABELS_MAX,
  TASK_TITLE_MAX_LENGTH,
  YOU,
  taskKey,
  type CreateTaskRequest,
  type Project,
  type Task,
  type TaskRef,
  type TaskActor,
  type TaskDetailResponse,
  type TaskEvent,
  type UpdateTaskRequest,
} from "@rooms/shared";
import type { ConversationBus } from "../chat/conversationBus";
import type { LeadTurns, Turn } from "../chat/leadTurns";
import { SESSION_NAME_MAX_LENGTH, SessionNotStartedError } from "../conduit/startSession";
import { FLEET_SERVER, LEAD_REPLY, type LeadOf } from "../leads/conduitLead";
import { conduitLeadSystemPrompt, conduitLeadTaskPrompt, taskHandOffPrompt, taskHandOffSystemPrompt } from "../leads/prompts";
import type { Db } from "../store/db";
import { listDirectChats, setDirectChatAdded, touchDirectChat } from "../store/directChats";
import { insertMessage } from "../store/messages";
import { getProject, listProjects } from "../store/projects";
import {
  addTaskEvent,
  deleteTask,
  getTask,
  getTaskByNumber,
  insertTask,
  listSubtasks,
  listTaskEvents,
  getTaskBySession,
  listTaskRefs,
  listTasks,
  updateTask,
  type TaskChanges,
} from "../store/tasks";
import { taskSheet, type HandleOf } from "./taskLines";

/**
 * Work: the tracker you and your agents share. Everything that reads or
 * changes a task goes through here, whether it came from the app or from an
 * agent's tool, so the rules are the same for both.
 */
export interface Work {
  list(): Task[];
  /** Every task without its description, which is what the app's board and list are drawn from. */
  refs(): TaskRef[];
  /** The task a session was started for. */
  ofSession(sessionId: string): Task | null;
  get(taskId: string): TaskDetailResponse;
  /** A task by its key as a person or an agent writes it: "T-12", "t12" or "12". */
  byKey(key: string): Task;
  /** A task in words, as an agent is shown it, with its most recent comments. */
  describe(task: Task, lastComments?: number): string;
  create(input: CreateTaskRequest, actor: TaskActor): Task;
  update(taskId: string, changes: UpdateTaskRequest, actor: TaskActor): Task;
  comment(taskId: string, body: string, actor: TaskActor): TaskEvent;
  remove(taskId: string): void;
  /** Wakes the agent a task is with, in its own room, to take the task on. Returns once it has been woken. */
  handOff(taskId: string): Task;
  /** Starts a session on the task's project with the task as its brief. */
  startSession(taskId: string, actor: TaskActor): Promise<Task>;
  /**
   * What a session started on a task is called and told, for a host that starts the
   * session itself (Conduit's window) and then says which one it was with attachSession.
   */
  sessionBriefOf(taskId: string): { name: string; brief: string; project: Project };
  /** Records that a session someone started is working on a task. The task moves to in progress if it was waiting. */
  attachSession(taskId: string, sessionId: string | null, actor: TaskActor): Task;
  /**
   * A task follows the session working on it. When that session finishes its
   * turn the task is ready to be looked at, so it moves to review.
   */
  sessionFinished(sessionId: string): void;
}

/** Thrown for a request that cannot be done as asked. The message is fit for the screen and for an agent. */
export class WorkRefused extends Error {
  constructor(
    readonly why: "invalid" | "missing" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "WorkRefused";
  }
}

interface Deps {
  db: Db;
  bus: ConversationBus;
  /** Runs an agent's turn in a conversation. Only needed once a task is handed over. */
  turns: Pick<LeadTurns, "run" | "isBusy">;
  /**
   * Starts a session for a task in its project, briefed with the task in
   * words. Resolves to the session's id where whatever hosts the session
   * gives one back, and to null where it does not.
   */
  startTaskSession: (task: Task, project: Project, brief: string) => Promise<string | null>;
  /**
   * Inside Conduit: a project's agent is its Lead there (leads/conduitLead.ts). `linked`
   * says whether Conduit has handed over that project's addresses, `of` what a turn of
   * that Lead is given. Left out, a project's agent is handed a task as any other is.
   */
  conduitLead?: { linked: (projectId: string) => boolean; of: LeadOf };
}

/** How many recent messages of its room an agent is shown when a task is handed to it. */
const HAND_OFF_CONTEXT = 20;

/** What a session started on a task is told. It has seen nothing else, so the task has to carry the work. */
const sessionBrief = (sheet: string) =>
  [
    "Do the work this task describes, in this repo. The task is from the tracker the person and their agents share.",
    sheet,
    "When you are done, say what you changed, how you checked it, and anything you left undone.",
    // Only a session Rooms hosts has these tools. One started in Conduit is told how to carry on without them.
    "If you have the tools my_task and comment_on_task, put that same summary on the task as a comment, and use update_task to add a subtask for anything you found but did not do. If you do not have them, the summary in your last message is enough.",
  ].join("\n\n");

/** What a session started on a task is called: the task's key and title, within Conduit's limit for a name. */
export const sessionNameOf = (task: Pick<Task, "number" | "title">) =>
  `${taskKey(task)} ${task.title}`.slice(0, SESSION_NAME_MAX_LENGTH);

/**
 * The turn that hands a task to a project's Lead inside Conduit: the Lead's own prompt and
 * Conduit's fleet server, as in its chat (chat/directChatService.ts), with the task as
 * what it was woken for. Rejects when Conduit no longer lists the project.
 */
async function leadTurn(leadOf: LeadOf, agent: Project, sheet: string, asUsual: Turn): Promise<Turn> {
  const setup = await leadOf(agent);
  if (!setup) throw new Error("Conduit no longer lists this project, or its Lead is not open.");

  return {
    ...asUsual,
    prompts: (knowledge, history) => ({
      systemPrompt: conduitLeadSystemPrompt(agent, knowledge, { orchestrating: setup.orchestrating }),
      prompt: conduitLeadTaskPrompt(agent, sheet, history),
    }),
    budget: { limits: LEAD_REPLY.limits, lookups: LEAD_REPLY.lookups, appToolCalls: LEAD_REPLY.trackerCalls },
    conduit: {
      outside: { name: FLEET_SERVER, url: setup.fleetUrl, maxCalls: LEAD_REPLY.fleetCalls },
      denied: setup.denied,
    },
  };
}

const invalid = (message: string) => new WorkRefused("invalid", message);
const missing = (what: string) => new WorkRefused("missing", `${what} was not found.`);

export function createWork({ db, bus, turns, startTaskSession, conduitLead }: Deps): Work {
  const changed = () => bus.signal("tasks.changed");

  function requireTask(taskId: string): Task {
    const task = getTask(db, taskId);
    if (!task) throw missing("That task");
    return task;
  }

  function handles(): HandleOf {
    const byId = new Map(listProjects(db).map((project) => [project.id, project.handle]));
    return (participantId) => byId.get(participantId) ?? null;
  }

  function describe(task: Task, lastComments = 0): string {
    const comments = lastComments > 0 ? listTaskEvents(db, task.id).filter((event) => event.kind === "comment") : [];

    return taskSheet(
      {
        task,
        subtasks: listSubtasks(db, task.id),
        blockers: task.blockedBy.flatMap((id) => getTask(db, id) ?? []),
        comments: comments.slice(-lastComments),
      },
      handles(),
    );
  }

  // ---- What a task may say ----

  function titleOf(title: string): string {
    const trimmed = title.trim();
    if (!trimmed) throw invalid("A task needs a title.");
    if (trimmed.length > TASK_TITLE_MAX_LENGTH) throw invalid(`A title is at most ${TASK_TITLE_MAX_LENGTH} characters.`);
    return trimmed;
  }

  function bodyOf(body: string): string {
    if (body.length > TASK_BODY_MAX_LENGTH) throw invalid(`A description is at most ${TASK_BODY_MAX_LENGTH} characters.`);
    return body;
  }

  /** Labels as typed, without blanks or repeats. "Bug" and "bug" are one label, and the first spelling wins. */
  function labelsOf(labels: readonly string[]): string[] {
    const kept = new Map<string, string>();
    for (const label of labels.map((entry) => entry.trim()).filter(Boolean)) {
      if (label.length > TASK_LABEL_MAX_LENGTH) throw invalid(`A label is at most ${TASK_LABEL_MAX_LENGTH} characters.`);
      if (!kept.has(label.toLowerCase())) kept.set(label.toLowerCase(), label);
    }

    if (kept.size > TASK_LABELS_MAX) throw invalid(`A task has at most ${TASK_LABELS_MAX} labels.`);
    return [...kept.values()];
  }

  function dueOf(dueOn: string | null): string | null {
    if (dueOn === null) return null;

    const real = /^\d{4}-\d{2}-\d{2}$/.test(dueOn) && !Number.isNaN(Date.parse(`${dueOn}T00:00:00Z`));
    if (!real) throw invalid("A due date is a day written as YYYY-MM-DD.");
    return dueOn;
  }

  /** A task is about a project or a product. Not about an agent you hired, and not about a service. */
  function projectOf(projectId: string | null): string | null {
    if (projectId === null) return null;

    const project = getProject(db, projectId);
    if (project?.kind !== "project" && project?.kind !== "product") throw invalid("That is not a project or a product.");
    return project.id;
  }

  /** A task is with you or with one of your agents. A connected service answers questions, it does not own work. */
  function assigneeOf(assignee: TaskActor | null): TaskActor | null {
    if (assignee === null || assignee === YOU) return assignee;

    const agent = getProject(db, assignee);
    if (!agent || agent.kind === "connector") throw invalid("A task can be given to you or to one of your agents.");
    return agent.id;
  }

  function blockersOf(task: Task, blockedBy: readonly string[]): string[] {
    for (const id of blockedBy) {
      if (id === task.id) throw invalid("A task cannot block itself.");

      const blocker = getTask(db, id);
      if (!blocker) throw invalid("One of the tasks it would wait on does not exist.");
      if (blocker.blockedBy.includes(task.id)) {
        throw invalid(`${taskKey(blocker)} already waits on ${taskKey(task)}, so the two would wait on each other.`);
      }
    }
    return [...new Set(blockedBy)];
  }

  /** The fields of a request, each checked, with what was left out still left out. */
  function checked(task: Task, changes: UpdateTaskRequest): TaskChanges {
    return {
      title: changes.title === undefined ? undefined : titleOf(changes.title),
      body: changes.body === undefined ? undefined : bodyOf(changes.body),
      status: changes.status,
      priority: changes.priority,
      projectId: changes.projectId === undefined ? undefined : projectOf(changes.projectId),
      assignee: changes.assignee === undefined ? undefined : assigneeOf(changes.assignee),
      labels: changes.labels === undefined ? undefined : labelsOf(changes.labels),
      dueOn: changes.dueOn === undefined ? undefined : dueOf(changes.dueOn),
      rank: changes.rank,
      blockedBy: changes.blockedBy === undefined ? undefined : blockersOf(task, changes.blockedBy),
    };
  }

  /** The task a new one goes under. A subtask cannot have subtasks of its own. */
  function parentOf(parentId: string | null | undefined): Task | null {
    if (!parentId) return null;

    const parent = getTask(db, parentId);
    if (!parent) throw invalid("The task it would go under does not exist.");
    if (parent.parentId) throw invalid(`${taskKey(parent)} is a subtask, and a subtask cannot have subtasks of its own.`);
    return parent;
  }

  // ---- Handing a task to an agent ----

  function roomOf(agent: Project) {
    const chat = listDirectChats(db).find((entry) => entry.projectId === agent.id);
    if (!chat) throw missing(`${agent.displayName}'s room`);
    return chat;
  }

  function handOff(taskId: string): Task {
    const task = requireTask(taskId);
    const agent = task.assignee && task.assignee !== YOU ? getProject(db, task.assignee) : null;
    if (!agent) throw invalid("Give the task to one of your agents first. Then it can be handed over.");

    // Inside Conduit a project's agent is its Lead, which works through Conduit's fleet
    // server. It can only be reached once Conduit has handed over the project's addresses.
    const lead = agent.kind === "project" ? conduitLead : undefined;
    if (lead && !lead.linked(agent.id)) {
      throw new WorkRefused("conflict", `${agent.displayName}'s Lead has not been opened since Conduit started. Open the Lead once, then hand the task over.`);
    }

    const chat = roomOf(agent);
    if (turns.isBusy(chat.id)) {
      throw new WorkRefused("conflict", `${agent.displayName} is in the middle of a reply. Hand the task over once it has finished.`);
    }

    // The reply lands in the agent's room, so the room has to be in the sidebar to be found.
    if (!chat.addedAt) setDirectChatAdded(db, chat.id, true);

    const note = insertMessage(db, {
      conversationId: chat.id,
      authorKind: "system",
      body: `You handed ${taskKey(task)} to ${agent.displayName}: ${task.title}`,
      status: "complete",
      systemKind: "task_handed",
    });
    touchDirectChat(db, chat.id, note.createdAt);
    bus.publish(chat.id, { type: "message.created", message: note });

    const sheet = describe(task, 5);
    const asUsual: Turn = {
      conversationId: chat.id,
      project: agent,
      reason: "task_assigned",
      contextMessages: HAND_OFF_CONTEXT,
      prompts: (knowledge, history) => ({
        systemPrompt: taskHandOffSystemPrompt(agent, knowledge),
        prompt: taskHandOffPrompt(agent, sheet, history),
      }),
    };

    // An agent's turn starts at once. A Lead's is first asked of Conduit, as things stand now.
    (lead ? leadTurn(lead.of, agent, sheet, asUsual).then((turn) => turns.run(turn)) : turns.run(asUsual))
      .then(() => touchDirectChat(db, chat.id, new Date().toISOString()))
      .catch((error) => console.error(`[sidecar] could not hand ${taskKey(task)} to ${agent.handle}:`, error));

    return task;
  }

  // ---- Starting a session on a task ----

  function sessionProjectOf(task: Task): Project {
    const project = task.projectId ? getProject(db, task.projectId) : null;
    if (project?.kind !== "project" || !project.repoPath) {
      throw invalid("A session runs in one repo. Put the task on a project first, not on a product.");
    }
    return project;
  }

  function sessionBriefOf(taskId: string): { name: string; brief: string; project: Project } {
    const task = requireTask(taskId);
    const project = sessionProjectOf(task);
    return { name: sessionNameOf(task), brief: sessionBrief(describe(task, 5)), project };
  }

  async function startSession(taskId: string, actor: TaskActor): Promise<Task> {
    const task = requireTask(taskId);
    const project = sessionProjectOf(task);

    let sessionId: string | null;
    try {
      sessionId = await startTaskSession(task, project, sessionBrief(describe(task, 5)));
    } catch (error) {
      if (error instanceof SessionNotStartedError) throw new WorkRefused("conflict", error.message);
      throw error;
    }

    return attachSession(task.id, sessionId, actor);
  }

  function attachSession(taskId: string, sessionId: string | null, actor: TaskActor): Task {
    const task = requireTask(taskId);
    const waiting = task.status === "backlog" || task.status === "todo";

    const started = updateTask(db, task.id, { sessionId: sessionId ?? task.sessionId, status: waiting ? "doing" : undefined }, actor);
    addTaskEvent(db, { taskId: task.id, actor, kind: "session", from: task.sessionId, to: sessionId });

    changed();
    return started;
  }

  return {
    list: () => listTasks(db),
    refs: () => listTaskRefs(db),
    ofSession: (sessionId) => getTaskBySession(db, sessionId),

    get(taskId) {
      const task = requireTask(taskId);
      return { task, subtasks: listSubtasks(db, task.id), events: listTaskEvents(db, task.id) };
    },

    byKey(key) {
      const number = /^(?:t-?|#)?(\d+)$/i.exec(key.trim())?.[1];
      const task = number ? getTaskByNumber(db, Number(number)) : null;
      if (!task) throw missing(`A task called ${key.trim()}`);
      return task;
    },

    describe,

    create(input, actor) {
      const parent = parentOf(input.parentId);

      const task = insertTask(
        db,
        {
          title: titleOf(input.title),
          body: bodyOf(input.body ?? ""),
          status: input.status ?? "todo",
          priority: input.priority ?? "normal",
          // A subtask is about what its parent is about, unless it says otherwise.
          projectId: input.projectId === undefined ? (parent?.projectId ?? null) : projectOf(input.projectId),
          assignee: assigneeOf(input.assignee ?? null),
          parentId: parent?.id ?? null,
          labels: labelsOf(input.labels ?? []),
          dueOn: dueOf(input.dueOn ?? null),
        },
        actor,
      );

      changed();
      return task;
    },

    update(taskId, changes, actor) {
      const task = requireTask(taskId);
      const updated = updateTask(db, task.id, checked(task, changes), actor);

      changed();
      return updated;
    },

    comment(taskId, body, actor) {
      const task = requireTask(taskId);
      const words = body.trim();
      if (!words) throw invalid("A comment needs some words.");
      if (words.length > TASK_COMMENT_MAX_LENGTH) throw invalid(`A comment is at most ${TASK_COMMENT_MAX_LENGTH} characters.`);

      const event = addTaskEvent(db, { taskId: task.id, actor, kind: "comment", body: words });
      changed();
      return event;
    },

    remove(taskId) {
      deleteTask(db, requireTask(taskId).id);
      changed();
    },

    handOff,
    startSession,
    sessionBriefOf,
    attachSession,

    sessionFinished(sessionId) {
      const task = getTaskBySession(db, sessionId);
      if (task?.status !== "doing") return;

      // Said in the project's name: it is that project's session that did the work.
      const actor = task.projectId ?? YOU;
      updateTask(db, task.id, { status: "review" }, actor);
      addTaskEvent(db, { taskId: task.id, actor, kind: "comment", body: "The session working on this finished its turn." });
      changed();
    },
  };
}
