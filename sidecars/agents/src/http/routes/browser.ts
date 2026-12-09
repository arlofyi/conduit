import { BROWSER_VIEW, browserRoutes, type BrowserAvailability, type BrowserInput, type BrowserResponse, type NavigateRequest } from "@rooms/shared";
import { Hono } from "hono";
import { z } from "zod";
import { BROWSER_NOT_SET_UP, BrowserNotSetUp, browserReady } from "../../browser/availability";
import { BrowserRefused } from "../../browser/browser";
import type { AppContext } from "../context";
import { HttpError, invalid } from "../errors";

const openBody = z.object({ url: z.string().max(2_000).optional() });

const navigateBody = z.union([
  z.object({ url: z.string().min(1).max(2_000) }),
  z.object({ go: z.enum(["back", "forward", "reload"]) }),
]) satisfies z.ZodType<NavigateRequest>;

const place = { x: z.number().finite(), y: z.number().finite() };

const inputBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), ...place }),
  z.object({ kind: z.enum(["press", "release"]), ...place, button: z.enum(["left", "right", "middle"]) }),
  z.object({ kind: z.literal("wheel"), ...place, deltaX: z.number().finite(), deltaY: z.number().finite() }),
  z.object({ kind: z.literal("key"), down: z.boolean(), key: z.string().min(1).max(40) }),
  z.object({ kind: z.literal("text"), text: z.string().max(10_000) }),
]) satisfies z.ZodType<BrowserInput>;

const viewBody = z.object({
  width: z.number().min(1).max(BROWSER_VIEW.maxWidth * 2),
  height: z.number().min(1).max(BROWSER_VIEW.maxHeight * 2),
  watching: z.boolean(),
  dark: z.boolean(),
});

/** The browser inside the app: its tabs, where they go, and what you do over the picture of a page. */
export function inAppBrowserRoutes(ctx: AppContext): Hono {
  const app = new Hono();
  const { browser } = ctx;

  const answer = () => ({ browser: browser.state() }) satisfies BrowserResponse;

  /** A thing the browser will not do is said plainly, as a refusal and not as a fault. */
  async function attempt(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (error instanceof BrowserNotSetUp) throw new HttpError("browser_unavailable", BROWSER_NOT_SET_UP);
      if (error instanceof BrowserRefused) throw new HttpError("conflict", error.message);
      throw error;
    }
  }

  async function body<T>(request: Request, schema: z.ZodType<T>, expected: string): Promise<T> {
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw invalid(expected);
    return parsed.data;
  }

  // Always answered: it is how the window learns what to offer.
  app.get(browserRoutes.availability(), (c) => c.json<BrowserAvailability>(ctx.browserAvailability()));

  // Everything else exists only while Chrome and its driver are both here. Asked on
  // every call, so installing or removing either takes effect at once.
  //
  // Named by path, both of them. This app is mounted at the root of the whole one, where
  // a gate with no path closes every route mounted after it: settings, tasks, every chat.
  for (const path of [browserRoutes.browser(), `${browserRoutes.browser()}/*`]) {
    app.use(path, async (_c, next) => {
      if (!browserReady(ctx.browserAvailability())) throw new HttpError("browser_unavailable", BROWSER_NOT_SET_UP);
      await next();
    });
  }

  app.get(browserRoutes.browser(), (c) => c.json<BrowserResponse>(answer()));

  app.post(browserRoutes.tabs(), async (c) => {
    const { url } = await body(c.req.raw, openBody, "Expected { url? }.");
    await attempt(() => browser.open(url));
    return c.json<BrowserResponse>(answer(), 201);
  });

  app.delete(browserRoutes.tab(":tabId"), async (c) => {
    await attempt(() => browser.close(c.req.param("tabId") ?? ""));
    return c.json<BrowserResponse>(answer());
  });

  app.post(browserRoutes.activate(":tabId"), async (c) => {
    await attempt(() => browser.activate(c.req.param("tabId") ?? ""));
    return c.json<BrowserResponse>(answer());
  });

  app.post(browserRoutes.navigate(":tabId"), async (c) => {
    const to = await body(c.req.raw, navigateBody, "Expected { url } or { go }.");
    await attempt(() => browser.navigate(c.req.param("tabId") ?? "", to));
    return c.json<BrowserResponse>(answer());
  });

  app.post(browserRoutes.input(":tabId"), async (c) => {
    const input = await body(c.req.raw, inputBody, "That is not something the browser can be told.");
    await attempt(() => browser.input(c.req.param("tabId") ?? "", input));
    return c.body(null, 204);
  });

  // The window opened or closed the browser's dock. An agent asked to look at a page
  // while it is open uses the browser, where the person sees it, and not a fetch out of sight.
  app.post(browserRoutes.shown(), async (c) => {
    const { shown } = await body(c.req.raw, z.object({ shown: z.boolean() }), "Expected { shown }.");
    browser.show(shown);
    return c.body(null, 204);
  });

  app.post(browserRoutes.view(), async (c) => {
    const { width, height, watching, dark } = await body(c.req.raw, viewBody, "Expected { width, height, watching, dark }.");
    await attempt(() => browser.view(width, height, watching, dark));
    return c.body(null, 204);
  });

  return app;
}
