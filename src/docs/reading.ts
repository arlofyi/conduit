// A note as Obsidian's Reading view draws it: markdown plus wikilinks, embeds, callouts,
// tags, highlights, comments and a properties table.
//
// The output is a contract with NoteReader.tsx, which fills in what needs the vault:
//   a.docs-link[data-vault-target][data-heading][data-block][data-unresolved]   (no href)
//   img.docs-embed-img[data-vault-asset]                                        (no src)
//   div.docs-embed-note[data-vault-embed][data-heading][data-block]             (empty)
//   a.docs-tag[data-tag]
// Everything passes the whitelist sanitizer before it is returned. A note may have been
// written by an agent or copied from anywhere; nothing in it may reach the DOM as code.

import { Marked, type Tokens } from "marked";
import { ALLOWED, sanitizeHtml, schemeOf, type AllowList } from "../markdown";
import { createResolver, type LinkResolver } from "./syntax";
import { displayName } from "./vaultTree";

export interface ReadingContext {
  /** The note being drawn (links resolve relative to it). */
  path: string;
  /** Every file in the vault. */
  files: string[];
  /** Note path -> its aliases. */
  aliases: Record<string, string[]>;
}

/** Obsidian's built-in callout types and their aliases. `tone` picks the colour. */
export const CALLOUT_TYPES: Record<string, { icon: string; tone: string }> = (() => {
  const groups: [string[], string, string][] = [
    [["note"], "pencil", "info"],
    [["abstract", "summary", "tldr"], "clipboard", "accent"],
    [["info"], "info", "info"],
    [["todo"], "check-circle", "info"],
    [["tip", "hint", "important"], "flame", "accent"],
    [["success", "check", "done"], "check", "success"],
    [["question", "help", "faq"], "help", "warning"],
    [["warning", "caution", "attention"], "alert", "warning"],
    [["failure", "fail", "missing"], "x", "danger"],
    [["danger", "error"], "zap", "danger"],
    [["bug"], "bug", "danger"],
    [["example"], "list", "accent"],
    [["quote", "cite"], "quote", "neutral"],
  ];
  const out: Record<string, { icon: string; tone: string }> = {};
  for (const [names, icon, tone] of groups) for (const n of names) out[n] = { icon, tone };
  return out;
})();

const READING_ALLOWED: AllowList = {
  ...ALLOWED,
  a: ["href", "title", "class", "target", "rel", "data-vault-target", "data-heading", "data-block", "data-unresolved", "data-tag"],
  img: ["src", "alt", "title", "class", "width", "data-vault-asset"],
  div: ["class", "data-vault-embed", "data-heading", "data-block", "data-callout", "data-tone"],
  details: ["class", "open", "data-callout", "data-tone"],
  summary: ["class"],
  span: ["class"],
  mark: [],
  sup: [],
  sub: [],
  table: ["class"],
  pre: ["class"],
};

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const TAG_IN_TEXT = /(^|\s)#([\p{Alphabetic}\p{N}_\-/]+)/gu;
const TAG_LETTER = /[\p{Alphabetic}_]/u;

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function attr(name: string, value: string | null): string {
  return value === null ? "" : ` ${name}="${esc(value)}"`;
}

function splitFragment(s: string): { target: string; heading: string | null; block: string | null } {
  const at = s.indexOf("#");
  if (at < 0) return { target: s.trim(), heading: null, block: null };
  const frag = s.slice(at + 1).trim();
  const target = s.slice(0, at).trim();
  if (frag.startsWith("^")) return { target, heading: null, block: frag.slice(1) || null };
  return { target, heading: frag || null, block: null };
}

function percentDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Frontmatter as key -> values, for the simple shapes people write by hand: scalars,
 * `[a, b]` lists and `- item` lists. Anything else (nesting, multi-line strings) answers
 * null and the block is shown as its source, never guessed at.
 */
