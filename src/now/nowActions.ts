import { invoke } from "@tauri-apps/api/core";
import { findSession, useStore } from "../store";
import { agentMeta } from "../agents";
import { runtimeOf } from "../sessionRuntime";
import { pasteAndSubmit } from "../terminalInput";
import { replyPlan } from "../nowList";
import { confirmDialog } from "../confirmDialog";
import { DONE_HOLDOFF_MS } from "../statusRules";

export type SendResult =
  | { ok: true; started: boolean }
  | { ok: false; reason: string; canStart: boolean };

const refuse = (reason: string, canStart = false): SendResult => ({ ok: false, reason, canStart });

/**
 * Send text to a session as the person, from the Now page. What happens is `replyPlan`
 * (pure, tested): a running session gets it typed and submitted exactly as the rich
 * session view sends it; a Claude session with no process is started with the text as its
 * first message; anything else is refused with the reason. Nothing is dropped silently.
 */
export async function sendToSession(sessionId: string, text: string): Promise<SendResult> {
  const st = useStore.getState();
  const found = findSession(st.projects, sessionId);
  if (!found) return refuse("This session no longer exists.");
  const { project, session } = found;
  const stopped = session.stopped ?? false;
  // Rust's answer, not the window's guess: the process may have been started or reaped
  // by something this window never saw.
  const alive = stopped ? false : await invoke<boolean>("pty_is_running", { sessionId }).catch(() => false);
  const plan = replyPlan({
    running: alive,
    spawning: !alive && !stopped && runtimeOf(sessionId).spawned,
    agent: session.agent,
    agentLabel: agentMeta(session.agent).label,
    ended: !stopped && st.live[sessionId]?.ended,
  });
  if (plan.kind === "refuse") return refuse(plan.reason, plan.canStart);
  if (plan.kind === "send") {
    try {
      await invoke("pty_write", { sessionId, data: pasteAndSubmit(text) });
      return { ok: true, started: false };
    } catch {
      return refuse("The message did not reach the session's terminal. Open the session and try there.");
    }
  }
  // Start it with the text as its first message. A first message already waiting (a
  // worker's brief that was never delivered) must not be replaced, and ours would be
  // dropped behind it, so that is refused instead.
  if (st.pendingPrompts[sessionId] !== undefined) {
    return refuse("This session still has its first brief waiting to be delivered. Start it, then reply.", true);
  }
  st.restorePendingPrompt(sessionId, text);
  try {
    await st.requestSessionStart(project.id, sessionId);
  } catch (e) {
    // Not started: take the message back, so it is not delivered at some later start
    // while the box still shows it as unsent.
    useStore.getState().takePendingPrompt(sessionId);
    return refuse(`The session could not be started (${String(e)}).`, true);
  }
  return { ok: true, started: true };
}

/** Start a stopped or parked session where it sits: nothing is selected or navigated. */
export async function startSession(sessionId: string): Promise<void> {
  const st = useStore.getState();
  const found = findSession(st.projects, sessionId);
  if (!found) return st.pushToast("That session no longer exists.", "error");
  try {
    await st.requestSessionStart(found.project.id, sessionId);
  } catch (e) {
    st.pushToast(`Could not start ${found.session.name}: ${String(e)}`, "error");
  }
}

/** Stop a session after the app's usual confirmation. Its conversation is kept. */
export async function stopSessionAsked(projectId: string, sessionId: string, name: string): Promise<void> {
  const yes = await confirmDialog(`Stop "${name}"? Its agent and shells end now. The conversation is kept, and opening the session starts it again.`);
  if (!yes) return;
  try {
    await useStore.getState().stopSession(projectId, sessionId);
  } catch (e) {
    useStore.getState().pushToast(`Could not stop ${name}: ${String(e)}`, "error");
  }
}

/** Go to the session's own page. Opening a stopped or parked session starts it. */
export function openSession(projectId: string, sessionId: string): void {
  useStore.getState().selectSession(projectId, sessionId);
}

/**
 * Open Conduit's New Session dialog for a project. The sidebar's project row owns that
 * dialog, so it is asked for by name (`pendingCommand`), and the project is selected
 * first: a selected project's row is always drawn. A row that still is not drawn (inside
 * a closed product) never takes the command; it is dropped then, so it cannot open a
 * dialog later, out of nowhere.
 */
export function askForNewSession(projectId: string, conductor = false): void {
  const st = useStore.getState();
  if (st.sidebarCollapsed) st.toggleSidebar();
  st.selectProject(projectId);
  st.sendCommand({ kind: "new-session", projectId, conductor });
  setTimeout(() => {
    const pending = useStore.getState().pendingCommand;
    if (pending?.kind === "new-session" && pending.projectId === projectId) useStore.getState().clearCommand();
  }, 500);
}

/** Open the sidebar's add-project picker. */
export function askForNewProject(): void {
  const st = useStore.getState();
  if (st.sidebarCollapsed) st.toggleSidebar();
  st.sendCommand({ kind: "add-project" });
}

/**
 * Mark a finished session seen without opening it. Never sooner than the done-holdoff:
 * until then the status must still read `done`, or a late tool hook from the finished
 * turn would be taken for a new turn and the session would show as working forever
 * (statusRules.holdsOffWorking). `markSeen` itself does nothing if a new turn began.
 */
export function markSeenAfterHoldoff(sessionId: string): void {
  const at = useStore.getState().live[sessionId]?.updatedAt ?? 0;
  const wait = at + DONE_HOLDOFF_MS - Date.now();
  if (wait <= 0) return useStore.getState().markSeen(sessionId);
  setTimeout(() => useStore.getState().markSeen(sessionId), wait);
}
