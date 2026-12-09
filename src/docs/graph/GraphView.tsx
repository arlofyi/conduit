import { explain, tellError } from "../../tell";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../../store";
import { useDocsStore } from "../docsStore";
import { asOf, buildGraph, colourFor, compileGroups, replayTimes, type GNode, type Graph } from "./build";
import { GraphPanel } from "./GraphPanel";
import { GraphRenderer, type Palette } from "./GraphRenderer";
import { fit, nodeAt, toWorld, zoomAbout } from "./hit";
import { neighbourhood } from "./local";
import { forceParams, fromObsidian } from "./settings";
import type { FromSim, ToSim } from "./sim.worker";

/** A press that moves less than this is a click, not a drag. */
const CLICK_SLOP = 4;
/** A replay takes about this many steps, however many notes there are. */
const REPLAY_STEPS = 140;
const REPLAY_STEP_MS = 45;
/** The longest a change waits to be drawn when the webview is giving no frames. */
const DRAW_LATEST_MS = 120;

function fail(e: unknown): void {
  tellError(explain("finish that in your vault", e, "docs"));
}

function paletteOf(el: HTMLElement): Palette {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    node: v("--text-mid", "#968d86"),
    unresolved: v("--text-dim", "#5e574f"),
    tag: v("--green", "#88b07c"),
    attachment: v("--amber", "#c2a063"),
    edge: v("--text-dim", "#5e574f"),
    text: v("--text-bright", "#ece8e4"),
    halo: v("--panel-bg", "#151110"),
    accent: v("--accent", "#ce8a6e"),
  };
}

type Press =
  | { kind: "pan"; sx: number; sy: number; vx: number; vy: number; moved: boolean }
  | { kind: "node"; i: number; sx: number; sy: number; moved: boolean };

/**
 * The vault as a graph: every note, or one note's neighbourhood when `note` is given.
 * The layout runs in a worker and this only draws what it is sent; hidden, it is paused.
 */
