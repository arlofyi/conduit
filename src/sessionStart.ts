/**
 * Which sessions start by themselves with no terminal mounted. Pure; the rule is the one
 * `Terminal.tsx`'s eager-restore effect used, plus `parked` (a parked session waits for you).
 */
export type StartInput = {
  shellOnly: boolean;
  stopped: boolean;
  parked: boolean;
  launchResume: boolean;
  createdThisRun: boolean;
  launchMode: "working" | "project" | "none";
  inCurrentProject: boolean;
  spawned: boolean;
};

export function shouldStartHeadless(i: StartInput): boolean {
  if (i.spawned || i.shellOnly || i.stopped || i.parked) return false;
  return (
    i.launchResume ||
    ((i.launchMode === "project" || i.createdThisRun) && i.inCurrentProject)
  );
}

/** Sorted ids for which the rule says "start now". */
export function idsToStart(inputs: (StartInput & { id: string })[]): string[] {
  return inputs
    .filter(shouldStartHeadless)
    .map((i) => i.id)
    .sort();
}

/** Ids whose runtime still says spawned although the store record is now stopped. */
export function newlyStopped(
  sessions: { id: string; stopped: boolean; spawned: boolean }[],
): string[] {
  return sessions.filter((s) => s.stopped && s.spawned).map((s) => s.id);
}

/** Ids we knew about that the store no longer has. */
export function removedIds(known: ReadonlySet<string>, present: ReadonlySet<string>): string[] {
  return [...known].filter((id) => !present.has(id));
}
