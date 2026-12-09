import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { desktopOs } from "../platform";
import { explain } from "../tell";
import { useDocsStore } from "./docsStore";
import type { VaultStatus } from "./types";

async function chooseFolder(): Promise<string | null> {
  const picked = await pickFolder({ directory: true, multiple: false, title: "Choose a vault folder" });
  return typeof picked === "string" ? picked : null;
}

function join(parent: string, name: string): string {
  const sep = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return parent.endsWith(sep) ? parent + name : parent + sep + name;
}

/**
 * What Docs shows before there is a vault to show: which one (several registered), make
 * one (none), or why it cannot be read. Nothing here picks for the user.
 */
export function VaultGate({ status }: { status: Exclude<VaultStatus, { state: "attached" }> }) {
  const attach = useDocsStore((s) => s.attach);
  const create = useDocsStore((s) => s.create);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [createAt, setCreateAt] = useState(status.state === "none" ? status.suggestedPath : "");

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(explain("open that vault", e, "docs-vault"));
    } finally {
      setBusy(false);
    }
  };

  const chooseAnother = () =>
    run(async () => {
      const folder = await chooseFolder();
      if (folder) await attach(folder);
    });

  return (
    <div className="global-view docs-gate">
      {status.state === "choose" && (
        <>
          <h2>Which vault?</h2>
          <p className="docs-gate-lead">Obsidian has more than one vault on this computer. Docs opens one at a time.</p>
          <div className="docs-gate-list">
            {status.vaults.map((v) => (
              <button key={v.id} className="docs-gate-vault" disabled={busy} onClick={() => run(() => attach(v.path))}>
                <span className="docs-gate-vault-name">
                  {v.name}
                  {v.open && <span className="docs-gate-open">open in Obsidian</span>}
                </span>
                <span className="docs-gate-vault-path">{v.path}</span>
              </button>
            ))}
          </div>
          <button className="docs-btn" disabled={busy} onClick={chooseAnother}>
            Choose another folder…
          </button>
        </>
      )}

      {status.state === "none" && (
        <>
          <h2>Create your vault</h2>
          <p className="docs-gate-lead">Conduit keeps your notes as plain markdown files in a folder you own.</p>
          <div className="docs-gate-path">
            <code>{createAt}</code>
            <button
              className="docs-btn"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const parent = await chooseFolder();
                  if (parent) setCreateAt(join(parent, "Conduit Vault"));
                })
              }
            >
              Change…
            </button>
          </div>
          <div className="docs-gate-actions">
            <button className="docs-btn primary" disabled={busy || createAt === ""} onClick={() => run(() => create(createAt))}>
              Create vault
            </button>
            <button className="docs-btn" disabled={busy} onClick={chooseAnother}>
              Use a folder I already have…
            </button>
          </div>
          <p className="docs-gate-note">Obsidian can open this folder later with “Open folder as vault”.</p>
        </>
      )}

      {status.state === "unreadable" && (
        <>
          <h2>Conduit can’t read this folder</h2>
          <div className="docs-gate-path">
            <code>{status.path}</code>
          </div>
          <p className="docs-gate-lead">{status.reason}</p>
          <div className="docs-gate-actions">
            <button className="docs-btn primary" disabled={busy} onClick={() => run(() => useDocsStore.getState().load())}>
              Try again
            </button>
            <button className="docs-btn" disabled={busy} onClick={chooseAnother}>
              Choose another folder…
            </button>
            {desktopOs(navigator.userAgent) === "mac" && (
              <button className="docs-btn" disabled={busy} onClick={() => run(() => invoke("vault_open_privacy_settings"))}>
                Open Privacy settings
              </button>
            )}
          </div>
        </>
      )}

      {error && <p className="docs-gate-error">{error}</p>}
    </div>
  );
}
