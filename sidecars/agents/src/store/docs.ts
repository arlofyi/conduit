import { newId, type Doc, type DocRef, type DocVersion, type DocVersionRef, type TaskActor } from "@rooms/shared";
import { excerptOf, plainText, wordCount } from "../docs/plainText";
import { transaction, type Db } from "./db";

/**
 * Docs, every kept save of each, and the tasks they are about
 * (packages/shared/src/docs.ts).
 *
 * This file stores what it is given. Whether a title is too long or a parent
 * exists is decided one level up, in docs/docs.ts.
 */

interface DocRow {
  id: string;
  title: string;
  body: string;
  icon: string | null;
  project_id: string | null;
  parent_id: string | null;
  rank: number;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
  task_ids: string;
}

const TASK_IDS = "(SELECT json_group_array(t.task_id) FROM doc_tasks t WHERE t.doc_id = d.id) AS task_ids";

const SELECT_DOCS = `SELECT d.*, ${TASK_IDS} FROM docs d`;

// Every column but the words, with the summary kept beside them in their place.
const SELECT_DOC_REFS = `
  SELECT d.id, d.title, d.icon, d.project_id, d.parent_id, d.rank, d.version, d.created_by, d.updated_by,
         d.created_at, d.updated_at, d.excerpt, d.words, ${TASK_IDS}
  FROM docs d`;

