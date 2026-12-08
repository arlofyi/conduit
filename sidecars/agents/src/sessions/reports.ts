/**
 * What a session's agent says it is doing, and what that makes the session's
 * state. Claude Code runs a hook at each of these moments (hostFiles.ts), and
 * each one arrives here as the JSON the hook was handed.
 *
 * The rules are Conduit's (src-tauri/src/fleet.rs there), so a session reads
 * the same in both apps.
 */
export interface AgentReport {
  event: "start" | "prompt" | "tool" | "notification" | "stop" | "end";
  /** The agent's id for the conversation it is on, when the report carries one. */
  conversationId: string | null;
  /** For a notification: what kind, in the agent's own word. */
  notificationType: string | null;
}

const EVENTS: Record<string, AgentReport["event"]> = {
  SessionStart: "start",
  UserPromptSubmit: "prompt",
  PostToolUse: "tool",
  Notification: "notification",
  Stop: "stop",
  SessionEnd: "end",
};

/** Reads a hook's JSON. Null for anything that is not one of the moments Rooms listens for. */
export function parseReport(body: unknown): AgentReport | null {
  if (typeof body !== "object" || body === null) return null;

  const { hook_event_name: name, session_id: conversationId, notification_type: type } = body as Record<string, unknown>;
  const event = typeof name === "string" ? EVENTS[name] : undefined;
  if (!event) return null;

  return {
    event,
    conversationId: typeof conversationId === "string" && conversationId ? conversationId : null,
    notificationType: typeof type === "string" ? type : null,
  };
}

/** The kinds of notification that mean the agent has stopped to ask the person something. */
const ASKING = new Set(["permission_prompt", "elicitation_dialog", "agent_needs_input"]);

/**
 * The state a session is in after a report, or null when the report changes
 * nothing. States are Conduit's words: "running", "needsInput", "done", "idle".
 */
export function stateAfter(current: string, report: AgentReport): string | null {
  switch (report.event) {
    case "prompt":
      return "running";

    case "tool":
      // Hooks can arrive out of order. A tool that reports after the turn ended does not restart the turn.
      return current === "done" ? null : "running";

    case "notification":
      // An older Claude sends no kind at all, and only ever notified to ask.
      return report.notificationType === null || ASKING.has(report.notificationType) ? "needsInput" : null;

    case "stop":
      return "done";

    case "end":
      return "idle";

    case "start":
      // Starting says which conversation this is, and nothing about what it is doing.
      return null;
  }
}
