/**
 * Hired agents: their rows, their chats, their schedules. The screens are Conduit Rooms'
 * (see README.md); the engine behind them is sidecars/agents.
 *
 *   AgentsProvider   mount once near the root: selectedAgentId, onOpenAgent
 *   AgentsSection    the rows, for the sidebar
 *   AgentView        one agent's chat
 *   useHireAgent     opens the Hire dialog, for the host's own "+"
 *   useAgentsProblem why nothing can be hired or connected right now, or null
 *   useLeadsAvailable  the engine answered, so a project's Lead can be opened
 *   useHiredAgents   how many are hired and how to hire one, or null with no engine
 *   LeadView         one project's Lead: its chat
 *   WorkView         the task tracker. Give it a WorkHostContext (features/work/host.ts)
 *   useMyOpenTasks   the open tasks that are with you, most pressing first, for the
 *                    sidebar's count and the Now page. Empty with agents off; never throws.
 *   useTaskSessions  the sessions open tasks point at, and how to report one finished
 *   useAgentSchedules  every agent's schedules with the agents' names, for Conduit's Now page
 *
 * The CSS these need is pulled in by src/tailwind.css (./tokens.css), not from here, so
 * its place in the cascade does not depend on which module is evaluated first.
 */
export {
  AgentsProvider,
  useAgentsProblem,
  useHireAgent,
  useHiredAgents,
  useLeadsAvailable,
} from "./features/workspace/AgentsProvider";
export { AgentsSection } from "./features/shell/AgentsSection";
export { ServicesSection } from "./features/shell/ServicesSection";
export { AgentView } from "./features/conversation/AgentView";
export { LeadView } from "./features/lead/LeadView";
// Services: connecting one (the catalogue, sign-in), and the connected ones as the MCP page needs them.
export { ConnectDialog } from "./features/connector/ConnectDialog";
// Work: the task tracker, what it asks of Conduit, and what Conduit reads of it elsewhere.
export { WorkView } from "./features/work/WorkView";
export { WorkHostContext, type HostProject, type TaskSession, type WorkHost } from "./features/work/host";
export { useMyOpenTasks, useMyOpenTasksOrUnknown, useTaskSessions } from "./features/work/outside";
// Schedules, for the Now page's "Up next". Only when the engine has answered.
export { useAgentSchedules, type AgentSchedules } from "./features/schedule/useAgentSchedules";
export { checkService, disconnectService, signInService, useConnectedServices, type ConnectedServiceView } from "./features/connector/useConnectedServices";
