// The IDE openDiff review pane (2026-09-23 spec). Covers the session's terminal the
// way SessionChat does — an absolutely positioned sibling inside `.term-host` — so
// the xterm underneath stays mounted and attached while the review is open. The overlay
// unmounts with its page; edits made in the review are kept per diff (`diffDrafts`) and
// come back when it mounts again.
//
// The MODIFIED side is editable on purpose: the protocol's accept reply carries the
// final contents back to claude (`[FILE_SAVED, <contents>]`), which is how edits made
// during review reach the file. Conduit itself NEVER writes the file — claude does,
// from the returned text. That is also what makes a PARTIAL accept work: the margin's
// per-change revert arrow (Monaco's `renderMarginRevertIcon`) puts a hunk back to the
// original in the modified side, and Keep sends whatever is left.
//
// Three ways out, and only two are verdicts:
//   Keep    -> [FILE_SAVED, contents]. If every change was reverted, claude computes
//              zero edits and treats it as a REJECT (measured in the 2.1.312 binary) --
//              the button says so rather than claiming to keep anything.
//   Reject  -> [DIFF_REJECTED].
//   Answer in terminal -> NO reply. claude's own permission prompt runs alongside this
//              review; answering it there makes claude close_tab, which drops the entry.
//              It must never be TAB_CLOSED: claude reads that as "closed with the
//              proposed contents" and ACCEPTS the edit.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type * as Monaco from "monaco-editor";
import { monaco, languageFor } from "../monaco/setup";
import { useStore, baseName, type FileContent } from "../store";
import { diffKey, diffQueueInfo, type PendingDiff } from "../ideBridge";
import { diffDrafts } from "../drafts";

const EDITOR_BASE_FONT = 13;
const LAYOUT_KEY = "conduit.diffReview.inline";

function readInline(): boolean {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "1";
  } catch {
    return false;
  }
}

