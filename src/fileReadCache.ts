/**
 * The editor's memory of what reading a file answered. Pure: the reader and "is there a
 * buffer for this path" are passed in.
 *
 * A read is remembered so a tab switch does not read the file again and its banner
 * (read-only, too large, not UTF-8) stays the same. The rule for forgetting:
 *
 *   A remembered read is reused only while the buffer made from it still exists.
 *
 * The buffer is what the remembered answer describes; once the file's last tab closes the
 * buffer is disposed, and the next open must read the file as it is now. A read that made
 * no buffer at all (an error, a binary file) is therefore never reused: it used to be kept
 * for the whole run, so a file that was unreadable once showed its error until restart.
 * Entries with no buffer are dropped on the next read, so the memory holds no more text
 * than the open buffers do.
 */
export type ReadCache<T> = {
  /** The remembered read while its buffer lives, else a fresh one. */
  load(path: string): Promise<T>;
  /** For tests: the paths remembered. */
  paths(): string[];
};

export function createReadCache<T>(
  read: (path: string) => Promise<T>,
  hasBuffer: (path: string) => boolean,
): ReadCache<T> {
  const kept = new Map<string, T>();
  return {
    async load(path) {
      const cached = kept.get(path);
      if (cached !== undefined && hasBuffer(path)) return cached;
      const fresh = await read(path);
      for (const p of [...kept.keys()]) if (p !== path && !hasBuffer(p)) kept.delete(p);
      kept.set(path, fresh);
      return fresh;
    },
    paths: () => [...kept.keys()],
  };
}
