import { useEffect, useMemo, useRef, useState } from "react";
import { useDocsStore } from "./docsStore";
import { rankNotes } from "./quickSwitch";
import { folderOf } from "./vaultTree";

/** Jump to a note by name (⌘O while Docs is showing). */
export function QuickSwitcher({ onClose }: { onClose(): void }) {
  const notes = useDocsStore((s) => s.index?.notes);
  const recent = useDocsStore((s) => s.recent);
  const open = useDocsStore((s) => s.open);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const hits = useMemo(() => rankNotes(notes ?? [], query, recent), [notes, query, recent]);

  useEffect(() => setAt(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const pick = (i: number) => {
    const hit = hits[i];
    if (hit) open(hit.path);
    onClose();
  };

  return (
    <div className="dialog-overlay palette-overlay" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-label="Open a note" onMouseDown={(e) => e.stopPropagation()}>
        <input
          className="palette-input"
          placeholder="Open a note…"
          value={query}
          autoFocus
          spellCheck={false}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") {
              e.preventDefault();
              setAt((v) => Math.min(v + 1, hits.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setAt((v) => Math.max(v - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              pick(at);
            }
          }}
        />
        <div className="palette-list" ref={listRef}>
          {hits.length === 0 && <div className="palette-row">No note by that name.</div>}
          {hits.map((h, i) => (
            <div
              key={h.path}
              className={`palette-row${i === at ? " selected" : ""}`}
              onMouseEnter={() => setAt(i)}
              onClick={() => pick(i)}
            >
              <span className="palette-file">{h.label}</span>
              <span className="palette-cmd-meta">
                {h.via === "alias" ? `alias of ${h.path}` : folderOf(h.path)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
