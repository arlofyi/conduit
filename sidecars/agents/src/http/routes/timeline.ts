import { API_PREFIX, TIMELINE_HOURS, type TimelineResponse } from "@rooms/shared";
import { Hono } from "hono";
import { z } from "zod";
import { readTimeline } from "../../sessions/timeline";
import type { AppContext } from "../context";
import { invalid } from "../errors";

const hours = z.coerce.number().int().min(TIMELINE_HOURS.min).max(TIMELINE_HOURS.max).default(TIMELINE_HOURS.standard);

/** When every session was working, over the last few hours. Read fresh each time, and stored nowhere. */
export function timelineRoutes(ctx: AppContext): Hono {
  const app = new Hono();

  app.get(`${API_PREFIX}/timeline`, async (c) => {
    const window = hours.safeParse(c.req.query("hours"));
    if (!window.success) throw invalid(`A timeline covers ${TIMELINE_HOURS.min} to ${TIMELINE_HOURS.max} hours.`);

    return c.json<TimelineResponse>(await readTimeline(ctx.sessions, ctx.hosted, window.data));
  });

  return app;
}
