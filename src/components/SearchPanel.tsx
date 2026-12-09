import { explain } from "../tell";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type * as Monaco from "monaco-editor";
import { useStore } from "../store";
import { joinPath } from "../paths";
import { confirmDialog } from "../confirmDialog";
import * as registry from "../monaco/registry";
import {
  EMPTY_QUERY,
  SEARCH_DEBOUNCE_MS,
  canReplaceAll,
  queryReady,
  replaceQuestion,
  replaceSummary,
  rowsOf,
  stepHit,
  summaryOf,
  targetsFor,
  type FileHits,
  type Replaced,
  type SearchHit,
  type SearchOutcome,
  type SearchQuery,
} from "../searchModel";

interface Kept {
  query: SearchQuery;
  replacement: string;
  showReplace: boolean;
  showFiles: boolean;
  outcome: SearchOutcome | null;
  folded: Set<string>;
}

/** What the tab held, per project, for this run. The right column draws one top tab at a
 *  time, so leaving Search unmounts it; coming back must not lose the query or the list. */
const kept = new Map<string, Kept>();
const fresh = (): Kept => ({
  query: EMPTY_QUERY,
  replacement: "",
  showReplace: false,
  showFiles: false,
  outcome: null,
  folded: new Set(),
});

let nextSearchId = 1;

/** The edited buffers under `dir`, by absolute path: searched as the window holds them. */
function dirtyBuffers(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const prefix = dir.endsWith("/") ? dir : `${dir}/`;
  for (const path of Object.keys(useStore.getState().dirty)) {
    if (!path.startsWith(prefix)) continue;
    const m = registry.model(path)?.model;
    if (m) out[path] = m.getValue();
  }
  return out;
}

interface Props {
  projectId: string;
  /** The folder searched; hit paths are relative to it. */
  dir: string;
}

/**
 * Search and replace across the project's files. The engine is Rust (`text_search.rs`);
 * the rules of this tab are `searchModel.ts`.
 *
 * An open file is replaced through its buffer, so undo works: one that was clean is then
 * saved, one that had unsaved edits is left for the person to save. A file that is not open
 * is written by Rust against the stat the search read, and skipped if it changed since.
 */
