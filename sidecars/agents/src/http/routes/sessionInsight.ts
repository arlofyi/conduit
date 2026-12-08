import {
  API_PREFIX,
  SWITCHABLE_MODES,
  type FileDiffResponse,
  type SessionChangesResponse,
  type SessionCommandsResponse,
  type SessionInsightResponse,
  type SessionLiveResponse,
  type SessionModeId,
} from "@rooms/shared";
import { Hono } from "hono";
import { z } from "zod";
import { sessionCommands } from "../../sessions/commands";
import { createSessionScreens, ScreenMoved, type SessionScreens } from "../../sessions/screen/live";
import { NotInRepo, readChanges, readDiff } from "../../sessions/changes";
import { readInsight } from "../../sessions/insight";
import type { KnownSession } from "../../sessions/sessions";
import { SessionNotRunningError } from "../../sessions/terminal";
import { getProject } from "../../store/projects";
import type { AppContext } from "../context";
import { HttpError, invalid, notFound } from "../errors";

const answerBody = z.object({
  option: z.number().int().min(0).max(40),
  label: z.string().min(1).max(600),
  text: z.string().max(4_000).optional(),
});

const modeBody = z.object({ mode: z.enum(SWITCHABLE_MODES as readonly [SessionModeId, ...SessionModeId[]]) });

/** What Escape is to a terminal. It is how Claude Code is told to stop the turn it is on. */
const ESCAPE = "\x1b";

/**
 * Looking at what a session is doing and what it has changed, and the few
 * keys that steer it: the one that interrupts, the ones that answer a prompt
 * it has stopped on, and the one that changes its mode.
 */
export function sessionInsightRoutes(ctx: AppContext): Hono {
  const app = new Hono();

  async function requireSession(sessionId: string): Promise<KnownSession> {
    const session = await ctx.sessions.find(sessionId);
    if (!session) throw notFound("That session");
    return session;
  }

  // One per host: a session's screen is read from, and typed into, the terminals of whoever hosts it.
  const screens: Record<KnownSession["host"], SessionScreens> = {
    rooms: createSessionScreens(ctx.sessions.terminals("rooms")),
    conduit: createSessionScreens(ctx.sessions.terminals("conduit")),
  };
  const screensOf = (session: KnownSession) => screens[session.host];

  /** Answers 409 with the plain reason when the screen is not what the request took it to be. */
  async function moving<T>(act: () => Promise<T>): Promise<T> {
    try {
      return await act();
    } catch (error) {
      if (error instanceof ScreenMoved || error instanceof SessionNotRunningError) throw new HttpError("conflict", error.message);
      throw error;
    }
  }

  /**
   * The folder a session works in. For one Rooms hosts that is on record: the
   * repo, or its worktree. For one in Conduit, Rooms knows only the project's
   * repo. It is never taken from the request.
   */
  function folderOf(session: KnownSession): string {
    const folder = ctx.hosted.get(session.id)?.cwd ?? getProject(ctx.db, session.projectId)?.repoPath;
    if (!folder) throw notFound("That session's folder");
    return folder;
  }

  app.get(`${API_PREFIX}/sessions/:sessionId/changes`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));
    return c.json<SessionChangesResponse>({ changes: await readChanges(folderOf(session)) });
  });

  app.get(`${API_PREFIX}/sessions/:sessionId/diff`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));
    const path = c.req.query("path");
    if (!path) throw invalid("Say which file: ?path=");

    try {
      return c.json<FileDiffResponse>({ file: await readDiff(folderOf(session), path) });
    } catch (error) {
      if (error instanceof NotInRepo) throw invalid(error.message);
      throw error;
    }
  });

  app.get(`${API_PREFIX}/sessions/:sessionId/insight`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));

    // Only Claude writes the transcript this reads.
    const insight = session.agent === "claude" ? await readInsight(session.conversationId) : null;
    return c.json<SessionInsightResponse>({ insight });
  });

  /** What the session's terminal shows that its conversation does not: a prompt it has stopped on, and its mode. */
  app.get(`${API_PREFIX}/sessions/:sessionId/live`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));
    return c.json<SessionLiveResponse>({ live: await screensOf(session).live(session.id) });
  });

  app.post(`${API_PREFIX}/sessions/:sessionId/prompt/answer`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));
    const parsed = answerBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid("Expected { option, label, text? }.");

    await moving(() => screensOf(session).answer(session.id, parsed.data));
    return c.body(null, 204);
  });

  app.post(`${API_PREFIX}/sessions/:sessionId/mode`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));
    const parsed = modeBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid("Expected { mode }, one of the modes that can be switched to.");

    const mode = await moving(() => screensOf(session).setMode(session.id, parsed.data.mode));
    return c.json<SessionLiveResponse>({ live: { running: true, prompt: null, mode } });
  });

  /** The commands a message starting with "/" can be, for the message box to offer. Only Claude has them. */
  app.get(`${API_PREFIX}/sessions/:sessionId/commands`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));
    const folder = ctx.hosted.get(session.id)?.cwd ?? getProject(ctx.db, session.projectId)?.repoPath ?? null;
    const commands = session.agent === "claude" ? await sessionCommands(folder) : [];
    return c.json<SessionCommandsResponse>({ commands });
  });

  app.post(`${API_PREFIX}/sessions/:sessionId/interrupt`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));

    try {
      await ctx.sessions.terminals(session.host).sendInput(session.id, ESCAPE);
    } catch (error) {
      if (error instanceof SessionNotRunningError) throw new HttpError("conflict", error.message);
      throw error;
    }
    return c.body(null, 204);
  });

  return app;
}
