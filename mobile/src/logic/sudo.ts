/**
 * "sudo for sessions" (a Linux computer): requests waiting to be unlocked, as this phone sees
 * them. The computer pushes `sudoPending {items}` once trusted, then `sudoAdded` /
 * `sudoResolved`; an answer (`sudoUnlock`) is acked with `sudoResult`. These are their own
 * frames, not `pending` items, so a released phone that does not know them ignores them.
 *
 * The password is never part of this state: the card holds it in its own input only until
 * it is sent, and nothing here is written to the offline cache or the diag log.
 */

export type SudoItem = {
  id: string;
  sessionId: string;
  projectName: string;
  /** the command's name only */
  command: string;
  /** nothing unlocked yet: the card asks for the password; else Allow/Deny */
  needsPassword: boolean;
  createdMs: number;
};

export interface SudoState {
  items: SudoItem[];
  /** an answer is on its way for these ids */
  sending: Record<string, true>;
  /** the computer refused our answer (a wrong password), and the request still waits */
  errors: Record<string, string>;
  /** set aside with "Not now": still waiting on the computer, no longer over the screen */
  later: Record<string, true>;
}

export const emptySudo: SudoState = { items: [], sending: {}, errors: {}, later: {} };

export type SudoEvent =
  | { t: "snapshot"; items: unknown }
  | { t: "added"; item: unknown }
  | { t: "resolved"; id: string }
  | { t: "sent"; id: string }
  /** the link to the computer is gone: nothing here can be answered, and what is still
   * waiting comes back in the next connection's `sudoPending` snapshot */
  | { t: "offline" }
  /** "Not now" (and Android's back): take the request off the screen without answering it */
  | { t: "later"; id: string }
  /** bring back the requests set aside */
  | { t: "review" }
  | { t: "result"; id: string; ok: boolean; error?: string };

/** One wire item, or null when it is not one. A private session's request is never pushed. */
export function sudoItemOf(w: unknown): SudoItem | null {
  if (!w || typeof w !== "object") return null;
  const o = w as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.sessionId !== "string") return null;
  if (o.private === true) return null;
  return {
    id: o.id,
    sessionId: o.sessionId,
    projectName: typeof o.projectName === "string" ? o.projectName : "A project",
    command: typeof o.command === "string" ? o.command : "",
    needsPassword: o.needsPassword !== false,
    createdMs: typeof o.createdMs === "number" ? o.createdMs : 0,
  };
}

function without<T>(r: Record<string, T>, id: string): Record<string, T> {
  if (!(id in r)) return r;
  const { [id]: _gone, ...rest } = r;
  return rest;
}

export function sudoReduce(s: SudoState, ev: SudoEvent): SudoState {
  switch (ev.t) {
    case "snapshot": {
      const items = (Array.isArray(ev.items) ? ev.items : []).map(sudoItemOf).filter((i): i is SudoItem => i !== null);
      items.sort((a, b) => a.createdMs - b.createdMs);
      // "Not now" lasts across a reconnect only for requests that are still the same ones.
      const later: Record<string, true> = {};
      for (const i of items) if (s.later[i.id]) later[i.id] = true;
      return { items, sending: {}, errors: {}, later };
    }
    case "added": {
      const item = sudoItemOf(ev.item);
      if (!item || s.items.some((i) => i.id === item.id)) return s;
      return { ...s, items: [...s.items, item].sort((a, b) => a.createdMs - b.createdMs) };
    }
    case "resolved":
      return {
        items: s.items.filter((i) => i.id !== ev.id),
        sending: without(s.sending, ev.id),
        errors: without(s.errors, ev.id),
        later: without(s.later, ev.id),
      };
    case "offline":
      // `later` is kept: the snapshot after the reconnect decides which of them still exist.
      return s.items.length === 0 && Object.keys(s.sending).length === 0 ? s : { items: [], sending: {}, errors: {}, later: s.later };
    case "later":
      return s.items.some((i) => i.id === ev.id) && !s.later[ev.id] ? { ...s, later: { ...s.later, [ev.id]: true } } : s;
    case "review":
      return Object.keys(s.later).length === 0 ? s : { ...s, later: {} };
    case "sent":
      return { ...s, sending: { ...s.sending, [ev.id]: true }, errors: without(s.errors, ev.id) };
    case "result":
      if (ev.ok) return { ...s, sending: without(s.sending, ev.id) };
      return {
        ...s,
        sending: without(s.sending, ev.id),
        errors: { ...s.errors, [ev.id]: ev.error || "The computer did not accept that." },
      };
  }
}

export function sudoTitle(i: SudoItem): string {
  return i.needsPassword ? `${i.projectName} needs sudo` : `Allow sudo for ${i.projectName}?`;
}

export function sudoHint(i: SudoItem): string {
  return i.needsPassword
    ? "Your password goes once to sudo on your computer and is not kept. sudo stays unlocked for this project until Conduit quits."
    : "sudo is already unlocked on your computer. This lets this project use it too, until Conduit quits.";
}

/** The request to put over the screen: the oldest one not set aside; none while not connected
 * (neither button could work, and the modal would cover Settings and Switch computer). */
export function sudoOnScreen(s: SudoState, ready: boolean): SudoItem | null {
  if (!ready) return null;
  return s.items.find((i) => !s.later[i.id]) ?? null;
}

/** How many requests wait behind "Not now" (the chip that brings them back); 0 while not connected. */
export function sudoSetAside(s: SudoState, ready: boolean): number {
  if (!ready) return 0;
  return s.items.filter((i) => s.later[i.id]).length;
}
