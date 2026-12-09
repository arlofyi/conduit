import type { BrowserAvailability } from "@rooms/shared";

/**
 * What the browser still needs before it can be used on this computer, in the order
 * to deal with it. Conduit ships neither thing: the driver is a download it makes when
 * asked, and Chrome is the person's own.
 */
export interface BrowserSetupRow {
  id: "library" | "chrome";
  title: string;
  line: string;
  action: "install" | "update" | "download-chrome";
}

export const CHROME_DOWNLOAD = "https://www.google.com/chrome/";

export function browserSetupRows(found: BrowserAvailability): BrowserSetupRow[] {
  const rows: BrowserSetupRow[] = [];

  if (!found.library) {
    // An older driver is here after an update of Conduit, which wants a newer one.
    const older = found.libraryVersion !== null;
    rows.push({
      id: "library",
      title: "Browser driver",
      line: older ? "Needs an update for this version of Conduit." : "A small download Conduit needs to run Chrome for your agents.",
      action: older ? "update" : "install",
    });
  }

  if (!found.chrome) {
    rows.push({ id: "chrome", title: "Google Chrome", line: "The browser uses the Chrome installed on this computer.", action: "download-chrome" });
  }

  return rows;
}

/**
 * What the browser's dock draws. `refused` is the engine saying, on any call, that the
 * browser cannot be used: that is believed at once, over an answer from a moment ago,
 * because the driver can be removed or Chrome deleted while the dock is open.
 */
export function browserDockShows(
  found: BrowserAvailability | undefined,
  refused: boolean,
  failed = false,
): "loading" | "setup" | "browser" | "unreachable" {
  if (refused) return "setup";
  if (!found) return failed ? "unreachable" : "loading";
  return found.chrome && found.library ? "browser" : "setup";
}
