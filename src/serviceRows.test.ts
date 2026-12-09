import { describe, expect, it } from "vitest";
import { disconnectQuestion, outcomeLine, serviceRowState, unlistedServices, type ServiceState } from "./serviceRows";
import type { McpServer } from "./agents";

const svc = (id: string, status: ServiceState["status"], problem: string | null = null): ServiceState => ({
  connectorId: id,
  name: id,
  status,
  problem,
});
const row = (name: string, serviceId?: string): McpServer =>
  serviceId ? { name, transport: "http", url: "http://127.0.0.1:8559/x?key=k", serviceId } : { name, transport: "stdio", command: "npx" };

describe("serviceRowState", () => {
  it("claims nothing while the engine has not answered, and keeps the switches", () => {
    expect(serviceRowState("c1", null)).toEqual({
      line: "Service · the agents engine is not answering",
      tone: "warn",
      action: null,
      canSwitchOn: true,
    });
  });

  it("a working service has no action and may be switched on", () => {
    expect(serviceRowState("c1", [svc("c1", "connected")])).toMatchObject({ tone: "ok", action: null, canSwitchOn: true });
  });

  it("a service that needs a sign-in offers one, and no agent is switched on for it meanwhile", () => {
    expect(serviceRowState("c1", [svc("c1", "needs_sign_in")])).toEqual({
      line: "Service · needs you to sign in again",
      tone: "warn",
      action: "sign-in",
      canSwitchOn: false,
    });
  });

  it("a failed service says the engine's reason, offers another check, and is not switched on", () => {
    expect(serviceRowState("c1", [svc("c1", "failed", "Sentry could not be reached.")])).toEqual({
      line: "Service · Sentry could not be reached",
      tone: "bad",
      action: "check",
      canSwitchOn: false,
    });
    expect(serviceRowState("c1", [svc("c1", "failed")]).line).toBe("Service · could not be reached");
  });

  it("a row whose service is gone says so", () => {
    expect(serviceRowState("c1", [svc("c2", "connected")])).toMatchObject({ line: "Service · no longer connected", canSwitchOn: false });
  });

  it("never lets a multi-line reason break the row", () => {
    expect(serviceRowState("c1", [svc("c1", "failed", "a\n  b")]).line).toBe("Service · a b");
  });
});

describe("unlistedServices", () => {
  it("lists a connected service that has no row, so it can still be disconnected", () => {
    const services = [svc("c1", "connected"), svc("c2", "failed")];
    expect(unlistedServices([row("local"), row("sentry", "c1")], services).map((s) => s.connectorId)).toEqual(["c2"]);
  });

  it("lists nothing when the engine did not answer", () => {
    expect(unlistedServices([], null)).toEqual([]);
  });
});

describe("disconnectQuestion", () => {
  it("says what is forgotten, and how many agents lose it", () => {
    expect(disconnectQuestion("Sentry", 0)).toBe(
      "Disconnect Sentry? Conduit forgets its sign-in and its chat leaves the sidebar. To use it again you connect it and sign in again.",
    );
    expect(disconnectQuestion("Sentry", 1)).toContain("taken out of the 1 agent it is on");
    expect(disconnectQuestion("Sentry", 3)).toContain("taken out of the 3 agents it is on");
  });
});

describe("outcomeLine", () => {
  it("says where a sign-in continues", () => {
    expect(outcomeLine("sign-in", "Sentry", { status: "needs_sign_in", problem: null })).toBe("Finish signing in to Sentry in your browser.");
  });
  it("says the engine's reason when the service said no, instead of claiming a browser opened", () => {
    expect(outcomeLine("sign-in", "Sentry", { status: "failed", problem: "Sentry would not let Conduit start a sign-in." })).toBe(
      "Sentry would not let Conduit start a sign-in.",
    );
    expect(outcomeLine("check", "Sentry", { status: "failed", problem: null })).toBe("Sentry could not be reached.");
  });
  it("says when a check brought it back, or found it wants a sign-in", () => {
    expect(outcomeLine("check", "Sentry", { status: "connected", problem: null })).toBe("Sentry is working again.");
    expect(outcomeLine("check", "Sentry", { status: "needs_sign_in", problem: null })).toBe("Sentry answered, and needs you to sign in again.");
  });
});
