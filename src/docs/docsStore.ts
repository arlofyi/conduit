// State for the Docs view: which vault, its index, and what is open.
//
// A store of its own, NOT a slice of `store.ts`: nothing here is a project or a session,
// and the pure modules beside this one must stay importable in node tests, which
// `store.ts` is not. The vault itself lives in Rust (`vault_watch.rs`); this is a mirror.

import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { ObsidianSettings, VaultDiff, VaultIndex, VaultStatus } from "./types";
import type { ChangeRow, Proposal } from "./changes";
import { reportError } from "../reportError";
import {
  activePath,
  back as tabBack,
  closeTab as tabClose,
  dropMissing,
  EMPTY_TABS,
  followMove,
  forward as tabForward,
  graphOf,
  tabPathExists,
  openInTab,
  setMode as tabSetMode,
  type Mode,
  type TabsState,
} from "./tabs";
import { folderOf } from "./vaultTree";
import type { LocalOptions } from "./graph/local";
import { DEFAULT_LOCAL, DEFAULT_SETTINGS, fromStored, localFromStored, type GraphSettings } from "./graph/settings";

export type LeftTab = "files" | "search" | "tags";

/** What is remembered per vault, per machine. */
interface Prefs {
  expanded: Record<string, boolean>;
  recent: string[];
  leftTab: LeftTab;
  tabs: TabsState;
  sideOpen: boolean;
  /** The graph's settings once changed here; null while the vault's own are in use. */
  graph: GraphSettings | null;
  localGraph: LocalOptions;
  /** The newest "What changed" row the person has seen. */
  changesSeen: number;
}

const PREFS_KEY = "conduit.docs";
const RECENT_MAX = 20;

let tabCounter = 0;
const newTabId = () => `t${Date.now().toString(36)}-${++tabCounter}`;

function readTabs(raw: unknown, legacyOpenPath: unknown): TabsState {
  const r = raw as Partial<TabsState> | undefined;
  if (r && Array.isArray(r.tabs)) {
    const tabs = r.tabs.filter(
      (t) =>
        t &&
        typeof t.id === "string" &&
        Array.isArray(t.history) &&
        t.history.length > 0 &&
        t.history.every((h) => typeof h === "string") &&
        Number.isInteger(t.at) &&
        t.at >= 0 &&
        t.at < t.history.length,
    );
    for (const t of tabs) if (t.mode !== "source" && t.mode !== "reading") t.mode = "live";
    const active = tabs.some((t) => t.id === r.active) ? (r.active as string) : (tabs[0]?.id ?? null);
    return { tabs, active };
  }
  // Written before tabs existed: one open note.
  if (typeof legacyOpenPath === "string") {
    return openInTab(EMPTY_TABS, legacyOpenPath, { newTab: true, id: newTabId });
  }
  return EMPTY_TABS;
}

function readPrefs(vault: string): Prefs {
  try {
    const all = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Record<string, Record<string, unknown>>;
    const p = all[vault] ?? {};
    return {
      expanded: p.expanded && typeof p.expanded === "object" ? (p.expanded as Record<string, boolean>) : {},
      recent: Array.isArray(p.recent) ? p.recent.filter((r): r is string => typeof r === "string") : [],
      leftTab: p.leftTab === "search" || p.leftTab === "tags" ? p.leftTab : "files",
      tabs: readTabs(p.tabs, p.openPath),
      sideOpen: p.sideOpen !== false,
      graph: p.graph && typeof p.graph === "object" ? fromStored(p.graph, DEFAULT_SETTINGS) : null,
      localGraph: localFromStored(p.localGraph),
      changesSeen: typeof p.changesSeen === "number" && Number.isFinite(p.changesSeen) ? p.changesSeen : 0,
    };
  } catch {
    return { expanded: {}, recent: [], leftTab: "files", tabs: EMPTY_TABS, sideOpen: true, graph: null, localGraph: { ...DEFAULT_LOCAL }, changesSeen: 0 };
  }
}

