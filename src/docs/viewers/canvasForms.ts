// The outlines a text card can have, and where text goes in them. Pure. Ported from
// Midnight's boards (`crates/core/src/board.rs`, `Form`), the founder's own design tool, so
// names and proportions match it.

type P = readonly [number, number];
/** A point with the handles before and after it, all as parts of the box. */
type Bez = readonly [P, P, P];

export const FORMS = [
  ["square", "Square"], ["rounded", "Rounded rectangle"], ["ellipse", "Ellipse"], ["diamond", "Diamond"],
  ["triangle", "Triangle"], ["triangle-down", "Downward triangle"], ["pentagon", "Pentagon"],
  ["hexagon", "Hexagon"], ["octagon", "Octagon"], ["star", "Star"], ["plus", "Plus"],
  ["arrow-left", "Left arrow"], ["arrow-right", "Right arrow"], ["chevron", "Chevron"],
  ["parallelogram", "Parallelogram"], ["trapezoid", "Trapezoid"], ["cylinder", "Cylinder"],
  ["document", "Document"], ["speech", "Speech bubble"], ["parallelogram-left", "Left parallelogram"],
  ["queue", "Horizontal cylinder"], ["file", "File"], ["folder", "Folder"], ["documents", "Documents"],
  ["process", "Predefined process"], ["off-page", "Off-page connector"], ["trapezoid-down", "Manual operation"],
  ["manual-input", "Manual input"], ["storage", "Internal storage"], ["or", "Or"], ["junction", "Summing junction"],
] as const;

export type Form = (typeof FORMS)[number][0];

const NAMES: ReadonlySet<string> = new Set(FORMS.map((f) => f[0]));
export const isForm = (v: unknown): v is Form => typeof v === "string" && NAMES.has(v);

/** How far handles go for a quarter of an ellipse. */
const K = 0.5522848;

