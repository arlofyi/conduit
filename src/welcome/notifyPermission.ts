/**
 * Whether Conduit may show system notifications, in the four states the welcome words.
 *
 * The calls themselves are handed in (`NotifyApi`), so this file imports nothing from
 * Tauri and its rule holds under the node-env vitest: whatever the system does, including
 * throwing, the answer is one of four words and never an exception.
 */

export type NotifyPermission = "granted" | "default" | "denied" | "unavailable";

export interface NotifyApi {
  /** The notification plugin's own answer. It only says yes or no. */
  isGranted(): Promise<boolean>;
  /** Asks the person. */
  request(): Promise<"granted" | "denied" | "default">;
  /** The webview's `Notification.permission`, which is what can tell "no" from "not asked". */
  current(): string;
}

export async function readPermission(api: NotifyApi): Promise<NotifyPermission> {
  try {
    if (await api.isGranted()) return "granted";
    return api.current() === "denied" ? "denied" : "default";
  } catch {
    return "unavailable";
  }
}

export async function askPermission(api: NotifyApi): Promise<NotifyPermission> {
  try {
    return await api.request();
  } catch {
    return "unavailable";
  }
}

export const PERMISSION_SAYS: Record<NotifyPermission, string> = {
  granted: "A session that stops to ask you something will tell you, wherever you are looking.",
  default:
    "A session sometimes stops to ask you something, and waits. Let Conduit tell you when one does.",
  denied:
    "Notifications from Conduit are turned off in your system's settings. Turn them on there to hear when a session needs you.",
  unavailable: "This window cannot show system notifications.",
};
