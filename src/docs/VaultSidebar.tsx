import { explain } from "../tell";
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useDocsStore, type LeftTab } from "./docsStore";
import type { SearchHit } from "./types";
import { buildTagTree, displayName, folderOf, notesWithTag, type TagNode } from "./vaultTree";
import { VaultTree } from "./VaultFiles";
import { GRAPH_TAB } from "./tabs";
import { needsLookCount } from "./changes";
import { VaultPicker } from "./VaultPicker";
import { ClockIcon } from "../components/Icons";

const SEARCH_DEBOUNCE_MS = 200;
const TABS: { id: LeftTab; label: string }[] = [
  { id: "files", label: "Files" },
  { id: "search", label: "Search" },
  { id: "tags", label: "Tags" },
];

/** The left column of Docs: the file tree, full-text search, and tags. */
export function VaultSidebar({ vaultName }: { vaultName: string }) {
  const leftTab = useDocsStore((s) => s.leftTab);
  const setLeftTab = useDocsStore((s) => s.setLeftTab);
  const indexing = useDocsStore((s) => s.indexing);
  const count = useDocsStore((s) => s.index?.notes.length ?? null);
  const unseen = useDocsStore((s) => needsLookCount(s.changes, s.changesSeen, s.proposals));
  const whatChanged = useDocsStore((s) => s.whatChanged);

  return (
    <aside className="docs-side">
      <div className="docs-side-head">
        <VaultPicker vaultName={vaultName} />
        <span className="docs-vault-count">{indexing ? "reading…" : count === null ? "" : `${count} ${count === 1 ? "note" : "notes"}`}</span>
        <button
          className="docs-graph-open"
          onClick={() => useDocsStore.getState().open(GRAPH_TAB, null, { newTab: true })}
          aria-label="Open the graph"
          title="Open the graph"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M4 11.5 7.5 5M8.6 5l3.2 5.6M5.2 12.4h5.4" stroke="currentColor" strokeWidth="1.2" fill="none" />
            <circle cx="8" cy="3.6" r="1.9" fill="currentColor" />
            <circle cx="3.4" cy="12.4" r="1.9" fill="currentColor" />
            <circle cx="12.6" cy="12.4" r="1.9" fill="currentColor" />
          </svg>
        </button>
      </div>
      <button
        className={`docs-changes-entry${whatChanged ? " on" : ""}`}
        aria-pressed={whatChanged}
        onClick={() => useDocsStore.getState().setWhatChanged(!whatChanged)}
      >
        <ClockIcon size={14} />
        <span>What changed</span>
        {unseen > 0 && <span className="docs-changes-count">{unseen}</span>}
      </button>
      <div className="docs-side-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={leftTab === t.id}
            className={leftTab === t.id ? "on" : ""}
            onClick={() => setLeftTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="docs-side-body">
        {leftTab === "files" && <VaultTree />}
        {leftTab === "search" && <SearchTab />}
        {leftTab === "tags" && <TagsTab />}
      </div>
    </aside>
  );
}

function SearchTab() {
  const query = useDocsStore((s) => s.searchQuery);
  const search = useDocsStore((s) => s.search);
  const open = useDocsStore((s) => s.open);
  const index = useDocsStore((s) => s.index);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // `#tag` alone is a question about tags, and the index answers it: the same notes the
  // Tags pane counted, frontmatter tags included.
  const tagQuery = /^#\S+$/.test(query.trim()) ? query.trim() : null;
  const tagged = useMemo(
    () =>
      tagQuery === null || !index
        ? null
        : notesWithTag(index.notes, tagQuery).map((path): SearchHit => ({ path, nameMatch: false, lines: [] })),
    [tagQuery, index],
  );

  useEffect(() => {
    if (query.trim() === "" || tagQuery !== null) {
      setHits(null);
      setError(null);
      return;
    }
    let stale = false;
    const timer = setTimeout(() => {
      invoke<SearchHit[]>("vault_search", { query })
        .then((h) => {
          if (!stale) {
            setHits(h);
            setError(null);
          }
        })
        .catch((e) => !stale && setError(explain("search your vault", e, "docs-search")));
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // NOT keyed on the index: a full-text search reads every note, and re-running it on
    // each vault change would do that every time any file is saved.
  }, [query, tagQuery]);

  const shown = tagged ?? hits;

  return (
    <div className="docs-search">
      <input
        className="docs-search-input"
        placeholder="Search every note"
        value={query}
        autoFocus
        spellCheck={false}
        onChange={(e) => search(e.target.value)}
      />
      {error && <p className="docs-empty">{error}</p>}
      {shown !== null && shown.length === 0 && <p className="docs-empty">No notes match.</p>}
      {shown?.map((h) => (
        <div key={h.path} className="docs-hit">
          <button className="docs-hit-name" onClick={() => open(h.path)} title={h.path}>
            {displayName(h.path)}
            {folderOf(h.path) !== "" && <span className="docs-hit-folder">{folderOf(h.path)}</span>}
          </button>
          {h.lines.map((l) => (
            <button key={l.line} className="docs-hit-line" onClick={() => open(h.path, null, { line: l.line })}>
              {l.text}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function TagsTab() {
  const notes = useDocsStore((s) => s.index?.notes);
  const search = useDocsStore((s) => s.search);
  const tree = useMemo(() => buildTagTree(notes ?? []), [notes]);
  const row = (t: TagNode, depth: number) => (
    <div key={t.tag}>
      <button className="docs-tag-row" style={{ paddingLeft: 10 + depth * 14 }} onClick={() => search(`#${t.tag}`)}>
        <span className="docs-tag-label">#{t.label}</span>
        <span className="docs-tag-count">{t.count}</span>
      </button>
      {t.children.map((c) => row(c, depth + 1))}
    </div>
  );
  if (tree.length === 0) return <p className="docs-empty">No tags yet. Write #tag in a note.</p>;
  return <div className="docs-tags">{tree.map((t) => row(t, 0))}</div>;
}