export function DiffReviewOverlay({ diff }: { diff: PendingDiff }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneDiffEditor | null>(null);
  const modelsRef = useRef<{ o: Monaco.editor.ITextModel; m: Monaco.editor.ITextModel } | null>(
    null,
  );
  const ideDiffResolved = useStore((s) => s.ideDiffResolved);
  const setDiffHidden = useStore((s) => s.setDiffHidden);
  const fontZoom = useStore((s) => s.fontZoom);
  const queued = useStore((s) => diffQueueInfo(s.pendingDiffs, diff.sessionId).total);
  const [busy, setBusy] = useState(false);
  const [inline, setInline] = useState(readInline);
  const [isNewFile, setIsNewFile] = useState(false);
  /** Modified side equals the original: Keep would be a reject. */
  const [allReverted, setAllReverted] = useState(false);

  const settle = (keep: boolean) => {
    if (busy) return;
    setBusy(true);
    const contents = keep
      ? (modelsRef.current?.m.getValue() ?? diff.newFileContents)
      : null;
    void invoke("ide_diff_verdict", {
      sessionId: diff.sessionId,
      diffId: diff.diffId,
      keep,
      contents,
    }).finally(() => ideDiffResolved(diff.sessionId, diff.diffId));
  };
  // The Monaco command below is registered once; it must call the CURRENT settle.
  const settleRef = useRef(settle);
  settleRef.current = settle;
  const firstDiffShownRef = useRef(false);

  // One diff editor per mounted overlay; the component remounts per diffId (key on
  // the caller), so create-once-in-an-effect with [] deps is correct here.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let alive = true;
    const language = languageFor(diff.newFilePath);
    // Original = what is on disk NOW (empty for a new file). Read through the same
    // command CodeEditorPane uses so caps/binary handling stay consistent.
    void invoke<FileContent>("read_file", { path: diff.oldFilePath })
      .then((fc) => {
        const missing = !!fc.error;
        return { text: fc.error || fc.binary ? "" : fc.content, missing };
      })
      .catch(() => ({ text: "", missing: true }))
      .then(({ text: original, missing }) => {
        if (!alive || !hostRef.current) return;
        setIsNewFile(missing);
        const size = EDITOR_BASE_FONT + useStore.getState().fontZoom;
        const o = monaco.editor.createModel(original, language);
        // Edits made before the overlay last unmounted (the person went to another page,
        // or chose "Answer in terminal" and then "Show diff") come back; else the proposal.
        const draft = diffDrafts.get(diffKey(diff));
        const m = monaco.editor.createModel(draft ?? diff.newFileContents, language);
        modelsRef.current = { o, m };
        const ed = monaco.editor.createDiffEditor(hostRef.current, {
          automaticLayout: true,
          fontFamily: '"SF Mono", SFMono-Regular, Menlo, monospace',
          fontSize: size,
          lineHeight: Math.round(size * 1.5),
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          renderSideBySide: !readInline(),
          originalEditable: false,
          // The per-change "revert" arrow: partial accept is revert-the-rest + Keep.
          renderMarginRevertIcon: true,
        });
        ed.setModel({ original: o, modified: m });
        editorRef.current = ed;
        const sync = () => setAllReverted(m.getValue() === o.getValue());
        sync();
        m.onDidChangeContent(sync);
        // ⌘↩ keeps from inside the editor too (Monaco would otherwise insert a line).
        ed.getModifiedEditor().addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () =>
          settleRef.current(true),
        );
        // Land keyboard focus inside the overlay so its Esc handler owns the key —
        // and so the user can start editing the proposal immediately.
        ed.getModifiedEditor().focus();
        // Start at the first change, not the top of a long file.
        ed.onDidUpdateDiff(() => {
          if (firstDiffShownRef.current) return;
          firstDiffShownRef.current = true;
          ed.goToDiff("next");
        });
      });
    return () => {
      alive = false;
      // Keep the person's edits for this diff BEFORE the models go: only the page in front
      // is mounted, so leaving it unmounts this overlay with the review still pending. A
      // diff that has already left the queue (answered, closed from the terminal) is not
      // live, and its text is dropped rather than kept for a later diff reusing the key.
      const edited = modelsRef.current?.m;
      if (edited) {
        const key = diffKey(diff);
        diffDrafts.save(key, edited.getValue(), {
          live: useStore.getState().pendingDiffs.some((d) => diffKey(d) === key),
          unchanged: diff.newFileContents,
        });
      }
      editorRef.current?.dispose();
      editorRef.current = null;
      modelsRef.current?.o.dispose();
      modelsRef.current?.m.dispose();
      modelsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diff.diffId]);

  // Font-zoom changes just restyle the live editor — never recreate it.
  useEffect(() => {
    const size = EDITOR_BASE_FONT + fontZoom;
    editorRef.current?.updateOptions({ fontSize: size, lineHeight: Math.round(size * 1.5) });
  }, [fontZoom]);

  const toggleLayout = () => {
    const next = !inline;
    setInline(next);
    try {
      localStorage.setItem(LAYOUT_KEY, next ? "1" : "0");
    } catch {
      /* non-fatal */
    }
    editorRef.current?.updateOptions({ renderSideBySide: !next });
  };

  // Esc rejects and ⌘↩ keeps — but ONLY when the key lands inside this overlay. A
  // window-level capture listener here once swallowed Esc for the whole app: pressing
  // Esc in a TERMINAL (its everyday cancel key) rejected some other session's diff, and
  // with two cards visible one Esc rejected both. Scoped to the overlay root (Monaco
  // keeps focus inside it), every other component keeps its own keys.
  const onRootKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      settle(false);
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.stopPropagation();
      settle(true);
    }
  };

  return (
    <div className="diff-review-overlay" tabIndex={-1} onKeyDown={onRootKeyDown}>
      <div className="diff-review-header">
        <span className="diff-review-title">
          {isNewFile ? "Claude proposes a new file — " : "Claude proposes changes — "}
          <strong>{baseName(diff.newFilePath)}</strong>
        </span>
        {queued > 1 && (
          <span className="diff-review-queue" title="More reviews are waiting for this session">
            1 of {queued}
          </span>
        )}
        <span className="diff-review-tab" title={diff.newFilePath}>
          {diff.newFilePath}
        </span>
        <div className="diff-review-nav">
          <button
            title="Previous change"
            aria-label="Previous change"
            onClick={() => editorRef.current?.goToDiff("previous")}
          >
            ↑
          </button>
          <button
            title="Next change"
            aria-label="Next change"
            onClick={() => editorRef.current?.goToDiff("next")}
          >
            ↓
          </button>
          <button
            title={inline ? "Show side by side" : "Show inline"}
            onClick={toggleLayout}
          >
            {inline ? "Side by side" : "Inline"}
          </button>
        </div>
        <div className="diff-review-actions">
          <button
            disabled={busy}
            title="Hide this review and answer claude's prompt in the terminal instead"
            onClick={() => setDiffHidden(diffKey(diff), true)}
          >
            Answer in terminal
          </button>
          <button disabled={busy} title="Reject (Esc)" onClick={() => settle(false)}>
            Reject
          </button>
          <button
            className="primary"
            disabled={busy}
            title={
              allReverted
                ? "Every change is reverted, so this rejects the edit"
                : "Keep these contents (⌘↩)"
            }
            onClick={() => settle(true)}
          >
            {allReverted ? "Keep (no changes)" : "Keep"}
          </button>
        </div>
      </div>
      <div className="diff-review-hint">
        Use the arrow in the margin to revert a single change; Keep sends what is left.
      </div>
      <div ref={hostRef} className="diff-review-editor" />
    </div>
  );
}
