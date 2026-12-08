/**
 * Per-session sequencing for `pty_spawn` calls. Store-free so the node-env vitest can load it.
 *
 * `pty_spawn` is an async Tauri command: two calls sent back to back run on pool threads and
 * contend for Rust's `SPAWN_GATE`, a plain mutex with no FIFO guarantee. So the frontend must
 * not have two in flight for one session: a terminal's re-attach (no prompt) winning the gate
 * over the headless start (with the worker's brief) would cold-spawn the agent without its
 * brief, and nothing would error.
 *
 * `runAfterInflight` runs `fn` once every earlier call for `id` has settled (resolved OR
 * rejected), and IMMEDIATELY -- synchronously, up to `fn`'s first await -- when nothing is in
 * flight, so a caller's synchronous bookkeeping (marking the runtime spawned) is not delayed
 * in the common case. `fn` must read whatever it decides on AFTER it starts, never before:
 * that re-read is what makes the ordering mean anything. The map entry is removed when the
 * last queued call settles.
 */
export function runAfterInflight<T>(
  map: Map<string, Promise<void>>,
  id: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = map.get(id);
  // A rejected predecessor only means "it is over"; its error belongs to its own caller.
  const run = prev ? prev.then(fn, fn) : fn();
  const tail = run.then(
    () => {},
    () => {},
  );
  map.set(id, tail);
  void tail.then(() => {
    if (map.get(id) === tail) map.delete(id);
  });
  return run;
}
