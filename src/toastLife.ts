/**
 * How long a toast stays. One that offers something to press stays longer: four seconds is
 * enough to read a line, not to read it and reach a button. An error and a long message
 * stay longer still. Pure.
 */
export const TOAST_MS = 4000;
export const TOAST_WITH_ACTION_MS = 9000;

/** An error stays at least this long: it usually says what to do next. */
export const TOAST_ERROR_MS = 10000;
/** No toast stays longer than this by itself; a click dismisses any toast at once. */
export const TOAST_MAX_MS = 20000;
/** Reading time: a base, plus this much per word. */
const READ_BASE_MS = 1500;
const READ_PER_WORD_MS = 350;

/** How long `body` takes to read. */
export function readingMs(body: string): number {
  const words = body.trim().split(/\s+/).filter(Boolean).length;
  return READ_BASE_MS + words * READ_PER_WORD_MS;
}

/**
 * A toast stays for the longest of: the plain time, the time a button needs, the time an
 * error needs, and the time its own text takes to read. The 37-word "couldn't reopen its
 * previous conversation ... run /resume" message used to be gone in four seconds.
 */
export function toastLifeMs(hasAction: boolean, kind: "info" | "error" = "info", body = ""): number {
  const want = Math.max(
    hasAction ? TOAST_WITH_ACTION_MS : TOAST_MS,
    kind === "error" ? TOAST_ERROR_MS : 0,
    body ? readingMs(body) : 0,
  );
  return Math.min(want, TOAST_MAX_MS);
}
