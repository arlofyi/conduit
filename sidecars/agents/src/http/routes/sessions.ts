import {
  API_PREFIX,
  MESSAGE_MAX_LENGTH,
  SESSION_BRIEF_MAX_LENGTH,
  SESSION_IMAGE_MAX_BYTES,
  SESSION_IMAGE_TYPES,
  SESSION_IMAGES_MAX,
  SESSION_NAME_MAX_LENGTH,
  YOU,
  type AgentsResponse,
  type SessionImageType,
  type SessionTerminalResponse,
  type SessionTranscriptResponse,
  type StartSessionResponse,
} from "@rooms/shared";
import { Hono } from "hono";
import { z } from "zod";
import { SessionNotStartedError } from "../../conduit/startSession";
import { detectAgents } from "../../sessions/agents";
import { saveImages } from "../../sessions/images";
import { parseReport } from "../../sessions/reports";
import type { KnownSession } from "../../sessions/sessions";
import { SessionNotRunningError } from "../../sessions/terminal";
import { readTranscript } from "../../sessions/transcript";
import { requireProject, type AppContext } from "../context";
import { HttpError, invalid, notFound } from "../errors";

/** A picture's base64 text is a third longer than its bytes. */
const IMAGE_MAX_BASE64 = Math.ceil((SESSION_IMAGE_MAX_BYTES * 4) / 3) + 4;

const image = z.object({
  mediaType: z.enum(Object.keys(SESSION_IMAGE_TYPES) as [SessionImageType, ...SessionImageType[]]),
  data: z.string().min(1).max(IMAGE_MAX_BASE64),
});

const messageBody = z
  .object({
    text: z.string().trim().max(MESSAGE_MAX_LENGTH),
    images: z.array(image).max(SESSION_IMAGES_MAX).default([]),
  })
  .refine((message) => message.text.length > 0 || message.images.length > 0);

/** Keystrokes arrive a few at a time. This is far more than a burst of typing or a paste needs. */
const inputBody = z.object({ data: z.string().min(1).max(8_192) });

const sizeBody = z.object({ cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(300) });

const watchBody = sizeBody.extend({ streamId: z.string().min(1).max(60) });

const name = z.string().trim().min(1).max(SESSION_NAME_MAX_LENGTH);

const updateBody = z.object({ name: name.optional(), keepRunning: z.boolean().optional() });

const startBody = z.object({
  projectId: z.string().min(1),
  name,
  brief: z.string().trim().max(SESSION_BRIEF_MAX_LENGTH).optional(),
  agent: z.string().max(40).optional(),
  ownBranch: z.boolean().optional(),
  model: z.string().max(100).nullable().optional(),
  effort: z.string().max(100).nullable().optional(),
  accountId: z.string().max(40).nullable().optional(),
});

/** How long a just-resumed agent is given to come up before a message is typed into it. */
const WAKE_MS = 4_000;

/**
 * Agent sessions: starting them, looking inside them, typing into them.
 *
 * Typing into a session is running commands on this machine. It is guarded
 * the same way as every route (this port answers only to 127.0.0.1, with the
 * token, from the app's own origin), and it accepts only ids of sessions that
 * exist, so a request cannot name an arbitrary file or terminal.
 */
