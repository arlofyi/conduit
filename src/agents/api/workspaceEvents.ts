import {
  API_PREFIX,
  routes,
  type DirectChatsResponse,
  type MessagesResponse,
  type StreamEvent,
  type WorkspaceSignal,
} from "@rooms/shared";
import { useEffect, useState } from "react";
import { useSWRConfig, type Cache, type ScopedMutator } from "swr";
import {
  addArtifact,
  appendStep,
  replaceStep,
  editDirectChat,
  editDirectChatLead,
  editRoomMember,
  removeMessage,
  upsertMessage,
} from "./cacheUpdates";
import { repliedWhileAway } from "./awayReplies";
import { foldBrowserNotice } from "./browserLive";
import { openEventStream } from "./eventStream";
import { clearJoinProgress, setJoinProgress } from "./liveJoining";
import { applyDelta, clearLiveText } from "./liveText";
import { streamOpened, terminalFrame } from "./terminalFrames";
import { replyArrived } from "./unread";

/**
 * The live half of the data layer. One event stream stays open for the whole
 * app, and every event on it is folded into the same caches the query hooks
 * read. A component never listens for events itself: it reads a cache, and
 * the cache changes underneath it.
 */

export type Connection = "connecting" | "live" | "reconnecting";

/** Mount once, near the root. Returns the state of the connection to the sidecar. */
export function useWorkspaceEvents(enabled = true): Connection {
  const { mutate, cache } = useSWRConfig();
  const [connection, setConnection] = useState<Connection>("connecting");

  useEffect(() => {
    // Conduit can switch agents off: then there is no engine to listen to, and a stream
    // that keeps trying to open would only start it again.
    if (!enabled) return;
    // The chats as they were when the stream dropped, to find replies its gap swallowed (awayReplies.ts).
    let chatsAtDrop: DirectChatsResponse["directChats"] | undefined;
    let isUp = false;
    return openEventStream(routes.events(), {
      onEvent: (data) => foldEvent(JSON.parse(data) as StreamEvent, mutate, cache),
      onOpen: (again) => {
        isUp = true;
        setConnection("live");
        // Events sent while we were away are gone. Refetch what they would have changed.
        if (again) void mutate(isConversationData);
        if (again) {
          const before = chatsAtDrop;
          void mutate<DirectChatsResponse>(routes.directChats()).then((fresh) => {
            for (const id of repliedWhileAway(before, fresh?.directChats)) replyArrived(id);
          });
        }
      },
      onDrop: () => {
        // Only the first drop of a gap: a retry that fails again must not move the mark forward.
        if (isUp) chatsAtDrop = (cache.get(routes.directChats())?.data as DirectChatsResponse | undefined)?.directChats;
        isUp = false;
        setConnection("reconnecting");
      },
    });
  }, [mutate, cache, enabled]);

  return connection;
}

function isConversationData(key: unknown): boolean {
  return (
    typeof key === "string" &&
    (key.includes("/conversations/") || key === routes.rooms() || key === routes.directChats())
  );
}

/** What each signal makes stale: every cached read whose route starts with one of these. */
const STALE_AFTER: Record<WorkspaceSignal["type"], string[]> = {
  "tasks.changed": [`${API_PREFIX}/tasks`],
  "docs.changed": [`${API_PREFIX}/docs`],
  "sessions.changed": [`${API_PREFIX}/sessions`, `${API_PREFIX}/timeline`, `${API_PREFIX}/now`, routes.activity()],
  "settings.changed": [`${API_PREFIX}/settings`],
  "schedules.changed": [`${API_PREFIX}/schedules`, `${API_PREFIX}/now`],
  // An agent's memory is read under its own route.
  "memory.changed": [`${API_PREFIX}/agents/`],
};

function refetch(mutate: ScopedMutator, prefixes: string[]): void {
  void mutate((key) => typeof key === "string" && prefixes.some((prefix) => key.startsWith(prefix)));
}

/** Applies one event to the caches. Exported for tests. */
export function foldEvent(event: StreamEvent, mutate: ScopedMutator, cache: Cache): void {
  switch (event.type) {
    case "stream.opened":
      streamOpened(event.streamId);
      return;

    case "terminal.frame":
      terminalFrame(event.sessionId, event.frame);
      return;

    case "browser.state":
    case "browser.frame":
    case "browser.pointer":
      foldBrowserNotice(event, mutate);
      return;

    case "tasks.changed":
    case "docs.changed":
    case "sessions.changed":
    case "settings.changed":
    case "schedules.changed":
    case "memory.changed":
      refetch(mutate, STALE_AFTER[event.type]);
      return;

    case "message.created":
      upsertMessage(mutate, event.message);
      editDirectChat(mutate, event.conversationId, { lastActivityAt: event.message.createdAt });
      return;

    case "message.delta": {
      const known = cachedBody(cache, event.conversationId, event.messageId);
      const result = applyDelta(event.messageId, event.offset, event.text, known);

      // We joined this reply partway through. The sidecar has the text we missed.
      if (result === "gap") void mutate(routes.messages(event.conversationId));
      return;
    }

    case "message.settled":
      upsertMessage(mutate, event.message);
      clearLiveText(event.message.id);
      // A finished reply somewhere you are not looking marks that conversation in the sidebar.
      if (event.message.authorKind === "lead" && event.message.status === "complete") replyArrived(event.message.conversationId);
      return;

    case "message.removed":
      removeMessage(mutate, event.conversationId, event.messageId);
      return;

    case "artifact.created":
      addArtifact(mutate, event.artifact);
      return;

    case "message.step":
      appendStep(mutate, event.conversationId, event.messageId, event.step);
      return;

    case "message.step_changed":
      replaceStep(mutate, event.conversationId, event.messageId, event.index, event.step);
      return;

    case "lead.joining":
      setJoinProgress(event.conversationId, event.projectId, event.progress);
      return;

    case "lead.status":
      // Any new status means the joining it was reporting on is over, or starting afresh.
      clearJoinProgress(event.conversationId, event.projectId);
      // The conversation is a project room or a common room. Only the matching cache changes.
      editDirectChatLead(mutate, event.conversationId, event.projectId, event.status);
      editRoomMember(mutate, event.conversationId, event.projectId, event.status);
      return;
  }
}

function cachedBody(cache: Cache, conversationId: string, messageId: string): string {
  const cached = cache.get(routes.messages(conversationId))?.data as MessagesResponse | undefined;
  // A reply being written is among the last few, so it is looked for from the end.
  return cached?.messages.findLast((message) => message.id === messageId)?.body ?? "";
}
