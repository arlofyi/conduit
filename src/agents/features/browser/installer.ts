import { invoke } from "@tauri-apps/api/core";

/**
 * Puts the browser's driver on this computer. Conduit downloads the pinned library and
 * checks it before unpacking (src-tauri/src/browser_lib.rs); the engine finds it on its
 * next look, with no restart. Asked for from the dock it replaces a copy already there:
 * the dock offers it when that copy is missing, old, or would not load.
 */
export const installBrowserDriver = (): Promise<void> => invoke<void>("browser_lib_install", { force: true });
