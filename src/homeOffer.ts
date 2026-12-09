// src/homeOffer.ts — which project Home offers to open. Pure.
//
// Home (route `/`) is where a launch lands when nothing is remembered, and where closing
// the last project leaves you. It used to be two lines of text with no button. It now
// offers the project you were last in, when this window still shows it. It never guesses
// the first project in the list: that is the launch rule's own mistake (see startup.ts),
// and a button with a wrong name on it is the same mistake drawn smaller. The one
// exception is a window with exactly one project, where there is nothing to guess.
export interface OfferedProject {
  id: string;
  name: string;
}

export function projectToOffer(
  lastProjectId: string | null,
  visible: readonly OfferedProject[],
): OfferedProject | null {
  const last = lastProjectId ? visible.find((p) => p.id === lastProjectId) : undefined;
  if (last) return last;
  return visible.length === 1 ? visible[0] : null;
}

/** The project id a remembered launch path (`conduit.lastRoute`) names, if any. `parse`
 *  is `parseRoute`; passed in so this file imports nothing. */
export function projectOfSavedPath(
  saved: string | null,
  parse: (path: string) => { name: string; projectId?: string },
): string | null {
  if (!saved) return null;
  const r = parse(saved);
  return r.name === "project" && r.projectId ? r.projectId : null;
}
