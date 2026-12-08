import {
  API_PREFIX,
  routes,
  type HealthResponse,
  type SaveUiStateRequest,
  type UiStateResponse,
  type StreamEvent,
} from "@rooms/shared";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { openInBrowser } from "../../openInBrowser";
import { getUiState, saveUiState } from "../../store/uiState";
import type { AppContext } from "../context";
import { invalid } from "../errors";

const uiStatePatch = z.object({
  lastView: z.string().max(200).nullable().optional(),
}) satisfies z.ZodType<SaveUiStateRequest>;

const openLinkBody = z.object({ url: z.string().url().max(2_000) });

/** Keeps proxies and the webview from closing an idle stream. */
const HEARTBEAT_MS = 20_000;

function gateOf({ config }: AppContext): HealthResponse["gate"] {
  return config.gate.jevKey ? { kind: "jev", model: null } : { kind: "local", model: config.gate.model };
}

/** Routes about the app itself rather than any one conversation. */
export function appRoutes(ctx: AppContext): Hono {
  const app = new Hono();

  app.get(`${API_PREFIX}/health`, (c) =>
    c.json<HealthResponse>({ ok: true, leadAuth: ctx.config.leadAuth, gate: gateOf(ctx) }),
  );

  app.get(`${API_PREFIX}/ui-state`, (c) =>
    c.json<UiStateResponse>({ uiState: getUiState(ctx.db) }),
  );

  app.patch(`${API_PREFIX}/ui-state`, async (c) => {
    const parsed = uiStatePatch.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid("Invalid UI state.");

    return c.json<UiStateResponse>({ uiState: saveUiState(ctx.db, parsed.data) });
  });

  /** A link in something an agent wrote, opened in your browser so the app's window stays the app. */
  app.post(routes.openLink(), async (c) => {
    const parsed = openLinkBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid("Expected { url }, a web address.");

    try {
      openInBrowser(new URL(parsed.data.url));
    } catch (error) {
      throw invalid((error as Error).message);
    }
    return c.body(null, 204);
  });

  /** The live feed of every conversation, and of what changed outside them. Open for as long as the app is. */
  app.get(`${API_PREFIX}/events`, (c) =>
    streamSSE(c, async (stream) => {
      const send = (event: StreamEvent) =>
        void stream.writeSSE({ event: event.type, data: JSON.stringify(event) });

      // The stream names itself first, so the window can ask for terminals on it.
      const terminals = ctx.terminalStreams.open(send);
      send({ type: "stream.opened", streamId: terminals.id });

      const unsubscribe = ctx.bus.subscribe(send);
      const heartbeat = setInterval(() => void stream.write(": ping\n\n"), HEARTBEAT_MS);

      await new Promise<void>((resolve) => stream.onAbort(resolve));

      clearInterval(heartbeat);
      unsubscribe();
      terminals.close();
    }),
  );

  return app;
}
