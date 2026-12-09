// Runs app-runtime plugins inside the window. Worker plugins never come here (that is
// `src/plugins/host.ts`), and an app plugin is never handed to the worker host.
//
// The only DOM this touches is one `<style data-plugin="<id>">` per running plugin in
// `document.head`. Nothing is mounted near `.term-stack` or `RightColumn`.
import { invoke } from "@tauri-apps/api/core";
import { reportError } from "../../reportError";
import { useStore } from "../../store";
import { clearSlotReports } from "../../extensions/select";
import { runtimeOf, type PluginDescriptor } from "../types";
import { buildApp, pluginRequire, procRouter, serviceEvents, type PluginLife } from "./api";
import { Plugin, disposeAll, runOnload, runOnunload } from "./plugin";
import { serialQueue } from "./boot";
import { pickExport, wrapSource } from "./requireShim";

/** How long `onload` may take before the plugin is counted as running anyway. */
export const ONLOAD_TIMEOUT_MS = 10_000;

/** How long `onunload` may take before stopping carries on without it. Stops share one
 *  queue, so a hung `onunload` must not hold every later start and stop. */
export const ONUNLOAD_TIMEOUT_MS = 10_000;

export const NOT_A_PLUGIN = "main.js must export a class that extends Plugin";

interface AppBundle { source: string; styles: string; hash: string }

interface Entry {
  id: string;
  plugin: Plugin;
  style: HTMLStyleElement | null;
  /** Set once the entry has been stopped or has failed; its cleanup ran. */
  dead: boolean;
  /** Shared with the plugin's `app`: a spawn that resolves after this is set kills its
   *  process at once (`buildApp`). */
  life: PluginLife;
  /** Withdraws the plugin's tools after any list in flight (`ConduitApp.closeTools`). */
  closeTools: () => Promise<void>;
}

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  return typeof e === "string" ? e : String(e);
}

/** Logged with the plugin id in the message. Never the plugin's source or data. */
export function reportPluginError(id: string, what: string, e: unknown): void {
  const wrapped = new Error(`plugin ${id} ${what}: ${messageOf(e)}`);
  if (e instanceof Error && e.stack) wrapped.stack = e.stack;
  reportError("error", wrapped, `plugin:${id}`);
}

class AppPluginHostImpl {
  /** Running plugins, in start order (a Map keeps insertion order). */
  private running = new Map<string, Entry>();
  /** Ids whose start() is in flight; reserved synchronously so a second start is a no-op. */
  private starting = new Set<string>();
  /** A stop() that arrived mid-start: honoured when that start finishes. */
  private stopAfterStart = new Set<string>();
  private errors = new Map<string, string>();
  /** Hash of the files the last load ATTEMPT read, per id: kept through a failure (the
   *  developer poll compares against it), cleared when the user stops the plugin. */
  private attempted = new Map<string, string>();
  private listeners = new Set<() => void>();
  private queue = serialQueue();