export function parseProperties(yaml: string): [string, string[]][] | null {
  const unquote = (v: string): string => {
    const t = v.trim();
    if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
      return t.slice(1, -1);
    }
    return t;
  };
  const out: [string, string[]][] = [];
  let open: string[] | null = null;
  for (const raw of yaml.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const item = /^\s+-\s+(.*)$/.exec(line) ?? /^-\s+(.*)$/.exec(line);
    if (item) {
      if (open === null) return null;
      open.push(unquote(item[1]));
      continue;
    }
    const kv = /^([^\s:#-][^:]*):(?:\s+(.*))?\s*$/.exec(line);
    if (!kv) return null;
    const key = kv[1].trim();
    const value = (kv[2] ?? "").trim();
    if (value === "") {
      open = [];
      out.push([key, open]);
    } else if (value.startsWith("[") && value.endsWith("]")) {
      const inner = value.slice(1, -1).trim();
      out.push([key, inner === "" ? [] : inner.split(",").map(unquote)]);
      open = null;
    } else if (/^[|>{]/.test(value)) {
      return null;
    } else {
      out.push([key, [unquote(value)]]);
      open = null;
    }
  }
  return out;
}

function propertiesHtml(yaml: string): string {
  const props = parseProperties(yaml);
  if (props === null) return `<pre class="docs-props-raw">${esc(yaml)}</pre>`;
  if (props.length === 0) return "";
  const rows = props
    .map(([k, vs]) => {
      const values = vs.map((v) => `<span class="docs-prop-value">${esc(v)}</span>`).join(" ");
      return `<tr><th>${esc(k)}</th><td>${values}</td></tr>`;
    })
    .join("");
  return `<table class="docs-props"><tbody>${rows}</tbody></table>`;
}

/** Split leading frontmatter from the body. */
function splitFrontmatter(text: string): { yaml: string | null; body: string } {
  const src = text.startsWith("﻿") ? text.slice(1) : text;
  const lines = src.split("\n");
  if (lines.length === 0 || lines[0].trimEnd() !== "---") return { yaml: null, body: src };
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trimEnd();
    if (t === "---" || t === "...") {
      return { yaml: lines.slice(1, i).join("\n"), body: lines.slice(i + 1).join("\n") };
    }
  }
  return { yaml: null, body: src };
}

// One resolver per file list, kept for as long as that list is. NoteReader hands the same
// array for every note drawn from one index, so its lookup tables are built once per index.
const resolvers = new WeakMap<string[], LinkResolver>();

function resolverFor(ctx: ReadingContext): LinkResolver {
  const known = resolvers.get(ctx.files);
  if (known) return known;
  const made = createResolver(ctx.files, ctx.aliases);
  resolvers.set(ctx.files, made);
  return made;
}

function renderer(ctx: ReadingContext): Marked {
  const md = new Marked({ gfm: true, breaks: false, async: false });

  const resolver = resolverFor(ctx);
  const resolve = (target: string): string | null => resolver(target, ctx.path);

  const linkHtml = (target: string, heading: string | null, block: string | null, label: string): string => {
    const resolved = resolve(target);
    return (
      `<a class="docs-link"${attr("data-vault-target", resolved ?? target)}${attr("data-heading", heading)}` +
      `${attr("data-block", block)}${attr("data-unresolved", resolved === null ? "true" : "false")}>${label}</a>`
    );
  };

  const embedHtml = (target: string, heading: string | null, block: string | null, alias: string | null, alt: string | null): string => {
    const resolved = resolve(target);
    if (resolved === null) return `<span class="docs-embed-missing">${esc(target)}</span>`;
    if (IMAGE_EXT.test(resolved)) {
      const width = alias !== null ? /^(\d+)(?:x\d+)?$/.exec(alias.trim()) : null;
      return `<img class="docs-embed-img"${attr("data-vault-asset", resolved)}${attr("alt", alt ?? displayName(resolved))}${attr("width", width ? width[1] : null)}>`;
    }
    if (/\.md$/i.test(resolved)) {
      return `<div class="docs-embed-note"${attr("data-vault-embed", resolved)}${attr("data-heading", heading)}${attr("data-block", block)}></div>`;
    }
    return linkHtml(target, heading, block, esc(alias ?? displayName(resolved)));
  };

  md.use({
    extensions: [
      {
        name: "wikilink",
        level: "inline",
        start(src: string) {
          const at = src.indexOf("[[");
          if (at < 0) return undefined;
          return at > 0 && src[at - 1] === "!" ? at - 1 : at;
        },
        tokenizer(src: string) {
          const m = /^(!?)\[\[([^[\]\n]+?)\]\]/.exec(src);
          if (!m) return undefined;
          // `\|` is how a pipe is written inside a table cell.
          const inner = m[2].replace(/\\\|/g, "|");
          const bar = inner.indexOf("|");
          const left = bar < 0 ? inner : inner.slice(0, bar);
          const alias = bar < 0 ? null : inner.slice(bar + 1).trim() || null;
          const { target, heading, block } = splitFragment(left);
          if (target === "" && heading === null && block === null) return undefined;
          return { type: "wikilink", raw: m[0], embed: m[1] === "!", target, heading, block, alias };
        },
        renderer(token) {
          const t = token as unknown as {
            embed: boolean;
            target: string;
            heading: string | null;
            block: string | null;
            alias: string | null;
          };
          if (t.embed) return embedHtml(t.target, t.heading, t.block, t.alias, null);
          const base = t.target === "" ? "" : displayName(t.target);
          const tail = t.heading ?? (t.block !== null ? `^${t.block}` : null);
          const label = t.alias ?? (tail === null ? base : base === "" ? tail : `${base} > ${tail}`);
          return linkHtml(t.target, t.heading, t.block, esc(label));
        },
      },
      {
        name: "highlight",
        level: "inline",
        start(src: string) {
          const at = src.indexOf("==");
          return at < 0 ? undefined : at;
        },
        tokenizer(src: string) {
          const m = /^==(?=\S)([^\n]*?\S)==/.exec(src);
          if (!m) return undefined;
          return { type: "highlight", raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
        },
        renderer(token) {
          return `<mark>${this.parser.parseInline(token.tokens ?? [])}</mark>`;
        },
      },
      {
        name: "obsidianComment",
        level: "inline",
        start(src: string) {
          const at = src.indexOf("%%");
          return at < 0 ? undefined : at;
        },
        tokenizer(src: string) {
          const m = /^%%[\s\S]*?%%/.exec(src);
          return m ? { type: "obsidianComment", raw: m[0] } : undefined;
        },
        renderer() {
          return "";
        },
      },
    ],
    renderer: {
      link(token: Tokens.Link): string {
        const label = this.parser.parseInline(token.tokens);
        if (schemeOf(token.href) !== null) {
          return `<a${attr("href", token.href)}${attr("title", token.title ?? null)} target="_blank" rel="noreferrer">${label}</a>`;
        }
        const { target, heading, block } = splitFragment(percentDecode(token.href));
        return linkHtml(target, heading, block, label);
      },
      image(token: Tokens.Image): string {
        if (schemeOf(token.href) !== null) {
          return `<img${attr("src", token.href)}${attr("alt", token.text)}${attr("title", token.title ?? null)}>`;
        }
        const { target, heading, block } = splitFragment(percentDecode(token.href));
        return embedHtml(target, heading, block, null, token.text);
      },
      text(token: Tokens.Text | Tokens.Escape): string {
        if ("tokens" in token && token.tokens) return this.parser.parseInline(token.tokens);
        const safe = "escaped" in token && token.escaped ? token.text : esc(token.text);
        return safe.replace(TAG_IN_TEXT, (whole: string, lead: string, tag: string) =>
          TAG_LETTER.test(tag) ? `${lead}<a class="docs-tag"${attr("data-tag", tag)}>#${tag}</a>` : whole,
        );
      },
      blockquote(token: Tokens.Blockquote): string {
        const m = /^\[!([^\]\n]+)\]([+-]?)[ \t]*([^\n]*)(?:\n([\s\S]*))?$/.exec(token.text);
        if (!m) return `<blockquote>\n${this.parser.parse(token.tokens)}</blockquote>\n`;
        const type = m[1].trim().toLowerCase();
        const tone = CALLOUT_TYPES[type]?.tone ?? "neutral";
        const titleSrc = m[3].trim() || type.charAt(0).toUpperCase() + type.slice(1);
        const title = md.parseInline(titleSrc) as string;
        const body = m[4] ? (md.parse(m[4]) as string) : "";
        const attrs = `class="docs-callout"${attr("data-callout", type)}${attr("data-tone", tone)}`;
        if (m[2] === "") {
          return `<div ${attrs}><div class="docs-callout-title">${title}</div><div class="docs-callout-body">${body}</div></div>\n`;
        }
        return `<details ${attrs}${m[2] === "+" ? " open" : ""}><summary class="docs-callout-title">${title}</summary><div class="docs-callout-body">${body}</div></details>\n`;
      },
    },
  });
  return md;
}

/** A note's text -> sanitized HTML for the reader. Browser only (the sanitizer needs a DOM). */
export function renderNote(text: string, ctx: ReadingContext): string {
  const { yaml, body } = splitFrontmatter(text);
  const props = yaml === null ? "" : propertiesHtml(yaml);
  const html = renderer(ctx).parse(body) as string;
  return sanitizeHtml(props + html, READING_ALLOWED);
}
