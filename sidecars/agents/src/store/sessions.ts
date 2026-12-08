import type { Db } from "./db";

/**
 * The sessions Rooms hosts itself. Each is an agent working in a terminal,
 * kept alive by tmux, in a project's repo or in a worktree of it.
 *
 * The row is the record of the session. The terminal is the session: when
 * the terminal is gone the row stays, marked stopped, and can be resumed
 * into a new terminal with its conversation intact.
 */
export interface HostedSession {
  id: string;
  projectId: string;
  name: string;
  /** Which agent runs in it: "claude", "codex". See sessions/agents.ts. */
  agent: string;
  /**
   * The agent's own id for the conversation, which names its transcript. It
   * moves when the conversation is cleared, so it is kept current from the
   * agent's hooks.
   */
  conversationId: string;
  /** The folder the agent works in: the repo, or a worktree of it. */
  cwd: string;
  /** Set when the session works on a branch of its own. */
  branch: string | null;
  /** What the agent last said it was doing: "running", "needsInput", "done" or "idle". */
  agentState: string;
  /** True when it has no terminal. */
  stopped: boolean;
  /** True when you pinned it: it is never stopped for being idle. */
  keepRunning: boolean;
  /** When its state last changed. Null for a session that has never reported. */
  stateChangedAt: string | null;
  /** Which Claude account it signs in with, by its id in Settings. Null is the machine's own login. */
  accountId: string | null;
  /** Who started it: you, or an agent by its participant id. */
  startedBy: string;
  createdAt: string;
}

interface SessionRow {
  id: string;
  project_id: string;
  name: string;
  agent: string;
  conversation_id: string;
  cwd: string;
  branch: string | null;
  agent_state: string;
  stopped: number;
  keep_running: number;
  state_changed_at: string | null;
  account_id: string | null;
  started_by: string;
  created_at: string;
}

const toSession = (row: SessionRow): HostedSession => ({
  id: row.id,
  projectId: row.project_id,
  name: row.name,
  agent: row.agent,
  conversationId: row.conversation_id,
  cwd: row.cwd,
  branch: row.branch,
  agentState: row.agent_state,
  stopped: row.stopped === 1,
  keepRunning: row.keep_running === 1,
  stateChangedAt: row.state_changed_at,
  accountId: row.account_id,
  startedBy: row.started_by,
  createdAt: row.created_at,
});

export type NewHostedSession = Omit<
  HostedSession,
  "agentState" | "stopped" | "keepRunning" | "stateChangedAt" | "createdAt"
>;

export function addSession(db: Db, session: NewHostedSession): HostedSession {
  db.prepare(
    `INSERT INTO sessions (id, project_id, name, agent, conversation_id, cwd, branch, account_id, started_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    session.id,
    session.projectId,
    session.name,
    session.agent,
    session.conversationId,
    session.cwd,
    session.branch,
    session.accountId,
    session.startedBy,
    new Date().toISOString(),
  );

  return getSession(db, session.id)!;
}

export function getSession(db: Db, id: string): HostedSession | null {
  const row = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined;
  return row ? toSession(row) : null;
}

/** Every session, oldest first, which is the order they are listed in. */
export function listSessions(db: Db): HostedSession[] {
  const rows = db.prepare("SELECT * FROM sessions ORDER BY id").all() as unknown as SessionRow[];
  return rows.map(toSession);
}

/** Returns false when nothing changed, so a caller can tell news from a repeat. */
export function setAgentState(db: Db, id: string, agentState: string): boolean {
  const changed = db
    .prepare("UPDATE sessions SET agent_state = ?, state_changed_at = ? WHERE id = ? AND agent_state <> ?")
    .run(agentState, new Date().toISOString(), id, agentState);
  return changed.changes > 0;
}

export function setConversation(db: Db, id: string, conversationId: string): void {
  db.prepare("UPDATE sessions SET conversation_id = ? WHERE id = ?").run(conversationId, id);
}

/** Returns false when it was already so. A session that stops has nothing left to wait on, so its state goes idle. */
export function setStopped(db: Db, id: string, stopped: boolean): boolean {
  const changed = db
    .prepare("UPDATE sessions SET stopped = ?, agent_state = 'idle' WHERE id = ? AND stopped <> ?")
    .run(stopped ? 1 : 0, id, stopped ? 1 : 0);
  return changed.changes > 0;
}

export function setKeepRunning(db: Db, id: string, keepRunning: boolean): void {
  db.prepare("UPDATE sessions SET keep_running = ? WHERE id = ?").run(keepRunning ? 1 : 0, id);
}

export function renameSession(db: Db, id: string, name: string): void {
  db.prepare("UPDATE sessions SET name = ? WHERE id = ?").run(name, id);
}

export function removeSession(db: Db, id: string): void {
  db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
}
