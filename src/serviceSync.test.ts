import { describe, expect, it } from "vitest";
import { serviceSync, type ConnectedService } from "./serviceSync";
import type { McpServer } from "./agents";

const svc = (id: string, handle: string, url = `http://127.0.0.1:8559/api/mcp/${id}?key=k`): ConnectedService => ({ connectorId: id, handle, url });
const row = (name: string, serviceId?: string, url = "http://127.0.0.1:8559/api/mcp/c1?key=k"): McpServer =>
  serviceId ? { name, transport: "http", url, serviceId } : { name, transport: "stdio", command: "npx" };

describe("serviceSync", () => {
  it("adds a connected service the list does not have, as an http server at its pass-through address", () => {
    expect(serviceSync([], [svc("c1", "sentry")])).toEqual({
      add: [{ name: "sentry", transport: "http", url: "http://127.0.0.1:8559/api/mcp/c1?key=k", serviceId: "c1" }],
      remove: [],
      readdress: [],
    });
  });

  it("leaves alone what is already there, and every server that is not a service", () => {
    const registry = [row("local"), row("sentry", "c1")];
    expect(serviceSync(registry, [svc("c1", "sentry")])).toEqual({ add: [], remove: [], readdress: [] });
  });

  it("removes a service that is no longer connected, never a server the user added by hand", () => {
    const registry = [row("local"), row("sentry", "c1"), row("linear", "c2")];
    expect(serviceSync(registry, [svc("c1", "sentry")]).remove).toEqual(["linear"]);
  });

  it("gives a service another name when the user already has a server by that name", () => {
    const registry = [row("sentry"), row("sentry-2")];
    expect(serviceSync(registry, [svc("c1", "sentry")]).add[0]!.name).toBe("sentry-3");
  });

  it("re-addresses a service whose address changed, keeping its row and name", () => {
    const registry = [row("sentry", "c1", "http://127.0.0.1:8559/api/mcp/c1?key=old")];
    expect(serviceSync(registry, [svc("c1", "sentry")])).toEqual({
      add: [],
      remove: [],
      readdress: [{ name: "sentry", url: "http://127.0.0.1:8559/api/mcp/c1?key=k" }],
    });
  });

  it("with the list of services unknown, changes nothing", () => {
    // The engine did not answer: that is not "every service was disconnected".
    expect(serviceSync([row("sentry", "c1")], null)).toEqual({ add: [], remove: [], readdress: [] });
  });

  it("keeps the row of a service whose check failed: it is still connected, and its row is where it is disconnected", () => {
    const registry = [row("sentry", "c1")];
    const failed = { ...svc("c1", "sentry"), usable: false };
    expect(serviceSync(registry, [failed])).toEqual({ add: [], remove: [], readdress: [] });
  });

  it("gives no new row to a service that cannot work now", () => {
    const failed = { ...svc("c1", "sentry"), usable: false };
    expect(serviceSync([], [failed]).add).toEqual([]);
    expect(serviceSync([], [{ ...svc("c1", "sentry"), usable: true }]).add).toHaveLength(1);
  });
});
