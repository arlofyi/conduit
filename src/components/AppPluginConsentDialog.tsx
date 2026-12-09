import { explain } from "../tell";
import { useState } from "react";
import { Button } from "./ui";
import { envPairs, serviceLine } from "../plugins/app/service";

/** Approval for a full-access plugin. There is no permission list on purpose: an app plugin
 *  is not contained, and a list would imply it is. Rejection (files changed during review)
 *  is shown here, not swallowed. */
export function AppPluginConsentDialog({
  name, gifts = [], service, onApprove, onCancel,
}: {
  name: string;
  /** The program the plugin keeps running in the background, from its manifest. */
  service?: { command: string; args?: string[]; env?: Record<string, string> };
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
      setError(explain("start that plugin", e, "plugin-approve"));
      setBusy(false);
    }
  };
  const line = serviceLine(service);
  const env = envPairs(service?.env);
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
        {line !== null && (
          <div className="settings-intro">
            <p>It runs a program in the background for as long as it is on and Conduit is open:</p>
            <pre className="tw:mt-1 tw:overflow-x-auto tw:rounded-control tw:border tw:border-line tw:p-2 tw:font-mono tw:text-note tw:text-bright">{line}</pre>
            {env !== null && <p className="tw:mt-1 tw:text-note tw:text-mid">Environment: {env}</p>}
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
