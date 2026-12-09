// What starts at boot, and where. Pure: it must not import the store (the node-env vitest
// cannot load it).
import { runtimeOf, type PluginDescriptor } from "../types";

export interface BootState { safeMode: boolean; crashed: string | null }
export interface BootPlan { worker: string[]; app: string[]; needsApproval: string[] }

/** "off" when not enabled; "ok" when in developer mode or the approved hash is the hash on
 *  disk now; otherwise the files changed (or were never approved) and the user must look. */
export function approvalState(d: PluginDescriptor): "ok" | "needs-approval" | "off" {
  const rec = d.record;
  if (!rec?.enabled) return "off";
  if (rec.dev) return "ok";
  if (rec.consentedHash && rec.consentedHash === d.contentHash) return "ok";
  return "needs-approval";
}

/** Safe mode starts nothing. Worker plugins run only in the main window; app plugins run in
 *  every window, and only once approved for the files as they are now. */
export function bootPlan(descs: PluginDescriptor[], boot: BootState, isMainWindow: boolean): BootPlan {
  const plan: BootPlan = { worker: [], app: [], needsApproval: [] };
  if (boot.safeMode) return plan;
  for (const d of descs) {
    if (!d.manifest || d.problems.length > 0 || !d.record?.enabled) continue;
    if (runtimeOf(d) === "worker") {
      if (isMainWindow) plan.worker.push(d.id);
      continue;
    }
    const state = approvalState(d);
    if (state === "ok") plan.app.push(d.id);
    else if (state === "needs-approval") plan.needsApproval.push(d.id);
  }
  plan.worker.sort();
  plan.app.sort();
  plan.needsApproval.sort();
  return plan;
}

/** What this window must do so its running app plugins match `plan.app`. `moved` names
 *  running plugins whose files changed under them (re-approved elsewhere after an edit):
 *  each one still in the plan is stopped and started again. Both lists sorted. */
export function reconcile(
  running: string[],
  plan: BootPlan,
  moved: string[] = [],
): { stop: string[]; start: string[] } {
  const want = new Set(plan.app);
  const have = new Set(running);
  const stop = new Set(running.filter((id) => !want.has(id)));
  const start = new Set(plan.app.filter((id) => !have.has(id)));
  for (const id of moved) {
    if (!have.has(id)) continue;
    stop.add(id);
    if (want.has(id)) start.add(id);
  }
  return { stop: [...stop].sort(), start: [...start].sort() };
}

/** Running plugins, not in developer mode, whose descriptor's `contentHash` is no longer
 *  the hash they were loaded from. Developer mode has its own poll. */
export function movedWhileRunning(
  running: string[],
  descs: PluginDescriptor[],
  loadedHash: (id: string) => string | null,
): string[] {
  const byId = new Map(descs.map((d) => [d.id, d]));
  return running
    .filter((id) => {
      const d = byId.get(id);
      const loaded = loadedHash(id);
      return !!d && !d.record?.dev && loaded !== null && loaded !== d.contentHash;
    })
    .sort();
}

/** Plugins the developer poll watches: enabled, in developer mode, and running or errored
 *  (an errored one must be reloaded once its files are fixed). Sorted. */
export function devWatchList(
  descs: PluginDescriptor[],
  status: (id: string) => "running" | "errored" | "stopped",
): string[] {
  return descs
    .filter((d) => d.record?.enabled && d.record.dev && status(d.id) !== "stopped")
    .map((d) => d.id)
    .sort();
}

/** What a Plugins-page row says about an app plugin, in this order: not enabled is off
 *  (nothing about errors, even if the host still reports one); changed or never-approved
 *  files need approval; a start that failed is errored; otherwise running. */
export function rowState(
  d: PluginDescriptor,
  hostStatus: "running" | "errored" | "stopped",
): "off" | "needs-approval" | "errored" | "running" {
  const a = approvalState(d);
  if (a === "off") return "off";
  if (a === "needs-approval") return "needs-approval";
  return hostStatus === "errored" ? "errored" : "running";
}

/** Whether an app plugin may be approved (and so started) in this launch: never in safe
 *  mode, and not before the boot state is known. */
export function canApprove(boot: BootState | null): boolean {
  return boot !== null && !boot.safeMode;
}

/** A queue that runs async calls one at a time, in the order they were made. Each call gets
 *  its own result or error back; an error does not hold up the calls behind it. Never call
 *  the same queue from inside a queued call and wait for it: that waits on itself. */
export function serialQueue(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

/**
 * Overlapping async reads of one thing: only the newest read is applied, and EVERY caller
 * resolves with the newest value, only after it was applied. An older reply that lands
 * late is dropped and waits for the newest call instead of returning at once. A rejected
 * read rejects its own awaiters (and any older call waiting on it); the next call starts
 * clean because it replaces the remembered latest.
 */
export function latestWins<T>(): (read: () => Promise<T>, apply: (v: T) => void) => Promise<T> {
  let gen = 0;
  let latest: Promise<T> | null = null;
  return (read, apply) => {
    const n = ++gen;
    const result: Promise<T> = read().then((v) => {
      if (n === gen) {
        apply(v);
        return v;
      }
      return latest as Promise<T>;
    });
    latest = result;
    return result;
  };
}
