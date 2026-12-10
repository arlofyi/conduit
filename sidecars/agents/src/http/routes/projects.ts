import {
  API_PREFIX,
  type ActivityResponse,
  BRIEF_EDIT_MAX_CHARS,
  BRIEF_NOTES_MAX_CHARS,
  type BriefResponse,
  type Project,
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
const saveBriefBody = z.object({ body: z.string().trim().min(1).max(BRIEF_EDIT_MAX_CHARS) });
/** Empty clears what you told it. */
const saveBriefNotesBody = z.object({ body: z.string().trim().max(BRIEF_NOTES_MAX_CHARS) });

/** Only a project's or a product's lead has a brief. */
function requireBriefHolder(project: Project): Project {
  if (project.kind !== "project" && project.kind !== "product") throw invalid("Only a project or a product has a brief.");
  return project;
}

function briefAnswer(ctx: AppContext, project: Project): BriefResponse {
  return {
    brief: ctx.ledger.readBrief(project.id),
    notes: ctx.ledger.readBriefNotes(project.id),
    refreshing: ctx.briefs.isWriting(project.id),
    refreshFailed: ctx.briefs.lastFailure(project.id),
  };
}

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
    return c.json<BriefResponse>(briefAnswer(ctx, project));
  });

  /** Your edit of the lead's brief. It becomes the current version; the older ones are kept. */
  app.put(`${API_PREFIX}/projects/:projectId/brief`, async (c) => {
    const project = requireBriefHolder(requireProject(ctx, c.req.param("projectId")));
    const parsed = saveBriefBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid(`A brief is 1 to ${BRIEF_EDIT_MAX_CHARS} characters.`);

    ctx.ledger.writeBrief(project.id, parsed.data.body, "user");
    return c.json<BriefResponse>(briefAnswer(ctx, project));
  });

  /** What you tell the lead, kept beside its brief. A refresh of the brief never touches it. */
  app.put(`${API_PREFIX}/projects/:projectId/brief-notes`, async (c) => {
    const project = requireBriefHolder(requireProject(ctx, c.req.param("projectId")));
    const parsed = saveBriefNotesBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid(`What you tell it is at most ${BRIEF_NOTES_MAX_CHARS} characters.`);

    ctx.ledger.writeBriefNotes(project.id, parsed.data.body);
    return c.json<BriefResponse>(briefAnswer(ctx, project));
  });

  /** Has the lead write its brief again, from its repo, now. Returns at once; the brief reads `refreshing` until done. */
  app.post(`${API_PREFIX}/projects/:projectId/brief/refresh`, (c) => {
    const project = requireBriefHolder(requireProject(ctx, c.req.param("projectId")));
    ctx.briefs
      .refresh(project)
      .catch((error) => console.error(`[sidecar] could not refresh the brief of ${project.handle}:`, error));
    return c.json<BriefResponse>(briefAnswer(ctx, project), 202);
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
