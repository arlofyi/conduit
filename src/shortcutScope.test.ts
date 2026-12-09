// @ts-expect-error node builtins are deliberately untyped here (see store.seam.test.ts)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Route } from "./router/routes";
import {
  VIEW_PAGE_MENU_IDS,
  menuAllowedUnderWelcome,
  pageKindOf,
  shortcutAction,
  type PageKind,
  type ShortcutCommand,
} from "./shortcutScope";

const PAGES: PageKind[] = ["panes", "projectView", "canvas", "lead", "cover", "home"];
const OFF_PANES = PAGES.filter((p) => p !== "panes");

describe("pageKindOf", () => {
  const cases: [Route, PageKind][] = [
    [{ name: "home" }, "home"],
    [{ name: "project", projectId: "p", mode: "panes" }, "panes"],
    [{ name: "project", projectId: "p", mode: "panes", sessionId: "s" }, "panes"],
    [{ name: "project", projectId: "p", mode: "board" }, "projectView"],
    [{ name: "project", projectId: "p", mode: "continuity" }, "projectView"],
    [{ name: "canvas" }, "canvas"],
    [{ name: "lead", projectId: "p" }, "lead"],
    [{ name: "room", chatId: "c" }, "cover"],
    [{ name: "now" }, "cover"],
    [{ name: "work" }, "cover"],
    [{ name: "docs" }, "cover"],
    [{ name: "agent", agentId: "a" }, "cover"],
    [{ name: "plugin", pluginId: "x", viewId: "y" }, "cover"],
  ];
  for (const [route, kind] of cases) {
    it(`${JSON.stringify(route)} is ${kind}`, () => expect(pageKindOf(route)).toBe(kind));
  }
});

describe("shortcutAction", () => {
  // The bug this module exists for: these acted on the hidden "last project".
  const inFront: ShortcutCommand[] = [
    "save",
    "reveal-active",
    "toggle-diff",
    "toggle-maximize",
    "format-document",
    "cycle-tab",
    "tab-digit",
  ];

  it("runs a tab, file or pane command on a panes page", () => {
    for (const cmd of inFront) expect(shortcutAction("panes", cmd)).toEqual({ do: "run" });
  });

  it("does nothing, silently, with those commands on every other page", () => {
    for (const page of OFF_PANES)
      for (const cmd of inFront) expect(shortcutAction(page, cmd)).toEqual({ do: "none" });
  });

  it("never closes a hidden tab: Cmd+W off the panes leaves the page instead", () => {
    expect(shortcutAction("panes", "close-tab")).toEqual({ do: "run" });
    for (const page of ["projectView", "canvas", "lead", "cover"] as PageKind[])
      expect(shortcutAction(page, "close-tab")).toEqual({ do: "leave" });
    expect(shortcutAction("home", "close-tab")).toEqual({ do: "none" });
  });

  it("starts a session only where a project is on screen", () => {
    for (const page of ["panes", "projectView", "canvas"] as PageKind[])
      expect(shortcutAction(page, "new-session")).toEqual({ do: "run" });
    expect(shortcutAction("lead", "new-session")).toEqual({ do: "dialog" });
    for (const page of ["cover", "home"] as PageKind[]) {
      const a = shortcutAction(page, "new-session");
      expect(a.do).toBe("none");
      expect(a.do === "none" && a.hint).toBeTruthy();
    }
  });

  it("opens Go to File and Find in Files only for a project whose files are on screen", () => {
    for (const cmd of ["quick-open", "find-in-files"] as ShortcutCommand[]) {
      for (const page of ["panes", "projectView", "canvas"] as PageKind[])
        expect(shortcutAction(page, cmd)).toEqual({ do: "run" });
      for (const page of ["lead", "cover", "home"] as PageKind[])
        expect(shortcutAction(page, cmd).do).toBe("none");
    }
  });

  it("toggles a project's board or Continuity view from its own pages and its Lead", () => {
    for (const cmd of ["toggle-board", "toggle-continuity"] as ShortcutCommand[]) {
      for (const page of ["panes", "projectView", "lead"] as PageKind[])
        expect(shortcutAction(page, cmd)).toEqual({ do: "run" });
      for (const page of ["canvas", "cover", "home"] as PageKind[])
        expect(shortcutAction(page, cmd).do).toBe("none");
    }
  });

  it("reopens a closed tab only from a project page", () => {
    expect(shortcutAction("panes", "reopen-tab").do).toBe("run");
    expect(shortcutAction("projectView", "reopen-tab").do).toBe("run");
    for (const page of ["canvas", "lead", "cover", "home"] as PageKind[])
      expect(shortcutAction(page, "reopen-tab").do).toBe("none");
  });

  it("saves every unsaved file wherever the person is", () => {
    for (const page of PAGES) expect(shortcutAction(page, "save-all")).toEqual({ do: "run" });
  });
});

describe("menuAllowedUnderWelcome", () => {
  it("lets through only what shows above the welcome or changes the whole window", () => {
    for (const id of ["settings", "about", "quit", "close-window", "zoom-in", "theme:auto"])
      expect(menuAllowedUnderWelcome(id)).toBe(true);
    for (const id of [
      "new-session",
      "close-tab",
      "command-palette",
      "quick-open",
      "nav-back",
      "toggle-sidebar",
      "open-project",
      "view-now",
      "next-tab",
    ])
      expect(menuAllowedUnderWelcome(id)).toBe(false);
  });
});

describe("the View menu's page items", () => {
  // Rust builds the menu and sends an item's id; the window's listener has one case per id.
  // A new id on either side with no partner is an item that does nothing.
  const menuRs = readFileSync("src-tauri/src/menu.rs", "utf8");
  const appTsx = readFileSync("src/App.tsx", "utf8");

  it("every id is a menu item in menu.rs and a case in App.tsx", () => {
    for (const id of VIEW_PAGE_MENU_IDS) {
      expect(menuRs).toContain(`with_id("${id}"`);
      expect(appTsx).toContain(`case "${id}":`);
    }
  });

  it("menu.rs has no view-* item outside the list", () => {
    const inRust = [...menuRs.matchAll(/with_id\("(view-[a-z-]+)"/g)].map((m) => m[1]);
    expect(inRust.sort()).toEqual([...VIEW_PAGE_MENU_IDS].sort());
  });

  it("every custom menu id Rust forwards has a case in the window's listener", () => {
    const ids = [...menuRs.matchAll(/with_id\("([a-z:-]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(30);
    // `github` is opened by Rust itself and never forwarded.
    for (const id of ids.filter((i) => i !== "github"))
      expect(appTsx, id).toContain(`case "${id}":`);
  });
});