export function SearchPanel({ projectId, dir }: Props) {
  const openFile = useStore((s) => s.openFile);
  const pushToast = useStore((s) => s.pushToast);
  const focusNonce = useStore((s) => s.searchFocus);
  const start = kept.get(projectId) ?? fresh();
  const [query, setQuery] = useState<SearchQuery>(start.query);
  const [replacement, setReplacement] = useState(start.replacement);
  const [showReplace, setShowReplace] = useState(start.showReplace);
  const [showFiles, setShowFiles] = useState(start.showFiles);
  const [outcome, setOutcome] = useState<SearchOutcome | null>(start.outcome);
  const [folded, setFolded] = useState<Set<string>>(start.folded);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [sel, setSel] = useState(-1);
  const [working, setWorking] = useState(false);
  const [rerun, setRerun] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const liveId = useRef(0);

  useEffect(() => {
    kept.set(projectId, { query, replacement, showReplace, showFiles, outcome, folded });
  }, [projectId, query, replacement, showReplace, showFiles, outcome, folded]);

  // Find in Files (menu, shortcut) lands here: focus the field and select what is in it.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusNonce]);

  const rep = showReplace ? replacement : null;

  useEffect(() => {
    if (!queryReady(query)) {
      liveId.current = 0;
      setOutcome(null);
      setError(null);
      setBusy(false);
      return;
    }
    setBusy(true);
    const id = nextSearchId++;
    liveId.current = id;
    const t = setTimeout(() => {
      invoke<SearchOutcome>("text_search", {
        dir,
        query,
        replacement: rep,
        overrides: dirtyBuffers(dir),
        id,
      })
        .then((o) => {
          if (liveId.current !== id) return;
          setOutcome(o);
          setError(null);
          setSel(-1);
        })
        .catch((e) => {
          // "cancelled" is this tab's own newer search ending the older one.
          if (liveId.current !== id) return;
          setOutcome(null);
          setError(String(e));
        })
        .finally(() => {
          if (liveId.current === id) setBusy(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [dir, query, rep, rerun]);

  const rows = useMemo(() => rowsOf(outcome, folded), [outcome, folded]);

  const show = useCallback(
    (file: FileHits, hit: SearchHit, keepFocus: boolean) => {
      openFile(projectId, joinPath(dir, file.path), {
        preview: true,
        reveal: { line: hit.line, col: hit.col },
      });
      if (!keepFocus) return;
      // Opening a file hands the keyboard to its editor; stepping through results with
      // the arrow keys must keep it here.
      const back = () => inputRef.current?.focus();
      requestAnimationFrame(() => requestAnimationFrame(back));
      setTimeout(back, 140);
    },
    [openFile, projectId, dir],
  );

  const move = (delta: 1 | -1) => {
    const next = stepHit(rows, sel, delta);
    if (next < 0) return;
    setSel(next);
    const row = rows[next];
    if (row.kind === "hit" && outcome) {
      const f = outcome.files[row.file];
      show(f, f.hits[row.hit], true);
    }
  };

  useEffect(() => {
    listRef.current?.querySelector(`[data-row="${sel}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  /** Replace in `files` (all of each, or the single `only` match). */
  const replace = async (files: FileHits[], only?: { file: FileHits; hit: SearchHit }) => {
    if (rep === null || working) return;
    setWorking(true);
    setNote(null);
    const results: Replaced[] = [];
    const onDisk: FileHits[] = [];
    try {
      for (const f of files) {
        const abs = joinPath(dir, f.path);
        const entry = registry.model(abs);
        const model = entry?.model as unknown as Monaco.editor.ITextModel | undefined;
        if (!entry || !model) {
          onDisk.push(f);
          continue;
        }
        const blank: Replaced = { path: f.path, replaced: 0, skipped: null, mtimeMs: 0, size: 0 };
        if (entry.readOnly) {
          results.push({ ...blank, skipped: "read-only" });
          continue;
        }
        const wasDirty = registry.dirtyOf(abs);
        const [next, count] = await invoke<[string, number]>("text_replace_in_text", {
          text: model.getValue(),
          query,
          replacement: rep,
          only: only ? only.hit.start : null,
        });
        if (count === 0) {
          results.push({ ...blank, skipped: "no longer matches" });
          continue;
        }
        // One undo step, through the buffer: the edit is the person's own, so the tab
        // shows it and undo takes it back.
        model.pushStackElement();
        model.pushEditOperations([], [{ range: model.getFullModelRange(), text: next }], () => null);
        model.pushStackElement();
        useStore.getState().setDirty(abs, registry.dirtyOf(abs));
        if (!wasDirty) await useStore.getState().saveFile(abs);
        results.push({ ...blank, replaced: count });
      }
      if (onDisk.length > 0) {
        const targets = only ? targetsFor(onDisk, only) : targetsFor(onDisk);
        results.push(
          ...(await invoke<Replaced[]>("text_replace_in_files", {
            dir,
            query,
            replacement: rep,
            targets,
          })),
        );
      }
      const said = replaceSummary(results);
      setNote(said);
      if (results.some((r) => r.skipped)) pushToast(said, "error");
    } catch (e) {
      setNote(`Replace failed: ${String(e)}`);
      pushToast(explain("replace in those files", e, "replace"), "error");
    } finally {
      setWorking(false);
      setRerun((n) => n + 1);
    }
  };

  const replaceMany = async (files: FileHits[]) => {
    if (rep === null) return;
    if (await confirmDialog(replaceQuestion(files, rep))) await replace(files);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const row = rows[sel < 0 ? stepHit(rows, -1, 1) : sel];
      if (row?.kind === "hit" && outcome) {
        const f = outcome.files[row.file];
        show(f, f.hits[row.hit], false);
      }
    }
  };

  const toggle = (key: "matchCase" | "wholeWord" | "regex") =>
    setQuery((q) => ({ ...q, [key]: !q[key] }));
  const option = (key: "matchCase" | "wholeWord" | "regex", glyph: string, title: string) => (
    <button
      className={`srch-opt ${query[key] ? "on" : ""}`}
      title={title}
      aria-pressed={query[key]}
      onClick={() => toggle(key)}
    >
      {glyph}
    </button>
  );
  const fold = (path: string) =>
    setFolded((cur) => {
      const next = new Set(cur);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  const ready = queryReady(query);
  return (
    <div className="srch">
      <div className="srch-form">
        <div className="srch-line">
          <button
            className="srch-twist"
            title={showReplace ? "Hide replace" : "Show replace"}
            aria-expanded={showReplace}
            onClick={() => setShowReplace((v) => !v)}
          >
            {showReplace ? "▾" : "▸"}
          </button>
          <input
            ref={inputRef}
            className="srch-input"
            placeholder="Search"
            value={query.text}
            onChange={(e) => setQuery((q) => ({ ...q, text: e.target.value }))}
            onKeyDown={onKeyDown}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
          {option("matchCase", "Aa", "Match case")}
          {option("wholeWord", "ab", "Match whole word")}
          {option("regex", ".*", "Use a regular expression")}
        </div>
        {showReplace && (
          <div className="srch-line">
            <span className="srch-twist" />
            <input
              className="srch-input"
              placeholder={query.regex ? "Replace ($1 for a group)" : "Replace"}
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
            <button
              className="srch-act"
              disabled={!canReplaceAll(outcome, rep) || working}
              title={
                outcome?.truncated
                  ? "Not every match is listed. Narrow the search first."
                  : "Replace every match in every listed file"
              }
              onClick={() => outcome && void replaceMany(outcome.files)}
            >
              Replace All
            </button>
          </div>
        )}
        <button className="srch-more" onClick={() => setShowFiles((v) => !v)}>
          {showFiles ? "▾" : "▸"} files to include or leave out
        </button>
        {showFiles && (
          <>
            <input
              className="srch-input srch-glob"
              placeholder="Include: *.ts, src/**"
              value={query.include}
              onChange={(e) => setQuery((q) => ({ ...q, include: e.target.value }))}
              spellCheck={false}
            />
            <input
              className="srch-input srch-glob"
              placeholder="Leave out: *.min.js, dist"
              value={query.exclude}
              onChange={(e) => setQuery((q) => ({ ...q, exclude: e.target.value }))}
              spellCheck={false}
            />
          </>
        )}
        <div className={`srch-status ${error ? "error" : ""}`} role="status">
          {error
            ? error
            : !ready
              ? query.text
                ? "Type at least 2 characters."
                : ""
              : busy && !outcome
                ? "Searching…"
                : outcome
                  ? summaryOf(outcome)
                  : ""}
          {note && !error ? <span className="srch-note"> {note}</span> : null}
        </div>
      </div>
      <div className="srch-list" ref={listRef}>
        {rows.map((row, i) => {
          const f = outcome!.files[row.file];
          if (row.kind === "file") {
            return (
              <div key={`f:${f.path}`} className="srch-file" onClick={() => fold(f.path)}>
                <span className="srch-fold">{folded.has(f.path) ? "▸" : "▾"}</span>
                <span className="srch-path" title={f.path}>
                  {f.path}
                </span>
                {f.buffer && <span className="srch-tag" title="Searched as edited, not yet saved">unsaved</span>}
                <span className="srch-count">{f.total}</span>
                {rep !== null && (
                  <button
                    className="srch-row-act"
                    title="Replace every match in this file"
                    disabled={working}
                    onClick={(e) => {
                      e.stopPropagation();
                      void (f.total > 1 ? replaceMany([f]) : replace([f]));
                    }}
                  >
                    Replace
                  </button>
                )}
              </div>
            );
          }
          const h = f.hits[row.hit];
          return (
            <div
              key={`h:${f.path}:${h.start}`}
              data-row={i}
              className={`srch-hit ${i === sel ? "selected" : ""}`}
              onClick={() => {
                setSel(i);
                show(f, h, false);
              }}
            >
              <span className="srch-ln">{h.line}</span>
              <span className="srch-text">
                {h.before}
                <span className={h.replaced !== null ? "srch-old" : "srch-mark"}>{h.matched}</span>
                {h.replaced !== null && <span className="srch-new">{h.replaced}</span>}
                {h.after}
              </span>
              {rep !== null && (
                <button
                  className="srch-row-act"
                  title="Replace this match"
                  disabled={working}
                  onClick={(e) => {
                    e.stopPropagation();
                    void replace([f], { file: f, hit: h });
                  }}
                >
                  Replace
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
