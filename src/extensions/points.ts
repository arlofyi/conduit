// The extension points a plugin can contribute to. Types only, plus the list of names the
// registry builds its slot table from. Pure -- must never import the store or Tauri.

import type { ComponentType, ReactNode } from "react";
import type { CommandEntry } from "./registry";

interface Base {
  id: string;
  order?: number;
  pluginId: string;
}

export interface PageEntry extends Base {
  viewId: string;
  title: string;
  component: ComponentType;
}
export interface SidebarItemEntry extends Base {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  pageViewId?: string;
}
export interface RightTabProps {
  projectId: string;
  sessionId: string | null;
  dir: string | null;
}
export interface RightTabEntry extends Base {
  label: string;
  zone: "top" | "bottom";
  component: ComponentType<RightTabProps>;
}
export interface SettingsPageEntry extends Base {
  label: string;
  keywords: string;
  component: ComponentType;
}
export interface StatusItemEntry extends Base {
  component: ComponentType;
}
export type MenuTarget =
  | { kind: "session"; projectId: string; sessionId: string }
  | { kind: "project"; projectId: string }
  | { kind: "file"; projectId: string; rootDir: string; path: string; isDir: boolean };
export interface ContextMenuItemEntry extends Base {
  target: MenuTarget["kind"];
  label: string;
  danger?: boolean;
  when?: (t: MenuTarget) => boolean;
  run: (t: MenuTarget) => void;
}
export interface ThemeEntry extends Base {
  label: string;
  appearance: "dark" | "light";
  base: string;
  cssVars: Record<string, string>;
}

export interface Points {
  commands: CommandEntry;
  pages: PageEntry;
  sidebarItems: SidebarItemEntry;
  rightTabs: RightTabEntry;
  settingsPages: SettingsPageEntry;
  statusItems: StatusItemEntry;
  contextMenuItems: ContextMenuItemEntry;
  themes: ThemeEntry;
}
export type Point = keyof Points;

export const POINT_NAMES = [
  "commands",
  "pages",
  "sidebarItems",
  "rightTabs",
  "settingsPages",
  "statusItems",
  "contextMenuItems",
  "themes",
] as const satisfies readonly Point[];

// Fails `tsc` when a key is added to `Points` without being listed above.
type Missing = Exclude<Point, (typeof POINT_NAMES)[number]>;
const _everyPointHasASlot: [Missing] extends [never] ? true : never = true;
void _everyPointHasASlot;
