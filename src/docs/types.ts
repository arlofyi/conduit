// Wire types for the Docs vault: what the Rust `vault_*` commands return (camelCase).
// Kept free of imports so every pure module under src/docs can use them in node tests.

export interface RegisteredVault {
  id: string;
  path: string;
  name: string;
  open: boolean;
  lastOpened: number;
}

export type VaultStatus =
  | { state: "attached"; path: string; name: string }
  | { state: "choose"; vaults: RegisteredVault[] }
  | { state: "none"; suggestedPath: string }
  | { state: "unreadable"; path: string; reason: string };

export interface Heading {
  level: number;
  text: string;
  line: number;
}

/** A link as written in a note. `line` is 0-based; a same-note link has an empty target. */
export interface Link {
  raw: string;
  target: string;
  heading: string | null;
  block: string | null;
  alias: string | null;
  embed: boolean;
  line: number;
}

export interface ResolvedLink extends Link {
  /** The vault path this points at, or null for a note that does not exist yet. */
  resolved: string | null;
  /** The frontmatter property holding this link; absent for a link in the body. */
  via?: string;
}

export interface NoteMeta {
  path: string;
  name: string;
  mtimeMs: number;
  /** When the file was made (the modified time where the filesystem keeps no other). */
  createdMs: number;
  size: number;
  /** False for an iCloud placeholder: the note is not on this computer yet. */
  downloaded: boolean;
  /** False when the text was not read (not downloaded, too large, or not text). */
  scanned: boolean;
  aliases: string[];
  tags: string[];
  links: ResolvedLink[];
  headings: Heading[];
  /** Every frontmatter property, as the index read it (capped in Rust). */
  properties: Record<string, unknown>;
}

export interface FileMeta {
  path: string;
  mtimeMs: number;
  size: number;
  downloaded: boolean;
}

export interface VaultIndex {
  notes: NoteMeta[];
  files: FileMeta[];
  folders: string[];
}

export type NoteRead =
  | { kind: "text"; text: string; mtimeMs: number; size: number }
  | { kind: "notDownloaded" }
  | { kind: "tooLarge"; size: number }
  | { kind: "notText" };

export interface SearchLine {
  line: number;
  text: string;
}

export interface SearchHit {
  path: string;
  nameMatch: boolean;
  lines: SearchLine[];
}

export interface ObsidianSettings {
  newFileLocation: string | null;
  newFileFolderPath: string | null;
  attachmentFolderPath: string | null;
  useMarkdownLinks: boolean | null;
  newLinkFormat: string | null;
  alwaysUpdateLinks: boolean | null;
  userIgnoreFilters: string[];
  graph: Record<string, unknown> | null;
}

export interface VaultDiff {
  added: string[];
  changed: string[];
  removed: string[];
}

export interface VaultAsset {
  base64: string;
  mime: string;
}
