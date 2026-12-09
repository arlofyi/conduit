import type { ConnectorResponse, ConnectorStatus } from "@rooms/shared";
import { useMemo } from "react";
import useSWR from "swr";
import { routes } from "@rooms/shared";
import { mutate } from "swr";
import { engineOrigin, getJson, sendJson } from "@agents/api/client";
import { useConnectors, useProjects } from "@agents/api/queries";

/**
 * The services connected in the engine, as Conduit's MCP page needs them: each with the
 * loopback address a coding agent is given for it (the engine's pass-through, key
 * included; see sidecars/agents/src/connectors/passThrough.ts).
 */

/** The first port of the engine's range (src-tauri/src/agents_host.rs `PORTS`). */
const ENGINE_HOME_PORT = "8559";

export interface ConnectedServiceView {
  connectorId: string;
  /** Its handle in the engine: lowercase letters, digits, dashes. */
  handle: string;
  name: string;
  status: ConnectorStatus;
  /** The engine's sentence for why it is not working. Null when it is. */
  problem: string | null;
  url: string;
}

export interface ConnectedServices {
  /** Null until the engine has answered: unknown, which is not the same as none. */
  services: ConnectedServiceView[] | null;
  /**
   * The engine is not on its usual port (something else had it). An agent stores the
   * address it is given, so one handed out now would stop working at the next start;
   * nothing new should be registered while this is true.
   */
  awayFromHome: boolean;
  error: string | null;
}

/**
 * Disconnects a service: its sign-in is forgotten and it leaves the engine. A plain
 * function, not a hook, so a row in a list can call it for whichever service it shows.
 */
export async function disconnectService(connectorId: string): Promise<void> {
  await sendJson("DELETE", routes.connector(connectorId));
  // Everything read from the engine may name it: the services, the sidebar, its chat.
  await mutate(() => true);
}

/** How a service stands after something was done to it. The engine answers, it does not throw, when the service says no. */
export interface ServiceOutcome {
  status: ConnectorStatus;
  problem: string | null;
}

/**
 * Sends the browser to a service's sign-in page again. The engine opens the page; the
 * list then polls until the sign-in lands (api/queries.ts `useConnectors`).
 */
export async function signInService(connectorId: string): Promise<ServiceOutcome> {
  const { connector } = await sendJson<ConnectorResponse>("POST", routes.connectorSignIn(connectorId));
  await mutate(routes.connectors());
  return { status: connector.status, problem: connector.problem };
}

/** Asks a service again what it can do, which is also how a failed one is found to be back. */
export async function checkService(connectorId: string): Promise<ServiceOutcome> {
  const { connector } = await sendJson<ConnectorResponse>("POST", routes.connectorCheck(connectorId));
  await mutate(routes.connectors());
  return { status: connector.status, problem: connector.problem };
}

export function useConnectedServices(): ConnectedServices {
  const connectors = useConnectors();
  const projects = useProjects();

  const ids = useMemo(
    () => (connectors.data?.connectors ?? []).map((connector) => connector.projectId).sort(),
    [connectors.data],
  );

  // One read for every address. Keyed by the ids, so connecting or removing a service asks again.
  const addresses = useSWR<{ origin: string; paths: Record<string, string> }, Error>(
    connectors.data ? ["service-addresses", ids.join(",")] : null,
    async () => {
      const origin = await engineOrigin();
      const paths: Record<string, string> = {};
      for (const id of ids) {
        paths[id] = (await getJson<{ path: string }>(`/api/connectors/${id}/mcp-address`)).path;
      }
      return { origin, paths };
    },
  );

  return useMemo(() => {
    const failure = connectors.error ?? projects.error ?? addresses.error ?? null;
    if (!connectors.data || !projects.data || !addresses.data) {
      return { services: null, awayFromHome: false, error: failure?.message ?? null };
    }

    const { origin, paths } = addresses.data;
    const byId = new Map(projects.data.projects.map((project) => [project.id, project]));
    const services = connectors.data.connectors.flatMap((connector): ConnectedServiceView[] => {
      const project = byId.get(connector.projectId);
      const path = paths[connector.projectId];
      // A service whose check failed is still connected, and is still listed: its row is
      // where it is checked again or disconnected. Whether an agent may be given it is
      // decided from `status` by whoever reads this (src/serviceSync.ts, src/serviceRows.ts).
      if (!project || !path) return [];
      return [
        {
          connectorId: connector.projectId,
          handle: project.handle,
          name: project.displayName,
          status: connector.status,
          problem: connector.problem,
          url: origin + path,
        },
      ];
    });

    return { services, awayFromHome: new URL(origin).port !== ENGINE_HOME_PORT, error: null };
  }, [connectors.data, connectors.error, projects.data, projects.error, addresses.data, addresses.error]);
}
