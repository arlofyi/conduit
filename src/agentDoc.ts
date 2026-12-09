// src/agentDoc.ts — rules for the Agent profile's document reader (a memory file or a
// skill's SKILL.md). NO Tauri / Zustand / React imports.
//
// The agent writes these files while it works, and Rust's writer replaces the file with
// whatever it is handed. So the reader checks, right before a save, that the file still says
// what it said when it was opened.

export type DocKind = "memory" | "skill";

/** The shape of `ProfileSection` this module reads (the store's type has more). */
export interface DocSection {
  id: string;
  items: Array<{ name: string; key?: string | null; body?: string | null }>;
}

/** Rust ends a preview it cut short with this (`agent_profile.rs`). */
export const TRUNCATED_MARK = "… truncated";

/** A cut-short preview must never be written back: the save would delete the rest. */
export const isTruncated = (body: string): boolean => body.endsWith(TRUNCATED_MARK);

/** Which kind of document a section's rows are. */
export const kindOfSection = (sectionId: string): DocKind =>
  sectionId === "skills" ? "skill" : "memory";

/**
 * The text a document has in a profile read, or null when the read does not list it.
 * A memory document is addressed by its file name, a skill by its directory name (`key`).
 */
export function docBody(
  sections: readonly DocSection[] | undefined,
  kind: DocKind,
  key: string,
): string | null {
  for (const s of sections ?? []) {
    if (kindOfSection(s.id) !== kind) continue;
    for (const it of s.items) {
      if ((it.key ?? it.name) === key && typeof it.body === "string") return it.body;
    }
  }
  return null;
}

/**
 * Whether a save may go ahead: only when the file still reads as it did when opened.
 * `now` is null when the fresh read no longer lists the document.
 */
export function saveVerdict(opened: string, now: string | null): "save" | "changed" {
  return now === opened ? "save" : "changed";
}

/**
 * Whether a click on the backdrop closes the reader. Only a press that BEGAN on the
 * backdrop counts (a text selection dragged past the box's edge ends there and fires a
 * click on it), and never with unsaved text.
 */
export function backdropCloses(pressBeganOnBackdrop: boolean, dirty: boolean): boolean {
  return pressBeganOnBackdrop && !dirty;
}

/**
 * The second column of an MCP server's row. A connected service's address carries that
 * service's key (see "Where services live"), so it is never shown: the row says what it is.
 */
export function mcpRowDetail(srv: {
  serviceId?: string | null;
  transport?: string;
  url?: string | null;
  command?: string | null;
}): string {
  if (srv.serviceId) return "connected service";
  return srv.transport === "http" ? (srv.url ?? "http") : (srv.command ?? "stdio");
}
