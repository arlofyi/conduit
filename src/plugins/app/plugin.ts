import type { ComponentType, ReactNode } from "react";
import { register } from "../../extensions/registry";
import type { MenuTarget, RightTabProps } from "../../extensions/points";
import type { AppEvents } from "./events";
import { usableHotkey } from "./hotkeys";
import { PLUGIN_ID } from "../../router/routes";
import type { ServiceApi } from "./service";
import { FULL_NAME_MAX, MAX_TOOLS, checkTool, fullToolName, toSpec, type ToolDef, type ToolSpec } from "./tools";

export interface PluginApp {
  events: AppEvents;
  loadData(id: string): Promise<unknown>;
  saveData(id: string, value: unknown): Promise<void>;
  /** Takes a router route; typed `unknown` so this module stays free of the store. */
  navigate(route: unknown): void;
  /** Replaces the tools this plugin gives the coding agents. Main window only; elsewhere a no-op. */
  setTools(tools: ToolSpec[]): void;
  /** This plugin's background program. */
  service: ServiceApi;
}

export interface PluginCommand { id: string; label: string; section?: string; hotkey?: string; run: () => void }

interface Manifest { id: string; name: string; version: string }

const disposers = new WeakMap<Plugin, (() => void)[]>();
const disposed = new WeakSet<Plugin>();
const toolsOf = new WeakMap<Plugin, Map<string, ToolDef>>();

/** The tool a running plugin registered under `name`, for answering an agent's call. */
export function toolOf(p: Plugin, name: string): ToolDef | undefined {
  return toolsOf.get(p)?.get(name);
}

// ---- Argument checks -------------------------------------------------------------------
// Plugins are untyped JavaScript. A value of the wrong shape registered here would throw
// later in a core surface (the sidebar, the palette, the theme switcher) that has no error
// boundary, and blank the window. So every `add…` checks its argument first and throws a
// TypeError naming the method and the field: that lands in the plugin's `onload`, which is
// undone and shown on the plugin's row. Pure and store-free.

type Arg = Record<string, unknown>;

function fail(method: string, field: string, want: string): never {
  throw new TypeError(`${method}: ${field} must be ${want}`);
}

function argOf(method: string, v: unknown): Arg {
  if (typeof v !== "object" || v === null) throw new TypeError(`${method}: expects an object`);
  return v as Arg;
}

const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

function needText(method: string, a: Arg, field: string): void {
  if (!isText(a[field])) fail(method, field, "a non-empty string");
}

function needFn(method: string, a: Arg, field: string): void {
  if (typeof a[field] !== "function") fail(method, field, "a function");
}

function optFn(method: string, a: Arg, field: string): void {
  if (a[field] !== undefined && typeof a[field] !== "function") fail(method, field, "a function when given");
}

function optString(method: string, a: Arg, field: string): void {
  if (a[field] !== undefined && typeof a[field] !== "string") fail(method, field, "a string when given");
}

function optOrder(method: string, a: Arg, field: string): void {
  const v = a[field];
  if (v !== undefined && !(typeof v === "number" && Number.isFinite(v))) fail(method, field, "a finite number when given");
}

function needOneOf(method: string, a: Arg, field: string, allowed: readonly string[]): void {
  if (!allowed.includes(a[field] as string)) fail(method, field, allowed.map((x) => `"${x}"`).join(" or "));
}

/** A plain object whose values are all strings, copied so the plugin cannot change it later. */
function stringMap(method: string, a: Arg, field: string): Record<string, string> {
  const v = a[field];
  const proto = typeof v === "object" && v !== null ? Object.getPrototypeOf(v) : undefined;
  if (proto !== Object.prototype && proto !== null) fail(method, field, "a plain object");
  const copy = { ...(v as Record<string, unknown>) };
  for (const [k, x] of Object.entries(copy)) {
    if (typeof x !== "string") fail(method, `${field}["${k}"]`, "a string");
  }
  return copy as Record<string, string>;
}

const TARGETS = ["session", "project", "file"] as const;

export class Plugin {
  readonly app: PluginApp;
  readonly manifest: Manifest;

  constructor(app: PluginApp, manifest: Manifest) {
    disposers.set(this, []);
    // The listeners `app.service` hands out are registered with this instance, so stopping
    // the plugin removes them. The rest of `app` is untouched (same object underneath).
    const raw = app.service;
    const own: PluginApp = raw
      ? Object.create(app, {
        service: {
          enumerable: true,
          value: {
            status: () => raw.status(),
            recent: () => raw.recent(),
            send: (line: string) => raw.send(line),
            restart: () => raw.restart(),
            onMessage: (cb: (line: string) => void) => { const off = raw.onMessage(cb); this.register(off); return off; },
            onStatus: (cb: Parameters<ServiceApi["onStatus"]>[0]) => { const off = raw.onStatus(cb); this.register(off); return off; },
          } satisfies ServiceApi,
        },
      })
      : app;
    // `own` wraps `app` through its prototype: spreading it would lose the app's members.
    this.app = own;
    this.manifest = manifest;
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
    const a = argOf("addCommand", c);
    needText("addCommand", a, "id");
    needText("addCommand", a, "label");
    needFn("addCommand", a, "run");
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
    const a = argOf("addPage", p);
    needText("addPage", a, "id");
    if (!PLUGIN_ID.test(p.id)) {
      fail("addPage", "id", "letters, digits, `.`, `_` or `-`, starting with a letter or digit");
    }
    needText("addPage", a, "title");
    needFn("addPage", a, "component");
    this.register(register("pages", {
      id: `${this.manifest.id}:${p.id}`, pluginId: this.manifest.id,
      viewId: p.id, title: p.title, component: p.component,
    }));
  }