const CORNERS: Partial<Record<Form, readonly P[]>> = {
  square: [[0, 0], [1, 0], [1, 1], [0, 1]],
  diamond: [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
  triangle: [[0.5, 0], [1, 1], [0, 1]],
  "triangle-down": [[0, 0], [1, 0], [0.5, 1]],
  pentagon: [[0.5, 0], [1, 0.38], [0.81, 1], [0.19, 1], [0, 0.38]],
  hexagon: [[0.2, 0], [0.8, 0], [1, 0.5], [0.8, 1], [0.2, 1], [0, 0.5]],
  octagon: [[0.29, 0], [0.71, 0], [1, 0.29], [1, 0.71], [0.71, 1], [0.29, 1], [0, 0.71], [0, 0.29]],
  plus: [[0.33, 0], [0.67, 0], [0.67, 0.33], [1, 0.33], [1, 0.67], [0.67, 0.67], [0.67, 1], [0.33, 1], [0.33, 0.67], [0, 0.67], [0, 0.33], [0.33, 0.33]],
  "arrow-left": [[0, 0.5], [0.35, 0], [0.35, 0.22], [1, 0.22], [1, 0.78], [0.35, 0.78], [0.35, 1]],
  "arrow-right": [[1, 0.5], [0.65, 1], [0.65, 0.78], [0, 0.78], [0, 0.22], [0.65, 0.22], [0.65, 0]],
  chevron: [[0, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0, 1], [0.25, 0.5]],
  parallelogram: [[0.2, 0], [1, 0], [0.8, 1], [0, 1]],
  "parallelogram-left": [[0, 0], [0.8, 0], [1, 1], [0.2, 1]],
  trapezoid: [[0.2, 0], [0.8, 0], [1, 1], [0, 1]],
  "trapezoid-down": [[0, 0], [1, 0], [0.83, 1], [0.17, 1]],
  "off-page": [[0, 0], [1, 0], [1, 0.62], [0.5, 1], [0, 0.62]],
  "manual-input": [[0, 0], [1, 0.17], [1, 1], [0, 1]],
  process: [[0, 0], [1, 0], [1, 1], [0, 1]],
  storage: [[0, 0], [1, 0], [1, 1], [0, 1]],
  folder: [[0, 0], [0.54, 0], [0.6, 0.22], [1, 0.22], [1, 1], [0, 1]],
};

/** Lines drawn on a shape, over its fill. */
const LINES: Partial<Record<Form, readonly (readonly P[])[]>> = {
  folder: [[[0, 0.22], [0.6, 0.22]]],
  process: [[[0.15, 0], [0.15, 1]], [[0.85, 0], [0.85, 1]]],
  storage: [[[0.17, 0], [0.17, 1]], [[0.17, 0.2], [1, 0.2]]],
  or: [[[0.5, 0], [0.5, 1]], [[0, 0.5], [1, 0.5]]],
  junction: [[[0.1464466, 0.1464466], [0.8535534, 0.8535534]], [[0.8535534, 0.1464466], [0.1464466, 0.8535534]]],
  documents: [[[0.1, 0.8], [0.1, 0.12], [0.9, 0.12]]],
};

/** The parts of the box at the left, top, right and bottom that are not for writing in. */
const MARGINS: Partial<Record<Form, readonly [number, number, number, number]>> = {
  ellipse: [0.14, 0.14, 0.14, 0.14],
  or: [0.14, 0.14, 0.14, 0.14],
  junction: [0.14, 0.14, 0.14, 0.14],
  diamond: [0.22, 0.22, 0.22, 0.22],
  triangle: [0.24, 0.45, 0.24, 0.03],
  "triangle-down": [0.24, 0.03, 0.24, 0.45],
  pentagon: [0.12, 0.25, 0.12, 0.03],
  hexagon: [0.1, 0, 0.1, 0],
  octagon: [0.08, 0.08, 0.08, 0.08],
  star: [0.27, 0.3, 0.27, 0.25],
  plus: [0.05, 0.33, 0.05, 0.33],
  "arrow-left": [0.15, 0.22, 0, 0.22],
  "arrow-right": [0, 0.22, 0.15, 0.22],
  chevron: [0.22, 0, 0.18, 0],
  parallelogram: [0.17, 0, 0.17, 0],
  "parallelogram-left": [0.17, 0, 0.17, 0],
  trapezoid: [0.17, 0, 0.17, 0],
  "trapezoid-down": [0.17, 0, 0.17, 0],
  cylinder: [0, 0.24, 0, 0.1],
  document: [0, 0, 0, 0.18],
  speech: [0, 0, 0, 0.2],
  queue: [0.1, 0, 0.24, 0],
  file: [0, 0, 0.2, 0],
  folder: [0, 0.22, 0, 0],
  documents: [0.1, 0.12, 0, 0.2],
  process: [0.15, 0, 0.15, 0],
  "off-page": [0, 0, 0, 0.3],
  "manual-input": [0, 0.17, 0, 0],
  storage: [0.17, 0.2, 0, 0],
};

export const marginsOf = (form: Form): readonly [number, number, number, number] => MARGINS[form] ?? [0, 0, 0, 0];

const corner = (p: P): Bez => [p, p, p];

function ellipse(): Bez[] {
  const k = K / 2;
  return [
    [[0.5, 0], [0.5 - k, 0], [0.5 + k, 0]],
    [[1, 0.5], [1, 0.5 - k], [1, 0.5 + k]],
    [[0.5, 1], [0.5 + k, 1], [0.5 - k, 1]],
    [[0, 0.5], [0, 0.5 + k], [0, 0.5 - k]],
  ];
}

function star(): P[] {
  const points = Array.from({ length: 10 }, (_, i): P => {
    const turn = (i / 10) * Math.PI * 2;
    const reach = i % 2 === 1 ? 0.5 : 1;
    return [Math.sin(turn) * reach, -Math.cos(turn) * reach];
  });
  // A star in a circle does not reach the sides and bottom of its box.
  const fit = (axis: 0 | 1) => {
    const all = points.map((p) => p[axis]);
    const lo = Math.min(...all);
    return (v: number) => (v - lo) / (Math.max(...all) - lo);
  };
  const x = fit(0);
  const y = fit(1);
  return points.map(([a, b]) => [x(a), y(b)]);
}

/** Corners rounded by up to `radius` pixels, in the units of the points. */
function soften(points: readonly P[], radius: number, keep: (i: number) => boolean = () => false): Bez[] {
  const out: Bez[] = [];
  points.forEach((p, i) => {
    if (keep(i)) return void out.push(corner(p));
    const near = (q: P, part: number): P => {
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const length = Math.max(Math.hypot(dx, dy), 1e-6);
      const reach = (Math.min(radius, length / 2) * part) / length;
      return [p[0] + dx * reach, p[1] + dy * reach];
    };
    const before = points[(i + points.length - 1) % points.length];
    const after = points[(i + 1) % points.length];
    const start = near(before, 1);
    const end = near(after, 1);
    out.push([start, start, near(before, 1 - K)], [end, near(after, 1 - K), end]);
  });
  return out;
}

interface Outline {
  edge: Bez[];
  /** Curves or lines over the fill. */
  over: { points: Bez[] }[];
}

/** The outline in pixels of a `w` by `h` box. */
function outline(form: Form, w: number, h: number): Outline {
  const at = ([x, y]: P): P => [x * w, y * h];
  const scale = (b: Bez): Bez => [at(b[0]), at(b[1]), at(b[2])];
  const over = (LINES[form] ?? []).map((l) => ({ points: l.map((p) => scale(corner(p))) }));
  const plain = CORNERS[form];
  if (plain) return { edge: plain.map((p) => scale(corner(p))), over };
  switch (form) {
    case "rounded":
      return { edge: soften(CORNERS.square!.map(at), Math.min(16, w / 2, h / 2)), over };
    case "star":
      return { edge: star().map((p) => scale(corner(p))), over };
    case "cylinder":
    case "queue": {
      // The second lies on its side, with the lid at the right.
      const way = ([x, y]: P): P => (form === "queue" ? [1 - y, x] : [x, y]);
      const c = (a: P, b: P, d: P): Bez => scale([way(a), way(b), way(d)]);
      const r = 0.12;
      const kx = K / 2;
      const ky = r * K;
      return {
        edge: [
          c([0, r], [0, r], [0, r - ky]), c([0.5, 0], [0.5 - kx, 0], [0.5 + kx, 0]),
          c([1, r], [1, r - ky], [1, r]), c([1, 1 - r], [1, 1 - r], [1, 1 - r + ky]),
          c([0.5, 1], [0.5 + kx, 1], [0.5 - kx, 1]), c([0, 1 - r], [0, 1 - r + ky], [0, 1 - r]),
        ],
        over: [{ points: [c([0, r], [0, r], [0, r + ky]), c([0.5, 2 * r], [0.5 - kx, 2 * r], [0.5 + kx, 2 * r]), c([1, r], [1, r + ky], [1, r])] }],
      };
    }
    case "document":
      return {
        edge: ([corner([0, 0]), corner([1, 0]), [[1, 0.88], [1, 0.88], [0.75, 0.7]], [[0.5, 0.88], [0.65, 0.8], [0.35, 0.97]], [[0, 0.88], [0.2, 1.08], [0, 0.88]]] as Bez[]).map(scale),
        over,
      };
    case "documents": {
      const on = ([x, y]: P): P => [0.1 + 0.9 * x, 0.12 + 0.88 * y];
      const c = (a: P, b: P, d: P): Bez => [on(a), on(b), on(d)];
      return {
        edge: [
          corner([0, 0]), corner([0.9, 0]), corner([0.9, 0.12]), corner([1, 0.12]),
          c([1, 0.88], [1, 0.88], [0.75, 0.7]), c([0.5, 0.88], [0.65, 0.8], [0.35, 0.97]), c([0, 0.88], [0.2, 1.08], [0, 0.88]),
          corner([0.1, 0.8]), corner([0, 0.78]),
        ].map(scale),
        over,
      };
    }
    case "file": {
      const fold = Math.min(w, h) * 0.3;
      const px = (points: P[]) => points.map(corner);
      return {
        edge: px([[0, 0], [w - fold, 0], [w, fold], [w, h], [0, h]]),
        over: [{ points: px([[w - fold, 0], [w - fold, fold], [w, fold]]) }],
      };
    }
    case "speech":
      // The tail keeps its point.
      return {
        edge: soften(([[0, 0], [1, 0], [1, 0.8], [0.4, 0.8], [0.2, 1], [0.2, 0.8], [0, 0.8]] as P[]).map(at), Math.min(12, w / 5, h / 5), (i) => i >= 3 && i <= 5),
        over,
      };
    default:
      // ellipse, or, junction
      return { edge: ellipse().map(scale), over };
  }
}

const n = (v: number) => String(Math.round(v * 100) / 100);
const same = (a: P, b: P) => a[0] === b[0] && a[1] === b[1];

function draw(points: readonly Bez[], closed: boolean): string {
  let d = `M${n(points[0][0][0])} ${n(points[0][0][1])}`;
  const to = (a: Bez, b: Bez) => {
    if (same(a[2], a[0]) && same(b[1], b[0])) d += `L${n(b[0][0])} ${n(b[0][1])}`;
    else d += `C${[a[2], b[1], b[0]].map((p) => `${n(p[0])} ${n(p[1])}`).join(" ")}`;
  };
  for (let i = 1; i < points.length; i++) to(points[i - 1], points[i]);
  if (closed) {
    to(points[points.length - 1], points[0]);
    d += "Z";
  }
  return d;
}

/** A shape is drawn small in a box this size, or its rounded corners would make a circle. */
export const ICON = 44;

/** The SVG paths of a shape in a box: what is filled, and the lines over it. */
export function formPaths(form: Form, w: number, h: number): { edge: string; over: string[] } {
  const o = outline(form, w, h);
  return { edge: draw(o.edge, true), over: o.over.map((l) => draw(l.points, false)) };
}

const STEPS = 8;

/** The outline as straight pieces, for where a connector meets it. */
export function formEdge(form: Form, w: number, h: number): P[] {
  const pts = outline(form, w, h).edge;
  const out: P[] = [];
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length];
    out.push(a[0]);
    if (same(a[2], a[0]) && same(b[1], b[0])) return;
    for (let s = 1; s < STEPS; s++) {
      const t = s / STEPS;
      const u = 1 - t;
      const mix = (k: 0 | 1) => u * u * u * a[0][k] + 3 * u * u * t * a[2][k] + 3 * u * t * t * b[1][k] + t * t * t * b[0][k];
      out.push([mix(0), mix(1)]);
    }
  });
  return out;
}
