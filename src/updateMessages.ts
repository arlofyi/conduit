// Updater failures, in words a user can act on. Pure, so it is testable without the store
// (store.ts touches localStorage at module scope and cannot load under the node-env vitest).
import { desktopOs } from "./platform";

/**
 * The updater plugin CAN install a `.deb` on Linux (it runs `pkexec dpkg -i`), but only when
 * the release's `latest.json` lists a Linux build. Until a release does, every check on
 * Linux fails with the plugin's "None of the fallback platforms ... were found" -- accurate,
 * and meaningless to someone who only asked whether there is an update.
 */
export function updateErrorText(err: unknown, userAgent: string): string {
  const msg = String(err);
  if (desktopOs(userAgent) === "linux" && /fallback platforms/i.test(msg)) {
    return "The latest Conduit release has no Linux update yet. Install the newest .deb from the releases page instead.";
  }
  // The plugin's transport errors name the URL and the HTTP stack; what the person can
  // act on is that the server was not reached.
  if (/error sending request|dns error|failed to lookup|timed out|timeout|connection (refused|reset|closed)|network/i.test(msg)) {
    return "Could not reach the update server. Check the connection and try again.";
  }
  return msg;
}

/**
 * What the last update check in this run found. Kept beside the phase because the phase
 * alone cannot tell "checked, nothing newer" from "never checked", "the check failed" or
 * "there is a newer version and you said Later": all four rest at `idle`, and About used
 * to print "You're up to date." for every one of them.
 */
export type LastUpdateCheck =
  | { kind: "never" }
  | { kind: "current"; at: number }
  | { kind: "postponed"; version: string; at: number }
  | { kind: "failed"; reason: string; at: number };

export type UpdatePhaseName = "idle" | "checking" | "available" | "downloading" | "error";

/**
 * The line beside "Check for updates" in Settings, About. `time` words a timestamp (the
 * caller passes a locale formatter; tests pass a fixed one).
 */
export function aboutUpdateStatus(
  phase: UpdatePhaseName,
  availableVersion: string | null,
  error: string | null,
  last: LastUpdateCheck,
  time: (at: number) => string,
): string {
  if (phase === "checking") return "Checking…";
  if (phase === "downloading") return "Downloading…";
  if (phase === "available" && availableVersion) return `Conduit ${availableVersion} is available.`;
  if (phase === "error") return error ? `Update failed: ${error}` : "Update failed.";
  switch (last.kind) {
    case "never":
      return "Not checked yet since Conduit started.";
    case "current":
      return `You're up to date. Checked at ${time(last.at)}.`;
    case "postponed":
      return `Conduit ${last.version} is available. You chose Later; check again to install it.`;
    case "failed":
      return `The last check, at ${time(last.at)}, failed: ${last.reason}`;
  }
}
