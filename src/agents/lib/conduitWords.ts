/**
 * The engine's own sentences, in Conduit's words. Pure.
 *
 * The engine is Conduit Rooms' sidecar, where everyone who answers is a "lead" and a chat
 * is a "room". Its failure sentences and a few labels are written that way, and the screens
 * here drew them as they came: a hired agent's failed reply read "The lead could not
 * start." They are reworded here, where they are drawn, so the engine stays a readable
 * diff from Rooms (sidecars/agents/README.md). A test reads the engine's source and fails
 * when a sentence on the left is no longer written there.
 */
export const ENGINE_SENTENCES: ReadonlyArray<readonly [engine: string, conduit: string]> = [
  ["The lead was stopped before it finished.", "The reply was stopped before it finished."],
  ["The lead ran out of steps before it could answer.", "The agent ran out of steps before it could answer."],
  ["The lead stopped with an error.", "The agent stopped with an error."],
  [
    "Leads are not signed in. Add ANTHROPIC_API_KEY to .env.local, or sign in to Claude Code on this Mac.",
    "Claude is not signed in. Sign in to Claude Code on this computer (run claude in a terminal), then send your message again.",
  ],
  ["The Claude account needs attention before leads can reply.", "The Claude account needs attention before agents can reply."],
  ["The lead could not finish its reply.", "The agent could not finish its reply."],
  ["The lead could not start.", "The agent could not start."],
  ["The lead took too long to start answering.", "The agent took too long to start answering."],
  ["The lead's reply was cut off.", "The reply was cut off."],
  ["its own room", "its own chat"],
];

/** A sentence from the engine as Conduit says it. Text the engine did not write passes through. */
export function conduitWords(text: string): string {
  let out = text;
  for (const [engine, conduit] of ENGINE_SENTENCES) out = out.split(engine).join(conduit);
  return out;
}
