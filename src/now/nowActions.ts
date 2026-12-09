import { explain } from "../tell";
import { findSession, useStore } from "../store";
import { replyRefusal } from "../nowList";
import { sendToSession as sendShared } from "../sessionSend";
import { confirmDialog } from "../confirmDialog";
import { DONE_HOLDOFF_MS } from "../statusRules";

export type SendResult =
  | { ok: true; started: boolean }
  | { ok: false; reason: string; canStart: boolean };

const refuse = (reason: string, canStart = false): SendResult => ({ ok: false, reason, canStart });

/**
 * Send text to a session as the person, from the Now page. It goes through the shared
 * `sendToSession` (`src/sessionSend.ts`), the one function the rich session view uses too,
 * so a reply from here and a message from there cannot behave differently. The Now page
 * adds one refusal of its own (`replyRefusal`). Nothing is dropped silently: a message
 * that did not reach the agent stays in the box with the reason.
 */
export async function sendToSession(sessionId: string, text: string): Promise<SendResult> {
  const st = useStore.getState();
  const found = findSession(st.projects, sessionId);
  if (!found) return refuse("This session no longer exists. Your message was not sent.");
  const stopped = found.session.stopped ?? false;
  const refusal = replyRefusal({ ended: !stopped && st.live[sessionId]?.ended });
  if (refusal) return refuse(refusal);
  const result = await sendShared(sessionId, text);
  if (result.ok) return { ok: true, started: result.how === "started" };
  return refuse(result.message, result.reason === "start-failed");
}

/** Start a stopped or parked session where it sits: nothing is selected or navigated. */
export async function startSession(sessionId: string): Promise<void> {
  const st = useStore.getState();
  const found = findSession(st.projects, sessionId);
  if (!found) return st.pushToast("That session no longer exists.", "error");
  try {
    await st.requestSessionStart(found.project.id, sessionId);
  } catch (e) {
    st.pushToast(explain(`start ${found.session.name}`, e, "now-start"), "error");
  }
}

/** Stop a session after the app's usual confirmation. Its conversation is kept. */
export async function stopSessionAsked(projectId: string, sessionId: string, name: string): Promise<void> {
  const yes = await confirmDialog(`Stop "${name}"? Its agent and shells end now. The conversation is kept, and opening the session starts it again.`);
  if (!yes) return;
  try {
    await useStore.getState().stopSession(projectId, sessionId);
  } catch (e) {
    useStore.getState().pushToast(explain(`stop ${name}`, e, "now-stop"), "error");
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
