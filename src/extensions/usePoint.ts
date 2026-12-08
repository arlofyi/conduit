import { useSyncExternalStore } from "react";
import { list, subscribe } from "./registry";
import type { Point, Points } from "./points";

/** The entries registered at a point, re-rendering when they change. */
export function usePoint<P extends Point>(point: P): readonly Points[P][] {
  return useSyncExternalStore(
    (onChange) => subscribe(point, onChange),
    () => list(point),
    () => list(point),
  );
}
