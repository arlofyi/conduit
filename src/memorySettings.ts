// The rules of Settings → Memory. Pure: the page only draws them.

export interface Readers {
  allProjects: boolean;
  projectIds: string[];
}

/** One scope, as `memory_settings` lists it. */
export interface ScopeView {
  scope: string;
  label: string;
  on: boolean;
  vaultPath: string | null;
  writePages: boolean;
  created: boolean;
  autoAccept: boolean;
  /** Ended sessions are read into proposed statements (projects only). */
  consolidate: boolean;
  /** Documents dropped in the vault are read into proposed statements. */
  enrich: boolean;
  /** Documents in the vault are read into memory at all. */
  documents: boolean;
  readers: Readers;
  bytes: number;
  pagesFolder: string | null;
  vaultFolder: string | null;
}

/** What `memory_set_scope` takes: only the fields given change. */
export interface ScopePatch {
  on?: boolean;
  vaultPath?: string;
  clearVaultPath?: boolean;
  writePages?: boolean;
  autoAccept?: boolean;
  readers?: Readers;
  consolidate?: boolean;
  enrich?: boolean;
  documents?: boolean;
}

export type ScopeKind = "global" | "profile" | "project";

export function scopeKind(key: string): ScopeKind | null {
  if (key === "global") return "global";
  if (key.startsWith("profile:")) return "profile";
  if (key.startsWith("project:")) return "project";
  return null;
}

/** Which projects may read a global or profile scope, in words. */
export function readerSummary(readers: Readers, names: Record<string, string>): string {
  if (readers.allProjects) return "Every project";
  const listed = readers.projectIds.map((id) => names[id]).filter((n): n is string => !!n).sort((a, b) => a.localeCompare(b));
  if (listed.length === 0) return "No project";
  if (listed.length === 1) return listed[0];
  if (listed.length === 2) return `${listed[0]} and ${listed[1]}`;
  return listed.join(", ");
}

export type Change =
  | { kind: "on"; value: boolean }
  | { kind: "folder"; path: string | null }
  | { kind: "pages"; value: boolean }
  | { kind: "autoAccept"; value: boolean }
  | { kind: "consolidate"; value: boolean }
  | { kind: "enrich"; value: boolean }
  | { kind: "documents"; value: boolean }
  | { kind: "reader"; readers: Readers; projectId: string; on: boolean };

export function patchFor(change: Change): ScopePatch {
  switch (change.kind) {
    case "on":
      return { on: change.value };
    case "folder":
      return change.path === null ? { clearVaultPath: true } : { vaultPath: change.path };
    case "pages":
      return { writePages: change.value };
    case "autoAccept":
      return { autoAccept: change.value };
    case "consolidate":
      return { consolidate: change.value };
    case "enrich":
      return { enrich: change.value };
    case "documents":
      return { documents: change.value };
    case "reader": {
      const ids = change.readers.projectIds.filter((id) => id !== change.projectId);
      if (change.on) ids.push(change.projectId);
      return { readers: { allProjects: change.readers.allProjects, projectIds: ids } };
    }
  }
}
