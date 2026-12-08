/**
 * A project's Lead as a global view, and what a click on a project's name does.
 *
 * Pure, and free of `store.ts` on purpose: the store touches `localStorage` and the Tauri
 * bridge at module scope, so nothing that imports it can run under the node-env vitest.
 * The store's `GlobalView` union carries `lead:<project id>` and re-exports nothing from
 * here; this module only reads and writes that spelling.
 */

const PREFIX = "lead:";

/** The global view that shows `projectId`'s Lead. */
export function leadView(projectId: string): `lead:${string}` {
  return `${PREFIX}${projectId}`;
}

/** Whose Lead a global view shows, or null when it shows something else. */
export function leadProjectOf(view: string | null): string | null {
  if (!view?.startsWith(PREFIX)) return null;
  const id = view.slice(PREFIX.length);
  return id.length > 0 ? id : null;
}

/** True only while the view on screen is the Lead of exactly this project. */
export function leadIsOpen(view: string | null, projectId: string): boolean {
  return leadProjectOf(view) === projectId;
}

export type NameClick = "lead" | "fold";

/**
 * A click on a project's name opens its Lead where there is one to open, and folds the
 * project where there is not (no agents engine: Windows, Linux, a build without the
 * binary, or agents switched off). Folding is what the name did before the Lead existed,
 * so a machine with no engine sees no change.
 */
export function projectNameClick(leadsAvailable: boolean): NameClick {
  return leadsAvailable ? "lead" : "fold";
}

/**
 * Whether the New Session dialog offers the Conductor option. Where a Lead is available it
 * is the project's orchestrator, and a Conductor session would leave it read-only, so the
 * option is not offered. A dialog that was asked for WITH the option chosen (the first
 * steps list) still gets it: that was an explicit request for one.
 */
export function offersConductor(leadsAvailable: boolean, askedForConductor: boolean): boolean {
  return !leadsAvailable || askedForConductor;
}

/**
 * The view to show after `removedProjectId` is gone: a Lead's view of a project that no
 * longer exists is closed, and every other view is left as it is.
 */
export function viewAfterProjectRemoved<V extends string>(view: V | null, removedProjectId: string): V | null {
  return leadIsOpen(view, removedProjectId) ? null : view;
}

/** A session as the Lead's cards need it (the shape `src/agents/features/lead/sessionCards.ts` takes). */
export interface LeadSessionView {
  id: string;
  name: string;
  state: string;
  needsYou: boolean;
}

const STATE_WORD: Record<string, string> = {
  running: "Working",
  needsInput: "Needs you",
  done: "Finished",
  idle: "Idle",
};

/**
 * The project's sessions for the cards under a Lead's reply, with each one's state in the
 * words the sidebar uses. A stopped session is "Stopped" whatever a stale live entry says,
 * and one that has never reported is "Idle": the same two rules the sidebar's rollup follows.
 */
export function leadSessions(
  sessions: readonly { id: string; name: string; stopped?: boolean }[],
  live: Readonly<Record<string, { status?: string } | undefined>>,
): LeadSessionView[] {
  return sessions.map((session) => {
    const status = session.stopped ? "stopped" : (live[session.id]?.status ?? "idle");
    return {
      id: session.id,
      name: session.name,
      state: status === "stopped" ? "Stopped" : (STATE_WORD[status] ?? "Idle"),
      needsYou: status === "needsInput",
    };
  });
}
