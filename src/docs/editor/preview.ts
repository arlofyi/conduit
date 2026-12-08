// What Live Preview does to a note's text: which characters it hides, which ranges it
// styles, where it puts a checkbox, a bullet or an image. Pure, so it is tested in node
// against CodeMirror's own markdown syntax tree; previewPlugin.ts turns the result into
// decorations.
//
// Two rules shape all of it. A construct shows its SOURCE while the selection touches it
// (so it can be edited), and only the visible range is looked at (so typing in a long
// note costs what the screen holds, not what the file holds).

import type { SyntaxNode, Tree } from "@lezer/common";
import { CALLOUT_TYPES } from "../reading";
import { findInline } from "../syntax";

export type Mark =
  /** Syntax characters not shown. */
  | { kind: "hide"; from: number; to: number }
  | { kind: "style"; from: number; to: number; cls: string }
  /** A class on the line that starts at `at`. */
  | { kind: "line"; at: number; cls: string }
  | {
      kind: "link";
      from: number;
      to: number;
      /** The vault path, or the target as written when it does not resolve. */
      target: string;
      heading: string | null;
      unresolved: boolean;
      /** Set for a web link; `target` is then empty. */
      external: string | null;
    }
  | { kind: "tag"; from: number; to: number; tag: string }
  /** Replaces `[ ]` / `[x]`. */
  | { kind: "checkbox"; from: number; to: number; checked: boolean }
  /** Replaces a list marker. */
  | { kind: "bullet"; from: number; to: number }
  /** An image drawn after the line that ends at `at`. */
  | { kind: "image"; at: number; path: string; width: number | null };

