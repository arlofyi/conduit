import { useEffect, useState } from "react";

/**
 * The time, read again every so often. For anything that says how long ago or
 * how long until: without it "4 min" stays "4 min" until something else
 * redraws the page.
 */
export function useClock(everyMs: number): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);

  return nowMs;
}
