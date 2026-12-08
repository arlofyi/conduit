import { useCallback, useRef, useState, type ReactNode } from "react";

/** How many rows are drawn to begin with, and how many more each time the end comes near. */
const REVEAL_STEP = 40;

/** How far ahead of the last drawn row the next stretch is drawn, so scrolling never catches up with it. */
const AHEAD_PX = 480;

export interface Reveal {
  /** How many rows to draw now. */
  shown: number;
  hasMore: boolean;
  /** Called with the element that marks the end of what is drawn. */
  mark: (node: HTMLElement | null) => void;
}

/**
 * Draws a long list a stretch at a time. A board column or a tree can hold
 * thousands of rows, and drawing them all costs the same whether or not you
 * ever scroll to them. So the first stretch is drawn, and each next one as
 * you come near the end of the last.
 *
 * `atLeast` is a row that must be on screen whatever has been reached by
 * scrolling: the one the keyboard is on.
 */
export function useReveal(total: number, atLeast = 0): Reveal {
  const [reached, setReached] = useState(REVEAL_STEP);
  // Adjusted while rendering: the keyboard moved past what scrolling had reached.
  if (atLeast > reached) setReached(atLeast + REVEAL_STEP);

  const shown = Math.min(total, Math.max(reached, atLeast));
  const watcher = useRef<IntersectionObserver | null>(null);

  const mark = useCallback((node: HTMLElement | null) => {
    watcher.current?.disconnect();
    if (!node) return;

    watcher.current = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setReached((count) => count + REVEAL_STEP);
    });
    watcher.current.observe(node);
  }, []);

  return { shown, hasMore: shown < total, mark };
}

/**
 * Put after the rows a reveal has drawn. It is an unseen block laid over the
 * last of them, so it comes into view, and the next stretch is drawn, before
 * you reach the end. Keyed by the count, so it is watched afresh after each
 * stretch: one that did not fill the window draws the next straight away.
 */
export function RevealMore({ reveal, as: Tag = "div" }: { reveal: Reveal; as?: "div" | "li" }) {
  if (!reveal.hasMore) return null;

  return (
    <Tag
      key={reveal.shown}
      ref={reveal.mark}
      aria-hidden
      className="tw:pointer-events-none tw:shrink-0"
      style={{ height: AHEAD_PX, marginTop: -AHEAD_PX }}
    />
  );
}

/** A list's rows, drawn a stretch at a time. For a list that needs nothing more of a reveal than that. */
export function Revealed<T>({ items, as, children }: { items: readonly T[]; as?: "div" | "li"; children: (item: T) => ReactNode }) {
  const reveal = useReveal(items.length);

  return (
    <>
      {items.slice(0, reveal.shown).map(children)}
      <RevealMore reveal={reveal} as={as} />
    </>
  );
}
