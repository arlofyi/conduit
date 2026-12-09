import { useState } from "react";
import { Button } from "./ui";

/** Install a plugin from a public https git address. Nothing of the plugin runs: it arrives
 *  switched off and unapproved. Rust's refusal is shown here, as the sentence it is. */
export function PluginInstallDialog({
  safeMode,
  onInstall,
  onClose,
}: {
  safeMode: boolean;
  onInstall: (url: string, ref: string) => Promise<void>;
  onClose: () => void;
}) {
  const [url, setUrl] = useState("");
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canInstall = !busy && !safeMode && url.trim() !== "";
  const install = async () => {
    if (!canInstall) return;
    setBusy(true);
    setError(null);
    try {
      await onInstall(url.trim(), ref.trim());
      onClose();
    } catch (e) {
      setError(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <div className="dialog-overlay" onClick={busy ? undefined : onClose}>
      <div
        className="dialog plugin-install"
        role="dialog"
        aria-modal="true"
        aria-label="Install a plugin from Git"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-title">Install from Git</div>
        <p className="settings-intro">
          Enter the https address of a public repository with a plugin at its root. Nothing of it
          runs until you turn it on and approve it.
        </p>
        <div className="dialog-label">Repository address</div>
        <input
          className="dialog-input plugin-install-url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void install(); }}
          placeholder="https://github.com/owner/plugin"
          autoFocus
          disabled={busy}
          spellCheck={false}
        />
        <div className="dialog-label">Branch or tag (optional)</div>
        <input
          className="dialog-input plugin-install-ref"
          value={ref}
          onChange={(e) => setRef(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void install(); }}
          placeholder="the default branch"
          disabled={busy}
          spellCheck={false}
        />
        {safeMode && <div className="dialog-note">Plugins are off for this launch.</div>}
        {busy && <div className="dialog-note">Downloading…</div>}
        {error && <div className="dialog-note plugin-install-error" role="alert">{error}</div>}
        <div className="dialog-actions">
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!canInstall} onClick={() => void install()}>Install</Button>
        </div>
      </div>
    </div>
  );
}
