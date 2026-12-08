import {
  SCHEDULES_PER_AGENT,
  type MessageStatus,
  type Project,
  type RunOutcome,
  type Schedule,
  type ScheduleDraft,
  type UpdateScheduleRequest,
} from "@rooms/shared";
import type { ConversationBus } from "../chat/conversationBus";
import type { LeadTurns } from "../chat/leadTurns";
import { scheduledPrompt, scheduledSystemPrompt } from "../leads/prompts";
import type { Db } from "../store/db";
import { listDirectChats, setDirectChatAdded, touchDirectChat } from "../store/directChats";
import { insertMessage, listRecentMessages } from "../store/messages";
import { getProject } from "../store/projects";
import {
  deleteSchedule,
  dueSchedules,
  getSchedule,
  insertSchedule,
  listSchedules,
  markRunEnded,
  markRunStarted,
  updateSchedule,
} from "../store/schedules";
import { nextRun } from "./cadence";

/**
 * Schedules: agents doing work on a clock. Everything that makes, changes or
 * runs one goes through here.
 *
 * The path of one run:
 *
 *   tick()     every half minute, find the schedules whose time has come
 *   run()      note the run in the agent's room, and set when the next is due
 *   turns.run  wake the agent with what you asked for, with room to do real work
 *              (chat/leadTurns.ts). Its report is its reply in that room.
 *
 * A schedule that came due while Rooms was closed runs once when it opens.
 */
export interface Scheduler {
  /** One agent's schedules, or with no agent named, everyone's. */
  list(agentId?: string): Schedule[];
  create(agentId: string, draft: ScheduleDraft): Schedule;
  update(scheduleId: string, changes: UpdateScheduleRequest): Schedule;
  remove(scheduleId: string): void;
  /** Runs one now, whatever the clock says. Its next time is left as it was. */
  runNow(scheduleId: string): Schedule;
  /** Starts the clock. Returns the way to stop it. */
  start(): () => void;
}

/** Thrown for a request that cannot be done as asked. The message is fit for the screen. */
export class ScheduleRefused extends Error {
  constructor(
    readonly why: "invalid" | "missing" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "ScheduleRefused";
  }
}

interface Deps {
  db: Db;
  bus: ConversationBus;
  turns: Pick<LeadTurns, "run" | "isBusy">;
  now?: () => Date;
}

const TICK_MS = 30_000;

/** Each run is a long model run. Several coming due together take turns. */
const RUNS_AT_ONCE = 2;

/**
 * Nobody is waiting on a scheduled run, and it has a round of every project
 * to make: it thinks harder than a reply does and gets far more calls.
 */
const RUN_BUDGET = {
  limits: { effort: "thorough", firstTextTimeoutMs: null },
  lookups: 30,
  appToolCalls: 60,
} as const;

/** How much of its room an agent is shown: enough to see its last report or two and what you said about them. */
const RUN_CONTEXT = 12;

const OUTCOME: Record<Exclude<MessageStatus, "streaming">, RunOutcome> = { complete: "done", stopped: "stopped", failed: "failed" };

