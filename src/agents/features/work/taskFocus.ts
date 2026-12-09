import type { TaskRef } from "@rooms/shared";
import { useSyncExternalStore } from "react";
import { useWork } from "./useWork";

/**
 * Which task the keyboard is on.
 *
 * It is kept outside React's state on purpose. Held in the Work context, a
 * step from one card to the next changed the context, and every card, row
 * and picker on screen drew itself again for it: a tenth of a second per
 * key press on a full board. Held here, a step redraws the card it left and
 * the card it reached.
 */
export interface TaskFocus {
  current(): string | null;
  move(taskId: string | null): void;
  subscribe(onChange: () => void): () => void;
}

export function createTaskFocus(): TaskFocus {
  let taskId: string | null = null;
  const listeners = new Set<() => void>();

  return {
    current: () => taskId,
    move(next) {
      if (next === taskId) return;
      taskId = next;
      for (const onChange of listeners) onChange();
    },
    subscribe(onChange) {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
  };
}

/** True while the keyboard is on this task. Only the card it concerns redraws when that changes. */
export function useIsFocused(taskId: string): boolean {
  const { focused } = useWork();
  return useSyncExternalStore(focused.subscribe, () => focused.current() === taskId);
}

/**
 * How far down a list the keyboard is: 1 for its first task, and 0 when it is
 * on none of them. A list that draws itself a stretch at a time needs this, to
 * draw as far as the task the keyboard has reached.
 */
export function useFocusedPlace(tasks: readonly TaskRef[]): number {
  const { focused } = useWork();
  return useSyncExternalStore(focused.subscribe, () => tasks.findIndex((task) => task.id === focused.current()) + 1);
}
