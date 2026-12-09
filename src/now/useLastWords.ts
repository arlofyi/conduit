import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { shortenWords } from "../nowList";

/** What `session_tail` answers (src-tauri/src/transcript_tail.rs). */
export interface SessionTail<Item = unknown> {
  items: Item[];
  said: string | null;
  earlier: boolean;
}

/** Read once per (session, moment its status was asserted): a finished turn's last words
 *  do not change, and a new turn has a new stamp. Bounded so a long day cannot grow it. */
const cache = new Map<string, string | null>();
const inflight = new Map<string, Promise<string | null>>();
const CACHE_MAX = 300;

function read(key: string, sessionId: string): Promise<string | null> {
  let pending = inflight.get(key);
  if (!pending) {
    pending = invoke<SessionTail>("session_tail", { sessionId, limit: 0 })
      .then((tail) => shortenWords(tail.said))
      .catch(() => null)
      .then((words) => {
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
        cache.set(key, words);
        inflight.delete(key);
        return words;
      });
    inflight.set(key, pending);
  }
  return pending;
}

/**
 * The last thing a session's agent wrote, shortened for a card. `undefined` while it is
 * being read, `null` when there is nothing to show (not Claude, nothing written yet, or
 * the end of the transcript holds no words).
 *
 * Claude only: it is the one agent whose transcript Conduit reads. Rust reads just the
 * tail of the file, and nothing is read while the card is not mounted.
 */
export function useLastWords(sessionId: string, agent: string, stamp: number | undefined): string | null | undefined {
  const key = `${sessionId}:${stamp ?? 0}`;
  const claude = agent === "claude";
  const [words, setWords] = useState<string | null | undefined>(() => (claude ? cache.get(key) : null));
  useEffect(() => {
    if (!claude) return setWords(null);
    if (cache.has(key)) return setWords(cache.get(key));
    let alive = true;
    setWords(undefined);
    void read(key, sessionId).then((w) => {
      if (alive) setWords(w);
    });
    return () => {
      alive = false;
    };
  }, [key, sessionId, claude]);
  return words;
}
