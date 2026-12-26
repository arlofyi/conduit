import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  NodeResizer,
  Position,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { hostOf } from "../../plainError";
import { tellCouldNot } from "../../tell";
import { useDocsStore } from "../docsStore";
import { fileKind } from "../fileKind";
import { contextFor, fillImages, loadVaultImage } from "../NoteReader";
import { renderNote } from "../reading";
import { sectionOf } from "../section";
import type { NoteRead } from "../types";
import { displayName } from "../vaultTree";
import { PRESET_COLORS, colorOf, darkFill, edgeEnds, fillOf, lineOf, shapeOf, shownText, type CanvasEdge, type CanvasNode, type EdgePatch, type Side } from "./canvas";
import { FORMS, ICON, formPaths, marginsOf, type Form } from "./canvasForms";

export type BoardNode = Node<{ card: CanvasNode }>;
export type BoardEdge = Edge<{ edge: CanvasEdge; path: string; middle: readonly [number, number] }>;

/** What a card or connector may ask of the board. One value for the whole board. */
export interface BoardHost {
  path: string;
  readOnly: boolean;
  editing: string | null;
  edit: (id: string | null) => void;
  /** The text box being typed in, so a save can commit it. */
  box: (el: HTMLTextAreaElement | HTMLInputElement | null, commit: ((value: string) => void) | null) => void;
  saveText: (id: string, text: string) => void;
  saveLabel: (id: string, label: string) => void;
  resizing: () => void;
  resized: (id: string, r: { x: number; y: number; width: number; height: number }) => void;
  setEdge: (id: string, patch: EdgePatch) => void;
  removeEdge: (id: string) => void;
  /** Add another card like this one on that side. */
  next: (id: string, side: Side) => void;
}

export const BoardContext = createContext<BoardHost | null>(null);
function useBoard(): BoardHost {
  const host = useContext(BoardContext);
  if (!host) throw new Error("a canvas card outside its board");
  return host;
}

export const POSITION = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left } as const;
const SIDES = ["top", "right", "bottom", "left"] as const;

/** The dots on a card's sides: drag one to draw a connector, click it for the next card. In
 *  the connector tool the whole card is one. */
function Ports({ id, grows }: { id: string; grows: boolean }) {
  const { readOnly, next } = useBoard();
  return (
    <>
      {SIDES.map((s) => (
        <Handle key={s} id={s} type="source" position={POSITION[s]} className={`docs-canvas-port${grows ? " grows" : ""}`} isConnectable={!readOnly} title={grows ? "Click to add another, drag to connect" : "Drag to connect"} onClick={() => grows && !readOnly && next(id, s)} />
      ))}
      <Handle id="body" type="source" position={Position.Top} className="docs-canvas-port-body" isConnectable={!readOnly} />
    </>
  );
}

function Resizer({ id, selected, min }: { id: string; selected?: boolean; min: number }) {
  const host = useBoard();
  return (
    <NodeResizer
      isVisible={!!selected && !host.readOnly}
      minWidth={min}
      minHeight={Math.min(min, 40)}
      lineClassName="docs-canvas-resize-line"
      handleClassName="docs-canvas-resize-dot"
      onResizeStart={host.resizing}
      onResizeEnd={(_, r) => host.resized(id, r)}
    />
  );
}

/** A box that commits what was typed when it is left, by any way. */
function EditBox({ id, value, multiline, label, save }: { id: string; value: string; multiline: boolean; label: string; save: (id: string, v: string) => void }) {
  const host = useBoard();
  const hostRef = useRef(host);
  hostRef.current = host;
  const el = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const at = useRef(value);
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const box = el.current;
    if (!box) return;
    const commit = (v: string) => {
      if (v === at.current) return;
      at.current = v;
      saveRef.current(id, v);
    };
    hostRef.current.box(box, commit);
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
    return () => {
      commit(box.value);
      hostRef.current.box(null, null);
    };
  }, [id]);
  const props = {
    ref: el,
    defaultValue: value,
    "aria-label": label,
    className: "docs-canvas-box nodrag nopan nowheel",
    onBlur: () => host.edit(null),
    onKeyDown: (e: React.KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape" || (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        host.edit(null);
      }
    },
  };
  return multiline ? <textarea {...props} /> : <input {...props} />;
}

