import { openSidecar } from "./sidecarOpen";
import { sidecarPath } from "./sidecar";
import { explain, tellError } from "../tell";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { desktopOs, revealLabel } from "../platform";
import { useStore } from "../store";
import { useDocsStore } from "./docsStore";
import { NoteEditor } from "./NoteEditor";
import { NoteSide } from "./NoteSide";
import { GraphView } from "./graph/GraphView";
import { activeTab, graphOf, localGraphTab, pathOf, type Mode } from "./tabs";
import { displayName, folderOf } from "./vaultTree";

const MODES: { id: Mode; label: string }[] = [
  { id: "live", label: "Live Preview" },
  { id: "source", label: "Source" },
  { id: "reading", label: "Reading" },
];

/** What a tab is called: a note's name, or which graph it is. */
function tabName(path: string): string {
  const graph = graphOf(path);
  if (!graph) return displayName(path);
  return graph.note === null ? "Graph" : `Graph of ${displayName(graph.note)}`;
}

function fail(e: unknown): void {
  tellError(explain("finish that in your vault", e, "docs"));
}

/** The notes that are open: a tab strip, the active note's header, and every tab's editor. */
export function NotePane() {
  const tabs = useDocsStore((s) => s.tabs);
  const sideOpen = useDocsStore((s) => s.sideOpen);
  const focusTab = useDocsStore((s) => s.focusTab);
  const closeTab = useDocsStore((s) => s.closeTab);
  const back = useDocsStore((s) => s.back);
  const forward = useDocsStore((s) => s.forward);
  const setMode = useDocsStore((s) => s.setMode);
  const toggleSide = useDocsStore((s) => s.toggleSide);
  const [menu, setMenu] = useState<"mode" | "more" | null>(null);
  const tab = activeTab(tabs);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      const t = activeTab(useDocsStore.getState().tabs);
      if (!t) return;
      const key = e.key.toLowerCase();
      // A graph, or any file that is not a note, has no reading mode.
      if (key === "e" && (graphOf(pathOf(t)) || !/\.md$/i.test(pathOf(t)))) return;
      if (key === "e") {
        e.preventDefault();
        e.stopPropagation();
        setMode(t.id, t.mode === "reading" ? "live" : "reading");
      } else if (key === "w") {
        e.preventDefault();
        e.stopPropagation();
        closeTab(t.id);
      }
    };
    // Capture: while Docs shows, ⌘E and ⌘W belong to the note, wherever focus sits.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [setMode, closeTab]);

  if (!tab) {
    return (
      <section className="docs-reader docs-reader-empty">
        <p>Pick a note on the left, or press {navigator.userAgent.includes("Mac") ? "⌘O" : "Ctrl+O"} to open one by name.</p>
      </section>
    );
  }

  const path = pathOf(tab);
  const graph = graphOf(path);
  const folder = graph ? "" : folderOf(path);
  const isNote = !graph && /\.md$/i.test(path);
  const revealText = revealLabel(desktopOs(navigator.userAgent));
  const absolute = () => invoke<string>("vault_absolute_path", { path });

  return (
    <section className="docs-reader">
      <div className="docs-tabs" role="tablist">
        {tabs.tabs.map((t) => (
          <div
            key={t.id}
            role="tab"
            aria-selected={t.id === tabs.active}
            className={`docs-tab${t.id === tabs.active ? " on" : ""}`}
            title={pathOf(t)}
            onClick={() => focusTab(t.id)}
            onAuxClick={(e) => e.button === 1 && closeTab(t.id)}
          >
            <span className="docs-tab-name">{tabName(pathOf(t))}</span>
            <button
              className="docs-tab-close"
              aria-label={`Close ${tabName(pathOf(t))}`}
              onClick={(e) => {
                e.stopPropagation();
                closeTab(t.id);
              }}
            >
              ×
            </button>
          </div>
        ))}
      </div>

      <header className="docs-reader-head">
        <button className="docs-nav" disabled={tab.at <= 0} onClick={back} aria-label="Back">
          ‹
        </button>
        <button className="docs-nav" disabled={tab.at >= tab.history.length - 1} onClick={forward} aria-label="Forward">
          ›
        </button>
        <div className="docs-crumbs" title={path}>
          {folder !== "" && <span className="docs-crumb-folder">{folder.split("/").join(" / ")} / </span>}
          <span className="docs-crumb-name">{tabName(path)}</span>
        </div>
        {isNote && (
          <div className="docs-reader-menu">
            <button className="docs-mode" onClick={() => setMenu(menu === "mode" ? null : "mode")} aria-expanded={menu === "mode"}>
              {MODES.find((m) => m.id === tab.mode)?.label} ▾
            </button>
            {menu === "mode" && (
              <div className="docs-menu docs-menu-anchored" onMouseLeave={() => setMenu(null)}>
                {MODES.map((m) => (
                  <button key={m.id} onClick={() => (setMenu(null), setMode(tab.id, m.id))}>
                    {m.id === tab.mode ? "✓ " : "  "}
                    {m.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {isNote && (
          <button className="docs-nav" onClick={toggleSide} aria-label="Links and outline" aria-pressed={sideOpen} title="Links and outline">
            ☰
          </button>
        )}
        {!graph && (
        <div className="docs-reader-menu">
          <button className="docs-nav" onClick={() => setMenu(menu === "more" ? null : "more")} aria-label="More" aria-expanded={menu === "more"}>
            ⋯
          </button>
          {menu === "more" && (
            <div className="docs-menu docs-menu-anchored" onMouseLeave={() => setMenu(null)}>
              {isNote && (
                <button onClick={() => (setMenu(null), useDocsStore.getState().open(localGraphTab(path), null, { newTab: true }))}>
                  Open local graph
                </button>
              )}
              {!isNote && sidecarPath(path) && !/^_conduit\//i.test(path) && (
                <button onClick={() => (setMenu(null), void openSidecar(path))}>Notes on this file</button>
              )}
              <button onClick={() => (setMenu(null), invoke("vault_open_in_obsidian", { path }).catch(fail))}>Open in Obsidian</button>
              <button
                onClick={() => (
                  setMenu(null),
                  void absolute()
                    .then((abs) => invoke("reveal_path", { path: abs }))
                    .catch(fail)
                )}
              >
                {revealText}
              </button>
              <button
                onClick={() => (
                  setMenu(null),
                  void absolute()
                    .then((abs) => invoke("clipboard_write_text", { text: abs }))
                    .then(() => useStore.getState().pushToast("Path copied."))
                    .catch(fail)
                )}
              >
                Copy path
              </button>
            </div>
          )}
        </div>
        )}
      </header>

      <div className="docs-reader-body">
        <div className="docs-editors">
          {/* Every tab's editor stays mounted (hidden by CSS), so undo and scroll survive a switch. */}
          {tabs.tabs.map((t) => {
            const g = graphOf(pathOf(t));
            // Keyed by what it shows as well: a tab that goes from a note to a graph (Back
            // and Forward) swaps one for the other.
            return g ? (
              <GraphView key={`${t.id}:${pathOf(t)}`} note={g.note} visible={t.id === tabs.active} />
            ) : (
              <NoteEditor key={t.id} tabId={t.id} path={pathOf(t)} mode={t.mode} visible={t.id === tabs.active} />
            );
          })}
        </div>
        {sideOpen && isNote && <NoteSide path={path} />}
      </div>
    </section>
  );
}
