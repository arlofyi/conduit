/**
 * Docs: pages you and your agents write and keep. A spec, a plan, meeting
 * notes, a runbook. A doc is Markdown, so an agent reads and writes it as
 * plain text and you edit it as a formatted page.
 *
 * Docs sit in a tree: a doc can hold docs. Each can belong to a project, and
 * can be tied to the tasks it is about. Every save is kept, so a bad edit,
 * yours or an agent's, can be undone.
 */

import { API_PREFIX } from "./api";
import type { TaskActor } from "./work";

export interface Doc {
  id: string;
  title: string;
  /** Markdown. */
  body: string;
  /** One character shown beside the title, chosen by whoever made it. Null shows the plain page mark. */
  icon: string | null;
  /** The project or product it is about. Null for one that belongs to none. */
  projectId: string | null;
  /** The doc it sits under. Null at the top. */
  parentId: string | null;
  /** Where it sits among the docs beside it. Smaller is higher. */
  rank: number;
  /** The tasks it is about. */
  taskIds: string[];
  /** Counts up with every saved change, from 1. */
  version: number;
  createdBy: TaskActor;
  updatedBy: TaskActor;
  createdAt: string;
  updatedAt: string;
}

/** A doc without its words, for the tree and for lists. */
export type DocRef = Omit<Doc, "body"> & {
  /** The first words of the body as plain text, for a list or a search result. */
  excerpt: string;
  /** How many words it holds. */
  words: number;
};

/** One kept save of a doc. */
export interface DocVersion {
  docId: string;
  version: number;
  title: string;
  body: string;
  savedBy: TaskActor;
  savedAt: string;
}

/** A version without its words, for the history list. */
export type DocVersionRef = Omit<DocVersion, "body"> & { words: number };

export const DOC_TITLE_MAX_LENGTH = 160;
/** Room for a long spec, and no more. */
export const DOC_BODY_MAX_LENGTH = 400_000;
export const UNTITLED = "Untitled";

// ---- Routes ----

export const docRoutes = {
  docs: () => `${API_PREFIX}/docs`,
  doc: (docId: string) => `${API_PREFIX}/docs/${docId}`,
  docVersions: (docId: string) => `${API_PREFIX}/docs/${docId}/versions`,
  docVersion: (docId: string, version: number) => `${API_PREFIX}/docs/${docId}/versions/${version}`,
  /** Makes an earlier version the current one. That is itself a new version, so nothing is lost. */
  docRestore: (docId: string, version: number) => `${API_PREFIX}/docs/${docId}/versions/${version}/restore`,
  /** Docs whose title or body holds some words. */
  docSearch: (query: string) => `${API_PREFIX}/docs/search?q=${encodeURIComponent(query)}`,
} as const;

export interface DocsResponse {
  /** Every doc, without bodies, in no particular order. The app builds the tree. */
  docs: DocRef[];
}

export interface DocResponse {
  doc: Doc;
}

export interface CreateDocRequest {
  title?: string;
  body?: string;
  icon?: string | null;
  projectId?: string | null;
  parentId?: string | null;
  taskIds?: string[];
}

/**
 * Send only what changes. `taskIds` replaces the whole list.
 *
 * `baseVersion` is the version the change was made on top of. When the doc
 * has moved on since (an agent wrote to it while you were typing), the save
 * is refused with a conflict instead of writing over the newer words.
 */
export type UpdateDocRequest = Partial<CreateDocRequest> & {
  rank?: number;
  baseVersion?: number;
};

export interface DocVersionsResponse {
  /** Newest first. */
  versions: DocVersionRef[];
}

export interface DocVersionResponse {
  version: DocVersion;
}

export interface DocSearchResponse {
  /** Best match first. `excerpt` is the stretch of text around the match. */
  docs: DocRef[];
}
