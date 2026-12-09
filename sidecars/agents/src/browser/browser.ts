import { BrowserNotSetUp } from "./availability";
import { join } from "node:path";
import {
  BROWSER_VIEW,
  type BrowserInput,
  type BrowserNotice,
  type BrowserState,
  type BrowserTab,
  type NavigateRequest,
  type PointerAction,
} from "@rooms/shared";
import { chromium, type BrowserContext, type CDPSession, type Page } from "playwright-core";
import { readPage, type PageReading } from "./readPage";

/**
 * The browser inside the app (packages/shared/src/browser.ts).
 *
 * It is your installed Chrome, started without a window, with a profile kept
 * in Rooms' data folder. Nothing is started until a tab is first asked for.
 * The tab on show is filmed: Chrome hands over a picture each time the page
 * changes, and only while some window is watching.
 */
export interface InAppBrowser {
  state(): BrowserState;
  /** Opens a tab and shows it. Without an address it opens blank. */
  open(url?: string): Promise<BrowserTab>;
  close(tabId: string): Promise<void>;
  activate(tabId: string): Promise<void>;
  navigate(tabId: string, to: NavigateRequest): Promise<void>;
  input(tabId: string, input: BrowserInput): Promise<void>;
  /** Sets how big pages are drawn, and whether anyone is looking. */
  view(width: number, height: number, watching: boolean, dark: boolean): Promise<void>;
  /** Said by a window while an agent's chat is on show in it, whether or not the browser is open there yet. */
  show(shown: boolean): void;
  /** True while a window has the browser open: the person will see what an agent does there. */
  watched(): boolean;
  /** What an agent does with it. Each call is one agent's, named so the app can say who is driving. */
  as(agentId: string): AgentBrowser;
  stop(): Promise<void>;
}

/** The browser as an agent holds it: the tab on show, read as text and worked by element number. */
export interface AgentBrowser {
  open(url: string): Promise<PageReading>;
  read(): Promise<PageReading>;
  /** Clicks an element by the number the last reading gave it, then reads the page again. */
  click(element: number): Promise<PageReading>;
  /** Types into an element, and presses Enter after when asked to. */
  type(element: number, text: string, submit: boolean): Promise<PageReading>;
}

/** Thrown for something the browser will not do, in words fit for whoever asked. */
export class BrowserRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserRefused";
  }
}

interface Deps {
  dataDir: string;
  /** Tells every open window. */
  notice: (event: BrowserNotice) => void;
}

/** How long the pointer is shown travelling to a place before the click lands, so the eye can follow it. */
const POINTER_TRAVEL_MS = 450;
/** How long a page is given to settle after an agent acts on it, before it is read again. */
const SETTLE_MS = 1_200;
const NAVIGATION_TIMEOUT_MS = 30_000;

const JPEG_QUALITY = 72;

