import { TASK_STATUSES } from "@rooms/shared";
import { useEffect, useEffectEvent } from "react";
import { taskElementId } from "./TaskCard";
import { useWork } from "./useWork";

/**
 * The keys the Work view answers to, in the order the shortcut sheet lists them. Every one
 * works inside Conduit: none needs a modifier, and Conduit's own shortcuts all do, so the
 * two sets never meet (Conduit's back and forward are Cmd+[ and Cmd+], or Alt+arrows).
 */
export const WORK_SHORTCUTS: Array<{ keys: string[]; does: string }> = [
  { keys: ["C"], does: "New task" },
  { keys: ["/"], does: "Find a task" },
  { keys: ["J", "K"], does: "Next and previous task, also while one is open (arrows work too)" },
  { keys: ["H", "L"], does: "Column to the left and right" },
  { keys: ["↵"], does: "Open the task" },
  { keys: ["1", "6"], does: "Move it to that state, Backlog to Cancelled" },
  { keys: ["S"], does: "Change its state" },
  { keys: ["P"], does: "Change its priority" },
  { keys: ["A"], does: "Give it to someone" },
  { keys: ["Space"], does: "Lift the card, arrows to carry it, Space to drop" },
  { keys: ["Esc"], does: "Close the task" },
  { keys: ["?"], does: "This list" },
];

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** Marks the dialog a task is open in, so the keys can tell it from every other dialog. */
export const TASK_DIALOG = "data-task-dialog";

/**
 * What says that something other than an open task has the keyboard: a dialog, a picker or
 * a menu of this view, or one of Conduit's own covers. Rooms has only the first three.
 * Conduit's are named by class because they are plain divs: Settings and its dialogs
 * dialogs (.modal-backdrop), the palettes and confirms (.dialog-overlay), a diff under
 * review (.diff-review-overlay), the welcome (.welcome), and Settings, which has no class
 * of its own and is known by its section rows (.settings-nav-item).
 */
export const OVERLAYS = [
  `[role="dialog"]:not(:has([${TASK_DIALOG}]))`,
  '[role="listbox"]',
  '[role="menu"]',
  ".modal-backdrop",
  ".dialog-overlay",
  ".diff-review-overlay",
  ".welcome",
  ".settings-nav-item",
].join(", ");

const overlayOpen = () => document.querySelector(OVERLAYS) !== null;

interface WorkKeysOptions {
  /** The tasks on screen, as columns of ids. The list layout is one column. */
  columns: string[][];
  onSearch: () => void;
  onShowShortcuts: () => void;
}

/**
 * The Work view's keyboard: move between tasks, open one, and change the one
 * you are on without reaching for the mouse. Keys typed into a field, or
 * while a dialog is open, are left alone.
 */
export function useWorkKeys({ columns, onSearch, onShowShortcuts }: WorkKeysOptions): void {
  const { focused, focus, openId, openTask, startAdding, startSetting, act } = useWork();

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const focusedId = focused.current();
    // A key another handler already took (Conduit's own shortcuts run first, in the capture phase) is not ours.
    if (event.defaultPrevented || event.isComposing) return;
    if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target) || overlayOpen()) return;

    const move = (columnStep: number, rowStep: number) => {
      const next = neighbour(columns, focusedId, columnStep, rowStep);
      if (!next) return;

      focus(next);
      const element = document.getElementById(taskElementId(next));
      element?.focus({ preventScroll: true });
      element?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };

    // With a task open, the only keys left are the two that step to the one after or before it,
    // as a mail client does. Everything else would act on a card you cannot see.
    if (openId) {
      const step = STEPS[event.key];
      const next = step ? stepThrough(columns.flat(), openId, step) : null;
      if (next) (event.preventDefault(), focus(next), openTask(next, { step: true }));
      return;
    }

    const handled = (() => {
      switch (event.key) {
        case "c":
          return startAdding(), true;
        case "/":
          return onSearch(), true;
        case "?":
          return onShowShortcuts(), true;
        case "j":
        case "ArrowDown":
          return move(0, 1), true;
        case "k":
        case "ArrowUp":
          return move(0, -1), true;
        case "h":
        case "ArrowLeft":
          return move(-1, 0), true;
        case "l":
        case "ArrowRight":
          return move(1, 0), true;
      }

      if (!focusedId) return false;

      // A button under the keyboard has its own use for Enter.
      if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) return openTask(focusedId), true;
      if (event.key === "s") return startSetting(focusedId, "status"), true;
      if (event.key === "p") return startSetting(focusedId, "priority"), true;
      if (event.key === "a") return startSetting(focusedId, "owner"), true;

      const status = TASK_STATUSES[Number(event.key) - 1];
      if (status) return void act.update(focusedId, { status }), true;
      return false;
    })();

    if (handled) event.preventDefault();
  });

  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

const STEPS: Record<string, number> = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 };

/**
 * The task after or before the current one, in the order they are on screen:
 * down each column, then on to the next. Null at either end, or when the
 * current task is not on screen at all (a filter has hidden it).
 */
export function stepThrough(order: readonly string[], current: string, step: number): string | null {
  const at = order.indexOf(current);
  return at === -1 ? null : (order[at + step] ?? null);
}

/**
 * The task one step away from the current one. Down and up stay in the
 * column. Left and right go to the nearest column that has tasks, keeping
 * the row where they can. With nothing current, any step lands on the first task.
 */
export function neighbour(columns: string[][], current: string | null, columnStep: number, rowStep: number): string | null {
  const filled = columns.filter((column) => column.length > 0);
  if (filled.length === 0) return null;

  const column = filled.findIndex((ids) => current !== null && ids.includes(current));
  if (column === -1) return filled[0]![0]!;

  const row = filled[column]!.indexOf(current!);
  const target = filled[Math.min(Math.max(column + columnStep, 0), filled.length - 1)]!;
  return target[Math.min(Math.max(row + rowStep, 0), target.length - 1)]!;
}
