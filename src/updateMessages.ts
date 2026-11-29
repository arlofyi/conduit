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
  return msg;
}
