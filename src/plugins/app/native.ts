// Pure helpers behind `app.fs`, `app.exec`, `app.spawn`, `app.http` and `app.secrets`:
// argument checks, base64, and the routing of process output. No store, no Tauri: the
// node-env vitest runs this file. `api.ts` wires it to the commands.

// ---- Argument checks -------------------------------------------------------------------
// Same style as `plugin.ts`: a TypeError naming the method and the field.

function fail(method: string, field: string, want: string): never {
  throw new TypeError(`${method}: ${field} must be ${want}`);
}

export function nonEmpty(method: string, field: string, v: unknown): string {
  if (typeof v !== "string" || v === "") fail(method, field, "a non-empty string");
  return v;
}

export function text(method: string, field: string, v: unknown): string {
  if (typeof v !== "string") fail(method, field, "a string");
  return v;
}

export function bytesArg(method: string, field: string, v: unknown): Uint8Array {
  if (!(v instanceof Uint8Array)) fail(method, field, "a Uint8Array");
  return v;
}

/** `args` defaults to `[]`; otherwise an array of strings. */
export function argsOf(method: string, v: unknown): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((a) => typeof a !== "string")) fail(method, "args", "an array of strings");
  return v as string[];
}

function obj(method: string, field: string, v: unknown): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(method, field, "an object");
  return v as Record<string, unknown>;
}

function stringRecord(method: string, field: string, v: unknown): Record<string, string> {
  const o = obj(method, field, v);
  for (const k of Object.keys(o)) if (typeof o[k] !== "string") fail(method, field, "an object of strings");
  return { ...(o as Record<string, string>) };
}

function timeout(method: string, v: unknown): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) fail(method, "timeoutMs", "a whole number of milliseconds, 0 or more");
  return v;
}

/** True for the rejection a kill gets when the process is already gone. */
export function isNoSuchProcess(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.includes("no such process");
}

/** Runs a kill; a process that already exited is success, anything else still rejects. */
export async function quietKill(kill: () => Promise<unknown>): Promise<void> {
  try {
    await kill();
  } catch (e) {
    if (!isNoSuchProcess(e)) throw e;
  }
}

export interface RunOptions { cwd?: string; env?: Record<string, string>; stdin?: string; timeoutMs?: number }

/** Copies only `cwd`, `env`, `stdin` and `timeoutMs`, each type-checked. */
export function runOpts(o: unknown, method = "exec"): RunOptions {
  if (o === undefined || o === null) return {};
  const src = obj(method, "opts", o);
  const out: RunOptions = {};
  if (src.cwd !== undefined) out.cwd = nonEmpty(method, "cwd", src.cwd);
  if (src.env !== undefined) out.env = stringRecord(method, "env", src.env);
  if (src.stdin !== undefined) out.stdin = text(method, "stdin", src.stdin);
  if (src.timeoutMs !== undefined) out.timeoutMs = timeout(method, src.timeoutMs);
  return out;
}

/** `spawn`'s options: `cwd` and `env` only. A spawned program takes its input through
 *  `write`/`end` and runs until it exits or is killed, so `stdin` and `timeoutMs` (which
 *  only `exec` honours) are refused rather than silently ignored. */
export function spawnOpts(o: unknown): RunOptions {
  if (o !== undefined && o !== null && typeof o === "object" && !Array.isArray(o)) {
    const src = o as Record<string, unknown>;
    if (src.stdin !== undefined) throw new TypeError("spawn: stdin is not supported; write to the process instead");
    if (src.timeoutMs !== undefined) throw new TypeError("spawn: timeoutMs is not supported; call kill()");
  }
  return runOpts(o, "spawn");
}

export interface HttpRequestBody {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  responseType?: "text" | "base64";
}

/** The request the `plugin_http` command takes, from `fetch(url, init)`. */
export function httpRequest(url: unknown, init: unknown): HttpRequestBody {
  const m = "http.fetch";
  const out: HttpRequestBody = { url: nonEmpty(m, "url", url) };
  if (init === undefined || init === null) return out;
  const src = obj(m, "init", init);
  if (src.method !== undefined) out.method = nonEmpty(m, "method", src.method);
  if (src.headers !== undefined) out.headers = stringRecord(m, "headers", src.headers);
  if (src.body !== undefined) out.body = text(m, "body", src.body);
  if (src.timeoutMs !== undefined) out.timeoutMs = timeout(m, src.timeoutMs);
  if (src.responseType !== undefined) {
    if (src.responseType !== "text" && src.responseType !== "base64") fail(m, "responseType", '"text" or "base64"');
    out.responseType = src.responseType;
  }
  return out;
}

/** `remove(path, { recursive })`: the flag defaults to false. */
export function removeRecursive(o: unknown): boolean {
  if (o === undefined || o === null) return false;
  const src = obj("fs.remove", "opts", o);
  if (src.recursive === undefined) return false;
  if (typeof src.recursive !== "boolean") fail("fs.remove", "recursive", "a boolean");
  return src.recursive;
}

// ---- Base64 ----------------------------------------------------------------------------

const B64_CHUNK = 0x8000;

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += B64_CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + B64_CHUNK));
  }
  return btoa(bin);
}

export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---- Process output routing -------------------------------------------------------------

export interface ProcEvent { plugin: string; proc: string; kind: "stdout" | "stderr" | "exit"; data?: string; code?: number | null }
export interface ProcHandlers { stdout?: (chunk: string) => void; stderr?: (chunk: string) => void; exit?: (code: number | null) => void }

