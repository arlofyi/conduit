import {
  API_PREFIX,
  CADENCE_MAX_MINUTES,
  CADENCE_MIN_MINUTES,
  SCHEDULE_PROMPT_MAX_LENGTH,
  SCHEDULE_TITLE_MAX_LENGTH,
  type ScheduleResponse,
  type SchedulesResponse,
} from "@rooms/shared";
import { Hono } from "hono";
import { z } from "zod";
import { ScheduleRefused } from "../../schedules/scheduler";
import type { AppContext } from "../context";
import { HttpError, invalid } from "../errors";

const weekday = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)]);

export const cadenceBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("every"), minutes: z.number().int().min(CADENCE_MIN_MINUTES).max(CADENCE_MAX_MINUTES) }),
  z.object({
    kind: z.literal("daily"),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    weekdays: z.array(weekday).min(1).max(7),
  }),
]);

/** What a schedule says. Also checked when one is made along with a new agent (routes/agents.ts). */
export const scheduleDraftBody = z.object({
  title: z.string().trim().min(1).max(SCHEDULE_TITLE_MAX_LENGTH),
  prompt: z.string().trim().min(1).max(SCHEDULE_PROMPT_MAX_LENGTH),
  cadence: cadenceBody,
});

const createBody = scheduleDraftBody.extend({ agentId: z.string().min(1) });
const updateBody = scheduleDraftBody.partial().extend({ enabled: z.boolean().optional() });

const WHAT_IT_NEEDS =
  `A schedule needs a title, what to do, and how often: every ${CADENCE_MIN_MINUTES} minutes at the least, or a time of day on at least one day.`;

const REFUSED_AS = { invalid: "invalid_request", missing: "not_found", conflict: "conflict" } as const;

/**
 * Schedules: work an agent does on a clock.
 *
 *   GET    /schedules?agent=   one agent's, or everyone's
 *   POST   /schedules          make one
 *   PATCH  /schedules/:id      change it, pause it, bring it back
 *   DELETE /schedules/:id
 *   POST   /schedules/:id/run  run it now
 */
export function scheduleRoutes(ctx: AppContext): Hono {
  const app = new Hono();
  const { scheduler } = ctx;

  app.onError((error, c) => {
    if (!(error instanceof ScheduleRefused)) throw error;

    const refusal = new HttpError(REFUSED_AS[error.why], error.message);
    return c.json(refusal.toBody(), refusal.status);
  });

  app.get(`${API_PREFIX}/schedules`, (c) => c.json<SchedulesResponse>({ schedules: scheduler.list(c.req.query("agent")) }));

  app.post(`${API_PREFIX}/schedules`, async (c) => {
    const parsed = createBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid(WHAT_IT_NEEDS);

    const { agentId, ...draft } = parsed.data;
    return c.json<ScheduleResponse>({ schedule: scheduler.create(agentId, draft) }, 201);
  });

  app.patch(`${API_PREFIX}/schedules/:scheduleId`, async (c) => {
    const parsed = updateBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid(WHAT_IT_NEEDS);

    return c.json<ScheduleResponse>({ schedule: scheduler.update(c.req.param("scheduleId"), parsed.data) });
  });

  app.delete(`${API_PREFIX}/schedules/:scheduleId`, (c) => {
    scheduler.remove(c.req.param("scheduleId"));
    return c.body(null, 204);
  });

  app.post(`${API_PREFIX}/schedules/:scheduleId/run`, (c) =>
    c.json<ScheduleResponse>({ schedule: scheduler.runNow(c.req.param("scheduleId")) }, 202),
  );

  return app;
}
