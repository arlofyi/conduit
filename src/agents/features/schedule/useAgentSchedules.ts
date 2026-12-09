import type { Schedule } from "@rooms/shared";
import { useMemo } from "react";
import { useAllSchedules } from "@agents/api/queries";
import { useLeadsAvailable } from "@agents/features/workspace/AgentsProvider";
import { useWorkspace } from "@agents/features/workspace/useWorkspace";

export interface AgentSchedules {
  /**
   * `off`: the engine has not answered (not built in, switched off, still starting), so
   * nothing was asked of it. `loading`: asked, not answered. `error`: it could not say.
   */
  state: "off" | "loading" | "error" | "ready";
  schedules: Schedule[];
  /** Each hired agent's name by its id. */
  names: Record<string, string>;
}

const NONE: Schedule[] = [];

/**
 * Every hired agent's schedules, for a host screen that lists what will run next. It asks
 * the engine only once the engine has answered something else (`useLeadsAvailable`), so
 * showing this never starts an engine that is switched off.
 */
export function useAgentSchedules(): AgentSchedules {
  const available = useLeadsAvailable();
  const { contacts } = useWorkspace();
  const read = useAllSchedules(available);

  const names = useMemo(() => {
    const out: Record<string, string> = {};
    for (const contact of contacts) out[contact.project.id] = contact.project.displayName;
    return out;
  }, [contacts]);

  const state = !available ? "off" : read.data ? "ready" : read.error ? "error" : "loading";
  return useMemo(() => ({ state, schedules: read.data?.schedules ?? NONE, names }), [state, read.data, names]);
}
