/** A chat's feed with his messages on their way in it (logic/outbox.ts `mergeOutbox`), and the
 * ones the chat shows by itself now let go. */
import { useEffect, useMemo, useState } from "react";
import { useOutbox } from "../bridge/OutboxProvider";
import type { ChatItem } from "../data/types";
import { mergeOutbox } from "../logic/outbox";

/** Longer than the 10 s a delivered message stays drawn when the chat does not show it. */
const LOOK_AGAIN_MS = 11_000;

/** `live`: `feed` came from the computer on this connection, and is this chat's. */
export function useOutFeed(key: string, feed: ChatItem[], live: boolean): ChatItem[] {
  const { messagesFor, settle } = useOutbox();
  const mine = messagesFor(key);
  const [now, setNow] = useState(() => Date.now());
  const merged = useMemo(() => mergeOutbox(feed, mine, { live, now: Math.max(now, Date.now()) }), [feed, mine, live, now]);
  useEffect(() => {
    if (merged.settled.length > 0) settle(merged.settled);
  }, [merged.settled, settle]);
  const waits = live && mine.some((m) => m.state === "with");
  useEffect(() => {
    if (!waits) return;
    const t = setInterval(() => setNow(Date.now()), LOOK_AGAIN_MS);
    return () => clearInterval(t);
  }, [waits]);
  return merged.feed;
}
