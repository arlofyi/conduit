import { useSyncExternalStore } from "react";
import { router } from "./history";
import type { Route } from "./routes";

export function useRoute(): Route {
  return useSyncExternalStore(router.subscribe, router.current);
}