  /**
   * Runs `fn` alone among every change to which app plugins run in this window: the
   * Plugins page's sync, turning one off, removing, approving, turning all off, a developer
   * reload, the boot start. Each such change reads the stored records and then acts across
   * several awaits; two interleaved, one acts on a list the other has already made stale.
   * (The sync read "on", the switch-off stopped the plugin, and the sync, seeing it not
   * running, started it again before the record said "off".) `start` and `stop` themselves
   * are not queued; never call `exclusive` from inside an exclusive call.
   */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.queue(fn);
  }

  async start(desc: PluginDescriptor, opts: { marker: boolean }): Promise<void> {
    const id = desc.id;
    if (runtimeOf(desc) !== "app" || !desc.manifest) return;
    if (this.running.has(id) || this.starting.has(id)) return;
    this.starting.add(id);
    this.errors.delete(id);
    let marked = false;
    let style: HTMLStyleElement | null = null;
    let entry: Entry | null = null;
    const life: PluginLife = { stopped: false };
    try {
      if (opts.marker) {
        await invoke("plugin_loading_mark", { id });
        marked = true;
      }

      let bundle: AppBundle;
      try {
        bundle = await invoke<AppBundle>("read_app_plugin", { id });
      } catch (e) {
        // A refusal (not approved, files changed, invalid) is "stopped", never "errored".
        console.warn(`[plugin ${id}] not started: ${messageOf(e)}`);
        return;
      }
      this.attempted.set(id, bundle.hash);

      style = document.createElement("style");
      style.dataset.plugin = id;
      style.textContent = bundle.styles;
      document.head.appendChild(style);

      const url = URL.createObjectURL(new Blob([wrapSource(bundle.source, id)], { type: "text/javascript" }));
      let mod: { default: (module: { exports: unknown }, exports: unknown, require: (n: string) => unknown) => void };
      try {
        mod = await import(/* @vite-ignore */ url);
      } finally {
        URL.revokeObjectURL(url);
      }
      const module: { exports: unknown } = { exports: {} };
      mod.default(module, module.exports, pluginRequire());
      const exp = pickExport(module.exports);
      if (!(typeof exp === "function" && exp.prototype instanceof Plugin)) throw new Error(NOT_A_PLUGIN);

      const Ctor = exp as typeof Plugin;
      const m = desc.manifest;
      const app = buildApp(id, life, !!m.service);
      const plugin = new Ctor(app, { id: m.id, name: m.name, version: m.version });
      const e: Entry = { id, plugin, style, dead: false, life, closeTools: () => app.closeTools() };
      entry = e;
      const result = await runOnload(plugin, ONLOAD_TIMEOUT_MS, (err) => this.fail(e, err));
      if (typeof result === "object") {
        // runOnload already disposed what onload registered.
        this.fail(e, result.error);
        return;
      }
      if (e.dead) return; // a late failure landed before this continuation ran
      this.running.set(id, e);
    } catch (e) {
      if (entry) {
        disposeAll(entry.plugin);
        this.fail(entry, e);
      } else {
        life.stopped = true;
        style?.remove();
        this.errors.set(id, messageOf(e));
        reportPluginError(id, "failed to load", e);
      }
    } finally {
      if (marked) {
        try {
          await invoke("plugin_loading_clear");
        } catch (e) {
          reportPluginError(id, "could not clear the loading marker", e);
        }
      }
      this.starting.delete(id);
      this.notify();
      if (this.stopAfterStart.delete(id)) await this.stop(id);
    }
  }

  /** Stops a plugin and forgets its last error: turned off, it reads "stopped". */
  async stop(id: string): Promise<void> {
    // Its slots may report again once it is fixed and started (developer mode iterates).
    clearSlotReports(id);
    const e = this.running.get(id);
    if (!e) {
      if (this.starting.has(id)) {
        this.stopAfterStart.add(id);
        return;
      }
      // A failed plugin kept no entry, but its window may still track programs it started.
      this.dropRouters(id);
      await this.killOwnProcesses(id);
      await this.clearTools(id);
      const hadError = this.errors.delete(id);
      this.attempted.delete(id);
      if (hadError) this.notify();
      return;
    }
    this.running.delete(id);
    this.errors.delete(id);
    this.attempted.delete(id);
    e.dead = true;
    e.life.stopped = true;
    const unloaded = await runOnunload(e.plugin, ONUNLOAD_TIMEOUT_MS);
    if (unloaded === "slow") reportPluginError(id, `onunload did not finish in ${ONUNLOAD_TIMEOUT_MS / 1000} s`, "timed out");
    else if (typeof unloaded === "object") reportPluginError(id, "onunload failed", unloaded.error);
    disposeAll(e.plugin);
    this.dropRouters(id);
    await this.killOwnProcesses(id);
    await e.closeTools();
    e.style?.remove();
    this.notify();
  }

  /** Withdraws the plugin's tools from the agents. Only the main window serves tools. */
  private async clearTools(id: string): Promise<void> {
    if (!useStore.getState().windowProfile.isMain) return;
    try {
      await invoke("plugin_tools_clear", { id });
    } catch (err) {
      reportPluginError(id, "could not withdraw its tools", err);
    }
  }

  /** The running plugin's instance, for answering a tool call. */
  pluginOf(id: string): Plugin | null {
    return this.running.get(id)?.plugin ?? null;
  }

  /** Drops the plugin's process and service listeners in this window. Synchronous, and
   *  called BEFORE any await: a quick restart's new listeners must not be removed by this
   *  (old) instance's late drop. */
  private dropRouters(id: string): void {
    procRouter.dropPlugin(id);
    serviceEvents.dropPlugin(id);
  }

  /** Kills the processes THIS window started for the plugin: Rust records which window
   *  started each one. Other windows run their own copy of the plugin and keep theirs; the
   *  app-wide kill (turned off or removed) is the store's `plugin_kill_all`. */
  private async killOwnProcesses(id: string): Promise<void> {
    try {
      await invoke("plugin_kill_window", { id });
    } catch (err) {
      reportPluginError(id, "could not kill its processes", err);
    }
  }

  /** Stops every running plugin, last started first. */
  async stopAll(): Promise<void> {
    // `stop` clears each plugin's slot reports (a starting one's when its start finishes).
    for (const id of [...this.running.keys()].reverse()) await this.stop(id);
    for (const id of this.starting) this.stopAfterStart.add(id);
    if (this.errors.size || this.attempted.size) {
      this.errors.clear();
      this.attempted.clear();
      this.notify();
    }
  }

  status(id: string): "running" | "errored" | "stopped" {
    if (this.running.has(id)) return "running";
    if (this.errors.has(id)) return "errored";
    return "stopped";
  }

  errorOf(id: string): string | null {
    return this.errors.get(id) ?? null;
  }

  /** Ids of running plugins, in start order. */
  runningIds(): string[] {
    return [...this.running.keys()];
  }

  /** The content hash the last load attempt read (running or errored), or null. */
  loadedHash(id: string): string | null {
    return this.attempted.get(id) ?? null;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** An onload that threw (or rejected after it was counted slow). Idempotent per entry. */
  private fail(e: Entry, err: unknown): void {
    if (e.dead) return;
    e.dead = true;
    e.life.stopped = true;
    e.style?.remove();
    this.dropRouters(e.id);
    void this.killOwnProcesses(e.id);
    void e.closeTools();
    if (this.running.get(e.id) === e) this.running.delete(e.id);
    this.errors.set(e.id, messageOf(err));
    reportPluginError(e.id, "onload failed", err);
    this.notify();
  }

  private notify(): void {
    for (const fn of [...this.listeners]) {
      try {
        fn();
      } catch (err) {
        reportError("error", err, "plugin-host-subscriber");
      }
    }
  }
}

export const appPluginHost = new AppPluginHostImpl();
