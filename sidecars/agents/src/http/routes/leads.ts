import { API_PREFIX, type OpenLeadRequest, type OpenLeadResponse } from "@rooms/shared";
import { Hono } from "hono";
import { z } from "zod";
import { readConduitState } from "../../conduit/readProjects";
import { isConduitAddress } from "../../leads/conduitLead";
import { ensureDirectChats, listDirectChats } from "../../store/directChats";
import { syncProjects } from "../../store/projects";
import type { AppContext } from "../context";
import { invalid, notFound } from "../errors";

const address = z.string().refine(isConduitAddress, "That is not an address of Conduit on this computer.");

const openBody: z.ZodType<OpenLeadRequest> = z.object({
  projectId: z.string().min(1),
  fleetUrl: address,
  newsUrl: address,
});

/**
 * A project's Lead inside Conduit.
 *
 *   POST /leads/open   Conduit's window, opening the chat: the project, and the two
 *                      addresses Conduit made for its Lead  ->  the conversation to show
 *
 * The chat is the project's own direct chat, so everything else about it (messages,
 * sending, stopping, the event stream) is the conversation routes that already exist.
 * What this adds is the link to Conduit: from here on that chat's turns reach Conduit's
 * fleet server, and news of the sessions the Lead is driving is asked for.
 *
 * Opening again replaces the addresses. They are the same unless Conduit moved port.
 */
export function leadRoutes(ctx: AppContext): Hono {
  const app = new Hono();

  app.post(`${API_PREFIX}/leads/open`, async (c) => {
    const parsed = openBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? "Invalid request.");
    const { projectId, fleetUrl, newsUrl } = parsed.data;

    // The window may open a Lead before it has ever listed projects, so bring them in here.
    const conduitProjects = await readConduitState(ctx.config.conduitDataDir);
    if (conduitProjects) syncProjects(ctx.db, conduitProjects);
    ensureDirectChats(ctx.db);

    const chat = listDirectChats(ctx.db).find((candidate) => candidate.projectId === projectId);
    if (!chat || !conduitProjects?.some((project) => project.id === projectId)) throw notFound("That project");

    ctx.leadLinks.set(projectId, { fleetUrl, newsUrl });
    ctx.watchLeadNews(projectId);

    return c.json<OpenLeadResponse>({ conversationId: chat.id });
  });

  return app;
}
