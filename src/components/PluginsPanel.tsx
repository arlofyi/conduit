import { useEffect, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { useStore } from "../store";
import { confirmDialog } from "../confirmDialog";
import { PluginConsentDialog } from "./PluginConsentDialog";
import { AppPluginConsentDialog } from "./AppPluginConsentDialog";
import { refreshAndSyncPlugins } from "../plugins";
import { appPluginHost } from "../plugins/app/host";
import { canApprove, rowState } from "../plugins/app/boot";
import { runtimeOf } from "../plugins/types";
import type { PluginDescriptor, PluginManifest, PluginPermission } from "../plugins/types";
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

export function PluginsPanel() {
  const plugins = useStore((s) => s.plugins);
  const refresh = useStore((s) => s.refreshPlugins);
  const enablePlugin = useStore((s) => s.enablePlugin);
  const disablePlugin = useStore((s) => s.disablePlugin);
  const removePlugin = useStore((s) => s.removePlugin);
  const setAll = useStore((s) => s.setAllPluginsEnabled);
  const approveAppPlugin = useStore((s) => s.approveAppPlugin);
  const setPluginDev = useStore((s) => s.setPluginDev);
  const boot = useStore((s) => s.pluginBoot);
  const [consent, setConsent] = useState<PluginManifest | null>(null);
  const [appConsentId, setAppConsentId] = useState<string | null>(null);
  const [restartError, setRestartError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [folderNote, setFolderNote] = useState<string | null>(null);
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

  useEffect(() => { void refreshAndSyncPlugins(); }, []);

  const safeMode = !!boot?.safeMode;
  const mayApprove = canApprove(boot);
  const crashedName = boot?.crashed
    ? (plugins.find((p) => p.id === boot.crashed)?.manifest?.name ?? boot.crashed)
    : null;

  const restartSafe = async () => {
    setRestarting(true);
    setRestartError(null);
    try {
      await invoke("plugin_safe_restart");
      await relaunch();
    } catch (e) {
      setRestartError(e instanceof Error ? e.message : String(e));
      setRestarting(false);
    }
  };

  // The button used to fetch the folder's path and print it to the console: nothing opened.
  const openFolder = async () => {
    setFolderNote(null);
    try {
      const path = await invoke<string>("open_plugins_dir");
      try {
        await invoke("reveal_path", { path });
      } catch {
        // The file manager could not be opened: the path is still what the person needs.
        setFolderNote(`Could not open the folder. It is at ${path}`);
      }
    } catch (e) {
      setFolderNote(`Could not find the plugins folder: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  // Removing deletes the plugin's folder from disk, its saved data with it.
  const remove = async (id: string, name: string) => {
    const ok = await confirmDialog(
      `Remove the plugin "${name}"?\n\nIts folder is deleted from this computer, with any data it saved there. This cannot be undone.`,
    );
    if (!ok) return;
    try {
      await removePlugin(id);
    } catch (e) {
      setFolderNote(`Could not remove ${name}: ${e instanceof Error ? e.message : String(e)}`);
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

  const onToggle = (d: PluginDescriptor) => {
    if (d.record?.enabled) { void disablePlugin(d.id); return; }
    if (runtimeOf(d) === "app") { setAppConsentId(d.id); return; }
    if (needsConsent(d)) { setConsent(d.manifest); return; }
    void enablePlugin(d.id, (d.manifest?.permissions ?? []) as PluginPermission[], d.manifest!.version);
  };

  const grant = () => {
    if (!consent) return;
    void enablePlugin(consent.id, (consent.permissions ?? []) as PluginPermission[], consent.version);
    setConsent(null);
  };

  return (
    <div className="plugins-panel">
      <p className="settings-intro">
        Plugins extend Conduit. A sandboxed plugin gets only the access you grant. A full-access plugin runs as part of Conduit.
      </p>
      {safeMode && (
        <Notice tone="warn">Plugins are off for this launch.</Notice>
      )}
      {restartError && <Notice tone="error">Could not restart: {restartError}</Notice>}
      {crashedName && (
        <Notice tone="warn">{crashedName} was turned off because Conduit closed while it was starting.</Notice>
      )}
      {folderNote && <Notice tone="warn">{folderNote}</Notice>}
      <ButtonRow align="start">
        <Button variant="secondary" onClick={() => void openFolder()}>
          Open plugins folder
        </Button>
        <Button variant="secondary" onClick={() => void refreshAndSyncPlugins()}>Rescan</Button>
        <Button variant="danger" onClick={() => void setAll(false)}>Disable all</Button>
        <Button variant="secondary" disabled={restarting} onClick={() => void restartSafe()}>Restart without plugins</Button>
      </ButtonRow>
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
                      onChange={(on) => void setPluginDev(d.id, on)}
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
                <Button variant="danger" onClick={() => void remove(d.id, d.manifest?.name ?? d.id)}>Remove</Button>
              </div>
            </li>
          );
        })}
        {plugins.length === 0 && <li className="plugin-row empty">No plugins installed.</li>}
      </ul>
      {appConsent && appConsentLive && (
        <AppPluginConsentDialog
          name={appConsent.manifest?.name ?? appConsent.id}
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
