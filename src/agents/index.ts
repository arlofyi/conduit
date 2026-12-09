/**
 * Hired agents: their rows, their chats, their schedules. The screens are Conduit Rooms'
 * (see README.md); the engine behind them is sidecars/agents.
 *
 *   AgentsProvider   mount once near the root: selectedAgentId, onOpenAgent
 *   AgentsSection    the rows, for the sidebar
 *   AgentView        one agent's chat
 *   useHireAgent     opens the Hire dialog, for the host's own "+"
 *   useLeadsAvailable  the engine answered, so a project's Lead can be opened
 *   useHiredAgents   how many are hired and how to hire one, or null with no engine
 *   LeadView         one project's Lead: its chat
 *
 * The CSS these need is pulled in by src/tailwind.css (./tokens.css), not from here, so
 * its place in the cascade does not depend on which module is evaluated first.
 */
export { AgentsProvider, useHireAgent, useHiredAgents, useLeadsAvailable } from "./features/workspace/AgentsProvider";
export { AgentsSection } from "./features/shell/AgentsSection";
export { ServicesSection } from "./features/shell/ServicesSection";
export { AgentView } from "./features/conversation/AgentView";
export { LeadView } from "./features/lead/LeadView";
// Services: connecting one (the catalogue, sign-in), and the connected ones as the MCP page needs them.
export { ConnectDialog } from "./features/connector/ConnectDialog";
export { disconnectService, useConnectedServices, type ConnectedServiceView } from "./features/connector/useConnectedServices";
