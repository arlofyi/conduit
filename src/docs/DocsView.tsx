import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useDocsStore } from "./docsStore";
import { NotePane } from "./NotePane";
import { QuickSwitcher } from "./QuickSwitcher";
import type { VaultDiff } from "./types";
import { VaultGate } from "./VaultGate";
import { VaultSidebar } from "./VaultSidebar";
import { WhatChanged } from "./WhatChanged";
import { docsScreen } from "./docsScreen";
import { VaultPicker } from "./VaultPicker";
import "./docs.css";

/**
 * Docs: the user's Obsidian vault. The same folder of markdown files Obsidian reads,
 * shown as a tree with a reader. Conduit never writes inside `.obsidian/`.
 *
 * It covers the workspace as a root chat does (see App.tsx): a sibling of the terminals,
 * never a wrapper around them. It is mounted only while it shows, and tells Rust so, which
 * is what moves the vault poll between 2 s and 30 s.
 */
export function DocsView() {
  const status = useDocsStore((s) => s.status);
  const error = useDocsStore((s) => s.error);
  const [switcher, setSwitcher] = useState(false);
  const whatChanged = useDocsStore((s) => s.whatChanged);

  useEffect(() => {
    const docs = useDocsStore.getState();
    void docs.load();
    void invoke("vault_set_visible", { visible: true });
    // Register before anything else can change the vault, so no change is missed.
    const unlisten = listen<VaultDiff>("vault-changed", (e) => {
      void useDocsStore.getState().refreshIndex(e.payload);
    });
    // The vault went away (unplugged, permission taken) or came back: ask again what to show.
    const unlistenStatus = listen("vault-status", () => {
      void useDocsStore.getState().load();
    });
    // The "What changed" count follows every agent write. (The toast for one is App.tsx's.)
    void docs.loadChanges();
    const unlistenWrote = listen("docs-agent-wrote", () => {
      void useDocsStore.getState().loadChanges();
    });
    // An agent changing a note is told by App.tsx (`docs-agent-wrote`), which is mounted on
    // every page: an agent mostly writes while the person is somewhere else. Not here too,
    // or it would be said twice. The open note follows through `vault-changed`.
    const onFocus = () => void invoke("vault_refresh");
    window.addEventListener("focus", onFocus);
    return () => {
      // Leaving Docs unmounts the editors, which save on the way out; this is the belt.
      void useDocsStore.getState().flushAll();
      void invoke("vault_set_visible", { visible: false });
      window.removeEventListener("focus", onFocus);
      void unlisten.then((off) => off());
      void unlistenStatus.then((off) => off());
      void unlistenWrote.then((off) => off());
    };
  }, []);

  const attached = status?.state === "attached";
  useEffect(() => {
    if (!attached) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        e.stopPropagation();
        setSwitcher(true);
      }
    };
    // Capture: the Docs view owns ⌘O while it shows, wherever focus sits inside it.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [attached]);

  const screen = docsScreen(status?.state ?? null, whatChanged);
  // What changed stands on its own when there is no vault to show beside it.
  if (screen === "changes" && status?.state !== "attached") {
    return (
      <div className="docs-view">
        <WhatChanged />
      </div>
    );
  }
  if (status === null) {
    return (
      <div className="global-view docs-gate">
        <p className="docs-gate-lead">{error ?? "Looking for your vault…"}</p>
      </div>
    );
  }
  if (status.state !== "attached") {
    return (
      <div className="docs-gate-with-memory">
        <VaultGate status={status} />
        <div className="docs-gate-memory">
          <button className="docs-btn" onClick={() => useDocsStore.getState().setWhatChanged(true)}>
            What changed in memory
          </button>
          <VaultPicker vaultName="Open a memory folder" />
        </div>
      </div>
    );
  }

  return (
    <div className="docs-view">
      <VaultSidebar vaultName={status.name} />
      {/* The notes stay mounted under "What changed": one editor per tab, never remounted. */}
      <div className={whatChanged ? "docs-notes-hidden" : "docs-notes"}>
        <NotePane />
      </div>
      {whatChanged && <WhatChanged />}
      {switcher && <QuickSwitcher onClose={() => setSwitcher(false)} />}
    </div>
  );
}
