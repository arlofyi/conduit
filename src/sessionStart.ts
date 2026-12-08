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