export function createScheduler({ db, bus, turns, now = () => new Date() }: Deps): Scheduler {
  const running = new Set<string>();

  const changed = () => bus.signal("schedules.changed");

  function requireSchedule(scheduleId: string): Schedule {
    const schedule = getSchedule(db, scheduleId);
    if (!schedule) throw new ScheduleRefused("missing", "That schedule is gone.");
    return schedule;
  }

  /** Only something with a room and work of its own to do. A connected service acts only when you ask it yourself. */
  function requireAgent(agentId: string): Project {
    const agent = getProject(db, agentId);
    if (!agent) throw new ScheduleRefused("missing", "That agent is gone.");
    if (agent.kind === "connector") {
      throw new ScheduleRefused("invalid", `${agent.displayName} is a connected service. Give the schedule to an agent, and have it ask ${agent.displayName}.`);
    }
    return agent;
  }

  function roomOf(agent: Project) {
    const chat = listDirectChats(db).find((entry) => entry.projectId === agent.id);
    if (!chat) throw new ScheduleRefused("missing", `${agent.displayName} has no room to report in.`);
    return chat;
  }

  /** How a run went: how the agent's report, the message after the run's note, ended. No report is a failure. */
  function outcomeIn(conversationId: string, noteId: string): RunOutcome {
    const report = listRecentMessages(db, conversationId, 1)[0];
    if (!report || report.id === noteId || report.authorKind !== "lead" || report.status === "streaming") return "failed";
    return OUTCOME[report.status];
  }

  /**
   * Starts a run. False when the agent is mid-reply, in which case nothing
   * was touched and the schedule is still due.
   */
  function run(schedule: Schedule, { manual }: { manual: boolean }): boolean {
    const agent = requireAgent(schedule.agentId);
    const chat = roomOf(agent);
    if (running.has(schedule.id) || turns.isBusy(chat.id)) return false;

    const startedAt = now();
    running.add(schedule.id);
    // Set before the work starts, so a quit halfway through does not run it again on the way back up.
    markRunStarted(db, schedule.id, startedAt.toISOString(), manual ? schedule.nextRunAt : nextRun(schedule.cadence, startedAt).toISOString());

    // The report lands in the agent's room, so the room has to be in the sidebar to be found.
    if (!chat.addedAt) setDirectChatAdded(db, chat.id, true);

    const note = insertMessage(db, {
      conversationId: chat.id,
      authorKind: "system",
      body: `${manual ? "You ran" : "On schedule"}: ${schedule.title}`,
      status: "complete",
      systemKind: "schedule_ran",
    });
    touchDirectChat(db, chat.id, note.createdAt);
    bus.publish(chat.id, { type: "message.created", message: note });
    changed();

    turns
      .run({
        conversationId: chat.id,
        project: agent,
        reason: "scheduled",
        contextMessages: RUN_CONTEXT,
        budget: RUN_BUDGET,
        prompts: (knowledge, history) => ({
          systemPrompt: scheduledSystemPrompt(agent, knowledge),
          prompt: scheduledPrompt(agent, schedule, history, startedAt),
        }),
      })
      .then(() => outcomeIn(chat.id, note.id))
      .catch((error): RunOutcome => {
        console.error(`[sidecar] the schedule "${schedule.title}" of ${agent.handle} could not run:`, error);
        return "failed";
      })
      .then((outcome) => {
        running.delete(schedule.id);
        markRunEnded(db, schedule.id, outcome);
        touchDirectChat(db, chat.id, now().toISOString());
        changed();
      });

    return true;
  }

  function tick(): void {
    for (const schedule of dueSchedules(db, now().toISOString())) {
      if (running.size >= RUNS_AT_ONCE) return;

      try {
        run(schedule, { manual: false });
      } catch (error) {
        // Its agent or its room is gone. Paused, so it is not retried every half minute, and so you can see it.
        console.error(`[sidecar] pausing the schedule "${schedule.title}":`, error);
        updateSchedule(db, schedule.id, { enabled: false, nextRunAt: null });
        changed();
      }
    }
  }

  return {
    list: (agentId) => listSchedules(db, agentId),

    create(agentId, draft) {
      const agent = requireAgent(agentId);
      if (listSchedules(db, agent.id).length >= SCHEDULES_PER_AGENT) {
        throw new ScheduleRefused("conflict", `${agent.displayName} already has ${SCHEDULES_PER_AGENT} schedules. Remove one, or fold this into one of them.`);
      }

      const schedule = insertSchedule(db, agent.id, draft, nextRun(draft.cadence, now()).toISOString());
      changed();
      return schedule;
    },

    update(scheduleId, changes) {
      const current = requireSchedule(scheduleId);
      const cadence = changes.cadence ?? current.cadence;
      const enabled = changes.enabled ?? current.enabled;

      // A new rhythm, or coming back from a pause, counts from now. Otherwise its next time stands.
      const restarts = changes.cadence !== undefined || (enabled && !current.enabled);
      const nextRunAt = !enabled ? null : restarts ? nextRun(cadence, now()).toISOString() : current.nextRunAt;

      updateSchedule(db, scheduleId, { ...changes, nextRunAt });
      changed();
      return requireSchedule(scheduleId);
    },

    remove(scheduleId) {
      deleteSchedule(db, requireSchedule(scheduleId).id);
      changed();
    },

    runNow(scheduleId) {
      const schedule = requireSchedule(scheduleId);
      if (!run(schedule, { manual: true })) {
        const agent = requireAgent(schedule.agentId);
        throw new ScheduleRefused("conflict", `${agent.displayName} is in the middle of something. Run it once that has finished.`);
      }
      return requireSchedule(scheduleId);
    },

    start() {
      // A moment after the sidecar is up, then on the clock. What came due while Rooms was closed runs on the first.
      const first = setTimeout(tick, 5_000);
      const clock = setInterval(tick, TICK_MS);
      return () => {
        clearTimeout(first);
        clearInterval(clock);
      };
    },
  };
}
