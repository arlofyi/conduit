import type { DirectChat } from "@rooms/shared";

/**
 * Which chats got a reply while the event stream was down. Pure.
 *
 * The unread mark is set from `message.settled` as it arrives (workspaceEvents.ts). An
 * event sent while the stream was down is gone, so a scheduled report that finished in
 * that gap was fetched again on reconnect and never marked. This compares the chats as
 * they were when the stream dropped with the chats as they are when it is back:
 *
 *   - something was said there since (its last activity moved), or
 *   - the agent was writing then and has finished now.
 *
 * Either way there is something the person has not seen there. `replyArrived` still
 * decides whether the chat is on screen and seen.
 */
export type ChatThen = Pick<DirectChat, "id" | "lastActivityAt" | "leadStatus">;

export function repliedWhileAway(before: readonly ChatThen[] | undefined, after: readonly ChatThen[] | undefined): string[] {
  // Without both sides nothing can be compared, and a guess would mark every chat.
  if (!before || !after) return [];
  const then = new Map(before.map((chat) => [chat.id, chat]));

  return after
    .filter((chat) => {
      const was = then.get(chat.id);
      // A chat that did not exist then is new: its first message, if any, was not seen.
      if (!was) return chat.lastActivityAt !== null;
      const moved = chat.lastActivityAt !== null && (was.lastActivityAt === null || chat.lastActivityAt > was.lastActivityAt);
      const finished = (was.leadStatus === "speaking" || was.leadStatus === "joining") && chat.leadStatus === "listening";
      return moved || finished;
    })
    .map((chat) => chat.id);
}
