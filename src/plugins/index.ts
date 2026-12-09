import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useStore, PLUGINS_CHANGED, announcePluginsChanged } from "../store";
import { router } from "../router/history";
import { list } from "../extensions/registry";
import { isMacPlatform } from "../keyboardGuards";
import { reportError } from "../reportError";
import { pluginHost } from "./host";
import { sanitizeHookPayload, sanitizeSession, type HookPayload } from "./events";
import { runtimeOf } from "./types";
import { appEvents, procRouter, serviceEvents } from "./app/api";
import { appPluginHost, reportPluginError } from "./app/host";
import { bootPlan, devWatchList, movedWhileRunning, reconcile, type BootState } from "./app/boot";
import { parseHotkey, matchesHotkey } from "./app/hotkeys";
import { commandFailedLine, runCommand } from "./app/runCommand";
import type { AppEventName } from "./app/events";
import type { ProcEvent } from "./app/native";
import type { ServiceEvent } from "./app/service";
import { toolOf } from "./app/plugin";
import { serveCall, type ToolCall } from "./app/tools";

export { appEvents };

/** How long a tool's handler has; under Rust's 120 s wait for the answer (`CALL_SECS`). */
export const TOOL_TIMEOUT_MS = 110_000;

/** Answers an agent's call of a plugin's tool. Main window only. Never logs arguments or results. */
export async function serveToolCall(c: ToolCall): Promise<void> {
  const r = await serveCall((plugin, tool) => {
    const p = appPluginHost.pluginOf(plugin);
    return p ? toolOf(p, tool) : undefined;
  }, c, TOOL_TIMEOUT_MS);
  try {
    await invoke("plugin_tool_result", { callId: r.callId, ok: r.ok, text: r.text });
  } catch (e) {
    reportPluginError(c.plugin, "could not return a tool result", e);
  }
}

/** How often a developer-mode plugin's files are checked for a change. */
export const DEV_POLL_MS = 1500;

function emit(name: AppEventName, payload: unknown): void {
  appEvents.emit(name, payload, (e) => reportError("error", e, `plugin-event:${name}`));
}

/** Set once this page of the main window has cleared Rust's plugin tools. */
let toolsReset = false;

/** Discover + start plugins for this window. Worker plugins start only in the main
 *  window; app plugins in every window. Safe to call more than once. */
export async function initPlugins(isMainWindow: boolean): Promise<BootState> {
  wireOnce();
  // Boot state first: computing it disables a plugin that crashed the last start, and the
  // list read after it must show that.
  const boot = await invoke<BootState>("plugin_boot_state");
  // The main window serves plugin tools. Tools a previous page of it registered (a reload)
  // are stale: clear them once, before this page starts any plugin.
  if (isMainWindow && !toolsReset) {
    toolsReset = true;
    try {
      await invoke("plugin_tools_reset");
    } catch (e) {
      reportError("error", e, "plugins:tools-reset");
    }
  }
  await appPluginHost.exclusive(async () => {
    const descs = await useStore.getState().refreshPlugins();
    const plan = bootPlan(descs, boot, isMainWindow);
    const byId = new Map(descs.map((d) => [d.id, d]));
    for (const id of plan.worker) {
      const d = byId.get(id);
      if (d && runtimeOf(d) === "worker") await pluginHost.start(d);
    }
    for (const id of plan.app) {
      const d = byId.get(id);
      if (d) await appPluginHost.start(d, { marker: isMainWindow });
    }
  });
  syncDevPoll();
  return boot;
}

/** Feed a relayed "hook" event into the plugin hosts. App plugins get a frozen shallow
 *  copy of the payload as received (the host goes on to read the original); worker plugins
 *  get a sanitized `lifecycle.*` event. */
export function feedHook(p: HookPayload): void {
  emit("hook", Object.freeze({ ...p }));
  const { event, session } = sanitizeHookPayload(p);
  pluginHost.emit(event, { session });
}

/** Feed a session lifecycle change. */
export function feedSession(event: "session.start" | "session.stop" | "session.rename", s: { id: string; title?: string }): void {
  emit(event, s);
  pluginHost.emit(event, sanitizeSession(s));
}

/** Feed a fleet event. */
export function feedFleet(event: "fleet.spawn", payload: { session?: string }): void {
  emit(event, payload);
  pluginHost.emit(event, { session: payload.session ?? "" });
}

// ---- once-per-window wiring -------------------------------------------------------------

let wired = false;

