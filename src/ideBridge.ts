// Pure helpers for the Conduit-as-IDE bridge (2026-09-23 spec): the editor-context
// shape pushed down to Rust, and the pending-diff queue the DiffReviewOverlay renders.
// Importable WITHOUT store.ts on purpose — the node-env vitest can't touch a module
// that reads localStorage at import time (same rule as usageRows.ts).
import type { Drafts } from "./drafts";

/** Selection in claude's own `selection_changed` shape — built here once so the Rust
 * side forwards it verbatim and never remaps fields. Lines/characters are 0-based
 * (Monaco is 1-based; the caller converts). */
export type IdeSelection = {
  text: string;
  filePath: string;
  fileUrl: string;
  selection: {
    start: { line: number; character: number };
    end: { line: number; character: number };
    isEmpty: boolean;
  };
};

export type IdeEditorContext = {
  activeFile: string | null;
  selection: IdeSelection | null;
  openFiles: { path: string; label: string; languageId: string; active: boolean }[];
};

/** The read-tool cache Rust answers `getOpenEditors`/`getCurrentSelection` from. No
 * diagnostics: those come from the checker cache (`ide_diagnostics.rs`), never from
 * Monaco's markers -- which are now drawn FROM that cache, and echoing them back would
 * be a loop. */
export function buildEditorContext(args: {
  openPaths: { path: string; language: string; active: boolean }[];
  selection: IdeSelection | null;
}): IdeEditorContext {
  const openFiles = args.openPaths.map((f) => ({
    path: f.path,
    label: f.path.split("/").pop() ?? f.path,
    languageId: f.language,
    active: f.active,
  }));
  return {
    activeFile: openFiles.find((f) => f.active)?.path ?? null,
    selection: args.selection,
    openFiles,
  };
}

/** The minimal layout shape the routing needs, so this module stays store-free. */
export type RoutingLayout = {
  activeGroupId?: string | null;
  groups: { id: string; activeRef: string | null; tabs: { kind: string; ref: string }[] }[];
};

/** Which session the user is "looking at" in a project's layout: the active group's
 * active session tab, else any group's active session tab, else any session tab (the
 * active group first). Both the editor selection (`ide_selection`) and an explicit
 * "Send selection to Claude" go here -- one claude, never a guess across sessions. */
export function ideTargetSession(layout: RoutingLayout | undefined): string | null {
  if (!layout) return null;
  const groups = layout.groups;
  const ag = groups.find((g) => g.id === layout.activeGroupId) ?? groups[0];
  const ordered = ag ? [ag, ...groups.filter((g) => g.id !== ag.id)] : groups;
  for (const g of ordered) {
    const t = g.tabs.find((x) => x.ref === g.activeRef);
    if (t && t.kind === "session") return t.ref;
  }
  for (const g of ordered) {
    const t = g.tabs.find((x) => x.kind === "session");
    if (t) return t.ref;
  }
  return null;
}

/** One diagnostic as Rust sends it (`ide_diagnostics::Diag::to_json`): 0-based. */
export type WireDiagnostic = {
  message: string;
  severity: "Error" | "Warning" | "Info" | "Hint" | string;
  source: string | null;
  code: string | null;
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
};

/** Monaco's MarkerSeverity values, inlined so this stays importable without Monaco. */
const MARKER_SEVERITY: Record<string, number> = { Error: 8, Warning: 4, Info: 2, Hint: 1 };

export type MarkerData = {
  severity: number;
  message: string;
  source?: string;
  code?: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
};

/** Wire diagnostics -> Monaco markers (1-based). A zero-width range (tsc reports only a
 * start) is widened to one column so the squiggle is visible. */
export function toMarkers(list: WireDiagnostic[]): MarkerData[] {
  return list.map((d) => {
    const sl = d.range.start.line + 1;
    const sc = d.range.start.character + 1;
    let el = d.range.end.line + 1;
    let ec = d.range.end.character + 1;
    if (el < sl || (el === sl && ec <= sc)) {
      el = sl;
      ec = sc + 1;
    }
    return {
      severity: MARKER_SEVERITY[d.severity] ?? 1,
      message: d.message,
      source: d.source ?? undefined,
      code: d.code ?? undefined,
      startLineNumber: sl,
      startColumn: sc,
      endLineNumber: el,
      endColumn: ec,
    };
  });
}

/** "2 of 3" for a session's review header: the visible diff is first in its queue. */
export function diffQueueInfo(q: PendingDiff[], sessionId: string): { total: number } {
  return { total: q.filter((x) => x.sessionId === sessionId).length };
}

/** A diff the user chose to answer in the terminal stays parked (claude's own prompt
 * runs alongside it, and its `close_tab` drops the entry once answered) -- it is only
 * hidden. Keyed per diff so the NEXT review for that session shows normally. */
export const diffKey = (d: Pick<PendingDiff, "sessionId" | "diffId">) =>
  `${d.sessionId}:${d.diffId}`;

/** One parked openDiff, exactly the `ide-open-diff` event payload. */
export type PendingDiff = {
  sessionId: string;
  diffId: string;
  oldFilePath: string;
  newFilePath: string;
  newFileContents: string;
  tabName: string;
};

/** FIFO per session: the first entry for a session is the visible one; later
 * requests queue behind it. All pure — the store owns the array. */
export function pushDiff(q: PendingDiff[], d: PendingDiff): PendingDiff[] {
  if (q.some((x) => x.sessionId === d.sessionId && x.diffId === d.diffId)) return q;
  return [...q, d];
}

export function popDiff(q: PendingDiff[], sessionId: string, diffId: string): PendingDiff[] {
  return q.filter((x) => !(x.sessionId === sessionId && x.diffId === diffId));
}

/** `close_tab` (tabName) / `closeAllDiffTabs` (null) from claude: the review is moot —
 * the user answered in the terminal, or claude moved on. Drop without a verdict. */
export function closeDiffs(
  q: PendingDiff[],
  sessionId: string,
  tabName: string | null,
): PendingDiff[] {
  return q.filter(
    (x) => x.sessionId !== sessionId || (tabName !== null && x.tabName !== tabName),
  );
}

export function visibleDiff(q: PendingDiff[], sessionId: string): PendingDiff | null {
  return q.find((x) => x.sessionId === sessionId) ?? null;
}

/** `hiddenDiffs` minus keys no longer queued. A NEW diff is never pre-hidden: an
 * arriving one is pushed before pruning, but its key cannot be in the map unless a
 * previous diff with the same id was hidden and left -- which this removes. */
export function pruneHidden(
  hidden: Record<string, true>,
  q: PendingDiff[],
): Record<string, true> {
  const live = new Set(q.map(diffKey));
  const out: Record<string, true> = {};
  for (const k of Object.keys(hidden)) if (live.has(k)) out[k] = true;
  return out;
}

/** The IDE diff queue after a change, with what is keyed to it pruned to match in the same
 *  step: `hiddenDiffs` and the reviews' edited drafts. Diff ids restart at d0 per IDE
 *  connection, so a stale key would hide a reconnected session's first new review, or hand
 *  it the old review's edits. `drafts` is `diffDrafts` in the app (a parameter so tests can
 *  use their own). */
export function diffQueueState(
  hidden: Record<string, true>,
  pendingDiffs: PendingDiff[],
  drafts: Drafts,
): { pendingDiffs: PendingDiff[]; hiddenDiffs: Record<string, true> } {
  drafts.prune(pendingDiffs.map(diffKey));
  return { pendingDiffs, hiddenDiffs: pruneHidden(hidden, pendingDiffs) };
}
