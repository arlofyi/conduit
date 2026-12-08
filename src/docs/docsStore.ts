// State for the Docs view: which vault, its index, and what is open.
//
// A store of its own, NOT a slice of `store.ts`: nothing here is a project or a session,
// and the pure modules beside this one must stay importable in node tests, which
// `store.ts` is not. The vault itself lives in Rust (`vault_watch.rs`); this is a mirror.

import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { ObsidianSettings, VaultDiff, VaultIndex, VaultStatus } from "./types";
import { folderOf } from "./vaultTree";

export type LeftTab = "files" | "search" | "tags";

/** What is remembered per vault, per machine. */
interface Prefs {
  expanded: Record<string, boolean>;
  recent: string[];
  leftTab: LeftTab;
  openPath: string | null;
}

const PREFS_KEY = "conduit.docs";
const RECENT_MAX = 20;
const HISTORY_MAX = 100;
const EMPTY_PREFS: Prefs = { expanded: {}, recent: [], leftTab: "files", openPath: null };

function readPrefs(vault: string): Prefs {
  try {
    const all = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Record<string, Partial<Prefs>>;
    const p = all[vault] ?? {};
    return {
      expanded: p.expanded && typeof p.expanded === "object" ? p.expanded : {},
      recent: Array.isArray(p.recent) ? p.recent.filter((r) => typeof r === "string") : [],
      leftTab: p.leftTab === "search" || p.leftTab === "tags" ? p.leftTab : "files",
      openPath: typeof p.openPath === "string" ? p.openPath : null,
    };
  } catch {
    return { ...EMPTY_PREFS };
  }
}

function writePrefs(vault: string, prefs: Prefs): void {
  try {
    const all = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Record<string, Prefs>;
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

  openPath: string | null;
  /** Where to scroll once the open note is drawn. */
  openHeading: string | null;
  /** Moves on every `open`, so asking for the heading already shown still scrolls to it. */
  openTick: number;
  history: string[];
  historyAt: number;
  leftTab: LeftTab;
  expanded: Record<string, boolean>;
  recent: string[];
  searchQuery: string;
  /** Paths the last `vault-changed` named; the reader re-reads when its note is among them. */
  lastDiff: VaultDiff | null;

  load(): Promise<void>;
  attach(path: string): Promise<void>;
  create(path: string): Promise<void>;
  refreshIndex(diff?: VaultDiff): Promise<void>;
  open(path: string, heading?: string | null): void;
  close(): void;
  back(): void;
  forward(): void;
  setLeftTab(tab: LeftTab): void;
  toggleFolder(path: string): void;
  reveal(path: string): void;
  search(query: string): void;
  /** A note or folder moved: follow it if it (or something under it) is open. */
  moved(from: string, to: string): void;
}

function vaultPath(status: VaultStatus | null): string | null {
  return status && status.state === "attached" ? status.path : null;
}

export const useDocsStore = create<DocsState>((set, get) => {
  let refreshing = false;
  let refreshAgain = false;
  const persist = () => {
    const vault = vaultPath(get().status);
    if (!vault) return;
    const { expanded, recent, leftTab, openPath } = get();
    writePrefs(vault, { expanded, recent, leftTab, openPath });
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
        openPath: prefs.openPath,
        openHeading: null,
        history: prefs.openPath ? [prefs.openPath] : [],
        historyAt: prefs.openPath ? 0 : -1,
        leftTab: prefs.leftTab,
        expanded: prefs.expanded,
        recent: prefs.recent,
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
    openPath: null,
    openHeading: null,
    openTick: 0,
    history: [],
    historyAt: -1,
    leftTab: "files",
    expanded: {},
    recent: [],
    searchQuery: "",
    lastDiff: null,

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
          const open = get().openPath;
          const stillThere =
            open === null || index.notes.some((n) => n.path === open) || index.files.some((f) => f.path === open);
          set({
            index,
            settings,
            indexing: false,
            ...(stillThere ? {} : { openPath: null, openHeading: null }),
          });
          if (!stillThere) persist();
        } while (refreshAgain);
      } catch (e) {
        set({ error: String(e) });
      } finally {
        refreshing = false;
        set({ indexing: false });
      }
    },

    open(path, heading = null) {
      const { history, historyAt, recent, openPath } = get();
      if (path === openPath) {
        // Same note: only the place in it changes.
        set({ openHeading: heading, openTick: get().openTick + 1 });
        return;
      }
      const trail = history.slice(0, historyAt + 1);
      trail.push(path);
      const cut = Math.max(0, trail.length - HISTORY_MAX);
      set({
        openPath: path,
        openHeading: heading,
        openTick: get().openTick + 1,
        history: trail.slice(cut),
        historyAt: trail.length - cut - 1,
        recent: [path, ...recent.filter((r) => r !== path)].slice(0, RECENT_MAX),
      });
      get().reveal(path);
      persist();
    },

    close() {
      set({ openPath: null, openHeading: null });
      persist();
    },

    back() {
      const { history, historyAt } = get();
      if (historyAt <= 0) return;
      set({ historyAt: historyAt - 1, openPath: history[historyAt - 1], openHeading: null });
      persist();
    },

    forward() {
      const { history, historyAt } = get();
      if (historyAt >= history.length - 1) return;
      set({ historyAt: historyAt + 1, openPath: history[historyAt + 1], openHeading: null });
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
      const { openPath, history, recent, expanded } = get();
      const nextExpanded: Record<string, boolean> = {};
      for (const k of Object.keys(expanded)) nextExpanded[follow(k)] = true;
      set({
        openPath: openPath === null ? null : follow(openPath),
        history: history.map(follow),
        recent: recent.map(follow),
        expanded: nextExpanded,
      });
      persist();
    },
  };
});
