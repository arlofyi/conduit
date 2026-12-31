/**
 * "The person sends text to this session": the ONE function for it, used by the rich
 * session view's composer and by any page that has no terminal mounted.
 *
 * The message either reaches the agent or the caller is told, in words it can show, why it
 * did not, so the text can stay where the person typed it. It never throws.
 *
 * The decision is `planSend` (`sessionSendRule.ts`, pure and tested). Starting goes through
 * the store's own actions (`startSession`, `unparkSession`) and `ensureSpawned`, the only
 * caller of `pty_spawn`; this file never calls `pty_spawn`.
 */
import { isCloudConsentError } from "./cloudConsent";
import { invoke } from "@tauri-apps/api/core";
import { findSession, useStore } from "./store";
import { runtimeOf } from "./sessionRuntime";
import { ensureSpawned } from "./sessionSpawn";
import { pasteAndSubmit } from "./terminalInput";
import { failureMessage, joinPrompts, planSend, withoutTyping, type SendPlan, type SendResult } from "./sessionSendRule";

export type { SendResult, SendFailure } from "./sessionSendRule";

/** How long a start may take to produce a process before the send gives up. A cold login
 *  shell behind nvm can take several seconds; the spawn queue is one at a time. */
const PROCESS_WAIT_MS = 20_000;
const POLL_MS = 150;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function isRunning(sessionId: string): Promise<boolean> {
  return invoke<boolean>("pty_is_running", { sessionId }).catch(() => false);
}

async function waitForProcess(sessionId: string): Promise<boolean> {
  const until = Date.now() + PROCESS_WAIT_MS;
  for (;;) {
    if (await isRunning(sessionId)) return true;
    // A failed start un-marks the runtime: nothing is coming.
    if (!runtimeOf(sessionId).spawned) return isRunning(sessionId);
    if (Date.now() >= until) return false;
    await sleep(POLL_MS);
  }
}

async function typeInto(sessionId: string, name: string, text: string): Promise<SendResult> {
  try {
    await invoke("pty_write", { sessionId, data: pasteAndSubmit(text) });
    return { ok: true, how: "typed" };
  } catch (e) {
    return { ok: false, reason: "write-failed", message: failureMessage("write-failed", name, errText(e)) };
  }
}

/** Clear whatever keeps the session from running, through the store's own actions. */
async function wake(projectId: string, sessionId: string): Promise<void> {
  const st = useStore.getState();
  const s = findSession(st.projects, sessionId)?.session;
  if (s?.stopped) await st.startSession(projectId, sessionId);
  useStore.getState().unparkSession(sessionId);
}

/** How a message would get into this session now (`planSend`, with the live facts). */
export async function planFor(sessionId: string): Promise<SendPlan> {
  const found = findSession(useStore.getState().projects, sessionId);
  if (!found) return { kind: "gone" };
  const spawnedHere = runtimeOf(sessionId).spawned;
  const running = await isRunning(sessionId);
  const keptAlive =
    running || spawnedHere
      ? false
      : await invoke<boolean>("pty_kept_alive", { sessionId }).catch(() => false);
  return planSend({ exists: true, spawnedHere, running, keptAlive, agent: found.session.agent });
}

/** Start `sessionId` with no terminal (or attach to the agent tmux kept) and wait until it
 *  has a process. Nothing is typed. */
export async function startAndWait(sessionId: string): Promise<SendResult> {
  const found = findSession(useStore.getState().projects, sessionId);
  if (!found) return { ok: false, reason: "gone", message: failureMessage("gone", "") };
  const fail = (detail?: string): SendResult => ({
    ok: false,
    reason: "start-failed",
    message: failureMessage("start-failed", found.session.name, detail),
  });
  try {
    await wake(found.project.id, sessionId);
    await ensureSpawned(sessionId, { cols: 80, rows: 24 });
  } catch (e) {
    if (isCloudConsentError(e)) {
      useStore.getState().holdForCloudConsent(sessionId);
      return fail("it waits for your yes to start");
    }
    return fail(errText(e));
  }
  if (await waitForProcess(sessionId)) return { ok: true, how: "started" };
  return fail("it did not start in time");
}

