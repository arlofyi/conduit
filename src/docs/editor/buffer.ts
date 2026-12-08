// One open note's relationship with its file. Pure: the editor component asks these
// rules what to do and does it.

import { decodeText, type TextShape } from "./textCodec";

export interface Stat {
  mtimeMs: number;
  size: number;
}

export interface Buffer {
  path: string;
  shape: TextShape;
  /** The editor text that matches what is on disk (as far as Conduit knows). */
  savedDoc: string;
  /** The stat the file had when that text was read or written. A save must still find it. */
  savedStat: Stat;
  /** Set while the file on disk is newer than `savedStat` and the buffer has edits. */
  conflict: Stat | null;
}

/** How long after the last edit a note saves itself. */
export const AUTOSAVE_MS = 2000;

export function openBuffer(path: string, fileText: string, stat: Stat): Buffer {
  const { doc, shape } = decodeText(fileText);
  return { path, shape, savedDoc: doc, savedStat: stat, conflict: null };
}

/** Unsaved edits? An unedited buffer is never written, so opening a note cannot change it. */
export function isDirty(b: Buffer, doc: string): boolean {
  return doc !== b.savedDoc;
}

export function sameStat(a: Stat, b: Stat): boolean {
  return a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 1;
}

export type DiskVerdict = "ours" | "reload" | "conflict";

/**
 * The watcher says this note's file changed. "ours" is Conduit's own save coming back
 * (ignore it: no reload, no cursor jump); "reload" when the buffer has no edits to lose;
 * "conflict" when it has, and then the user chooses.
 */
export function onDiskChange(b: Buffer, doc: string, disk: Stat): DiskVerdict {
  if (sameStat(b.savedStat, disk)) return "ours";
  return isDirty(b, doc) ? "conflict" : "reload";
}

export function afterSave(b: Buffer, doc: string, stat: Stat): Buffer {
  return { ...b, savedDoc: doc, savedStat: stat, conflict: null };
}
