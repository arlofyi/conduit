import type { Connection } from "@agents/api/workspaceEvents";

/**
 * What a chat says about its link to the agents engine, or null when there is nothing to
 * say. Only a link that was up and dropped is worth a line: a reply that was being written
 * then stops mid-sentence, and without this nothing on screen said why. Pure.
 */
export function connectionLine(connection: Connection): string | null {
  return connection === "reconnecting"
    ? "Lost touch with the agents engine. Reconnecting. A reply that was being written may have stopped, and what you send now may not arrive."
    : null;
}
