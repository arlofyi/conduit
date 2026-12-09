import { useEffect } from "react";
import { useBrowser, useBrowserAvailability } from "@agents/api/queries";
import { useDock } from "@agents/features/dock/useDock";

/**
 * Opens the browser beside you when an agent starts to drive it, so you see
 * what it is doing as it does it. Only into an empty dock: a page you are
 * reading is not taken away for it.
 */
export function useAgentAtTheBrowser(): void {
  const { data: found } = useBrowserAvailability();
  // Nobody can be driving a browser that cannot run, and its routes are closed.
  const { data } = useBrowser(found?.chrome === true && found.library);
  const { docked, show } = useDock();

  const driven = data?.browser.drivenBy != null;
  const free = docked === null;

  useEffect(() => {
    if (driven && free) show({ kind: "browser" });
  }, [driven, free, show]);
}
