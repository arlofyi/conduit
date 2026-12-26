/**
 * Which sessions start by themselves with no terminal mounted. Pure; derived from
 * `Terminal.tsx`'s eager-restore effect, plus `parked` (a parked session waits for you).
 *
 * This is WIDER than the old effect: a session created this run starts in ANY project, not
 * only the selected one. The old `inCurrentProject` gate was a side effect of spawn-by-mount
 * (only the selected project's terminals were eager) and root-chat approval navigated to the
 * project just to get round it. Nothing needs a terminal now, so a fleet worker in a
 * background project runs its brief. `launchMode === "project"` keeps the current-project gate.
 */

import { isCloudConsentError } from "./cloudConsent";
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
    i.createdThisRun ||
    (i.launchMode === "project" && i.inCurrentProject)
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

export const MAX_START_ATTEMPTS = 3;
export const START_RETRY_MS = 10_000;

/** Whether a headless start of one id may be tried now, given its previous attempts. */
export function mayAttempt(
  prev: { attempts: number; lastAt: number } | undefined,
  now: number,
): boolean {
  if (!prev) return true;
  if (prev.attempts >= MAX_START_ATTEMPTS) return false;
  return now - prev.lastAt >= START_RETRY_MS;
}

/** Whether the headless starter tries again after this failure. A private session that is
 *  waiting for the person's yes (`cloudConsent.ts`) is not retried: it asks instead. */
export function retriesAfter(e: unknown): boolean {
  return !isCloudConsentError(e);
}
