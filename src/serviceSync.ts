import type { McpServer } from "./agents";

/**
 * Keeps Conduit's MCP list in step with the services connected in the agents engine.
 *
 * A connected service (Sentry, Linear, ...) is signed in to by the engine, which serves it
 * again on loopback (`sidecars/agents/src/connectors/passThrough.ts`). To a coding agent it
 * is then an ordinary http MCP server at that loopback address, so it lives in the same
 * list as the servers the user adds by hand, with `serviceId` saying which service it is.
 * This decides what that list must gain, lose or re-address; the caller does it.
 *
 * Standalone (no store import) so it runs under the node-env vitest.
 */

export interface ConnectedService {
  connectorId: string;
  /** The service's handle in the engine: lowercase letters, digits and dashes. */
  handle: string;
  /** The full pass-through address, key included. */
  url: string;
  /**
   * False for a service the engine says cannot work now (its last check failed). It keeps
   * a row it already has, so it can still be disconnected and comes back by itself when
   * the service answers again; it is never given a NEW row, because a row is what an
   * agent is switched on from. Absent reads as true.
   */
  usable?: boolean;
}

export interface ServiceSyncPlan {
  add: McpServer[];
  /** Names of service rows whose service is gone. Never a server the user added. */
  remove: string[];
  /** Service rows whose address changed (another port, another key). */
  readdress: { name: string; url: string }[];
}

/**
 * `services` is null when the engine could not be asked. That is not "nothing is
 * connected": acting on it would unregister every service from every agent because the
 * engine was slow to start.
 */
export function serviceSync(registry: readonly McpServer[], services: readonly ConnectedService[] | null): ServiceSyncPlan {
  const plan: ServiceSyncPlan = { add: [], remove: [], readdress: [] };
  if (services === null) return plan;

  const connected = new Map(services.map((service) => [service.connectorId, service]));
  const taken = new Set(registry.map((server) => server.name));
  const present = new Set<string>();

  for (const server of registry) {
    if (!server.serviceId) continue;
    const service = connected.get(server.serviceId);
    if (!service) {
      plan.remove.push(server.name);
      continue;
    }
    present.add(server.serviceId);
    if (server.url !== service.url) plan.readdress.push({ name: server.name, url: service.url });
  }

  for (const service of services) {
    if (present.has(service.connectorId)) continue;
    if (service.usable === false) continue;
    const name = freeName(service.handle, taken);
    taken.add(name);
    plan.add.push({ name, transport: "http", url: service.url, serviceId: service.connectorId });
  }

  return plan;
}

/** `sentry`, or `sentry-2`, `sentry-3`... when the user already has a server by that name. */
function freeName(handle: string, taken: ReadonlySet<string>): string {
  if (!taken.has(handle)) return handle;
  for (let n = 2; ; n += 1) {
    const name = `${handle}-${n}`;
    if (!taken.has(name)) return name;
  }
}
