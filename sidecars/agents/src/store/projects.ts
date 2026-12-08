import { newId, slugifyHandle, uniqueHandle, type Project, type ProjectSource } from "@rooms/shared";
import { projectAccent } from "../conduit/projectColor";
import type { ConduitProject } from "../conduit/readProjects";
import { transaction, type Db } from "./db";

export interface ProjectRow {
  id: string;
  kind: Project["kind"];
  handle: string;
  display_name: string;
  repo_path: string;
  product_id: string | null;
  color: string;
  source: ProjectSource;
}

export function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    kind: row.kind,
    handle: row.handle,
    displayName: row.display_name,
    // Only a project has a repo. The column is not nullable, so the others hold an empty string.
    repoPath: row.repo_path || null,
    productId: row.product_id,
    color: row.color,
    source: row.source,
  };
}

/**
 * Everyone you can talk to: Conduit's projects in Conduit's order, with the
 * products you made among them, then the projects you added here in the
 * order you added them, then the agents you hired and the services you
 * connected, oldest first.
 */
export function listProjects(db: Db): Project[] {
  const rows = db
    .prepare(
      `SELECT * FROM projects WHERE present = 1
        ORDER BY kind IN ('hired', 'connector'), kind = 'project' AND source = 'rooms', position`,
    )
    .all() as unknown as ProjectRow[];
  return rows.map(toProject);
}

export function getProject(db: Db, id: string): Project | null {
  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as
    | ProjectRow
    | undefined;
  return row ? toProject(row) : null;
}

/**
 * Brings the cached project list in line with Conduit's.
 *
 * A new project gets a handle slugged from its name. A known project keeps
 * its handle even if it was renamed in Conduit, because the handle is what
 * you have been typing. A project gone from Conduit is hidden, not deleted,
 * so its conversations and ledger survive it coming back.
 *
 * Only projects that still follow Conduit are touched. One you added here,
 * or one from Conduit that you renamed, recolored or removed here, is yours
 * and is left as you have it.
 */
export function syncProjects(db: Db, conduitProjects: readonly ConduitProject[]): void {
  transaction(db, () => {
    const known = db.prepare("SELECT id, handle, detached FROM projects").all() as unknown as Array<
      Pick<ProjectRow, "id" | "handle"> & { detached: number }
    >;
    const knownIds = new Set(known.map((row) => row.id));
    const yours = new Set(known.filter((row) => row.detached).map((row) => row.id));
    const takenHandles = new Set(known.map((row) => row.handle));

    const insert = db.prepare(
      `INSERT INTO projects (id, handle, display_name, repo_path, color, position, present)
       VALUES (?, ?, ?, ?, ?, ?, 1)`,
    );
    const update = db.prepare(
      `UPDATE projects
          SET display_name = ?, repo_path = ?, color = ?, position = ?, present = 1
        WHERE id = ?`,
    );

    // Everything you made, added or changed in Rooms is untouched by a sync.
    db.exec("UPDATE projects SET present = 0 WHERE kind = 'project' AND source = 'conduit' AND detached = 0");

    conduitProjects.forEach((project, position) => {
      if (yours.has(project.id)) return;

      if (knownIds.has(project.id)) {
        update.run(project.name, project.path, project.color, position, project.id);
        return;
      }

      const handle = uniqueHandle(slugifyHandle(project.name), takenHandles);
      takenHandles.add(handle);
      insert.run(project.id, handle, project.name, project.path, project.color, position);
    });
  });
}

// ---- Adding, changing and removing projects here ----

/**
 * Adds a folder as a project of Rooms' own. A folder that was a project
 * before and is gone from the list (you removed it, or Conduit dropped it)
 * comes back as the project it was, with its room and its lead's memory,
 * under a handle made afresh.
 */
