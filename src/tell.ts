// src/tell.ts -- the one way a failed click is told to the person: a toast in the window
// for them, the raw reason in the local log for whoever looks later.
//
// These used to go out as an operating-system notification (`notify_user`), which is
// posted by another program outside the window, is dropped without a trace when
// notifications are off or a Focus mode is on, and showed Rust's raw error text. The
// wording is `plainError.ts` (pure, tested); this file only performs it. It imports the
// store, so nothing the store imports may import it: inside `store.ts` call
// `get().pushToast(couldNot(...), "error")` and `reportError` directly.

import { invoke } from "@tauri-apps/api/core";
import { browserFailure, couldNot, sayFailure } from "./plainError";
import { reportError } from "./reportError";
import { useStore } from "./store";

/** Say `text` in the window as an error. `e` and `source` go to the local log. */
export function tellError(text: string, e?: unknown, source = "action"): void {
  if (e !== undefined) reportError("error", e, source);
  useStore.getState().pushToast(text, "error");
}

/** "Could not <what>: <plain reason>." as an error toast; the raw reason is logged. */
export function tellCouldNot(what: string, e: unknown, source = "action"): void {
  tellError(couldNot(what, e), e, source);
}

/**
 * The sentence to show for a failure, for an inline error line: Rust's own when it wrote
 * one for a person, a plain one otherwise (`sayFailure`). The raw reason goes to the
 * local log, which is what makes "the reason is in Settings, About, Diagnostics" true.
 */
export function explain(what: string, e: unknown, source = "action"): string {
  reportError("error", e, source);
  return sayFailure(what, e);
}

/** Open an http(s) address in the system's browser, and say so when that fails. */
export function openExternal(url: string): void {
  void invoke("open_external", { url }).catch((e) => tellError(browserFailure(url), e, "open-external"));
}

/** Open (or bring forward) a profile's window; `null` is the window for all projects. */
export function openProfileWindow(profileId: string | null): void {
  void invoke("open_profile_window", { profileId }).catch((e) =>
    tellCouldNot("open that window", e, "open-profile-window"),
  );
}

/**
 * Put `text` on the clipboard through Rust. WebKit refuses `navigator.clipboard` outside
 * a user gesture, and a menu item that closes its menu first has already left it.
 * Resolves true when the text was copied; a failure is said here.
 */
export async function copyText(text: string, what = "that"): Promise<boolean> {
  try {
    await invoke("clipboard_write_text", { text });
    return true;
  } catch (e) {
    tellError(`Could not copy ${what} to the clipboard. Try again.`, e, "copy");
    return false;
  }
}

/** Show a file or folder in the system's file manager, and say so when that fails. */
export function revealPath(path: string): void {
  void invoke("reveal_path", { path }).catch((e) => tellCouldNot("show that in the file manager", e, "reveal"));
}