/**
 * Send `text` to the agent of `sessionId` as the person's message.
 *
 * Running: typed in as a bracketed paste plus Enter. Stopped, parked or not started: the
 * session is started first (see `sessionSendRule.ts` for how the message then gets in).
 * Resolves `{ ok: true }` when the message was handed to the agent, and
 * `{ ok: false, reason, message }` when it was not: keep the text and show `message`.
 *
 * `neverType`: only a start may carry it. The plan is made afresh here, and a session that
 * came up a moment ago may be asking something; the answer is then `starting`.
 */
export async function sendToSession(
  sessionId: string,
  text: string,
  { neverType = false }: { neverType?: boolean } = {},
): Promise<SendResult> {
  const body = text.trim();
  if (!body) return { ok: false, reason: "empty", message: failureMessage("empty", "") };
  const found = findSession(useStore.getState().projects, sessionId);
  if (!found) return { ok: false, reason: "gone", message: failureMessage("gone", "") };
  const { project, session } = found;
  const name = session.name;
  const fail = (reason: "start-failed" | "write-failed" | "starting", detail?: string): SendResult => ({
    ok: false,
    reason,
    message: failureMessage(reason, name, detail),
  });

  const now = await planFor(sessionId);
  const plan = neverType ? withoutTyping(now) : now;

  const waitThenType = async (): Promise<SendResult> => {
    if (!(await waitForProcess(sessionId))) return fail("start-failed", "it did not start in time");
    return typeInto(sessionId, name, body);
  };
  const start = () => ensureSpawned(sessionId, { cols: 80, rows: 24 });

  switch (plan.kind) {
    case "gone":
      return { ok: false, reason: "gone", message: failureMessage("gone", name) };
    case "type":
      return typeInto(sessionId, name, body);
    case "wait-then-type":
      return waitThenType();
    case "start-then-type":
    case "start-only":
      try {
        await wake(project.id, sessionId);
        await start();
      } catch (e) {
        if (isCloudConsentError(e)) {
          useStore.getState().holdForCloudConsent(sessionId);
          return fail("start-failed", "it waits for your yes to start");
        }
        return fail("start-failed", errText(e));
      }
      if (!runtimeOf(sessionId).spawned) return fail("start-failed");
      return plan.kind === "start-only" ? fail("starting") : waitThenType();
    case "start-with-prompt": {
      // The message is put where a start reads its first prompt BEFORE anything is woken,
      // so whichever caller really starts the process (this one, a mounted terminal, the
      // headless starter) carries it. A brief already waiting there goes first.
      const st = useStore.getState();
      const prior = st.takePendingPrompt(sessionId);
      const prompt = joinPrompts(prior, body);
      st.restorePendingPrompt(sessionId, prompt);
      /** Take the message back if no start consumed it. True when it was still there. */
      const takeBack = (): boolean => {
        const s2 = useStore.getState();
        if (s2.pendingPrompts[sessionId] !== prompt) return false;
        s2.takePendingPrompt(sessionId);
        if (prior !== undefined) s2.restorePendingPrompt(sessionId, prior);
        return true;
      };
      try {
        await wake(project.id, sessionId);
        await start();
      } catch (e) {
        // `ensureSpawned` put the prompt back for a retry; this send is over, so it comes out.
        takeBack();
        if (isCloudConsentError(e)) {
          useStore.getState().holdForCloudConsent(sessionId);
          return fail("start-failed", "it waits for your yes to start");
        }
        return fail("start-failed", errText(e));
      }
      if (!takeBack()) {
        // A start took the message. When that start was another caller's it may still be
        // in flight; if it fails, the prompt is put back, and it comes out again here.
        if (await waitForProcess(sessionId)) return { ok: true, how: "started" };
        takeBack();
        return fail("start-failed", "it did not start in time");
      }
      // Not consumed: either nothing started (stopped again meanwhile), or a start that was
      // issued before the message was placed is running without it.
      if (!runtimeOf(sessionId).spawned) return fail("start-failed");
      return neverType ? fail("starting") : waitThenType();
    }
  }
}
