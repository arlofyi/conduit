/** The real parts behind `phoneDeliver.ts`: the store, the runtime map and `ensureSpawned`. */
import { markEnded, runtimeOf } from "./sessionRuntime";
import { planFor, sendToSession, startAndWait } from "./sessionSend";
import { useStore } from "./store";
import type { DeliverDeps } from "./phoneDeliver";

export const deliverDeps: DeliverDeps = {
  add: (projectId, session, prompt) =>
    useStore.getState().mergeSpawnedSession(projectId, session, prompt, false),
  stop: async (projectId, sessionId) => {
    await useStore.getState().stopInPlace(projectId, sessionId, { keepShells: true });
    // The session starter does this on the next store change; the plan is read before it.
    if (runtimeOf(sessionId).spawned) markEnded(sessionId, "stopped");
  },
  plan: planFor,
  start: startAndWait,
  send: (sessionId, text) => sendToSession(sessionId, text, { neverType: true }),
  promptLeft: (sessionId) => useStore.getState().takePendingPrompt(sessionId) !== undefined,
};
