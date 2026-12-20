import { explain, tellError } from "../tell";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { autocompletion, completionKeymap, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { useStore } from "../store";
import { useDocsStore } from "./docsStore";
import { AUTOSAVE_MS, afterSave, isDirty, onDiskChange, openBuffer, type Buffer, type Stat } from "./editor/buffer";
import { linkTextFor, pasteAsLink, wrapSelection } from "./editor/commands";
import { completionAt, noteOptions, tagOptions } from "./editor/complete";
import { livePreview, type PreviewContext } from "./editor/previewPlugin";
import { encodeText } from "./editor/textCodec";
import { contextFor, followLink, loadVaultImage, NoteReader } from "./NoteReader";
import { editorLine } from "./lineTarget";
import { renderNote } from "./reading";
import { createResolver, type LinkResolver } from "./syntax";
import type { Mode } from "./tabs";
import type { NoteRead, VaultIndex } from "./types";
import { fileKind } from "./fileKind";
import { canEdit as csvCanEdit } from "./viewers/csv";
import { CSV_EDIT_MAX_BYTES, CsvView } from "./viewers/CsvView";
import { readOnlyReason } from "./viewers/editable";
import { canEdit as canvasCanEdit } from "./viewers/canvas";
import { CanvasFileView } from "./viewers/CanvasFileView";
import { survivesEditor } from "./editor/textCodec";
import { ErrorBoundary } from "../components/ErrorBoundary";

type WriteOutcome = { kind: "saved"; mtimeMs: number; size: number } | { kind: "conflict"; mtimeMs: number; size: number } | { kind: "missing" };

function fail(e: unknown): void {
  tellError(explain("finish that in your vault", e, "docs"));
}

// Colours for code inside fenced blocks, from Conduit's tokens.
const codeColours = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: "var(--accent)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--green)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--amber)" },
  { tag: [t.comment, t.meta], color: "var(--text-dim)", fontStyle: "italic" },
  { tag: [t.typeName, t.className, t.tagName], color: "var(--chip-text)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--text-bright)" },
]);

// One resolver per index, shared by every editor.
const resolvers = new WeakMap<VaultIndex, LinkResolver>();
function resolverFor(index: VaultIndex): LinkResolver {
  let r = resolvers.get(index);
  if (!r) {
    const aliases: Record<string, string[]> = {};
    for (const n of index.notes) if (n.aliases.length > 0) aliases[n.path] = n.aliases;
    r = createResolver([...index.notes.map((n) => n.path), ...index.files.map((f) => f.path)], aliases);
    resolvers.set(index, r);
  }
  return r;
}

function stamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

type Load = { state: "loading" } | { state: "editing" } | { state: "other" } | { state: "error"; message: string };

/**
 * One tab's note, editable. The CodeMirror view is created once per tab and kept while
 * the tab exists, so undo history and scroll survive a tab switch; `visible` only hides
 * it. The file is the truth: a save is refused when the file is not the one that was
 * read, and an unedited note is never written.
 */
