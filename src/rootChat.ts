// Root chat pure logic: the ChatItem shapes mirror what Rust emits — both the live
// stream (root-chat-item events) and history replay (root_chat_history) produce items
// via the same transcript::parse_line, so the frontend has exactly one item type.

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
