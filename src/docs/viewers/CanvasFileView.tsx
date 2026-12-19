import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type PointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { hostOf } from "../../plainError";
import { tellCouldNot } from "../../tell";
import { useDocsStore } from "../docsStore";
import { contextFor, followLink } from "../NoteReader";
import { renderNote } from "../reading";
import { colorOf, moveNode, parseCanvasFile, pressStartsDrag, serializeCanvasFile, setText, shownText, type CanvasFile, type CanvasNode } from "./canvas";

/**
 * A JSON Canvas file as a board (named apart from the app's orchestration canvas). Drag the
 * background to pan, wheel to zoom; drag a node to move it, double-click a text node to edit
 * it. Each edit goes up through `onEdit` as the whole new text; opening never calls it.
 */
export function CanvasFileView({
  path,
  text,
  readOnly,
  readOnlyReason,
  onEdit,
  pendingRef,
}: {
  path: string;
  text: string;
  readOnly: boolean;
  readOnlyReason: string | null;
  onEdit: (next: string) => void;
  /** Set to "commit the text box being edited", which the editor calls before a save. */
  pendingRef?: MutableRefObject<(() => void) | null>;
}) {
  const index = useDocsStore((s) => s.index);
  const [canvas, setCanvas] = useState<CanvasFile | null>(() => parseCanvasFile(text));
  useEffect(() => setCanvas(parseCanvasFile(text)), [text]);
  const [pan, setPan] = useState({ x: 40, y: 40 });
  const [zoom, setZoom] = useState(1);
  const [editing, setEditing] = useState<string | null>(null);
  const drag = useRef<{ kind: "pan" | "node"; id?: string; sx: number; sy: number; ox: number; oy: number } | null>(null);
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);

  const commit = (next: CanvasFile) => {
    setCanvas(next);
    onEdit(serializeCanvasFile(next));
  };
  // The text box open now and the text it opened with.
  const box = useRef<{ el: HTMLTextAreaElement; id: string; at: string } | null>(null);
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;
  const commitBox = () => {
    const b = box.current;
    if (!b || !canvasRef.current || b.el.value === b.at) return;
    b.at = b.el.value;
    commit(setText(canvasRef.current, b.id, b.el.value));
  };
  useEffect(() => {
    if (!pendingRef) return;
    pendingRef.current = commitBox;
    return () => {
      if (pendingRef.current === commitBox) pendingRef.current = null;
    };
  });

  const html = useMemo(() => {
    const out = new Map<string, string>();
    if (!canvas || !index) return out;
    for (const n of canvas.nodes) if (n.type === "text") out.set(n.id, renderNote(shownText(n.text), contextFor(index, path)));
    return out;
  }, [canvas, index, path]);

  if (!canvas) return <p className="docs-notice">This file is not a canvas Conduit can read.</p>;

  const posOf = (n: CanvasNode) => (dragPos?.id === n.id ? dragPos : n);
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));

  const down = (e: PointerEvent, node?: CanvasNode) => {
    if (e.button !== 0 || editing || !pressStartsDrag(e.target as Element)) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = node && !readOnly
      ? { kind: "node", id: node.id, sx: e.clientX, sy: e.clientY, ox: node.x, oy: node.y }
      : { kind: "pan", sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (d.kind === "pan") setPan({ x: d.ox + dx, y: d.oy + dy });
    else if (d.id) setDragPos({ id: d.id, x: d.ox + dx / zoom, y: d.oy + dy / zoom });
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === "node" && dragPos && (dragPos.x !== d.ox || dragPos.y !== d.oy)) {
      commit(moveNode(canvas, dragPos.id, dragPos.x, dragPos.y));
    }
    setDragPos(null);
  };

  // A link in a text node never navigates the window (decision 11).
  const click = (e: ReactMouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    if (a.classList.contains("docs-link")) {
      void followLink(a.getAttribute("data-vault-target") ?? "", a.getAttribute("data-heading"), a.getAttribute("data-unresolved") === "true", false);
      return;
    }
    const href = a.getAttribute("href");
    if (href && /^https?:\/\//i.test(href)) invoke("open_external", { url: href }).catch((err) => tellCouldNot("open that link", err));
  };

  const groups = canvas.nodes.filter((n) => n.type === "group");
  const others = canvas.nodes.filter((n) => n.type !== "group");

  return (
    <div className="docs-canvas-file">
      {readOnly && <p className="docs-notice">{readOnlyReason}</p>}
      <div
        className="docs-canvas-board"
        onPointerDown={(e) => down(e)}
        onPointerMove={move}
        onPointerUp={up}
        onWheel={(e) => setZoom((z) => Math.min(3, Math.max(0.2, z * (e.deltaY < 0 ? 1.1 : 0.9))))}
        onClick={click}
      >
        <div className="docs-canvas-plane" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
          <svg className="docs-canvas-edges" overflow="visible">
            {canvas.edges.map((e) => {
              const a = byId.get(e.fromNode);
              const b = byId.get(e.toNode);
              if (!a || !b) return null;
              const pa = posOf(a);
              const pb = posOf(b);
              const x1 = pa.x + a.width / 2;
              const y1 = pa.y + a.height / 2;
              const x2 = pb.x + b.width / 2;
              const y2 = pb.y + b.height / 2;
              return (
                <g key={e.id}>
                  <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={colorOf(e.color) ?? "var(--text-dim)"} strokeWidth={2} />
                  {shownText(e.label) && (
                    <text x={(x1 + x2) / 2} y={(y1 + y2) / 2} className="docs-canvas-edge-label">
                      {shownText(e.label)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
          {[...groups, ...others].map((n) => {
            const p = posOf(n);
            const color = colorOf(n.color);
            return (
              <div
                key={n.id}
                className={`docs-canvas-node docs-canvas-${n.type}`}
                style={{ left: p.x, top: p.y, width: n.width, height: n.height, borderColor: color ?? undefined }}
                onPointerDown={(e) => down(e, n)}
                onDoubleClick={() => !readOnly && n.type === "text" && setEditing(n.id)}
              >
                {n.type === "group" && <div className="docs-canvas-label">{shownText(n.label)}</div>}
                {n.type === "text" && editing === n.id && (
                  <textarea
                    autoFocus
                    defaultValue={shownText(n.text)}
                    onPointerDown={(e) => e.stopPropagation()}
                    onFocus={(e) => {
                      box.current = { el: e.currentTarget, id: n.id, at: e.currentTarget.value };
                    }}
                    onBlur={() => {
                      commitBox();
                      box.current = null;
                      setEditing(null);
                    }}
                  />
                )}
                {n.type === "text" && editing !== n.id && (
                  <div className="docs-canvas-text" dangerouslySetInnerHTML={{ __html: html.get(n.id) ?? "" }} />
                )}
                {n.type === "file" && (
                  <button
                    className="docs-canvas-open"
                    onClick={() => shownText(n.file) && useDocsStore.getState().open(shownText(n.file), null, { newTab: true })}
                  >
                    {shownText(n.file)}
                  </button>
                )}
                {n.type === "link" && (
                  <button
                    className="docs-canvas-open"
                    onClick={() =>
                      shownText(n.url) && invoke("open_external", { url: shownText(n.url) }).catch((err) => tellCouldNot("open that link", err))
                    }
                  >
                    {shownText(n.url) ? hostOf(shownText(n.url)) : "link"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