  addSidebarItem(i: { id: string; label: string; icon?: ReactNode; page?: string; run?: () => void; order?: number }): void {
    const a = argOf("addSidebarItem", i);
    needText("addSidebarItem", a, "id");
    needText("addSidebarItem", a, "label");
    optOrder("addSidebarItem", a, "order");
    // Untyped code may pass `null` or "": only a non-empty page or a real function counts.
    const hasPage = isText(a.page);
    const hasRun = typeof a.run === "function";
    if (hasPage === hasRun) {
      throw new TypeError("addSidebarItem needs exactly one of page or run");
    }
    const onSelect = hasPage ? () => this.openPage(i.page!) : i.run!;
    this.register(register("sidebarItems", {
      id: `${this.manifest.id}:${i.id}`, pluginId: this.manifest.id, order: i.order,
      label: i.label, icon: i.icon, onSelect, pageViewId: hasPage ? i.page : undefined,
    }));
  }

  addRightTab(t: { id: string; label: string; zone: "top" | "bottom"; component: ComponentType<RightTabProps> }): void {
    const a = argOf("addRightTab", t);
    needText("addRightTab", a, "id");
    needText("addRightTab", a, "label");
    needOneOf("addRightTab", a, "zone", ["top", "bottom"]);
    needFn("addRightTab", a, "component");
    this.register(register("rightTabs", {
      id: `${this.manifest.id}:${t.id}`, pluginId: this.manifest.id,
      label: t.label, zone: t.zone, component: t.component,
    }));
  }

  addSettingsPage(s: { id: string; label: string; keywords?: string; component: ComponentType }): void {
    const a = argOf("addSettingsPage", s);
    needText("addSettingsPage", a, "id");
    needText("addSettingsPage", a, "label");
    optString("addSettingsPage", a, "keywords");
    needFn("addSettingsPage", a, "component");
    this.register(register("settingsPages", {
      id: `${this.manifest.id}:${s.id}`, pluginId: this.manifest.id,
      label: s.label, keywords: s.keywords ?? "", component: s.component,
    }));
  }

  addStatusItem(s: { id: string; component: ComponentType; order?: number }): void {
    const a = argOf("addStatusItem", s);
    needText("addStatusItem", a, "id");
    optOrder("addStatusItem", a, "order");
    needFn("addStatusItem", a, "component");
    this.register(register("statusItems", {
      id: `${this.manifest.id}:${s.id}`, pluginId: this.manifest.id, order: s.order, component: s.component,
    }));
  }

  addContextMenuItem(m: {
    id: string; target: "session" | "project" | "file"; label: string; danger?: boolean;
    when?: (t: MenuTarget) => boolean; run: (t: MenuTarget) => void;
  }): void {
    const a = argOf("addContextMenuItem", m);
    needText("addContextMenuItem", a, "id");
    needOneOf("addContextMenuItem", a, "target", TARGETS);
    needText("addContextMenuItem", a, "label");
    optFn("addContextMenuItem", a, "when");
    needFn("addContextMenuItem", a, "run");
    this.register(register("contextMenuItems", {
      id: `${this.manifest.id}:${m.id}`, pluginId: this.manifest.id,
      target: m.target, label: m.label, danger: m.danger, when: m.when, run: m.run,
    }));
  }

  addTheme(t: { id: string; label: string; appearance: "dark" | "light"; base?: string; cssVars: Record<string, string> }): void {
    const a = argOf("addTheme", t);
    needText("addTheme", a, "id");
    needText("addTheme", a, "label");
    needOneOf("addTheme", a, "appearance", ["dark", "light"]);
    const cssVars = stringMap("addTheme", a, "cssVars");
    this.register(register("themes", {
      id: `${this.manifest.id}:${t.id}`, pluginId: this.manifest.id,
      label: t.label, appearance: t.appearance,
      base: t.base ?? (t.appearance === "dark" ? "warm-near-black" : "warm-light"),
      cssVars,
    }));
  }

  addTool(t: ToolDef): void {
    const def = checkTool(t);
    const full = fullToolName(this.manifest.id, def.name);
    if (full.length > FULL_NAME_MAX) {
      throw new TypeError(`addTool: the name "${def.name}" is too long: agents see "${full}", at most ${FULL_NAME_MAX} characters`);
    }
    let tools = toolsOf.get(this);
    if (!tools) { tools = new Map(); toolsOf.set(this, tools); }
    if (tools.has(def.name)) throw new Error(`addTool: a tool named "${def.name}" is already added`);
    if (tools.size >= MAX_TOOLS) throw new TypeError(`addTool: a plugin may add at most ${MAX_TOOLS} tools`);
    const map = tools;
    map.set(def.name, def);
    const send = () => this.app.setTools([...map.values()].map(toSpec));
    send();
    this.register(() => {
      if (map.get(def.name) !== def) return;
      map.delete(def.name);
      send();
    });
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

/** Runs `onunload`, bounded: a throw or rejection is `{ error }`, one still pending after
 *  `timeoutMs` is "slow" (the caller carries on; a late settle changes nothing). */
export async function runOnunload(
  p: Plugin,
  timeoutMs: number,
): Promise<"done" | "slow" | { error: unknown }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<"slow">((resolve) => { timer = setTimeout(() => resolve("slow"), timeoutMs); });
  const done = Promise.resolve()
    .then(() => p.onunload())
    .then(
      () => "done" as const,
      (error: unknown) => ({ error }),
    )
    .then((r) => {
      clearTimeout(timer);
      return r;
    });
  return Promise.race([done, slow]);
}