function writePrefs(vault: string, prefs: Prefs): void {
  try {
    // A stored value that is not an object (`null`, a list) is started again: assigning
    // into it threw, and the prefs were then never saved while it stayed there.
    const stored: unknown = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    const all = (stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {}) as Record<string, Prefs>;
    all[vault] = prefs;
    localStorage.setItem(PREFS_KEY, JSON.stringify(all));
  } catch {
    // A full or blocked localStorage costs the remembered tab, never the view.
  }
}

interface DocsState {
  status: VaultStatus | null;
  index: VaultIndex | null;
  settings: ObsidianSettings | null;
  /** True while the index is being read for the first time. */
  indexing: boolean;
  error: string | null;

  tabs: TabsState;
  /** The active tab's note (kept beside `tabs` so most components select one string). */
  openPath: string | null;
  /** Where to scroll once the open note is drawn. */
  openHeading: string | null;
  /** A 0-based line of the open note to go to (a search hit). See lineTarget.ts. */
  openLine: number | null;
  /** Moves on every `open`, so asking for the heading already shown still scrolls to it. */
  openTick: number;
  leftTab: LeftTab;
  /** The backlinks and outline column. */
  sideOpen: boolean;
  expanded: Record<string, boolean>;
  recent: string[];
  /** Null until changed here: the vault's own `graph.json` is then what the graph uses. */
  graphSettings: GraphSettings | null;
  localGraph: LocalOptions;
  searchQuery: string;
  /** Paths the last `vault-changed` named; an editor checks its note against them. */
  lastDiff: VaultDiff | null;
  /** Agent writes the ledger recorded (`memory_changes`), newest first. */
  changes: ChangeRow[];
  /** Proposals waiting for the person (`memory_proposals`). */
  proposals: Proposal[];
  changesSeen: number;
  /** Text to add at the end of a note once its tab has loaded it (a PDF page's section). */
  pendingInsert: { path: string; text: string } | null;
  /** The "What changed" screen shows in place of the notes. */
  whatChanged: boolean;
  loadChanges(): Promise<void>;
  setWhatChanged(on: boolean): void;
  /** From outside Docs (a toast): load the vault if needed and show What changed. */
  openWhatChanged(): Promise<void>;
  /** Everything listed now has been seen. */
  markChangesSeen(): void;

  load(): Promise<void>;
  attach(path: string): Promise<void>;
  create(path: string): Promise<void>;
  refreshIndex(diff?: VaultDiff): Promise<void>;
  open(path: string, heading?: string | null, opts?: { newTab?: boolean; line?: number | null }): void;
  /**
   * Open a note asked for from outside the Docs page (a toast's "Open"). The vault is
   * loaded first when it has not been this run: its saved tabs are put in place by the
   * first load, and a note opened before that would be replaced by them. False when
   * there is no vault to open it in.
   */
  openFromOutside(path: string): Promise<boolean>;
  focusTab(id: string): void;
  closeTab(id: string): void;
  back(): void;
  forward(): void;
  setMode(id: string, mode: Mode): void;
  setLeftTab(tab: LeftTab): void;
  toggleSide(): void;
  /** Null goes back to the vault's own graph settings. */
  setGraphSettings(settings: GraphSettings | null): void;
  setLocalGraph(options: LocalOptions): void;
  toggleFolder(path: string): void;
  reveal(path: string): void;
  search(query: string): void;
  /** A note or folder moved: every tab showing it (or something under it) follows. */
  moved(from: string, to: string): void;
  /** An open editor registers how to save itself; returns how to unregister. */
  registerFlusher(flush: () => Promise<void>): () => void;
  /** Save every open note now (before a rename rewrites files underneath them). */
  flushAll(): Promise<void>;
  /**
   * While a rename is in flight, keep tabs on the path being moved: the vault reports the
   * old path gone a moment before `moved` can point the tabs at the new one.
   */
  protect(path: string | null): void;
}

function vaultPath(status: VaultStatus | null): string | null {
  return status && status.state === "attached" ? status.path : null;
}

