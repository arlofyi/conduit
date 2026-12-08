import {
  API_PREFIX,
  type ActivityResponse,
  type BriefResponse,
  type DirectChat,
  type DirectChatResponse,
  type DirectChatsResponse,
  PERSONA_MAX_LENGTH,
  type PersonaResponse,
  type ProjectsResponse,
} from "@rooms/shared";
import { Hono } from "hono";
import { z } from "zod";
import {
  ensureDirectChats,
  getDirectChat,
  listDirectChats,
  setDirectChatAdded,
  type StoredDirectChat,
} from "../../store/directChats";
import { readConduitState, type ConduitProject } from "../../conduit/readProjects";
import { listProjects, syncProjects } from "../../store/projects";
import { requireDirectChat, requireProject, type AppContext } from "../context";
import { invalid } from "../errors";

const updateDirectChatBody = z.object({ added: z.boolean() });
const savePersonaBody = z.object({ body: z.string().trim().min(1).max(PERSONA_MAX_LENGTH) });

/**
 * Brings the projects mirrored from Conduit up to date. Each read of the
 * list re-reads Conduit's state file, so a project added there shows up on
 * the next fetch. Projects you added here are not part of this.
 *
 * Nothing is mirrored when you turned that off in Settings, or when Conduit
 * has never run on this Mac. Either way what was mirrored before stays put.
 */
function projectRefresher(ctx: AppContext): () => Promise<void> {
  // The list last mirrored. Conduit's file is answered from memory while it is unchanged,
  // as the very same list, and mirroring the same list twice would write every row for nothing.
  let mirrored: readonly ConduitProject[] | null = null;

  return async () => {
    if (!ctx.settings.read().conduit.importProjects) {
      mirrored = null;
    } else {
      const conduitProjects = await readConduitState(ctx.config.conduitDataDir);
      if (conduitProjects && conduitProjects !== mirrored) {
        syncProjects(ctx.db, conduitProjects);
        mirrored = conduitProjects;
      }
    }
    ensureDirectChats(ctx.db);
  };
}

export function projectRoutes(ctx: AppContext): Hono {
  const app = new Hono();
  const refreshProjects = projectRefresher(ctx);

  const withLeadStatus = (chat: StoredDirectChat): DirectChat => ({
    ...chat,
    leadStatus: ctx.directChats.leadStatus(chat),
  });

  app.get(`${API_PREFIX}/projects`, async (c) => {
    await refreshProjects();
    return c.json<ProjectsResponse>({ projects: listProjects(ctx.db) });
  });

  /** What each project's sessions are doing, in Rooms and in Conduit. */
  app.get(`${API_PREFIX}/activity`, async (c) => c.json<ActivityResponse>({ activity: await ctx.sessions.activity() }));

  app.get(`${API_PREFIX}/direct-chats`, async (c) => {
    await refreshProjects();
    return c.json<DirectChatsResponse>({ directChats: listDirectChats(ctx.db).map(withLeadStatus) });
  });

  app.patch(`${API_PREFIX}/direct-chats/:conversationId`, async (c) => {
    const chat = requireDirectChat(ctx, c.req.param("conversationId"));
    const parsed = updateDirectChatBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid("Expected { added: boolean }.");

    setDirectChatAdded(ctx.db, chat.id, parsed.data.added);
    return c.json<DirectChatResponse>({ directChat: withLeadStatus(getDirectChat(ctx.db, chat.id)!) });
  });

  app.get(`${API_PREFIX}/projects/:projectId/brief`, (c) => {
    const project = requireProject(ctx, c.req.param("projectId"));
    return c.json<BriefResponse>({ brief: ctx.ledger.readBrief(project.id) });
  });

  /** Opening a persona that does not exist yet starts the lead writing one. */
  app.get(`${API_PREFIX}/projects/:projectId/persona`, (c) => {
    const project = requireProject(ctx, c.req.param("projectId"));
    const persona = ctx.ledger.readPersona(project.id);
    if (!persona) ctx.personas.prepare(project);

    return c.json<PersonaResponse>({ persona, writing: ctx.personas.isWriting(project.id) });
  });

  /** Your edit of a persona. It becomes the current version and is what the gate reads from then on. */
  app.put(`${API_PREFIX}/projects/:projectId/persona`, async (c) => {
    const project = requireProject(ctx, c.req.param("projectId"));
    const parsed = savePersonaBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid(`A persona is 1 to ${PERSONA_MAX_LENGTH} characters.`);

    const persona = ctx.ledger.writePersona(project.id, parsed.data.body, "user");
    return c.json<PersonaResponse>({ persona, writing: false });
  });

  return app;
}
