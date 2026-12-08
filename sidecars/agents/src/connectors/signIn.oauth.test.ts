import type { Connector } from "@rooms/shared";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMemorySecrets } from "./secrets";
import { createSignIns } from "./signIn";

/**
 * A whole browser sign-in against a service that lives in this test: it
 * says where to sign in, lets an app register itself, and trades a code or a
 * renewal token for an access token. Only the person clicking "Allow" is
 * played by the test.
 */

const REDIRECT = "http://127.0.0.1:8530/api/connectors/signed-in";

let server: Server;
let origin: string;
/** Every form posted to the token endpoint, in order. */
let tokenRequests: URLSearchParams[];
let registrations: Array<Record<string, unknown>>;

beforeAll(async () => {
  server = createServer(async (request, response) => {
    const body = await new Promise<string>((resolve) => {
      let text = "";
      request.on("data", (chunk) => (text += chunk));
      request.on("end", () => resolve(text));
    });
    const json = (value: unknown, status = 200) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };

    switch (new URL(request.url ?? "/", origin).pathname) {
      case "/.well-known/oauth-protected-resource/mcp":
        return json({ resource: `${origin}/mcp`, authorization_servers: [origin] });

      case "/.well-known/oauth-authorization-server":
        return json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        });

      case "/register": {
        const asked = JSON.parse(body) as Record<string, unknown>;
        registrations.push(asked);
        return json({ ...asked, client_id: "rooms-client" }, 201);
      }

      case "/token": {
        const form = new URLSearchParams(body);
        tokenRequests.push(form);
        const renewed = form.get("grant_type") === "refresh_token";
        return json({
          access_token: renewed ? "second-token" : "first-token",
          token_type: "Bearer",
          expires_in: 3_600,
          refresh_token: "renew-me",
        });
      }

      default:
        return json({ error: "not_found" }, 404);
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => void server.close(() => resolve())));

function setup() {
  tokenRequests = [];
  registrations = [];

  const connector: Connector = {
    projectId: "conn_1",
    catalogId: null,
    url: `${origin}/mcp`,
    auth: "oauth",
    summary: "",
    status: "needs_sign_in",
    problem: null,
    tools: [],
    connectedAt: "2026-11-22T00:00:00.000Z",
  };
  const secrets = createMemorySecrets();
  const signIns = createSignIns({ secrets, redirectUrl: REDIRECT, connectorOf: () => connector });

  return { connector, secrets, signIns };
}

describe("signing in through the browser", () => {
  it("registers Rooms, and sends the browser to the service with a challenge only Rooms can answer", async () => {
    const { connector, signIns } = setup();

    const page = await signIns.begin(connector);

    expect(registrations).toHaveLength(1);
    expect(registrations[0]).toMatchObject({ client_name: "Conduit Rooms", redirect_uris: [REDIRECT] });

    expect(page?.origin + page!.pathname).toBe(`${origin}/authorize`);
    expect(page?.searchParams.get("client_id")).toBe("rooms-client");
    expect(page?.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(page?.searchParams.get("code_challenge_method")).toBe("S256");
    expect(page?.searchParams.get("code_challenge")).toBeTruthy();
    expect(signIns.isWaiting(page!.searchParams.get("state")!)).toBe(true);
  });

  it("trades the code for a token when the browser comes back, once", async () => {
    const { connector, signIns } = setup();
    const state = (await signIns.begin(connector))!.searchParams.get("state")!;

    expect(await signIns.finish(state, "the-code")).toBe("conn_1");

    expect(tokenRequests[0]?.get("code")).toBe("the-code");
    expect(tokenRequests[0]?.get("code_verifier")).toBeTruthy();
    expect(await signIns.headersFor(connector)).toEqual({ Authorization: "Bearer first-token" });

    // The same return cannot be replayed.
    expect(signIns.isWaiting(state)).toBe(false);
    await expect(signIns.finish(state, "the-code")).rejects.toThrow("not started here");
  });

  it("does not register again for a second sign-in", async () => {
    const { connector, signIns } = setup();
    await signIns.begin(connector);
    await signIns.begin(connector);

    expect(registrations).toHaveLength(1);
  });

  it("renews a token that has run out, without you, and only once for two callers", async () => {
    const { connector, secrets, signIns } = setup();
    const state = (await signIns.begin(connector))!.searchParams.get("state")!;
    await signIns.finish(state, "the-code");

    // Two hours pass.
    secrets.save("conn_1", { tokensSavedAt: Date.now() - 2 * 3_600_000 });

    const [first, second] = await Promise.all([signIns.headersFor(connector), signIns.headersFor(connector)]);

    expect(first).toEqual({ Authorization: "Bearer second-token" });
    expect(second).toEqual(first);
    expect(tokenRequests.filter((form) => form.get("grant_type") === "refresh_token")).toHaveLength(1);
  });
});
