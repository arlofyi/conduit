import type { Project } from "@rooms/shared";
import type { Db } from "../store/db";
import { listProductRepos } from "../store/products";
import type { Connectors } from "../connectors/connectors";
import { NO_ACCESS, type WakeAccess } from "./runtime";

/**
 * What a speaker may reach while it works, and how many lookups it gets:
 *
 *   project  its own repo
 *   product  every repo under it
 *   hired    the web
 *
 * A connector reaches its own service, which takes a sign-in that is looked
 * up as the wake starts. That is `accessOf` below. Here it gets nothing.
 *
 * Read fresh for each wake, so a repo put under a product a moment ago is
 * already readable by that product's lead.
 */
export function accessFor(db: Db, project: Project, lookups: number, denied: readonly string[] = []): WakeAccess {
  if (project.kind === "hired") return { kind: "web", maxCalls: lookups };
  if (project.kind === "connector") return NO_ACCESS;

  const [first, ...rest] = reposOf(db, project).flatMap((repo) => (repo.repoPath ? [repo.repoPath] : []));

  // A product with no repos left has nothing to read. It can still answer from its brief.
  return first ? { kind: "repo", roots: [first, ...rest], maxReads: lookups, denied } : NO_ACCESS;
}

/** The repos a speaker reads: its own, or every one under a product. */
function reposOf(db: Db, project: Project): Project[] {
  return project.kind === "product" ? listProductRepos(db, project.id) : [project];
}

/**
 * Inside Conduit: the folders in a repo that nobody here may read, which are the
 * worktrees of its private sessions. Null means Conduit could not be asked. The repo
 * is then not read at all, because what is private in it is not known.
 */
export type DeniedIn = (repo: Project) => Promise<readonly string[] | null>;

/**
 * What a speaker may read, with what is private left out. EVERY wake that reads a repo
 * goes through here or through `createAccessOf`: a reply, an answer to another agent, a
 * brief, a persona. Outside Conduit there is no `deniedIn` and nothing is left out.
 */
export async function guardedAccess(db: Db, project: Project, lookups: number, deniedIn?: DeniedIn): Promise<WakeAccess> {
  if (!deniedIn || project.kind === "hired" || project.kind === "connector") return accessFor(db, project, lookups);

  const perRepo = await Promise.all(reposOf(db, project).map((repo) => deniedIn(repo)));
  if (perRepo.some((denied) => denied === null)) return NO_ACCESS;

  return accessFor(db, project, lookups, perRepo.flatMap((denied) => denied ?? []));
}

/**
 * Access for a speaker about to reply. `may` only matters to a connector:
 * "change" when you asked it yourself, "read" when another agent did.
 */
export type AccessOf = (project: Project, lookups: number, may: "change" | "read") => Promise<WakeAccess>;

/** How many of its service's tools a connector may call in one reply. Doing work takes more calls than looking something up. */
export const CONNECTOR_CALLS = 12;

export function createAccessOf(db: Db, connectors: Connectors, deniedIn?: DeniedIn): AccessOf {
  return async (project, lookups, may) =>
    project.kind === "connector"
      ? connectors.access(project, may === "change" ? CONNECTOR_CALLS : lookups, may)
      : guardedAccess(db, project, lookups, deniedIn);
}

/** Access where nothing is connected: every speaker gets what `accessFor` gives. For tests. */
export function accessWithoutConnectors(db: Db): AccessOf {
  return async (project, lookups) => accessFor(db, project, lookups);
}