export function createInAppBrowser({ dataDir, notice }: Deps): InAppBrowser {
  let context: BrowserContext | null = null;
  let starting: Promise<BrowserContext> | null = null;

  const pages = new Map<string, Page>();
  const loading = new Set<string>();
  let activeId: string | null = null;
  let drivenBy: string | null = null;
  let counter = 0;

  let size = { width: 1024, height: 720 };
  let watching = false;
  /** An agent's chat is on show in a window. Unlike `watching`, true before there is a page to film. */
  let shown = false;
  let dark = true;
  /** The film of the tab on show. Null when nothing is being filmed. */
  let film: { tabId: string; session: CDPSession } | null = null;

  function state(): BrowserState {
    return {
      running: context !== null,
      tabs: [...pages].map(([id, page]) => ({ id, title: titleOf(page), url: page.url(), loading: loading.has(id) })),
      activeId,
      drivenBy,
    };
  }

  const changed = () => notice({ type: "browser.state", browser: state() });

  /** Starts Chrome once, however many callers ask at the same moment. */
  function started(): Promise<BrowserContext> {
    if (context) return Promise.resolve(context);

    starting ??= chromium
      .launchPersistentContext(join(dataDir, "browser-profile"), {
        channel: "chrome",
        headless: true,
        viewport: size,
        // A page that asks to save a file gets nowhere. Nothing an agent browses lands on this computer.
        acceptDownloads: false,
      })
      .then((launched) => {
        context = launched;
        launched.on("page", adopt);
        launched.on("close", () => {
          context = null;
          starting = null;
          pages.clear();
          activeId = null;
          film = null;
          changed();
        });
        // Chrome opens with one blank tab of its own. It is not one anybody asked for.
        for (const page of launched.pages()) void page.close().catch(() => undefined);
        return launched;
      })
      .catch((cause: unknown) => {
        starting = null;
        // The driver is missing or will not load. That is not Chrome's doing, and has its own way out.
        if (cause instanceof BrowserNotSetUp) throw cause;
        throw new BrowserRefused(
          `The browser could not be started. It needs Google Chrome installed on this computer. ${cause instanceof Error ? cause.message.split("\n")[0] : ""}`.trim(),
        );
      });

    return starting;
  }

  /** Gives a page the size of the pane and the app's light or dark. */
  async function dress(page: Page): Promise<void> {
    await page.setViewportSize(size).catch(() => undefined);
    await page.emulateMedia({ colorScheme: dark ? "dark" : "light" }).catch(() => undefined);
  }

  /** Takes a page as a tab: one this code opened, or one a link opened in a new window. */
  function adopt(page: Page): string {
    for (const [id, known] of pages) if (known === page) return id;

    counter += 1;
    const id = `tab_${counter}`;
    pages.set(id, page);

    page.on("framenavigated", (frame) => frame === page.mainFrame() && changed());
    page.on("domcontentloaded", changed);
    page.on("load", () => (loading.delete(id), changed()));
    page.on("close", () => void forget(id));
    // A page's own dialogs would hold everything up waiting for an answer nobody can see to give.
    page.on("dialog", (dialog) => void dialog.dismiss().catch(() => undefined));

    void dress(page);
    void show(id);
    return id;
  }

  async function forget(tabId: string): Promise<void> {
    pages.delete(tabId);
    loading.delete(tabId);
    if (activeId === tabId) {
      activeId = null;
      const next = [...pages.keys()].at(-1);
      if (next) return show(next);
      await stopFilming();
    }
    changed();
  }

  function pageOf(tabId: string): Page {
    const page = pages.get(tabId);
    if (!page) throw new BrowserRefused("That tab is closed.");
    return page;
  }

  async function show(tabId: string): Promise<void> {
    activeId = tabId;
    await pageOf(tabId).bringToFront().catch(() => undefined);
    await filmActive();
    changed();
  }

  // ---- Filming the tab on show ----

  async function stopFilming(): Promise<void> {
    const ending = film;
    film = null;
    await ending?.session.detach().catch(() => undefined);
  }

  async function filmActive(): Promise<void> {
    if (film?.tabId === activeId && watching) return;
    await stopFilming();
    if (!watching || !activeId || !context) return;

    const tabId = activeId;
    const session = await context.newCDPSession(pageOf(tabId));
    film = { tabId, session };

    session.on("Page.screencastFrame", ({ data, sessionId }) => {
      notice({ type: "browser.frame", tabId, image: data });
      // Chrome sends the next picture only once this one is acknowledged.
      void session.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
    });
    await session.send("Page.startScreencast", { format: "jpeg", quality: JPEG_QUALITY });
  }

  // ---- Going places ----

  async function go(page: Page, tabId: string, to: NavigateRequest): Promise<void> {
    // Checked before anything is shown as loading: an address that is refused never starts.
    const address = "url" in to ? webAddress(to.url) : null;

    loading.add(tabId);
    changed();

    try {
      const options = { waitUntil: "domcontentloaded" as const, timeout: NAVIGATION_TIMEOUT_MS };
      if (address) await page.goto(address, options);
      else if (!("go" in to)) return;
      else if (to.go === "back") await page.goBack(options);
      else if (to.go === "forward") await page.goForward(options);
      else await page.reload(options);
    } catch (cause) {
      throw new BrowserRefused(`That page did not open. ${cause instanceof Error ? cause.message.split("\n")[0] : ""}`.trim());
    } finally {
      loading.delete(tabId);
      changed();
    }
  }

  async function open(url?: string): Promise<BrowserTab> {
    const page = await (await started()).newPage();
    const tabId = adopt(page);
    await show(tabId);
    if (url) await go(page, tabId, { url });
    return state().tabs.find((tab) => tab.id === tabId)!;
  }

  // ---- An agent at the controls ----

  /** Runs one thing an agent does, with the app told who is driving for as long as it takes. */
  async function driving<T>(agentId: string, work: (page: Page, tabId: string) => Promise<T>): Promise<T> {
    if (!activeId) await open();
    const tabId = activeId!;

    drivenBy = agentId;
    changed();
    try {
      return await work(pageOf(tabId), tabId);
    } finally {
      drivenBy = null;
      changed();
    }
  }

  /** Shows the agent's pointer going to an element, and gives the eye time to follow before anything happens there. */
  async function pointAt(page: Page, tabId: string, element: number, action: PointerAction): Promise<{ x: number; y: number }> {
    const target = page.locator(`[data-rooms-ref="${element}"]`).first();
    // Brought into view first: a click lands where the pointer is, and the pointer cannot leave the window.
    await target.scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => undefined);
    const box = await target.boundingBox().catch(() => null);
    if (!box) throw new BrowserRefused(`There is no element ${element} on the page now. Read the page again: it may have changed.`);

    const at = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    notice({ type: "browser.pointer", tabId, ...at, action });
    await page.mouse.move(at.x, at.y);
    await page.waitForTimeout(POINTER_TRAVEL_MS);
    return at;
  }

  /**
   * Gives the page a moment after an agent acted on it, then reads what is on
   * show. That may be another tab by now: a link can open one, and it is what
   * the agent, like you, would then be looking at.
   */
  async function settled(page: Page): Promise<PageReading> {
    await page.waitForTimeout(SETTLE_MS / 3);
    const showing = (activeId && pages.get(activeId)) || page;
    await showing.waitForLoadState("domcontentloaded", { timeout: SETTLE_MS }).catch(() => undefined);

    // A click that sends the tab somewhere else can pull the old page out from under the reading.
    // By then the new page is arriving, so it is read once it has.
    return readPage(showing).catch(async () => {
      await showing.waitForLoadState("domcontentloaded", { timeout: NAVIGATION_TIMEOUT_MS }).catch(() => undefined);
      return readPage(showing);
    });
  }

  return {
    state,
    open,

    async close(tabId) {
      await pageOf(tabId).close();
    },

    activate: (tabId) => show(tabId),

    navigate: (tabId, to) => go(pageOf(tabId), tabId, to),

    async input(tabId, input) {
      const page = pageOf(tabId);

      switch (input.kind) {
        case "move":
          return page.mouse.move(input.x, input.y);
        case "press":
          await page.mouse.move(input.x, input.y);
          return page.mouse.down({ button: input.button });
        case "release":
          return page.mouse.up({ button: input.button });
        case "wheel":
          await page.mouse.move(input.x, input.y);
          return page.mouse.wheel(input.deltaX, input.deltaY);
        case "key":
          // A key Chrome has no name for is let go by, as the browser itself would.
          return (input.down ? page.keyboard.down(input.key) : page.keyboard.up(input.key)).catch(() => undefined);
        case "text":
          return page.keyboard.insertText(input.text);
      }
    },

    show(now) {
      shown = now;
    },

    watched: () => shown || watching,

    async view(width, height, nowWatching, nowDark) {
      size = {
        width: Math.round(Math.min(Math.max(width, BROWSER_VIEW.minWidth), BROWSER_VIEW.maxWidth)),
        height: Math.round(Math.min(Math.max(height, BROWSER_VIEW.minHeight), BROWSER_VIEW.maxHeight)),
      };
      watching = nowWatching;
      dark = nowDark;

      await Promise.all([...pages.values()].map((page) => dress(page)));
      if (!watching) await stopFilming();
      else await filmActive();
    },

    as(agentId) {
      return {
        open: (url) =>
          driving(agentId, async (page, tabId) => {
            const address = webAddress(url);
            if (isThisMac(address)) throw new BrowserRefused("An agent may not open addresses on this computer or on the local network.");

            notice({ type: "browser.pointer", tabId, x: Math.round(size.width / 2), y: 24, action: "Opening" });
            await go(page, tabId, { url: address });
            return settled(page);
          }),

        read: () =>
          driving(agentId, async (page, tabId) => {
            notice({ type: "browser.pointer", tabId, x: Math.round(size.width / 2), y: Math.round(size.height / 3), action: "Reading" });
            return readPage(page);
          }),

        click: (element) =>
          driving(agentId, async (page, tabId) => {
            const at = await pointAt(page, tabId, element, "Clicking");
            await page.mouse.click(at.x, at.y);
            return settled(page);
          }),

        type: (element, text, submit) =>
          driving(agentId, async (page, tabId) => {
            const at = await pointAt(page, tabId, element, "Typing");
            await page.mouse.click(at.x, at.y);
            await page.keyboard.press("ControlOrMeta+A");
            await page.keyboard.insertText(text);
            if (submit) await page.keyboard.press("Enter");
            return settled(page);
          }),
      };
    },

    async stop() {
      await stopFilming();
      await context?.close().catch(() => undefined);
    },
  };
}

function titleOf(page: Page): string {
  // Asking a page for its title is a round trip. What it last said its address was is not, and is enough for a tab.
  const url = page.url();
  if (url === "about:blank") return "New tab";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** A web address as typed, made whole. Anything that is not the web is refused: no files, no scripts. */
export function webAddress(typed: string): string {
  const text = typed.trim();
  if (!text) throw new BrowserRefused("That is not a web address.");

  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new BrowserRefused("That is not a web address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new BrowserRefused("Only web addresses can be opened.");
  return url.toString();
}

/** True for an address on this machine or the network around it, which an agent has no business browsing. */
export function isThisMac(address: string): boolean {
  const host = new URL(address).hostname.replace(/^\[|\]$/g, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1" ||
    /^(127|10)\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^0\./.test(host)
  );
}
