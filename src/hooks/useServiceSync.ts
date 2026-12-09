import { useEffect } from "react";
import { useStore } from "../store";
// "../agents/index", not "../agents": that name is src/agents.ts, the agent CLI list.
import { useConnectedServices } from "../agents/index";
import { serviceSync } from "../serviceSync";

/**
 * Keeps Conduit's MCP list in step with the services connected in the agents engine
 * (the plan is `serviceSync.ts`; this carries it out).
 *
 * Mounted once, for the life of the window (`ServiceSync` in App.tsx). It used to live in
 * the Settings page that shows the list, so a service connected from the sidebar reached
 * no coding agent, and a disconnected one stayed registered with them, until someone
 * happened to open that page.
 *
 * Engine off, not built in or slow to start: `services` is null, the plan is empty, and
 * nothing here changes anything (see "Where services live" in CLAUDE.md).
 */

// One pass at a time: a pass awaits each agent's own CLI, and a second one started
// meanwhile would plan from a list the first is still changing. Module-level, so it
// holds however many components ask.
let syncing = false;

export function useServiceSync(): void {
  const mcpServers = useStore((s) => s.mcpServers);
  const addMcpServer = useStore((s) => s.addMcpServer);
  const removeMcpServer = useStore((s) => s.removeMcpServer);
  const readdressMcpServer = useStore((s) => s.readdressMcpServer);
  const { services, awayFromHome } = useConnectedServices();

  useEffect(() => {
    if (syncing) return;
    const plan = serviceSync(
      useStore.getState().mcpServers,
      services && services.map((s) => ({ connectorId: s.connectorId, handle: s.handle, url: s.url, usable: s.status !== "failed" })),
    );
    if (plan.add.length + plan.remove.length + plan.readdress.length === 0) return;
    // Away from its usual port nothing is listed or re-addressed (below). With nothing
    // to remove either, there is no pass to run: starting one would only spin.
    if (awayFromHome && plan.remove.length === 0) return;
    syncing = true;
    void (async () => {
      try {
        for (const name of plan.remove) await removeMcpServer(name);
        // An address given out while the engine is off its usual port would stop working
        // at the next start, so nothing new is listed or re-addressed until it is back.
        if (!awayFromHome) {
          for (const change of plan.readdress) await readdressMcpServer(change.name, change.url);
          for (const server of plan.add) addMcpServer(server);
        }
      } finally {
        syncing = false;
      }
    })();
  }, [services, awayFromHome, mcpServers, addMcpServer, removeMcpServer, readdressMcpServer]);
}

/** Mount inside `AgentsProvider` (it reads the engine through that provider's cache). */
export function ServiceSync(): null {
  useServiceSync();
  return null;
}
