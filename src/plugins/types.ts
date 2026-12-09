export type PluginPermission =
  | "commands"
  | "hooks:session"
  | "hooks:fleet"
  | "hooks:lifecycle"
  | "notifications"
  | "clipboard:write"
  | "net";

/** Where a plugin runs: a sandboxed Worker (default) or inside the app window as trusted code. */
export type PluginRuntime = "worker" | "app";

export interface CommandContribution { id: string; title: string; hotkey?: string; }
export interface McpServerContribution { command?: string; args?: string[]; env?: Record<string, string>; url?: string; }
export interface Contributes {
  commands?: CommandContribution[]; hooks?: string[];
  skills?: string[]; mcpServers?: Record<string, McpServerContribution>;
}

export interface PluginManifest {
  id: string; name: string; version: string;
  author?: string; description?: string;
  minAppVersion: string; main?: string;
  permissions?: PluginPermission[];
  contributes?: Contributes;
  runtime?: PluginRuntime;
  apiVersion?: number;
  /** Extra files (relative paths) the approval covers. */
  files?: string[];
  /** One background program the plugin runs. */
  service?: { command: string; args?: string[]; env?: Record<string, string> };
}

export interface PluginRecord {
  id: string; enabled: boolean;
  grantedPermissions: PluginPermission[];
  consentedVersion: string;
  /** The content hash the user approved (app plugins). Absent until approved. */
  consentedHash?: string;
  /** Developer mode: runs without approval and reloads on change. */
  dev?: boolean;
}

export interface PluginDescriptor {
  id: string; path: string;
  manifest: PluginManifest | null;
  problems: string[];
  record: PluginRecord | null;
  /** Hash of the plugin's files as they are on disk now. */
  contentHash: string;
  /** Where it was installed from (Install from Git); null for a folder placed by hand. */
  source?: PluginSource | null;
}

export interface PluginSource { url: string; ref: string; commit: string; installedAt: number }

export type PluginRuntimeStatus =
  | "disabled" | "running" | "errored" | "incompatible" | "needs-consent" | "needs-approval";

/** "worker" unless the manifest says "app". */
export function runtimeOf(d: PluginDescriptor): PluginRuntime {
  return d.manifest?.runtime === "app" ? "app" : "worker";
}
