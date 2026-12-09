import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, renameSync, writeSync, closeSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { ConnectorNotReady } from "./connectors";

/**
 * A connected service, served again on loopback for Conduit's own sessions.
 *
 * A coding agent (Claude, Codex, ...) cannot use a service that needs signing in: the
 * sign-in is held here, access tokens last about an hour, and a token written into an
 * agent's config would be stale almost at once and would sit on disk as a live secret.
 * So an agent is given an address on THIS program instead. Each call is forwarded to the
 * service with the current sign-in added (`target`, which refreshes), and the answer is
 * handed back as it comes: MCP's HTTP transport streams, so nothing is buffered.
 *
 * Who may call. An agent can put nothing in a header, so the address carries a key:
 * HMAC-SHA256(<data dir>/mcp-key, connector id). Derived, so an address stays good across
 * restarts; per connector, so one address opens one service. A request with an `Origin`
 * is a web page and is refused before the key is looked at, so this is no way for a page
 * to learn whether a key is right. Knowing the port is not enough.
 *
 * Nothing of the caller's reaches the service except the MCP headers below, and nothing
 * of the service's reaches the caller except its body, status and those same headers.
 */

export const PASS_THROUGH_PREFIX = "/api/mcp";

const SECRET_FILE = "mcp-key";

/** The secret the keys are derived from. Made once, 0600 from the start, never narrowed afterwards. */
export function loadPassThroughSecret(dataDir: string): string {
  return loadKeyFile(dataDir, SECRET_FILE);
}

/** One secret in one file of the data folder: read if it is whole, made otherwise. */
export function loadKeyFile(dataDir: string, name: string): string {
  const path = join(dataDir, name);
  if (existsSync(path)) {
    const kept = readFileSync(path, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(kept)) return kept;
  }

  mkdirSync(dataDir, { recursive: true });
  const secret = randomBytes(32).toString("hex");
  // Written beside it and renamed over: a reader never sees half a secret.
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  const file = openSync(temp, "wx", 0o600);
  try {
    writeSync(file, `${secret}\n`);
  } finally {
    closeSync(file);
  }
  renameSync(temp, path);
  return secret;
}

export function passThroughKey(secret: string, connectorId: string): string {
  return createHmac("sha256", secret).update(connectorId).digest("hex");
}

/** Compared in constant time, and only once the lengths agree: timingSafeEqual throws otherwise. */
export function keyMatches(secret: string, connectorId: string, given: string | undefined): boolean {
  if (!given) return false;
  const expected = Buffer.from(passThroughKey(secret, connectorId));
  const got = Buffer.from(given);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** The address an agent is given for one service, without host and port. */
export function passThroughPath(secret: string, connectorId: string): string {
  return `${PASS_THROUGH_PREFIX}/${connectorId}?key=${passThroughKey(secret, connectorId)}`;
}

/** Where a call goes, and the sign-in to send with it. */
export interface PassThroughTarget {
  url: string;
  headers: Record<string, string>;
}

interface Deps {
  secret: string;
  /** The service behind a connector, signed in. Throws ConnectorNotReady in words fit for the screen. */
  target: (connectorId: string) => Promise<PassThroughTarget>;
  /** Left out, the real one. */
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
}

/** What an MCP client says that the service needs to hear. Nothing else of the caller's is forwarded. */
const TO_SERVICE = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version", "last-event-id"];
/** What the service says that an MCP client needs to hear. */
const TO_CALLER = ["content-type", "mcp-session-id", "cache-control"];

export function passThroughRoutes({ secret, target, fetch: send = fetch }: Deps): Hono {
  const app = new Hono();

  app.all(`${PASS_THROUGH_PREFIX}/:connectorId`, async (c) => {
    const connectorId = c.req.param("connectorId");

    // First, so the answer says nothing about the key.
    if (c.req.header("origin")) return refusal(403, "A web page may not use this address.");
    if (!keyMatches(secret, connectorId, c.req.query("key"))) return refusal(401, "Missing or wrong key.");

    let to: PassThroughTarget;
    try {
      to = await target(connectorId);
    } catch (error) {
      if (error instanceof ConnectorNotReady) {
        return refusal(503, `${error.message} Do that in Conduit, under Settings, MCP servers.`);
      }
      throw error;
    }

    const headers = new Headers();
    for (const name of TO_SERVICE) {
      const value = c.req.header(name);
      if (value) headers.set(name, value);
    }
    // Last, so the sign-in is the service's own whatever the caller sent.
    for (const [name, value] of Object.entries(to.headers)) headers.set(name, value);

    const method = c.req.method;
    const hasBody = method !== "GET" && method !== "HEAD";

    let answer: Response;
    try {
      answer = await send(to.url, {
        method,
        headers,
        body: hasBody ? c.req.raw.body : undefined,
        // A request body that is a stream must say so.
        ...(hasBody ? { duplex: "half" } : {}),
        signal: c.req.raw.signal,
      } as RequestInit);
    } catch {
      return refusal(502, "The service could not be reached.");
    }

    const back = new Headers();
    for (const name of TO_CALLER) {
      const value = answer.headers.get(name);
      if (value) back.set(name, value);
    }
    // The body is handed on as the stream it is: an event stream must not wait to be whole.
    return new Response(answer.body, { status: answer.status, headers: back });
  });

  return app;
}

/** A refusal an MCP client can show: a JSON-RPC error, with the reason in words. */
function refusal(status: 401 | 403 | 502 | 503, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }), {
    status,
    headers: { "content-type": "application/json" },
  });
}
