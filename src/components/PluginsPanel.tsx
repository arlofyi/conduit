import { reportError } from "../reportError";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { relaunch } from "@tauri-apps/plugin-process";
import { useStore } from "../store";
import { PluginConsentDialog } from "./PluginConsentDialog";
import { AppPluginConsentDialog } from "./AppPluginConsentDialog";
import { PluginInstallDialog } from "./PluginInstallDialog";
import { sourceLabel } from "../plugins/sourceLabel";
import { refreshAndSyncPlugins } from "../plugins";
import { appPluginHost } from "../plugins/app/host";
import { canApprove, rowState } from "../plugins/app/boot";
import { agentGifts } from "../plugins/app/tools";
import { envPairs, OFF_STATUS, serviceLabel, serviceLine, type ServiceEvent, type ServiceStatus } from "../plugins/app/service";
import { runtimeOf } from "../plugins/types";
import type { PluginDescriptor, PluginManifest, PluginPermission } from "../plugins/types";
import { failureLine, removeQuestion, restartChoice, SAFE_MODE_NOTICE } from "../plugins/panelWords";
import { confirmDialog } from "../confirmDialog";
import { Badge, Button, ButtonRow, Notice, Switch } from "./ui";

function statusOf(d: PluginDescriptor): string {
  if (!d.manifest) return "error";
  if (d.problems.length) return "incompatible";
  return d.record?.enabled ? "enabled" : "disabled";
}

/** Enabling requires consent when granted set doesn't already cover the requested perms,
 *  or when the consented manifest version changed (escalation re-consent). */
function needsConsent(d: PluginDescriptor): boolean {
  const req = (d.manifest?.permissions ?? []) as PluginPermission[];
  const granted = d.record?.grantedPermissions ?? [];
  return req.some((p) => !granted.includes(p)) || d.record?.consentedVersion !== d.manifest?.version;
}

/** The state of a plugin's background program, its Restart button and its log. It reads the
 *  status once and then follows the `plugin-service` events: it does not poll. The log is
 *  fetched when opened and on Refresh, and shown as text only. */
