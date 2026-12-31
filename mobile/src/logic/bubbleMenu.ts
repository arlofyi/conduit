/** What a long press on a message offers. Pure. */
import type { ChatRole } from "../data/types";
import { plainText } from "./markdown";

export type BubbleAction = "copy" | "select";

/** The same for his messages and the agent's. A part of one is selected on a page of its own:
 * in the chat a message is many separate pieces of text, and Android selects inside one only. */
export function bubbleMenu(_role: ChatRole): { action: BubbleAction; label: string }[] {
  return [
    { action: "copy", label: "Copy" },
    { action: "select", label: "Select text" },
  ];
}

/** The whole message, as plain words. */
export const copyText = (role: ChatRole, text: string): string => (role === "user" ? text : plainText(text));
