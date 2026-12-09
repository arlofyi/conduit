import { timingSafeEqual } from "node:crypto";
import { serve, type ServerType } from "@hono/node-server";
import { routes, type ApiErrorBody } from "@rooms/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { TOKEN_HEADER } from "../runtimeFile";
import type { AppContext } from "./context";
import { HttpError } from "./errors";
import { agentRoutes } from "./routes/agents";
import { leadRoutes } from "./routes/leads";
import { artifactPageRoutes } from "./routes/artifactPages";
import { artifactRoutes } from "./routes/artifacts";
import { getArtifact } from "../store/artifacts";
import { connectorRoutes } from "./routes/connectors";
import { docRoutes } from "./routes/docs";
import { appRoutes } from "./routes/app";
import { conversationRoutes } from "./routes/conversations";
import { productRoutes } from "./routes/products";
import { ownProjectRoutes } from "./routes/ownProjects";
import { projectRoutes } from "./routes/projects";
import { roomRoutes } from "./routes/rooms";
import { sessionInsightRoutes } from "./routes/sessionInsight";
import { inAppBrowserRoutes } from "./routes/browser";
import { nowBoardRoutes } from "./routes/now";
import { timelineRoutes } from "./routes/timeline";
import { scheduleRoutes } from "./routes/schedules";
import { sessionRoutes } from "./routes/sessions";
import { sessionToolRoutes } from "./routes/sessionTools";
import { isBlockedWhenEmbedded } from "../config";
import { passThroughRoutes } from "../connectors/passThrough";
import { settingRoutes } from "./routes/settings";
import { taskRoutes } from "./routes/tasks";

export { TOKEN_HEADER };

/**
 * The sidecar's HTTP API.
 *
 * It listens on 127.0.0.1 only, but any page open in a browser can reach
 * localhost. So every request must carry the token written at boot, and a
 * request from a web origin other than the app's own is refused outright.
 *
 * One request cannot carry the token: your browser coming back from a
 * service you signed in to. It is let through on the strength of its `state`,
 * a long random value this sidecar made for that one sign-in.
 */
export function createApp(ctx: AppContext): Hono {
  const app = new Hono();

  // The built app's webview is a different origin from 127.0.0.1, so it needs CORS.
  app.use(cors({ origin: ctx.config.allowedOrigins, allowHeaders: ["content-type", TOKEN_HEADER], allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"] }));

  // Inside Conduit, what reaches a session, a terminal or the browser does not exist.
  // Before the token check on purpose: these paths are closed to everyone, so there is
  // nothing for a token to open and no reason to say whether one was right.
  if (ctx.config.embedded) {
    app.use(async (c, next) => {
      if (isBlockedWhenEmbedded(c.req.path)) throw new HttpError("not_found", "Not available inside Conduit.");
      await next();
    });
  }

  // A connected service, served again for Conduit's own sessions. Mounted BEFORE the
  // token check on purpose: an agent cannot send the sidecar's token, so this route has
  // its own door (a key in the address, any Origin refused; see passThrough.ts).
  app.route("/", passThroughRoutes({ secret: ctx.passThroughSecret, target: (id) => ctx.connectors.target(id) }));

  // An agent's page, for the frame Conduit shows it in. Before the token check for the
  // same reason: a frame cannot send the token. Its door is in routes/artifactPages.ts.
  app.route("/", artifactPageRoutes({ secret: ctx.pageSecret, find: (id) => getArtifact(ctx.db, id) }));

  app.use(async (c, next) => {
    const origin = c.req.header("origin");
    if (origin && !ctx.config.allowedOrigins.includes(origin)) {
      throw new HttpError("unauthorized", "This origin may not call the sidecar.");
    }
    if (isReturnFromSignIn(c.req.method, c.req.path, c.req.query("state"))) return next();

    const given = c.req.header(TOKEN_HEADER);
    if (isSessionTools(c.req.path) && tokensMatch(given, ctx.toolsToken)) return next();

    if (!tokensMatch(given, ctx.token)) {
      throw new HttpError("unauthorized", "Missing or wrong sidecar token.");
    }
    await next();
  });

  app.route("/", appRoutes(ctx));
  app.route("/", projectRoutes(ctx));
  app.route("/", ownProjectRoutes(ctx));
  app.route("/", agentRoutes(ctx));
  // A project's Lead exists only inside Conduit, which is what hands over its addresses.
  if (ctx.config.embedded) app.route("/", leadRoutes(ctx));
  app.route("/", artifactRoutes(ctx));
  app.route("/", connectorRoutes(ctx));
  app.route("/", docRoutes(ctx));
  app.route("/", productRoutes(ctx));
  app.route("/", roomRoutes(ctx));
  app.route("/", scheduleRoutes(ctx));
  app.route("/", sessionRoutes(ctx));
  app.route("/", sessionToolRoutes(ctx));
  app.route("/", sessionInsightRoutes(ctx));
  app.route("/", timelineRoutes(ctx));
  app.route("/", nowBoardRoutes(ctx));
  app.route("/", inAppBrowserRoutes(ctx));
  app.route("/", settingRoutes(ctx));
  app.route("/", taskRoutes(ctx));
  app.route("/", conversationRoutes(ctx));

  /** A hosted session's agent calling its tools. It carries its own, longer-lived secret. */
  function isSessionTools(path: string): boolean {
    return path.startsWith(`${routes.sessionTools("")}`);
  }

  function isReturnFromSignIn(method: string, path: string, state: string | undefined): boolean {
    return method === "GET" && path === routes.connectorSignedIn() && !!state && ctx.connectors.isWaitingFor(state);
  }

  app.notFound((c) =>
    c.json<ApiErrorBody>({ error: { code: "not_found", message: "No such route." } }, 404),
  );

  app.onError((error, c) => {
    if (error instanceof HttpError) return c.json(error.toBody(), error.status);

    console.error(`[sidecar] ${c.req.method} ${c.req.path} failed:`, error);
    return c.json<ApiErrorBody>(
      { error: { code: "internal", message: "Something went wrong in the sidecar." } },
      500,
    );
  });

  return app;
}

function tokensMatch(given: string | undefined, expected: string): boolean {
  if (!given || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

/**
 * Listens on the configured port. The port is fixed, not searched for,
 * because the app's dev proxy has to know it before the sidecar is running.
 */
export function listen(app: Hono, port: number): Promise<ServerType> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port });

    server.once("listening", () => resolve(server));
    server.once("error", (error: NodeJS.ErrnoException) =>
      reject(
        error.code === "EADDRINUSE"
          ? new Error(`Port ${port} is taken. Is another sidecar running? Set ROOMS_SIDECAR_PORT to use a different one.`)
          : error,
      ),
    );
  });
}