function ServiceRow({ id, enabled, spec }: {
  id: string;
  enabled: boolean;
  /** The manifest's `service`, shown as the approval dialog shows it. */
  spec?: { command: string; args?: string[]; env?: Record<string, string> };
}) {
  const [status, setStatus] = useState<ServiceStatus>(OFF_STATUS);
  const [error, setError] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [log, setLog] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    let unlisten: (() => void) | null = null;
    let eventSeen = false;
    void listen<ServiceEvent>("plugin-service", ({ payload }) => {
      if (alive.current && payload.id === id && payload.kind === "status" && payload.status) {
        eventSeen = true;
        setStatus(payload.status);
      }
    }).then((u) => { if (alive.current) unlisten = u; else u(); }).catch(() => {});
    void invoke<ServiceStatus>("plugin_service_status", { id })
      .then((s) => { if (alive.current && !eventSeen) setStatus(s); })
      .catch(() => {});
    return () => { alive.current = false; unlisten?.(); };
  }, [id]);
  const loadLog = useCallback(async () => {
    setError(null);
    try {
      const text = await invoke<string>("plugin_service_log", { id });
      if (alive.current) setLog(text);
    } catch (e) {
      if (!alive.current) return;
      setLog(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [id]);
  const restart = async () => {
    if (restarting) return;
    setRestarting(true);
    setError(null);
    try {
      await invoke("plugin_service_restart", { id });
      const s = await invoke<ServiceStatus>("plugin_service_status", { id });
      if (alive.current) setStatus(s);
    } catch (e) {
      if (alive.current) setError(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current) setRestarting(false);
    }
  };
  const label = serviceLabel(status);
  const line = serviceLine(spec);
  const env = envPairs(spec?.env);
  return (
    <div className="tw:mt-1 tw:text-note tw:text-mid">
      {line !== null && <div>Runs: <span className="tw:font-mono">{line}</span></div>}
      {env !== null && <div>Environment: {env}</div>}
      <div className="tw:flex tw:items-center tw:gap-2">
        {enabled && <span>{label.text}</span>}
        {enabled && label.detail && <span className="tw:text-dim">{label.detail}</span>}
        {enabled && <Button variant="secondary" disabled={restarting} onClick={() => void restart()}>Restart</Button>}
        <Button
          variant="secondary"
          onClick={() => { const next = !showLog; setShowLog(next); if (next) void loadLog(); }}
        >
          {showLog ? "Hide log" : "Show log"}
        </Button>
      </div>
      {error && <div role="alert" className="tw:mt-1 tw:text-bright">{error}</div>}
      {showLog && (
        <div className="tw:mt-1">
          <Button variant="secondary" onClick={() => void loadLog()}>Refresh</Button>
          <pre className="tw:mt-1 tw:max-h-48 tw:overflow-auto tw:whitespace-pre-wrap tw:rounded-control tw:border tw:border-line tw:p-2 tw:font-mono tw:text-note tw:text-mid">
            {log === null || log === "" ? "No output yet." : log}
          </pre>
        </div>
      )}
    </div>
  );
}

export function PluginsPanel() {
  const plugins = useStore((s) => s.plugins);
  const refresh = useStore((s) => s.refreshPlugins);
  const enablePlugin = useStore((s) => s.enablePlugin);
  const disablePlugin = useStore((s) => s.disablePlugin);
  const removePlugin = useStore((s) => s.removePlugin);
  const setAll = useStore((s) => s.setAllPluginsEnabled);
  const approveAppPlugin = useStore((s) => s.approveAppPlugin);
  const setPluginDev = useStore((s) => s.setPluginDev);
  const installPluginFromGit = useStore((s) => s.installPluginFromGit);
  const updatePluginFromGit = useStore((s) => s.updatePluginFromGit);
  const boot = useStore((s) => s.pluginBoot);
  const [consent, setConsent] = useState<PluginManifest | null>(null);
  const [appConsentId, setAppConsentId] = useState<string | null>(null);
  const [restartError, setRestartError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const [updating, setUpdating] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<{ id: string; message: string } | null>(null);
  const appConsent = appConsentId ? (plugins.find((p) => p.id === appConsentId) ?? null) : null;
  const appConsentLive = !!appConsent && runtimeOf(appConsent) === "app";
  // The plugin was removed or changed runtime while the dialog was open: close it.
  useEffect(() => {
    if (appConsentId && !appConsentLive) setAppConsentId(null);
  }, [appConsentId, appConsentLive]);
  // Bumps whenever a plugin starts, fails or stops, so rows re-read the host.
  useSyncExternalStore(
    (fn) => appPluginHost.subscribe(fn),
    () => plugins.map((d) => `${d.id}:${appPluginHost.status(d.id)}:${appPluginHost.errorOf(d.id) ?? ""}`).join("|"),
  );

  // Something the person asked for did not happen: said on the page, never only in the console.
  const [actionError, setActionError] = useState<string | null>(null);
  /** The line for the page; the raw reason goes to the local log. */
  const said = (what: string, e: unknown) => {
    reportError("error", e, "plugins");
    return failureLine(what, e);
  };
  /** Runs one action; a refusal (from Rust, or a plugin that would not stop) is shown. */
  const run = (what: string, action: () => Promise<unknown>) => {
    setActionError(null);
    void action().catch((e) => setActionError(said(what, e)));
  };

  useEffect(() => { run("read the plugins folder", () => refreshAndSyncPlugins()); }, []);

  // Where a plugin goes. Shown, because putting a folder there is how one is installed.
  const [dir, setDir] = useState<string | null>(null);
  const [dirCopied, setDirCopied] = useState(false);
  useEffect(() => {
    void invoke<string>("open_plugins_dir").then(setDir, () => setDir(null));
  }, []);
  useEffect(() => {
    if (!dirCopied) return;
    const t = setTimeout(() => setDirCopied(false), 1400);
    return () => clearTimeout(t);
  }, [dirCopied]);

  const openDir = () =>
    run("open the plugins folder", async () => {
      // The command also makes the folder if it is not there yet.
      const path = await invoke<string>("open_plugins_dir");
      setDir(path);
      await invoke("reveal_path", { path });
    });

  const copyDir = () =>
    run("copy the path", async () => {
      if (!dir) return;
      await invoke("clipboard_write_text", { text: dir });
      setDirCopied(true);
    });

  const [removing, setRemoving] = useState<string | null>(null);
  const remove = async (d: PluginDescriptor) => {
    if (removing) return;
    const name = d.manifest?.name ?? d.id;
    if (!(await confirmDialog(removeQuestion({ id: d.id, name, dev: !!d.record?.dev }, dir)))) return;
    setRemoving(d.id);
    setActionError(null);
    try {
      await removePlugin(d.id);
    } catch (e) {
      setActionError(said(`remove ${name}`, e));
      // Part of the folder may be gone: show what is really there now.
      void refresh().catch(() => {});
    } finally {
      setRemoving(null);
    }
  };

  const safeMode = !!boot?.safeMode;
  const mayApprove = canApprove(boot);
  const crashedName = boot?.crashed
    ? (plugins.find((p) => p.id === boot.crashed)?.manifest?.name ?? boot.crashed)
    : null;

  const restart = restartChoice(safeMode);
  const restartNow = async () => {
    setRestarting(true);
    setRestartError(null);
    try {
      // Without the marker a restart is an ordinary start: plugins come back.
      if (restart.safe) await invoke("plugin_safe_restart");
      await relaunch();
    } catch (e) {
      setRestartError(said("restart Conduit", e));
      setRestarting(false);
    }
  };

  const approve = async () => {
    if (!appConsent || !appConsentLive || !mayApprove) return;
    try {
      await approveAppPlugin(appConsent.id);
    } catch (e) {
      void refresh();
      throw e;
    }
    setAppConsentId(null);
  };

  const update = async (id: string) => {
    if (updating) return;
    setUpdating(id);
    setUpdateError(null);
    try {
      await updatePluginFromGit(id);
    } catch (e) {
      setUpdateError({ id, message: typeof e === "string" ? e : e instanceof Error ? e.message : String(e) });
    } finally {
      setUpdating(null);
    }
  };

  const onToggle = (d: PluginDescriptor) => {
    const name = d.manifest?.name ?? d.id;
    if (d.record?.enabled) { run(`turn off ${name}`, () => disablePlugin(d.id)); return; }
    if (runtimeOf(d) === "app") { setAppConsentId(d.id); return; }
    if (needsConsent(d)) { setConsent(d.manifest); return; }
    run(`turn on ${name}`, () => enablePlugin(d.id, (d.manifest?.permissions ?? []) as PluginPermission[], d.manifest!.version));
  };

  const grant = () => {
    if (!consent) return;
    const granted = consent;
    run(`turn on ${granted.name}`, () => enablePlugin(granted.id, (granted.permissions ?? []) as PluginPermission[], granted.version));
    setConsent(null);
  };

  return (
    <div className="plugins-panel">
      <p className="settings-intro">
        Plugins extend Conduit. A sandboxed plugin gets only the access you grant. A full-access plugin runs as part of Conduit.
      </p>
      {safeMode && (
        <Notice tone="warn">{SAFE_MODE_NOTICE}</Notice>
      )}
      {restartError && <Notice tone="error">{restartError}</Notice>}
      {crashedName && (
        <Notice tone="warn">{crashedName} was turned off because Conduit closed while it was starting.</Notice>
      )}
      <ButtonRow align="start">
        <Button variant="secondary" onClick={openDir}>
          Open plugins folder
        </Button>
        <Button
          variant="secondary"
          onClick={() =>
            run("read the plugins folder", async () => {
              await refreshAndSyncPlugins();
              await invoke("plugin_service_sync").catch(() => {});
            })
          }
        >
          Rescan
        </Button>
        <Button variant="secondary" disabled={safeMode} onClick={() => setInstallOpen(true)}>Install from Git…</Button>
        <Button variant="danger" onClick={() => run("turn every plugin off", () => setAll(false))}>Disable all</Button>
        <Button variant="secondary" disabled={restarting} onClick={() => void restartNow()}>{restart.label}</Button>
      </ButtonRow>
      {actionError && <Notice tone="error">{actionError}</Notice>}
      <div className="tw:mt-2 tw:flex tw:items-center tw:gap-2 tw:text-note tw:text-mid">
        <span className="tw:shrink-0">To install a plugin, put its folder here and press Rescan:</span>
        {dir ? (
          <>
            <code className="tw:min-w-0 tw:truncate tw:font-mono tw:text-bright tw:select-text" title={dir}>{dir}</code>
            <Button variant="ghost" className="tw:shrink-0" onClick={copyDir}>{dirCopied ? "Copied" : "Copy path"}</Button>
          </>
        ) : (
          <span>the plugins folder (its path could not be read).</span>
        )}
      </div>
      <ul className="plugins-list">
        {plugins.map((d) => {
          const isApp = runtimeOf(d) === "app";
          const state = isApp ? rowState(d, appPluginHost.status(d.id)) : null;
          const usable = !!d.manifest && d.problems.length === 0;
          return (
            <li key={d.id} className="plugin-row">
              <div className="plugin-meta">
                <div className="plugin-name tw:flex tw:items-center tw:gap-1.5">
                  {d.manifest?.name ?? d.id}
                  {isApp && <Badge tone="warn">Full access</Badge>}
                  {isApp && d.record?.enabled && d.record.dev && <Badge tone="accent">Developer</Badge>}
                </div>
                <div className="plugin-sub">
                  {d.manifest ? `v${d.manifest.version} — ${statusOf(d)}` : d.problems[0]}
                </div>
                {d.source && (
                  <div className="plugin-source tw:mt-0.5 tw:flex tw:items-center tw:gap-2 tw:text-note tw:text-dim">
                    <span>{sourceLabel(d.source)}</span>
                    <Button variant="secondary" disabled={safeMode || updating !== null} onClick={() => void update(d.id)}>
                      {updating === d.id ? "Updating…" : "Update"}
                    </Button>
                  </div>
                )}
                {updateError?.id === d.id && (
                  <div role="alert" className="plugin-update-error tw:mt-1 tw:text-note tw:text-bright">{updateError.message}</div>
                )}
                {isApp && d.manifest && agentGifts(d.manifest).map((g) => (
                  <div key={g} className="tw:mt-0.5 tw:text-note tw:text-mid">Gives agents: {g}</div>
                ))}
                {isApp && d.manifest?.service && <ServiceRow id={d.id} enabled={!!d.record?.enabled} spec={d.manifest.service} />}
                {state === "needs-approval" && (
                  <div className="tw:mt-1 tw:flex tw:items-center tw:gap-2 tw:text-note tw:text-mid">
                    <span>This plugin's files changed since you approved it. It is not running.</span>
                    <Button variant="secondary" disabled={!mayApprove} onClick={() => setAppConsentId(d.id)}>Review and approve</Button>
                  </div>
                )}
                {state === "errored" && (
                  <div className="tw:mt-1 tw:text-note tw:text-mid">
                    Could not start: {appPluginHost.errorOf(d.id) ?? "unknown error"}
                  </div>
                )}
                {isApp && usable && (
                  <div className="tw:mt-1 tw:flex tw:items-center tw:gap-2 tw:text-note tw:text-mid">
                    <Switch
                      checked={!!d.record?.dev}
                      onChange={(on) => run(`change developer mode for ${d.manifest?.name ?? d.id}`, () => setPluginDev(d.id, on))}
                      label={`Developer mode for ${d.manifest?.name ?? d.id}`}
                    />
                    <span>
                      <span className="tw:text-bright">Developer mode</span>{" "}
                      Reloads when its files change and skips the changed-files check.
                    </span>
                  </div>
                )}
                {!isApp && d.record?.enabled && (
                  <div className="plugin-perms">
                    {(d.record.grantedPermissions ?? []).join(", ") || "no permissions"}
                  </div>
                )}
              </div>
              <div className="plugin-controls">
                {usable && (
                  isApp ? (
                    <Switch
                      checked={!!d.record?.enabled}
                      disabled={!mayApprove && !d.record?.enabled}
                      onChange={() => onToggle(d)}
                      label={`Enable ${d.manifest?.name ?? d.id}`}
                    />
                  ) : (
                    <Button variant="secondary" disabled={safeMode && !d.record?.enabled} onClick={() => onToggle(d)}>
                      {d.record?.enabled ? "Disable" : "Enable"}
                    </Button>
                  )
                )}
                <Button variant="danger" disabled={removing !== null} onClick={() => void remove(d)}>
                  {removing === d.id ? "Removing…" : "Remove"}
                </Button>
              </div>
            </li>
          );
        })}
        {plugins.length === 0 && <li className="plugin-row empty">No plugins installed.</li>}
      </ul>
      {installOpen && (
        <PluginInstallDialog
          safeMode={safeMode}
          onInstall={async (url, ref) => { await installPluginFromGit(url, ref); }}
          onClose={() => setInstallOpen(false)}
        />
      )}
      {appConsent && appConsentLive && (
        <AppPluginConsentDialog
          name={appConsent.manifest?.name ?? appConsent.id}
          gifts={appConsent.manifest ? agentGifts(appConsent.manifest) : []}
          service={appConsent.manifest?.service}
          onApprove={approve}
          onCancel={() => setAppConsentId(null)}
        />
      )}
      {consent && (
        <PluginConsentDialog
          manifest={consent}
          previouslyGranted={
            (plugins.find((p) => p.id === consent.id)?.record?.grantedPermissions ?? []) as PluginPermission[]
          }
          onGrant={grant}
          onCancel={() => setConsent(null)}
        />
      )}
    </div>
  );
}
