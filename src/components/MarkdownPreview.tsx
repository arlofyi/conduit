import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as registry from "../monaco/registry";
import { renderMarkdown } from "../markdown";
import { dirOf } from "../fileLinks";
import { enhanceRichContent, handleRichClick, projectBases } from "../richContent";
import { useStore } from "../store";

interface MarkdownPreviewProps {
  projectId: string;
  path: string;
  /** Pane visibility (CSS-only, like the editor) — refocus the preview on reveal. */
  visible: boolean;
  /** Toggle back to source (⇧⌘V from inside the preview, mirroring the editor). */
  onClose(): void;
}

// Overlays the editor host (which stays mounted underneath — same never-unmount
// discipline as the rest of the pane) and renders the LIVE buffer, not the disk file:
// it re-renders from the shared registry model on every edit, debounced one beat.
const RENDER_DEBOUNCE_MS = 150;

export function MarkdownPreview({ projectId, path, visible, onClose }: MarkdownPreviewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const imageCache = useRef(new Map<string, string>());
  const [html, setHtml] = useState("");
  const saveFile = useStore((s) => s.saveFile);

  useEffect(() => {
    const m = registry.model(path)?.model;
    if (!m) {
      setHtml("");
      return;
    }
    setHtml(renderMarkdown(m.getValue()));
    let timer: ReturnType<typeof setTimeout> | null = null;
    const sub = m.onDidChangeContent(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setHtml(renderMarkdown(m.getValue())), RENDER_DEBOUNCE_MS);
    });
    return () => {
      if (timer) clearTimeout(timer);
      sub.dispose();
    };
  }, [path]);

  // Own the keyboard while shown: without this, keystrokes would fall through to the
  // still-mounted editor underneath and silently edit the covered buffer.
  useEffect(() => {
    if (visible) rootRef.current?.focus();
  }, [visible, path]);

  // After every render: the document's own images, Mermaid diagrams, and file paths in
  // its prose become things you can open (richContent.ts).
  // Written by hand rather than through dangerouslySetInnerHTML, which React re-applies on
  // any re-render and would wipe the diagrams and links added below (see SessionChat).
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    body.innerHTML = html;
    if (!html) return;
    void enhanceRichContent(body, {
      fileLinks: true,
      docDir: dirOf(path),
      imageCache: imageCache.current,
    });
  }, [html, path]);

  // Never navigate the webview: http(s) goes to the system browser, a relative link opens
  // that file, `#heading` scrolls, and an image or diagram opens in the viewer.
  const onClick = (e: React.MouseEvent) => {
    handleRichClick(e, {
      projectId,
      bases: [dirOf(path), ...projectBases(projectId)],
      docDir: dirOf(path),
      docName: path.split(/[\\/]/).pop(),
    });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    if (e.shiftKey && e.code === "KeyV") {
      e.preventDefault();
      onClose();
    } else if (!e.shiftKey && !e.altKey && e.code === "KeyS") {
      e.preventDefault();
      void saveFile(path);
    }
  };

  return (
    <div
      ref={rootRef}
      className="md-preview"
      tabIndex={-1}
      role="document"
      onClick={onClick}
      onAuxClick={onClick}
      onKeyDown={onKeyDown}
    >
      <div ref={bodyRef} className="md-preview-body" />
    </div>
  );
}
