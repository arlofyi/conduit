import type { McpServer } from "./agents";

/**
 * What Settings, MCP servers says and offers for a connected service, in each state the
 * agents engine can report. Pure (no store, no engine), so every state is tested.
 *
 * A service is signed in to by the engine and stays "connected" there until the person
 * disconnects it, whatever its last check said. So every state needs a line that says
 * what is true and a way out: a service whose row vanished could not be disconnected.
 */

export type ServiceStatus = "connected" | "needs_sign_in" | "failed";

export interface ServiceState {
  connectorId: string;
  name: string;
  status: ServiceStatus;
  /** The engine's own sentence for why it is not working. */
  problem: string | null;
}

export interface ServiceRowState {
  /** The line under the name. Never the address: it carries the service's key. */
  line: string;
  tone: "ok" | "warn" | "bad";
  /** The one thing the person can do about it from the row, besides disconnecting. */
  action: "sign-in" | "check" | null;
  /**
   * Whether an agent may be switched ON for it now. An agent stores the address it is
   * given, and one for a service that cannot answer is a broken tool in that agent.
   * Switching OFF is always allowed.
   */
  canSwitchOn: boolean;
}

/**
 * `services` null: the engine did not answer (off, starting, not built in). That is
 * unknown, not "disconnected", so the row keeps its switches and claims nothing.
 */
export function serviceRowState(serviceId: string, services: readonly ServiceState[] | null): ServiceRowState {
  if (services === null) {
    return { line: "Service · the agents engine is not answering", tone: "warn", action: null, canSwitchOn: true };
  }
  const service = services.find((s) => s.connectorId === serviceId);
  // The sync (serviceSync.ts) removes this row in a moment.
  if (!service) return { line: "Service · no longer connected", tone: "warn", action: null, canSwitchOn: false };

  switch (service.status) {
    case "connected":
      return { line: "Service · signed in through Conduit", tone: "ok", action: null, canSwitchOn: true };
    case "needs_sign_in":
      return { line: "Service · needs you to sign in again", tone: "warn", action: "sign-in", canSwitchOn: false };
    case "failed":
      return {
        line: `Service · ${oneLine(service.problem) || "could not be reached"}`,
        tone: "bad",
        action: "check",
        canSwitchOn: false,
      };
  }
}

/**
 * Connected services with no row in the MCP list: one whose check failed before it was
 * ever listed, or any service while the engine is off its usual port (no address is
 * handed out then). They are still drawn, with no agent switches, so each can be signed
 * in to, checked or disconnected.
 */
export function unlistedServices(registry: readonly McpServer[], services: readonly ServiceState[] | null): ServiceState[] {
  if (services === null) return [];
  const listed = new Set(registry.flatMap((server) => (server.serviceId ? [server.serviceId] : [])));
  return services.filter((service) => !listed.has(service.connectorId));
}

/**
 * What to say once a sign-in or a check has come back. The engine answers with the
 * service's new state rather than failing, so "it did not work" arrives here, not as an
 * error.
 */
export function outcomeLine(
  what: "sign-in" | "check",
  name: string,
  outcome: { status: ServiceStatus; problem: string | null },
): string {
  const n = oneLine(name);
  if (outcome.status === "failed") return `${oneLine(outcome.problem) || `${n} could not be reached`}.`;
  if (outcome.status === "needs_sign_in") {
    return what === "sign-in" ? `Finish signing in to ${n} in your browser.` : `${n} answered, and needs you to sign in again.`;
  }
  return what === "sign-in" ? `${n} is signed in.` : `${n} is working again.`;
}

/** The question asked before a service is disconnected. */
export function disconnectQuestion(name: string, agentsOn: number): string {
  const agents =
    agentsOn === 0 ? "" : agentsOn === 1 ? " It is taken out of the 1 agent it is on." : ` It is taken out of the ${agentsOn} agents it is on.`;
  return `Disconnect ${oneLine(name)}? Conduit forgets its sign-in and its chat leaves the sidebar.${agents} To use it again you connect it and sign in again.`;
}

function oneLine(text: string | null): string {
  return (text ?? "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
}
