// src/paneKey.ts — which key presses split a pane or move focus between panes. Pure.
//
// macOS: Cmd+\ splits right, Shift+Cmd+\ splits down, Opt+Cmd+Arrow moves focus.
// Windows and Linux: the same with Ctrl+Alt in place of Cmd, because Ctrl+\ alone is a real
// terminal input there (it sends SIGQUIT to the program in the pane) and must reach it.
import type { Side } from "./grid";

export type PaneKey = { kind: "split"; side: Side } | { kind: "focus"; side: Side };

export interface KeyLike {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const ARROWS: Record<string, Side> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "top",
  ArrowDown: "bottom",
};

export function paneKey(e: KeyLike, mac: boolean): PaneKey | null {
  // `code` because Shift turns the key into "|" and layouts move the character around.
  const backslash = e.code === "Backslash" || e.key === "\\" || e.key === "|";
  if (mac) {
    if (!e.metaKey || e.ctrlKey) return null;
    if (backslash && !e.altKey) return { kind: "split", side: e.shiftKey ? "bottom" : "right" };
    const side = ARROWS[e.key];
    if (side && e.altKey && !e.shiftKey) return { kind: "focus", side };
    return null;
  }
  if (!e.ctrlKey || !e.altKey || e.metaKey) return null;
  if (backslash) return { kind: "split", side: e.shiftKey ? "bottom" : "right" };
  const side = ARROWS[e.key];
  if (side && !e.shiftKey) return { kind: "focus", side };
  return null;
}
