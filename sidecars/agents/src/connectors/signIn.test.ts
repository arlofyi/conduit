import type { Connector } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import { CATALOG } from "./catalog";
import { createMemorySecrets } from "./secrets";
import { transportOf } from "./service";
import { createSignIns, NeedsSignIn } from "./signIn";
import { wordsOf } from "./words";

/** Nothing listens here, so any attempt to reach the service fails at once. */
const UNREACHABLE = "http://127.0.0.1:1/mcp";

function connector(auth: Connector["auth"]): Connector {
  return {
    projectId: "conn_1",
    catalogId: null,
    url: UNREACHABLE,
    auth,
    summary: "",
    status: "connected",
    problem: null,
    tools: [],
    connectedAt: "2026-11-22T00:00:00.000Z",
  };
}

function setup() {
  const secrets = createMemorySecrets();
  const signIns = createSignIns({
    secrets,
    redirectUrl: "http://127.0.0.1:8530/api/connectors/signed-in",
    connectorOf: () => connector("oauth"),
  });
  return { secrets, signIns };
}

describe("the headers a service is sent", () => {
  it("are empty for a service that asks for nothing", async () => {
    const { signIns } = setup();
    expect(await signIns.headersFor(connector("none"))).toEqual({});
  });

  it("carry the token you pasted", async () => {
    const { secrets, signIns } = setup();
    secrets.save("conn_1", { token: "pasted" });

    expect(await signIns.headersFor(connector("token"))).toEqual({ Authorization: "Bearer pasted" });
  });

  it("carry the token from a browser sign-in while it is fresh", async () => {
    const { secrets, signIns } = setup();
    secrets.save("conn_1", {
      tokens: { access_token: "fresh", token_type: "Bearer", expires_in: 3_600 },
      tokensSavedAt: Date.now(),
    });

    expect(await signIns.headersFor(connector("oauth"))).toEqual({ Authorization: "Bearer fresh" });
  });

  it("carry a token that never said when it runs out", async () => {
    const { secrets, signIns } = setup();
    secrets.save("conn_1", { tokens: { access_token: "open-ended", token_type: "Bearer" }, tokensSavedAt: 1 });

    expect(await signIns.headersFor(connector("oauth"))).toEqual({ Authorization: "Bearer open-ended" });
  });

  it("need you when there is no sign-in at all", async () => {
    const { signIns } = setup();

    await expect(signIns.headersFor(connector("token"))).rejects.toThrow(NeedsSignIn);
    await expect(signIns.headersFor(connector("oauth"))).rejects.toThrow(NeedsSignIn);
  });

  it("need you when the token has run out and cannot be renewed", async () => {
    const { secrets, signIns } = setup();
    secrets.save("conn_1", {
      tokens: { access_token: "stale", token_type: "Bearer", expires_in: 3_600, refresh_token: "renew" },
      tokensSavedAt: Date.now() - 2 * 3_600_000,
    });

    await expect(signIns.headersFor(connector("oauth"))).rejects.toThrow(NeedsSignIn);
  });
});

describe("a sign-in that is finishing", () => {
  it("is refused when it was not started here", async () => {
    const { signIns } = setup();

    expect(signIns.isWaiting("made-up")).toBe(false);
    await expect(signIns.finish("made-up", "code")).rejects.toThrow("not started here");
  });
});

describe("the collection", () => {
  it("has no two services under one id or one address", () => {
    expect(new Set(CATALOG.map((entry) => entry.id)).size).toBe(CATALOG.length);
    expect(new Set(CATALOG.map((entry) => entry.url)).size).toBe(CATALOG.length);
  });

  it("reaches every service over https, and says where to make a token when one is needed", () => {
    for (const entry of CATALOG) {
      expect(new URL(entry.url).protocol, entry.id).toBe("https:");
      expect(entry.auth === "token" ? Boolean(entry.token) : !entry.token, entry.id).toBe(true);
    }
  });
});

describe("small things", () => {
  it("speaks the older transport only to an address ending in /sse", () => {
    expect(transportOf("https://mcp.squareup.com/sse")).toBe("sse");
    expect(transportOf("https://mcp.linear.app/mcp")).toBe("http");
    expect(transportOf("https://mcp.stripe.com")).toBe("http");
  });

  it("says a tool's name as words", () => {
    expect(wordsOf("search_issues")).toBe("search issues");
    expect(wordsOf("createPullRequest")).toBe("create pull request");
    expect(wordsOf("notion-fetch")).toBe("notion fetch");
  });
});
