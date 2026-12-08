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
