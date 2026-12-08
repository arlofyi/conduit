// The extension registry: the one place UI contributions are registered into and read from.
// Plugins (and later core) call `register`; a surface calls `list` and `subscribe`.
// Pure -- it must never import the store (the node-env vitest cannot load it).

import type { Command } from "../commands";
import { POINT_NAMES, type Point, type Points } from "./points";

export type { Point, Points } from "./points";

export interface CommandEntry extends Omit<Command, "run"> {
  run: () => void;
  /** Lower first. Entries without one sort after every entry that has one. */
  order?: number;
  hotkey?: string;
}

type Slot<P extends Point> = {
  /** Registration order, in insertion sequence. */
  entries: Points[P][];
  /** Sorted snapshot handed out by `list`; replaced (never mutated) on change. */
  sorted: readonly Points[P][];
  listeners: Set<() => void>;
};

// Built from `POINT_NAMES`, which `points.ts` checks covers every key of `Points`.
const slots = Object.fromEntries(
  POINT_NAMES.map((p) => [p, { entries: [], sorted: [], listeners: new Set() }]),
) as unknown as { [P in Point]: Slot<P> };

function sortEntries<P extends Point>(entries: Points[P][]): Points[P][] {
  const ordered = entries
    .filter((e) => typeof e.order === "number")
    .sort((a, b) => (a.order as number) - (b.order as number));
  const rest = entries.filter((e) => typeof e.order !== "number");
  return [...ordered, ...rest];
}

function rebuild(point: Point): void {
  const slot = slots[point] as Slot<Point>;
  slot.sorted = sortEntries(slot.entries);
  // A throwing listener must not stop the others, nor keep `register` from returning its
  // disposer or a disposer from finishing. Store-free, so the console is all there is.
  for (const fn of [...slot.listeners]) {
    try {
      fn();
    } catch (e) {
      console.error(`extension registry: a ${point} listener threw`, e);
    }
  }
}

export function register<P extends Point>(point: P, entry: Points[P]): () => void {
  const slot = slots[point] as Slot<Point>;
  if (slot.entries.some((e) => e.id === entry.id)) {
    throw new Error(`${point} entry "${entry.id}" is already registered`);
  }
  slot.entries = [...slot.entries, entry];
  rebuild(point);
  return () => {
    if (!slot.entries.includes(entry)) return;
    slot.entries = slot.entries.filter((e) => e !== entry);
    rebuild(point);
  };
}

export function list<P extends Point>(point: P): readonly Points[P][] {
  return slots[point].sorted as readonly Points[P][];
}

export function subscribe(point: Point, onChange: () => void): () => void {
  const slot = slots[point];
  slot.listeners.add(onChange);
  return () => {
    slot.listeners.delete(onChange);
  };
}

export function resetForTests(): void {
  for (const p of Object.keys(slots) as Point[]) {
    const slot = slots[p] as Slot<Point>;
    slot.entries = [];
    slot.sorted = [];
    slot.listeners.clear();
  }
}