/** Text drawn as Reading view draws it (sanitized by `renderNote`), its vault images filled. */
function Drawn({ text, path, className }: { text: string; path: string; className: string }) {
  const index = useDocsStore((s) => s.index);
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => (index ? renderNote(text, contextFor(index, path)) : ""), [text, index, path]);
  useEffect(() => {
    let live = true;
    if (ref.current) fillImages(ref.current, () => live);
    return () => {
      live = false;
    };
  }, [html]);
  return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** True once the element has been on screen: a board of notes reads only those looked at. */
function useSeen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setSeen(true));
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen, ref]);
  return seen;
}

function NoteBody({ file, subpath }: { file: string; subpath: string }) {
  const [text, setText] = useState<string | null | undefined>(undefined);
  const headings = useDocsStore((s) => s.index?.notes.find((n) => n.path === file)?.headings);
  const touched = useDocsStore((s) => (s.lastDiff?.changed.includes(file) || s.lastDiff?.added.includes(file) ? s.lastDiff : null));
  useEffect(() => {
    let live = true;
    invoke<NoteRead>("vault_read", { path: file })
      .then((r) => live && setText(r.kind === "text" ? r.text : null))
      .catch(() => live && setText(null));
    return () => {
      live = false;
    };
  }, [file, touched]);
  if (text === undefined) return null;
  const name = subpath.replace(/^#/, "");
  const part = text === null ? null : name === "" ? text : name.startsWith("^") ? sectionOf(text, headings ?? [], null, name.slice(1)) : sectionOf(text, headings ?? [], name, null);
  if (part === null) return <p className="docs-canvas-missing">This note can&rsquo;t be shown here.</p>;
  return <Drawn text={part} path={file} className="docs-canvas-text docs-canvas-note" />;
}

function ImageBody({ file }: { file: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    loadVaultImage(file)
      .then((s) => live && setSrc(s))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [file]);
  if (failed) return <p className="docs-canvas-missing">This image can&rsquo;t be shown.</p>;
  return src ? <img className="docs-canvas-image" src={src} alt={displayName(file)} draggable={false} /> : null;
}

const KIND_NAMES: Record<string, string> = {
  pdf: "PDF",
  docx: "Word document",
  xlsx: "Excel workbook",
  csv: "Spreadsheet",
  canvas: "Canvas",
  audio: "Audio",
  video: "Video",
};

function FileCard({ card }: { card: CanvasNode }) {
  const file = shownText(card.file);
  const subpath = shownText(card.subpath);
  const ref = useRef<HTMLDivElement>(null);
  const seen = useSeen(ref);
  const exists = useDocsStore((s) => !s.index || s.index.notes.some((n) => n.path === file) || s.index.files.some((f) => f.path === file));
  const kind = fileKind(file);
  const open = () => file && useDocsStore.getState().open(file, subpath.startsWith("#") && !subpath.startsWith("#^") ? subpath.slice(1) : null, { newTab: true });
  return (
    <div ref={ref} className="docs-canvas-filecard">
      <button className="docs-canvas-open nodrag" onClick={open} title={`Open ${file}`}>
        {displayName(file) || "No file"}
        {subpath && <span className="docs-canvas-sub"> {subpath.replace(/^#\^?/, "› ")}</span>}
      </button>
      {!exists ? (
        <p className="docs-canvas-missing">This file is not in the vault.</p>
      ) : seen && kind === "note" ? (
        <NoteBody file={file} subpath={subpath} />
      ) : seen && kind === "image" ? (
        <ImageBody file={file} />
      ) : (
        <p className="docs-canvas-kind">{KIND_NAMES[kind] ?? (kind === "note" || kind === "image" ? "" : "File")}</p>
      )}
    </div>
  );
}

function LinkCard({ card }: { card: CanvasNode }) {
  const url = shownText(card.url);
  return (
    <div className="docs-canvas-linkcard">
      <strong>{url ? hostOf(url) : "No address"}</strong>
      <button
        className="docs-canvas-open nodrag"
        onClick={() => url && invoke("open_external", { url }).catch((e) => tellCouldNot("open that link", e))}
      >
        Open in browser
      </button>
    </div>
  );
}

export function Card({ id, data, selected, width = 0, height = 0 }: NodeProps<BoardNode>) {
  const host = useBoard();
  const { card } = data;
  const text = card.type === "text";
  const shape = shapeOf(card);
  const fill = text ? fillOf(card.color) : null;
  const color = colorOf(card.color);
  const [left, top, right, bottom] = shape ? marginsOf(shape) : [0, 0, 0, 0];
  const paths = useMemo(() => (shape ? formPaths(shape, width, height) : null), [shape, width, height]);
  const editing = host.editing === id;
  return (
    <div
      className={`docs-canvas-card kind-${card.type}${fill ? " paper" : ""}${fill && darkFill(card.color) ? " dark-paper" : ""}${shape ? " shaped" : ""}${selected ? " selected nowheel" : ""}`}
      style={{ "--card": fill ?? color ?? undefined } as React.CSSProperties}
    >
      <Resizer id={id} selected={selected} min={60} />
      {paths && (
        <svg className="docs-canvas-outline" width={width} height={height} aria-hidden="true">
          <path className="edge" d={paths.edge} />
          {paths.over.map((d, i) => (
            <path key={i} className="over" d={d} />
          ))}
        </svg>
      )}
      <div
        className="docs-canvas-face"
        style={shape ? { left: left * width, top: top * height, right: right * width, bottom: bottom * height } : undefined}
      >
        {text &&
          (editing ? (
            <EditBox id={id} value={shownText(card.text)} multiline label="Card text" save={host.saveText} />
          ) : (
            <Drawn text={shownText(card.text)} path={host.path} className="docs-canvas-text" />
          ))}
        {card.type === "file" && <FileCard card={card} />}
        {card.type === "link" && <LinkCard card={card} />}
        {!text && card.type !== "file" && card.type !== "link" && <p className="docs-canvas-missing">Conduit can&rsquo;t draw this card.</p>}
      </div>
      <Ports id={id} grows={text} />
    </div>
  );
}

/** Every shape, to pick one. The first is the plain card. */
export function FormGrid({ value, onPick }: { value: Form | null; onPick: (f: Form | null) => void }) {
  return (
    <div className="docs-canvas-forms" role="listbox" aria-label="Shapes">
      {FORMS.map(([form, name]) => {
        const on = form === (value ?? "square");
        const d = formPaths(form, ICON, ICON);
        return (
          <button key={form} role="option" aria-selected={on} aria-label={name} title={name} onClick={() => onPick(form === "square" ? null : form)}>
            <svg viewBox={`-3 -3 ${ICON + 6} ${ICON + 6}`} width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinejoin="round">
              <path d={d.edge} />
              {d.over.map((o, i) => (
                <path key={i} d={o} />
              ))}
            </svg>
          </button>
        );
      })}
    </div>
  );
}

export function Section({ id, data, selected }: NodeProps<BoardNode>) {
  const host = useBoard();
  const { card } = data;
  const color = colorOf(card.color);
  const picture = shownText(card.background);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setSrc(null);
    if (picture) loadVaultImage(picture).then((s) => live && setSrc(s), () => undefined);
    return () => {
      live = false;
    };
  }, [picture]);
  const fit = card.backgroundStyle === "ratio" ? "contain" : card.backgroundStyle === "repeat" ? "auto" : "cover";
  const style = {
    ...(color ? { "--card": color } : {}),
    ...(src ? { backgroundImage: `url("${src}")`, backgroundSize: fit, backgroundPosition: "center", backgroundRepeat: fit === "auto" ? "repeat" : "no-repeat" } : {}),
  } as React.CSSProperties;
  const label = shownText(card.label);
  return (
    <div className={`docs-canvas-section${color ? " tinted" : ""}${selected ? " selected" : ""}`} style={style}>
      <Resizer id={id} selected={selected} min={80} />
      <div className="docs-canvas-label" onDoubleClick={(e) => (e.stopPropagation(), !host.readOnly && host.edit(id))}>
        {host.editing === id ? <EditBox id={id} value={label} multiline={false} label="Section name" save={host.saveLabel} /> : label || (selected ? "Section" : "")}
      </div>
      <Ports id={id} grows={false} />
    </div>
  );
}

export function Swatches({ value, paper = false, onPick }: { value: string | null; paper?: boolean; onPick: (c: string | null) => void }) {
  return (
    <>
      <button className={`docs-canvas-swatch none${value ? "" : " on"}`} onClick={() => onPick(null)} aria-label="No colour" title="No colour" />
      {PRESET_COLORS.map((c) => (
        <button
          key={c.id}
          className={`docs-canvas-swatch${value === c.id ? " on" : ""}`}
          style={{ background: (paper ? fillOf(c.id) : colorOf(c.id)) ?? undefined }}
          onClick={() => onPick(c.id)}
          aria-label={c.name}
          title={c.name}
        />
      ))}
    </>
  );
}

const LINES = [
  { id: "elbow", name: "Bent", d: "M2.5 12.5h5.500v-9h5.500" },
  { id: "curved", name: "Curved", d: "M2.500 12.500c7 0 4-9 11-9" },
  { id: "straight", name: "Straight", d: "M2.500 12.500l11-9" },
] as const;

export function Connector({ id, data, selected, markerStart, markerEnd }: EdgeProps<BoardEdge>) {
  const host = useBoard();
  const { edge, path = "", middle: [x, y] = [0, 0] } = data ?? {};
  const line = edge ? lineOf(edge) : "curved";
  const dashed = edge?.conduitDashed === true;
  const label = shownText(edge?.label);
  const color = colorOf(edge?.color);
  const editing = host.editing === id;
  const ends = edge ? edgeEnds(edge) : { from: "none", to: "arrow" };
  return (
    <>
      <BaseEdge id={id} path={path} markerStart={markerStart} markerEnd={markerEnd} interactionWidth={18} style={{ stroke: color ?? "var(--text-dim)", strokeWidth: selected ? 3 : 2, strokeDasharray: dashed ? "8 6" : undefined }} />
      <EdgeLabelRenderer>
        <div className="docs-canvas-edge nodrag nopan" style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}>
          {editing ? (
            <EditBox id={id} value={label} multiline={false} label="Connector label" save={(i, v) => host.setEdge(i, { label: v })} />
          ) : (
            label && (
              <span className="docs-canvas-edge-label" onDoubleClick={(e) => (e.stopPropagation(), !host.readOnly && host.edit(id))}>
                {label}
              </span>
            )
          )}
          {selected && !host.readOnly && !editing && (
            <div className="docs-canvas-bar docs-canvas-edge-bar">
              <Swatches value={edge?.color ?? null} onPick={(c) => host.setEdge(id, { color: c })} />
              <span className="docs-canvas-sep" />
              <button aria-pressed={ends.from === "arrow"} onClick={() => host.setEdge(id, { fromEnd: ends.from === "arrow" ? "none" : "arrow" })} title="Arrow at the start" aria-label="Arrow at the start">
                ←
              </button>
              <button aria-pressed={ends.to === "arrow"} onClick={() => host.setEdge(id, { toEnd: ends.to === "arrow" ? "none" : "arrow" })} title="Arrow at the end" aria-label="Arrow at the end">
                →
              </button>
              <span className="docs-canvas-sep" />
              {LINES.map((l) => (
                <button key={l.id} aria-pressed={line === l.id} aria-label={l.name} title={l.name} onClick={() => host.setEdge(id, { line: l.id })}>
                  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
                    <path d={l.d} />
                  </svg>
                </button>
              ))}
              <button aria-pressed={dashed} aria-label="Dashed" title="Dashed" onClick={() => host.setEdge(id, { dashed: !dashed })}>
                ┄
              </button>
              <span className="docs-canvas-sep" />
              <button onClick={() => host.edit(id)}>Label</button>
              <button onClick={() => host.removeEdge(id)}>Delete</button>
            </div>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