export function addProject(db: Db, path: string, name: string): Project {
  return transaction(db, () => {
    const handle = uniqueHandle(slugifyHandle(name), allHandles(db));
    const removed = db
      .prepare("SELECT id FROM projects WHERE kind = 'project' AND present = 0 AND repo_path = ?")
      .get(path) as { id: string } | undefined;

    if (removed) {
      db.prepare(
        "UPDATE projects SET present = 1, detached = 1, handle = ?, display_name = ?, position = ? WHERE id = ?",
      ).run(
        handle,
        name,
        nextPosition(db),
        removed.id,
      );
      return getProject(db, removed.id)!;
    }

    const id = newId("project");
    db.prepare(
      `INSERT INTO projects (id, kind, handle, display_name, repo_path, color, position, present, source)
       VALUES (?, 'project', ?, ?, ?, ?, ?, 1, 'rooms')`,
    ).run(id, handle, name, path, projectAccent(id), nextPosition(db));

    return getProject(db, id)!;
  });
}

/** The project whose folder this is, among the ones listed now. */
export function projectAt(db: Db, path: string): Project | null {
  const row = db.prepare("SELECT * FROM projects WHERE kind = 'project' AND present = 1 AND repo_path = ?").get(path) as
    | ProjectRow
    | undefined;
  return row ? toProject(row) : null;
}

/**
 * Changes what a project is called, or its color. Its handle stays: it is
 * what you have been typing. A project mirrored from Conduit stops following
 * Conduit's name and color from here on, so the change is not undone by the
 * next sync. Conduit itself is not told.
 */
export function updateProject(db: Db, id: string, changes: { name?: string; color?: string }): void {
  db.prepare(
    `UPDATE projects
        SET display_name = COALESCE(?, display_name), color = COALESCE(?, color), detached = 1
      WHERE id = ? AND kind = 'project'`,
  ).run(changes.name ?? null, changes.color ?? null, id);
}

/**
 * Takes a project out of the workspace, the way `retire` does for the other
 * kinds: it leaves the sidebar, every room and any product, its handle is
 * given back, and what was said stays. Nothing on disk is touched, and one
 * mirrored from Conduit stays in Conduit.
 */
export function removeProject(db: Db, id: string): boolean {
  return transaction(db, () => {
    const removed = db
      .prepare(
        `UPDATE projects SET present = 0, detached = 1, handle = ?, product_id = NULL
          WHERE id = ? AND kind = 'project' AND present = 1`,
      )
      .run(retiredHandle(id), id);
    if (removed.changes === 0) return false;

    db.prepare("DELETE FROM room_members WHERE project_id = ?").run(id);
    return true;
  });
}

export function isHandleTaken(db: Db, handle: string): boolean {
  return db.prepare("SELECT 1 FROM projects WHERE handle = ?").get(handle) !== undefined;
}

export function allHandles(db: Db): Set<string> {
  const rows = db.prepare("SELECT handle FROM projects").all() as unknown as Array<{ handle: string }>;
  return new Set(rows.map((row) => row.handle));
}

/**
 * Takes a product, a hired agent or a connector out of the workspace. It leaves the
 * sidebar and every room, and can no longer be tagged. Its messages stay
 * where they were said, under its name. Its handle is given back, so the
 * name can be used again. Returns false if there was nothing of that kind to retire.
 */
export function retire(db: Db, id: string, kind: Exclude<Project["kind"], "project">): boolean {
  const retired = db
    .prepare("UPDATE projects SET present = 0, handle = ? WHERE id = ? AND kind = ? AND present = 1")
    .run(retiredHandle(id), id, kind);
  if (retired.changes === 0) return false;

  db.prepare("DELETE FROM room_members WHERE project_id = ?").run(id);
  return true;
}

/** A handle nobody will type: it only has to be unique and leave the real one free. */
function retiredHandle(id: string): string {
  return `gone-${id.slice(-20)}`;
}

/** The position a newly made product or agent takes: after everything there is. */
export function nextPosition(db: Db): number {
  const { next } = db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS next FROM projects").get() as {
    next: number;
  };
  return next;
}
