import { inTauri } from "./tauri";

/** True where the system's own folder picker can be shown: in the desktop app, not in a browser. */
export const canPickFolder = inTauri;

/**
 * Asks for a folder with the system's own picker. Resolves to its path, or
 * null when the person cancelled, or when there is no picker to show.
 */
export async function pickFolder(): Promise<string | null> {
  if (!inTauri()) return null;

  const { open } = await import("@tauri-apps/plugin-dialog");
  return open({ directory: true, multiple: false, title: "Choose a project folder" });
}
