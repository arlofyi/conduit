import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createLeadLinks, type LeadLinks } from "../../leads/conduitLead";
import { openMemoryDb } from "../../store/db";
import { listDirectChats } from "../../store/directChats";
import type { AppContext } from "../context";
import { leadRoutes } from "./leads";

const FLEET = "http://127.0.0.1:8475/mcp?lead=p1&key=k";
const NEWS = "http://127.0.0.1:8475/lead-news?lead=p1&key=k";

let ctx: AppContext;
let links: LeadLinks;
let watched: string[];

beforeEach(() => {
  const conduitDataDir = mkdtempSync(join(tmpdir(), "conduit-lead-route-"));
  writeFileSync(
    join(conduitDataDir, "state.json"),
    JSON.stringify({ projects: [{ id: "p1", name: "Arlo", path: "/r", sessions: [] }] }),
  );
  links = createLeadLinks();
  watched = [];
  ctx = {
    config: { conduitDataDir, embedded: true },
    db: openMemoryDb(),
    leadLinks: links,
    watchLeadNews: (projectId: string) => void watched.push(projectId),
  } as unknown as AppContext;
});

/** The route under the same kind of error handler the real server puts over every route. */
function app() {
  const routes = leadRoutes(ctx);
  routes.onError((error, c) => c.json({ message: error.message }, (error as { status?: number }).status === 400 ? 400 : 404));
  return routes;
}

const open = (body: unknown) =>
  app().request("/api/leads/open", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("POST /leads/open", () => {
  it("answers with the project's own chat, keeps the addresses and starts asking for news", async () => {
    const response = await open({ projectId: "p1", fleetUrl: FLEET, newsUrl: NEWS });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ conversationId: listDirectChats(ctx.db)[0]!.id });
    expect(links.get("p1")).toEqual({ fleetUrl: FLEET, newsUrl: NEWS });
    expect(watched).toEqual(["p1"]);
  });

  it("answers with the same chat when opened again, and takes the new addresses", async () => {
    const first = await (await open({ projectId: "p1", fleetUrl: FLEET, newsUrl: NEWS })).json();
    const moved = FLEET.replace("8475", "8476");
    const second = await (await open({ projectId: "p1", fleetUrl: moved, newsUrl: NEWS })).json();

    expect(second).toEqual(first);
    expect(links.get("p1")!.fleetUrl).toBe(moved);
  });

  it("refuses a project Conduit does not have, and keeps nothing", async () => {
    const response = await open({ projectId: "nope", fleetUrl: FLEET, newsUrl: NEWS });

    expect(response.status).toBe(404);
    expect(((await response.json()) as { message: string }).message).toMatch(/not found/i);
    expect(links.get("nope")).toBeNull();
    expect(watched).toEqual([]);
  });

  it.each([
    ["another host", "https://example.com/mcp?lead=p1&key=k"],
    ["a name that only looks local", "http://127.0.0.1.example.com/mcp"],
    ["localhost by name", "http://localhost:8475/mcp"],
  ])("refuses an address that is %s", async (_label, fleetUrl) => {
    const response = await open({ projectId: "p1", fleetUrl, newsUrl: NEWS });

    expect(response.status).toBe(400);
    expect(((await response.json()) as { message: string }).message).toMatch(/not an address of Conduit/);
    expect(links.get("p1")).toBeNull();
  });
});
