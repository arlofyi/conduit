// A plugin's one background program (a "service"): the pure parts. The Tauri calls live in
// `api.ts`, `index.ts` and the Plugins page; this file stays free of the store and of
// `@tauri-apps/*`. Nothing here logs a service's lines.

export type ServiceState = "off" | "starting" | "running" | "backoff" | "failed";

export interface ServiceStatus {
  state: ServiceState;
  pid: number | null;
  restarts: number;
  sinceMs: number;
  lastExit: string | null;
  droppedLines: number;
}

export interface ServiceApi {
  status(): Promise<ServiceStatus>;
  recent(): Promise<string[]>;
  send(line: string): Promise<void>;
  restart(): Promise<void>;
  onMessage(cb: (line: string) => void): () => void;
  onStatus(cb: (s: ServiceStatus) => void): () => void;
}

export interface ServiceEvent { id: string; kind: "line" | "status"; line?: string; status?: ServiceStatus }

/** The most a `send` may carry, matching Rust's limit. */
export const SEND_MAX_BYTES = 1024 * 1024;

export const NO_SERVICE = "This plugin has no service.";

export const OFF_STATUS: ServiceStatus = {
  state: "off", pid: null, restarts: 0, sinceMs: 0, lastExit: null, droppedLines: 0,
};

/** One per window: fans `plugin-service` events out to each plugin's listeners. A listener
 *  that throws is reported and does not stop the others. */
export function serviceRouter(onError: (id: string, e: unknown) => void) {
  const lines = new Map<string, Set<(line: string) => void>>();
  const statuses = new Map<string, Set<(s: ServiceStatus) => void>>();

  function add<T>(map: Map<string, Set<T>>, id: string, cb: T): () => void {
    let set = map.get(id);
    if (!set) map.set(id, (set = new Set()));
    set.add(cb);
    return () => {
      const s = map.get(id);
      if (!s) return;
      s.delete(cb);
      if (s.size === 0) map.delete(id);
    };
  }

  function fan<T>(map: Map<string, Set<(v: T) => void>>, id: string, v: T): void {
    for (const cb of [...(map.get(id) ?? [])]) {
      try {
        cb(v);
      } catch (e) {
        try { onError(id, e); } catch { /* a reporter that throws must not stop the rest */ }
      }
    }
  }

  return {
    deliver(ev: ServiceEvent): void {
      if (ev.kind === "line" && typeof ev.line === "string") fan(lines, ev.id, ev.line);
      else if (ev.kind === "status" && ev.status) fan(statuses, ev.id, ev.status);
    },
    onLine: (id: string, cb: (line: string) => void) => add(lines, id, cb),
    onStatus: (id: string, cb: (s: ServiceStatus) => void) => add(statuses, id, cb),
    dropPlugin(id: string): void {
      lines.delete(id);
      statuses.delete(id);
    },
  };
}

/** The command line as the consent dialog shows it: command and args joined by spaces,
 *  `${pluginDir}` left as written. */
export function serviceLine(svc: { command: string; args?: string[] } | undefined): string | null {
  if (!svc || typeof svc.command !== "string" || svc.command === "") return null;
  const args = Array.isArray(svc.args) ? svc.args.filter((a): a is string => typeof a === "string") : [];
  return [svc.command, ...args].join(" ");
}

/** The longest value `envPairs` shows, in characters; a longer one is cut and ends in "…". */
export const ENV_VALUE_MAX = 80;

/** A program's environment as the approval dialog and the Plugins row show it: `NAME=value`,
 *  sorted by name, joined by ", ", each value cut at `ENV_VALUE_MAX` characters (`${pluginDir}`
 *  left as written); null if there is none. Rendered as React text, never as markup. */
export function envPairs(env: unknown): string | null {
  if (typeof env !== "object" || env === null || Array.isArray(env)) return null;
  const pairs = Object.entries(env as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === "string")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => {
      const chars = Array.from(v);
      return `${k}=${chars.length > ENV_VALUE_MAX ? chars.slice(0, ENV_VALUE_MAX).join("") + "…" : v}`;
    });
  return pairs.length ? pairs.join(", ") : null;
}

/** The Plugins row's state text; a failed service shows its last exit after it. */
export function serviceLabel(s: ServiceStatus): { text: string; detail: string | null } {
  const text: Record<ServiceState, string> = {
    running: "Service: running",
    starting: "Service: starting",
    backoff: "Service: restarting",
    failed: "Service: failed",
    off: "Service: off",
  };
  return { text: text[s.state] ?? "Service: off", detail: s.state === "failed" && s.lastExit ? s.lastExit : null };
}

/** One line for `service.send`: a string, no newline, at most 1 MiB. */
export function checkLine(line: unknown): string {
  if (typeof line !== "string") throw new TypeError("service.send: line must be a string");
  if (/[\r\n]/.test(line)) throw new TypeError("service.send: line must not contain a newline");
  if (new TextEncoder().encode(line).length > SEND_MAX_BYTES) {
    throw new TypeError("service.send: line must be at most 1 MiB");
  }
  return line;
}

type Router = ReturnType<typeof serviceRouter>;

/** The `app.service` of one plugin copy. `call` is the Tauri `invoke`, passed in so this stays pure. */
export function makeService(opts: {
  id: string;
  hasService: boolean;
  stopped: () => boolean;
  call: (cmd: string, args: object) => Promise<unknown>;
  router: Router;
}): ServiceApi {
  const { id, hasService, stopped, call, router } = opts;
  const gone = () => new Error("the plugin was stopped");
  return {
    status: async () => {
      if (stopped()) throw gone();
      return hasService ? (await call("plugin_service_status", { id })) as ServiceStatus : { ...OFF_STATUS };
    },
    recent: async () => {
      if (stopped()) throw gone();
      return hasService ? (await call("plugin_service_recent", { id })) as string[] : [];
    },
    send: async (line) => {
      const l = checkLine(line);
      if (stopped()) throw gone();
      if (!hasService) throw new Error(NO_SERVICE);
      await call("plugin_service_send", { id, line: l });
    },
    restart: async () => {
      if (stopped()) throw gone();
      if (!hasService) throw new Error(NO_SERVICE);
      await call("plugin_service_restart", { id });
    },
    onMessage: (cb) => {
      if (typeof cb !== "function") throw new TypeError("service.onMessage: callback must be a function");
      return stopped() ? () => {} : router.onLine(id, cb);
    },
    onStatus: (cb) => {
      if (typeof cb !== "function") throw new TypeError("service.onStatus: callback must be a function");
      return stopped() ? () => {} : router.onStatus(id, cb);
    },
  };
}
