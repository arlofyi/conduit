// src/shortcutScope.ts — what a menu item or a key does on the page that is showing. Pure.
//
// The store keeps a "last project" (`selectedProjectId`) while a room, Now, Work, Docs, an
// agent's chat, a plugin's page or the canvas is on screen, because leaving that page goes
// back to it. The menu and key handlers used to act on it wherever they fired: Cmd+W in a
// room stopped a session nobody could see, Ctrl+Tab there switched a hidden tab (which also
// clears its needs-you mark and unparks it), Cmd+T started a session in the hidden project.
//
// The rule: a command that acts on "the tab, file or pane in front" runs only on a project's
// panes page. A command that acts on "the project on screen" runs on any of that project's
// pages. A few have a plain meaning elsewhere and get it (`leave`, `dialog`). Everything else
// does nothing, and the ones a person picks from a menu say why (`hint`).
//
// ONE table, used by the menu listener and the key handler in App.tsx and by the store's
// `cycleTab` / `activateTabAt`, so the three cannot disagree.
import type { Route } from "./router/routes";

/**
 * - `panes`: a project's panes (tabs, terminals, editors are on screen).
 * - `projectView`: a project's board or Continuity view (the project is on screen, its
 *   panes are not).
 * - `canvas`: the global board. Its right column and its own "New session here" item
 *   belong to the last project, so project-wide commands still have something to act on.
 * - `lead`: a project's Lead chat. The page is about one project; its panes are not shown.
 * - `cover`: a room, Now, Work, Docs, a hired agent's chat, a plugin's page.
 * - `home`: nothing open.
 */
export type PageKind = "panes" | "projectView" | "canvas" | "lead" | "cover" | "home";

export function pageKindOf(route: Route): PageKind {
  switch (route.name) {
    case "project":
      return route.mode === "panes" ? "panes" : "projectView";
    case "canvas":
      return "canvas";
    case "lead":
      return "lead";
    case "home":
      return "home";
    default:
      return "cover";
  }
}

export type ShortcutCommand =
  | "new-session"
  | "close-tab"
  | "reopen-tab"
  | "save"
  | "save-all"
  | "reveal-active"
  | "toggle-diff"
  | "toggle-maximize"
  | "format-document"
  | "cycle-tab"
  | "tab-digit"
  | "quick-open"
  | "find-in-files"
  | "toggle-board"
  | "toggle-continuity";

export type ShortcutAction =
  /** The command's own action, on the project this page shows. */
  | { do: "run" }
  /** Leave this page: a cover for the workspace under it, the canvas for the last project,
   *  a board or Continuity view for the project's panes. */
  | { do: "leave" }
  /** Open the New Session dialog for the page's project (a Lead's). */
  | { do: "dialog" }
  /** Nothing. `hint`, when present, is said in a toast: the person chose a menu item and
   *  should learn why nothing happened. */
  | { do: "none"; hint?: string };

const RUN: ShortcutAction = { do: "run" };
const LEAVE: ShortcutAction = { do: "leave" };
const NONE: ShortcutAction = { do: "none" };

const NEED_PROJECT = "Open a project first.";

/** Commands that act on the tab, file or pane in front: panes only, silent elsewhere. */
const IN_FRONT: ReadonlySet<ShortcutCommand> = new Set([
  "save",
  "reveal-active",
  "toggle-diff",
  "toggle-maximize",
  "format-document",
  "cycle-tab",
  "tab-digit",
]);

export function shortcutAction(page: PageKind, cmd: ShortcutCommand): ShortcutAction {
  if (IN_FRONT.has(cmd)) return page === "panes" ? RUN : NONE;
  switch (cmd) {
    // Every unsaved file in this window, wherever the person is: nothing here depends on
    // what is in front, and "Save All" that skipped files because a room was open would
    // be the surprise.
    case "save-all":
      return RUN;
    case "new-session":
      // A project page starts one in that project (and shows its panes). The canvas has its
      // own "New session here" for the last project, so the key does the same there. A
      // Lead is about one project and stays on screen, so it gets the dialog. Elsewhere no
      // project is on screen to start it in.
      if (page === "panes" || page === "projectView" || page === "canvas") return RUN;
      if (page === "lead") return { do: "dialog" };
      return { do: "none", hint: "Open a project to start a session in it." };
    case "close-tab":
      if (page === "panes") return RUN;
      return page === "home" ? NONE : LEAVE;
    case "reopen-tab":
      return page === "panes" || page === "projectView" ? RUN : NONE;
    case "quick-open":
    case "find-in-files":
      // Both work on the project whose files are on screen: its pages, and the canvas,
      // whose right column is that project's.
      if (page === "panes" || page === "projectView" || page === "canvas") return RUN;
      return { do: "none", hint: NEED_PROJECT };
    case "toggle-board":
    case "toggle-continuity":
      // The project's own views. From its Lead it means "this project's board".
      if (page === "panes" || page === "projectView" || page === "lead") return RUN;
      return { do: "none", hint: NEED_PROJECT };
    default:
      return NONE;
  }
}

/**
 * Menu items that still act while the welcome covers the app. The welcome is a layer over
 * a mounted page, so anything that changes that page would change what nobody can see.
 * What is left either shows above the welcome (Settings, About), changes how everything
 * looks (zoom, theme), or ends the window.
 */
export function menuAllowedUnderWelcome(id: string): boolean {
  return (
    id === "settings" ||
    id === "about" ||
    id === "quit" ||
    id === "close-window" ||
    id === "zoom-in" ||
    id === "zoom-out" ||
    id === "zoom-reset" ||
    id.startsWith("theme:")
  );
}

/** The View menu's page items (`menu.rs` ids). Kept here so the listener's cases and the
 *  ids Rust sends are one list a test can read. */
export const VIEW_PAGE_MENU_IDS = [
  "view-now",
  "view-work",
  "view-docs",
  "view-canvas",
  "view-board",
  "view-continuity",
] as const;
export type ViewPageMenuId = (typeof VIEW_PAGE_MENU_IDS)[number];
