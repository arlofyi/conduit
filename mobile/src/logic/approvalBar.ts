/**
 * A permission or question waiting in this chat while its card is off the screen. The banner
 * leaves out the chat on screen, so without this nothing says it to a reader scrolled up. Pure.
 */
import type { PendingItem } from "./pending";

export interface LiveCard {
  /** its row in the list */
  key: string;
  item: PendingItem;
}

/** `live`: the cards still open, oldest first. `visible`: the rows on screen; null before the
 * list has said. The bar only leads to a card; it never answers one. */
export function approvalBar(live: readonly LiveCard[], visible: ReadonlySet<string> | null): { text: string; key: string } | null {
  if (!visible) return null;
  const out = live.filter((c) => !visible.has(c.key));
  if (out.length === 0) return null;
  const { key, item } = out[0];
  const what = item.kind === "permission" && !item.private ? `Approval needed · ${item.toolName}` : item.kind === "ask" ? "The agent is asking you something" : "Approval needed";
  return { key, text: out.length > 1 ? `${what}, and ${out.length - 1} more` : what };
}
