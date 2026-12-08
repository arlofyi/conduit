import type { SessionTerminal } from "@rooms/shared";
import { hexBytes, type Tmux } from "./tmux";

/**
 * A session's terminal: reading its screen, and typing into it. Every
 * session lives in tmux, and tmux lets another process do both from the
 * outside.
 *
 * None of this attaches to the session. Reading uses `capture-pane`. Typing
 * uses `paste-buffer` and `send-keys`, which the program in the terminal sees
 * exactly as if you had typed there. That matters for Conduit's sessions: an
 * attached client would share its window size with Conduit and resize the
 * terminal you are working in.
 */
export interface Terminals {
  read(sessionId: string): Promise<SessionTerminal>;
  /** Sends a whole message to the session's agent and submits it. */
  sendMessage(sessionId: string, text: string, imagePaths?: readonly string[]): Promise<void>;
  /** Sends keystrokes exactly as a terminal would: arrows, Escape and Ctrl combinations included. */
  sendInput(sessionId: string, data: string): Promise<void>;
}

/** How far back to read, in lines above the visible screen. */
const HISTORY_LINES = 400;

const NOT_RUNNING: SessionTerminal = {
  running: false,
  cols: 0,
  rows: 0,
  cursor: { x: 0, y: 0 },
  screen: "",
};

export class SessionNotRunningError extends Error {
  constructor() {
    super("This session is not running, so there is nothing to type into.");
    this.name = "SessionNotRunningError";
  }
}

const IMAGE_SETTLE_MS = 250;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The terminals of one tmux server. `nameOf` is how that server's owner names a session. */
export function createTerminals(tmux: Tmux, nameOf: (sessionId: string) => string): Terminals {
  /** Pastes text the way a terminal does, so the program in it can tell a paste from typing. */
  async function paste(target: string, text: string): Promise<void> {
    const buffer = `rooms-${process.pid}`;

    await tmux.runWithInput(["load-buffer", "-b", buffer, "-"], text);
    // -p pastes in bracketed mode, -d deletes the buffer once pasted.
    await tmux.run(["paste-buffer", "-p", "-d", "-b", buffer, "-t", target]);
  }

  return {
    async read(sessionId) {
      const target = nameOf(sessionId);

      try {
        const [layout, screen] = await Promise.all([
          tmux.run(["display-message", "-p", "-t", target, "#{pane_width} #{pane_height} #{cursor_x} #{cursor_y}"]),
          // -e keeps colors, -J rejoins lines the terminal wrapped, -S reaches back into history.
          tmux.run(["capture-pane", "-p", "-e", "-J", "-S", `-${HISTORY_LINES}`, "-t", target]),
        ]);

        const [cols = 0, rows = 0, x = 0, y = 0] = layout.trim().split(" ").map(Number);

        // The capture ends with a newline after the last screen line. Kept, it would
        // push everything up one row and put the cursor on the wrong line.
        return { running: true, cols, rows, cursor: { x, y }, screen: screen.replace(/\r?\n$/, "") };
      } catch {
        // No such tmux session, no tmux server, or no tmux at all: either way there is no terminal to show.
        return NOT_RUNNING;
      }
    },

    /**
     * The text goes in as a bracketed paste, so the agent receives a message
     * with several lines as one message. Typed key by key, the first newline
     * would submit it early.
     */
    async sendMessage(sessionId, text, imagePaths = []) {
      const target = nameOf(sessionId);

      try {
        // Each picture is its own paste. Claude Code attaches an image when what was pasted is the path of
        // one, and takes a moment to read the file, so it is given that moment before the next thing arrives.
        for (const path of imagePaths) {
          await paste(target, path);
          await pause(IMAGE_SETTLE_MS);
          // A typed space keeps one picture apart from the next, and from the words that follow.
          await tmux.run(["send-keys", "-t", target, "-l", " "]);
        }
        if (text) await paste(target, text);

        await tmux.run(["send-keys", "-t", target, "Enter"]);
      } catch {
        throw new SessionNotRunningError();
      }
    },

    async sendInput(sessionId, data) {
      const bytes = hexBytes(data);
      if (bytes.length === 0) return;

      try {
        await tmux.run(["send-keys", "-t", nameOf(sessionId), "-H", ...bytes]);
      } catch {
        throw new SessionNotRunningError();
      }
    },
  };
}