function wireOnce(): void {
  if (wired) return;
  wired = true;

  // Capture phase, so a plugin command's hotkey runs before xterm sees the key.
  window.addEventListener("keydown", onHotkey, true);

  useStore.subscribe((s, prev) => {
    if (s.live !== prev.live) {
      for (const [id, l] of Object.entries(s.live)) {
        if (prev.live[id]?.status !== l.status) emit("session.status", { id, status: l.status });
      }
    }
    if (s.selectedProjectId !== prev.selectedProjectId) {
      emit("project.change", { projectId: s.selectedProjectId });
    }
    if (s.layouts !== prev.layouts) {
      for (const [projectId, layout] of Object.entries(s.layouts)) {
        if (prev.layouts[projectId] !== layout) emit("layout.change", { projectId });
      }
    }
    if (s.plugins !== prev.plugins) syncDevPoll();
  });

  router.subscribe(() => emit("route.change", { route: router.current() }));

  appPluginHost.subscribe(syncDevPoll);

  // Output of processes plugins started. Every window hears every process; only the one that
  // registered the process id has a handler for it.
  void listen<ProcEvent>("plugin-proc", ({ payload }) => {
    procRouter.dispatch(payload, (plugin, e) => reportPluginError(plugin, "process handler failed", e));
  }).catch((e) => reportError("rejection", e, "plugins:proc-listen"));

  // The program a plugin keeps running: its lines and status changes. Every window gets
  // them; only plugins running in this window have listeners. Lines are never logged.
  void listen<ServiceEvent>("plugin-service", ({ payload }) => {
    serviceEvents.deliver(payload);
  }).catch((e) => reportError("rejection", e, "plugins:service-listen"));

  // An agent called a tool a plugin added. Rust sends this to the main window only; the
  // check is belt and braces, since other windows never register tools.
  void listen<ToolCall>("plugin-tool-call", ({ payload }) => {
    if (!useStore.getState().windowProfile.isMain) return;
    void serveToolCall(payload);
  }).catch((e) => reportError("rejection", e, "plugins:tool-listen"));

  // Another window turned a plugin on, off, approved it or changed developer mode. Its own
  // emission is ignored: the acting window already started or stopped its plugins.
  void listen<{ from?: string }>(PLUGINS_CHANGED, ({ payload }) => {
    if (payload?.from === useStore.getState().windowProfile.label) return;
    void syncAppPlugins();
  }).catch((e) => reportError("rejection", e, "plugins:listen"));
}

/** Bring this window's running app plugins in step with the stored records: stop what
 *  is no longer in the boot plan, start what newly is, restart what was re-approved with
 *  other files. Worker plugins are left alone. Calls run one after another, never
 *  interleaved with each other or with any other start/stop decision (`exclusive`). Does
 *  nothing before this window's boot verdict is known. Never awaited inside `exclusive`. */
export function syncAppPlugins(): Promise<void> {
  return appPluginHost.exclusive(syncOnce);
}

/** What the Plugins page does on mount and on Rescan: re-list, stop what no longer matches
 *  its approval (files changed under a running plugin) in THIS window, and tell the other
 *  windows when that changed what runs here. */
export async function refreshAndSyncPlugins(): Promise<void> {
  await useStore.getState().refreshPlugins();
  const before = appPluginHost.runningIds().join(",");
  await syncAppPlugins();
  if (appPluginHost.runningIds().join(",") !== before) {
    announcePluginsChanged(useStore.getState().windowProfile.label);
  }
}

async function syncOnce(): Promise<void> {
  try {
    const boot = useStore.getState().pluginBoot;
    if (!boot) return;
    const descs = await useStore.getState().refreshPlugins();
    const running = appPluginHost.runningIds();
    const plan = bootPlan(descs, boot, useStore.getState().windowProfile.isMain);
    const moved = movedWhileRunning(running, descs, (id) => appPluginHost.loadedHash(id));
    const { stop, start } = reconcile(running, plan, moved);
    for (const id of stop) {
      try {
        await appPluginHost.stop(id);
      } catch (e) {
        reportPluginError(id, "could not stop", e);
      }
    }
    const byId = new Map(descs.map((d) => [d.id, d]));
    for (const id of start) {
      const d = byId.get(id);
      if (!d) continue;
      try {
        await appPluginHost.start(d, { marker: false });
      } catch (e) {
        reportPluginError(id, "could not start", e);
      }
    }
  } catch (e) {
    reportError("error", e, "plugins:sync");
  } finally {
    syncDevPoll();
  }
}

function onHotkey(e: KeyboardEvent): void {
  if (e.isComposing) return;
  const mac = isMacPlatform(navigator.platform || navigator.userAgent);
  for (const c of list("commands")) {
    if (!c.hotkey) continue;
    const h = parseHotkey(c.hotkey);
    if (!h || !matchesHotkey(h, e, mac)) continue;
    e.preventDefault();
    e.stopPropagation();
    runCommand(c.run, (err) => {
      reportError("error", err, `plugin-command:${c.id}`);
      useStore.getState().pushToast(commandFailedLine(c.label, err), "error");
    });
    return;
  }
}

// ---- developer mode ---------------------------------------------------------------------

let devTimer: ReturnType<typeof setInterval> | null = null;
let devBusy = false;

function devIds(): string[] {
  return devWatchList(useStore.getState().plugins, (id) => appPluginHost.status(id));
}

/** One interval while any running plugin is in developer mode; none otherwise. */
function syncDevPoll(): void {
  const want = devIds().length > 0;
  if (want && devTimer === null) devTimer = setInterval(() => void devTick(), DEV_POLL_MS);
  else if (!want && devTimer !== null) {
    clearInterval(devTimer);
    devTimer = null;
  }
}

async function devTick(): Promise<void> {
  if (devBusy) return;
  devBusy = true;
  try {
    for (const id of devIds()) {
      try {
        const hash = await invoke<string>("app_plugin_hash", { id });
        if (hash === appPluginHost.loadedHash(id)) continue;
        await appPluginHost.exclusive(async () => {
          await appPluginHost.stop(id); // an errored plugin is not running: only its error clears
          const fresh = await useStore.getState().refreshPlugins();
          const desc = fresh.find((p) => p.id === id);
          if (desc && runtimeOf(desc) === "app" && desc.record?.enabled) {
            await appPluginHost.start(desc, { marker: useStore.getState().windowProfile.isMain });
          }
        });
      } catch (e) {
        reportPluginError(id, "developer reload failed", e);
      }
    }
  } finally {
    devBusy = false;
  }
}
