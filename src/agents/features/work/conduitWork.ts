import { isClosed, TASK_PRIORITIES, YOU, type Project, type TaskRef } from "@rooms/shared";
import type { HostProject } from "./host";
import type { People, Person } from "./people";

/**
 * The rules the Work view follows inside Conduit that Rooms' view has no need of. Pure:
 * no React, no store, so each is tested directly (conduitWork.test.ts).
 */

const YOURSELF: Person = { id: YOU, name: "You", handle: "me", color: null, kind: "you" };

/** The colour a project wears when Conduit gives it none. */
export const NO_COLOR = "var(--text-dim)";

/** What a project's Lead is called where it stands for a person: an owner, an author. */
export const leadName = (projectName: string) => `${projectName} Lead`;

/**
 * Who a task can be with and what it can be about, inside Conduit.
 *
 * The engine lists everything a task may name (it checks every id it is given). Conduit
 * says which of its own projects this window shows, and under what name and colour: a
 * project renamed or recoloured in Conduit reads the same here at once, without waiting
 * for the engine to read Conduit's file again.
 *
 *   owners    you, the agents you hired, then the Lead of each project this window shows
 *   projects  products the engine holds, then the projects this window shows, in the
 *             sidebar's order. A project Conduit does not list is not offered.
 */
export function peopleFrom(
  engine: readonly Project[],
  shown: readonly HostProject[],
  hidden: ReadonlySet<string>,
): People {
  const byId = new Map(engine.map((project) => [project.id, project]));
  const conduit = new Map(shown.map((project) => [project.id, project]));

  /** The engine's record under Conduit's name and colour. */
  const dressed = (project: Project): Project => {
    const own = conduit.get(project.id);
    return own ? { ...project, displayName: own.name, color: own.color ?? NO_COLOR } : project;
  };

  const asPerson = (project: Project): Person => {
    const drawn = dressed(project);
    return {
      id: drawn.id,
      name: drawn.kind === "project" ? leadName(drawn.displayName) : drawn.displayName,
      handle: drawn.handle,
      color: drawn.color,
      kind: drawn.kind,
    };
  };

  const hired = engine.filter((project) => project.kind === "hired");
  const products = engine.filter((project) => project.kind === "product");
  // Conduit's order, and only what both sides know: the engine refuses an id it has not mirrored yet.
  const projects = shown.flatMap((own) => {
    const mirrored = byId.get(own.id);
    return mirrored?.kind === "project" ? [dressed(mirrored)] : [];
  });

  return {
    owners: [YOURSELF, ...hired.map(asPerson), ...products.map(asPerson), ...projects.map(asPerson)],
    projects: [...products, ...projects],
    projectOf: (id) => {
      const project = byId.get(id);
      return project && !hidden.has(id) ? dressed(project) : undefined;
    },
    personOf(id) {
      if (id === YOU) return YOURSELF;
      if (hidden.has(id)) return { id, name: "A Lead in another profile", handle: null, color: null, kind: "gone" };
      const project = byId.get(id);
      return project ? asPerson(project) : { id, name: "Someone who left", handle: null, color: null, kind: "gone" };
    },
  };
}

/** True when the engine has not yet mirrored a project this window shows, so its list should be read again. */
export function missesProject(engine: readonly Project[], shown: readonly HostProject[]): boolean {
  const known = new Set(engine.map((project) => project.id));
  return shown.some((project) => !known.has(project.id));
}

/**
 * The tasks this window lists: all of them except those about a project its profile
 * hides, the same rule the sidebar and the Now view follow. A subtask follows its parent.
 */
export function tasksInProfile(tasks: readonly TaskRef[], hidden: ReadonlySet<string>): TaskRef[] {
  if (hidden.size === 0) return [...tasks];

  const out = new Set(tasks.filter((task) => task.projectId !== null && hidden.has(task.projectId)).map((task) => task.id));
  return tasks.filter((task) => !out.has(task.id) && !(task.parentId !== null && out.has(task.parentId)));
}

const PRIORITY_ORDER = new Map<string, number>(TASK_PRIORITIES.map((priority, index) => [priority, index]));

/**
 * The open tasks that are with you, the most pressing first: overdue, then due (soonest
 * first), then the rest by priority, and by number so the order never shuffles.
 * Subtasks count: one that is yours is yours to do.
 */
export function myOpenTasks(tasks: readonly TaskRef[], today: string): TaskRef[] {
  const late = (task: TaskRef) => (task.dueOn !== null && task.dueOn < today ? 0 : task.dueOn !== null ? 1 : 2);

  return tasks
    .filter((task) => task.assignee === YOU && !isClosed(task.status))
    .sort(
      (a, b) =>
        late(a) - late(b) ||
        (a.dueOn ?? "").localeCompare(b.dueOn ?? "") ||
        PRIORITY_ORDER.get(a.priority)! - PRIORITY_ORDER.get(b.priority)! ||
        a.number - b.number,
    );
}

/** What the page draws in place of the tasks, or "work" when it has them. */
export type WorkGate =
  | { show: "work" }
  | { show: "loading" }
  /** Agents are switched off in Conduit's settings. Nothing was asked of the engine. */
  | { show: "off" }
  /** The engine did not answer. `message` is Conduit's or the engine's own sentence for why. */
  | { show: "failed"; message: string };

/**
 * Which of those it is. Off wins over everything: with the switch off every read fails at
 * once, and "could not be loaded" would be the wrong thing to say about a choice the
 * person made. Tasks already in hand are kept on screen through a later failed read.
 */
export function workGate(state: { enabled: boolean; hasTasks: boolean; error: string | null }): WorkGate {
  if (!state.enabled) return { show: "off" };
  if (state.hasTasks) return { show: "work" };
  if (state.error !== null) return { show: "failed", message: state.error };
  return { show: "loading" };
}

/** Why a session cannot be started on a task, or null when it can. The engine holds the same rule. */
export function whyNoSession(task: Pick<TaskRef, "projectId">, projectOf: (id: string) => Project | undefined): string | null {
  if (task.projectId === null) return "Put the task on a project first. A session runs in one project's folder.";
  const project = projectOf(task.projectId);
  if (!project) return "This task's project is no longer in Conduit.";
  if (project.kind !== "project") return "A session runs in one repo. Put the task on a project, not on a product.";
  return null;
}
