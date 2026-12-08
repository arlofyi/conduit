// Edits the editor makes on the user's behalf. Pure: each returns the change to apply.

export interface Range {
  from: number;
  to: number;
}

export interface Edit {
  change: { from: number; to: number; insert: string };
  selection: Range;
}

/** Wrap the selection in marks (bold, italic), or take them off when they are already there. */
export function wrapSelection(doc: string, sel: Range, before: string, after: string): Edit {
  const text = doc.slice(sel.from, sel.to);
  // Marks inside the selection: "**hello**" selected.
  if (text.length >= before.length + after.length && text.startsWith(before) && text.endsWith(after)) {
    const inner = text.slice(before.length, text.length - after.length);
    return { change: { from: sel.from, to: sel.to, insert: inner }, selection: { from: sel.from, to: sel.from + inner.length } };
  }
  // Marks just outside it: "hello" selected inside "**hello**".
  if (
    sel.to > sel.from &&
    doc.slice(sel.from - before.length, sel.from) === before &&
    doc.slice(sel.to, sel.to + after.length) === after
  ) {
    const from = sel.from - before.length;
    return { change: { from, to: sel.to + after.length, insert: text }, selection: { from, to: from + text.length } };
  }
  return {
    change: { from: sel.from, to: sel.to, insert: before + text + after },
    selection: { from: sel.from + before.length, to: sel.to + before.length },
  };
}

function nameOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? path : path.slice(at + 1);
}

function withoutMd(path: string): string {
  return /\.md$/i.test(path) ? path.slice(0, -3) : path;
}

/**
 * How a wikilink names a file: its bare name when no other file shares it (ignoring
 * case), else its vault path. A note drops `.md`. The twin of Rust's `shortest_target`.
 */
export function shortestName(path: string, files: string[]): string {
  const name = nameOf(path).toLowerCase();
  let sharing = 0;
  for (const f of files) if (nameOf(f).toLowerCase() === name) sharing++;
  return withoutMd(sharing <= 1 ? nameOf(path) : path);
}

function encodeDestination(path: string): string {
  return path.replace(/[ ()#%]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** The text of a new link to `path`, in the style the vault's settings ask for. */
export function linkTextFor(
  path: string,
  files: string[],
  useMarkdownLinks: boolean | null,
  opts: { embed?: boolean } = {},
): string {
  const bang = opts.embed ? "!" : "";
  if (useMarkdownLinks) {
    const label = opts.embed ? "" : withoutMd(nameOf(path));
    return `${bang}[${label}](${encodeDestination(path)})`;
  }
  return `${bang}[[${shortestName(path, files)}]]`;
}

/** Pasting ONE web address over a one-line selection makes a link of it; else null. */
export function pasteAsLink(selected: string, clipboard: string): string | null {
  const url = clipboard.trim();
  if (selected === "" || selected.includes("\n")) return null;
  if (!/^https?:\/\/\S+$/i.test(url)) return null;
  return `[${selected}](${url})`;
}

/** The one-character change that ticks or unticks the task box starting at `boxFrom`. */
export function toggleTask(doc: string, boxFrom: number): { from: number; to: number; insert: string } | null {
  const box = doc.slice(boxFrom, boxFrom + 3);
  if (!/^\[[ xX]\]$/.test(box)) return null;
  return { from: boxFrom + 1, to: boxFrom + 2, insert: box[1] === " " ? "x" : " " };
}
