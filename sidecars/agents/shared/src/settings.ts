/**
 * What you chose in Settings. One object, grouped the way the pane is, so
 * the pane, the sidecar and anything that reads a choice all name it the
 * same way: settings.sessions.host.
 *
 * Every key has a default. The sidecar stores only what you changed, so a
 * new key in a later version simply takes its default.
 */

import { API_PREFIX } from "./api";

/** One of the three themes by id, or "auto" to follow the system. */
export type ThemeChoice = "auto" | "warm-near-black" | "warm-dim" | "warm-light";

/** Where a new session runs: in Rooms' own terminals, or in the Conduit app. */
export type SessionHost = "rooms" | "conduit";

/** How much a session's agent may do before it has to ask. The names are Claude Code's own. */
export type PermissionMode = "default" | "acceptEdits" | "plan" | "bypassPermissions";

/** A Claude login other than the machine's own: a name for it, and the folder its sign-in lives in. */
export interface ClaudeAccount {
  id: string;
  label: string;
  /** Handed to the agent as CLAUDE_CONFIG_DIR. */
  configDir: string;
}

export interface Settings {
  general: {
    /** Open the app on the view you left it on. Off, it opens on nothing. */
    restoreLastView: boolean;
  };
  appearance: {
    theme: ThemeChoice;
    /** The size of everything in the window, in percent. */
    zoom: number;
    /** "system" follows the Mac's Reduce Motion setting. "reduced" turns motion off here regardless. */
    motion: "system" | "reduced";
  };
  sessions: {
    host: SessionHost;
    /** Which agent a new session runs, by its id: "claude", "codex". */
    defaultAgent: string;
    permissionMode: PermissionMode;
    /** Null leaves the choice to the agent. */
    defaultModel: string | null;
    defaultEffort: string | null;
    /** New sessions work on a branch of their own, in a separate worktree. */
    ownBranch: boolean;
    /** Stop sessions that finished a while ago and have nothing running. */
    idleStop: boolean;
    idleStopMinutes: number;
    /** How a session opens: as a conversation, or as its terminal. */
    view: "chat" | "terminal";
    terminalFontSize: number;
  };
  accounts: {
    /** Empty means every session uses the machine's own Claude login. */
    list: ClaudeAccount[];
    /** The account new sessions use. Null is the machine's own login. */
    defaultId: string | null;
  };
  conduit: {
    /** Keep the project list in step with the Conduit app's. */
    importProjects: boolean;
  };
  notifications: {
    /** Tell you when a session stops to ask you something. */
    needsYou: boolean;
    /** Tell you when a session finishes its turn. */
    finished: boolean;
  };
}

export type SettingsGroup = keyof Settings;

export const DEFAULT_SETTINGS: Settings = {
  general: { restoreLastView: true },
  appearance: { theme: "warm-near-black", zoom: 100, motion: "system" },
  sessions: {
    host: "rooms",
    defaultAgent: "claude",
    permissionMode: "acceptEdits",
    defaultModel: null,
    defaultEffort: null,
    ownBranch: false,
    idleStop: false,
    idleStopMinutes: 30,
    view: "chat",
    terminalFontSize: 12,
  },
  accounts: { list: [], defaultId: null },
  conduit: { importProjects: true },
  notifications: { needsYou: true, finished: false },
};

/** The limits the pane's controls and the sidecar's checks share. */
export const SETTING_LIMITS = {
  zoom: { min: 80, max: 130, step: 5 },
  idleStopMinutes: { min: 5, max: 240, step: 5 },
  terminalFontSize: { min: 10, max: 18, step: 1 },
} as const;

export const ACCOUNT_LABEL_MAX_LENGTH = 40;
export const ACCOUNTS_MAX = 12;

/** Send only what changes: any groups, and within each, any keys. */
export type SettingsPatch = { [Group in SettingsGroup]?: Partial<Settings[Group]> };

export const settingsRoutes = {
  settings: () => `${API_PREFIX}/settings`,
  /** Checks a folder you typed for an account before it is saved. */
  accountFolder: () => `${API_PREFIX}/settings/account-folder`,
  /** Where Rooms keeps its data on this Mac. */
  dataFolder: () => `${API_PREFIX}/settings/data-folder`,
  /** Opens that folder in Finder. */
  revealDataFolder: () => `${API_PREFIX}/settings/data-folder/reveal`,
} as const;

export interface SettingsResponse {
  settings: Settings;
}

export interface CheckAccountFolderRequest {
  path: string;
}

/** What a typed folder turned out to be. `problem` is a sentence fit for the screen, null when it will do. */
export interface AccountFolderResponse {
  /** The folder with "~" and relative parts resolved, as it will be stored. */
  path: string;
  problem: string | null;
  /** True when the folder already holds a Claude sign-in. A folder without one works, and asks you to sign in on first use. */
  signedIn: boolean;
}

export interface DataFolderResponse {
  path: string;
  /** The files in it worth knowing about, each with what it holds. */
  files: Array<{ name: string; holds: string; bytes: number | null }>;
}
