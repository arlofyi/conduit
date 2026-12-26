import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  MarkerType,
  NodeToolbar,
  Position,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  ViewportPortal,
  useReactFlow,
  useViewport,
  type Connection,
  type EdgeChangeset,
  type FinalConnectionState,
  type NodeChangeset,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { tellCouldNot } from "../../tell";
import { useDocsStore } from "../docsStore";
import { followLink } from "../NoteReader";
import { DRAG_MIME, displayName, folderOf } from "../vaultTree";
import { BoardContext, Card, Connector, FormGrid, Section, Swatches, type BoardEdge, type BoardHost, type BoardNode } from "./CanvasCards";
import {
  addEdge,
  addNode,
  colorOf,
  copyInto,
  edgeEnds,
  moveNodes,
  newId,
  parseCanvasFile,
  reconnectEdge,
  removeElements,
  resizeNode,
  serializeCanvasFile,
  setEdge,
  setLabel,
  setNodeColor,
  setShape,
  setText,
  shapeOf,
  type CanvasEdge,
  type CanvasFile,
  type CanvasNode,
  type Side,
  lineOf,
} from "./canvas";
import type { Form } from "./canvasForms";
import { route, type Line } from "./canvasRoute";
import { NOTE_GAP, SHAPE_GAP, amend, barAt, boardKey, boundsOf, edgeSides, facingSides, isSide, lookAt, movingWith, nextSpot, record, redo, snap, startHistory, tidy, undo, type Guide, type History, type Rect, type Tool } from "./canvasFlow";

const NODE_TYPES = { card: Card, section: Section };
const EDGE_TYPES = { connector: Connector };
/** How near, in screen pixels, an edge or centre pulls a dragged card. */
const SNAP_PX = 6;
const NONE: ReadonlySet<string> = new Set();

/** Cards copied on a board, for a paste on this or another one. Forgotten when the window is
 *  left: something newer may have been copied elsewhere. */
let clip: { nodes: CanvasNode[]; edges: CanvasEdge[]; pasted: number } | null = null;

/** How the last connector was drawn, which the next one gets. */
let lastLine: Line = "elbow";

/** The file's cards as React Flow draws them, keeping what only the board knows. */
function flowNodes(c: CanvasFile, prev: readonly BoardNode[], select?: ReadonlySet<string>): BoardNode[] {
  const old = new Map(prev.map((n) => [n.id, n]));
  return c.nodes.map((card) => {
    const o = old.get(card.id);
    const selected = select ? select.has(card.id) : (o?.selected ?? false);
    if (o && o.data.card === card && o.selected === selected && o.position.x === card.x && o.position.y === card.y && o.width === card.width && o.height === card.height) return o;
    const group = card.type === "group";
    return {
      id: card.id,
      type: group ? "section" : "card",
      position: { x: card.x, y: card.y },
      width: card.width,
      height: card.height,
      measured: o?.measured,
      selected,
      zIndex: group ? 0 : 2,
      data: { card },
    };
  });
}

function flowEdges(c: CanvasFile, nodes: readonly BoardNode[], prev: readonly BoardEdge[], select?: ReadonlySet<string>): BoardEdge[] {
  const old = new Map(prev.map((e) => [e.id, e]));
  const rect = new Map(nodes.map((n) => [n.id, { ...n.position, width: n.width ?? 0, height: n.height ?? 0 }]));
  const form = new Map(nodes.map((n) => [n.id, shapeOf(n.data.card)]));
  return c.edges.flatMap((edge) => {
    const a = rect.get(edge.fromNode);
    const b = rect.get(edge.toNode);
    if (!a || !b) return [];
    const sides = edgeSides(edge, a, b);
    const ends = edgeEnds(edge);
    const way = route(
      { box: a, side: sides.from, form: form.get(edge.fromNode) ?? null },
      { box: b, side: sides.to, form: form.get(edge.toNode) ?? null },
      lineOf(edge),
    );
    const marker = { type: MarkerType.ArrowClosed, color: colorOf(edge.color) ?? "var(--text-dim)", width: 16, height: 16 };
    return [
      {
        id: edge.id,
        type: "connector",
        source: edge.fromNode,
        target: edge.toNode,
        sourceHandle: sides.from,
        targetHandle: sides.to,
        selected: select ? select.has(edge.id) : (old.get(edge.id)?.selected ?? false),
        zIndex: 1,
        markerStart: ends.from === "arrow" ? { ...marker, orient: "auto-start-reverse" } : undefined,
        markerEnd: ends.to === "arrow" ? marker : undefined,
        data: { edge, ...way },
      },
    ];
  });
}

