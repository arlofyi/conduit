import { useSyncExternalStore } from "react";

/**
 * Which conversations have a reply you have not seen.
 *
 * A reply that lands in the conversation you are looking at is seen. One
 * that lands anywhere else marks its conversation, and the mark is cleared
 * when you open it. Marks are kept across restarts, so a report an agent
 * wrote on a schedule is still marked when you come back.
 *
 * It lives beside the caches and outside React's state for the reason the
 * live text does (liveText.ts): the event stream changes it from outside any
 * component, and only the rows it concerns should redraw.
 */
const KEY = "rooms.unread";

const unread = new Set<string>(read());
const listeners = new Set<() => void>();
/** The conversation on screen. A reply to it is seen as it arrives. */
let openId: string | null = null;

function read(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

function changed(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...unread]));
  } catch {
    // Storage is unavailable. Marks last until the app is closed.
  }
  for (const onChange of listeners) onChange();
}

/** Called when a lead's reply has settled in a conversation. */
export function replyArrived(conversationId: string): void {
  // With the window in the background you are not looking at it, whatever is open in it.
  const looking = conversationId === openId && document.visibilityState === "visible" && document.hasFocus();
  if (looking || unread.has(conversationId)) return;

  unread.add(conversationId);
  changed();
}

/** Says which conversation is on screen, or null when none is. Opening one reads it. */
export function conversationOpened(conversationId: string | null): void {
  openId = conversationId;
  if (conversationId && unread.delete(conversationId)) changed();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** True while a conversation has a reply you have not seen. */
export function useIsUnread(conversationId: string): boolean {
  return useSyncExternalStore(subscribe, () => unread.has(conversationId));
}
