import {
  NOW_SAID_MAX_LENGTH,
  nowRoutes,
  type NowResponse,
  type NowSession,
  type SessionInsight,
  type UpcomingRun,
} from "@rooms/shared";
import { Hono } from "hono";
import { plainText } from "../../docs/plainText";
import { readInsight } from "../../sessions/insight";
import { createSessionScreens, type SessionScreens } from "../../sessions/screen/live";
import type { KnownSession } from "../../sessions/sessions";
import { readTranscript } from "../../sessions/transcript";
import type { AppContext } from "../context";

/** How many schedules Now lists as coming up. */
const UPCOMING_SHOWN = 6;

/**
 * Everything Now draws, in one read. Each part is cheap on its own: a
 * transcript is only read again when its file has grown, and a terminal's
 * screen is only looked at for a session that is waiting on you.
 */
export function nowBoardRoutes(ctx: AppContext): Hono {
  const app = new Hono();

  const screens: Record<KnownSession["host"], SessionScreens> = {
    rooms: createSessionScreens(ctx.sessions.terminals("rooms")),
    conduit: createSessionScreens(ctx.sessions.terminals("conduit")),
  };

  async function look(session: KnownSession): Promise<NowSession> {
    const { conversationId, ...shown } = session;
    const isClaude = session.agent === "claude";

    // One session that cannot be read must not cost the page the others.
    const [insight, last, prompt] = await Promise.all([
      isClaude ? readInsight(conversationId).catch(() => null) : null,
      isClaude ? lastWritten(conversationId).catch(() => null) : null,
      session.status === "needs_you"
        ? screens[session.host].live(session.id).then((live) => live.prompt, () => null)
        : null,
    ]);

    return {
      ...shown,
      // Conduit does not say when a session's status changed. When its agent last wrote is the next best thing.
      lastActiveAt: session.since ?? last?.at ?? null,
      said: last?.said ?? null,
      doing: insight?.doing ?? null,
      toolsThisTurn: insight?.toolsThisTurn ?? 0,
      context: insight?.context ?? null,
      todos: progressOf(insight),
      prompt,
    };
  }

  function upcoming(): UpcomingRun[] {
    return ctx.scheduler
      .list()
      .flatMap((schedule): UpcomingRun[] =>
        schedule.enabled && schedule.nextRunAt
          ? [{ scheduleId: schedule.id, agentId: schedule.agentId, title: schedule.title, nextRunAt: schedule.nextRunAt, lastOutcome: schedule.lastOutcome }]
          : [],
      )
      .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))
      .slice(0, UPCOMING_SHOWN);
  }

  app.get(nowRoutes.now(), async (c) => {
    const running = (await ctx.sessions.all()).filter((session) => session.status !== "stopped");
    return c.json<NowResponse>({ sessions: await Promise.all(running.map(look)), upcoming: upcoming() });
  });

  return app;
}

/**
 * The end of a session's conversation: the last thing its agent wrote, as
 * plain words cut short, and when anything was last recorded in it.
 */
async function lastWritten(conversationId: string): Promise<{ said: string | null; at: string | null }> {
  const { items } = await readTranscript(conversationId);
  const words = items.findLast((item) => item.kind === "assistant" && item.text.trim());
  const text = words ? plainText(words.text) : null;

  return {
    said: text && text.length > NOW_SAID_MAX_LENGTH ? `${text.slice(0, NOW_SAID_MAX_LENGTH)}...` : text,
    at: items.findLast((item) => item.at !== null)?.at ?? null,
  };
}

function progressOf(insight: SessionInsight | null): NowSession["todos"] {
  if (!insight?.todos || insight.todos.length === 0) return null;
  return { done: insight.todos.filter((todo) => todo.state === "done").length, total: insight.todos.length };
}
