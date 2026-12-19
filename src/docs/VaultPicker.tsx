import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { explain } from "../tell";
import { useDocsStore } from "./docsStore";

interface VaultChoice {
  key: string;
  label: string;
  path: string;
}

/**
 * The vault's name, and a menu of the memory folders Docs can show instead (memory spec
 * 6.9: pages not written into a vault are shown as a separate root). Choosing one changes
 * only what Docs shows; the saved vault and the agents' tools stay as they are.
 */
export function VaultPicker({ vaultName }: { vaultName: string }) {
  const [choices, setChoices] = useState<VaultChoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = (scope: string | null) => {
    setChoices(null);
    invoke("vault_show_scope", { scope })
      .then(() => useDocsStore.getState().load())
      .catch((e) => setError(explain("open that folder", e, "docs-show-scope")));
  };

  return (
    <span className="docs-vault-picker">
      <button
        className="docs-vault-name"
        title={`${vaultName}. Choose a memory folder to show`}
        aria-haspopup="menu"
        aria-expanded={choices !== null}
        onClick={() => {
          if (choices) return setChoices(null);
          invoke<VaultChoice[]>("memory_vaults")
            .then(setChoices)
            .catch(() => setChoices([]));
        }}
      >
        {vaultName} ▾
      </button>
      {choices && (
        <div className="docs-vault-menu" role="menu">
          <button role="menuitem" onClick={() => show(null)}>
            Your vault
          </button>
          {choices.map((c) => (
            <button role="menuitem" key={c.key} title={c.path} onClick={() => show(c.key)}>
              {c.label}
            </button>
          ))}
        </div>
      )}
      {error && <span className="docs-change-note">{error}</span>}
    </span>
  );
}
