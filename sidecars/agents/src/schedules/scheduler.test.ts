import { EVERY_DAY, type ScheduleDraft } from "@rooms/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { createConversationBus } from "../chat/conversationBus";
import type { Turn } from "../chat/leadTurns";
import { openMemoryDb, type Db } from "../store/db";
import { ensureDirectChats, listDirectChats } from "../store/directChats";
import { hireAgent } from "../store/hiredAgents";
import { insertMessage, listRecentMessages } from "../store/messages";
import { dueSchedules } from "../store/schedules";
import { createScheduler, ScheduleRefused, type Scheduler } from "./scheduler";

let db: Db;
let scheduler: Scheduler;
let agentId: string;
let clock: Date;
let turnsRun: Turn[];
let busy: boolean;
/** Ends the run in progress: with the agent's report settled in its room, or with nothing written. */
let finish: (how: "reported" | "silent") => void;

const morning: ScheduleDraft = {
  title: "Morning review",
  prompt: "Go through every project and bring the board up to date.",
  cadence: { kind: "daily", time: "09:00", weekdays: EVERY_DAY },
};

const roomId = () => listDirectChats(db).find((chat) => chat.projectId === agentId)!.id;
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  db = openMemoryDb();
  agentId = hireAgent(db, "Project manager", "Keep things in line.").agent.id;
  ensureDirectChats(db);

  clock = new Date(2026, 10, 25, 8, 0);
  turnsRun = [];
  busy = false;

  scheduler = createScheduler({
    db,
    bus: createConversationBus(),
    now: () => clock,
    turns: {
      isBusy: () => busy,
      run: (turn) =>
        new Promise((resolve) => {
          turnsRun.push(turn);
          finish = (how) => {
            if (how === "reported") {
              insertMessage(db, { conversationId: turn.conversationId, authorKind: "lead", authorProjectId: agentId, body: "All in line.", status: "complete" });
            }
            resolve();
          };
        }),
    },
  });
});

describe("a schedule", () => {
  it("is due at its next time of day from the moment it is made", () => {
    const schedule = scheduler.create(agentId, morning);

    expect(new Date(schedule.nextRunAt!)).toEqual(new Date(2026, 10, 25, 9, 0));
    expect(dueSchedules(db, clock.toISOString())).toEqual([]);
  });

  it("is refused for a service, and past an agent's limit", () => {
    for (let made = 0; made < 8; made++) scheduler.create(agentId, morning);
    expect(() => scheduler.create(agentId, morning)).toThrow(ScheduleRefused);
    expect(() => scheduler.create("nobody", morning)).toThrow(ScheduleRefused);
  });

  it("never comes due while paused, and counts from now when it comes back", () => {
    const { id } = scheduler.create(agentId, morning);
    expect(scheduler.update(id, { enabled: false }).nextRunAt).toBeNull();

    clock = new Date(2026, 10, 25, 14, 0);
    expect(dueSchedules(db, clock.toISOString())).toEqual([]);
    expect(new Date(scheduler.update(id, { enabled: true }).nextRunAt!)).toEqual(new Date(2026, 10, 26, 9, 0));
  });

  it("keeps its next time when only its words change", () => {
    const made = scheduler.create(agentId, morning);
    expect(scheduler.update(made.id, { title: "Daily review" })).toMatchObject({ title: "Daily review", nextRunAt: made.nextRunAt });
  });
});

describe("running a schedule", () => {
  it("notes the run in the agent's room, wakes it with room to work, and records how it went", async () => {
    const { id } = scheduler.create(agentId, morning);
    const running = scheduler.runNow(id);

    expect(running).toMatchObject({ lastRunAt: clock.toISOString(), lastOutcome: null });
    expect(listRecentMessages(db, roomId(), 20).map((message) => message.body)).toEqual(["You ran: Morning review"]);
    expect(turnsRun[0]).toMatchObject({ reason: "scheduled", budget: { limits: { effort: "thorough" } } });

    finish("reported");
    await settled();
    expect(scheduler.list(agentId)[0]).toMatchObject({ lastOutcome: "done" });
  });

  it("leaves the next time alone when you run it by hand", () => {
    const made = scheduler.create(agentId, morning);
    expect(scheduler.runNow(made.id).nextRunAt).toBe(made.nextRunAt);
  });

  it("is refused while the agent is mid-reply or the run is still going", () => {
    const { id } = scheduler.create(agentId, morning);

    busy = true;
    expect(() => scheduler.runNow(id)).toThrow(ScheduleRefused);

    busy = false;
    scheduler.runNow(id);
    expect(() => scheduler.runNow(id)).toThrow(ScheduleRefused);
    expect(turnsRun).toHaveLength(1);
  });

  it("counts a run with no report as failed", async () => {
    const { id } = scheduler.create(agentId, morning);
    scheduler.runNow(id);

    finish("silent");
    await settled();
    expect(scheduler.list(agentId)[0]!.lastOutcome).toBe("failed");
  });
});
