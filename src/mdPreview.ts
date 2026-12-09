// src/mdPreview.ts -- a Markdown file's Preview/Source choice, kept for the run. Pure and
// store-free, so vitest runs it in a node env.
//
// The choice used to be `useState` in the editor pane. There is one pane component per
// group and only the page in front is mounted, so the choice was lost whenever the tab
// went to another pane (a split, a drag) or the page was left and come back to. It is
// kept here instead, per pane and per file path (absolute, so two projects never share
// one). Runtime only: a new run starts from the Settings default again, as before.

export type Choices = {
  /** The person's choice for `path`, or undefined when they never made one. */
  get(path: string): boolean | undefined;
  set(path: string, on: boolean): void;
  /** Called after every change. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  size(): number;
};

/** `limit` bounds the map: past it the choice made longest ago is forgotten. */
export function createChoices(limit = 500): Choices {
  const m = new Map<string, boolean>();
  const listeners = new Set<() => void>();
  return {
    get: (path) => m.get(path),
    set(path, on) {
      if (m.get(path) === on) return;
      // Re-insert so the map's order is "most recently chosen last".
      m.delete(path);
      m.set(path, on);
      while (m.size > limit) {
        const oldest = m.keys().next().value;
        if (oldest === undefined) break;
        m.delete(oldest);
      }
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    size: () => m.size,
  };
}

const paneKey = (pane: string, path: string) => `${pane}\n${path}`;

/**
 * Whether `pane` shows the preview of `path`: what was chosen in that pane, else what was
 * last chosen for the file anywhere, else the Settings default. The middle step is what a
 * split or a drag needs (the new pane has no choice of its own and takes the file's);
 * the first keeps Source in one pane and Preview beside it possible.
 */
export function previewShown(choices: Choices, pane: string, path: string | null, fallback: boolean): boolean {
  if (!path) return false;
  return choices.get(paneKey(pane, path)) ?? choices.get(path) ?? fallback;
}

/** Record a choice made in `pane` for `path`. */
export function choosePreview(choices: Choices, pane: string, path: string, on: boolean): void {
  choices.set(path, on);
  choices.set(paneKey(pane, path), on);
}

export const mdPreviewChoices = createChoices();
