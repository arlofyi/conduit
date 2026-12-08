import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConnectorNotReady } from "./connectors";
import { keyMatches, loadPassThroughSecret, passThroughKey, passThroughPath, passThroughRoutes } from "./passThrough";

const SECRET = "a".repeat(64);

describe("the pass-through's key", () => {
  it("is made once, kept private, and read back the same", () => {
    const dir = mkdtempSync(join(tmpdir(), "passthrough-"));
    const first = loadPassThroughSecret(dir);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(loadPassThroughSecret(dir)).toBe(first);
    expect(readFileSync(join(dir, "mcp-key"), "utf8").trim()).toBe(first);
    // Windows has no such mode: there the file is the user's by where it is kept.
    if (process.platform !== "win32") expect(statSync(join(dir, "mcp-key")).mode & 0o777).toBe(0o600);
  });

  it("belongs to one service and one secret", () => {
    const key = passThroughKey(SECRET, "conn_1");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(passThroughKey(SECRET, "conn_1")).toBe(key);
    expect(passThroughKey(SECRET, "conn_2")).not.toBe(key);
    expect(passThroughKey("b".repeat(64), "conn_1")).not.toBe(key);

    expect(keyMatches(SECRET, "conn_1", key)).toBe(true);
    expect(keyMatches(SECRET, "conn_2", key)).toBe(false);
    for (const wrong of [undefined, "", "nope", key.slice(1), `${key}0`]) {
      expect(keyMatches(SECRET, "conn_1", wrong)).toBe(false);
    }
  });

  it("is carried in the address an agent is given", () => {
    expect(passThroughPath(SECRET, "conn_1")).toBe(`/api/mcp/conn_1?key=${passThroughKey(SECRET, "conn_1")}`);
  });
});

describe("the pass-through", () => {
  /** A service that records what reached it and answers as told. */
  function setup(answer: () => Response = () => new Response("{}", { status: 200 })) {
    const seen: Array<{ url: string; method: string; headers: Record<string, string>; body: string }> = [];
    const app = passThroughRoutes({
      secret: SECRET,
      target: async (id) => {
        if (id === "gone") throw new ConnectorNotReady("Sentry needs you to sign in again.");
        return { url: "https://mcp.example.com/mcp", headers: { authorization: "Bearer fresh-token" } };
      },
      fetch: async (input, init) => {
        const headers: Record<string, string> = {};
        new Headers(init?.headers).forEach((value, name) => (headers[name] = value));
        const body = init?.body ? await new Response(init.body as ConstructorParameters<typeof Response>[0]).text() : "";
        seen.push({ url: String(input), method: init?.method ?? "GET", headers, body });
        return answer();
      },
    });
    const call = (path: string, init?: RequestInit) => app.request(path, init);
    return { call, seen, path: (id = "conn_1") => passThroughPath(SECRET, id) };
  }

  it("forwards a call to the service with the sign-in added, and hands back its answer", async () => {
    const { call, seen, path } = setup(
      () => new Response('{"jsonrpc":"2.0","id":1,"result":{}}', { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "s-9", "set-cookie": "x=1" } }),
    );
    const response = await call(path(), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-session-id": "s-9", "mcp-protocol-version": "2025-06-18", cookie: "leak=1", authorization: "Bearer agents-own" },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://mcp.example.com/mcp");
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.body).toBe('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
    // The service's own sign-in, never whatever the caller sent; and nothing else of the caller's.
    expect(seen[0]!.headers.authorization).toBe("Bearer fresh-token");
    expect(seen[0]!.headers["mcp-session-id"]).toBe("s-9");
    expect(seen[0]!.headers["mcp-protocol-version"]).toBe("2025-06-18");
    expect(seen[0]!.headers.accept).toBe("application/json, text/event-stream");
    expect(seen[0]!.headers.cookie).toBeUndefined();

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"jsonrpc":"2.0","id":1,"result":{}}');
    expect(response.headers.get("mcp-session-id")).toBe("s-9");
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("passes the service's own status through", async () => {
    const { call, path } = setup(() => new Response(null, { status: 202 }));
    expect((await call(path(), { method: "POST", body: "{}" })).status).toBe(202);
  });

  it("refuses a missing or wrong key before anything is forwarded", async () => {
    const { call, seen } = setup();
    for (const address of ["/api/mcp/conn_1", "/api/mcp/conn_1?key=nope", `/api/mcp/conn_2?key=${passThroughKey(SECRET, "conn_1")}`]) {
      expect((await call(address, { method: "POST", body: "{}" })).status).toBe(401);
    }
    expect(seen).toEqual([]);
  });

  it("refuses a web page, even one with the right key", async () => {
    const { call, seen, path } = setup();
    const response = await call(path(), { method: "POST", headers: { origin: "http://localhost:3000" }, body: "{}" });
    expect(response.status).toBe(403);
    expect(seen).toEqual([]);
  });

  it("says in words what to do when the service needs signing in again", async () => {
    const { call, seen, path } = setup();
    const response = await call(path("gone"), { method: "POST", body: '{"jsonrpc":"2.0","id":7,"method":"tools/list"}' });
    expect(response.status).toBe(503);
    const body = (await response.json()) as { jsonrpc: string; error: { message: string } };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.error.message).toContain("sign in again");
    expect(seen).toEqual([]);
  });

  it("answers 502 in words when the service cannot be reached", async () => {
    const app = passThroughRoutes({
      secret: SECRET,
      target: async () => ({ url: "https://mcp.example.com/mcp", headers: {} }),
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const response = await app.request(passThroughPath(SECRET, "conn_1"), { method: "POST", body: "{}" });
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: { message: string } }).error.message).toContain("could not be reached");
  });
});
