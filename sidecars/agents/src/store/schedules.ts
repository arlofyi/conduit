import { newId, type Cadence, type RunOutcome, type Schedule, type ScheduleDraft } from "@rooms/shared";
import type { Db } from "./db";

interface ScheduleRow {
  id: string;
  agent_id: string;
  title: string;
  prompt: string;
  cadence: string;
  enabled: number;
  next_run_at: string | null;
  last_run_at: string | null;
  last_outcome: RunOutcome | null;
  created_at: string;
}

function toSchedule(row: ScheduleRow): Schedule {
  return {
    id: row.id,
    agentId: row.agent_id,
    title: row.title,
    prompt: row.prompt,
    cadence: JSON.parse(row.cadence) as Cadence,
    enabled: row.enabled === 1,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastOutcome: row.last_outcome,
    createdAt: row.created_at,
  };
}

/** Every schedule of an agent that is still here, oldest first. With no agent named, everyone's. */
export function listSchedules(db: Db, agentId?: string): Schedule[] {
  const rows = db
    .prepare(
      `SELECT schedules.* FROM schedules
         JOIN projects ON projects.id = schedules.agent_id AND projects.present = 1
        WHERE ? IS NULL OR schedules.agent_id = ?
        ORDER BY schedules.created_at`,
    )
    .all(agentId ?? null, agentId ?? null) as unknown as ScheduleRow[];
  return rows.map(toSchedule);
}

export function getSchedule(db: Db, id: string): Schedule | null {
  const row = db.prepare("SELECT * FROM schedules WHERE id = ?").get(id) as ScheduleRow | undefined;
  return row ? toSchedule(row) : null;
}

/** The schedules whose time has come, the longest overdue first. */
export function dueSchedules(db: Db, now: string): Schedule[] {
  return listSchedules(db)
    .filter((schedule) => schedule.enabled && schedule.nextRunAt !== null && schedule.nextRunAt <= now)
    .sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!));
}

export function insertSchedule(db: Db, agentId: string, draft: ScheduleDraft, nextRunAt: string): Schedule {
  const id = newId("schedule");
  db.prepare(
    `INSERT INTO schedules (id, agent_id, title, prompt, cadence, enabled, next_run_at, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
  ).run(id, agentId, draft.title, draft.prompt, JSON.stringify(draft.cadence), nextRunAt, new Date().toISOString());
  return getSchedule(db, id)!;
}

export interface ScheduleChanges {
  title?: string;
  prompt?: string;
  cadence?: Cadence;
  enabled?: boolean;
  /** Null for a paused schedule. Left out, its next time stays as it is. */
  nextRunAt?: string | null;
}

export function updateSchedule(db: Db, id: string, changes: ScheduleChanges): void {
  const current = getSchedule(db, id);
  if (!current) return;

  const next = { ...current, ...changes };
  db.prepare("UPDATE schedules SET title = ?, prompt = ?, cadence = ?, enabled = ?, next_run_at = ? WHERE id = ?").run(
    next.title,
    next.prompt,
    JSON.stringify(next.cadence),
    next.enabled ? 1 : 0,
    next.nextRunAt,
    id,
  );
}

/** Notes that a run began and when the next is due, in one step, so a crash mid-run cannot make it fire twice. */
export function markRunStarted(db: Db, id: string, startedAt: string, nextRunAt: string | null): void {
  db.prepare("UPDATE schedules SET last_run_at = ?, last_outcome = NULL, next_run_at = ? WHERE id = ?").run(startedAt, nextRunAt, id);
}

export function markRunEnded(db: Db, id: string, outcome: RunOutcome): void {
  db.prepare("UPDATE schedules SET last_outcome = ? WHERE id = ?").run(outcome, id);
}

export function deleteSchedule(db: Db, id: string): void {
  db.prepare("DELETE FROM schedules WHERE id = ?").run(id);
}
