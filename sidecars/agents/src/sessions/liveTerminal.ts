import type { TerminalFrame } from "@rooms/shared";
import { hexBytes, type Tmux } from "./tmux";

/**
 * A terminal you watch as it happens, for the sessions Rooms hosts itself.
 *
 * tmux has a control mode: a client that, instead of drawing a screen,
 * reports everything a session prints as lines of text, and takes commands
 * the same way. It needs no pseudo-terminal, so the sidecar can run one over
 * plain pipes. Each open terminal view is one such client.
 *
 * A viewer first gets the whole screen as it stands, then every byte printed
 * after that. Both come through the same client, so tmux itself puts them in
 * order: nothing is shown twice and nothing is missed in between.
 */
export interface LiveTerminals {
  /** Starts watching. `onFrame` is called until `close()`, or until the session ends. */
  watch(sessionId: string, size: TerminalSize, onFrame: (frame: TerminalFrame) => void): TerminalViewer;
  /** Types into a session through a viewer that is already open on it. False when there is none. */
  typeThroughViewer(sessionId: string, data: string): boolean;
  /** The window a session is being watched in changed size. Its terminal follows. */
  resize(sessionId: string, size: TerminalSize): void;
}

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalViewer {
  close(): void;
}

/** How far back a new viewer can scroll, in lines above the visible screen. */
const HISTORY_LINES = 2_000;

const LAYOUT = "#{pane_width} #{pane_height} #{cursor_x} #{cursor_y} #{alternate_on}";

export function createLiveTerminals(tmux: Tmux, nameOf: (sessionId: string) => string): LiveTerminals {
  /** The open viewers of each session, as the function that sends a command through each. */
  const viewers = new Map<string, Set<(command: string) => void>>();

  return {
    watch(sessionId, size, onFrame) {
      const target = nameOf(sessionId);
      const output = coalesced((bytes) => onFrame({ type: "output", data: bytes.toString("base64") }));
      const client = controlClient(tmux, target, {
        onOutput: output.push,
        onExit() {
          output.flush();
          onFrame({ type: "closed" });
        },
      });

      // Sized first, so the screen that is read next is already the shape the viewer will draw it in.
      client.send(sizeCommand(size));
      client.send(`display-message -p -t ${target} '${LAYOUT}'`, (layout) => {
        const [cols = 0, rows = 0, x = 0, y = 0, alternate = 0] = (layout[0] ?? "").split(" ").map(Number);
        // A full-screen program has no history of its own: what is above it belongs to the shell underneath.
        const reach = alternate ? "" : ` -S -${HISTORY_LINES}`;

        client.send(`capture-pane -p -e${reach} -t ${target}`, (lines) => {
          // Anything printed before this point is already in the picture. Held back, it would be drawn twice.
          output.drop();
          onFrame({ type: "screen", cols, rows, cursor: { x, y }, text: lines.join("\r\n") });
        });
      });

      const send = (command: string) => client.send(command);
      const watching = viewers.get(sessionId) ?? new Set();
      viewers.set(sessionId, watching.add(send));

      return {
        close() {
          watching.delete(send);
          client.close();
        },
      };
    },

    typeThroughViewer(sessionId, data) {
      const [send] = viewers.get(sessionId) ?? [];
      if (!send || data.length === 0) return false;

      send(`send-keys -t ${nameOf(sessionId)} -H ${hexBytes(data).join(" ")}`);
      return true;
    },

    resize(sessionId, size) {
      for (const send of viewers.get(sessionId) ?? []) send(sizeCommand(size));
    },
  };
}

/** An agent redrawing its screen prints in hundreds of small pieces. Sent one by one they would swamp the stream. */
const FRAME_MS = 8;

/**
 * Gathers output into at most one frame every few milliseconds. The first
 * piece after a quiet spell goes at once, so the echo of a key you typed is
 * never held back (as Conduit's terminal does, pty.rs there).
 */
