import { routes } from "@rooms/shared";
import { sendJson } from "@agents/api/client";
import { inTauri } from "./tauri";

/**
 * Opens a web page in your real browser. The desktop window has no tabs to
 * open one in, so there the sidecar asks the system to.
 */
export function openOutside(url: string): void {
  if (inTauri()) void sendJson<void>("POST", routes.openLink(), { url }).catch(() => undefined);
  else window.open(url, "_blank", "noopener,noreferrer");
}
