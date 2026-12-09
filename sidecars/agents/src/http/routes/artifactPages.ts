import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { loadKeyFile } from "../../connectors/passThrough";

/**
 * An agent's page, served for the frame Conduit shows it in.
 *
 * Rooms fills its frame from a string. Conduit cannot: a frame filled that way takes on
 * the policy of the window that holds it, and Conduit's window allows no inline script,
 * which is what a page is made of. So the page is served from here, where it has a
 * policy of its own, sent as a header.
 *
 * A frame cannot send the sidecar's token, so this route has its own door, mounted
 * before the token check (http/server.ts): a key in the address, derived per page as
 * HMAC-SHA256(<data dir>/artifact-page-key, artifact id), and any request with an
 * `Origin` refused first. A sandboxed frame's own load sends none; a script's fetch does.
 * A wrong key and a page that does not exist get the same answer.
 */

export const ARTIFACT_PAGE_PREFIX = "/api/artifact-pages";

const SECRET_FILE = "artifact-page-key";

/**
 * What a page may do: inline styles and scripts, fonts from Google, scripts from three
 * well-known library hosts, and no network request of its own. So a page cannot send
 * what it was given anywhere, and cannot pull in code from a place nobody chose.
 */
export const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com data:",
  "img-src data: blob:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

const LOCK = `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">`;

/** The page with the policy as its first element too, where no earlier tag of the page's can pre-empt it. */
export function sealed(html: string): string {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? "";
  return `${doctype || "<!doctype html>"}${LOCK}${html.slice(doctype.length)}`;
}

export function loadPageSecret(dataDir: string): string {
  return loadKeyFile(dataDir, SECRET_FILE);
}

export function pageKey(secret: string, artifactId: string): string {
  return createHmac("sha256", secret).update(artifactId).digest("hex");
}

/** The address of one page, without host and port. */
export function pagePath(secret: string, artifactId: string): string {
  return `${ARTIFACT_PAGE_PREFIX}/${artifactId}?key=${pageKey(secret, artifactId)}`;
}

/** Compared in constant time, and only once the lengths agree: timingSafeEqual throws otherwise. */
function keyMatches(secret: string, artifactId: string, given: string | undefined): boolean {
  if (!given) return false;
  const expected = Buffer.from(pageKey(secret, artifactId));
  const got = Buffer.from(given);
  return got.length === expected.length && timingSafeEqual(got, expected);
}

interface Deps {
  secret: string;
  find: (artifactId: string) => { html: string } | null;
}

const NOT_HERE = "That page was not found.";

export function artifactPageRoutes({ secret, find }: Deps): Hono {
  const app = new Hono();

  app.get(`${ARTIFACT_PAGE_PREFIX}/:artifactId`, (c) => {
    // First, so the answer says nothing about the key.
    if (c.req.header("origin")) return c.text("A web page may not use this address.", 403);

    const artifactId = c.req.param("artifactId");
    const page = keyMatches(secret, artifactId, c.req.query("key")) ? find(artifactId) : null;
    if (!page) return c.text(NOT_HERE, 404);

    return c.body(sealed(page.html), 200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": PAGE_POLICY,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    });
  });

  return app;
}
