import { DEFAULT_SETTINGS } from "@rooms/shared";
import type { StartSession } from "../conduit/startSession";
import { createSessions, type Sessions } from "./sessions";
import type { Terminals } from "./terminal";

/**
 * For tests: the session registry over a Conduit state file on disk, with
 * nothing hosted by Rooms. Starting goes to `startInConduit`, and typing to
 * `typed`, so a test can see both without a terminal existing.
 */
export function sessionsInConduit(
  conduitDataDir: string,
  startInConduit: StartSession = async () => undefined,
  typed: Array<{ sessionId: string; text: string }> = [],
): Sessions {
  const terminals: Terminals = {
    read: async () => ({ running: false, cols: 0, rows: 0, cursor: { x: 0, y: 0 }, screen: "" }),
    sendMessage: async (sessionId, text) => void typed.push({ sessionId, text }),
    sendInput: async () => undefined,
  };

  return createSessions({
    hosted: {
      list: async () => [],
      get: () => null,
      start: unsupported,
      stop: unsupported,
      resume: unsupported,
      rename: unsupported,
      keepRunning: unsupported,
      stopIdle: async () => undefined,
      stopIdleIn: async () => 0,
      remove: unsupported,
      hear: () => null,
    },
    conduitDataDir,
    startInConduit,
    terminals: { rooms: terminals, conduit: terminals },
    settings: () => ({ ...DEFAULT_SETTINGS, sessions: { ...DEFAULT_SETTINGS.sessions, host: "conduit" } }),
  });
}

function unsupported(): never {
  throw new Error("This test hosts no sessions in Rooms.");
}