interface Props {
  path: string;
  text: string;
  readOnly: boolean;
  readOnlyReason: string | null;
  onEdit: (next: string) => void;
  /** Set to "commit the text box being edited", which the editor calls before a save. */
  pendingRef?: MutableRefObject<(() => void) | null>;
}

/**
 * A JSON Canvas file as a board (named apart from the app's orchestration canvas). The file
 * is the truth: every gesture ends in one edit of `CanvasFile`, which goes up through
 * `onEdit` as the whole new text, and React Flow only draws it. Opening never calls it.
 */
export function CanvasFileView(props: Props) {
  const parsed = useMemo(() => parseCanvasFile(props.text), [props.text]);
  if (!parsed) return <p className="docs-notice">This file is not a canvas Conduit can read.</p>;
  return (
    <ReactFlowProvider>
      <Board {...props} initial={parsed} />
    </ReactFlowProvider>
  );
}

function Board({ path, initial, readOnly, readOnlyReason, onEdit, pendingRef }: Props & { initial: CanvasFile }) {
  const flow = useReactFlow<BoardNode, BoardEdge>();
  const flowId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const history = useRef<History<CanvasFile>>(startHistory(initial));
  const [canvas, setCanvas] = useState(initial);
  const [nodes, setNodesState] = useState<BoardNode[]>(() => flowNodes(initial, []));
  const nodesRef = useRef(nodes);
  const setNodes = (next: BoardNode[]) => {
    nodesRef.current = next;
    setNodesState(next);
  };
  const [picked, setPicked] = useState<ReadonlySet<string>>(NONE);
  const [tool, setTool] = useState<Tool>("select");
  const [editing, setEditing] = useState<string | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<Form>("rounded");
  const [forms, setForms] = useState<"tool" | "bar" | null>(null);
  /** A card just made: what is first typed in it is part of making it. */
  const fresh = useRef<string | null>(null);
  const drag = useRef<{ lead: string; start: Map<string, { x: number; y: number }>; moving: Set<string> } | null>(null);

  const show = useCallback((h: History<CanvasFile>, select?: ReadonlySet<string>) => {
    history.current = h;
    setCanvas(h.now);
    setNodes(flowNodes(h.now, nodesRef.current, select));
    if (select) setPicked(NONE);
  }, []);
  // A new text from disk (a reload) replaces the board and what could be undone on it.
  const first = useRef(initial);
  useEffect(() => {
    if (first.current === initial) return;
    first.current = initial;
    show(startHistory(initial));
  }, [initial, show]);

  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;
  const commit = useCallback(
    (next: CanvasFile, select?: ReadonlySet<string>, withLast = false) => {
      fresh.current = null;
      show((withLast ? amend : record)(history.current, next), select);
      onEditRef.current(serializeCanvasFile(next));
    },
    [show],
  );
  const step = (move: typeof undo) => {
    const next = move(history.current);
    if (next === history.current) return;
    show(next);
    onEdit(serializeCanvasFile(next.now));
  };
  const now = () => history.current.now;

  // The text box open now, and how to commit it.
  const box = useRef<{ el: HTMLTextAreaElement | HTMLInputElement; commit: (v: string) => void } | null>(null);
  useEffect(() => {
    if (!pendingRef) return;
    const commitBox = () => box.current?.commit(box.current.el.value);
    pendingRef.current = commitBox;
    return () => {
      if (pendingRef.current === commitBox) pendingRef.current = null;
    };
  }, [pendingRef]);

  const nextRef = useRef<(id: string, side: Side) => void>(() => undefined);
  const resizing = useRef(false);
  const host = useMemo<BoardHost>(
    () => ({
      path,
      readOnly,
      editing,
      edit: (id) => {
        if (id !== null) fresh.current = null;
        setEditing(id);
        if (id === null) wrap.current?.focus({ preventScroll: true });
      },
      box: (el, save) => {
        box.current = el && save ? { el, commit: save } : null;
      },
      saveText: (id, text) => commit(setText(now(), id, text), undefined, fresh.current === id),
      saveLabel: (id, label) => commit(setLabel(now(), id, label), undefined, fresh.current === id),
      resizing: () => {
        resizing.current = true;
      },
      resized: (id, r) => {
        resizing.current = false;
        commit(resizeNode(now(), id, r));
      },
      setEdge: (id, patch) => {
        if (patch.line) lastLine = patch.line;
        commit(setEdge(now(), id, patch));
      },
      next: (id, side) => nextRef.current(id, side),
      removeEdge: (id) => commit(removeElements(now(), NONE, new Set([id]))),
    }),
    [path, readOnly, editing, commit],
  );

  const edges = useMemo(() => flowEdges(canvas, nodes, [], picked), [canvas, nodes, picked]);
  const selected = nodes.filter((n) => n.selected);
  const selectedIds = () => new Set(nodesRef.current.filter((n) => n.selected).map((n) => n.id));

  /** From the file's own boxes: React Flow's `fitView` does nothing until it has measured. */
  const fitAll = (duration?: number) => {
    const el = wrap.current;
    const all = boundsOf(now().nodes);
    if (el && all) void flow.setViewport(lookAt(all, el.clientWidth, el.clientHeight), { duration });
  };
  const fitRef = useRef(fitAll);
  fitRef.current = fitAll;
  // Fit the board the first time it has a size (a tab restored in the background has none).
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const fit = () => {
      if (el.clientWidth === 0 || el.clientHeight === 0) return false;
      fitRef.current();
      return true;
    };
    if (fit()) return;
    const ro = new ResizeObserver(() => {
      if (fit()) ro.disconnect();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [flow]);

  useEffect(() => {
    const forget = () => {
      clip = null;
    };
    window.addEventListener("blur", forget);
    return () => window.removeEventListener("blur", forget);
  }, []);

  /* ----- moving ----- */

  const dragStart = (_: unknown, dragged: BoardNode[], lead?: BoardNode) => {
    const moving = movingWith(dragged.map((n) => n.id), now().nodes);
    const start = new Map(nodesRef.current.filter((n) => moving.has(n.id)).map((n) => [n.id, n.position]));
    const at = lead ?? dragged[0];
    if (at) drag.current = { lead: at.id, start, moving };
  };
  const onNodesChange = (changes: NodeChangeset<BoardNode>) => {
    let next = changes.applyTo(nodesRef.current);
    const d = drag.current;
    const lead = d && next.find((n) => n.id === d.lead);
    const from = d?.start.get(d.lead);
    if (d && lead && from) {
      const by = { x: lead.position.x - from.x, y: lead.position.y - from.y };
      const rect = (n: BoardNode, p: { x: number; y: number }) => ({ ...p, width: n.width ?? 0, height: n.height ?? 0 });
      const box = boundsOf(next.flatMap((n) => {
        const s = d.start.get(n.id);
        return s ? [rect(n, { x: s.x + by.x, y: s.y + by.y })] : [];
      }));
      const still = next.filter((n) => !d.moving.has(n.id)).map((n) => rect(n, n.position));
      const pull = box ? snap(box, still, SNAP_PX / flow.getZoom()) : { dx: 0, dy: 0, guides: [] };
      setGuides(pull.guides);
      next = next.map((n) => {
        const s = d.start.get(n.id);
        return s ? { ...n, position: { x: s.x + by.x + pull.dx, y: s.y + by.y + pull.dy } } : n;
      });
    }
    setNodes(next);
    if (next.some((n) => n.selected)) setPicked((p) => (p.size === 0 ? p : NONE));
  };
  const dragStop = () => {
    const d = drag.current;
    drag.current = null;
    setGuides([]);
    if (!d) return;
    const to = new Map(nodesRef.current.filter((n) => d.moving.has(n.id)).map((n) => [n.id, n.position]));
    const moved = [...to].some(([id, p]) => d.start.get(id)?.x !== p.x || d.start.get(id)?.y !== p.y);
    if (moved) commit(moveNodes(now(), to));
  };

  /* ----- making things ----- */

  const write = (id: string) => {
    fresh.current = id;
    setEditing(id);
  };
  const place = (at: { x: number; y: number }, make: Partial<CanvasNode> & { type: string; width: number; height: number }, edit = true) => {
    const node: CanvasNode = { id: newId(), x: at.x - make.width / 2, y: at.y - make.height / 2, ...make };
    commit(addNode(now(), node), new Set([node.id]));
    if (edit) write(node.id);
  };
  const sticky = (at: { x: number; y: number }, color = "3") => place(at, { type: "text", text: "", width: 200, height: 200, color });
  const middle = () => {
    const r = wrap.current?.getBoundingClientRect();
    return flow.screenToFlowPosition({ x: (r?.left ?? 0) + (r?.width ?? 0) / 2, y: (r?.top ?? 0) + (r?.height ?? 0) / 2 });
  };
  const fileCard = (file: string, at: { x: number; y: number }) => place(at, { type: "file", file, width: 400, height: 300 }, false);
  const useTool = (next: Tool) => {
    const around = next === "section" ? boundsOf(now().nodes.filter((n) => selectedIds().has(n.id))) : null;
    if (around) {
      // A section made with cards selected goes around them.
      place(
        { x: around.x + around.width / 2, y: around.y + around.height / 2 },
        { type: "group", label: "Section", width: around.width + 80, height: around.height + 80 },
      );
      setTool("select");
      return;
    }
    setTool(next);
    setForms(next === "shape" ? "tool" : null);
  };
  const paneClick = (e: ReactMouseEvent | MouseEvent) => {
    wrap.current?.focus({ preventScroll: true });
    if (readOnly) return;
    const at = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    if (tool === "sticky") sticky(at);
    else if (tool === "text") place(at, { type: "text", text: "", width: 260, height: 80 });
    else if (tool === "shape") place(at, { type: "text", text: "", width: 160, height: 160, conduitShape: form });
    else if (tool === "section") place(at, { type: "group", label: "Section", width: 640, height: 420 });
    else return setForms(null);
    setTool("select");
    setForms(null);
  };

  const connect = (from: string, fromSide: unknown, to: string, toSide: unknown, base = now()) => {
    const a = base.nodes.find((n) => n.id === from);
    const b = base.nodes.find((n) => n.id === to);
    if (!a || !b || from === to) return base;
    const facing = facingSides(a, b);
    return addEdge(base, {
      id: newId(),
      fromNode: from,
      fromSide: isSide(fromSide) ? fromSide : facing.from,
      toNode: to,
      toSide: isSide(toSide) ? toSide : facing.to,
      ...(lastLine === "curved" ? {} : { conduitLine: lastLine }),
    });
  };
  // The next note beside this one; a shape is joined to the next by a connector.
  nextRef.current = (id, side) => {
    const of = now().nodes.find((n) => n.id === id);
    if (!of || readOnly) return;
    const shape = shapeOf(of);
    const others = now().nodes.filter((n) => n.id !== id && n.type !== "group");
    const { text: _, ...like } = of;
    const made: CanvasNode = { ...like, id: newId(), text: "", ...nextSpot(of, side, others, shape ? SHAPE_GAP : NOTE_GAP) };
    const placed = addNode(now(), made);
    commit(shape ? connect(id, side, made.id, null, placed) : placed, new Set([made.id]));
    write(made.id);
  };
  const tidyUp = () => {
    const cards = now().nodes.filter((n) => selectedIds().has(n.id) && n.type !== "group");
    if (cards.length > 1) commit(moveNodes(now(), tidy(cards)));
  };
  const onConnect = (c: Connection) => {
    const next = connect(c.source, c.sourceHandle, c.target, c.targetHandle);
    if (next !== now()) commit(next);
    setTool("select");
  };
  // Let go over a card but not on one of its dots, or over the empty board.
  const onConnectEnd = (e: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    if (state.isValid || !state.fromNode) return;
    const p = "changedTouches" in e ? e.changedTouches[0] : e;
    if (!p) return;
    const from = state.fromNode.id;
    const side = state.fromHandle?.id;
    const el = document.elementFromPoint(p.clientX, p.clientY);
    const over = el?.closest(".react-flow__node")?.getAttribute("data-id");
    if (over === from) return;
    if (over && now().nodes.find((n) => n.id === over)?.type !== "group") {
      commit(connect(from, side, over, null));
    } else if (el && wrap.current?.contains(el)) {
      const at = flow.screenToFlowPosition({ x: p.clientX, y: p.clientY });
      const color = now().nodes.find((n) => n.id === from)?.color ?? "3";
      const made: CanvasNode = { id: newId(), type: "text", text: "", x: at.x - 100, y: at.y - 100, width: 200, height: 200, color };
      commit(connect(from, side, made.id, null, addNode(now(), made)), new Set([made.id]));
      write(made.id);
    }
    setTool("select");
  };
  const onReconnect = (old: BoardEdge, c: Connection) => {
    const a = now().nodes.find((n) => n.id === c.source);
    const b = now().nodes.find((n) => n.id === c.target);
    if (!a || !b || a === b) return;
    const facing = facingSides(a, b);
    commit(
      reconnectEdge(now(), old.id, {
        fromNode: a.id,
        fromSide: isSide(c.sourceHandle) ? c.sourceHandle : facing.from,
        toNode: b.id,
        toSide: isSide(c.targetHandle) ? c.targetHandle : facing.to,
      }),
    );
  };

  const remove = () => {
    const ids = selectedIds();
    if (ids.size + picked.size > 0) commit(removeElements(now(), ids, picked), NONE);
  };
  const taken = () => {
    const ids = movingWith(selectedIds(), now().nodes);
    return { nodes: now().nodes.filter((n) => ids.has(n.id)), edges: now().edges.filter((e) => ids.has(e.fromNode) && ids.has(e.toNode)) };
  };
  const copyBy = (from: { nodes: CanvasNode[]; edges: CanvasEdge[] }, by: number) => {
    if (from.nodes.length === 0) return;
    const made = copyInto(now(), from, { x: by, y: by });
    commit(made.canvas, new Set(made.ids));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input, textarea")) return;
    const act = boardKey(e);
    if (!act) return;
    const looking = act.kind === "fit" || act.kind === "actual" || act.kind === "escape" || act.kind === "all" || act.kind === "copy" || (act.kind === "tool" && (act.tool === "select" || act.tool === "hand"));
    if (readOnly && !looking) return;
    // With nothing of ours to paste, the browser's own paste event brings the text.
    if (act.kind === "paste" && !clip) return;
    e.preventDefault();
    e.stopPropagation();
    switch (act.kind) {
      case "tool":
        return useTool(act.tool);
      case "file":
        return setAdding(true);
      case "undo":
        return step(undo);
      case "redo":
        return step(redo);
      case "duplicate":
        return copyBy(taken(), 24);
      case "copy": {
        const from = taken();
        if (from.nodes.length > 0) clip = { ...from, pasted: 0 };
        return;
      }
      case "paste":
        if (clip) copyBy(clip, 24 * ++clip.pasted);
        return;
      case "delete":
        return remove();
      case "all":
        return setNodes(nodesRef.current.map((n) => ({ ...n, selected: true })));
      case "escape":
        setTool("select");
        setAdding(false);
        setForms(null);
        setPicked(NONE);
        return setNodes(nodesRef.current.map((n) => (n.selected ? { ...n, selected: false } : n)));
      case "edit": {
        const ids = [...selectedIds(), ...picked];
        const card = now().nodes.find((n) => n.id === ids[0]);
        if (ids.length === 1 && (!card || card.type === "text" || card.type === "group")) setEditing(ids[0]);
        return;
      }
      case "nudge": {
        const ids = movingWith(selectedIds(), now().nodes);
        if (ids.size === 0) return;
        const to = now().nodes.filter((n) => ids.has(n.id)).map((n) => [n.id, { x: n.x + act.dx, y: n.y + act.dy }] as const);
        return commit(moveNodes(now(), new Map(to)));
      }
      case "fit":
        return fitAll(200);
      case "actual":
        return void flow.zoomTo(1, { duration: 200 });
    }
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (readOnly || (e.target as HTMLElement).closest("input, textarea")) return;
    const text = e.clipboardData.getData("text/plain").trim();
    if (!text) return;
    e.preventDefault();
    if (/^https?:\/\/\S+$/i.test(text)) place(middle(), { type: "link", url: text, width: 320, height: 120 }, false);
    else place(middle(), { type: "text", text, width: 260, height: 160 }, false);
  };

  // A link in a card never navigates the window (decision 11).
  const onClick = (e: ReactMouseEvent) => {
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
  const onDoubleClick = (e: ReactMouseEvent) => {
    if (readOnly || tool !== "select") return;
    const el = e.target as HTMLElement;
    if (el.closest("input, textarea, button, a, .docs-canvas-bar, .docs-canvas-tools")) return;
    const id = el.closest(".react-flow__node")?.getAttribute("data-id");
    const card = id ? now().nodes.find((n) => n.id === id) : undefined;
    if (card?.type === "text") setEditing(card.id);
    else if ((!card && el.closest(".react-flow__pane")) || card?.type === "group") sticky(flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  };

  const hand = tool === "hand";
  const texts = selected.filter((n) => n.data.card.type === "text");
  return (
    <div className="docs-canvas-file">
      {readOnly && <p className="docs-notice">{readOnlyReason}</p>}
      <div
        ref={wrap}
        className={`docs-canvas-board tool-${tool}`}
        tabIndex={0}
        role="application"
        aria-label={`${displayName(path)}, a canvas`}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onPointerDownCapture={(e) => {
          if (!(e.target as HTMLElement).closest("input, textarea, button")) wrap.current?.focus({ preventScroll: true });
        }}
        onDragOver={(e) => {
          if (readOnly || !e.dataTransfer.types.includes(DRAG_MIME)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }}
        onDrop={(e) => {
          const file = e.dataTransfer.getData(DRAG_MIME);
          if (readOnly || !file || file === path) return;
          const idx = useDocsStore.getState().index;
          if (!idx?.notes.some((n) => n.path === file) && !idx?.files.some((f) => f.path === file)) return;
          e.preventDefault();
          fileCard(file, flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
        }}
      >
        <BoardContext.Provider value={host}>
          <ReactFlow<BoardNode, BoardEdge>
            id={flowId}
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={(changes: EdgeChangeset<BoardEdge>) =>
              setPicked(new Set(changes.applyTo(edges).filter((e) => e.selected).map((e) => e.id)))
            }
            onNodeDragStart={(e, lead, dragged) => dragStart(e, dragged, lead)}
            onNodeDragStop={dragStop}
            onSelectionDragStart={dragStart}
            onSelectionDragStop={dragStop}
            onPaneClick={paneClick}
            onNodeClick={(e, n) => n.type === "section" && tool !== "select" && paneClick(e)}
            onEdgeDoubleClick={(_, e) => !readOnly && setEditing(e.id)}
            onConnect={onConnect}
            onConnectEnd={onConnectEnd}
            onReconnect={onReconnect}
            isValidConnection={(c) => c.source !== c.target}
            connectionMode={ConnectionMode.Loose}
            connectOnClick={false}
            nodesDraggable={!readOnly && !hand && tool === "select" && editing === null}
            nodesConnectable={!readOnly}
            edgesReconnectable={!readOnly}
            elementsSelectable={!hand}
            selectionOnDrag={!hand}
            selectionMode={SelectionMode.Partial}
            panOnDrag={hand ? true : [1, 2]}
            panOnScroll
            panOnScrollSpeed={1}
            zoomOnDoubleClick={false}
            minZoom={0.1}
            maxZoom={4}
            zIndexMode="manual"
            deleteKeyCode={null}
            disableKeyboardA11y
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.4} />
            <ViewportPortal>
              {guides.map((g) => (
                <div
                  key={g.axis}
                  className="docs-canvas-guide"
                  style={g.axis === "x" ? { left: g.at, top: g.from, height: g.to - g.from, width: 1 } : { top: g.at, left: g.from, width: g.to - g.from, height: 1 }}
                />
              ))}
            </ViewportPortal>
            {!readOnly && editing === null && selected.length > 0 && drag.current === null && (
              <SelectionBar ids={selected.map((n) => n.id)} around={boundsOf(selected.map((n) => ({ ...n.position, width: n.width ?? 0, height: n.height ?? 0 })))!} board={wrap}>
                <Swatches paper={texts.length === selected.length} value={selected[0].data.card.color ?? null} onPick={(c) => commit(setNodeColor(now(), selectedIds(), c))} />
                {texts.length > 0 && (
                  <>
                    <span className="docs-canvas-sep" />
                    <button aria-expanded={forms === "bar"} onClick={() => setForms(forms === "bar" ? null : "bar")}>
                      Shape
                    </button>
                    {forms === "bar" && (
                      <div className="docs-canvas-formpanel">
                        <FormGrid value={shapeOf(texts[0].data.card)} onPick={(s) => (setForms(null), commit(setShape(now(), selectedIds(), s)))} />
                      </div>
                    )}
                  </>
                )}
                <span className="docs-canvas-sep" />
                {selected.length > 1 && <button onClick={tidyUp}>Tidy up</button>}
                <button onClick={() => copyBy(taken(), 24)}>Duplicate</button>
                <button onClick={remove}>Delete</button>
              </SelectionBar>
            )}
          </ReactFlow>
        </BoardContext.Provider>
        {canvas.nodes.length === 0 && !readOnly && <p className="docs-canvas-empty">Double-click anywhere to add a sticky note.</p>}
        {forms === "tool" && tool === "shape" && (
          <div className="docs-canvas-formpanel tool">
            <FormGrid value={form} onPick={(f) => (setForm(f ?? "square"), setForms(null))} />
          </div>
        )}
        {!readOnly && <Tools tool={tool} pick={useTool} addFile={() => setAdding(true)} />}
        <Zoom fit={() => fitAll(200)} />
        {adding && <FilePicker self={path} close={() => (setAdding(false), wrap.current?.focus())} pick={(f) => (setAdding(false), fileCard(f, middle()))} />}
      </div>
    </div>
  );
}

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

const TOOLS: { id: Tool; name: string; key: string; d: string }[] = [
  { id: "select", name: "Select", key: "V", d: "M4 2l8 6-4 .8L6 13z" },
  { id: "hand", name: "Move around", key: "H", d: "M5 8V4.2a1 1 0 0 1 2 0V7V3a1 1 0 0 1 2 0v4V4a1 1 0 0 1 2 0v5c0 3-1.500 5-4 5-2 0-3-1-4.200-3.500L2.200 9a1 1 0 0 1 1.700-.9L5 9.500z" },
  { id: "sticky", name: "Sticky note", key: "S", d: "M3 3h10v6l-4 4H3zM13 9H9v4" },
  { id: "text", name: "Text card", key: "T", d: "M3.500 5V3.500h9V5M8 3.500v9M6.500 12.500h3" },
  { id: "shape", name: "Shape", key: "R", d: "M8 2l6 6-6 6-6-6z" },
  { id: "section", name: "Section", key: "F", d: "M2.500 5.500h11v8h-11zM2.500 3h5" },
  { id: "connector", name: "Connector", key: "C", d: "M3 13c0-6 10-4 10-10M10 5l3-2.500L15 5.500" },
];

function Tools({ tool, pick, addFile }: { tool: Tool; pick: (t: Tool) => void; addFile: () => void }) {
  return (
    <div className="docs-canvas-tools" role="toolbar" aria-label="Canvas tools">
      {TOOLS.map((t) => (
        <button key={t.id} aria-pressed={tool === t.id} aria-label={t.name} title={`${t.name} (${t.key})`} onClick={() => pick(t.id)}>
          <Icon d={t.d} />
        </button>
      ))}
      <span className="docs-canvas-sep" />
      <button aria-label="Add a file" title="Add a file (I)" onClick={addFile}>
        <Icon d="M4 2h5l3 3v9H4zM9 2v3h3M8 7.500v4M6 9.500h4" />
      </button>
    </div>
  );
}

/** The colours and actions over what is selected, kept inside the board. */
function SelectionBar({ ids, around, board, children }: { ids: string[]; around: Rect; board: RefObject<HTMLElement | null>; children: ReactNode }) {
  const { x, y, zoom } = useViewport();
  const el = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const now = { width: el.current?.offsetWidth ?? 0, height: el.current?.offsetHeight ?? 0 };
    if (now.width !== size.width || now.height !== size.height) setSize(now);
  });
  const box = { x: x + around.x * zoom, y: y + around.y * zoom, width: around.width * zoom, height: around.height * zoom };
  const { shift, below } = barAt(box, size, { width: board.current?.clientWidth ?? Infinity });
  return (
    <NodeToolbar nodeId={ids} isVisible position={below ? Position.Bottom : Position.Top} offset={14}>
      <div ref={el} className="docs-canvas-bar" style={{ position: "relative", left: shift }}>
        {children}
      </div>
    </NodeToolbar>
  );
}

function Zoom({ fit }: { fit: () => void }) {
  const flow = useReactFlow();
  const { zoom } = useViewport();
  return (
    <div className="docs-canvas-zoom">
      <button onClick={() => void flow.zoomOut({ duration: 120 })} aria-label="Zoom out">
        −
      </button>
      <button onClick={() => void flow.zoomTo(1, { duration: 200 })} title="Back to 100% (Shift+0)">
        {Math.round(zoom * 100)}%
      </button>
      <button onClick={() => void flow.zoomIn({ duration: 120 })} aria-label="Zoom in">
        +
      </button>
      <button onClick={fit} title="Show everything (Shift+1)">
        Fit
      </button>
    </div>
  );
}

const PICK_MAX = 50;

/** Pick a vault file to put on the board. */
function FilePicker({ self, close, pick }: { self: string; close: () => void; pick: (file: string) => void }) {
  const index = useDocsStore((s) => s.index);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = [...(index?.notes ?? []), ...(index?.files ?? [])].map((f) => f.path);
    return all.filter((p) => p !== self && p.toLowerCase().includes(q)).slice(0, PICK_MAX);
  }, [index, query, self]);
  return (
    <div className="docs-canvas-picker" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && close()}>
      <input
        autoFocus
        className="docs-search-input"
        placeholder="Add a file from your vault"
        value={query}
        onChange={(e) => (setQuery(e.target.value), setAt(0))}
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
          else if (e.key === "ArrowDown") setAt(Math.min(found.length - 1, at + 1));
          else if (e.key === "ArrowUp") setAt(Math.max(0, at - 1));
          else if (e.key === "Enter" && found[at]) pick(found[at]);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      <div className="docs-canvas-picks" role="listbox" aria-label="Files">
        {found.map((p, i) => (
          <button key={p} role="option" aria-selected={i === at} className={i === at ? "on" : ""} onClick={() => pick(p)}>
            {displayName(p)}
            <span className="docs-hit-folder">{folderOf(p)}</span>
          </button>
        ))}
        {found.length === 0 && <p className="docs-empty">No files match.</p>}
      </div>
    </div>
  );
}
