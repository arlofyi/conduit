import type { CommandEntry } from "../extensions/registry";
import type { CommandContribution } from "./types";

/** The palette entry for a command a sandboxed plugin registered, or null when
 *  the manifest never declared that id. The manifest, not the worker, decides
 *  the title and hotkey. */
export function workerCommandEntry(
  pluginId: string,
  declared: CommandContribution[],
  id: string,
  run: () => void,
): CommandEntry | null {
  const d = declared.find((c) => c.id === id);
  if (!d) return null;
  return { id: `${pluginId}:${id}`, label: d.title, hotkey: d.hotkey, run };
}
