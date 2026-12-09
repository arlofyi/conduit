/**
 * The browser inside the app.
 *
 * It is a real browser, run by the sidecar, with a profile of its own kept
 * in Rooms' data folder: its own sign-ins and none of yours. What it shows
 * is sent to the app as pictures, and your mouse and keys are sent back, so
 * it works the same in the desktop window and in a browser tab.
 *
 * You drive it, and so can an agent, with tools that open a page, read it,
 * click and type. While an agent is driving, the app says who, and shows
 * where its pointer is.
 */

import { API_PREFIX } from "./api";

export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  loading: boolean;
}

export interface BrowserState {
  /** False until the first tab is opened. The browser is not started until it is wanted. */
  running: boolean;
  tabs: BrowserTab[];
  /** The tab on show. Null when there are none. */
  activeId: string | null;
  /** Who is driving it this moment, by participant id. Null when nobody but you is. */
  drivenBy: string | null;
}

export interface BrowserResponse {
  browser: BrowserState;
}

/** What an agent is doing with its pointer, which is said beside it. */
export type PointerAction = "Reading" | "Clicking" | "Typing" | "Opening";

/** What the events route says about the browser. A frame is one picture of the tab on show. */
export type BrowserNotice =
  | { type: "browser.state"; browser: BrowserState }
  | { type: "browser.frame"; tabId: string; /** A JPEG, base64. */ image: string }
  | { type: "browser.pointer"; tabId: string; x: number; y: number; action: PointerAction };

/** Where a tab is sent. A web address, or one step through its history. */
export type NavigateRequest = { url: string } | { go: "back" | "forward" | "reload" };

/** Something you did over the picture of the page. Places are in the page's own pixels, from its top left corner. */
export type BrowserInput =
  | { kind: "move"; x: number; y: number }
  | { kind: "press" | "release"; x: number; y: number; button: "left" | "right" | "middle" }
  | { kind: "wheel"; x: number; y: number; deltaX: number; deltaY: number }
  | { kind: "key"; down: boolean; key: string }
  | { kind: "text"; text: string };

/** How big the page is drawn, which is the size of the pane it is shown in. `watching` is false when the pane closes. */
export interface BrowserViewRequest {
  width: number;
  height: number;
  watching: boolean;
  /** Whether the app is in a dark theme. Pages that have a dark look of their own are asked for it, as a browser would. */
  dark: boolean;
}

/**
 * Whether the browser can be used on this computer. It needs Google Chrome, and the
 * library that drives it, which Conduit installs when asked. Asked fresh every time.
 */
export interface BrowserAvailability {
  chrome: boolean;
  /** True only when the installed library is the version this engine wants. */
  library: boolean;
  /** What is installed, when it is not what is wanted: an older one, after an update of the app. */
  libraryVersion: string | null;
  wantedVersion: string;
}

export const BROWSER_VIEW = { minWidth: 320, minHeight: 240, maxWidth: 2560, maxHeight: 1600 } as const;

export const browserRoutes = {
  browser: () => `${API_PREFIX}/browser`,
  tabs: () => `${API_PREFIX}/browser/tabs`,
  tab: (tabId: string) => `${API_PREFIX}/browser/tabs/${tabId}`,
  activate: (tabId: string) => `${API_PREFIX}/browser/tabs/${tabId}/activate`,
  navigate: (tabId: string) => `${API_PREFIX}/browser/tabs/${tabId}/navigate`,
  input: (tabId: string) => `${API_PREFIX}/browser/tabs/${tabId}/input`,
  view: () => `${API_PREFIX}/browser/view`,
  availability: () => `${API_PREFIX}/browser/availability`,
  shown: () => `${API_PREFIX}/browser/shown`,
} as const;