function toDoc(row: DocRow): Doc {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    icon: row.icon,
    projectId: row.project_id,
    parentId: row.parent_id,
    rank: row.rank,
    taskIds: JSON.parse(row.task_ids) as string[],
    version: row.version,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** A doc without its words, with the first of them as an excerpt. */
export function toDocRef({ body, ...doc }: Doc, excerpt?: string): DocRef {
  const summary = summaryOf(body);
  return { ...doc, ...summary, excerpt: excerpt ?? summary.excerpt };
}

/** What a list shows of a doc's words. Worked out when the words change, and stored. */
function summaryOf(body: string): Pick<DocRef, "excerpt" | "words"> {
  const text = plainText(body);
  return { excerpt: excerptOf(text), words: wordCount(text) };
}

/**
 * Every doc without its words, for the tree and for lists. No body is read:
 * the excerpt and the word count were stored when each doc was last saved.
 */
export function listDocRefs(db: Db): DocRef[] {
  summariseOldDocs(db);

  const rows = db.prepare(`${SELECT_DOC_REFS} ORDER BY d.rank, d.id`).all() as unknown as Array<
    Omit<DocRow, "body"> & { excerpt: string; words: number }
  >;

  return rows.map(({ excerpt, words, ...row }) => {
    const { body: _none, ...doc } = toDoc({ ...row, body: "" });
    return { ...doc, excerpt, words };
  });
}

/** Docs saved before summaries were stored have none. They get one the first time anything lists them. */
function summariseOldDocs(db: Db): void {
  const old = db.prepare("SELECT id, body FROM docs WHERE words IS NULL").all() as unknown as Array<{ id: string; body: string }>;
  if (old.length === 0) return;

  const save = db.prepare("UPDATE docs SET excerpt = ?, words = ? WHERE id = ?");
  transaction(db, () => {
    for (const { id, body } of old) {
      const { excerpt, words } = summaryOf(body);
      save.run(excerpt, words, id);
    }
  });
}

/**
 * The docs that could hold some words: each word is somewhere in the title or the body, whatever
 * its case. The database does this looking, so only likely docs are read. Whether the words stand
 * together in the text as a person reads it is for the caller to check, on far fewer docs.
 */
export function findDocs(db: Db, words: readonly string[]): Doc[] {
  if (words.length === 0) return [];

  const holdsWord = "(instr(lower(d.title), lower(?)) > 0 OR instr(lower(d.body), lower(?)) > 0)";
  const rows = db
    .prepare(`${SELECT_DOCS} WHERE ${words.map(() => holdsWord).join(" AND ")} ORDER BY d.rank, d.id`)
    .all(...words.flatMap((word) => [word, word])) as unknown as DocRow[];
  return rows.map(toDoc);
}

export function getDoc(db: Db, id: string): Doc | null {
  const row = db.prepare(`${SELECT_DOCS} WHERE d.id = ?`).get(id) as DocRow | undefined;
  return row ? toDoc(row) : null;
}

export function listDocs(db: Db): Doc[] {
  const rows = db.prepare(`${SELECT_DOCS} ORDER BY d.rank, d.id`).all() as unknown as DocRow[];
  return rows.map(toDoc);
}

export interface NewDoc {
  title: string;
  body: string;
  icon: string | null;
  projectId: string | null;
  parentId: string | null;
  taskIds: string[];
}

/** Makes a doc at the bottom of the docs beside it. Its first save is its first version. */
export function insertDoc(db: Db, doc: NewDoc, actor: TaskActor): Doc {
  const id = newId("doc");
  const now = new Date().toISOString();
  const { excerpt, words } = summaryOf(doc.body);

  transaction(db, () => {
    db.prepare(
      `INSERT INTO docs (id, title, body, icon, project_id, parent_id, rank, created_by, updated_by, created_at, updated_at, excerpt, words)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, doc.title, doc.body, doc.icon, doc.projectId, doc.parentId, bottomRank(db, doc.parentId), actor, actor, now, now, excerpt, words);

    keepVersion(db, id, 1, doc.title, doc.body, actor, now);
    setTasks(db, id, doc.taskIds);
  });

  return getDoc(db, id)!;
}

function bottomRank(db: Db, parentId: string | null): number {
  const { next } = db
    .prepare("SELECT COALESCE(MAX(rank), 0) + 1 AS next FROM docs WHERE parent_id IS ?")
    .get(parentId) as { next: number };
  return next;
}

export type DocChanges = Partial<NewDoc> & { rank?: number };

/**
 * A person typing saves every second or two. Kept one by one, those saves
 * would bury the history. So saves by the same hand this close together are
 * one version, which the latest of them replaces.
 */
const SAME_SITTING_MS = 5 * 60_000;

/**
 * Changes a doc. A change to its title or its words is a save, and is kept:
 * as a new version, or folded into the last one when the same actor made
 * that one moments ago. Pass `fold: false` for a save that must stand alone,
 * such as restoring an old version.
 */
export function updateDoc(db: Db, id: string, changes: DocChanges, actor: TaskActor, { fold = true } = {}): Doc {
  const doc = getDoc(db, id)!;
  const next = { ...doc, ...withoutUndefined(changes) };
  const now = new Date().toISOString();
  const saved = next.title !== doc.title || next.body !== doc.body;
  const summary = summaryOf(next.body);

  transaction(db, () => {
    const version = saved ? versionFor(db, doc, actor, now, fold) : doc.version;

    db.prepare(
      `UPDATE docs
          SET title = ?, body = ?, icon = ?, project_id = ?, parent_id = ?, rank = ?, version = ?,
              updated_by = ?, updated_at = ?, excerpt = ?, words = ?
        WHERE id = ?`,
    ).run(
      next.title,
      next.body,
      next.icon,
      next.projectId,
      next.parentId,
      // Moved under another doc without a place being named, it goes to the bottom there.
      changes.rank ?? (next.parentId !== doc.parentId ? bottomRank(db, next.parentId) : doc.rank),
      version,
      saved ? actor : doc.updatedBy,
      saved ? now : doc.updatedAt,
      summary.excerpt,
      summary.words,
      id,
    );

    if (saved) keepVersion(db, id, version, next.title, next.body, actor, now);
    if (changes.taskIds) setTasks(db, id, changes.taskIds);
  });

  return getDoc(db, id)!;
}

/** The number this save is kept under: the last version's when it folds into it, the next one otherwise. */
function versionFor(db: Db, doc: Doc, actor: TaskActor, now: string, fold: boolean): number {
  const last = db
    .prepare("SELECT saved_by, saved_at FROM doc_versions WHERE doc_id = ? AND version = ?")
    .get(doc.id, doc.version) as { saved_by: string; saved_at: string } | undefined;

  const sameSitting =
    fold && last?.saved_by === actor && Date.parse(now) - Date.parse(last.saved_at) < SAME_SITTING_MS;
  return sameSitting ? doc.version : doc.version + 1;
}

function keepVersion(db: Db, docId: string, version: number, title: string, body: string, actor: TaskActor, at: string): void {
  db.prepare(
    `INSERT INTO doc_versions (doc_id, version, title, body, saved_by, saved_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (doc_id, version) DO UPDATE SET title = excluded.title, body = excluded.body, saved_at = excluded.saved_at`,
  ).run(docId, version, title, body, actor, at);
}

function setTasks(db: Db, docId: string, taskIds: readonly string[]): void {
  db.prepare("DELETE FROM doc_tasks WHERE doc_id = ?").run(docId);

  const link = db.prepare("INSERT OR IGNORE INTO doc_tasks (doc_id, task_id) VALUES (?, ?)");
  for (const taskId of taskIds) link.run(docId, taskId);
}

/** The ids of every doc under a doc, however deep. */
export function docsUnder(db: Db, id: string): string[] {
  const rows = db
    .prepare(
      `WITH RECURSIVE under(id) AS (
         SELECT id FROM docs WHERE parent_id = ?
         UNION ALL
         SELECT d.id FROM docs d JOIN under u ON d.parent_id = u.id
       )
       SELECT id FROM under`,
    )
    .all(id) as unknown as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

/** Deletes a doc with everything under it, and their history and links. Returns how many docs went. */
export function deleteDoc(db: Db, id: string): number {
  const gone = docsUnder(db, id).length + 1;
  // The docs under it, every version and every link go with it: the tables say ON DELETE CASCADE.
  db.prepare("DELETE FROM docs WHERE id = ?").run(id);
  return gone;
}

interface VersionRow {
  doc_id: string;
  version: number;
  title: string;
  body: string;
  saved_by: string;
  saved_at: string;
}

const toVersion = (row: VersionRow): DocVersion => ({
  docId: row.doc_id,
  version: row.version,
  title: row.title,
  body: row.body,
  savedBy: row.saved_by,
  savedAt: row.saved_at,
});

/** Newest first, without their words. */
export function listDocVersions(db: Db, docId: string): DocVersionRef[] {
  const rows = db
    .prepare("SELECT * FROM doc_versions WHERE doc_id = ? ORDER BY version DESC")
    .all(docId) as unknown as VersionRow[];

  return rows.map(toVersion).map(({ body, ...version }) => ({ ...version, words: wordCount(plainText(body)) }));
}

export function getDocVersion(db: Db, docId: string, version: number): DocVersion | null {
  const row = db.prepare("SELECT * FROM doc_versions WHERE doc_id = ? AND version = ?").get(docId, version) as
    | VersionRow
    | undefined;
  return row ? toVersion(row) : null;
}

function withoutUndefined<T extends object>(changes: T): Partial<T> {
  return Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined)) as Partial<T>;
}
