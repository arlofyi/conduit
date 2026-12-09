import { useEffect, useState } from "react";

/** One clock for every duration on a page: "waiting 4 min", "in 12 min". A card never
 *  owns a timer; the page re-reads the time this often and hands it down. */
export function useClock(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}
