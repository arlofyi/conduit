// The graph's settings: the same four groups Obsidian has, the values a vault's own
// `.obsidian/graph.json` starts them at, and what they mean to the layout. Pure.
//
// Conduit reads `graph.json` and never writes it; changes are kept per machine.

import type { Group } from "./build";
import type { LocalOptions } from "./local";

export interface GraphSettings {
  query: string;
  showTags: boolean;
  showAttachments: boolean;
  existingOnly: boolean;
  showOrphans: boolean;
  groups: Group[];
  arrows: boolean;
  /** -3 to 3. Higher shows labels sooner while zooming in. */
  textFade: number;
  /** 0.1 to 5. */
  nodeSize: number;
  /** 0.1 to 5. */
  linkThickness: number;
  /** 0 to 1. */
  centreForce: number;
  /** 0 to 20. */
  repelForce: number;
  /** 0 to 1. */
  linkForce: number;
  /** 30 to 500. */
  linkDistance: number;
}

/** Obsidian's own defaults. */
export const DEFAULT_SETTINGS: GraphSettings = {
  query: "",
  showTags: false,
  showAttachments: false,
  existingOnly: false,
  showOrphans: true,
  groups: [],
  arrows: false,
  textFade: 0,
  nodeSize: 1,
  linkThickness: 1,
  centreForce: 0.52,
  repelForce: 10,
  linkForce: 1,
  linkDistance: 250,
};

export const DEFAULT_LOCAL: LocalOptions = { depth: 1, incoming: true, outgoing: true, neighbourLinks: true };

export const RANGES = {
  textFade: [-3, 3],
  nodeSize: [0.1, 5],
  linkThickness: [0.1, 5],
  centreForce: [0, 1],
  repelForce: [0, 20],
  linkForce: [0, 1],
  linkDistance: [30, 500],
} as const;

type Ranged = keyof typeof RANGES;

function num(v: unknown, key: Ranged, fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  const [lo, hi] = RANGES[key];
  return Math.min(hi, Math.max(lo, v));
}

const bool = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback);

const HEX = /^#[0-9a-f]{6}$/i;

function groupsOf(v: unknown): Group[] {
  if (!Array.isArray(v)) return [];
  const out: Group[] = [];
  for (const g of v) {
    if (!g || typeof g !== "object") continue;
    const { query, color, colour } = g as { query?: unknown; color?: unknown; colour?: unknown };
    if (typeof query !== "string") continue;
    // Obsidian keeps a colour as `{ a, rgb }` with `rgb` one integer; Conduit as `#rrggbb`.
    const rgb = (color as { rgb?: unknown } | undefined)?.rgb;
    if (typeof rgb === "number" && Number.isInteger(rgb) && rgb >= 0 && rgb <= 0xffffff) {
      out.push({ query, colour: `#${rgb.toString(16).padStart(6, "0")}` });
    } else if (typeof colour === "string" && HEX.test(colour)) {
      out.push({ query, colour: colour.toLowerCase() });
    }
  }
  return out;
}

/**
 * A vault's `graph.json`. Every field is optional and a field of the wrong type falls back
 * by itself, so one odd value never costs the rest.
 */
export function fromObsidian(json: unknown): GraphSettings {
  const d = DEFAULT_SETTINGS;
  if (!json || typeof json !== "object" || Array.isArray(json)) return { ...d };
  const j = json as Record<string, unknown>;
  return {
    query: typeof j.search === "string" ? j.search : d.query,
    showTags: bool(j.showTags, d.showTags),
    showAttachments: bool(j.showAttachments, d.showAttachments),
    existingOnly: bool(j.hideUnresolved, d.existingOnly),
    showOrphans: bool(j.showOrphans, d.showOrphans),
    groups: groupsOf(j.colorGroups),
    arrows: bool(j.showArrow, d.arrows),
    textFade: num(j.textFadeMultiplier, "textFade", d.textFade),
    nodeSize: num(j.nodeSizeMultiplier, "nodeSize", d.nodeSize),
    linkThickness: num(j.lineSizeMultiplier, "linkThickness", d.linkThickness),
    centreForce: num(j.centerStrength, "centreForce", d.centreForce),
    repelForce: num(j.repelStrength, "repelForce", d.repelForce),
    linkForce: num(j.linkStrength, "linkForce", d.linkForce),
    linkDistance: num(j.linkDistance, "linkDistance", d.linkDistance),
  };
}

