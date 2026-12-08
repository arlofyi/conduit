import { routes, type MessagesResponse } from "@rooms/shared";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useSWRConfig } from "swr";
import { getJson } from '@agents/api/client';

/** Scrolled this close to the top, the page before is fetched, so it is there before you reach the end. */
const NEAR_TOP_PX = 600;

interface EarlierMessages {
  /** True while the page before the first message on screen is being fetched. */
  isLoading: boolean;
  /** Set when that fetch failed. Scrolling does not retry it: `load` does. */
  error: Error | null;
  load: () => void;
}

/**
 * A conversation opens on its newest page (useMessages). This reads the pages
 * before it, one at a time, as you scroll up towards them, and puts each in
 * front of what the messages cache already holds.
 *
 * Putting messages in above the ones you are reading makes the list taller
 * above you. The scroll position is moved by exactly that much, in the same
 * frame, so what you were reading stays where it was.
 */
export function useEarlierMessages(
  conversationId: string,
  page: MessagesResponse | undefined,
  scrollRef: RefObject<HTMLDivElement | null>,
): EarlierMessages {
  const { mutate } = useSWRConfig();
  const [isLoading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const firstId = page?.messages[0]?.id;
  const hasEarlier = page?.hasEarlier ?? false;
  // How tall the list was when a page was asked for. Null when none is on its way in.
  const heightBefore = useRef<number | null>(null);
  const busy = useRef(false);

  const load = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller || !firstId || !hasEarlier || busy.current) return;

    busy.current = true;
    setLoading(true);
    setError(null);

    getJson<MessagesResponse>(routes.earlierMessages(conversationId, firstId))
      .then((earlier) => {
        heightBefore.current = scroller.scrollHeight;
        return mutate<MessagesResponse>(
          routes.messages(conversationId),
          (current) =>
            // Something replaced the list while this was on its way. What it fetched no longer joins on.
            current?.messages[0]?.id === firstId
              ? { messages: [...earlier.messages, ...current.messages], hasEarlier: earlier.hasEarlier }
              : current,
          { revalidate: false },
        );
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause : new Error(String(cause))))
      .finally(() => {
        busy.current = false;
        setLoading(false);
      });
  }, [conversationId, firstId, hasEarlier, mutate, scrollRef]);

  // The page has been drawn above you. Move down by what it added, before the frame is painted.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || heightBefore.current === null) return;

    scroller.scrollTop += scroller.scrollHeight - heightBefore.current;
    heightBefore.current = null;
  }, [firstId, scrollRef]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !hasEarlier) return;

    // A failed fetch is not tried again by scrolling, or it would be tried on every pixel.
    const onScroll = () => {
      if (scroller.scrollTop < NEAR_TOP_PX && !error) load();
    };

    // A page shorter than the window never scrolls, so it is looked at once as it is.
    onScroll();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [hasEarlier, load, error, scrollRef]);

  return { isLoading, error, load };
}
