// Root chat pure logic: the ChatItem shapes mirror what Rust emits — both the live
// stream (root-chat-item events) and history replay (root_chat_history) produce items
// via the same transcript::parse_line, so the frontend has exactly one item type.

import { schemeOf } from "./markdown";
import type { ChatScope } from "./rootChatOptions";

export type ChatItem =
  | { kind: "bubble"; role: "user" | "assistant"; text: string }
  | { kind: "event"; event: string; label: string; mono?: string | null }
  | { kind: "usage"; [k: string]: unknown };

export interface RootChat {
  id: string;
  title: string;
  accountId?: string | null;
  createdAt: number;
  /** Profile this chat is visible under (sidebar filter); absent/null = Default. */
  profileId?: string | null;
  /** Which agent runs the turns; absent = "claude". Fixed per chat. */
  agent?: string;
  model?: string;
  effort?: string;
  research?: boolean;
  mcps?: string[];
  /** Which projects it is about; absent/null = every project. */
  scope?: ChatScope | null;
}

/** The header's one-line summary of a chat's non-default options ("" when all default). */
export function chatOptionsLabel(c: Pick<RootChat, "agent" | "model" | "effort" | "research">): string {
  const parts: string[] = [];
  if (c.agent === "antigravity") parts.push("Antigravity");
  if (c.model) parts.push(c.model);
  if (c.effort) parts.push(`${c.effort} effort`);
  if (c.research) parts.push("deep research");
  return parts.join(" · ");
}

export function appendItem(items: ChatItem[] | undefined, item: ChatItem): ChatItem[] {
  return [...(items ?? []), item];
}

/** Only bubbles and events render as rows: RootChatView draws nothing else. Usage records
 *  ride the same stream for future meters, and `parse_line` emits the full transcript kind
 *  set (tasks, commands, notes, …) -- counting those as shown would hide the home state
 *  behind rows that never paint. */
export function isRenderable(item: ChatItem): boolean {
  return item.kind === "bubble" || item.kind === "event";
}

export function canSend(text: string, running: boolean): boolean {
  return !running && text.trim().length > 0;
}

/** Time-of-day greeting for the HQ home state (vault-chat convention). */
export function greeting(hour: number): string {
  if (hour < 5) return "Up late";
  if (hour < 12) return "Morning";
  if (hour < 17) return "Afternoon";
  if (hour < 22) return "Evening";
  return "Night owl";
}

/** Compact relative time for the recent-chats list. `createdAt` is unix SECONDS
 *  (the Rust store's convention); `now` is Date.now() milliseconds. */
export function relativeTime(createdAt: number, now: number): string {
  const sec = Math.round(now / 1000 - createdAt);
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)}h ago`;
  if (sec < 604800) return `${Math.round(sec / 86400)}d ago`;
  return new Date(createdAt * 1000).toLocaleDateString();
}

/** What a click on a link in a room's reply does. Every click is intercepted (an anchor
 *  that reaches the webview navigates the whole app away); this only says which answer
 *  the person gets. A room is not in a project, so a relative or file link has nothing to
 *  resolve against: `"file"` is told so instead of doing nothing in silence. */
export function roomLinkKind(href: string): "web" | "anchor" | "file" | "none" {
  const h = href.trim();
  if (!h) return "none";
  if (h.startsWith("#")) return "anchor";
  const scheme = schemeOf(h);
  if (scheme === "http" || scheme === "https" || scheme === "mailto") return "web";
  return "file";
}

/** Whether a turn that just ended (a reply, or a failure) leaves its room marked unread:
 *  only when that room is not the page in front. `viewing` is the room the route shows,
 *  null on every other page. */
export function leavesUnread(viewing: string | null, chatId: string): boolean {
  return viewing !== chatId;
}

/** `unread` with `chatId` marked. Returns the same object when nothing changes, so a
 *  store subscriber is not woken for no reason. */
export function markUnread(unread: Record<string, true>, chatId: string): Record<string, true> {
  return unread[chatId] ? unread : { ...unread, [chatId]: true };
}

/** `unread` without `chatId`; the same object when it was not marked. */
export function clearUnread(unread: Record<string, true>, chatId: string): Record<string, true> {
  if (!unread[chatId]) return unread;
  const { [chatId]: _gone, ...rest } = unread;
  return rest;
}

/** What `root-chat-done` carries: Claude's `result` line, or `stopped` when the person
 *  pressed Stop (Rust then sends no error). */
export interface TurnDone {
  stopped?: boolean;
  isError?: boolean;
  result?: string;
}

/** The line a finished turn adds to the thread, or null for none (the usual case: the
 *  reply itself is the ending).
 *  - Stopped by the person: "stopped", so the thread does not just go quiet.
 *  - Ended with an error and NO assistant text since the last message: the error, or the
 *    turn would show nothing at all. When the agent did write something, that text is
 *    how it reported the error and repeating it would say it twice. */
export function doneNotice(items: ChatItem[] | undefined, done: TurnDone): string | null {
  if (done.stopped) return "stopped";
  if (!done.isError) return null;
  const list = items ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    const it = list[i];
    if (it.kind !== "bubble") continue;
    if (it.role === "assistant") return null;
    break;
  }
  const why = (done.result ?? "").trim();
  return `error: ${why || "the turn ended without a reply"}`;
}

/** The line shown when a room starts another room (`chat_fork`). A new row appearing in
 *  the sidebar, already spending a turn, with no word on where it came from reads as a
 *  bug; `parentTitle` is absent when this window does not list the parent. */
export function forkNotice(parentTitle: string | undefined, title: string): string {
  const who = parentTitle ? `"${parentTitle}"` : "A room";
  return `${who} started a new room: "${title}". It keeps the same projects and settings.`;
}

/**
 * What opening a room does with the transcript it just read. The transcript is the truth
 * for a room at rest, so it replaces what is held. While a turn is running it can be
 * BEHIND the window: the lines streamed so far (and, for an Antigravity room's first turn,
 * the person's own message) are not in it yet, and replacing would make them vanish until
 * the turn ends. So a running room keeps what it holds unless the read has at least as much.
 */
export function historyOnOpen<T>(held: readonly T[] | undefined, read: readonly T[], running: boolean): readonly T[] {
  if (running && held && held.length > read.length) return held;
  return read;
}
