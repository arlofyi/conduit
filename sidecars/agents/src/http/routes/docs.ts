import {
  API_PREFIX,
  YOU,
  type CreateDocRequest,
  type DocResponse,
  type DocSearchResponse,
  type DocsResponse,
  type DocVersionResponse,
  type DocVersionsResponse,
  type UpdateDocRequest,
} from "@rooms/shared";
import { Hono } from "hono";
import { z } from "zod";
import { DocsRefused } from "../../docs/docs";
import type { AppContext } from "../context";
import { HttpError, invalid } from "../errors";

// Only the shape of a request is checked here. What a doc may say is decided in docs/docs.ts,
// so that an agent's tool and the app are held to the same rules.
const fields = {
  title: z.string(),
  body: z.string(),
  icon: z.string().nullable(),
  projectId: z.string().nullable(),
  parentId: z.string().nullable(),
  taskIds: z.array(z.string()),
};

const createBody = z.object(fields).partial() satisfies z.ZodType<CreateDocRequest>;

const updateBody = z
  .object({ ...fields, rank: z.number().finite(), baseVersion: z.number().int().positive() })
  .partial() satisfies z.ZodType<UpdateDocRequest>;

async function parseBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) throw invalid("That is not a doc as Rooms expects one.");
  return parsed.data;
}

// Written out, as in every route file, so the router knows the name of the parameter. They match docRoutes.
const DOCS = `${API_PREFIX}/docs`;
const DOC = `${API_PREFIX}/docs/:docId`;
const VERSION = `${DOC}/versions/:version`;

const REFUSED_AS = { invalid: "invalid_request", missing: "not_found", conflict: "conflict" } as const;

/**
 * Docs, for the app. Everything done through these routes is done by you,
 * and is kept in a doc's history as yours.
 *
 *   GET    /docs                          every doc, without its words
 *   GET    /docs/search?q=                the docs that hold some words
 *   POST   /docs                          make one
 *   GET    /docs/:id                      one doc, with its words
 *   PATCH  /docs/:id                      change it
 *   DELETE /docs/:id                      delete it, and every doc under it
 *   GET    /docs/:id/versions             its kept saves, newest first
 *   GET    /docs/:id/versions/:n          one of them, with its words
 *   POST   /docs/:id/versions/:n/restore  make that one current again
 */
export function docRoutes(ctx: AppContext): Hono {
  const app = new Hono();
  const { docs } = ctx;

  // A refusal from the docs is answered here. Anything else goes on to the app's own handler.
  app.onError((error, c) => {
    if (!(error instanceof DocsRefused)) throw error;

    const refusal = new HttpError(REFUSED_AS[error.why], error.message);
    return c.json(refusal.toBody(), refusal.status);
  });

  app.get(DOCS, (c) => c.json<DocsResponse>({ docs: docs.list() }));

  // Before the route for one doc, or "search" would be taken for a doc's id.
  app.get(`${DOCS}/search`, (c) => c.json<DocSearchResponse>({ docs: docs.search(c.req.query("q") ?? "") }));

  app.post(DOCS, async (c) => {
    const doc = docs.create(await parseBody(c.req.raw, createBody), YOU);
    return c.json<DocResponse>({ doc }, 201);
  });

  app.get(DOC, (c) => c.json<DocResponse>({ doc: docs.get(c.req.param("docId")) }));

  app.patch(DOC, async (c) => {
    const doc = docs.update(c.req.param("docId"), await parseBody(c.req.raw, updateBody), YOU);
    return c.json<DocResponse>({ doc });
  });

  app.delete(DOC, (c) => {
    docs.remove(c.req.param("docId"));
    return c.body(null, 204);
  });

  app.get(`${DOC}/versions`, (c) => c.json<DocVersionsResponse>({ versions: docs.versions(c.req.param("docId")) }));

  app.get(VERSION, (c) =>
    c.json<DocVersionResponse>({ version: docs.version(c.req.param("docId"), numberOf(c.req.param("version"))) }),
  );

  app.post(`${VERSION}/restore`, (c) =>
    c.json<DocResponse>({ doc: docs.restore(c.req.param("docId"), numberOf(c.req.param("version")), YOU) }),
  );

  return app;
}

function numberOf(version: string): number {
  const number = Number(version);
  if (!Number.isInteger(number) || number < 1) throw invalid("A version is a whole number, from 1.");
  return number;
}
