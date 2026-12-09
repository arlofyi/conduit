/**
 * Hired agents: their rows, their chats, their schedules. The screens are Conduit Rooms'
 * (see README.md); the engine behind them is sidecars/agents.
 *
 *   AgentsProvider   mount once near the root: selectedAgentId, onOpenAgent
 *   AgentsSection    the rows, for the sidebar
 *   AgentView        one agent's chat
 *   useHireAgent     opens the Hire dialog, for the host's own "+"
 *   useLeadsAvailable  the engine answered, so a project's Lead can be opened
 *   LeadView         one project's Lead: its chat
 *   useAgentSchedules  every agent's schedules with the agents' names, for Conduit's Now page
 *
 * The CSS these need is pulled in by src/tailwind.css (./tokens.css), not from here, so
 * its place in the cascade does not depend on which module is evaluated first.
 */
export { AgentsProvider, useHireAgent, useLeadsAvailable } from "./features/workspace/AgentsProvider";
export { AgentsSection } from "./features/shell/AgentsSection";
export { ServicesSection } from "./features/shell/ServicesSection";
export { AgentView } from "./features/conversation/AgentView";
export { LeadView } from "./features/lead/LeadView";
// Services: connecting one (the catalogue, sign-in), and the connected ones as the MCP page needs them.
export { ConnectDialog } from "./features/connector/ConnectDialog";
export { disconnectService, useConnectedServices, type ConnectedServiceView } from "./features/connector/useConnectedServices";
// Schedules, for the Now page's "Up next". Only when the engine has answered.
export { useAgentSchedules, type AgentSchedules } from "./features/schedule/useAgentSchedules";
