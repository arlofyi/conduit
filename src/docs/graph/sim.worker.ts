/// <reference lib="webworker" />
// The graph's layout, off the main thread: that thread carries terminal keystrokes, and a
// large vault's simulation must never be felt there. This file is only the message loop;
// the layout itself is `sim.ts`.

import { Sim, type SimInput } from "./sim";
import type { ForceParams } from "./settings";

export type ToSim =
  | { type: "set"; rev: number; input: SimInput; params: ForceParams }
  | { type: "params"; params: ForceParams }
  | { type: "pin"; i: number; x: number; y: number }
  | { type: "release"; i: number }
  | { type: "reheat" }
  | { type: "pause"; paused: boolean };

export type FromSim = { type: "tick"; rev: number; positions: Float32Array; idle: boolean };

/** One frame. The layout gets most of it; the rest is left for messages to arrive. */
const FRAME_MS = 16;
const BUDGET_MS = 10;
const STEPS_PER_FRAME = 2;

const sim = new Sim();
let rev = 0;
let paused = false;
let timer: ReturnType<typeof setTimeout> | null = null;

function post(): void {
  const positions = sim.positions();
  const message: FromSim = { type: "tick", rev, positions, idle: sim.idle };
  (self as DedicatedWorkerGlobalScope).postMessage(message, [positions.buffer]);
}

function frame(): void {
  timer = null;
  if (paused) return;
  // A few steps a frame, so a small vault is seen settling instead of snapping into place;
  // the time limit is what keeps a large one from holding the worker.
  const until = performance.now() + BUDGET_MS;
  let steps = 0;
  do sim.tick(1);
  while (++steps < STEPS_PER_FRAME && !sim.idle && performance.now() < until);
  post();
  if (!sim.idle) timer = setTimeout(frame, FRAME_MS);
}

function wake(): void {
  if (timer === null && !paused) timer = setTimeout(frame, 0);
}

self.onmessage = (e: MessageEvent<ToSim>) => {
  const m = e.data;
  switch (m.type) {
    case "set":
      rev = m.rev;
      sim.set(m.input, m.params);
      // Always answer a `set`, settled or not: the drawing side needs positions in the
      // new order before it can draw the new graph.
      post();
      break;
    case "params":
      sim.params(m.params);
      sim.reheat();
      break;
    case "pin":
      sim.pin(m.i, m.x, m.y);
      break;
    case "release":
      sim.release(m.i);
      break;
    case "reheat":
      sim.reheat();
      break;
    case "pause":
      paused = m.paused;
      break;
  }
  wake();
};
