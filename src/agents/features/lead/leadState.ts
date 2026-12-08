import { API_PREFIX } from "@rooms/shared";

/**
 * What the Lead's screen shows, decided from the three things that have to answer before
 * there is a chat: Conduit's own project list, Conduit's addresses for the Lead
 * (`lead_endpoint`), and the agents engine opening the conversation (`POST /leads/open`).
 * Pure, so every combination is tested without a window.
 */

/** One step that has not answered yet, answered, or failed with words meant to be read. */
export type Step<T> = { state: "pending" } | { state: "ok"; value: T } | { state: "failed"; message: string };

export const PENDING: Step<never> = { state: "pending" };

export type LeadPhase =
  | { kind: "loading" }
  | { kind: "ready"; conversationId: string }
  /** No chat can be shown: the engine is missing or the fleet server is down. */
  | { kind: "unavailable"; reason: string }
  /** The project was removed while its Lead was on screen. */
  | { kind: "gone" };

interface LeadInput {
  /** Conduit still lists the project. */
  projectExists: boolean;
  /** `lead_endpoint`: the two addresses. Only whether it answered matters here. */
  addresses: Step<unknown>;
  /** `POST /leads/open`: the conversation to show. */
  opened: Step<string>;
}

export function leadPhase({ projectExists, addresses, opened }: LeadInput): LeadPhase {
  // First, whatever else is true: a chat about a project that is gone must not linger.
  if (!projectExists) return { kind: "gone" };
  // In the order they are asked, so the reason shown is the first thing that went wrong.
  if (addresses.state === "failed") return { kind: "unavailable", reason: addresses.message };
  if (opened.state === "failed") return { kind: "unavailable", reason: opened.message };
  if (addresses.state === "pending" || opened.state === "pending") return { kind: "loading" };
  return { kind: "ready", conversationId: opened.value };
}

/** A thrown value as a sentence. Tauri commands reject with a plain string. */
export function failureWords(cause: unknown): string {
  if (typeof cause === "string" && cause.length > 0) return sentence(cause);
  if (cause instanceof Error && cause.message.length > 0) return sentence(cause.message);
  return "The Lead could not be opened.";
}

function sentence(text: string): string {
  const capital = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}

/**
 * Whether the engine should be asked to open the Lead again. Its links to Conduit are held
 * in memory only, so an engine that restarted has forgotten them; the event stream coming
 * back to "live" after being anything else is how the window learns of a restart.
 */
export function shouldReopen(was: string, now: string): boolean {
  return now === "live" && was !== "live";
}

/** The engine's route that turns a project's chat into its Lead's chat. */
export const LEAD_OPEN_ROUTE = `${API_PREFIX}/leads/open`;
