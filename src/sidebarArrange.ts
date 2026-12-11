/**
 * Decides what the sidebar's project list shows and in what order. Every project appears
 * once: what needs the user first, then what finished, then what is working, and a project
 * with nothing running is folded away as quiet, so the list stays short however many
 * projects there are.
 *
 * This is a VIEW. It never changes the stored project order (`reorderProject`, the
 * `project_reorder` tool): that order is the user's, and here it only breaks ties.
 *
 * Standalone on purpose: `store.ts` touches `localStorage` and the Tauri bridge at module
 * scope and cannot be imported under the node-env vitest, so the shapes below are the
 * minimum this needs rather than the store's own types.
 */

export type ProjectStatus = "needs_you" | "done" | "working" | "idle";

/** Lower comes first. `done` outranks `working`: it is waiting on the user, work is not. */
export const STATUS_RANK: Record<ProjectStatus, number> = {
  needs_you: 0,
  done: 1,
  working: 2,
  idle: 3,
};

export const STATUS_LABEL: Record<ProjectStatus, string> = {
  needs_you: "needs you",
  done: "done",
  working: "working",
  idle: "",
};

export interface ArrangeSession {
  id: string;
  stopped?: boolean;
}

export interface ArrangeProject {
  id: string;
  sessions: ArrangeSession[];
  /** The product this project is under, if any. */
  productId?: string | null;
}

export type LiveStatuses = Record<string, { status: string } | undefined>;

/** A session's own status in the project's terms. A stopped session has no agent, so a
 *  `live` entry left over from before the stop says nothing about it. */
function sessionStatus(session: ArrangeSession, live: LiveStatuses): ProjectStatus {
  if (session.stopped) return "idle";
  switch (live[session.id]?.status) {
    case "needsInput":
      return "needs_you";
    case "done":
      return "done";
    case "running":
      return "working";
    default:
      return "idle";
  }
}

/** The most pressing status among a project's sessions. */
export function projectStatus(project: ArrangeProject, live: LiveStatuses): ProjectStatus {
  let worst: ProjectStatus = "idle";
  for (const session of project.sessions) {
    const status = sessionStatus(session, live);
    if (STATUS_RANK[status] < STATUS_RANK[worst]) worst = status;
  }
  return worst;
}

export interface ArrangeProduct {
  id: string;
}

export interface ProjectEntry<P> {
  kind: "project";
  project: P;
  status: ProjectStatus;
}

/** A product: a group of projects, drawn as one row with its members beneath it. */
export interface ProductEntry<P, G> {
  kind: "product";
  product: G;
  /** The most pressing status among ALL its members, listed or folded. */
  status: ProjectStatus;
  /** Members with something going on, most pressing first. */
  repos: ProjectEntry<P>[];
  /** The rest of its members, shown only when asked for. */
  quietRepos: P[];
}

export type SidebarEntry<P, G = ArrangeProduct> = ProjectEntry<P> | ProductEntry<P, G>;

export interface SidebarArrangement<P, G = ArrangeProduct> {
  /** Products, and loose projects with something going on, most pressing first. */
  entries: SidebarEntry<P, G>[];
  /** LOOSE projects with nothing running, in the user's order. A product's idle members
   *  are its own `quietRepos`, never here. */
  quiet: P[];
}

/** A session whose agent has started this run and has not been stopped. */
function hasStartedSession(project: ArrangeProject, live: LiveStatuses): boolean {
  return project.sessions.some((s) => !s.stopped && live[s.id] !== undefined);
}

const byRank = (a: { status: ProjectStatus }, b: { status: ProjectStatus }) =>
  STATUS_RANK[a.status] - STATUS_RANK[b.status];

/**
 * `products` are the products to draw (see `productsToShow`). A project is a member when
 * its `productId` names one of them; a project whose product is gone is loose, so it can
 * never fall out of sight.
 *
 * A product has no stored position: it sits where its FIRST member sits in `projects`,
 * and an empty product comes after everything. One order, the project list's.
 */