export interface PreviewInput {
  doc: string;
  tree: Tree;
  /** The visible range. */
  from: number;
  to: number;
  selection: { from: number; to: number }[];
  /** Link target -> vault path, from the note being edited. */
  resolve(target: string): string | null;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const CODE_NODES = new Set(["FencedCode", "CodeBlock", "InlineCode", "HTMLBlock", "CommentBlock", "Comment"]);

/** Offset just past a leading frontmatter block, or 0 when there is none. */
export function frontmatterEnd(doc: string): number {
  if (!doc.startsWith("---")) return 0;
  const firstEnd = doc.indexOf("\n");
  if (firstEnd < 0 || doc.slice(0, firstEnd).trimEnd() !== "---") return 0;
  let at = firstEnd + 1;
  while (at <= doc.length) {
    const end = doc.indexOf("\n", at);
    const line = doc.slice(at, end < 0 ? doc.length : end).trimEnd();
    if (line === "---" || line === "...") return end < 0 ? doc.length : end + 1;
    if (end < 0) return 0;
    at = end + 1;
  }
  return 0;
}

export function previewMarks(input: PreviewInput): Mark[] {
  const { doc, tree, selection, resolve } = input;
  const out: Mark[] = [];
  const lineStart = (pos: number) => doc.lastIndexOf("\n", pos - 1) + 1;
  const lineEnd = (pos: number) => {
    const e = doc.indexOf("\n", pos);
    return e < 0 ? doc.length : e;
  };
  const touches = (from: number, to: number) => selection.some((s) => s.from <= to && s.to >= from);
  const touchesLine = (pos: number) => touches(lineStart(pos), lineEnd(pos));
  const viewFrom = lineStart(Math.max(0, Math.min(input.from, doc.length)));
  const viewTo = lineEnd(Math.max(0, Math.min(input.to, doc.length)));
  const fmEnd = frontmatterEnd(doc);

  /** One line mark per line of [from, to] that is on screen. */
  const eachLine = (from: number, to: number, fn: (start: number, index: number) => void) => {
    let index = 0;
    for (let pos = lineStart(from); pos <= to && pos <= doc.length; pos = lineEnd(pos) + 1, index++) {
      if (pos >= viewFrom && pos <= viewTo) fn(pos, index);
      if (lineEnd(pos) >= doc.length) break;
    }
  };

  const inCode = (pos: number): boolean => {
    if (pos < fmEnd) return true;
    for (let n: SyntaxNode | null = tree.resolveInner(pos, 1); n; n = n.parent) {
      if (CODE_NODES.has(n.name)) return true;
    }
    return false;
  };

  if (fmEnd > 0 && viewFrom < fmEnd) {
    eachLine(0, fmEnd - 1, (start) => out.push({ kind: "line", at: start, cls: "cm-docs-frontmatter" }));
  }

  tree.iterate({
    from: viewFrom,
    to: viewTo,
    enter(ref) {
      const name = ref.name;
      if (name === "Document") return;
      // Whatever the parser made of the frontmatter is not markdown.
      if (ref.from < fmEnd) return false;

      const heading = /^ATXHeading([1-6])$/.exec(name);
      if (heading) {
        out.push({ kind: "line", at: lineStart(ref.from), cls: `cm-docs-h${heading[1]}` });
        return;
      }
      switch (name) {
        case "HeaderMark": {
          if (ref.node.parent?.name.startsWith("ATXHeading") && ref.from === ref.node.parent.from && !touchesLine(ref.from)) {
            out.push({ kind: "hide", from: ref.from, to: doc[ref.to] === " " ? ref.to + 1 : ref.to });
          }
          return;
        }
        case "StrongEmphasis":
          out.push({ kind: "style", from: ref.from, to: ref.to, cls: "cm-docs-strong" });
          return;
        case "Emphasis":
          out.push({ kind: "style", from: ref.from, to: ref.to, cls: "cm-docs-em" });
          return;
        case "Strikethrough":
          out.push({ kind: "style", from: ref.from, to: ref.to, cls: "cm-docs-strike" });
          return;
        case "EmphasisMark":
        case "StrikethroughMark": {
          const parent = ref.node.parent;
          if (parent && !touches(parent.from, parent.to)) out.push({ kind: "hide", from: ref.from, to: ref.to });
          return;
        }
        case "InlineCode": {
          out.push({ kind: "style", from: ref.from, to: ref.to, cls: "cm-docs-code-inline" });
          if (!touches(ref.from, ref.to)) {
            for (let c = ref.node.firstChild; c; c = c.nextSibling) {
              if (c.name === "CodeMark") out.push({ kind: "hide", from: c.from, to: c.to });
            }
          }
          return false;
        }
        case "FencedCode":
        case "CodeBlock": {
          const last = lineStart(ref.to);
          eachLine(ref.from, ref.to, (start, index) => {
            const fence = name === "FencedCode" && (index === 0 || start === last);
            out.push({ kind: "line", at: start, cls: fence ? "cm-docs-code cm-docs-fence" : "cm-docs-code" });
          });
          return false;
        }
        case "Blockquote": {
          if (ref.node.parent?.name === "Blockquote") return;
          const first = lineStart(ref.from);
          const callout = /^(\s*>\s*)\[!([^\]\n]+)\]([+-]?)([ \t]*)(.*)$/.exec(doc.slice(first, lineEnd(first)));
          if (!callout) {
            eachLine(ref.from, ref.to, (start) => out.push({ kind: "line", at: start, cls: "cm-docs-quote" }));
            return;
          }
          const type = callout[2].trim().toLowerCase();
          const tone = CALLOUT_TYPES[type]?.tone ?? "neutral";
          eachLine(ref.from, ref.to, (start) => {
            out.push({ kind: "line", at: start, cls: `cm-docs-callout cm-docs-callout-${tone}` });
            if (start === first) out.push({ kind: "line", at: start, cls: "cm-docs-callout-title" });
          });
          if (first >= viewFrom && !touchesLine(first)) {
            const open = first + callout[1].length;
            const word = open + 2;
            const close = word + callout[2].length;
            if (callout[5].trim() !== "") {
              // A written title replaces the marker altogether.
              out.push({ kind: "hide", from: open, to: close + 1 + callout[3].length + callout[4].length });
            } else {
              // No title: the type word is the title.
              out.push({ kind: "hide", from: open, to: word });
              out.push({ kind: "style", from: word, to: close, cls: "cm-docs-callout-type" });
              out.push({ kind: "hide", from: close, to: close + 1 + callout[3].length });
            }
          }
          return;
        }
        case "QuoteMark": {
          if (!touchesLine(ref.from)) {
            out.push({ kind: "hide", from: ref.from, to: doc[ref.to] === " " ? ref.to + 1 : ref.to });
          }
          return;
        }
        case "ListMark": {
          const item = ref.node.parent;
          if (item?.parent?.name !== "BulletList" || touchesLine(ref.from)) return;
          if (/^\s\[[ xX]\](\s|$)/.test(doc.slice(ref.to, ref.to + 5))) {
            out.push({ kind: "hide", from: ref.from, to: ref.to + 1 });
          } else {
            out.push({ kind: "bullet", from: ref.from, to: ref.to });
          }
          return;
        }
        case "TaskMarker": {
          if (!touchesLine(ref.from)) {
            out.push({ kind: "checkbox", from: ref.from, to: ref.to, checked: /x/i.test(doc.slice(ref.from, ref.to)) });
          }
          return;
        }
        case "HorizontalRule": {
          if (!touchesLine(ref.from)) out.push({ kind: "line", at: lineStart(ref.from), cls: "cm-docs-hr" });
          return;
        }
        case "Link": {
          // Only web links here. A link into the vault is found by the same scanner the
          // index uses (below), so the screen and the index cannot disagree about it.
          const url = ref.node.getChild("URL");
          const marks = ref.node.getChildren("LinkMark");
          if (!url || marks.length < 2) return;
          const href = doc.slice(url.from, url.to);
          if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href)) return;
          const labelFrom = marks[0].to;
          const labelTo = marks[1].from;
          if (touches(ref.from, ref.to) || labelTo <= labelFrom) {
            out.push({ kind: "link", from: ref.from, to: ref.to, target: "", heading: null, unresolved: false, external: href });
          } else {
            out.push({ kind: "hide", from: ref.from, to: labelFrom });
            out.push({ kind: "link", from: labelFrom, to: labelTo, target: "", heading: null, unresolved: false, external: href });
            out.push({ kind: "hide", from: labelTo, to: ref.to });
          }
          return false;
        }
        case "URL": {
          const parent = ref.node.parent?.name;
          if (parent === "Link" || parent === "Image") return;
          const href = doc.slice(ref.from, ref.to);
          if (/^https?:\/\//i.test(href)) {
            out.push({ kind: "link", from: ref.from, to: ref.to, target: "", heading: null, unresolved: false, external: href });
          }
          return;
        }
        default:
          return;
      }
    },
  });

  // Vault links, embeds and tags, by the index's own rules, on the visible lines only.
  const slice = doc.slice(viewFrom, viewTo);
  const inline = findInline(slice);
  for (const l of inline.links) {
    const from = l.from + viewFrom;
    const to = l.to + viewFrom;
    if (inCode(from)) continue;
    const resolved = l.target === "" ? "" : resolve(l.target);
    const touched = touches(from, to);
    if (l.embed && resolved && IMAGE_EXT.test(resolved)) {
      const width = l.alias !== null ? /^(\d+)(?:x\d+)?$/.exec(l.alias.trim()) : null;
      out.push({ kind: "image", at: lineEnd(to), path: resolved, width: width ? Number(width[1]) : null });
      if (!touched) out.push({ kind: "hide", from, to });
      continue;
    }
    const link = {
      kind: "link" as const,
      target: resolved ?? l.target,
      heading: l.heading,
      unresolved: resolved === null,
      external: null,
    };
    // Where the visible label sits inside the raw text.
    const bang = l.embed ? 1 : 0;
    let labelFrom: number;
    let labelTo: number;
    if (l.raw.startsWith("[[", bang)) {
      const bar = l.raw.indexOf("|");
      labelFrom = from + (bar >= 0 ? bar + 1 : bang + 2);
      labelTo = to - 2;
    } else {
      labelFrom = from + bang + 1;
      labelTo = from + l.raw.indexOf("](");
    }
    if (touched || labelTo <= labelFrom) {
      out.push({ ...link, from, to });
    } else {
      out.push({ kind: "hide", from, to: labelFrom });
      out.push({ ...link, from: labelFrom, to: labelTo });
      out.push({ kind: "hide", from: labelTo, to });
    }
  }
  for (const t of inline.tags) {
    const from = t.from + viewFrom;
    if (!inCode(from)) out.push({ kind: "tag", from, to: t.to + viewFrom, tag: t.tag });
  }

  // ==highlight== and %%comment%% are Obsidian's own; the markdown parser knows neither.
  for (const m of slice.matchAll(/==(?=\S)([^\n=]*?\S)==/g)) {
    const from = viewFrom + (m.index ?? 0);
    const to = from + m[0].length;
    if (inCode(from)) continue;
    out.push({ kind: "style", from: from + 2, to: to - 2, cls: "cm-docs-highlight" });
    if (!touches(from, to)) {
      out.push({ kind: "hide", from, to: from + 2 });
      out.push({ kind: "hide", from: to - 2, to });
    }
  }
  for (const m of slice.matchAll(/%%[^\n]*?%%/g)) {
    const from = viewFrom + (m.index ?? 0);
    if (!inCode(from)) out.push({ kind: "style", from, to: from + m[0].length, cls: "cm-docs-comment" });
  }

  const order = (m: Mark) => ("at" in m ? m.at : m.from);
  return out.sort((a, b) => order(a) - order(b));
}

