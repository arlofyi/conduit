import { useMemo, useState } from "react";
import { GraphView } from "./graph/GraphView";
import { useDocsStore } from "./docsStore";
import { backlinks, displayName, folderOf } from "./vaultTree";

const LOCAL_GRAPH_KEY = "conduit.docs.sideGraph";

/** Beside the note: its own graph, where it is linked from, and its headings. */
export function NoteSide({ path }: { path: string }) {
  const index = useDocsStore((s) => s.index);
  const open = useDocsStore((s) => s.open);

  const linkers = useMemo(() => {
    const by = new Map<string, number>();
    if (index) for (const l of backlinks(index, path)) by.set(l.from, (by.get(l.from) ?? 0) + 1);
    return Array.from(by.entries());
  }, [index, path]);
  const headings = useMemo(() => index?.notes.find((n) => n.path === path)?.headings ?? [], [index, path]);

  const [graphOpen, setGraphOpen] = useState(() => {
    try {
      return localStorage.getItem(LOCAL_GRAPH_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const toggleGraph = () => {
    const next = !graphOpen;
    setGraphOpen(next);
    try {
      localStorage.setItem(LOCAL_GRAPH_KEY, next ? "1" : "0");
    } catch {
      // Not remembered, then.
    }
  };

  return (
    <aside className="docs-noteside">
      <section>
        <h3>
          <button className="docs-noteside-fold" onClick={toggleGraph} aria-expanded={graphOpen}>
            <span className={`docs-graph-chev${graphOpen ? " open" : ""}`}>›</span> Graph
          </button>
        </h3>
        {/* Mounted only while open: a closed graph runs no layout. */}
        {graphOpen && <GraphView key={path} note={path} visible compact />}
      </section>
      <section>
        <h3>
          Backlinks <span className="docs-noteside-count">{linkers.length}</span>
        </h3>
        {linkers.length === 0 && <p className="docs-noteside-empty">No note links here yet.</p>}
        {linkers.map(([from, n]) => (
          <button key={from} className="docs-noteside-row" onClick={() => open(from)} title={from}>
            <span className="docs-noteside-name">{displayName(from)}</span>
            {folderOf(from) !== "" && <span className="docs-noteside-dim">{folderOf(from)}</span>}
            {n > 1 && <span className="docs-noteside-count">{n}</span>}
          </button>
        ))}
      </section>
      <section>
        <h3>Outline</h3>
        {headings.length === 0 && <p className="docs-noteside-empty">No headings.</p>}
        {headings.map((h) => (
          <button
            key={`${h.line}:${h.text}`}
            className="docs-noteside-row"
            style={{ paddingLeft: 8 + (h.level - 1) * 12 }}
            onClick={() => open(path, h.text)}
          >
            <span className="docs-noteside-name">{h.text || "(empty heading)"}</span>
          </button>
        ))}
      </section>
    </aside>
  );
}
