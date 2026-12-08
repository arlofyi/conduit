import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { desktopOs, revealLabel } from "../platform";
import { useDocsStore } from "../docs/docsStore";
import type { RegisteredVault } from "../docs/types";
// The page borrows the Docs view's button and vault-row styles; without this import they
// exist only after Docs has been opened once.
import "../docs/docs.css";

/** Settings -> Docs: which vault the Docs view opens. */
export function DocsSettings() {
  const status = useDocsStore((s) => s.status);
  const load = useDocsStore((s) => s.load);
  const attach = useDocsStore((s) => s.attach);
  const [registered, setRegistered] = useState<RegisteredVault[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void load();
    invoke<RegisteredVault[]>("vault_registered")
      .then(setRegistered)
      .catch(() => setRegistered([]));
  }, [load]);

  const use = async (path: string) => {
    setError(null);
    try {
      await attach(path);
    } catch (e) {
      setError(String(e));
    }
  };

  const current = status?.state === "attached" || status?.state === "unreadable" ? status.path : null;
  const others = registered.filter((v) => v.path !== current);

  return (
    <div className="docs-settings">
      <div className="docs-settings-current">
        <div className="docs-settings-label">Vault</div>
        {current ? (
          <>
            <code>{current}</code>
            {status?.state === "unreadable" && <p className="docs-gate-error">Conduit can’t read this folder: {status.reason}</p>}
            <div className="docs-gate-actions">
              <button
                className="docs-btn"
                onClick={() => invoke("reveal_path", { path: current }).catch((e) => setError(String(e)))}
              >
                {revealLabel(desktopOs(navigator.userAgent))}
              </button>
            </div>
          </>
        ) : (
          <p className="settings-intro">No vault yet. Open Docs to choose or create one.</p>
        )}
      </div>

      <div className="docs-settings-label">Use a different vault</div>
      {others.map((v) => (
        <button key={v.id} className="docs-gate-vault" onClick={() => void use(v.path)}>
          <span className="docs-gate-vault-name">{v.name}</span>
          <span className="docs-gate-vault-path">{v.path}</span>
        </button>
      ))}
      <div className="docs-gate-actions">
        <button
          className="docs-btn"
          onClick={async () => {
            const picked = await pickFolder({ directory: true, multiple: false, title: "Choose a vault folder" });
            if (typeof picked === "string") await use(picked);
          }}
        >
          Choose another folder…
        </button>
      </div>
      {error && <p className="docs-gate-error">{error}</p>}
      <p className="settings-intro">
        Any folder of markdown files can be a vault. Conduit reads Obsidian’s settings for the vault and never changes
        them.
      </p>
    </div>
  );
}