export function NoteEditor({ tabId, path, mode, visible }: { tabId: string; path: string; mode: Mode; visible: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const bufferRef = useRef<Buffer | null>(null);
  const pathRef = useRef(path);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef<Promise<void> | null>(null);
  const modeBox = useRef(new Compartment());
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [conflict, setConflict] = useState<Stat | null>(null);
  const [missing, setMissing] = useState(false);
  const [readingText, setReadingText] = useState("");

  const lastDiff = useDocsStore((s) => s.lastDiff);
  const heading = useDocsStore((s) => (s.tabs.active === tabId ? s.openHeading : null));
  const hitLine = useDocsStore((s) => (s.tabs.active === tabId ? s.openLine : null));
  const openTick = useDocsStore((s) => s.openTick);
  const isNote = /\.md$/i.test(path);
  // A file a viewer edits as text (CSV, Canvas): its text lives in this tab's buffer and
  // hidden CodeMirror document, so saving, autosave, flushing, conflicts and outside
  // changes work exactly as for a note (stage 5, decision 1).
  const kind = fileKind(path);
  const textViewer = kind === "csv" || kind === "canvas";
  const [readOnly, setReadOnly] = useState<string | null>(null);
  // Moves on every reload from disk, so a viewer is drawn again from the new text even when
  // that text equals the last one it was given (its own edits must not survive "Load theirs").
  const [viewerKey, setViewerKey] = useState(0);
  // A viewer's edit typed but not yet committed (a focused cell): committed before any save,
  // since closing a tab fires no blur.
  const commitPending = useRef<(() => void) | null>(null);
  const viewerReadOnly = (p: string, fileText: string) =>
    readOnlyReason(p, fileText, {
      faithful:
        survivesEditor(fileText) &&
        (kind === "csv" ? csvCanEdit(fileText, /\.tsv$/i.test(p) ? "\t" : undefined) : canvasCanEdit(fileText)),
      tooLarge: fileText.length > CSV_EDIT_MAX_BYTES,
    });

  // Read at use, so decorations and completion always see the current index and note.
  const ctx = useRef<() => PreviewContext>(() => ({
    resolve: () => null,
    loadImage: loadVaultImage,
    openNote: () => undefined,
    openExternal: () => undefined,
    openTag: () => undefined,
    renderTable: () => "",
  }));
  ctx.current = () => {
    const idx = useDocsStore.getState().index;
    const resolve = idx ? resolverFor(idx) : null;
    return {
      resolve: (target) => (resolve ? resolve(target, pathRef.current) : null),
      loadImage: loadVaultImage,
      renderTable: (source) => (idx ? renderNote(source, contextFor(idx, pathRef.current)) : ""),
      openNote: (target, h, unresolved, newTab) => void followLink(target, h, unresolved, newTab),
      openExternal: (url) => void invoke("open_external", { url }).catch(fail),
      openTag: (tag) => useDocsStore.getState().search(`#${tag}`),
    };
  };

  const save = useCallback(async (force = false): Promise<void> => {
    if (savingRef.current) await savingRef.current;
    const view = viewRef.current;
    const buffer = bufferRef.current;
    if (!view || !buffer) return;
    const doc = view.state.doc.toString();
    if (!force && (!isDirty(buffer, doc) || buffer.conflict !== null)) return;
    const run = (async () => {
      try {
        const outcome = await invoke<WriteOutcome>("vault_write", {
          path: buffer.path,
          content: encodeText(doc, buffer.shape),
          expectMtimeMs: force ? null : buffer.savedStat.mtimeMs,
          expectSize: force ? null : buffer.savedStat.size,
        });
        if (bufferRef.current !== buffer) return;
        if (outcome.kind === "saved") {
          bufferRef.current = afterSave(buffer, doc, { mtimeMs: outcome.mtimeMs, size: outcome.size });
          setConflict(null);
          setMissing(false);
        } else if (outcome.kind === "conflict") {
          const disk = { mtimeMs: outcome.mtimeMs, size: outcome.size };
          bufferRef.current = { ...buffer, conflict: disk };
          setConflict(disk);
        } else {
          setMissing(true);
        }
      } catch (e) {
        fail(e);
      }
    })();
    savingRef.current = run;
    await run;
    if (savingRef.current === run) savingRef.current = null;
  }, []);

  const scheduleSave = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void save(), AUTOSAVE_MS);
  }, [save]);

  const flush = useCallback(async () => {
    commitPending.current?.();
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    await save();
  }, [save]);

  // Load the note (again when this tab moves to another one). The old note is saved first.
  useEffect(() => {
    let stale = false;
    const previous = bufferRef.current;
    const ready = previous && previous.path !== path ? flush() : Promise.resolve();
    pathRef.current = path;
    setConflict(null);
    setMissing(false);
    if (!isNote && !textViewer) {
      bufferRef.current = null;
      setLoad({ state: "other" });
      return;
    }
    setLoad({ state: "loading" });
    void ready
      .then(() => invoke<NoteRead>("vault_read", { path }))
      .then((read) => {
        if (stale) return;
        if (read.kind !== "text") {
          bufferRef.current = null;
          setLoad({ state: "other" });
          return;
        }
        const buffer = openBuffer(path, read.text, { mtimeMs: read.mtimeMs, size: read.size });
        bufferRef.current = buffer;
        if (textViewer) setReadOnly(viewerReadOnly(path, read.text));
        setReadingText(buffer.savedDoc);
        const view = viewRef.current;
        if (view) view.setState(makeState(buffer.savedDoc));
        setLoad({ state: "editing" });
      })
      .catch((e) => !stale && setLoad({ state: "error", message: String(e) }));
    return () => {
      stale = true;
    };
    // `makeState` and `flush` are stable for the life of the component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, isNote, textViewer]);

  const completions = (c: CompletionContext): CompletionResult | null => {
    const idx = useDocsStore.getState().index;
    if (!idx) return null;
    const line = c.state.doc.lineAt(c.pos);
    const at = completionAt(line.text.slice(0, c.pos - line.from));
    if (!at) return null;
    const from = line.from + at.from;
    const closing = c.state.sliceDoc(c.pos, c.pos + 2) === "]]" ? "" : "]]";
    if (at.kind === "tag") {
      return { from, filter: false, options: tagOptions(idx.notes, at.query).map((o) => ({ label: o.label, detail: o.detail, apply: o.insert })) };
    }
    if (at.kind === "note") {
      return {
        from,
        filter: false,
        options: noteOptions(idx.notes, at.query, useDocsStore.getState().recent).map((o) => ({
          label: o.label,
          detail: o.detail,
          apply: o.insert + closing,
        })),
      };
    }
    const target = at.note === "" ? pathRef.current : resolverFor(idx)(at.note, pathRef.current);
    const note = idx.notes.find((n) => n.path === target);
    const q = at.query.toLowerCase();
    return {
      from,
      filter: false,
      options: (note?.headings ?? [])
        .filter((h) => h.text.toLowerCase().includes(q))
        .map((h) => ({ label: h.text, detail: `H${h.level}`, apply: h.text + closing })),
    };
  };

  const wrap = (before: string, after: string) => (view: EditorView) => {
    const sel = view.state.selection.main;
    const edit = wrapSelection(view.state.doc.toString(), { from: sel.from, to: sel.to }, before, after);
    view.dispatch({ changes: edit.change, selection: { anchor: edit.selection.from, head: edit.selection.to }, userEvent: "input" });
    return true;
  };

  const pasteImage = async (view: EditorView, file: File) => {
    try {
      const ext = (file.type.split("/")[1] ?? "png").replace("svg+xml", "svg");
      const saved = await invoke<string>("vault_save_attachment", {
        forNote: pathRef.current,
        ext,
        base64: toBase64(new Uint8Array(await file.arrayBuffer())),
        stamp: stamp(new Date()),
      });
      const docs = useDocsStore.getState();
      const files = [...(docs.index?.notes.map((n) => n.path) ?? []), ...(docs.index?.files.map((f) => f.path) ?? []), saved];
      const text = linkTextFor(saved, files, docs.settings?.useMarkdownLinks ?? null, { embed: true });
      view.dispatch(view.state.replaceSelection(text));
    } catch (e) {
      fail(e);
    }
  };

  function makeState(doc: string): EditorState {
    return EditorState.create({
      doc,
      extensions: [
        history(),
        drawSelection(),
        EditorView.lineWrapping,
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        syntaxHighlighting(codeColours),
        autocompletion({ override: [completions], activateOnTyping: true }),
        search({ top: true }),
        modeBox.current.of(mode === "source" ? [] : livePreview(() => ctx.current())),
        keymap.of([
          { key: "Mod-b", run: wrap("**", "**") },
          { key: "Mod-i", run: wrap("*", "*") },
          {
            key: "Mod-k",
            run: (view) => {
              const sel = view.state.selection.main;
              const text = view.state.sliceDoc(sel.from, sel.to);
              view.dispatch({
                changes: { from: sel.from, to: sel.to, insert: `[${text}]()` },
                selection: { anchor: sel.from + text.length + 3 },
                userEvent: "input",
              });
              return true;
            },
          },
          { key: "Mod-s", run: () => (void flush(), true) },
          indentWithTab,
          ...completionKeymap,
          ...historyKeymap,
          ...searchKeymap,
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) scheduleSave();
        }),
        EditorView.domEventHandlers({
          paste(e, view) {
            const image = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith("image/"));
            if (image) {
              e.preventDefault();
              void pasteImage(view, image);
              return true;
            }
            const sel = view.state.selection.main;
            const link = pasteAsLink(view.state.sliceDoc(sel.from, sel.to), e.clipboardData?.getData("text/plain") ?? "");
            if (link === null) return false;
            e.preventDefault();
            view.dispatch({ changes: { from: sel.from, to: sel.to, insert: link }, userEvent: "input.paste" });
            return true;
          },
          blur() {
            void flush();
          },
        }),
      ],
    });
  }

  // The view: created once, destroyed with the tab. Unsaved edits are saved on the way out.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new EditorView({ state: makeState(bufferRef.current?.savedDoc ?? ""), parent: host });
    viewRef.current = view;
    const unregister = useDocsStore.getState().registerFlusher(flush);
    const onBlur = () => void flush();
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("blur", onBlur);
      unregister();
      // The view stays reachable until the last save has read it: a save already in
      // flight makes `flush` wait, and it must still find the text typed since.
      void flush().finally(() => {
        view.destroy();
        if (viewRef.current === view) viewRef.current = null;
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mode: Live Preview decorations on or off; Reading draws the buffer as it stands.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: modeBox.current.reconfigure(mode === "source" ? [] : livePreview(() => ctx.current())) });
    if (mode === "reading") setReadingText(view.state.doc.toString());
  }, [mode]);

  // Leaving the tab saves; coming back focuses.
  useEffect(() => {
    if (!visible) void flush();
    else if (mode !== "reading" && load.state === "editing" && !textViewer) {
      // Never take the keyboard from a field someone is typing in: a new note opens here
      // while its name is being typed in the tree, and losing focus ends that rename.
      const active = document.activeElement;
      const typing = active instanceof HTMLElement && (active.tagName === "INPUT" || active.tagName === "TEXTAREA");
      if (!typing) viewRef.current?.focus();
    }
  }, [visible, flush, mode, load.state]);

  // The vault says this note's file changed.
  useEffect(() => {
    const buffer = bufferRef.current;
    const view = viewRef.current;
    if (!lastDiff || !buffer || !view || !lastDiff.changed.includes(buffer.path)) return;
    // Always ask the file itself. The index in the store is the one from BEFORE this
    // change (the diff arrives first), so its stat still matches our last save and would
    // call another program's write "ours". And a later diff must not cancel this read:
    // it may not name this note, and the change would then never be shown.
    void invoke<NoteRead>("vault_read", { path: buffer.path })
      .then((read) => {
        if (read.kind !== "text" || bufferRef.current !== buffer) return;
        const disk = { mtimeMs: read.mtimeMs, size: read.size };
        const verdict = onDiskChange(buffer, view.state.doc.toString(), disk);
        if (verdict === "ours") return;
        if (verdict === "conflict") {
          bufferRef.current = { ...buffer, conflict: disk };
          setConflict(disk);
          return;
        }
        replaceWith(view, read.text, disk);
      })
      .catch(() => undefined);
  }, [lastDiff]);

  /** Put the file's text in the editor, keeping the cursor on its line where it can. */
  const replaceWith = (view: EditorView, fileText: string, stat: Stat) => {
    const next = openBuffer(pathRef.current, fileText, stat);
    const line = view.state.doc.lineAt(view.state.selection.main.head).number;
    bufferRef.current = next;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next.savedDoc } });
    const target = view.state.doc.line(Math.min(line, view.state.doc.lines));
    view.dispatch({ selection: { anchor: target.from } });
    setReadingText(next.savedDoc);
    if (textViewer) setReadOnly(viewerReadOnly(pathRef.current, fileText));
    setViewerKey((k) => k + 1);
    setConflict(null);
  };

  // A PDF page's section asked for from its viewer (`openSidecar`): added at the end of this
  // note through its own buffer, so the usual save writes it.
  const pendingInsert = useDocsStore((s) => s.pendingInsert);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || load.state !== "editing" || !pendingInsert || pendingInsert.path !== path || textViewer) return;
    useDocsStore.setState({ pendingInsert: null });
    view.dispatch({ changes: { from: view.state.doc.length, insert: pendingInsert.text }, userEvent: "input" });
  }, [pendingInsert, load.state, path, textViewer]);

  /** A viewer's edit: its whole new text becomes the document, which schedules the save. */
  const replaceDoc = (next: string) => {
    const view = viewRef.current;
    if (!view || readOnly !== null) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next }, userEvent: "input" });
  };

  const loadTheirs = async () => {
    const view = viewRef.current;
    if (!view) return;
    try {
      const read = await invoke<NoteRead>("vault_read", { path: pathRef.current });
      if (read.kind === "text") replaceWith(view, read.text, { mtimeMs: read.mtimeMs, size: read.size });
    } catch (e) {
      fail(e);
    }
  };

  // Jump to a heading (a link, or a click in the outline).
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !heading || mode === "reading" || load.state !== "editing") return;
    const want = heading.trim().toLowerCase();
    for (let n = 1; n <= view.state.doc.lines; n++) {
      const line = view.state.doc.line(n);
      const m = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line.text);
      if (m && m[1].trim().toLowerCase() === want) {
        view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "start", yMargin: 12 }) });
        break;
      }
    }
  }, [heading, openTick, mode, load.state]);

  // Jump to a line (a matched line in search). Reading mode finds it itself (NoteReader).
  useEffect(() => {
    const view = viewRef.current;
    if (!view || hitLine === null || mode === "reading" || load.state !== "editing") return;
    const line = view.state.doc.line(editorLine(hitLine, view.state.doc.lines));
    view.dispatch({
      // The whole line selected: it is what was searched for, and Live Preview then shows its source.
      selection: { anchor: line.from, head: line.to },
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
    view.focus();
  }, [hitLine, openTick, mode, load.state]);

  const editing = load.state === "editing";
  return (
    <div className="docs-editor" style={visible ? undefined : { display: "none" }}>
      {conflict && (
        <div className="docs-bar" role="alert">
          <span>This note changed on disk while you were editing.</span>
          <button className="docs-btn" onClick={() => void save(true)}>
            Keep mine
          </button>
          <button className="docs-btn" onClick={() => void loadTheirs()}>
            Load theirs
          </button>
        </div>
      )}
      {missing && (
        <div className="docs-bar" role="alert">
          <span>This note was deleted or moved outside Conduit. Your text is still here.</span>
          <button
            className="docs-btn"
            onClick={() => {
              const text = viewRef.current?.state.doc.toString() ?? "";
              void navigator.clipboard.writeText(text).then(
                () => useStore.getState().pushToast("Note text copied."),
                (e) => fail(e),
              );
            }}
          >
            Copy text
          </button>
        </div>
      )}
      {load.state === "loading" && <p className="docs-notice docs-editor-note">Opening…</p>}
      {load.state === "error" && <p className="docs-notice docs-editor-note">{load.message}</p>}
      {load.state === "other" && <NoteReader path={path} />}
      {editing && textViewer && (
        <ErrorBoundary name="docs:viewer" variant="panel">
          {kind === "csv" ? (
            <CsvView
              key={`${path}:${viewerKey}`}
              text={readingText}
              tsv={/\.tsv$/i.test(path)}
              readOnly={readOnly !== null}
              readOnlyReason={readOnly}
              onEdit={replaceDoc}
              pendingRef={commitPending}
            />
          ) : (
            <CanvasFileView
              key={`${path}:${viewerKey}`}
              path={path}
              text={readingText}
              readOnly={readOnly !== null}
              readOnlyReason={readOnly}
              onEdit={replaceDoc}
              pendingRef={commitPending}
            />
          )}
        </ErrorBoundary>
      )}
      {editing && !textViewer && mode === "reading" && <NoteReader path={path} text={readingText} />}
      <div
        ref={hostRef}
        className={`docs-cm docs-cm-${mode}`}
        style={editing && mode !== "reading" && !textViewer ? undefined : { display: "none" }}
      />
    </div>
  );
}
