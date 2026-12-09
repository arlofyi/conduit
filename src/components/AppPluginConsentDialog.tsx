import { useState } from "react";
import { Button } from "./ui";

/** Approval for a full-access plugin. There is no permission list on purpose: an app plugin
 *  is not contained, and a list would imply it is. Rejection (files changed during review)
 *  is shown here, not swallowed. */
export function AppPluginConsentDialog({
  name, gifts = [], onApprove, onCancel,
}: {
  name: string;
  /** What the plugin gives the coding agents (`agentGifts`). */
  gifts?: string[];
  onApprove: () => Promise<void>;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      await onApprove();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal plugin-consent" onClick={(e) => e.stopPropagation()}>
        <h2>Turn on {name}?</h2>
        <p className="settings-intro">
          This plugin runs with full access to Conduit and to this computer as you. It can read every
          session, including private ones, and any file you can. Only turn on code you trust.
        </p>
        {gifts.length > 0 && (
          <div className="settings-intro">
            <p>It also gives the coding agents in your sessions:</p>
            <ul>{gifts.map((g, i) => <li key={`${i}:${g}`}>{g}</li>)}</ul>
          </div>
        )}
        <p className="settings-intro">It can add tools for them while it runs.</p>
        {error && <p className="tw:mt-2 tw:text-note tw:text-bright" role="alert">{error}</p>}
        <div className="modal-actions">
          <Button variant="secondary" onClick={onCancel}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => void turnOn()}>Turn on</Button>
        </div>
      </div>
    </div>
  );
}
