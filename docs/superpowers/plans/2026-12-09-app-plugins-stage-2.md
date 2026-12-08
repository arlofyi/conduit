# App Plugins Stage 2 (Extension Points) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A full-access plugin can add a page, a sidebar row, a right-column tab, a Settings page, a status item, context-menu items and a theme, each removed cleanly when the plugin is turned off; and an agent can learn to write one from a bundled skill.

**Architecture:** Seven new points join `commands` in the extension registry (`src/extensions/registry.ts`). Each core surface keeps its built-in entries as they are and renders the registry's entries after them, through one small error boundary (`PluginSlot`) so a plugin's component cannot take the surface down. A plugin page is a real route, `/plugin/:pluginId/:viewId`. Nothing here touches Rust.

**Tech Stack:** TypeScript, React 19, Zustand, vitest, WebdriverIO.

**Spec:** `docs/superpowers/specs/2026-12-09-app-plugins-design.md`, sections "Extension points" and "Stage 2". Builds on stage 1 (`docs/superpowers/plans/2026-12-09-app-plugins-stage-1.md`), already on this branch.

## Global Constraints

- Worktree `.claude/worktrees/plugins`, branch `feat/plugins`. Never commit to `main`.
- Commits are Conventional Commits scoped `plugins`. No `Co-Authored-By` or any AI trailer.
- Do not touch the three version files. Changelog bullets go under `## Unreleased` only.
- Memory constrained machine: one heavy command at a time; no `pnpm tauri dev`, no tauri build, no cargo inside a task unless the task says so.
- **Route mirror:** `selectedProjectId`, `selectedRootChatId`, `globalView`, `canvasOpen`, `centerMode` are written only between `// route-mirror:begin` and `// route-mirror:end` in `src/store.ts`; `src/store.routeSeam.test.ts` fails otherwise. A page change is `router.navigate`, never `set`. `src/router/*` must not import the store.
- **Terminals:** nothing is mounted inside `.term-stack`. `TerminalsTab` in `RightColumn.tsx` stays always mounted and is never wrapped in an error boundary. `WorkspacePage` and `CanvasPage` are never wrapped. `PageRightColumn` is never unmounted on collapse.
- `src/extensions/registry.ts` and `src/extensions/points.ts` must not import `src/store.ts` or `@tauri-apps/*` (they run under node-env vitest). Type-only imports of React are fine.
- Built-in entries on every surface keep their current order and behaviour and come first; plugin entries follow. Built-ins are NOT converted to registry entries in this stage (controller ruling; the spec's "core registers its own entries" is deferred).
- Every plugin-supplied component renders inside `PluginSlot` (or the page's `ErrorBoundary`). A component that throws shows nothing in its slot, is reported once through `reportPluginError`, and leaves the surface working.
- Registry ids are `<pluginId>:<localId>`. A plugin can only register under its own id.
- New markup uses Tailwind utilities with the `tw:` prefix or the surface's existing class names; never an unprefixed Tailwind utility. No native `<select>` or checkbox.
- A stored selection that names a plugin entry which is absent falls back to the surface's default; it must never throw.
- Component tests are deliberately absent in this repo. Pure decisions go in store-free modules with vitest tests.

## Review Focus

1. A plugin is turned off while its page is the current route: the page shows a plain "not available" state with a way back; no crash, no redirect loop. Pinned in Task 3 (`resolveRoute` test and `pluginPageState`).
2. A plugin component throws while rendering: the slot is empty, the rest of the surface works, the error is reported once. Pinned in Task 1 (`slotErrorKey`) and by the e2e in Task 9.
3. The active right-column tab or Settings tab belongs to a plugin that unloads: the surface falls back to its default tab. Pinned in Tasks 5 and 6 (`activeTabOr`).
4. The stored theme names a plugin theme at launch, before plugins load, or after the plugin is removed: the default theme shows, the stored preference is kept, and the plugin's theme is applied when it registers. Pinned in Task 8.
5. Two plugins register the same local id, or one plugin registers the same id twice: the second registration throws inside that plugin only; the first entry stays. Pinned in Task 2.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/extensions/points.ts` (create) | The entry type of every point |
| `src/extensions/registry.ts` (modify) | Slots for the seven new points |
| `src/extensions/usePoint.ts` (create) | `usePoint(point)` React hook |
| `src/extensions/select.ts` (create) | Pure helpers: `activeTabOr`, `menuItemsFor`, `pluginPageState`, `slotErrorKey` |
| `src/plugins/app/PluginSlot.tsx` (create) | Error boundary for a plugin component |
| `src/plugins/app/plugin.ts` (modify) | `addPage` … `addTheme`, `openPage` |
| `src/plugins/app/api.ts`, `conduit.d.ts` (modify) | `navigate`, `React`, new types |
| `src/router/routes.ts`, `routes.test.ts`, `src/routeMirror.ts`, `src/pages/PageSwitch.tsx`, `src/pages/PluginPage.tsx` (modify/create) | The `plugin` route and page |
| `src/components/Sidebar.tsx` (modify) | Sidebar rows, status items, session and project menu items |
| `src/components/RightColumn.tsx`, `src/rightTabs.ts` (modify) | Plugin tabs |
| `src/components/Settings.tsx`, `src/settingsNav.ts`, `CommandPalette.tsx` (modify) | Plugin Settings pages |
| `src/components/FileTree.tsx` (modify) | File menu items |
| `src/themes.ts`, `src/components/ThemeSwitcher.tsx`, `src/store.ts` (modify) | Plugin themes |
| `examples/plugins/hello-views/` (create) | Example using every point |
| `src-tauri/resources/conduit-plugin/skills/conduit-plugins/SKILL.md` (create) | The manual an agent writes a plugin from |
| `src/plugins/app/skill.test.ts` (create) | Ties the manual to the real API |
| `e2e/plugin-views.e2e.ts` (create) | End-to-end spec |

---

### Task 1: Points, hook, slot

**Files:**
- Create: `src/extensions/points.ts`, `src/extensions/usePoint.ts`, `src/extensions/select.ts`, `src/extensions/select.test.ts`, `src/plugins/app/PluginSlot.tsx`
- Modify: `src/extensions/registry.ts`, `src/extensions/registry.test.ts`

**Interfaces:**
- Produces (`points.ts`):

```ts
import type { ComponentType, ReactNode } from "react";
import type { CommandEntry } from "./registry";           // or move CommandEntry here and re-export

interface Base { id: string; order?: number; pluginId: string }
export interface PageEntry extends Base { viewId: string; title: string; component: ComponentType }
export interface SidebarItemEntry extends Base { label: string; icon?: ReactNode; onSelect: () => void; pageViewId?: string }
export interface RightTabProps { projectId: string; sessionId: string | null; dir: string | null }
export interface RightTabEntry extends Base { label: string; zone: "top" | "bottom"; component: ComponentType<RightTabProps> }
export interface SettingsPageEntry extends Base { label: string; keywords: string; component: ComponentType }
export interface StatusItemEntry extends Base { component: ComponentType }
export type MenuTarget =
  | { kind: "session"; projectId: string; sessionId: string }
  | { kind: "project"; projectId: string }
  | { kind: "file"; projectId: string; rootDir: string; path: string; isDir: boolean };
export interface ContextMenuItemEntry extends Base { target: MenuTarget["kind"]; label: string; danger?: boolean; when?: (t: MenuTarget) => boolean; run: (t: MenuTarget) => void }
export interface ThemeEntry extends Base { label: string; appearance: "dark" | "light"; base: string; cssVars: Record<string, string> }
export interface Points {
  commands: CommandEntry; pages: PageEntry; sidebarItems: SidebarItemEntry; rightTabs: RightTabEntry;
  settingsPages: SettingsPageEntry; statusItems: StatusItemEntry; contextMenuItems: ContextMenuItemEntry; themes: ThemeEntry;
}
```

`CommandEntry` gains no `pluginId` requirement (it stays as stage 1 left it). `registry.ts` builds its slot table from the keys of `Points` so a point added to the interface without a slot fails `tsc`.

- Produces (`usePoint.ts`): `export function usePoint<P extends Point>(point: P): readonly Points[P][]` (`useSyncExternalStore` over `subscribe`/`list`).
- Produces (`select.ts`, pure):

```ts
export function activeTabOr<T extends string>(active: string, builtIn: readonly T[], plugin: readonly { id: string }[], fallback: T): string;
// `active` when it is a built-in or a registered plugin id, else `fallback`
export function menuItemsFor(entries: readonly ContextMenuItemEntry[], t: MenuTarget): ContextMenuItemEntry[];
// same kind, `when` absent or true; a `when` that throws counts as false
export function pluginPageState(entries: readonly PageEntry[], pluginId: string, viewId: string): { entry: PageEntry } | { missing: true };
export function slotErrorKey(pluginId: string, what: string): string;   // `${pluginId}:${what}`, used to report once
```

- Produces (`PluginSlot.tsx`): `export function PluginSlot(props: { pluginId: string; what: string; children: ReactNode }): JSX.Element` — a class error boundary that renders `null` after a throw and calls `reportPluginError(pluginId, what, error)` once per `slotErrorKey`. It resets when `children`'s identity key (`pluginId:what`) changes.

- [ ] **Step 1: Write the failing tests**

```ts
// registry.test.ts (added)
it("has a slot for every point", () => {
  for (const p of ["commands","pages","sidebarItems","rightTabs","settingsPages","statusItems","contextMenuItems","themes"] as const) {
    expect(list(p)).toEqual([]);
  }
});
it("points do not share ids", () => {
  const C = () => null;
  register("pages", { id: "a:x", pluginId: "a", viewId: "x", title: "X", component: C });
  expect(() => register("statusItems", { id: "a:x", pluginId: "a", component: C })).not.toThrow();
  expect(() => register("pages", { id: "a:x", pluginId: "a", viewId: "x", title: "X", component: C })).toThrow(/already registered/);
});

// select.test.ts
it("activeTabOr keeps a known tab and falls back from a gone plugin tab", () => {
  expect(activeTabOr("files", ["files","changes"], [], "files")).toBe("files");
  expect(activeTabOr("plugin:a:t", ["files"], [{ id: "a:t" }], "files")).toBe("plugin:a:t");
  expect(activeTabOr("plugin:a:t", ["files"], [], "files")).toBe("files");
  expect(activeTabOr("nonsense", ["files"], [], "files")).toBe("files");
});
it("menuItemsFor filters by kind and when, and survives a throwing when", () => {
  const t = { kind: "session", projectId: "p", sessionId: "s" } as const;
  const mk = (id: string, target: "session" | "project", when?: () => boolean) =>
    ({ id, pluginId: "a", target, label: id, when, run() {} });
  const out = menuItemsFor([mk("1","session"), mk("2","project"), mk("3","session",() => false), mk("4","session",() => { throw new Error("x"); })], t);
  expect(out.map((e) => e.id)).toEqual(["1"]);
});
it("pluginPageState finds a page or says missing", () => {
  const C = () => null;
  const e = { id: "a:x", pluginId: "a", viewId: "x", title: "X", component: C };
  expect(pluginPageState([e], "a", "x")).toEqual({ entry: e });
  expect(pluginPageState([e], "a", "y")).toEqual({ missing: true });
  expect(pluginPageState([e], "b", "x")).toEqual({ missing: true });
});
it("slotErrorKey", () => { expect(slotErrorKey("a", "status:x")).toBe("a:status:x"); });
```

The plugin tab id form is `plugin:<registry id>`; `activeTabOr` strips that prefix before looking the id up.

- [ ] **Step 2: Run to see them fail** — `pnpm test src/extensions` → FAIL (missing slots/modules).
- [ ] **Step 3: Implement** the five files and the registry change.
- [ ] **Step 4: Run** `pnpm test src/extensions && pnpm exec tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** — `feat(plugins): seven extension points, usePoint and the plugin slot`

---

### Task 2: The plugin-facing methods

**Files:**
- Modify: `src/plugins/app/plugin.ts`, `src/plugins/app/plugin.test.ts`, `src/plugins/app/api.ts`, `src/plugins/app/conduit.d.ts`

**Interfaces:**
- Consumes: Task 1's entry types and `register`.
- Produces on `Plugin` (each registers under `<manifest.id>:<id>` with `pluginId: manifest.id`, records its disposer, and throws through on a duplicate):

```ts
addPage(p: { id: string; title: string; component: ComponentType }): void;
addSidebarItem(i: { id: string; label: string; icon?: ReactNode; page?: string; run?: () => void; order?: number }): void;  // exactly one of page / run
addRightTab(t: { id: string; label: string; zone: "top" | "bottom"; component: ComponentType<RightTabProps> }): void;
addSettingsPage(s: { id: string; label: string; keywords?: string; component: ComponentType }): void;
addStatusItem(s: { id: string; component: ComponentType; order?: number }): void;
addContextMenuItem(m: { id: string; target: "session" | "project" | "file"; label: string; danger?: boolean; when?: (t: MenuTarget) => boolean; run: (t: MenuTarget) => void }): void;
addTheme(t: { id: string; label: string; appearance: "dark" | "light"; base?: string; cssVars: Record<string, string> }): void;   // base defaults to "warm-near-black" for dark, "warm-light" for light
openPage(id: string): void;   // app.navigate({ name: "plugin", pluginId: manifest.id, viewId: id })
```

- `PluginApp` (the interface `plugin.ts` depends on) gains `navigate(route: unknown): void`. `api.ts` implements it with `router.navigate` and also exposes `React` (the host's module) on the app object for plugins that do not `require("react")`.
- `addSidebarItem` with `page` sets `onSelect` to `openPage(page)` and `pageViewId: page`; with `run`, `onSelect` is `run`. Neither or both → throws `addSidebarItem needs exactly one of page or run`.
- `conduit.d.ts` mirrors all of it, plus `MenuTarget` and `RightTabProps`.

- [ ] **Step 1: Write the failing tests** (`plugin.test.ts`, registry reset in `beforeEach`, `fakeApp()` gains a `navigate` spy)

```ts
it("every add method namespaces its id and is undone on dispose", () => {
  const p = new Plugin(fakeApp(), m); const C = () => null;
  p.addPage({ id: "v", title: "V", component: C });
  p.addSidebarItem({ id: "s", label: "S", page: "v" });
  p.addRightTab({ id: "t", label: "T", zone: "top", component: C });
  p.addSettingsPage({ id: "g", label: "G", component: C });
  p.addStatusItem({ id: "i", component: C });
  p.addContextMenuItem({ id: "c", target: "session", label: "C", run() {} });
  p.addTheme({ id: "th", label: "Th", appearance: "dark", cssVars: { "--accent": "#f00" } });
  for (const pt of ["pages","sidebarItems","rightTabs","settingsPages","statusItems","contextMenuItems","themes"] as const) {
    expect(list(pt).map((e) => e.id)).toEqual([`hello:${{pages:"v",sidebarItems:"s",rightTabs:"t",settingsPages:"g",statusItems:"i",contextMenuItems:"c",themes:"th"}[pt]}`]);
    expect(list(pt)[0].pluginId).toBe("hello");
  }
  disposeAll(p);
  for (const pt of ["pages","sidebarItems","rightTabs","settingsPages","statusItems","contextMenuItems","themes"] as const) expect(list(pt)).toEqual([]);
});
it("a sidebar item with a page opens that page", () => {
  const app = fakeApp(); const p = new Plugin(app, m);
  p.addSidebarItem({ id: "s", label: "S", page: "v" });
  list("sidebarItems")[0].onSelect();
  expect(app.navigate).toHaveBeenCalledWith({ name: "plugin", pluginId: "hello", viewId: "v" });
});
it("a sidebar item needs exactly one of page or run", () => {
  const p = new Plugin(fakeApp(), m);
  expect(() => p.addSidebarItem({ id: "s", label: "S" })).toThrow("addSidebarItem needs exactly one of page or run");
  expect(() => p.addSidebarItem({ id: "s", label: "S", page: "v", run() {} })).toThrow("addSidebarItem needs exactly one of page or run");
});
it("a duplicate id throws and leaves the first entry", () => {
  const p = new Plugin(fakeApp(), m); const C = () => null;
  p.addPage({ id: "v", title: "One", component: C });
  expect(() => p.addPage({ id: "v", title: "Two", component: C })).toThrow(/already registered/);
  expect(list("pages").map((e) => e.title)).toEqual(["One"]);
});
it("a theme's base follows its appearance unless given", () => {
  const p = new Plugin(fakeApp(), m);
  p.addTheme({ id: "d", label: "D", appearance: "dark", cssVars: {} });
  p.addTheme({ id: "l", label: "L", appearance: "light", cssVars: {} });
  p.addTheme({ id: "x", label: "X", appearance: "dark", base: "warm-dim", cssVars: {} });
  expect(list("themes").map((t) => t.base)).toEqual(["warm-near-black", "warm-light", "warm-dim"]);
});
```

- [ ] **Step 2: Run to see them fail** — `pnpm test src/plugins/app/plugin.test.ts` → FAIL.
- [ ] **Step 3: Implement**, then update `api.ts` and `conduit.d.ts`.
- [ ] **Step 4: Run** `pnpm test src/plugins && pnpm exec tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** — `feat(plugins): a plugin can add pages, sidebar rows, tabs, settings, status, menus and themes`

---

### Task 3: Pages

**Files:**
- Modify: `src/router/routes.ts`, `src/router/routes.test.ts`, `src/routeMirror.ts` (+ its test), `src/pages/PageSwitch.tsx`, `src/store.ts`
- Create: `src/pages/PluginPage.tsx`

**Interfaces:**
- Consumes: `usePoint("pages")`, `pluginPageState`, `PageEntry`.
- Produces: `Route` member `{ name: "plugin"; pluginId: string; viewId: string }`; path `/plugin/<pluginId>/<viewId>`; `Exists.pluginPage(pluginId: string, viewId: string): boolean`.

Rules:
- `parseRoute`: exactly three segments, both ids non-empty and matching `/^[a-z0-9][a-z0-9._-]*$/i`; anything else is home.
- `sameRoute`: both ids equal.
- `resolveRoute`: `e.pluginPage(...) ? r : HOME`.
- `mirrorOf` for `plugin`: `selectedProjectId: kept()`, `selectedRootChatId: null`, `globalView: null`, `canvasOpen: false`, `centerMode: prev.centerMode`. It is not a workspace route (`isWorkspaceRoute` false), so leaving it uses `coverExit` like Now.
- `store.ts`: `existsIn` and `launchExists` implement `pluginPage` by looking the id up in `list("pages")` (`launchExists` may answer `false`: plugins are not loaded yet at launch, and only project routes are remembered). The hardcoded cover list in `closeRootChat` (`"room" | "now" | "work" | "docs" | "agent" | "lead"`) gains `"plugin"`. The registry is NOT subscribed to for re-applying the route: when a page's plugin unloads, the route stays and the page shows the missing state.
- `PageSwitch`: `case "plugin"` → `<ErrorBoundary key={\`plugin:${pluginId}:${viewId}\`} name={\`plugin:${pluginId}\`}><PluginPage pluginId viewId /></ErrorBoundary>`.
- `PluginPage`: `pluginPageState(usePoint("pages"), pluginId, viewId)`; an entry renders its component inside a full-size container; missing renders the text `This page's plugin is not running.` and a button `Go back` that calls the store's existing cover-exit action (the one `closeRootChat` uses).

- [ ] **Step 1: Write the failing tests**

```ts
// routes.test.ts — add to the round-trip table
["/plugin/linear/issues", { name: "plugin", pluginId: "linear", viewId: "issues" }],
// add to the junk-is-home list
"/plugin", "/plugin/linear", "/plugin/linear/issues/extra", "/plugin//issues", "/plugin/li near/x",
// resolveRoute
it("a plugin page resolves only while its plugin has registered it", () => {
  const r = { name: "plugin", pluginId: "a", viewId: "x" } as const;
  expect(resolveRoute(r, { ...exists, pluginPage: () => true })).toEqual(r);
  expect(resolveRoute(r, { ...exists, pluginPage: () => false })).toEqual(HOME);
});
it("sameRoute compares both ids", () => {
  const a = { name: "plugin", pluginId: "a", viewId: "x" } as const;
  expect(sameRoute(a, { ...a })).toBe(true);
  expect(sameRoute(a, { ...a, viewId: "y" })).toBe(false);
});
// routeMirror test
it("a plugin page keeps the last project and clears the covers", () => {
  const out = mirrorOf({ name: "plugin", pluginId: "a", viewId: "x" }, { ...prev, selectedProjectId: "p1", globalView: "now", selectedRootChatId: "c", canvasOpen: true });
  expect(out).toMatchObject({ selectedProjectId: "p1", globalView: null, selectedRootChatId: null, canvasOpen: false });
});
```

Use the existing fixtures in those test files (`exists`, `prev`) and add `pluginPage: () => false` to the shared `exists` fixture.

- [ ] **Step 2: Run to see them fail** — `pnpm test src/router src/routeMirror.test.ts` → FAIL.
- [ ] **Step 3: Implement.** `tsc` will list every exhaustive switch the new member breaks; give each a case.
- [ ] **Step 4: Run** `pnpm test && pnpm exec tsc --noEmit` → PASS, including `store.routeSeam.test.ts`.
- [ ] **Step 5: Commit** — `feat(plugins): a plugin page is a route`

---

### Task 4: Sidebar rows and status items

**Files:**
- Modify: `src/components/Sidebar.tsx`

**Interfaces:**
- Consumes: `usePoint("sidebarItems")`, `usePoint("statusItems")`, `PluginSlot`, the current route (`useRoute`), `sameRoute`.

Rules:
- Plugin rows render inside `.nav-rows`, after Docs, each as the existing `NavRow`: `label`, `icon` (the entry's, else the existing `FileIcon`), `onSelect` wrapped in try/catch that reports through `reportPluginError`, `selected` when the entry has `pageViewId` and the route is that plugin page.
- Status items render in a new `<div className="plugin-status tw:flex tw:flex-wrap tw:gap-2 tw:px-3 tw:py-1">` between `<UsagePanel/>` and `.add-bar`, each inside `PluginSlot`; the div is not rendered when there are none.
- Extract the selection rule as `sidebarItemSelected(entry: SidebarItemEntry, route: Route): boolean` in `src/extensions/select.ts` with a test (true only for the same plugin and view on a `plugin` route).

- [ ] **Step 1: Write the failing test** (`select.test.ts`)

```ts
it("a sidebar row is selected on its own page only", () => {
  const e = { id: "a:s", pluginId: "a", label: "S", onSelect() {}, pageViewId: "x" };
  expect(sidebarItemSelected(e, { name: "plugin", pluginId: "a", viewId: "x" })).toBe(true);
  expect(sidebarItemSelected(e, { name: "plugin", pluginId: "a", viewId: "y" })).toBe(false);
  expect(sidebarItemSelected(e, { name: "now" })).toBe(false);
  expect(sidebarItemSelected({ ...e, pageViewId: undefined }, { name: "plugin", pluginId: "a", viewId: "x" })).toBe(false);
});
```

`select.ts` may import the `Route` TYPE from `src/router/routes.ts` (store-free).

- [ ] **Step 2: Run to see it fail**, **Step 3: implement**, **Step 4:** `pnpm test src/extensions && pnpm exec tsc --noEmit && pnpm build` → PASS.
- [ ] **Step 5: Commit** — `feat(plugins): plugin rows in the sidebar and status items above the footer`

---

### Task 5: Right-column tabs

**Files:**
- Modify: `src/components/RightColumn.tsx`, `src/rightTabs.ts`, `src/store.ts`

**Interfaces:**
- Consumes: `usePoint("rightTabs")`, `activeTabOr`, `PluginSlot`, `RightTabProps`.
- Produces: `rightTabs.ts` — `export type PluginTabId = \`plugin:${string}\``; `TopTab`/`BottomTab` stay the built-in unions; the store fields become `topTab: TopTab | PluginTabId`, `bottomTab: BottomTab | PluginTabId`.

Rules:
- Each strip shows its built-in tabs, then the plugin tabs of that zone (`PanelTab`, id `plugin:<registry id>`).
- The shown tab is `activeTabOr(storeValue, builtIns, pluginTabsOfZone, "files" | "terminals")`; when that differs from the store value, an effect writes the fallback back (the same pattern the Activity tab's fallback at lines 82-84 uses).
- A plugin tab's body renders only while active, inside `PluginSlot`, with `{ projectId, sessionId, dir }` taken from what `RightColumn` already has for its built-in tabs (`dir` is the effective session directory, never `workingDirOf`).
- `TerminalsTab` stays mounted exactly as now, with `tabActive={bottomTab === "terminals"}`; it must not become conditional.
- `revealInTree` still forces `"files"`.

- [ ] **Step 1:** add to `select.test.ts` a case that `activeTabOr("terminals", ["terminals","session","activity"], [{ id: "a:t" }], "terminals")` is `"terminals"` and that a plugin id of the OTHER zone (not in the list passed) falls back.
- [ ] **Step 2: implement.**
- [ ] **Step 3:** `pnpm test && pnpm exec tsc --noEmit && pnpm build` → PASS (`store.seam.test.ts` must still pass: no new `workingDirOf`).
- [ ] **Step 4: Commit** — `feat(plugins): plugin tabs in the right column`

---

### Task 6: Settings pages

**Files:**
- Modify: `src/settingsNav.ts`, `src/settingsNav.test.ts`, `src/components/Settings.tsx`, `src/components/CommandPalette.tsx`, `src/store.ts` (the `settingsTab` type only)

**Interfaces:**
- Consumes: `usePoint("settingsPages")`, `activeTabOr`, `PluginSlot`.
- Produces (`settingsNav.ts`):

```ts
export type PluginSettingsTab = `plugin:${string}`;
export type AnySettingsTab = SettingsTab | PluginSettingsTab;
export function withPluginSections(pages: readonly { id: string; label: string; keywords: string }[]): SettingsSection<AnySettingsTab>[];
// SECTIONS, with one section per page (id `plugin:<registry id>`, group "Extensions") inserted directly after the built-in "plugins" section, in the order given
```

`SettingsSection` becomes generic over its id type with `SettingsTab` as the default, so existing uses compile unchanged. `matchSections` and `groupSections` already take the list as a parameter.

Rules:
- The nav is built from `withPluginSections(usePoint("settingsPages"))`.
- The selected tab is `activeTabOr(tab, SECTIONS ids, pages, "agents")`.
- A plugin tab's body is its component inside `PluginSlot`, inside the existing per-tab `ErrorBoundary`, under a heading with the page's label.
- The palette's `SETTINGS_PAGES` list is followed by one `Settings: <label>` command per plugin page.

- [ ] **Step 1: Write the failing tests** (`settingsNav.test.ts`)

```ts
it("plugin pages sit in Extensions, right after Plugins, and the group order is unchanged", () => {
  const out = withPluginSections([{ id: "a:g", label: "Linear", keywords: "issues" }]);
  const i = out.findIndex((s) => s.id === "plugins");
  expect(out[i + 1]).toMatchObject({ id: "plugin:a:g", label: "Linear", group: "Extensions", keywords: "issues" });
  expect(groupSections(out).map((g) => g.title)).toEqual(groupSections(SECTIONS).map((g) => g.title));
});
it("search finds a plugin page by keyword", () => {
  const out = withPluginSections([{ id: "a:g", label: "Linear", keywords: "issues" }]);
  expect(matchSections("issues", out).map((s) => s.id)).toContain("plugin:a:g");
});
it("no pages means the list is SECTIONS", () => { expect(withPluginSections([])).toEqual([...SECTIONS]); });
```

Match the real shape `groupSections` returns (read it first; the title field may be named differently).

- [ ] **Step 2: Run to see them fail**, **Step 3: implement**, **Step 4:** `pnpm test && pnpm exec tsc --noEmit && pnpm build` → PASS.
- [ ] **Step 5: Commit** — `feat(plugins): plugin pages in Settings`

---

### Task 7: Context-menu items

**Files:**
- Modify: `src/components/Sidebar.tsx` (session and project menus), `src/components/FileTree.tsx`

**Interfaces:**
- Consumes: `usePoint("contextMenuItems")`, `menuItemsFor`, `MenuTarget`.

Rules:
- In each of the three menus, the plugin items for that target render as a block directly above the menu's final destructive group (Delete / Remove Project / the file Delete), preceded by a `div.context-menu-sep` when there is at least one plugin item. In a menu state with no destructive group (the file menu on empty space), they render last.
- Each is a `<button>` with the entry's label, `className="danger"` when `danger`; clicking calls `run(target)` inside try/catch (reported with `reportPluginError(pluginId, "menu:<id>", e)`) and then closes the menu the way the neighbouring items do.
- Targets: session `{ kind: "session", projectId: menu.projectId, sessionId }`; project `{ kind: "project", projectId }`; file `{ kind: "file", projectId, rootDir, path: entry.path, isDir: entry.isDir }` (use `DirEntry`'s real field names). No file item is shown for the empty-space menu (`entry === null`).

- [ ] **Step 1: implement** (the pure filter is already tested in Task 1).
- [ ] **Step 2:** `pnpm test && pnpm exec tsc --noEmit && pnpm build` → PASS.
- [ ] **Step 3: Commit** — `feat(plugins): plugin items in the session, project and file menus`

---

### Task 8: Themes

**Files:**
- Modify: `src/themes.ts`, `src/themes.test.ts` (create if absent), `src/components/ThemeSwitcher.tsx`, `src/store.ts`, and the three `THEMES[...]` consumers (`GitGraph.tsx`, `src/monaco/setup.ts`, `Terminal.tsx`) only where they index by the active id

**Interfaces:**
- Consumes: `list("themes")`, `subscribe("themes")`, `ThemeEntry`.
- Produces (`themes.ts`):

```ts
export type PluginThemeId = `plugin:${string}`;
export type AnyThemeId = ThemeId | PluginThemeId;
export function composeTheme(entry: ThemeEntry): Theme;      // the base built-in theme (unknown base → DEFAULT_THEME_ID) with `label`, `appearance`, and ONLY the cssVars whose key the base theme defines, overridden
export function themeById(id: string, plugin: readonly ThemeEntry[]): Theme | null;   // built-in, or composed plugin theme for `plugin:<registry id>`, else null
export function resolveActiveTheme(pref: string, systemDark: boolean, plugin: readonly ThemeEntry[]): { id: AnyThemeId; theme: Theme };
// a pref naming a plugin theme that is not registered resolves to the default built-in theme
```

Rules:
- `composeTheme` drops any cssVar key the base theme does not define, so switching away from a plugin theme leaves no stray variable (`applyTheme` sets each key of the theme it is given).
- `ThemePref` accepts `PluginThemeId`. `readStoredPref` returns a stored `plugin:*` value as it is (it no longer rejects it as invalid); `writeStoredPref` stores it.
- `applyTheme` takes a `Theme` (or an id resolved through `themeById`) so plugin themes recolour terminals, Monaco and the git graph through the same code path; consumers that index `THEMES[activeThemeId]` go through `themeById`.
- `store.ts`: one `subscribe("themes", ...)` installed where the theme is first applied: when the stored pref names a plugin theme, re-resolve and apply on every change of the `themes` point (this is what applies a plugin's theme once the plugin loads, and what falls back when it unloads). The stored pref is not rewritten by a fallback.
- `ThemeSwitcher`: built-in themes in `ORDER`, then plugin themes by label; selecting one calls `setThemePref("plugin:<registry id>")`.
- The native menu's three `theme:*` items are unchanged.

- [ ] **Step 1: Write the failing tests** (`themes.test.ts`; `themes.ts` must stay importable under node — if it imports xterm or Monaco at module scope today, test only the pure functions by moving them to `src/themeCompose.ts` and re-exporting)

```ts
const entry = (over: Partial<ThemeEntry> = {}): ThemeEntry => ({ id: "a:t", pluginId: "a", label: "Mine", appearance: "dark", base: "warm-near-black", cssVars: { "--accent": "#ff0000", "--not-a-theme-var": "1" }, ...over });
it("composes over the base and drops unknown variables", () => {
  const t = composeTheme(entry());
  expect(t.cssVars["--accent"]).toBe("#ff0000");
  expect("--not-a-theme-var" in t.cssVars).toBe(false);
  expect(Object.keys(t.cssVars).sort()).toEqual(Object.keys(THEMES["warm-near-black"].cssVars).sort());
  expect(t.label).toBe("Mine");
});
it("an unknown base uses the default theme", () => {
  expect(Object.keys(composeTheme(entry({ base: "nope" })).cssVars).sort()).toEqual(Object.keys(THEMES[DEFAULT_THEME_ID].cssVars).sort());
});
it("a stored plugin theme resolves to the default until it is registered", () => {
  expect(resolveActiveTheme("plugin:a:t", true, []).id).toBe(DEFAULT_THEME_ID);
  expect(resolveActiveTheme("plugin:a:t", true, [entry()]).id).toBe("plugin:a:t");
  expect(resolveActiveTheme("plugin:a:t", true, [entry()]).theme.cssVars["--accent"]).toBe("#ff0000");
});
it("built-in prefs and auto are unchanged", () => {
  expect(resolveActiveTheme("warm-light", true, []).id).toBe("warm-light");
  expect(["warm-near-black", "warm-dim", "warm-light"]).toContain(resolveActiveTheme("auto", true, []).id);
});
it("themeById answers null for nonsense", () => { expect(themeById("plugin:zz", [])).toBeNull(); });
```

- [ ] **Step 2: Run to see them fail**, **Step 3: implement**, **Step 4:** `pnpm test && pnpm exec tsc --noEmit && pnpm build` → PASS.
- [ ] **Step 5: Commit** — `feat(plugins): a plugin can add a theme`

---

### Task 9: Example, manual, end-to-end, docs

**Files:**
- Create: `examples/plugins/hello-views/manifest.json`, `main.js`, `README.md`
- Create: `src-tauri/resources/conduit-plugin/skills/conduit-plugins/SKILL.md`, `src/plugins/app/skill.test.ts`
- Create: `e2e/plugin-views.e2e.ts`
- Modify: `CHANGELOG.md`, `CLAUDE.md`

**Interfaces:**
- Consumes: everything above.

`hello-views` (`id: "hello-views"`, `runtime: "app"`, `apiVersion: 1`, `minAppVersion` = the version in `package.json`), plain CommonJS with `React.createElement` and no build step. It adds: a page `home` whose body is the text `Hello from a plugin page`; a sidebar row `Hello` opening it; a top right-column tab `Hello` showing `Hello tab for <projectId>`; a Settings page `Hello` with the text `Hello settings`; a status item with the text `hello`; a session menu item `Say hello` that toasts `Hello, <sessionId>`; a theme `Hello Red` (dark, `--accent: #ff5555`).

`SKILL.md` (frontmatter `name: conduit-plugins`, `description` saying when to use it: the person asks for a Conduit plugin, or to add a page, panel, command or theme to Conduit without changing Conduit). It teaches, in this order: where a plugin lives and the three files; the manifest; the `Plugin` class and lifecycle; each `add…` method with a two-line example; events; `loadData`/`saveData`; the rules that bite (share the host's React, namespaced CSS only, never touch `.term-stack`, never define `.hidden`/`.visible`, navigate with `openPage` or `app.router`, shortcuts need Cmd/Ctrl or Alt); how to test (developer mode, the Plugins page, safe mode); and that approval is the person's to give — the agent writes the folder and tells the person to turn it on. It names `examples/plugins/hello-views` as the model.

`skill.test.ts` reads `SKILL.md` and `conduit.d.ts` with node `fs` and asserts: every `` `addXxx` `` / `` `openPage` `` / `` `loadData` `` / `` `saveData` `` / `` `registerEvent` `` name in backticks in the manual is declared in `conduit.d.ts`; every `add…` method declared in `conduit.d.ts` is named in the manual; every event name in `AppEventName` is named in the manual.

- [ ] **Step 1: Write `skill.test.ts`, see it fail** (`SKILL.md` missing), then write the manual until it passes.
- [ ] **Step 2: Write the example plugin**; trace it by hand against `plugin.ts` and `api.ts`.
- [ ] **Step 3: Write the e2e spec** modelled on `e2e/app-plugin.e2e.ts` (same copy-into-data-dir, approve and palette helpers). Assertions, in order:
  1. After approving `Hello views`, the sidebar has a row `Hello`; clicking it shows `Hello from a plugin page`.
  2. Settings search for `Hello` lists a `Hello` page; opening it shows `Hello settings`.
  3. With a project open, the right column has a tab `Hello`; selecting it shows text starting `Hello tab for`. (Create the project the way `e2e/new-project.e2e.ts` does, in a fresh non-git temp dir; skip this assertion with a logged reason if that spec's helper cannot be reused without starting an agent.)
  4. The theme switcher lists `Hello Red`; choosing it sets `--accent` on the root element to `#ff5555`; choosing the default theme restores the previous value.
  5. Back on the plugin page, turning the plugin off in Settings leaves the app running, shows `This page's plugin is not running.`, and the sidebar row, the status item `hello` and the Settings page are gone.
  6. `logs/conduit.log` exists and has no CSP violation line.
- [ ] **Step 4: Docs.** `CHANGELOG.md` under `## Unreleased`:

```
- **Added — plugins can add to the app.** A full-access plugin can now add its own page
  with a row in the sidebar, a tab in the right column, a page in Settings, an item above
  the sidebar's footer, entries in the session, project and file menus, and a theme. Each
  goes away when the plugin is turned off.
- **Added — ask an agent for a plugin.** Claude sessions started by Conduit carry a manual
  for writing Conduit plugins. Ask for one and the agent writes the folder; you turn it on.
```

`CLAUDE.md`: extend `## Where app plugins live` with a bullet per rule that bites: the seven points and that built-ins are not registry entries yet; `PluginSlot` and where it must not be used (around `TerminalsTab`, `WorkspacePage`, `CanvasPage`); the `plugin` route (cover route, `Exists.pluginPage`, no re-resolve on unload, the missing state); tab and Settings fallbacks through `activeTabOr`; `composeTheme` dropping unknown variables and the stored pref surviving a missing plugin; the manual and the test that ties it to `conduit.d.ts`. Update "Where routing lives"'s route table line to include `/plugin/:pluginId/:viewId`.
- [ ] **Step 5: Light gate** — `pnpm test && pnpm exec tsc --noEmit && pnpm build` → PASS. The controller runs `pnpm build:e2e` and both plugin e2e specs.
- [ ] **Step 6: Commit** — `feat(plugins): example views plugin, the plugin-writing manual, e2e and docs`

---

## Not in this plan

Converting built-in entries to registry entries; native primitives (files, programs, HTTP, secrets); agent contributions; the background process. No Rust changes, so the Windows and Linux legs are unaffected beyond the bundled `SKILL.md` resource.
