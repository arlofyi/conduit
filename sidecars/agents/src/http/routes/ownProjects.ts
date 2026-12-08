import {
  API_PREFIX,
  PROJECT_COLORS,
  PROJECT_NAME_MAX_LENGTH,
  type AddProjectResponse,
  type FoldersResponse,
  type ProjectResponse,
  type StopIdleSessionsResponse,
} from "@rooms/shared";
import { Hono } from "hono";
import { basename } from "node:path";
import { z } from "zod";
import { isGitRepo, listFolders, NotAFolder, resolveFolder } from "../../projects/folders";
import { ensureDirectChats } from "../../store/directChats";
import { addProject, getProject, projectAt, removeProject, updateProject } from "../../store/projects";
import { requireProject, type AppContext } from "../context";
import { HttpError, invalid } from "../errors";

const COLORS = PROJECT_COLORS.map((color) => color.hex) as [string, ...string[]];

const name = z.string().trim().min(1).max(PROJECT_NAME_MAX_LENGTH);
const addBody = z.object({ path: z.string().min(1).max(2_000), name: name.optional() });
const updateBody = z
  .object({ name: name.optional(), color: z.enum(COLORS).optional() })
  .refine((changes) => changes.name !== undefined || changes.color !== undefined);

/**
 * Managing projects in Rooms itself: adding a folder on this Mac, and
 * renaming, recoloring or removing any project, whether it was added here
 * or mirrored from Conduit. None of it changes anything in Conduit: a
 * mirrored project you change here simply stops following Conduit's copy.
 */
export function ownProjectRoutes(ctx: AppContext): Hono {
  const app = new Hono();

  /** The folders inside a folder, for the browser in the "Add project" dialog. */
  app.get(`${API_PREFIX}/folders`, async (c) =>
    c.json<FoldersResponse>(await aFolder(() => listFolders(c.req.query("path")))),
  );

  app.post(`${API_PREFIX}/projects`, async (c) => {
    const parsed = addBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid(`A project needs a folder, and a name of at most ${PROJECT_NAME_MAX_LENGTH} characters.`);

    const path = await aFolder(() => resolveFolder(parsed.data.path));
    const already = projectAt(ctx.db, path);
    if (already) throw new HttpError("conflict", `That folder is already here, as @${already.handle}.`);

    const project = addProject(ctx.db, path, parsed.data.name ?? basename(path).slice(0, PROJECT_NAME_MAX_LENGTH));
    ensureDirectChats(ctx.db);

    return c.json<AddProjectResponse>({ project, isRepo: await isGitRepo(path) }, 201);
  });

  app.patch(`${API_PREFIX}/projects/:projectId`, async (c) => {
    const project = requireRepo(ctx, c.req.param("projectId"));
    const parsed = updateBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      throw invalid(`Send a name of 1 to ${PROJECT_NAME_MAX_LENGTH} characters, a color from the palette, or both.`);
    }

    updateProject(ctx.db, project.id, parsed.data);
    return c.json<ProjectResponse>({ project: getProject(ctx.db, project.id)! });
  });

  app.delete(`${API_PREFIX}/projects/:projectId`, async (c) => {
    const project = requireRepo(ctx, c.req.param("projectId"));

    const running = (await ctx.hosted.list()).filter((session) => session.projectId === project.id && !session.stopped);
    if (running.length > 0) {
      const sessions = running.length === 1 ? "A session is" : `${running.length} sessions are`;
      throw new HttpError("conflict", `${sessions} still running in ${project.displayName}. Stop them first.`);
    }

    removeProject(ctx.db, project.id);
    return c.body(null, 204);
  });

  app.post(`${API_PREFIX}/projects/:projectId/stop-idle`, async (c) => {
    const project = requireRepo(ctx, c.req.param("projectId"));
    return c.json<StopIdleSessionsResponse>({ stopped: await ctx.hosted.stopIdleIn(project.id) });
  });

  return app;
}

/** These routes are about projects, not the products, agents and services that share their table. */
function requireRepo(ctx: AppContext, projectId: string) {
  const project = requireProject(ctx, projectId);
  if (project.kind !== "project") throw invalid("That is not a project.");
  return project;
}

/** Answers 400 with the plain reason a path is not a folder that can be used. */
async function aFolder<T>(look: () => Promise<T>): Promise<T> {
  try {
    return await look();
  } catch (error) {
    if (error instanceof NotAFolder) throw invalid(error.message);
    throw error;
  }
}
