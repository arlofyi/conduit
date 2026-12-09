import type { ApiErrorBody, ApiErrorCode } from "@rooms/shared";
import { invoke } from "@tauri-apps/api/core";

/**
 * The one way the app talks to the sidecar. Every hook in this folder goes
 * through request(), so auth, errors and the base URL are handled in one place.
 */

/** The sidecar answered, and the answer was an error. */
export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The engine did not answer at all: it is not running, cannot run here, or is restarting. */
export class SidecarUnreachableError extends Error {
  constructor(message = "Conduit cannot reach its agents engine.", options?: ErrorOptions) {
    super(message, options);
    this.name = "SidecarUnreachableError";
  }
}

interface Endpoint {
  /** Prefixed to every path. */
  baseUrl: string;
  headers: Record<string, string>;
}

let endpoint: Promise<Endpoint> | undefined;

/** What a read answers while agents are switched off, in words meant to be read. */
export const AGENTS_OFF = "Agents are switched off. Turn them on in Settings, General.";

let enabled = true;

/**
 * Whether the engine may be asked for at all (Settings, General, "Agents"). Off, nothing
 * here calls `agents_endpoint`, so nothing starts the engine: every read fails at once with
 * AGENTS_OFF. Turning it back on forgets the old address, since the engine was stopped.
 */
export function setEngineEnabled(on: boolean): void {
  if (on === enabled) return;
  enabled = on;
  endpoint = undefined;
}

/**
 * Where the agents engine is. Conduit starts it on first ask and answers with its port and
 * token (`agents_endpoint`, src-tauri/src/agents_host.rs). There is no dev proxy here: the
 * window always calls the engine itself. When the engine cannot run, the command rejects
 * with a sentence meant to be read, and that sentence is the error's message.
 */
function resolveEndpoint(): Promise<Endpoint> {
  // A rejected string, as the command itself rejects: fetchOnce turns it into the message.
  if (!enabled) return Promise.reject(AGENTS_OFF);
  endpoint ??= invoke<{ port: number; token: string }>("agents_endpoint").then(({ port, token }) => ({
    baseUrl: `http://127.0.0.1:${port}`,
    headers: { "x-rooms-token": token },
  }));
  return endpoint;
}

/** `http://127.0.0.1:<port>`: where the engine is, for an address that is handed to something else. */
export async function engineOrigin(): Promise<string> {
  return (await resolveEndpoint()).baseUrl;
}

/** fetch() against the engine. Rejects with SidecarUnreachableError when nothing answers. */
export async function sidecarFetch(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetchOnce(path, init);
  } catch (cause) {
    if (init.signal?.aborted || cause instanceof SidecarUnreachableError) throw cause;
    // Nothing answered where the engine was. It may have been restarted on another port
    // with a new token: ask Conduit again, once, before saying it cannot be reached.
    endpoint = undefined;
    try {
      return await fetchOnce(path, init);
    } catch (again) {
      if (init.signal?.aborted || again instanceof SidecarUnreachableError) throw again;
      throw new SidecarUnreachableError(undefined, { cause: again });
    }
  }
}

async function fetchOnce(path: string, init: RequestInit): Promise<Response> {
  const { baseUrl, headers } = await resolveEndpoint().catch((cause) => {
    endpoint = undefined;
    // Conduit's own words for why there is no engine (not built in, not on this system).
    throw new SidecarUnreachableError(typeof cause === "string" ? cause : undefined, { cause });
  });
  return fetch(baseUrl + path, { ...init, headers: { ...headers, ...init.headers } });
}

/** Calls a JSON route and returns its body, or throws ApiError with the sidecar's own message. */
export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await sidecarFetch(path, {
    ...init,
    headers: init.body ? { "content-type": "application/json", ...init.headers } : init.headers,
  });

  if (response.status === 204) return undefined as T;

  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const error = (body as ApiErrorBody | null)?.error;
    throw new ApiError(
      error?.code ?? "internal",
      error?.message ?? "The agents engine returned an error it did not explain.",
      response.status,
    );
  }

  return body as T;
}

export const getJson = <T>(path: string) => request<T>(path);

export const sendJson = <T>(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown) =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
