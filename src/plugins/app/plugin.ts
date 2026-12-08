import type { ComponentType, ReactNode } from "react";
import { register } from "../../extensions/registry";
import type { MenuTarget, RightTabProps } from "../../extensions/points";
import type { AppEvents } from "./events";
import { usableHotkey } from "./hotkeys";

export interface PluginApp {
  events: AppEvents;
  loadData(id: string): Promise<unknown>;
  saveData(id: string, value: unknown): Promise<void>;
  /** Takes a router route; typed `unknown` so this module stays free of the store. */
  navigate(route: unknown): void;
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

  addPage(p: { id: string; title: string; component: ComponentType }): void {
    this.register(register("pages", {
      id: `${this.manifest.id}:${p.id}`, pluginId: this.manifest.id,
      viewId: p.id, title: p.title, component: p.component,
    }));
  }

  addSidebarItem(i: { id: string; label: string; icon?: ReactNode; page?: string; run?: () => void; order?: number }): void {
    if ((i.page === undefined) === (i.run === undefined)) {
      throw new Error("addSidebarItem needs exactly one of page or run");
    }
    const onSelect = i.page !== undefined ? () => this.openPage(i.page!) : i.run!;
    this.register(register("sidebarItems", {
      id: `${this.manifest.id}:${i.id}`, pluginId: this.manifest.id, order: i.order,
      label: i.label, icon: i.icon, onSelect, pageViewId: i.page,
    }));
  }

  addRightTab(t: { id: string; label: string; zone: "top" | "bottom"; component: ComponentType<RightTabProps> }): void {
    this.register(register("rightTabs", {
      id: `${this.manifest.id}:${t.id}`, pluginId: this.manifest.id,
      label: t.label, zone: t.zone, component: t.component,
    }));
  }

  addSettingsPage(s: { id: string; label: string; keywords?: string; component: ComponentType }): void {
    this.register(register("settingsPages", {
      id: `${this.manifest.id}:${s.id}`, pluginId: this.manifest.id,
      label: s.label, keywords: s.keywords ?? "", component: s.component,
    }));
  }

  addStatusItem(s: { id: string; component: ComponentType; order?: number }): void {
    this.register(register("statusItems", {
      id: `${this.manifest.id}:${s.id}`, pluginId: this.manifest.id, order: s.order, component: s.component,
    }));
  }

  addContextMenuItem(m: {
    id: string; target: "session" | "project" | "file"; label: string; danger?: boolean;
    when?: (t: MenuTarget) => boolean; run: (t: MenuTarget) => void;
  }): void {
    this.register(register("contextMenuItems", {
      id: `${this.manifest.id}:${m.id}`, pluginId: this.manifest.id,
      target: m.target, label: m.label, danger: m.danger, when: m.when, run: m.run,
    }));
  }

  addTheme(t: { id: string; label: string; appearance: "dark" | "light"; base?: string; cssVars: Record<string, string> }): void {
    this.register(register("themes", {
      id: `${this.manifest.id}:${t.id}`, pluginId: this.manifest.id,
      label: t.label, appearance: t.appearance,
      base: t.base ?? (t.appearance === "dark" ? "warm-near-black" : "warm-light"),
      cssVars: t.cssVars,
    }));
  }

  openPage(id: string): void {
    this.app.navigate({ name: "plugin", pluginId: this.manifest.id, viewId: id });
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
