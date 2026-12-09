/**
 * What Conduit says about the in-app browser in Settings. The browser needs Google
 * Chrome, which is the person's own, and a driver library Conduit downloads when asked
 * (`src-tauri/src/browser_lib.rs`). Pure, so the wording is held by a test.
 */

/** Mirrors the Rust `BrowserFact` (serde camelCase). */
export interface BrowserFact {
  chrome: boolean;
  /** True only for the version this build wants. */
  library: boolean;
  libraryVersion: string | null;
  wantedVersion: string;
}

export interface BrowserSetting {
  line: string;
  /** What Conduit can do about the driver. Null when it is the wanted one. */
  action: "install" | "update" | null;
  canRemove: boolean;
  needsChrome: boolean;
}

export const CHROME_PAGE = { label: "Get Chrome", url: "https://www.google.com/chrome/" };

const NO_CHROME = "Google Chrome was not found on this computer.";

export function browserSetting(fact: BrowserFact): BrowserSetting {
  const canRemove = fact.libraryVersion !== null;
  const needsChrome = !fact.chrome;

  if (fact.library) {
    return {
      line: needsChrome
        ? `The driver is installed. ${NO_CHROME}`
        : `Ready. Driver ${fact.libraryVersion}, with the Chrome on this computer.`,
      action: null,
      canRemove,
      needsChrome,
    };
  }

  const driver =
    fact.libraryVersion === null
      ? "Not set up. Conduit needs to download a small driver for Chrome."
      : `Driver ${fact.libraryVersion} is installed. This version of Conduit needs ${fact.wantedVersion}.`;

  return {
    line: needsChrome ? `${driver} ${NO_CHROME}` : driver,
    action: fact.libraryVersion === null ? "install" : "update",
    canRemove,
    needsChrome,
  };
}