export function GraphView({ note, visible, compact = false }: { note: string | null; visible: boolean; compact?: boolean }) {
  const index = useDocsStore((s) => s.index);
  const vaultGraph = useDocsStore((s) => s.settings?.graph);
  const stored = useDocsStore((s) => s.graphSettings);
  const local = useDocsStore((s) => s.localGraph);
  const setStored = useDocsStore((s) => s.setGraphSettings);
  const setLocal = useDocsStore((s) => s.setLocalGraph);

  const settings = useMemo(() => stored ?? fromObsidian(vaultGraph), [stored, vaultGraph]);
  const [cutoff, setCutoff] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; node: GNode } | null>(null);
  const [count, setCount] = useState(0);

  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<GraphRenderer | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const revRef = useRef(0);
  const pendingRef = useRef<{ rev: number; graph: Graph; colours: (string | null)[] } | null>(null);
  const shownRef = useRef<Graph>({ nodes: [], edges: [] });
  const touchedRef = useRef(false);
  const pressRef = useRef<Press | null>(null);
  const frameRef = useRef(0);
  const lateRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sizeRef = useRef({ w: 0, h: 0 });

  const graph = useMemo(() => {
    if (!index) return { nodes: [], edges: [] };
    const { showTags, showAttachments, existingOnly, showOrphans, query } = settings;
    if (note === null) return buildGraph(index, { showTags, showAttachments, existingOnly, showOrphans, query });
    // A note's own graph is not narrowed by the big graph's search or its orphan switch.
    return neighbourhood(buildGraph(index, { showTags, showAttachments, existingOnly, showOrphans: true, query: "" }), note, local);
  }, [index, note, local, settings.showTags, settings.showAttachments, settings.existingOnly, settings.showOrphans, settings.query]);

  const shown = useMemo(() => (cutoff === null ? graph : asOf(graph, cutoff)), [graph, cutoff]);
  const colours = useMemo(() => {
    const groups = compileGroups(settings.groups);
    return shown.nodes.map((n) => colourFor(n, groups));
  }, [shown, settings.groups]);
  const params = useMemo(
    () => forceParams(settings),
    [settings.centreForce, settings.repelForce, settings.linkForce, settings.linkDistance],
  );

  const send = (m: ToSim) => workerRef.current?.postMessage(m);

  const invalidate = useCallback(() => {
    if (frameRef.current) return;
    // Drawn on the next frame, or shortly after if no frame comes: a webview that is
    // covered by another window stops giving frames, and the graph must not stay blank
    // (or stale) until it is uncovered.
    const run = () => {
      if (!frameRef.current) return;
      cancelAnimationFrame(frameRef.current);
      clearTimeout(lateRef.current);
      frameRef.current = 0;
      rendererRef.current?.draw();
    };
    frameRef.current = requestAnimationFrame(run);
    lateRef.current = setTimeout(run, DRAW_LATEST_MS);
  }, []);

  // The canvas, the renderer and the worker live as long as this view does.
  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const renderer = new GraphRenderer(canvas, paletteOf(host));
    rendererRef.current = renderer;
    const worker = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    worker.onmessage = (e: MessageEvent<FromSim>) => {
      const m = e.data;
      if (m.rev !== revRef.current) return; // positions for a graph that has been replaced
      const pending = pendingRef.current;
      if (pending && pending.rev === m.rev) {
        // The new graph is drawn from the first positions that are in ITS order.
        renderer.setGraph(pending.graph, pending.colours);
        shownRef.current = pending.graph;
        pendingRef.current = null;
        setCount(pending.graph.nodes.length);
      }
      if (!renderer.setPositions(m.positions)) return;
      if (!touchedRef.current) renderer.view = fit(m.positions, sizeRef.current.w, sizeRef.current.h);
      canvas.dataset.idle = String(m.idle);
      invalidate();
    };
    const observer = new ResizeObserver(() => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w === 0 || h === 0) return;
      sizeRef.current = { w, h };
      renderer.resize(w, h, window.devicePixelRatio || 1);
      if (!touchedRef.current) renderer.view = fit(renderer.current, w, h);
      renderer.draw();
    });
    observer.observe(host);
    // For the end-to-end test: where a node is on the screen.
    (canvas as unknown as { nodeScreen?: (id: string) => [number, number] | null }).nodeScreen = (id) => {
      const i = shownRef.current.nodes.findIndex((n) => n.id === id);
      if (i < 0 || renderer.current.length <= i * 2 + 1) return null;
      const box = canvas.getBoundingClientRect();
      const v = renderer.view;
      return [box.left + renderer.current[i * 2] * v.k + v.x, box.top + renderer.current[i * 2 + 1] * v.k + v.y];
    };
    return () => {
      observer.disconnect();
      worker.terminate();
      workerRef.current = null;
      rendererRef.current = null;
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
      clearTimeout(lateRef.current);
      frameRef.current = 0;
    };
  }, [invalidate]);

  // A new graph (the vault changed, a filter moved, a replay step): the layout keeps every
  // node it already placed, so nothing jumps.
  useEffect(() => {
    const rev = ++revRef.current;
    pendingRef.current = { rev, graph: shown, colours };
    const links: number[] = [];
    for (const e of shown.edges) links.push(e.source, e.target);
    send({ type: "set", rev, input: { ids: shown.nodes.map((n) => n.id), links }, params });
    // `params` has its own effect; a change to it alone must not resend the graph.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, colours]);

  useEffect(() => {
    send({ type: "params", params });
  }, [params]);

  useEffect(() => {
    const r = rendererRef.current;
    if (!r) return;
    r.options = {
      arrows: settings.arrows,
      nodeSize: settings.nodeSize,
      linkThickness: settings.linkThickness,
      // The small graph beside a note is always zoomed out; its names show regardless.
      textFade: compact ? 3 : settings.textFade,
      centre: note === null ? -1 : shownRef.current.nodes.findIndex((n) => n.id === note),
    };
    invalidate();
  }, [settings.arrows, settings.nodeSize, settings.linkThickness, settings.textFade, compact, note, count, invalidate]);

  // Hidden, the layout stops; shown again, the colours are read again (the theme may have
  // changed meanwhile).
  useEffect(() => {
    send({ type: "pause", paused: !visible });
    if (visible && hostRef.current && rendererRef.current) {
      rendererRef.current.palette = paletteOf(hostRef.current);
      invalidate();
    }
  }, [visible, invalidate]);

  // The replay: the graph as it grew, note by note.
  const replay = () => {
    const times = replayTimes(graph);
    if (times.length < 2 || times[0] === times[times.length - 1]) {
      useStore.getState().pushToast("These notes have no creation times to replay.");
      return;
    }
    touchedRef.current = false;
    const stride = Math.max(1, Math.ceil(times.length / REPLAY_STEPS));
    let at = 0;
    setCutoff(times[0]);
    const timer = setInterval(() => {
      at += stride;
      if (at >= times.length) {
        clearInterval(timer);
        replayRef.current = null;
        setCutoff(null);
      } else setCutoff(times[at]);
    }, REPLAY_STEP_MS);
    replayRef.current = timer;
  };
  const replayRef = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => void (replayRef.current && clearInterval(replayRef.current)), []);

  const local2 = (e: { clientX: number; clientY: number }): [number, number] => {
    const box = canvasRef.current?.getBoundingClientRect();
    return box ? [e.clientX - box.left, e.clientY - box.top] : [0, 0];
  };

  const under = (sx: number, sy: number): number => {
    const r = rendererRef.current;
    if (!r) return -1;
    const [wx, wy] = toWorld(r.view, sx, sy);
    return nodeAt(r.current, r.radius, wx, wy, 5 / r.view.k);
  };

  const openNode = async (node: GNode, newTab: boolean) => {
    const docs = useDocsStore.getState();
    try {
      if (node.kind === "tag") docs.search(node.label);
      else if (node.path !== null) docs.open(node.path, null, { newTab });
      else if (node.target !== null) {
        // A note that is linked to but not written yet: make it, as a click on the link does.
        const made = await invoke<string>("vault_create_named", { name: node.target, activeNote: note });
        docs.open(made, null, { newTab });
      }
    } catch (e) {
      fail(e);
    }
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    setMenu(null);
    const r = rendererRef.current;
    if (!r) return;
    const [sx, sy] = local2(e);
    const i = under(sx, sy);
    pressRef.current = i >= 0 ? { kind: "node", i, sx, sy, moved: false } : { kind: "pan", sx, sy, vx: r.view.x, vy: r.view.y, moved: false };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // A pointer that cannot be captured still drags while it stays over the canvas.
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = rendererRef.current;
    if (!r) return;
    const [sx, sy] = local2(e);
    const press = pressRef.current;
    if (!press) {
      const i = under(sx, sy);
      if (i !== r.hover) {
        r.hover = i;
        e.currentTarget.style.cursor = i >= 0 ? "pointer" : "grab";
        invalidate();
      }
      return;
    }
    if (!press.moved && Math.hypot(sx - press.sx, sy - press.sy) < CLICK_SLOP) return;
    press.moved = true;
    touchedRef.current = true;
    if (press.kind === "pan") {
      r.view = { ...r.view, x: press.vx + sx - press.sx, y: press.vy + sy - press.sy };
      invalidate();
    } else {
      const [wx, wy] = toWorld(r.view, sx, sy);
      send({ type: "pin", i: press.i, x: wx, y: wy });
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const press = pressRef.current;
    pressRef.current = null;
    if (!press) return;
    if (press.kind === "node") {
      if (press.moved) send({ type: "release", i: press.i });
      else {
        const node = shownRef.current.nodes[press.i];
        if (node) void openNode(node, e.metaKey || e.ctrlKey);
      }
    }
  };

  // Not React's `onWheel`: that listener is passive, and the page must not scroll or zoom.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      const r = rendererRef.current;
      if (!r) return;
      e.preventDefault();
      touchedRef.current = true;
      const box = canvas.getBoundingClientRect();
      // A pinch arrives as a wheel with ctrl held, in much smaller steps.
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0018));
      r.view = zoomAbout(r.view, e.clientX - box.left, e.clientY - box.top, factor);
      invalidate();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [invalidate]);

  const onContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const [sx, sy] = local2(e);
    const node = shownRef.current.nodes[under(sx, sy)];
    setMenu(node ? { x: e.clientX, y: e.clientY, node } : null);
  };

  const refit = () => {
    const r = rendererRef.current;
    if (!r) return;
    touchedRef.current = false;
    r.view = fit(r.current, sizeRef.current.w, sizeRef.current.h);
    invalidate();
  };

  return (
    <div className={`docs-graph${compact ? " compact" : ""}`} style={visible ? undefined : { display: "none" }}>
      <div className="docs-graph-stage" ref={hostRef}>
        <canvas
          ref={canvasRef}
          className="docs-graph-canvas"
          data-nodes={count}
          aria-label={note === null ? "Graph of the vault" : "Graph of this note's links"}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => (pressRef.current = null)}
          onPointerLeave={() => {
            const r = rendererRef.current;
            if (r && r.hover !== -1 && !pressRef.current) {
              r.hover = -1;
              invalidate();
            }
          }}
          onDoubleClick={refit}
          onContextMenu={onContextMenu}
        />
        {index !== null && count === 0 && pendingRef.current === null && (
          <p className="docs-graph-empty">{note === null ? "No notes match these filters." : "This note has no links yet."}</p>
        )}
      </div>
      {!compact && (
        <GraphPanel
          settings={settings}
          changed={stored !== null}
          onChange={setStored}
          onReset={() => setStored(null)}
          local={note === null ? null : local}
          onLocal={setLocal}
          onReplay={replay}
          replaying={cutoff !== null}
          count={count}
        />
      )}
      {menu && (
        <div className="docs-menu" style={{ left: menu.x, top: menu.y }} onMouseLeave={() => setMenu(null)}>
          <button onClick={() => (setMenu(null), void openNode(menu.node, false))}>
            {menu.node.kind === "tag" ? "Search this tag" : menu.node.kind === "unresolved" ? "Create this note" : "Open"}
          </button>
          {menu.node.path !== null && (
            <>
              <button onClick={() => (setMenu(null), void openNode(menu.node, true))}>Open in new tab</button>
              <button
                onClick={() => {
                  const docs = useDocsStore.getState();
                  setMenu(null);
                  docs.setLeftTab("files");
                  if (menu.node.path !== null) docs.reveal(menu.node.path);
                }}
              >
                Show in the file list
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
