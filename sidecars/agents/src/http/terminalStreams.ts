import { newId, type StreamEvent, type TerminalFrame } from "@rooms/shared";
import type { LiveTerminals, TerminalSize, TerminalViewer } from "../sessions/liveTerminal";

/**
 * Live terminals, carried on the event stream each window already has open.
 *
 * A browser allows a page only a handful of connections to one server. If
 * every open terminal held one of its own, a few terminals side by side
 * would starve the rest of the app. So a window says which sessions it wants
 * to watch, and their frames arrive on its one stream, marked with whose they are.
 */
export interface TerminalStreams {
  /** Registers a window's event stream. Closing it ends everything that window was watching. */
  open(send: (event: StreamEvent) => void): { id: string; close(): void };
  /** Starts sending a session's terminal down a stream. Watching again starts over, with a fresh screen. */
  watch(streamId: string, sessionId: string, size: TerminalSize): boolean;
  unwatch(streamId: string, sessionId: string): void;
}

interface OpenStream {
  send: (event: StreamEvent) => void;
  viewers: Map<string, TerminalViewer>;
}

export function createTerminalStreams(live: LiveTerminals): TerminalStreams {
  const streams = new Map<string, OpenStream>();

  function unwatch(streamId: string, sessionId: string): void {
    const stream = streams.get(streamId);
    stream?.viewers.get(sessionId)?.close();
    stream?.viewers.delete(sessionId);
  }

  return {
    open(send) {
      const id = newId("event");
      const stream: OpenStream = { send, viewers: new Map() };
      streams.set(id, stream);

      return {
        id,
        close() {
          for (const viewer of stream.viewers.values()) viewer.close();
          streams.delete(id);
        },
      };
    },

    watch(streamId, sessionId, size) {
      const stream = streams.get(streamId);
      if (!stream) return false;

      unwatch(streamId, sessionId);
      const forward = (frame: TerminalFrame) => stream.send({ type: "terminal.frame", sessionId, frame });
      stream.viewers.set(sessionId, live.watch(sessionId, size, forward));
      return true;
    },

    unwatch,
  };
}
