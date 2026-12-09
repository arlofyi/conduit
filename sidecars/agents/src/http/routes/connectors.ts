import {
  API_PREFIX,
  CONNECTOR_NAME_MAX_LENGTH,
  routes,
  type CatalogResponse,
  type ConnectorResponse,
  type ConnectorsResponse,
} from "@rooms/shared";
import { Hono } from "hono";
import { z } from "zod";
import { CannotConnect } from "../../connectors/connectors";
import { getConnector } from "../../store/connectors";
import { getProject } from "../../store/projects";
import type { AppContext } from "../context";
import { HttpError, invalid, notFound } from "../errors";
import { passThroughPath } from "../../connectors/passThrough";
import { hostWords } from "../../conduit/hostWords";

const token = z.string().trim().min(8, "That token is too short.").max(4_000).optional();

const connectBody = z.union([
  z.object({ catalogId: z.string().min(1), token }),
  z.object({
    name: z.string().trim().min(2, "Give the service a name.").max(CONNECTOR_NAME_MAX_LENGTH),
    url: z.string().trim().min(8, "Give the service's address.").max(500),
    token,
  }),
]);

/**
 * Connectors: services you connected.
 *
 *   GET    /connectors/catalog       the collection to pick from
 *   POST   /connectors/catalog/:id/token-page   open the page where that service's token is made
 *   GET    /connectors               the ones you connected, and whether each is reachable
 *   POST   /connectors               connect one. Opens your browser if it wants a sign-in.
 *   POST   /connectors/:id/sign-in   send your browser to its sign-in page again
 *   POST   /connectors/:id/check     ask it again what it can do
 *   DELETE /connectors/:id           disconnect it, and forget its sign-in
 *   GET    /connectors/signed-in     where the service sends your browser back to
 *
 * Once connected, a connector is listed by /projects and has a room like any project.
 */
export function connectorRoutes(ctx: AppContext): Hono {
  const app = new Hono();
  // The app the browser tab sends the person back to (conduit/hostWords.ts).
  const { app: appName } = hostWords(ctx.config.embedded);

  function respond(connectorId: string): ConnectorResponse {
    const agent = getProject(ctx.db, connectorId);
    const connector = getConnector(ctx.db, connectorId);

    if (!agent || !connector || agent.kind !== "connector") throw notFound("That service");
    return { agent, connector };
  }

  // The address Conduit registers with a coding agent for this service: a path on this
  // sidecar, with its key. Asked for with the sidecar's token like every route here.
  app.get(`${API_PREFIX}/connectors/:connectorId/mcp-address`, (c) => {
    const { connector } = respond(c.req.param("connectorId"));
    return c.json({ path: passThroughPath(ctx.passThroughSecret, connector.projectId) });
  });

  app.get(routes.connectorCatalog(), (c) => c.json<CatalogResponse>({ entries: [...ctx.connectors.catalog()] }));

  app.post(`${API_PREFIX}/connectors/catalog/:catalogId/token-page`, (c) => {
    if (!ctx.connectors.openTokenPage(c.req.param("catalogId"))) throw notFound("That service's token page");
    return c.body(null, 204);
  });

  app.get(routes.connectors(), (c) => c.json<ConnectorsResponse>({ connectors: ctx.connectors.list() }));

  app.post(routes.connectors(), async (c) => {
    const parsed = connectBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? "Invalid request.");

    try {
      return c.json<ConnectorResponse>(await ctx.connectors.connect(parsed.data), 201);
    } catch (error) {
      if (error instanceof CannotConnect) throw new HttpError("conflict", error.message);
      throw error;
    }
  });

  app.post(`${API_PREFIX}/connectors/:connectorId/sign-in`, async (c) => {
    const { agent } = respond(c.req.param("connectorId"));
    await ctx.connectors.signIn(agent.id);
    return c.json<ConnectorResponse>(respond(agent.id));
  });

  app.post(`${API_PREFIX}/connectors/:connectorId/check`, async (c) => {
    const { agent } = respond(c.req.param("connectorId"));
    await ctx.connectors.check(agent.id);
    return c.json<ConnectorResponse>(respond(agent.id));
  });

  app.delete(`${API_PREFIX}/connectors/:connectorId`, (c) => {
    const { agent } = respond(c.req.param("connectorId"));
    ctx.connectors.disconnect(agent.id);
    return c.body(null, 204);
  });

  // Reached by your browser, which has no sidecar token. server.ts lets it through
  // only when its `state` is one this sidecar handed out for a sign-in still under way.
  app.get(routes.connectorSignedIn(), async (c) => {
    const { state, code, error } = c.req.query();

    if (error || !state || !code) {
      return c.html(page("Sign-in was not finished", `Nothing was connected. You can close this tab and try again from ${appName}.`), 400);
    }

    try {
      const agent = await ctx.connectors.signedIn(state, code);
      return c.html(page(`${agent.displayName} is connected`, `You can close this tab and go back to ${appName}.`));
    } catch (failure) {
      console.error("[sidecar] a sign-in could not be finished:", failure);
      return c.html(page("Sign-in could not be finished", `The service did not hand over a sign-in. Try again from ${appName}.`), 400);
    }
  });

  return app;
}

/** The one page the sidecar ever serves: what your browser shows when it comes back from a service. */
function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 16px/1.5 -apple-system, system-ui, sans-serif; }
  main { max-width: 26rem; padding: 2rem; text-align: center; }
  h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
  p { margin: 0; opacity: 0.7; }
</style>
<main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p></main>
</html>`;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
