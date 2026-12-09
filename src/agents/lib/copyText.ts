import { inTauri } from "./tauri";

/**
 * Puts text on the clipboard. Inside Conduit it goes through Conduit's own command
 * (`clipboard_write_text`), as the terminal's copy does: the web clipboard is refused by
 * WebKit outside a user gesture and by WebKitGTK more often than that, and a "Copy" that
 * sometimes copies nothing is worse than none. In a browser it is the web clipboard.
 * Rejects when nothing was copied, so the caller never says "Copied" untruthfully.
 */
export async function copyText(text: string): Promise<void> {
  if (inTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    try {
      await invoke("clipboard_write_text", { text });
      return;
    } catch {
      // Fall through to the web clipboard: the click that led here is still a gesture.
    }
  }
  await navigator.clipboard.writeText(text);
}
