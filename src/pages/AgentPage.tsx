// "../agents/index", not "../agents": that name is src/agents.ts, the agent CLI list.
import { AgentView } from "../agents/index";

/** Route `/agents/<agentId>`: one hired agent's (or connected service's) chat. The id is
 *  not checked before arriving (the agents list arrives asynchronously from the engine);
 *  `AgentView` handles an id it does not know. */
export function AgentPage({ agentId }: { agentId: string }) {
  return <AgentView agentId={agentId} />;
}
