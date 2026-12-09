/**
 * The first things worth doing in Conduit, in the order they build on each other. Each is
 * ticked from what really exists (`StartProgress`, counted from the store), never from a
 * button having been pressed.
 */

/** How much of each thing exists. */
export interface StartProgress {
  projects: number;
  /** Sessions in any project. */
  sessions: number;
  /** Rooms (root chats). */
  rooms: number;
  /** Sessions whose role is Conductor. */
  conductors: number;
  /** Hired agents. Null when there is no engine to hire one on (not built in, switched
   *  off, not answering): the step is then left out. */
  agents: number | null;
  /**
   * The project's orchestrator is offered some other way here, so the New Session dialog
   * does not offer a Conductor (`offersConductor`). The Conductor step is then left out,
   * unless one already exists: a step that was done stays ticked. Absent means false.
   */
  conductorNotOffered?: boolean;
}

export type FirstStepId = "project" | "session" | "room" | "conductor" | "agent";

export interface FirstStep {
  id: FirstStepId;
  title: string;
  /** Why it is worth doing, in a sentence. */
  why: string;
  /** What its button says. */
  action: string;
  done: boolean;
  /** True when it cannot be done yet, because a step before it has to come first. */
  waiting: boolean;
}

export function firstSteps(progress: StartProgress): FirstStep[] {
  const noProject = progress.projects === 0;

  const steps: FirstStep[] = [
    {
      id: "project",
      title: "Add a project",
      why: "A folder with your code in it.",
      action: "Add a project",
      done: !noProject,
      waiting: false,
    },
    {
      id: "session",
      title: "Start a session",
      why: "An agent working in the project.",
      action: "Start one",
      done: progress.sessions > 0,
      waiting: noProject,
    },
    {
      id: "room",
      title: "Ask a Room something",
      why: "A chat over all your projects.",
      action: "New room",
      done: progress.rooms > 0,
      waiting: false,
    },
  ];

  // Sending someone to a dialog for an option it no longer shows would be a dead end.
  if (!progress.conductorNotOffered || progress.conductors > 0) {
    steps.push({
      id: "conductor",
      title: "Put a Conductor over a project",
      why: "It starts sessions and checks their work.",
      action: "Start one",
      done: progress.conductors > 0,
      waiting: noProject,
    });
  }

  if (progress.agents !== null) {
    steps.push({
      id: "agent",
      title: "Hire an agent",
      why: "It works on a schedule, and knows every project.",
      action: "Hire one",
      done: progress.agents > 0,
      waiting: false,
    });
  }

  return steps;
}

/** The step to do next: the first that is neither done nor waiting on another. */
export function nextStep(steps: readonly FirstStep[]): FirstStep | null {
  return steps.find((step) => !step.done && !step.waiting) ?? null;
}

/** What a step that cannot be done yet is waiting for. */
export const WAITING_ON: Partial<Record<FirstStepId, string>> = {
  session: "After a project is added",
  conductor: "After a project is added",
};
