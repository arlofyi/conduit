import {
  docRoutes,
  type CreateDocRequest,
  type Doc,
  type DocRef,
  type DocResponse,
  type DocsResponse,
  type UpdateDocRequest,
} from "@rooms/shared";
import { useMemo } from "react";
import { useSWRConfig, type ScopedMutator } from "swr";
import { sendJson } from "./client";

/**
 * Everything the app asks the sidecar to change about docs.
 *
 * Moving, renaming and removing show on screen at once and are undone if the
 * sidecar refuses. Saving a doc's words does not guess: it waits for the
 * answer, because the answer is what says whether someone else wrote to the
 * doc in the meantime (see features/docs/useDocDraft.ts).
 */
export interface DocActions {
  create: (request: CreateDocRequest) => Promise<Doc>;
  /** Saves a change and returns the doc as the sidecar now has it. Rejects with a conflict when `baseVersion` is stale. */
  update: (docId: string, patch: UpdateDocRequest) => Promise<Doc>;
  /** Removes a doc and every doc under it. */
  remove: (docId: string) => Promise<void>;
  /** Makes an earlier version the current one. */
  restore: (docId: string, version: number) => Promise<Doc>;
}

export function useDocActions(): DocActions {
  const { mutate } = useSWRConfig();

  return useMemo<DocActions>(
    () => ({
      async create(request) {
        const { doc } = await sendJson<DocResponse>("POST", docRoutes.docs(), request);
        keep(mutate, doc);
        void mutate(docRoutes.docs());
        return doc;
      },

      async update(docId, patch) {
        const { body: _words, baseVersion: _base, ...shown } = patch;

        // What a list row shows (title, icon, where it sits) changes at once. The words are not in the list.
        const saved = await mutate<DocsResponse, Doc>(
          docRoutes.docs(),
          sendJson<DocResponse>("PATCH", docRoutes.doc(docId), patch).then(({ doc }) => doc),
          {
            optimisticData: (current) => ({
              docs: (current?.docs ?? []).map((ref) => (ref.id === docId ? ({ ...ref, ...shown } as DocRef) : ref)),
            }),
            populateCache: (doc, current) => ({
              docs: (current?.docs ?? []).map((ref) => (ref.id === doc.id ? { ...ref, ...refOf(doc) } : ref)),
            }),
            rollbackOnError: true,
            revalidate: false,
          },
        );

        keep(mutate, saved!);
        return saved!;
      },

      async remove(docId) {
        await mutate<DocsResponse>(
          docRoutes.docs(),
          async (current) => {
            await sendJson<void>("DELETE", docRoutes.doc(docId));
            return current && { docs: without(current.docs, docId) };
          },
          {
            optimisticData: (current) => ({ docs: without(current?.docs ?? [], docId) }),
            rollbackOnError: true,
            revalidate: false,
          },
        );
      },

      async restore(docId, version) {
        const { doc } = await sendJson<DocResponse>("POST", docRoutes.docRestore(docId, version));
        keep(mutate, doc);
        void mutate(docRoutes.docs());
        void mutate(docRoutes.docVersions(docId));
        return doc;
      },
    }),
    [mutate],
  );
}

/** Puts a doc the sidecar just answered with into the cache its page reads, so the page does not ask again. */
function keep(mutate: ScopedMutator, doc: Doc): void {
  void mutate<DocResponse>(docRoutes.doc(doc.id), { doc }, { revalidate: false });
}

/** The parts of a saved doc that a list row carries. Its excerpt and word count come with the next read of the list. */
function refOf({ body: _body, ...rest }: Doc): Omit<Doc, "body"> {
  return rest;
}

/** A doc and everything under it, which the sidecar removes with it. */
function without(docs: DocRef[], docId: string): DocRef[] {
  const gone = new Set([docId]);

  // Parents can come after their children in the list, so keep sweeping until a pass finds nothing new.
  for (let found = true; found; ) {
    found = false;
    for (const doc of docs) {
      if (doc.parentId && gone.has(doc.parentId) && !gone.has(doc.id)) {
        gone.add(doc.id);
        found = true;
      }
    }
  }
  return docs.filter((doc) => !gone.has(doc.id));
}
