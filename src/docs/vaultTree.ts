// The shapes the Docs sidebar draws, built from the vault index. Pure.

import type { NoteMeta, VaultIndex } from "./types";

/** A vault path being dragged from the tree (to a folder, or onto a canvas). */
export const DRAG_MIME = "application/x-conduit-vault-path";

export interface TreeNode {
  /** Vault-relative path. */
  path: string;
  /** What the row shows: a note's name without `.md`, anything else as it is. */
  name: string;
  kind: "folder" | "note" | "file";
  downloaded: boolean;
  children: TreeNode[];
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The file name without `.md`; other extensions are kept. */
export function displayName(path: string): string {
  const at = path.lastIndexOf("/");
  const file = at < 0 ? path : path.slice(at + 1);
  return /\.md$/i.test(file) ? file.slice(0, -3) : file;
}

/** The folder a path is in (`""` for the vault root). */
export function folderOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

function sortTree(nodes: TreeNode[]): void {
  nodes.sort((a, b) => {
    const af = a.kind === "folder" ? 0 : 1;
    const bf = b.kind === "folder" ? 0 : 1;
    return af - bf || collator.compare(a.name, b.name) || (a.path < b.path ? -1 : 1);
  });
  for (const n of nodes) if (n.kind === "folder") sortTree(n.children);
}

/** Folders first, then notes and files, each by name with numbers read as numbers. */
export function buildTree(index: VaultIndex): TreeNode[] {
  const roots: TreeNode[] = [];
  const folders = new Map<string, TreeNode>();
  const folder = (path: string): TreeNode[] => {
    if (path === "") return roots;
    const known = folders.get(path);
    if (known) return known.children;
    const node: TreeNode = { path, name: displayName(path), kind: "folder", downloaded: true, children: [] };
    folders.set(path, node);
    folder(folderOf(path)).push(node);
    return node.children;
  };
  for (const f of index.folders) folder(f);
  for (const n of index.notes) {
    folder(folderOf(n.path)).push({
      path: n.path,
      name: displayName(n.path),
      kind: "note",
      downloaded: n.downloaded,
      children: [],
    });
  }
  for (const f of index.files) {
    folder(folderOf(f.path)).push({
      path: f.path,
      name: displayName(f.path),
      kind: "file",
      downloaded: f.downloaded,
      children: [],
    });
  }
  sortTree(roots);
  return roots;
}

export interface TagNode {
  /** The whole tag, e.g. `area/work`. */
  tag: string;
  /** Its last part, e.g. `work`. */
  label: string;
  /** Notes carrying this tag or any tag under it. */
  count: number;
  children: TagNode[];
}

/** Tags as a tree: `a/b` sits under `a`, and a parent counts its children's notes. */
export function buildTagTree(notes: NoteMeta[]): TagNode[] {
  const roots: TagNode[] = [];
  const byKey = new Map<string, TagNode>();
  const seen = new Map<string, Set<string>>();
  const node = (tag: string): TagNode => {
    const key = tag.toLowerCase();
    const known = byKey.get(key);
    if (known) return known;
    const at = tag.lastIndexOf("/");
    const made: TagNode = { tag, label: at < 0 ? tag : tag.slice(at + 1), count: 0, children: [] };
    byKey.set(key, made);
    seen.set(key, new Set());
    if (at < 0) roots.push(made);
    else node(tag.slice(0, at)).children.push(made);
    return made;
  };
  for (const n of notes) {
    for (const tag of n.tags) {
      const parts = tag.split("/").filter((p) => p !== "");
      for (let i = 1; i <= parts.length; i++) {
        const prefix = parts.slice(0, i).join("/");
        const t = node(prefix);
        const who = seen.get(prefix.toLowerCase());
        if (who && !who.has(n.path)) {
          who.add(n.path);
          t.count += 1;
        }
      }
    }
  }
  const sort = (list: TagNode[]): void => {
    list.sort((a, b) => collator.compare(a.label, b.label));
    for (const t of list) sort(t.children);
  };
  sort(roots);
  return roots;
}

/** Where other notes link to `path`: one entry per linking line, self-links left out. */
export function backlinks(index: VaultIndex, path: string): { from: string; line: number }[] {
  const out: { from: string; line: number }[] = [];
  for (const n of index.notes) {
    if (n.path === path) continue;
    const lines = new Set<number>();
    for (const l of n.links) {
      if (l.resolved === path && !lines.has(l.line)) {
        lines.add(l.line);
        out.push({ from: n.path, line: l.line });
      }
    }
  }
  return out;
}

/**
 * The notes that carry a tag, or any tag nested under it, wherever it was written
 * (frontmatter or body). This is what the Tags pane counts, so a click on a tag must be
 * answered from here: a text search for `#tag` misses frontmatter tags and matches
 * `#tagger`.
 */
export function notesWithTag(notes: NoteMeta[], tag: string): string[] {
  const want = tag.replace(/^#/, "").toLowerCase();
  if (want === "") return [];
  return notes
    .filter((n) =>
      n.tags.some((t) => {
        const have = t.toLowerCase();
        return have === want || have.startsWith(`${want}/`);
      }),
    )
    .map((n) => n.path);
}

/**
 * Where a rename lands, or null when it would change nothing. A note stays a note: its
 * `.md` is not shown while renaming, and one typed anyway is not doubled.
 */
export function renamedPath(path: string, kind: TreeNode["kind"], typed: string): string | null {
  let name = typed.trim();
  if (kind === "note") name = name.replace(/\.md$/i, "");
  if (name === "") return null;
  const dir = folderOf(path);
  const to = (dir === "" ? "" : `${dir}/`) + name + (kind === "note" ? ".md" : "");
  return to === path ? null : to;
}
