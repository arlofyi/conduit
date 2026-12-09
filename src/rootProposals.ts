// Pending decisions: work root chat proposed, waiting on the human. Shapes mirror the
// Rust `pending-decision` event and `list_pending_decisions` exactly — one payload,
// whether it arrived live or as a catch-up on mount.

export interface PendingDecision {
  id: string;
  chatId: string;
  projectId: string;
  projectName: string;
  task: string;
  kind?: string | null;
  agent?: string | null;
  model?: string | null;
  createdAt: number;
}

/** Newest first, deduped by id — the live event and the mount-time list overlap. */
export function addDecision(
  list: PendingDecision[],
  d: PendingDecision,
): PendingDecision[] {
  return [d, ...list.filter((x) => x.id !== d.id)];
}

export function removeDecision(list: PendingDecision[], id: string): PendingDecision[] {
  return list.filter((x) => x.id !== id);
}

/** Where the app must go once a card is approved, and what to tell the user.
 *
 * Approving is the only step that starts real work, and until it navigated, it started
 * nothing: `Terminal.tsx`'s eager spawn is gated on `projectId === selectedProjectId`,
 * and root chat is global, so the approved project is routinely NOT the selected one.
 * "Start it" then looked inert, and because `pendingPrompts` is runtime-only, quitting
 * before opening that project left the session alive with its brief gone — it would
 * later spawn with no task at all.
 *
 * The project is the CARD's, never whatever happens to be selected; that is the whole
 * point, and it is why this is a named rule with a test rather than a line in the store.
 * Navigating away from the chat is deliberate: approving is an explicit user action, so
 * following it to the work is coherent — the toast says which project, because the jump
 * is otherwise unexplained.
 */
export function approvalFocus(
  d: Pick<PendingDecision, "projectId" | "projectName">,
  /** Whether this window lists the card's project. A card lives a day, so the profile can
   *  have been switched since it was raised; its project is then hidden here. */
  listedHere = true,
): {
  projectId: string;
  /** False: stay where you are. Navigating would land on a project the sidebar does not
   *  show. The session still starts (the headless starter needs no page). */
  navigate: boolean;
  toast: string;
} {
  return {
    projectId: d.projectId,
    navigate: listedHere,
    toast: listedHere
      ? `Started work in ${d.projectName}.`
      : `Started work in ${d.projectName}, which belongs to another profile. Switch to that profile to see the session.`,
  };
}

/** One-line card title: the brief, clipped on a word boundary. */
export function summarize(task: string, max = 80): string {
  const flat = task.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > 20 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** How much of a brief a card shows before "Show all". */
export const BRIEF_PREVIEW_CHARS = 220;

/** The brief as a card draws it. Collapsed, a long brief is clipped to one flat line with
 *  a way to see the rest; expanded (or short), it is the whole text with its own line
 *  breaks, because approving starts a session that runs every word of it. */
export function briefView(
  task: string,
  expanded: boolean,
  max = BRIEF_PREVIEW_CHARS,
): { text: string; canToggle: boolean } {
  const whole = task.trim();
  const short = summarize(whole, max);
  const canToggle = short !== whole.replace(/\s+/g, " ");
  return { text: expanded || !canToggle ? whole : short, canToggle };
}

/** What a refused approve means for its card.
 *
 * Rust refuses for good when the proposal is gone ("unknown proposal": expired after a
 * day, or Conduit was restarted) or was answered elsewhere ("already answered": a phone,
 * another window). Putting such a card back offered a button that could only fail again.
 * Any other failure (the project is gone, a session could not be created) may pass on a
 * retry, so the card stays. */
export function approveFailure(error: string): { gone: boolean; toast: string } {
  const e = error.toLowerCase();
  if (e.includes("already answered")) {
    return { gone: true, toast: "That request was already answered, so nothing was started." };
  }
  if (e.includes("unknown proposal")) {
    return {
      gone: true,
      toast:
        "That request is no longer open (a request expires after a day), so nothing was started. Ask the room again.",
    };
  }
  return { gone: false, toast: `Could not start that work: ${error}` };
}
