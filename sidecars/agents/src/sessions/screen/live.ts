import type { AnswerPromptRequest, SessionLive, SessionModeId } from "@rooms/shared";
import type { Terminals } from "../terminal";
import { readMode, readPrompt, screenLines } from "./readScreen";

/**
 * Acting on what a session's screen shows: answering the prompt it has
 * stopped on, and changing the mode it is in.
 *
 * Both are done the way you would do them at the terminal, with keys. An
 * option is chosen by moving the terminal's cursor to it and pressing Enter,
 * which works for every list Claude Code draws, numbered or not. The mode is
 * changed with Shift+Tab, which steps through the modes on offer.
 */
export interface SessionScreens {
  live(sessionId: string): Promise<SessionLive>;
  answer(sessionId: string, answer: AnswerPromptRequest): Promise<void>;
  /** Steps the session to a mode. Resolves to the mode it ended in. */
  setMode(sessionId: string, mode: SessionModeId): Promise<SessionModeId>;
}

/** Thrown when what was asked no longer fits what is on the screen. The message is fit for the screen. */
export class ScreenMoved extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScreenMoved";
  }
}

const KEY = { up: "\x1b[A", down: "\x1b[B", enter: "\r", shiftTab: "\x1b[Z" } as const;

/** The terminal redraws between keys. Without a beat, Enter can land before the cursor has moved. */
const SETTLE_MS = 90;

/** How long the footer takes to show the new mode after Shift+Tab. */
const MODE_SETTLE_MS = 260;

/** More presses than there are modes: enough to come round to any that is offered. */
const MODE_PRESSES = 6;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createSessionScreens(terminals: Terminals): SessionScreens {
  async function look(sessionId: string) {
    const terminal = await terminals.read(sessionId);
    const lines = terminal.running ? screenLines(terminal.screen, terminal.rows) : [];
    return { running: terminal.running, lines, cols: terminal.cols };
  }

  return {
    async live(sessionId) {
      const { running, lines, cols } = await look(sessionId);
      return { running, prompt: running ? readPrompt(lines, cols) : null, mode: running ? readMode(lines) : null };
    },

    async answer(sessionId, { option, label, text }) {
      // Read again now: the cursor may have moved, or the prompt may be a different one, since you were shown it.
      const { lines, cols } = await look(sessionId);
      const prompt = readPrompt(lines, cols);
      const chosen = prompt?.options[option];

      if (!prompt || !chosen || chosen.label !== label) {
        throw new ScreenMoved("The session has moved on from that question. Nothing was sent.");
      }
      if (chosen.takesText && !text?.trim()) throw new ScreenMoved("That choice needs you to write something.");

      const from = Math.max(0, prompt.options.findIndex((entry) => entry.selected));
      const steps = option - from;
      if (steps !== 0) {
        await terminals.sendInput(sessionId, (steps > 0 ? KEY.down : KEY.up).repeat(Math.abs(steps)));
        await pause(SETTLE_MS);
      }

      // Typing on such a row replaces its label with what is typed.
      if (chosen.takesText && text) {
        await terminals.sendInput(sessionId, text.trim());
        await pause(SETTLE_MS);
      }
      await terminals.sendInput(sessionId, KEY.enter);
    },

    async setMode(sessionId, mode) {
      for (let pressed = 0; pressed <= MODE_PRESSES; pressed++) {
        const { lines } = await look(sessionId);
        const current = readMode(lines);

        if (current === null) throw new ScreenMoved("The mode cannot be changed right now. The session is showing something else, or its agent has no modes.");
        if (current === mode) return current;
        if (pressed === MODE_PRESSES) break;

        await terminals.sendInput(sessionId, KEY.shiftTab);
        await pause(MODE_SETTLE_MS);
      }
      throw new ScreenMoved("This session does not offer that mode.");
    },
  };
}