function coalesced(send: (bytes: Buffer) => void) {
  let held: Buffer[] = [];
  let closedUntil: ReturnType<typeof setTimeout> | null = null;

  function sendHeld(): void {
    closedUntil = null;
    if (held.length === 0) return;

    send(Buffer.concat(held));
    held = [];
    // Closed for one frame, so a burst that is still arriving is gathered rather than sent piecemeal.
    closedUntil = setTimeout(sendHeld, FRAME_MS);
  }

  return {
    push(bytes: Buffer): void {
      held.push(bytes);
      if (closedUntil === null) sendHeld();
    },

    /** Sends what is held now, and stops the clock. For the last output of a session that has ended. */
    flush(): void {
      sendHeld();
      if (closedUntil) clearTimeout(closedUntil);
      closedUntil = null;
    },

    drop(): void {
      held = [];
    },
  };
}

const sizeCommand = ({ cols, rows }: TerminalSize) => `refresh-client -C ${clamp(cols, 20, 500)}x${clamp(rows, 5, 300)}`;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value) || min));

// ---- The control protocol ----

interface ControlHandlers {
  onOutput: (bytes: Buffer) => void;
  onExit: () => void;
}

type Reply = (lines: string[]) => void;

const NEWLINE = 0x0a;
const ignoreReply: Reply = () => undefined;

/**
 * Speaks tmux's control protocol. Everything tmux says is a line:
 *
 *   %output %1 text    the session printed something
 *   %begin ... %end    the answer to a command, in the order the commands were sent
 *   %exit              the session is gone, or this client was detached
 *
 * Any other line is news Rooms has no use for (a window was renamed, a
 * layout changed) and is skipped.
 */
function controlClient(tmux: Tmux, target: string, { onOutput, onExit }: ControlHandlers) {
  const child = tmux.control(target);

  // Attaching is itself a command, so its answer comes first and is nobody's.
  const awaiting: Reply[] = [ignoreReply];
  let answer: string[] | null = null;
  let pending: Buffer = Buffer.alloc(0);
  let closed = false;

  function finish(): void {
    if (closed) return;
    closed = true;
    onExit();
  }

  function readLine(line: Buffer): void {
    if (answer) {
      if (startsWith(line, "%end ") || startsWith(line, "%error ")) {
        const reply = awaiting.shift() ?? ignoreReply;
        const lines = answer;
        answer = null;
        // A refused command (the session ended a moment ago) answers with nothing worth reading.
        if (startsWith(line, "%end ")) reply(lines);
      } else {
        answer.push(line.toString("utf8"));
      }
      return;
    }

    if (startsWith(line, "%output ")) {
      // "%output %<pane> <what was printed>": the pane id ends at the second space.
      onOutput(unescape(line.subarray(line.indexOf(0x20, 8) + 1)));
    } else if (startsWith(line, "%begin ")) {
      answer = [];
    } else if (startsWith(line, "%exit")) {
      finish();
    }
  }

  child.stdout.on("data", (chunk: Buffer) => {
    pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;

    let end = pending.indexOf(NEWLINE);
    while (end !== -1) {
      readLine(pending.subarray(0, end));
      pending = pending.subarray(end + 1);
      end = pending.indexOf(NEWLINE);
    }
  });

  child.once("close", finish);
  child.once("error", finish);
  // The viewer can go away mid-write. That is an ordinary ending, not a crash.
  child.stdin.on("error", () => undefined);

  return {
    send(command: string, reply: Reply = ignoreReply): void {
      if (closed) return;
      awaiting.push(reply);
      child.stdin.write(`${command}\n`);
    },

    close(): void {
      closed = true;
      child.kill();
    },
  };
}

function startsWith(line: Buffer, prefix: string): boolean {
  return line.length >= prefix.length && line.subarray(0, prefix.length).toString("latin1") === prefix;
}

const BACKSLASH = 0x5c;

/**
 * tmux writes every byte below a space, and the backslash itself, as a
 * backslash and three octal digits, so that output always fits on one line.
 * This puts the real bytes back. It works on bytes and not text, because a
 * character can be split across two lines of output.
 */
export function unescape(escaped: Buffer): Buffer {
  const bytes = Buffer.alloc(escaped.length);
  let length = 0;

  for (let i = 0; i < escaped.length; i++) {
    if (escaped[i] === BACKSLASH && i + 3 < escaped.length) {
      bytes[length++] = parseInt(escaped.subarray(i + 1, i + 4).toString("latin1"), 8);
      i += 3;
    } else {
      bytes[length++] = escaped[i]!;
    }
  }

  return bytes.subarray(0, length);
}
