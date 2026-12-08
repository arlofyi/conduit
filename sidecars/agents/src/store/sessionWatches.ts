import { newId } from "@rooms/shared";
import type { Db } from "./db";

/**
 * Sessions a lead gave work to, each watched until it stops, so the lead can
 * tell you how it went in the conversation the work was asked for in.
 *
 * A watch is armed when the work is sent and spent when the report is made.
 * Sending the same session more work arms a new one.
 */
export interface SessionWatch {
  id: string;
  /** Where the work was asked for, and so where the report goes. */
  conversationId: string;
  /** Who gave the work, and so who reports. */
  speakerId: string;
  /** The project the session runs in. */
  projectId: string;
  /** Conduit gives back no id when a session is started, so a new one is found by its name. */
  sessionName: string;
  /** True once the session has been seen working. Before that, "not working" means it has not begun. */
  seenWorking: boolean;
}

interface WatchRow {
  id: string;
  conversation_id: string;
  speaker_id: string;
  project_id: string;
  session_name: string;
  seen_working: number;
}

const toWatch = (row: WatchRow): SessionWatch => ({
  id: row.id,
  conversationId: row.conversation_id,
  speakerId: row.speaker_id,
  projectId: row.project_id,
  sessionName: row.session_name,
  seenWorking: row.seen_working === 1,
});

export type NewWatch = Omit<SessionWatch, "id" | "seenWorking">;

/** Starts watching a session. One watch per session and conversation: more work replaces the one before. */
export function armWatch(db: Db, watch: NewWatch): void {
  db.prepare(
    "DELETE FROM session_watches WHERE conversation_id = ? AND project_id = ? AND session_name = ? AND reported_at IS NULL",
  ).run(watch.conversationId, watch.projectId, watch.sessionName);

  db.prepare(
    `INSERT INTO session_watches (id, conversation_id, speaker_id, project_id, session_name, armed_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(newId("handoff"), watch.conversationId, watch.speakerId, watch.projectId, watch.sessionName, new Date().toISOString());
}

/** The watches still waiting for their session to stop. */
export function listOpenWatches(db: Db): SessionWatch[] {
  const rows = db
    .prepare("SELECT * FROM session_watches WHERE reported_at IS NULL ORDER BY id")
    .all() as unknown as WatchRow[];
  return rows.map(toWatch);
}

export function markSeenWorking(db: Db, id: string): void {
  db.prepare("UPDATE session_watches SET seen_working = 1 WHERE id = ?").run(id);
}

/** Spends a watch. Returns false if another pass got there first, so one stop is reported once. */
export function markReported(db: Db, id: string): boolean {
  const spent = db
    .prepare("UPDATE session_watches SET reported_at = ? WHERE id = ? AND reported_at IS NULL")
    .run(new Date().toISOString(), id);
  return spent.changes > 0;
}

/** Gives up on watches armed before this time: a session that never started, or was closed unseen. */
export function dropWatchesOlderThan(db: Db, isoTime: string): void {
  db.prepare("DELETE FROM session_watches WHERE reported_at IS NULL AND armed_at < ?").run(isoTime);
}
