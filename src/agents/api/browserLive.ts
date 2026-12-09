import { serial } from "@agents/lib/serial";
import { browserRoutes, type BrowserInput, type BrowserNotice, type BrowserResponse, type NavigateRequest, type PointerAction } from "@rooms/shared";
import { useSyncExternalStore } from "react";
import type { ScopedMutator } from "swr";
import { sendJson } from "./client";

/**
 * The live half of the in-app browser: the pictures of the tab on show, and
 * where an agent's pointer is. Both arrive on the event stream many times a
 * second, so they are kept here, outside React's state, and handed straight
 * to whoever draws them. The browser's tabs are ordinary cached data and are
 * written into the cache (queries.ts, useBrowser).
 */

type OnFrame = (image: string) => void;

const frameListeners = new Set<OnFrame>();
let lastFrame: { tabId: string; image: string } | null = null;

/** Where an agent's pointer is, and what it is doing there. Null until an agent has pointed at something. */
export interface AgentPointer {
  tabId: string;
  x: number;
  y: number;
  action: PointerAction;
}

let pointer: AgentPointer | null = null;
const pointerListeners = new Set<() => void>();

/** Applies one thing the event stream said about the browser. */
export function foldBrowserNotice(event: BrowserNotice, mutate: ScopedMutator): void {
  switch (event.type) {
    case "browser.state":
      void mutate<BrowserResponse>(browserRoutes.browser(), { browser: event.browser }, { revalidate: false });
      return;

    case "browser.frame":
      lastFrame = { tabId: event.tabId, image: event.image };
      for (const onFrame of frameListeners) onFrame(event.image);
      return;

    case "browser.pointer":
      pointer = { tabId: event.tabId, x: event.x, y: event.y, action: event.action };
      for (const onChange of pointerListeners) onChange();
      return;
  }
}

/** Hands over every picture of a tab as it arrives, starting with the last one there was. Returns the function that stops. */
export function watchFrames(tabId: string, onFrame: OnFrame): () => void {
  if (lastFrame?.tabId === tabId) onFrame(lastFrame.image);

  frameListeners.add(onFrame);
  return () => void frameListeners.delete(onFrame);
}

function subscribePointer(onChange: () => void): () => void {
  pointerListeners.add(onChange);
  return () => pointerListeners.delete(onChange);
}

export function useAgentPointer(): AgentPointer | null {
  return useSyncExternalStore(subscribePointer, () => pointer);
}

// ---- Telling the browser what to do ----

const write = (response: BrowserResponse, mutate: ScopedMutator) =>
  void mutate<BrowserResponse>(browserRoutes.browser(), response, { revalidate: false });

/** What you can do to the browser. Each answers with the browser as it then stands, which goes into the cache. */
export function browserActions(mutate: ScopedMutator) {
  return {
    open: async (url?: string) => write(await sendJson<BrowserResponse>("POST", browserRoutes.tabs(), { url }), mutate),
    close: async (tabId: string) => write(await sendJson<BrowserResponse>("DELETE", browserRoutes.tab(tabId)), mutate),
    activate: async (tabId: string) => write(await sendJson<BrowserResponse>("POST", browserRoutes.activate(tabId)), mutate),
    navigate: async (tabId: string, to: NavigateRequest) => write(await sendJson<BrowserResponse>("POST", browserRoutes.navigate(tabId), to), mutate),
  };
}

/** Something done over the picture of the page. Nothing waits on it: by the time one failed, the next has been sent. */
export function sendBrowserInput(tabId: string, input: BrowserInput): void {
  void sendJson<void>("POST", browserRoutes.input(tabId), input).catch(() => undefined);
}

const inOrder = serial();

/**
 * Says an agent's chat is on show here, or no longer is. While one is, the person is
 * there to watch, and an agent asked about a page opens it in the browser, not out of
 * sight. One at a time: going from one chat to another says "no" then "yes", and the
 * two must land in that order.
 */
export function setBrowserShown(shown: boolean): void {
  void inOrder(() => sendJson<void>("POST", browserRoutes.shown(), { shown }));
}

export function setBrowserView(width: number, height: number, watching: boolean): void {
  // Read off the page itself, so it is right whichever theme is on and however it was chosen.
  const dark = getComputedStyle(document.documentElement).colorScheme.includes("dark");
  void sendJson<void>("POST", browserRoutes.view(), { width, height, watching, dark }).catch(() => undefined);
}
