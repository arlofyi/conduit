import { useSyncExternalStore } from "react";
import { list, subscribe } from "./registry";
import type { Point, Points } from "./points";

// One subscribe function per point, made once. A new closure each render would make React
// unsubscribe and resubscribe on every render of every surface that reads a point.
const subscribers = new Map<Point, (onChange: () => void) => () => void>();

function subscriberFor(point: Point): (onChange: () => void) => () => void {
  let fn = subscribers.get(point);
  if (!fn) {
    fn = (onChange) => subscribe(point, onChange);
    subscribers.set(point, fn);
  }
  return fn;
}

/** The entries registered at a point, re-rendering when they change. */
export function usePoint<P extends Point>(point: P): readonly Points[P][] {
  return useSyncExternalStore(
    subscriberFor(point),
    () => list(point),
    () => list(point),
  );
}
