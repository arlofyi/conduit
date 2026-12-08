/**
 * Small rules the welcome's screens share. Pure, so they hold under the node-env vitest.
 */

/**
 * The project the welcome ends in, or a first-steps button acts on: the one added on this
 * run, else the one already selected, else the first this window shows.
 *
 * Only a project in `visibleIds` is ever returned. The window may be showing one profile
 * of several, and opening a project it does not show would move the person somewhere they
 * cannot see and (under restore-on-open) start every session in it.
 */
export function projectToOpen(
  addedId: string | null,
  selectedId: string | null,
  visibleIds: readonly string[],
): string | null {
  if (addedId && visibleIds.includes(addedId)) return addedId;
  if (selectedId && visibleIds.includes(selectedId)) return selectedId;
  return visibleIds[0] ?? null;
}

/**
 * Where Tab should land so focus stays inside the welcome while it covers the app. The
 * terminals underneath stay mounted, and a key that reached one would be typed to an agent
 * nobody can see.
 *
 * `current` is the focused control's index among the welcome's `count` controls, or -1
 * when focus is outside it. Returns the index to focus, null to let the browser move it,
 * or -1 when there is nothing to focus and the key should simply be dropped.
 */
export function tabTarget(count: number, current: number, shift: boolean): number | null {
  if (count === 0) return -1;
  if (current === -1) return shift ? count - 1 : 0;
  if (!shift && current === count - 1) return 0;
  if (shift && current === 0) return count - 1;
  return null;
}

/**
 * True for a path the project store can find again. It keeps a path exactly as given, so
 * `~/code` or `code/app` would become a project that points nowhere.
 */
export function looksAbsolute(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}