export function arrangeSidebar<P extends ArrangeProject, G extends ArrangeProduct = ArrangeProduct>(
  projects: readonly P[],
  live: LiveStatuses,
  selectedProjectId: string | null,
  products: readonly G[] = [],
): SidebarArrangement<P, G> {
  // The project the user is in must never vanish into a fold under them.
  const isKept = (project: P, status: ProjectStatus) =>
    status !== "idle" || project.id === selectedProjectId || hasStartedSession(project, live);

  const groups = new Map<string, { entry: ProductEntry<P, G>; at: number }>();
  products.forEach((product, i) =>
    groups.set(product.id, {
      entry: { kind: "product", product, status: "idle", repos: [], quietRepos: [] },
      // Until it has a member: after every project, in the products' own order.
      at: projects.length + i,
    }),
  );

  const placed: { entry: SidebarEntry<P, G>; at: number }[] = [];
  const quiet: P[] = [];
  projects.forEach((project, at) => {
    const status = projectStatus(project, live);
    const group = project.productId ? groups.get(project.productId) : undefined;
    if (!group) {
      if (isKept(project, status)) placed.push({ entry: { kind: "project", project, status }, at });
      else quiet.push(project);
      return;
    }
    group.at = Math.min(group.at, at);
    if (STATUS_RANK[status] < STATUS_RANK[group.entry.status]) group.entry.status = status;
    if (isKept(project, status)) group.entry.repos.push({ kind: "project", project, status });
    else group.entry.quietRepos.push(project);
  });
  for (const group of groups.values()) {
    // Array.prototype.sort is stable, so equal ranks keep the user's own order.
    group.entry.repos.sort(byRank);
    placed.push(group);
  }

  // Busy rows lead whatever they are. The idle tail is split by kind: products first, then
  // the loose projects that are merely open, so the sidebar can rule a line between them.
  const idleKind = ({ entry }: { entry: SidebarEntry<P, G> }) =>
    entry.status === "idle" && entry.kind === "project" ? 1 : 0;
  placed.sort((a, b) => byRank(a.entry, b.entry) || idleKind(a) - idleKind(b) || a.at - b.at);
  return { entries: placed.map((x) => x.entry), quiet };
}

/**
 * Which products a window draws: one with a member among the projects it shows, or one
 * with no members ANYWHERE that was made in this profile. "Anywhere" matters: a product
 * whose members all live in another profile is not empty, it is elsewhere.
 */
export function productsToShow<G extends { id: string; profileId?: string | null }>(
  products: readonly G[],
  allProjects: readonly { productId?: string | null }[],
  visibleProjects: readonly { productId?: string | null }[],
  inProfile: (profileId: string | null | undefined) => boolean,
): G[] {
  const used = new Set(allProjects.map((p) => p.productId));
  const visible = new Set(visibleProjects.map((p) => p.productId));
  return products.filter((g) => visible.has(g.id) || (!used.has(g.id) && inProfile(g.profileId)));
}

/** Where the idle, open loose projects begin in `entries`, when a line belongs above them:
 *  there is at least one, and a product is drawn before it. Else -1. */
export function openReposStart(entries: readonly SidebarEntry<unknown, unknown>[]): number {
  const at = entries.findIndex((e) => e.kind === "project" && e.status === "idle");
  return at > 0 && entries.slice(0, at).some((e) => e.kind === "product") ? at : -1;
}

export const QUIET_OPEN_KEY = "conduit.sidebar.quietOpen";

/** Closed unless the stored value is exactly the flag this module writes. */
export function parseQuietOpen(raw: string | null): boolean {
  return raw === "1";
}

/**
 * Which of a project's sessions fold away as quiet: the project-level rule applied one
 * level down. A session stays in view while it has a status (needs you, done, working),
 * while its agent has started this run and not been stopped, or while it is the one the
 * user is looking at (`keepId`), so a row never vanishes into a fold under them. Everything
 * else (stopped, parked, never started) is quiet. Returns the ids, in the project's order.
 */
export function quietSessionIds(
  sessions: readonly ArrangeSession[],
  live: LiveStatuses,
  keepId: string | null,
): string[] {
  return sessions
    .filter(
      (s) =>
        s.id !== keepId &&
        sessionStatus(s, live) === "idle" &&
        (s.stopped || live[s.id] === undefined),
    )
    .map((s) => s.id);
}