export const useDocsStore = create<DocsState>((set, get) => {
  let refreshing = false;
  let refreshAgain = false;
  const flushers = new Set<() => Promise<void>>();
  let protectedPath: string | null = null;
  /** Put a new tab state in place, with the path the rest of the view reads. */
  const setTabs = (tabs: TabsState, extra: Partial<DocsState> = {}) => {
    set({ tabs, openPath: activePath(tabs), ...extra });
    persist();
  };
  const persist = () => {
    const vault = vaultPath(get().status);
    if (!vault) return;
    const { expanded, recent, leftTab, tabs, sideOpen, graphSettings, localGraph, changesSeen } = get();
    writePrefs(vault, { expanded, recent, leftTab, tabs, sideOpen, graph: graphSettings, localGraph, changesSeen });
  };

  const adopt = async (status: VaultStatus) => {
    const before = vaultPath(get().status);
    const vault = vaultPath(status);
    if (vault === null) {
      set({ status, index: null, settings: null, indexing: false });
      return;
    }
    if (vault !== before) {
      const prefs = readPrefs(vault);
      set({
        status,
        index: null,
        settings: null,
        tabs: prefs.tabs,
        openPath: activePath(prefs.tabs),
        openHeading: null,
        openLine: null,
        sideOpen: prefs.sideOpen,
        leftTab: prefs.leftTab,
        expanded: prefs.expanded,
        recent: prefs.recent,
        graphSettings: prefs.graph,
        localGraph: prefs.localGraph,
        changesSeen: prefs.changesSeen,
        searchQuery: "",
      });
    } else {
      set({ status });
    }
    await get().refreshIndex();
  };

  return {
    status: null,
    index: null,
    settings: null,
    indexing: false,
    error: null,
    tabs: EMPTY_TABS,
    openPath: null,
    openHeading: null,
    openLine: null,
    openTick: 0,
    sideOpen: true,
    leftTab: "files",
    expanded: {},
    recent: [],
    graphSettings: null,
    localGraph: { ...DEFAULT_LOCAL },
    searchQuery: "",
    lastDiff: null,
    pendingInsert: null,
    changes: [],
    proposals: [],
    changesSeen: 0,
    whatChanged: false,

    async loadChanges() {
      try {
        const [changes, proposals] = await Promise.all([
          invoke<ChangeRow[]>("memory_changes", { afterSeq: null }),
          invoke<Proposal[]>("memory_proposals"),
        ]);
        set({ changes, proposals });
      } catch (e) {
        reportError("error", e, "docs-changes");
      }
    },

    setWhatChanged(on: boolean) {
      set({ whatChanged: on });
    },

    async openWhatChanged() {
      if (get().status === null) await get().load();
      set({ whatChanged: true });
    },

    markChangesSeen() {
      const newest = get().changes.reduce((m, r) => Math.max(m, r.seq), 0);
      if (newest <= get().changesSeen) return;
      set({ changesSeen: newest });
      persist();
    },

    async load() {
      try {
        set({ error: null });
        await adopt(await invoke<VaultStatus>("vault_status"));
      } catch (e) {
        set({ error: String(e) });
      }
    },

    async attach(path) {
      await adopt(await invoke<VaultStatus>("vault_attach", { path }));
    },

    async create(path) {
      await adopt(await invoke<VaultStatus>("vault_create", { path }));
    },

    async refreshIndex(diff) {
      const vault = vaultPath(get().status);
      if (!vault) return;
      // Remember what moved even if this call only queues: the reader re-reads on it.
      if (diff) set({ lastDiff: diff });
      // One fetch at a time. A burst of `vault-changed` (a sync, a big save) becomes one
      // more fetch after the current one, not one fetch per event, and replies can never
      // land out of order.
      if (refreshing) {
        refreshAgain = true;
        return;
      }
      refreshing = true;
      if (get().index === null) set({ indexing: true });
      try {
        do {
          refreshAgain = false;
          const [index, settings] = await Promise.all([
            invoke<VaultIndex>("vault_index"),
            invoke<ObsidianSettings>("vault_settings"),
          ]);
          // The vault may have been switched while this was in flight.
          if (vaultPath(get().status) !== vault) break;
          const known = new Set<string>();
          for (const n of index.notes) known.add(n.path);
          for (const f of index.files) known.add(f.path);
          set({ index, settings, indexing: false });
          const moving = protectedPath;
          const exists = (p: string) => known.has(p) || (moving !== null && (p === moving || p.startsWith(`${moving}/`)));
          const tabs = dropMissing(get().tabs, (p) => tabPathExists(p, exists));
          if (tabs !== get().tabs) setTabs(tabs, { openHeading: null, openLine: null });
        } while (refreshAgain);
      } catch (e) {
        set({ error: String(e) });
      } finally {
        refreshing = false;
        set({ indexing: false });
      }
    },

    open(path, heading = null, opts = {}) {
      const { recent, tabs } = get();
      setTabs(openInTab(tabs, path, { newTab: opts.newTab === true, id: newTabId }), {
        openHeading: heading,
        openLine: typeof opts.line === "number" && opts.line >= 0 ? opts.line : null,
        openTick: get().openTick + 1,
        // The graph is not a note: it is neither a recent note nor a place in the tree.
        recent: graphOf(path) ? recent : [path, ...recent.filter((r) => r !== path)].slice(0, RECENT_MAX),
      });
      if (!graphOf(path)) get().reveal(path);
    },

    async openFromOutside(path) {
      if (vaultPath(get().status) === null) await get().load();
      if (vaultPath(get().status) === null) return false;
      get().open(path);
      return true;
    },

    focusTab(id) {
      const { tabs } = get();
      if (tabs.active !== id && tabs.tabs.some((t) => t.id === id)) setTabs({ ...tabs, active: id }, { openHeading: null, openLine: null });
    },

    closeTab(id) {
      setTabs(tabClose(get().tabs, id), { openHeading: null, openLine: null });
    },

    back() {
      setTabs(tabBack(get().tabs), { openHeading: null, openLine: null });
    },

    forward() {
      setTabs(tabForward(get().tabs), { openHeading: null, openLine: null });
    },

    setMode(id, mode) {
      setTabs(tabSetMode(get().tabs, id, mode));
    },

    toggleSide() {
      set({ sideOpen: !get().sideOpen });
      persist();
    },

    setGraphSettings(settings) {
      set({ graphSettings: settings });
      persist();
    },

    setLocalGraph(options) {
      set({ localGraph: options });
      persist();
    },

    setLeftTab(tab) {
      set({ leftTab: tab });
      persist();
    },

    toggleFolder(path) {
      const expanded = { ...get().expanded };
      if (expanded[path]) delete expanded[path];
      else expanded[path] = true;
      set({ expanded });
      persist();
    },

    reveal(path) {
      const expanded = { ...get().expanded };
      let changed = false;
      for (let dir = folderOf(path); dir !== ""; dir = folderOf(dir)) {
        if (!expanded[dir]) {
          expanded[dir] = true;
          changed = true;
        }
      }
      if (changed) {
        set({ expanded });
        persist();
      }
    },

    search(query) {
      set({ searchQuery: query, leftTab: "search" });
      persist();
    },

    moved(from, to) {
      const follow = (p: string): string => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
      const { recent, expanded, tabs } = get();
      const nextExpanded: Record<string, boolean> = {};
      for (const k of Object.keys(expanded)) nextExpanded[follow(k)] = true;
      setTabs(followMove(tabs, from, to), { recent: recent.map(follow), expanded: nextExpanded });
    },

    protect(path) {
      protectedPath = path;
    },

    registerFlusher(flush) {
      flushers.add(flush);
      return () => {
        flushers.delete(flush);
      };
    },

    async flushAll() {
      await Promise.all(Array.from(flushers).map((f) => f().catch(() => undefined)));
    },
  };
});