/** A table that Live Preview draws as a table: whole lines, `from` a line start, `to` a line end. */
export interface TableBlock {
  from: number;
  to: number;
  source: string;
}

/**
 * The tables to draw: every one the selection does not touch (a table being edited shows
 * its source, like any other construct). Unlike `previewMarks` this looks at the whole
 * note, because a block that replaces lines must come from a state field, which has no
 * viewport. It costs one walk of the syntax tree, and nothing when the note has no `|`.
 */
export function tableBlocks(doc: string, tree: Tree, selection: { from: number; to: number }[]): TableBlock[] {
  return tablesToDraw(allTables(doc, tree), selection);
}

/** Every table in the note, drawn or not. */
export function allTables(doc: string, tree: Tree): TableBlock[] {
  if (!doc.includes("|")) return [];
  const fmEnd = frontmatterEnd(doc);
  const out: TableBlock[] = [];
  tree.iterate({
    enter(ref) {
      if (ref.name !== "Table") return;
      const from = doc.lastIndexOf("\n", ref.from - 1) + 1;
      const end = doc.indexOf("\n", Math.max(ref.to - 1, ref.from));
      const to = end < 0 ? doc.length : end;
      if (from >= fmEnd) out.push({ from, to, source: doc.slice(from, to) });
      return false;
    },
  });
  return out;
}

/** Of those, the ones the selection does not touch. */
export function tablesToDraw(tables: TableBlock[], selection: { from: number; to: number }[]): TableBlock[] {
  return tables.filter((t) => !selection.some((s) => s.from <= t.to && s.to >= t.from));
}

/** The line of a table's source that row `row` of the drawn table came from (0 is the header). */
export function tableRowLine(row: number): number {
  // The line after the header is the `|---|---|` row, which draws nothing.
  return row <= 0 ? 0 : row + 1;
}
