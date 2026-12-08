import { register } from "../../extensions/registry";
import type { AppEvents } from "./events";
import { usableHotkey } from "./hotkeys";

export interface PluginApp {
  events: AppEvents;
  loadData(id: string): Promise<unknown>;
  saveData(id: string, value: unknown): Promise<void>;
}

export interface PluginCommand { id: string; label: string; section?: string; hotkey?: string; run: () => void }

interface Manifest { id: string; name: string; version: string }

const disposers = new WeakMap<Plugin, (() => void)[]>();
const disposed = new WeakSet<Plugin>();

export class Plugin {
  readonly app: PluginApp;
  readonly manifest: Manifest;

  constructor(app: PluginApp, manifest: Manifest) {
    this.app = app;
    this.manifest = manifest;
    disposers.set(this, []);
  }

  onload(): void | Promise<void> {}
  onunload(): void | Promise<void> {}

  register(dispose: () => void): void {
    if (disposed.has(this)) {
      try { dispose(); } catch { /* same as disposeAll */ }
      return;
    }
    disposers.get(this)!.push(dispose);
  }
  registerEvent(off: () => void): void { this.register(off); }

  addCommand(c: PluginCommand): void {
    const off = register("commands", {
      id: `${this.manifest.id}:${c.id}`,
      label: c.label,
      section: c.section,
      hotkey: usableHotkey(c.hotkey),
      run: c.run,
    });
    this.register(off);
  }

  loadData(): Promise<unknown> { return this.app.loadData(this.manifest.id); }

  async saveData(value: unknown): Promise<void> {
    const text = JSON.stringify(value);
    await this.app.saveData(this.manifest.id, text === undefined ? undefined : JSON.parse(text));
  }
}

export function disposeAll(p: Plugin): void {
  disposed.add(p);
  const list = disposers.get(p) ?? [];
  while (list.length) {
    const d = list.pop()!;
    try { d(); } catch { /* one failing disposer must not strand the rest */ }
  }
}

export async function runOnload(
  p: Plugin,
  timeoutMs: number,
  onLateError?: (e: unknown) => void,
): Promise<"loaded" | "slow" | { error: unknown }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const slow = new Promise<"slow">((resolve) => { timer = setTimeout(() => { timedOut = true; resolve("slow"); }, timeoutMs); });
  const done = Promise.resolve()
    .then(() => p.onload())
    .then(
      () => "loaded" as const,
      (error: unknown) => ({ error }),
    )
    .then((r) => {
      clearTimeout(timer);
      if (typeof r === "object") {
        disposeAll(p);
        if (timedOut) {
          onLateError?.(r.error);
          return "slow" as const;
        }
      }
      return r;
    });
  return Promise.race([done, slow]);
}