/** What Conduit stored for this vault, checked field by field over `base`. */
export function fromStored(stored: unknown, base: GraphSettings): GraphSettings {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return base;
  const s = stored as Record<string, unknown>;
  return {
    query: typeof s.query === "string" ? s.query : base.query,
    showTags: bool(s.showTags, base.showTags),
    showAttachments: bool(s.showAttachments, base.showAttachments),
    existingOnly: bool(s.existingOnly, base.existingOnly),
    showOrphans: bool(s.showOrphans, base.showOrphans),
    groups: Array.isArray(s.groups) ? groupsOf(s.groups) : base.groups,
    arrows: bool(s.arrows, base.arrows),
    textFade: num(s.textFade, "textFade", base.textFade),
    nodeSize: num(s.nodeSize, "nodeSize", base.nodeSize),
    linkThickness: num(s.linkThickness, "linkThickness", base.linkThickness),
    centreForce: num(s.centreForce, "centreForce", base.centreForce),
    repelForce: num(s.repelForce, "repelForce", base.repelForce),
    linkForce: num(s.linkForce, "linkForce", base.linkForce),
    linkDistance: num(s.linkDistance, "linkDistance", base.linkDistance),
  };
}

export function localFromStored(stored: unknown): LocalOptions {
  const d = DEFAULT_LOCAL;
  if (!stored || typeof stored !== "object") return { ...d };
  const s = stored as Record<string, unknown>;
  const depth = typeof s.depth === "number" && Number.isFinite(s.depth) ? Math.min(5, Math.max(1, Math.round(s.depth))) : d.depth;
  return {
    depth,
    incoming: bool(s.incoming, d.incoming),
    outgoing: bool(s.outgoing, d.outgoing),
    neighbourLinks: bool(s.neighbourLinks, d.neighbourLinks),
  };
}

export interface ForceParams {
  /** Pull of every node toward the middle (`forceX`/`forceY` strength). */
  centre: number;
  /** `forceManyBody` strength; negative pushes nodes apart. */
  charge: number;
  /** `forceLink` strength, 0 to 1. */
  link: number;
  /** `forceLink` distance, in world units (one unit is one pixel at zoom 1). */
  distance: number;
}

// Obsidian's sliders are in its own units. These turn them into d3-force numbers that give
// the same feel on the same vault; they are not Obsidian's own constants.

/** Obsidian's link distance is about four times the gap it draws between two linked notes. */
const DISTANCE_SCALE = 0.25;
/** Repel 10 (Obsidian's default) spreads a hub's notes without flinging orphans away. */
const CHARGE_PER_REPEL = -28;
/** The pull to the middle is gentle: at 1 the graph is a tight ball, at 0 it drifts. */
const CENTRE_SCALE = 0.16;
/** Link 1 is a firm spring; d3's default (1 / degree) is too soft for a hub. */
const LINK_SCALE = 0.7;

export function forceParams(s: GraphSettings): ForceParams {
  return {
    centre: s.centreForce * CENTRE_SCALE,
    charge: s.repelForce * CHARGE_PER_REPEL,
    link: s.linkForce * LINK_SCALE,
    distance: s.linkDistance * DISTANCE_SCALE,
  };
}

/** A node's radius in world units: it grows with its links, slowly. */
export function nodeRadius(degree: number, nodeSize: number): number {
  return (3 + Math.sqrt(degree) * 1.4) * nodeSize;
}

/**
 * How visible a label is (0 to 1) at a zoom level. Text fade moves the zoom at which
 * labels appear: each step halves or doubles it.
 */
export function labelAlpha(zoom: number, textFade: number): number {
  const threshold = 1.1 * Math.pow(2, -textFade);
  return Math.min(1, Math.max(0, (zoom - threshold * 0.6) / (threshold * 0.4)));
}
