import { TASK_PRIORITIES, type CreateTaskRequest, type TaskRef, type TaskPriority } from "@rooms/shared";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTaskActions } from "@agents/api/taskMutations";
import { Button, Notice } from "@agents/components/ui";
import { openLeadLink } from "@agents/features/lead/useLead";
import { useStoredChoice } from "@agents/lib/useStoredChoice";
import { useStoredValue } from "@agents/lib/useStoredValue";
import { GROUPINGS, NO_FILTER, SORTINGS, type TaskFilter } from "./arrange";
import { useWorkHost } from "./host";
import { usePeople } from "./people";
import { createTaskFocus } from "./taskFocus";
import { QuickAdd, QuickSet } from "./QuickAddDialog";
import { WorkContext, type QuickField, type Work } from "./useWork";

/** How long a failure stays at the foot of the view before it clears itself. */
const PROBLEM_MS = 7_000;

/**
 * Holds what the whole Work view shares: the tasks, who they can be with,
 * how you have the view arranged, where the keyboard is and which task is
 * open. The board, the list and the open task all read it with useWork().
 */
export function WorkProvider({ tasks, children }: { tasks: TaskRef[]; children: ReactNode }) {
  // Not Rooms' workspace: the open task, the sessions and every "go there" are Conduit's (host.ts).
  const host = useWorkHost();
  const people = usePeople();
  const actions = useTaskActions();

  const [layout, setLayout] = useStoredChoice("conduit.work.layout", "board", ["board", "list"] as const);
  const [groupBy, setGroupBy] = useStoredChoice("conduit.work.group", "status", GROUPINGS);
  const [sortBy, setSortBy] = useStoredChoice("conduit.work.sort", "manual", SORTINGS);
  const [filter, setFilter] = useStoredValue("conduit.work.filter", NO_FILTER, readFilter);

  const [focused] = useState(createTaskFocus);
  const [adding, setAdding] = useState<Partial<CreateTaskRequest> | null>(null);
  const [setting, setSetting] = useState<{ taskId: string; field: QuickField } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!problem) return;
    const timer = setTimeout(() => setProblem(null), PROBLEM_MS);
    return () => clearTimeout(timer);
  }, [problem]);

  const { openTaskId: openId, openTask, sessionOf: hostSessionOf, openSession, startSession, openAgentChat, openLeadChat } = host;

  // Something outside the page asked for the quick-add box (the command palette).
  const { addAsked, clearAddAsked } = host;
  useEffect(() => {
    if (!addAsked) return;
    clearAddAsked();
    setAdding({});
  }, [addAsked, clearAddAsked]);

  // The tasks as they are now, for actions that outlive the render that made them.
  const latest = useRef({ tasks, people });
  latest.current = { tasks, people };

  const act = useMemo<Work["act"]>(() => {
    const failed = (what: string) => (error: unknown) => {
      setProblem(`${what} ${error instanceof Error ? error.message : ""}`.trim());
    };

    return {
      create: (request) => actions.create(request).catch((error) => (failed("The task was not made.")(error), null)),
      update: (taskId, patch) => actions.update(taskId, patch).catch(failed("That change was not saved.")),
      remove: (taskId) => actions.remove(taskId).catch(failed("The task was not deleted.")),
      comment: (taskId, body) => actions.comment(taskId, body).catch(failed("Your comment was not posted.")),

      async handOff(taskId) {
        try {
          const { tasks: now, people: known } = latest.current;
          const owner = now.find((task) => task.id === taskId)?.assignee;
          // A project's agent is its Lead, which the engine can reach only once Conduit has
          // handed over that project's addresses. Opening the Lead's page does it; so does this.
          if (owner && known.personOf(owner).kind === "project") await openLeadLink(owner);
          await actions.handOff(taskId);
          return true;
        } catch (error) {
          failed("The task was not handed over.")(error);
          return false;
        }
      },

      // The window starts the session, with Conduit's own action, and then tells the engine
      // which session it was. Rooms asks Conduit through its CLI and never learns the id.
      async startSession(taskId) {
        let step = "No session was started.";
        try {
          const { name, brief, projectId } = await actions.sessionBrief(taskId);
          const sessionId = await startSession(projectId, { name, brief });
          step = "The session started, but the task was not tied to it.";
          await actions.attachSession(taskId, sessionId);
          return true;
        } catch (error) {
          failed(step)(error);
          return false;
        }
      },
    };
  }, [actions, startSession]);

  const work = useMemo<Work>(() => {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    return {
      tasks,
      taskOf: (id) => byId.get(id),
      people,
      sessionOf: (sessionId) => (sessionId ? hostSessionOf(sessionId) : null),
      openSession,
      openChat: (person) => (person.kind === "project" ? openLeadChat(person.id) : openAgentChat(person.id)),
      layout,
      setLayout,
      groupBy,
      setGroupBy,
      sortBy,
      setSortBy,
      filter,
      setFilter,
      focused,
      focus: focused.move,
      openId,
      openTask,
      startAdding: (preset = {}) => setAdding(preset),
      startSetting: (taskId, field) => setSetting({ taskId, field }),
      act,
    };
  }, [tasks, people, hostSessionOf, openSession, openAgentChat, openLeadChat, layout, setLayout, groupBy, setGroupBy, sortBy, setSortBy, filter, setFilter, focused, openId, openTask, act]);

  return (
    <WorkContext value={work}>
      {children}

      {problem && (
        <div className="tw:pointer-events-none tw:absolute tw:inset-x-0 tw:bottom-3 tw:z-40 tw:flex tw:justify-center tw:px-4">
          <Notice
            tone="error"
            className="tw:pointer-events-auto tw:max-w-lg tw:bg-panel tw:shadow-menu"
            actions={
              <Button size="sm" variant="ghost" onClick={() => setProblem(null)}>
                Dismiss
              </Button>
            }
          >
            {problem}
          </Notice>
        </div>
      )}

      <QuickAdd preset={adding} onClose={() => setAdding(null)} />
      <QuickSet target={setting} onClose={() => setSetting(null)} />
    </WorkContext>
  );
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

/** Reads a filter out of storage, keeping only what this version understands. */
function readFilter(stored: unknown): TaskFilter | null {
  if (typeof stored !== "object" || stored === null) return null;
  const from = stored as Record<string, unknown>;

  return {
    // What you were searching for last time is not something to come back to.
    text: "",
    projects: strings(from.projects),
    owners: strings(from.owners),
    priorities: strings(from.priorities).filter((value): value is TaskPriority =>
      (TASK_PRIORITIES as readonly string[]).includes(value),
    ),
    labels: strings(from.labels),
    withMe: from.withMe === true,
    agentsOnly: from.agentsOnly === true,
    closed: from.closed === true,
  };
}