/** How long output for a process nobody registered yet is held. */
export const HOLD_OUTPUT_MS = 2_000;
/** An `exit` is held much longer: a handle that registers late must still learn it ended. */
export const HOLD_EXIT_MS = 60_000;
/** The most events held per plugin. */
export const EARLY_OUTPUT_MAX = 256;

interface Held { at: number; e: ProcEvent }

export class ProcRouter {
  private procs = new Map<string, Map<string, ProcHandlers>>();
  private held = new Map<string, Held[]>();

  constructor(private now: () => number = Date.now) {}

  /** Registers a process this window started and replays what it printed before this call. */
  add(plugin: string, proc: string, handlers: ProcHandlers, onError: (plugin: string, e: unknown) => void = () => {}): void {
    let m = this.procs.get(plugin);
    if (!m) this.procs.set(plugin, (m = new Map()));
    m.set(proc, handlers);
    const queue = this.held.get(plugin);
    if (!queue) return;
    const mine = queue.filter((h) => h.e.proc === proc);
    if (mine.length === 0) return;
    const rest = queue.filter((h) => h.e.proc !== proc);
    if (rest.length) this.held.set(plugin, rest);
    else this.held.delete(plugin);
    for (const h of mine) this.deliver(h.e, onError);
  }

  /** A throwing handler is reported, never propagated; "exit" removes the entry. */
  dispatch(e: ProcEvent, onError: (plugin: string, e: unknown) => void): void {
    this.prune();
    if (this.procs.get(e.plugin)?.has(e.proc)) {
      this.deliver(e, onError);
      return;
    }
    let q = this.held.get(e.plugin);
    if (!q) this.held.set(e.plugin, (q = []));
    q.push({ at: this.now(), e });
    if (q.length > EARLY_OUTPUT_MAX) q.splice(0, q.length - EARLY_OUTPUT_MAX);
  }

  /** Ids this window started for `plugin` that have not exited. */
  procsOf(plugin: string): string[] {
    return [...(this.procs.get(plugin)?.keys() ?? [])];
  }

  dropPlugin(plugin: string): void {
    this.procs.delete(plugin);
    this.held.delete(plugin);
  }

  size(): number {
    let n = 0;
    for (const m of this.procs.values()) n += m.size;
    return n;
  }

  private prune(): void {
    const now = this.now();
    for (const [plugin, q] of this.held) {
      const keep = q.filter((h) => now - h.at <= (h.e.kind === "exit" ? HOLD_EXIT_MS : HOLD_OUTPUT_MS));
      if (keep.length === 0) this.held.delete(plugin);
      else if (keep.length !== q.length) this.held.set(plugin, keep);
    }
  }

  private deliver(e: ProcEvent, onError: (plugin: string, e: unknown) => void): void {
    const m = this.procs.get(e.plugin);
    const h = m?.get(e.proc);
    if (!m || !h) return;
    if (e.kind === "exit") {
      m.delete(e.proc);
      if (m.size === 0) this.procs.delete(e.plugin);
    }
    try {
      if (e.kind === "stdout") h.stdout?.(e.data ?? "");
      else if (e.kind === "stderr") h.stderr?.(e.data ?? "");
      else h.exit?.(e.code ?? null);
    } catch (err) {
      onError(e.plugin, err);
    }
  }
}

/** One stream's handlers: the first handler gets what arrived before it was attached; later
 *  handlers are added and get only later chunks. */
class Stream<T> {
  private pending: T[] = [];
  private fns: ((v: T) => void)[] = [];

  push(v: T, onError: (e: unknown) => void): void {
    if (this.fns.length === 0) {
      this.pending.push(v);
      return;
    }
    for (const f of this.fns) this.call(f, v, onError);
  }

  attach(fn: (v: T) => void, onError: (e: unknown) => void): void {
    this.fns.push(fn);
    if (this.fns.length === 1) {
      const held = this.pending;
      this.pending = [];
      for (const v of held) this.call(fn, v, onError);
    }
  }

  private call(f: (v: T) => void, v: T, onError: (e: unknown) => void): void {
    try {
      f(v);
    } catch (e) {
      onError(e);
    }
  }
}

/** The output side of a `spawn` handle, without the commands. Output printed before the
 *  plugin attached a handler is held and delivered, in order, to the first handler. */
export class ProcSink {
  private out = new Stream<string>();
  private err = new Stream<string>();
  private exited = false;
  private code: number | null = null;
  private exitFns: ((code: number | null) => void)[] = [];

  constructor(private onError: (e: unknown) => void) {}

  /** Handlers for `ProcRouter.add`. */
  routes(): ProcHandlers {
    return {
      stdout: (c) => this.out.push(c, this.onError),
      stderr: (c) => this.err.push(c, this.onError),
      exit: (code) => {
        this.exited = true;
        this.code = code;
        for (const f of this.exitFns) this.callExit(f);
      },
    };
  }

  onStdout(fn: (chunk: string) => void): void {
    this.out.attach(checkFn("onStdout", fn), this.onError);
  }

  onStderr(fn: (chunk: string) => void): void {
    this.err.attach(checkFn("onStderr", fn), this.onError);
  }

  /** Called at once if the process already exited. */
  onExit(fn: (code: number | null) => void): void {
    checkFn("onExit", fn);
    this.exitFns.push(fn);
    if (this.exited) this.callExit(fn);
  }

  private callExit(f: (code: number | null) => void): void {
    try {
      f(this.code);
    } catch (e) {
      this.onError(e);
    }
  }
}

function checkFn<F>(method: string, fn: F): F {
  if (typeof fn !== "function") fail(`spawn.${method}`, "handler", "a function");
  return fn;
}
