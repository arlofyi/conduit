// Autosave rules. Pure: no store, no Monaco, no timers of its own, so vitest runs it in node.
// `hooks/useAutoSave.ts` wires it to the editor.

/** `off`: only an explicit save. `afterDelay`: a pause in typing. `onFocusChange`: the
 *  editor or the window losing focus. */
export type AutoSaveMode = "off" | "afterDelay" | "onFocusChange";

export const AUTO_SAVE_MODES: readonly AutoSaveMode[] = ["off", "afterDelay", "onFocusChange"];

/** How long typing must pause before `afterDelay` saves. */
export const AUTOSAVE_DELAY_MS = 1000;

/** Anything unknown is `off`: a setting written by a newer build must not start saving
 *  files by itself in an older one. */
export function parseAutoSaveMode(raw: string | null | undefined): AutoSaveMode {
  return (AUTO_SAVE_MODES as readonly string[]).includes(raw ?? "") ? (raw as AutoSaveMode) : "off";
}

export const AUTO_SAVE_LABEL: Record<AutoSaveMode, string> = {
  off: "Off",
  afterDelay: "After a pause in typing",
  onFocusChange: "When the editor loses focus",
};

export interface AutoSaveFacts {
  dirty: boolean;
  readOnly: boolean;
  /** The file changed or vanished on disk and the person has not answered the banner. */
  conflict: boolean;
  /** A save of this path is already in flight. */
  saving: boolean;
}

/** May the machine save this buffer now? Never over a conflict: only the person's own
 *  "Keep mine" writes over a file that changed. */
export function mayAutoSave(f: AutoSaveFacts): boolean {
  return f.dirty && !f.readOnly && !f.conflict && !f.saving;
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface Debouncer {
  /** (Re)start the wait for `path`. */
  touch(path: string): void;
  cancel(path: string): void;
  cancelAll(): void;
  pending(): string[];
}

/** One timer per path: `run(path)` fires `delay` ms after the LAST touch of that path. */
export function createDebouncer(
  delay: number,
  run: (path: string) => void,
  timers: Timers = realTimers,
): Debouncer {
  const waiting = new Map<string, unknown>();
  const cancel = (path: string) => {
    const h = waiting.get(path);
    if (h === undefined) return;
    timers.clear(h);
    waiting.delete(path);
  };
  return {
    touch(path) {
      cancel(path);
      waiting.set(
        path,
        timers.set(() => {
          waiting.delete(path);
          run(path);
        }, delay),
      );
    },
    cancel,
    cancelAll() {
      for (const p of [...waiting.keys()]) cancel(p);
    },
    pending: () => [...waiting.keys()],
  };
}

/** What a refused save means. Rust answers with these exact strings
 *  (`fsops::SAVE_CONFLICT`, `fsops::SAVE_MISSING`). */
export const SAVE_CONFLICT = "CONDUIT_SAVE_CONFLICT";
export const SAVE_MISSING = "CONDUIT_SAVE_MISSING";

export type SaveRefusal = "conflict" | "missing" | null;

export function saveRefusal(error: unknown): SaveRefusal {
  const text = String(error);
  if (text.includes(SAVE_CONFLICT)) return "conflict";
  if (text.includes(SAVE_MISSING)) return "missing";
  return null;
}

// ---- Large files ----

/** Above this a file opens without the minimap, folding, bracket colouring or word
 *  highlighting: each of those is a full pass over the text on every edit. */
export const LARGE_FILE_BYTES = 1024 * 1024;
export const LARGE_FILE_LINES = 20_000;

export function isLargeFile(bytes: number, lines: number): boolean {
  return bytes > LARGE_FILE_BYTES || lines > LARGE_FILE_LINES;
}
