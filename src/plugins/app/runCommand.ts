// Runs a command a plugin registered. Pure (no store, no Tauri): the caller says how a
// failure is told.

/**
 * A plugin's `run` is untyped code that may throw, or return a promise that rejects (the
 * example plugin's own command saves data first). Called bare from the palette or a hotkey,
 * a throw left the palette closed and nothing on screen: the command had silently done
 * nothing. Both kinds of failure reach `onError`, once.
 */
export function runCommand(run: () => unknown, onError: (e: unknown) => void): void {
  let result: unknown;
  try {
    result = run();
  } catch (e) {
    onError(e);
    return;
  }
  if (typeof result === "object" && result !== null && typeof (result as { then?: unknown }).then === "function") {
    (result as PromiseLike<unknown>).then(undefined, onError);
  }
}

/** What the person is told. One line, never the plugin's stack. */
export function commandFailedLine(label: string, e: unknown): string {
  const reason = (e instanceof Error ? e.message : String(e ?? "")).replace(/\s+/g, " ").trim();
  const name = label.replace(/\s+/g, " ").trim();
  return reason ? `"${name}" did not finish: ${reason}` : `"${name}" did not finish.`;
}