export function sessionRoutes(ctx: AppContext): Hono {
  const app = new Hono();
  const { sessions, hosted, live } = ctx;

  async function requireSession(sessionId: string): Promise<KnownSession> {
    const session = await sessions.find(sessionId);
    if (!session) throw notFound("That session");
    return session;
  }

  /** For what only a session hosted here can do: be stopped, resumed, renamed, removed, watched live. */
  async function requireHosted(sessionId: string): Promise<KnownSession> {
    const session = await requireSession(sessionId);
    if (session.host !== "rooms") {
      throw new HttpError("conflict", "This session runs in Conduit. Do that there.");
    }
    return session;
  }

  /**
   * Typing into a session of ours that was stopped wakes it first, so a
   * message is never lost on a closed terminal (as Conduit's bridge does).
   */
  async function awake(session: KnownSession): Promise<void> {
    if (session.host !== "rooms" || session.status !== "stopped") return;

    await hosted.resume(session.id);
    await new Promise((resolve) => setTimeout(resolve, WAKE_MS));
  }

  app.get(`${API_PREFIX}/sessions/agents`, async (c) => c.json<AgentsResponse>({ agents: await detectAgents() }));

  app.post(`${API_PREFIX}/sessions`, async (c) => {
    const parsed = startBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid(`A session needs a project and a name of at most ${SESSION_NAME_MAX_LENGTH} characters.`);

    const { projectId, brief, ...request } = parsed.data;
    const project = requireProject(ctx, projectId);
    if (project.kind !== "project") throw invalid("Sessions run in a project's repo. Pick a project.");

    const started = await starting(() => sessions.start({ ...request, project, brief: brief || undefined, startedBy: YOU }));
    return c.json<StartSessionResponse>({ host: started.host, sessionId: started.id }, 201);
  });

  app.patch(`${API_PREFIX}/sessions/:sessionId`, async (c) => {
    const session = await requireHosted(c.req.param("sessionId"));
    const parsed = updateBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid(`A name is 1 to ${SESSION_NAME_MAX_LENGTH} characters.`);

    if (parsed.data.name !== undefined) hosted.rename(session.id, parsed.data.name);
    if (parsed.data.keepRunning !== undefined) hosted.keepRunning(session.id, parsed.data.keepRunning);
    return c.body(null, 204);
  });

  app.delete(`${API_PREFIX}/sessions/:sessionId`, async (c) => {
    const session = await requireHosted(c.req.param("sessionId"));
    await hosted.remove(session.id, { removeWorktree: c.req.query("worktree") === "remove" });
    return c.body(null, 204);
  });

  app.post(`${API_PREFIX}/sessions/:sessionId/stop`, async (c) => {
    const session = await requireHosted(c.req.param("sessionId"));
    await hosted.stop(session.id);
    return c.body(null, 204);
  });

  app.post(`${API_PREFIX}/sessions/:sessionId/resume`, async (c) => {
    const session = await requireHosted(c.req.param("sessionId"));
    await starting(() => hosted.resume(session.id));
    return c.body(null, 204);
  });

  /** What a session's agent says it is doing. Called by the hook script of a session hosted here, never by the app. */
  app.post(`${API_PREFIX}/sessions/:sessionId/report`, async (c) => {
    const report = parseReport(await c.req.json().catch(() => null));
    const moved = report && hosted.hear(c.req.param("sessionId"), report);
    if (moved?.agentState === "done") ctx.work.sessionFinished(moved.id);
    return c.body(null, 204);
  });

  app.get(`${API_PREFIX}/sessions/:sessionId/transcript`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));

    // Only Claude writes the transcript format this reads.
    const transcript =
      session.agent === "claude"
        ? await readTranscript(session.conversationId)
        : { items: [], truncated: false, unavailable: "not_claude" as const };

    return c.json<SessionTranscriptResponse>({ transcript });
  });

  app.get(`${API_PREFIX}/sessions/:sessionId/terminal`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));
    return c.json<SessionTerminalResponse>({ terminal: await sessions.terminals(session.host).read(session.id) });
  });

  /** Sends a session's terminal down the window's event stream: the screen as it stands, then every byte after. */
  app.post(`${API_PREFIX}/sessions/:sessionId/terminal/watch`, async (c) => {
    const session = await requireHosted(c.req.param("sessionId"));
    const parsed = watchBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid("Expected { streamId, cols, rows }.");

    const { streamId, ...size } = parsed.data;
    if (!ctx.terminalStreams.watch(streamId, session.id, size)) {
      throw new HttpError("conflict", "That event stream has closed. Its window will ask again on the new one.");
    }
    return c.body(null, 204);
  });

  app.delete(`${API_PREFIX}/sessions/:sessionId/terminal/watch`, (c) => {
    ctx.terminalStreams.unwatch(c.req.query("streamId") ?? "", c.req.param("sessionId"));
    return c.body(null, 204);
  });

  app.post(`${API_PREFIX}/sessions/:sessionId/terminal/size`, async (c) => {
    const session = await requireHosted(c.req.param("sessionId"));
    const parsed = sizeBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid("Expected { cols, rows }.");

    live.resize(session.id, parsed.data);
    return c.body(null, 204);
  });

  app.post(`${API_PREFIX}/sessions/:sessionId/message`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));
    const parsed = messageBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      throw invalid(`A message needs text or a picture, with at most ${SESSION_IMAGES_MAX} pictures of 5 MB each.`);
    }

    const { text, images } = parsed.data;
    const imagePaths = await saveImages(images);

    await typing(async () => {
      await awake(session);
      await sessions.terminals(session.host).sendMessage(session.id, text, imagePaths);
    });
    return c.body(null, 204);
  });

  app.post(`${API_PREFIX}/sessions/:sessionId/input`, async (c) => {
    const session = await requireSession(c.req.param("sessionId"));
    const parsed = inputBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid("Expected { data: string }.");

    // An open live terminal already has a line to tmux. Keys go down it, which is far quicker than a new process per key.
    if (session.host === "rooms" && live.typeThroughViewer(session.id, parsed.data.data)) return c.body(null, 204);

    await typing(() => sessions.terminals(session.host).sendInput(session.id, parsed.data.data));
    return c.body(null, 204);
  });

  return app;
}

/** Answers 409 with a plain reason when the session has no terminal to type into. */
async function typing(send: () => Promise<void>): Promise<void> {
  try {
    await send();
  } catch (error) {
    if (error instanceof SessionNotRunningError || error instanceof SessionNotStartedError) {
      throw new HttpError("conflict", error.message);
    }
    throw error;
  }
}

/** Answers 409 with the reason a session could not be started: no tmux, no repo, git said no. */
async function starting<T>(start: () => Promise<T>): Promise<T> {
  try {
    return await start();
  } catch (error) {
    if (error instanceof SessionNotStartedError) throw new HttpError("conflict", error.message);
    throw error;
  }
}
