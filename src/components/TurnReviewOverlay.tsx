// "Review last turn": every file this Claude session changed since your last prompt,
// as a read-only diff. The IDE diff review only exists in manual-approve mode; under
// auto-accept claude issues no openDiff and edits land unseen -- this is the look back
// for that case (and works in any mode). Built by `turn_review.rs` from the transcript,
// so it needs no git and costs nothing while the agent works.
//
// Same overlay contract as DiffReviewOverlay: an absolutely positioned sibling inside
// `.term-host` that covers the terminal and never unmounts it. Read-only on purpose:
// it never writes a file. "Open in editor" hands the file to the normal editor, where
// any change is the user's own, explicit save.
import { explain } from "../tell";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type * as Monaco from "monaco-editor";
import { monaco, languageFor } from "../monaco/setup";
import { useStore, baseName, findSession } from "../store";

type TurnFile = {
  path: string;
  status: "created" | "modified" | "deleted";
  edits: number;
  original: string | null;
  originalKnown: boolean;
  current: string | null;
};
type TurnReview = { prompt: string | null; files: TurnFile[] };

const EDITOR_BASE_FONT = 13;

export function TurnReviewOverlay({ sessionId }: { sessionId: string }) {
  const setTurnReview = useStore((s) => s.setTurnReview);
  const openFile = useStore((s) => s.openFile);
  const fontZoom = useStore((s) => s.fontZoom);
  const [review, setReview] = useState<TurnReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [nonce, setNonce] = useState(0);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneDiffEditor | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    invoke<TurnReview>("turn_changes", { sessionId })
      .then((r) => {
        if (!alive) return;
        setReview(r);
        setSelected((i) => Math.min(i, Math.max(0, r.files.length - 1)));
      })
      .catch((e) => alive && setError(explain("read the last turn", e, "turn-review")));
    return () => {
      alive = false;
    };
  }, [sessionId, nonce]);

  // Focus the overlay so Esc closes it rather than reaching the terminal.
  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const file = review?.files[selected] ?? null;
  const showDiff = !!file && file.originalKnown && file.current !== null;

  // One diff editor for the overlay's life; the models swap per selected file.
  useEffect(() => {
    if (!showDiff || !hostRef.current || !file) return;
    const size = EDITOR_BASE_FONT + useStore.getState().fontZoom;
    const language = languageFor(file.path);
    const o = monaco.editor.createModel(file.original ?? "", language);
    const m = monaco.editor.createModel(file.current ?? "", language);
    let ed = editorRef.current;
    // A refresh can unmount and remount the host; an editor on the old node is dead.
    if (ed && !hostRef.current.contains(ed.getContainerDomNode())) {
      ed.dispose();
      ed = null;
      editorRef.current = null;
    }
    if (!ed) {
      ed = monaco.editor.createDiffEditor(hostRef.current, {
        automaticLayout: true,
        fontFamily: '"SF Mono", SFMono-Regular, Menlo, monospace',
        fontSize: size,
        lineHeight: Math.round(size * 1.5),
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        readOnly: true,
        originalEditable: false,
        renderMarginRevertIcon: false,
      });
      editorRef.current = ed;
    }
    ed.setModel({ original: o, modified: m });
    let jumped = false;
    const sub = ed.onDidUpdateDiff(() => {
      if (jumped) return;
      jumped = true;
      ed?.goToDiff("next");
    });
    return () => {
      sub.dispose();
      editorRef.current?.setModel(null);
      o.dispose();
      m.dispose();
    };
  }, [showDiff, file]);

  useEffect(
    () => () => {
      editorRef.current?.dispose();
      editorRef.current = null;
    },
    [],
  );

  useEffect(() => {
    const size = EDITOR_BASE_FONT + fontZoom;
    editorRef.current?.updateOptions({ fontSize: size, lineHeight: Math.round(size * 1.5) });
  }, [fontZoom]);

  const projectId = useStore((s) => findSession(s.projects, sessionId)?.project.id ?? null);
  const prompt = useMemo(() => {
    const p = review?.prompt?.trim() ?? "";
    const line = p.split("\n")[0];
    return line.length > 90 ? `${line.slice(0, 90)}…` : line;
  }, [review]);

  const close = () => setTurnReview(null);

  return (
    <div
      ref={rootRef}
      className="diff-review-overlay turn-review"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className="diff-review-header">
        <span className="diff-review-title">
          Last turn{review ? ` — ${review.files.length} file${review.files.length === 1 ? "" : "s"}` : ""}
        </span>
        <span className="diff-review-tab" title={review?.prompt ?? ""}>
          {prompt ? `“${prompt}”` : ""}
        </span>
        <div className="diff-review-actions">
          {file && projectId && file.status !== "deleted" && (
            <button onClick={() => openFile(projectId, file.path)}>Open in editor</button>
          )}
          <button onClick={() => setNonce((n) => n + 1)}>Refresh</button>
          <button className="primary" title="Close (Esc)" onClick={close}>
            Close
          </button>
        </div>
      </div>
      <div className="turn-review-body">
        {error && <div className="turn-review-empty">Couldn't read this session's turn: {error}</div>}
        {!error && review === null && <div className="turn-review-empty">Reading the transcript…</div>}
        {!error && review && review.files.length === 0 && (
          <div className="turn-review-empty">
            Claude hasn't changed any files since your last prompt.
          </div>
        )}
        {!error && review && review.files.length > 0 && (
          <>
            <ul className="turn-review-files">
              {review.files.map((f, i) => (
                <li key={f.path}>
                  <button
                    className={i === selected ? "active" : ""}
                    title={f.path}
                    onClick={() => setSelected(i)}
                  >
                    <span className={`turn-review-status ${f.status}`}>
                      {f.status === "created" ? "A" : f.status === "deleted" ? "D" : "M"}
                    </span>
                    <span className="turn-review-name">{baseName(f.path)}</span>
                    {f.edits > 1 && <span className="turn-review-edits">{f.edits} edits</span>}
                  </button>
                </li>
              ))}
            </ul>
            <div className="turn-review-diff">
              {file && !showDiff && (
                <div className="turn-review-empty">
                  {file.current === null
                    ? "This file is gone (or too large to show) now."
                    : "This file changed again after Claude edited it, so the turn's starting point can't be rebuilt. Open it in the editor to see it as it is."}
                </div>
              )}
              <div
                ref={hostRef}
                className="diff-review-editor"
                style={{ display: showDiff ? undefined : "none" }}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
