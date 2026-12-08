import { routes, type TerminalFrame, type TerminalSizeRequest, type WatchTerminalRequest } from "@rooms/shared";
import { sendJson } from "./client";

/**
 * Live terminals, read off the one event stream the app keeps open.
 *
 * A terminal view asks to watch a session. The sidecar then sends that
 * session's frames down the stream, and they are handed to the view here.
 * Nothing opens a connection of its own, so any number of terminals can be
 * on screen at once.
 *
 * The stream can drop and come back under a new name. Everything being
 * watched is asked for again on the new one, and starts over with a fresh
 * screen, so a view never has to know it happened.
 */

type OnFrame = (frame: TerminalFrame) => void;

interface Watched {
  onFrame: OnFrame;
  size: TerminalSizeRequest;
}

let streamId: string | null = null;
const watched = new Map<string, Watched>();

/** Starts watching a session's terminal. Returns the function that stops. One view per session at a time. */
export function watchTerminal(sessionId: string, size: TerminalSizeRequest, onFrame: OnFrame): () => void {
  const entry: Watched = { onFrame, size };
  watched.set(sessionId, entry);
  ask(sessionId, entry);

  return () => {
    // A newer view of the same session may have taken over. Only the one that is leaving stops the watch.
    if (watched.get(sessionId) !== entry) return;

    watched.delete(sessionId);
    if (streamId) void sendJson("DELETE", `${routes.sessionTerminalWatch(sessionId)}?streamId=${streamId}`).catch(ignore);
  };
}

/** The view was resized. Remembered too, so a stream that comes back asks for the terminal at its current size. */
export function resizeTerminal(sessionId: string, size: TerminalSizeRequest): void {
  const entry = watched.get(sessionId);
  if (entry) entry.size = size;

  // A size that fails to arrive only leaves the agent's layout a little off until the next resize.
  void sendJson("POST", routes.sessionTerminalSize(sessionId), size).catch(ignore);
}

/** Called by the event stream when it opens, with the name the sidecar gave it. */
export function streamOpened(id: string): void {
  streamId = id;
  for (const [sessionId, entry] of watched) ask(sessionId, entry);
}

/** Called by the event stream for each frame of a watched terminal. */
export function terminalFrame(sessionId: string, frame: TerminalFrame): void {
  watched.get(sessionId)?.onFrame(frame);
}

function ask(sessionId: string, { size }: Watched): void {
  // Before the stream has opened there is nothing to ask on. Opening it asks for everything watched.
  if (!streamId) return;

  const request: WatchTerminalRequest = { streamId, ...size };
  // Refused when the stream has just been replaced. The new one asks again as it opens.
  void sendJson("POST", routes.sessionTerminalWatch(sessionId), request).catch(ignore);
}

const ignore = () => undefined;
