import { useMemo } from "react";
import { useDocsStore } from "./docsStore";
import { backlinks, displayName, folderOf } from "./vaultTree";

/** Beside the note: where it is linked from, and its headings. */
export function NoteSide({ path }: { path: string }) {
  const index = useDocsStore((s) => s.index);
  const open = useDocsStore((s) => s.open);

  const linkers = useMemo(() => {
    const by = new Map<string, number>();
    if (index) for (const l of backlinks(index, path)) by.set(l.from, (by.get(l.from) ?? 0) + 1);
    return Array.from(by.entries());
  }, [index, path]);
  const headings = useMemo(() => index?.notes.find((n) => n.path === path)?.headings ?? [], [index, path]);

  return (
    <aside className="docs-noteside">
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
