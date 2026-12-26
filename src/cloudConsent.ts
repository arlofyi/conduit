/**
 * A private session whose agent sends its work to a cloud model, or keeps a memory Conduit
 * cannot switch off, waits for the person before it starts (memory stage 3, the owner's
 * ruling). Rust refuses the spawn with `CLOUD_CONSENT_NEEDED` and marks the session
 * stopped; the window asks. Pure: no store, no Tauri.
 */

/** The same text as `store::CLOUD_CONSENT_NEEDED` in Rust (a test compares them). */
export const CLOUD_CONSENT_NEEDED = "This private session needs your yes before it starts.";

/** Rust's `StartReason`. */
export type StartReason = "cloudModel" | "ownMemory";

/** Whether a failed start is this refusal, whether it arrived as an Error or a string. */
export function isCloudConsentError(e: unknown): boolean {
  const text = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return text.includes(CLOUD_CONSENT_NEEDED);
}

/** The words of the question. One sentence per reason; the agent is named by its own label. */
export function consentQuestion(
  sessionName: string,
  agentLabel: string,
  reasons: StartReason[],
): { title: string; body: string; allow: string; later: string } {
  const parts: string[] = [];
  if (reasons.includes("cloudModel")) {
    parts.push(
      `This session is marked local only, but ${agentLabel} has no local model here, so its work goes to ${agentLabel}'s provider over the internet.`,
    );
  }
  if (reasons.includes("ownMemory")) {
    parts.push(
      `${agentLabel} keeps a memory of its own that Conduit cannot switch off, so what this session tells it may be remembered in its other sessions.`,
    );
  }
  parts.push("Conduit asks once for this session.");
  return {
    title: `Start “${sessionName}”?`,
    body: parts.join(" "),
    allow: "Start anyway",
    later: "Not now",
  };
}

/**
 * For this long after the question is drawn, a key press is not a yes: a stray Enter or
 * Space meant for the terminal underneath must never start a private session.
 */
export const YES_GUARD_MS = 1000;

/** Whether "Start anyway" pressed at `now` counts. `openedAt` null: not drawn yet. */
export function yesCounts(openedAt: number | null, now: number, fromKeyboard: boolean): boolean {
  if (openedAt === null) return false;
  return !fromKeyboard || now - openedAt >= YES_GUARD_MS;
}
