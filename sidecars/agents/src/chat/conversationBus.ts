import type { BrowserNotice, ConversationEvent, StreamEvent, WorkspaceSignal } from "@rooms/shared";

/**
 * Carries live events from whatever changes a conversation to whoever is
 * watching. The chat service publishes. The SSE route subscribes.
 * Nothing is buffered: a view that connects late loads history over HTTP.
 */
export interface ConversationBus {
  publish(conversationId: string, event: ConversationEvent): void;
  /** Says that something outside any conversation changed: the tasks, the sessions, the settings. */
  signal(type: WorkspaceSignal["type"]): void;
  /** Says something about the in-app browser to every open window. */
  notice(event: BrowserNotice): void;
  /** Returns the function that ends the subscription. */
  subscribe(listener: Listener): () => void;
}

type Listener = (event: StreamEvent) => void;

export function createConversationBus(): ConversationBus {
  const listeners = new Set<Listener>();

  return {
    publish(conversationId, event) {
      for (const listener of listeners) listener({ ...event, conversationId });
    },

    signal(type) {
      for (const listener of listeners) listener({ type });
    },

    notice(event) {
      for (const listener of listeners) listener(event);
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
