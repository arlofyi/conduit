import {
  DOC_BODY_MAX_LENGTH,
  DOC_TITLE_MAX_LENGTH,
  UNTITLED,
  YOU,
  type CreateDocRequest,
  type Doc,
  type DocRef,
  type DocVersion,
  type DocVersionRef,
  type TaskActor,
  type UpdateDocRequest,
} from "@rooms/shared";
import type { ConversationBus } from "../chat/conversationBus";
import type { Db } from "../store/db";
import {
  deleteDoc,
  docsUnder,
  getDoc,
  getDocVersion,
  insertDoc,
  findDocs,
  listDocRefs,
  listDocVersions,
  toDocRef,
  updateDoc,
} from "../store/docs";
import { getProject } from "../store/projects";
import { getTask } from "../store/tasks";
import { excerptAround, plainText } from "./plainText";

/**
 * Docs: the pages you and your agents write and keep. Everything that reads
 * or changes a doc goes through here, whether it came from the app or from
 * an agent's tool, so the rules are the same for both.
 */
export interface Docs {
  /** Every doc, without its words. */
  list(): DocRef[];
  get(docId: string): Doc;
  create(input: CreateDocRequest, actor: TaskActor): Doc;
  /** Changes a doc. Refused as a conflict when `baseVersion` is given and someone has saved since. */
  update(docId: string, changes: UpdateDocRequest, actor: TaskActor): Doc;
  /** Deletes a doc and every doc under it. Returns how many went. */
  remove(docId: string): number;
  versions(docId: string): DocVersionRef[];
  version(docId: string, version: number): DocVersion;
  /** Makes an earlier version the current one, as a new version of its own. */
  restore(docId: string, version: number, actor: TaskActor): Doc;
  /** Docs that hold some words, those with them in the title first. */
  search(query: string): DocRef[];
}

/** Thrown for a request that cannot be done as asked. The message is fit for the screen and for an agent. */
export class DocsRefused extends Error {
  constructor(
    readonly why: "invalid" | "missing" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "DocsRefused";
  }
}

interface Deps {
  db: Db;
  bus: ConversationBus;
}

const invalid = (message: string) => new DocsRefused("invalid", message);
const missing = (what: string) => new DocsRefused("missing", `${what} was not found.`);

/** The most docs one search answers with. */
const SEARCH_RESULTS = 30;

export function createDocs({ db, bus }: Deps): Docs {
  const changed = () => bus.signal("docs.changed");

  function requireDoc(docId: string): Doc {
    const doc = getDoc(db, docId);
    if (!doc) throw missing("That doc");
    return doc;
  }

  function titleOf(title: string | undefined): string {
    const trimmed = (title ?? "").trim() || UNTITLED;
    if (trimmed.length > DOC_TITLE_MAX_LENGTH) throw invalid(`A title is at most ${DOC_TITLE_MAX_LENGTH} characters.`);
    return trimmed;
  }

  function bodyOf(body: string): string {
    if (body.length > DOC_BODY_MAX_LENGTH) {
      throw invalid(`A doc holds at most ${DOC_BODY_MAX_LENGTH.toLocaleString("en")} characters. Split this one into several.`);
    }
    return body;
  }

  /** One character at most, so it sits beside the title as a mark and not as a word. */
  function iconOf(icon: string | null): string | null {
    const trimmed = icon?.trim() ?? "";
    if ([...trimmed].length > 2) throw invalid("An icon is one character.");
    return trimmed || null;
  }

  function projectOf(projectId: string | null): string | null {
    if (projectId === null) return null;

    const project = getProject(db, projectId);
    if (!project || (project.kind !== "project" && project.kind !== "product")) {
      throw invalid("A doc is about a project or a product, or about none.");
    }
    return project.id;
  }

  /** Where a doc may sit. `moving` is the doc being moved, which cannot go under itself or anything under it. */
  function parentOf(parentId: string | null, moving?: Doc): string | null {
    if (parentId === null) return null;

    if (!getDoc(db, parentId)) throw invalid("The doc to put it under does not exist.");
    if (moving && (parentId === moving.id || docsUnder(db, moving.id).includes(parentId))) {
      throw invalid("A doc cannot be moved under itself, or under a doc that sits under it.");
    }
    return parentId;
  }

  function tasksOf(taskIds: readonly string[]): string[] {
    const unknown = taskIds.find((taskId) => !getTask(db, taskId));
    if (unknown) throw invalid("One of the tasks this doc is tied to does not exist.");
    return [...new Set(taskIds)];
  }

  /** Who a doc's last save was by, in words for whoever is told their own save lost out. */
  function sayWho(actor: TaskActor): string {
    if (actor === YOU) return "you, in another window";
    return getProject(db, actor)?.displayName ?? "an agent";
  }

  return {
    list: () => listDocRefs(db),
    get: requireDoc,

    create(input, actor) {
      const doc = insertDoc(
        db,
        {
          title: titleOf(input.title),
          body: bodyOf(input.body ?? ""),
          icon: iconOf(input.icon ?? null),
          projectId: projectOf(input.projectId ?? null),
          parentId: parentOf(input.parentId ?? null),
          taskIds: tasksOf(input.taskIds ?? []),
        },
        actor,
      );

      changed();
      return doc;
    },

    update(docId, { baseVersion, ...changes }, actor) {
      const doc = requireDoc(docId);

      if (baseVersion !== undefined && baseVersion < doc.version) {
        throw new DocsRefused(
          "conflict",
          `This doc was changed by ${sayWho(doc.updatedBy)} while you were editing it. Your change was not saved, so nothing of theirs was written over.`,
        );
      }

      const updated = updateDoc(
        db,
        doc.id,
        {
          title: changes.title === undefined ? undefined : titleOf(changes.title),
          body: changes.body === undefined ? undefined : bodyOf(changes.body),
          icon: changes.icon === undefined ? undefined : iconOf(changes.icon),
          projectId: changes.projectId === undefined ? undefined : projectOf(changes.projectId),
          parentId: changes.parentId === undefined ? undefined : parentOf(changes.parentId, doc),
          taskIds: changes.taskIds === undefined ? undefined : tasksOf(changes.taskIds),
          rank: changes.rank,
        },
        actor,
      );

      changed();
      return updated;
    },

    remove(docId) {
      const gone = deleteDoc(db, requireDoc(docId).id);
      changed();
      return gone;
    },

    versions: (docId) => listDocVersions(db, requireDoc(docId).id),

    version(docId, version) {
      const kept = getDocVersion(db, requireDoc(docId).id, version);
      if (!kept) throw missing("That version");
      return kept;
    },

    restore(docId, version, actor) {
      const doc = requireDoc(docId);
      const kept = getDocVersion(db, doc.id, version);
      if (!kept) throw missing("That version");

      // Kept as a version of its own, never folded into the last save, so what it replaced can be had back too.
      const restored = updateDoc(db, doc.id, { title: kept.title, body: kept.body }, actor, { fold: false });
      changed();
      return restored;
    },

    search(query) {
      const words = query.trim();
      if (!words) return [];

      const inTitle: DocRef[] = [];
      const inBody: DocRef[] = [];

      for (const doc of findDocs(db, words.split(/\s+/))) {
        const around = excerptAround(plainText(doc.body), words);
        if (doc.title.toLowerCase().includes(words.toLowerCase())) inTitle.push(toDocRef(doc, around ?? undefined));
        else if (around) inBody.push(toDocRef(doc, around));
      }

      return [...inTitle, ...inBody].slice(0, SEARCH_RESULTS);
    },
  };
}
