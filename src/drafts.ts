// src/drafts.ts -- unsent text that must outlive the component showing it. Pure and
// store-free, so vitest runs it in a node env.
//
// Only the page in front is mounted, so an overlay inside a terminal unmounts when the
// person goes to another page. Two of them hold work the person typed and has not sent:
// the edited proposal in a pending IDE diff review (`diffDrafts`, keyed by `diffKey`:
// session + diff id, because diff ids restart at d0 per connection) and the rich session
// view's composer (`chatDrafts`, keyed by session id). Each saves here when it unmounts and
// reads back when it mounts again.
//
// The owner of the key's lifetime prunes (the store, whenever the pending-diff queue or the
// project list changes). A save also says whether its key is still live, because an
// unmount can run AFTER its key was pruned (a diff answered from the card unmounts the
// overlay once it has left the queue): that late save must never bring the text back for
// the next diff that reuses the key.

export type Drafts = {
  get(key: string): string | undefined;
  /** Keep `text` for `key` while it is `live`. A text equal to `unchanged` (what the
   *  component starts from without a draft) is forgotten rather than kept. */
  save(key: string, text: string, o: { live: boolean; unchanged?: string }): void;
  forget(key: string): void;
  /** Forget every key not in `liveKeys`. */
  prune(liveKeys: Iterable<string>): void;
};

export function createDrafts(): Drafts {
  const m = new Map<string, string>();
  return {
    get: (key) => m.get(key),
    save(key, text, o) {
      if (!o.live || (o.unchanged !== undefined && text === o.unchanged)) m.delete(key);
      else m.set(key, text);
    },
    forget(key) {
      m.delete(key);
    },
    prune(liveKeys) {
      if (m.size === 0) return;
      const live = new Set(liveKeys);
      for (const k of [...m.keys()]) if (!live.has(k)) m.delete(k);
    },
  };
}

/** Edited proposals of pending IDE diff reviews, by `diffKey`. Pruned with `hiddenDiffs`. */
export const diffDrafts = createDrafts();

/** The rich session view's unsent composer text, by session id. Pruned on session removal. */
export const chatDrafts = createDrafts();

/** A room's unsent composer text, by chat id. The room page unmounts on every route
 *  change, so the text is kept here as it is typed. Pruned when a room is removed. */
export const roomDrafts = createDrafts();
