import {
  newId,
  slugifyHandle,
  uniqueHandle,
  type Connector,
  type ConnectorAuth,
  type ConnectorStatus,
  type ConnectorTool,
  type Project,
} from "@rooms/shared";
import { projectAccent } from "../conduit/projectColor";
import { transaction, type Db } from "./db";
import { allHandles, getProject, nextPosition, retire } from "./projects";

/**
 * Services you connected. Each one is a row in `projects` with kind
 * "connector", plus where it is reached and what it can do here. See the note
 * on `Project` in packages/shared for why they share a table with projects.
 */

interface ConnectorRow {
  project_id: string;
  catalog_id: string | null;
  url: string;
  auth: ConnectorAuth;
  summary: string;
  status: ConnectorStatus;
  problem: string | null;
  tools: string;
  connected_at: string;
}

function toConnector(row: ConnectorRow): Connector {
  return {
    projectId: row.project_id,
    catalogId: row.catalog_id,
    url: row.url,
    auth: row.auth,
    summary: row.summary,
    status: row.status,
    problem: row.problem,
    tools: JSON.parse(row.tools) as ConnectorTool[],
    connectedAt: row.connected_at,
  };
}

export function getConnector(db: Db, projectId: string): Connector | null {
  const row = db.prepare("SELECT * FROM connectors WHERE project_id = ?").get(projectId) as
    | ConnectorRow
    | undefined;
  return row ? toConnector(row) : null;
}

/** Every connector still in the workspace, oldest first. */
export function listConnectors(db: Db): Connector[] {
  const rows = db
    .prepare(
      `SELECT c.* FROM connectors c
         JOIN projects p ON p.id = c.project_id
        WHERE p.present = 1
        ORDER BY p.position`,
    )
    .all() as unknown as ConnectorRow[];
  return rows.map(toConnector);
}

export interface NewConnector {
  name: string;
  catalogId: string | null;
  url: string;
  auth: ConnectorAuth;
  summary: string;
}

/**
 * The names tools are grouped under inside a wake. A connector's handle is
 * used for that too, so it may not take the one Rooms uses for its own tools.
 */
const RESERVED_HANDLES = ["rooms"];

/** Adds a connector that has not connected yet. Its handle is slugged from its name: "monday.com" becomes "monday-com". */
export function addConnector(db: Db, connector: NewConnector): Project {
  const id = newId("connector");

  transaction(db, () => {
    const taken = new Set([...allHandles(db), ...RESERVED_HANDLES]);
    const handle = uniqueHandle(slugifyHandle(connector.name), taken);

    db.prepare(
      `INSERT INTO projects (id, kind, handle, display_name, repo_path, color, position, present)
       VALUES (?, 'connector', ?, ?, '', ?, ?, 1)`,
    ).run(id, handle, connector.name, projectAccent(id), nextPosition(db));

    db.prepare(
      `INSERT INTO connectors (project_id, catalog_id, url, auth, summary, status, connected_at)
       VALUES (?, ?, ?, ?, ?, 'needs_sign_in', ?)`,
    ).run(id, connector.catalogId, connector.url, connector.auth, connector.summary, new Date().toISOString());
  });

  return getProject(db, id)!;
}

/** Records how the last attempt to reach the service went. Tools are kept as they were unless new ones are given. */
export function saveConnectorState(
  db: Db,
  projectId: string,
  state: { status: ConnectorStatus; problem?: string | null; tools?: ConnectorTool[]; auth?: ConnectorAuth },
): void {
  db.prepare(
    `UPDATE connectors
        SET status = ?, problem = ?, tools = COALESCE(?, tools), auth = COALESCE(?, auth)
      WHERE project_id = ?`,
  ).run(
    state.status,
    state.problem ?? null,
    state.tools ? JSON.stringify(state.tools) : null,
    state.auth ?? null,
    projectId,
  );
}

/**
 * Disconnects a service. It leaves the sidebar and every room, and can no
 * longer be tagged. What it said stays where it was said. Returns false if
 * there was no such connector.
 */
export function removeConnector(db: Db, projectId: string): boolean {
  return transaction(db, () => retire(db, projectId, "connector"));
}
