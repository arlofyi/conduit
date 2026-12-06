// File paths in agent text: which spans of a message name a file, so the chat can make them
// tappable. A line-for-line twin of the desktop's src/fileLinks.ts (Metro cannot bundle files
// outside mobile/), and fileLinks.test.ts mirrors its vitest cases -- change one, change both.
//
// Nothing here touches the disk. A span is only a CANDIDATE: a click resolves it
// (`resolve_terminal_path` here, `fsresolve` on the phone) and one that names nothing says
// so. That is deliberate: validating every token of every message up front costs a stat
// (or a bridge round trip) per token per render, to save one "not found" on a misfire.

/** One file reference found in a run of text. `start`/`end` index the ORIGINAL text. */
export interface FileRef {
  start: number;
  end: number;
  /** The text as written, line suffix included (what the resolver takes). */
  token: string;
  /** The path part, without `:line:col` / `#L12`. */
  path: string;
  line?: number;
  col?: number;
}

/** Extensions that make a bare name (`store.ts`, no slash) a file. A name with a slash only
 *  needs SOME extension; a bare one needs a known one, or `Node.js` and `e.g.` are files. */
const BARE_EXT = new Set(
  (
    "ts tsx js jsx mjs cjs json jsonc md mdx markdown txt rs py rb go java kt kts swift m mm " +
    "c h cc cpp hpp cs fs php lua sh bash zsh fish ps1 bat cmd toml yaml yml xml html htm css " +
    "scss sass less vue svelte astro sql graphql gql proto lock ini cfg conf env example " +
    "gradle properties dart ex exs erl hs ml clj scala r jl zig nim tf hcl nix csv tsv log " +
    "svg png jpg jpeg gif webp ico pdf ipynb dockerfile makefile"
  ).split(" "),
);

/** Names that are files without any extension. */
const BARE_NAMES = new Set([
  "Makefile",
  "Dockerfile",
  "Rakefile",
  "Gemfile",
  "Procfile",
  "LICENSE",
  "CHANGELOG",
  "README",
]);

/** Prose names that look like files. */
const JS_LIBRARY =
  /^(node|next|vue|nuxt|express|three|d3|react|angular|ember|backbone|chart|moment|day|p5|alpine|solid|socket\.io|bun|deno)\.js$/i;

/** Top-level domains that turn `example.com/x` into a URL rather than a path. */
const DOMAIN_TLD = /^(com|org|net|io|dev|app|ai|co|gov|edu|me|sh|so|xyz|info|cloud|page)$/i;

// A path-ish token: optional drive/`~`/`./`/`../`/`/`, then segments of path characters.
// Stops at whitespace, quotes, brackets and the usual prose punctuation that follows a name.
const TOKEN_RE =
  /(?:[A-Za-z]:[\\/]|~\/|\.{1,2}\/|\/)?[\w@.+\-À-￿]+(?:[\\/][\w@.+\-À-￿]+)*(?:(?::\d+){1,2}|#L\d+(?:-L?\d+)?(?:C\d+)?)?/g;

function splitSuffix(token: string): { path: string; line?: number; col?: number } {
  let m = /^(.*?)#L(\d+)(?:-L?\d+)?(?:C(\d+))?$/.exec(token);
  if (m && m[1]) {
    return { path: m[1], line: Number(m[2]), col: m[3] ? Number(m[3]) : undefined };
  }
  m = /^(.*?):(\d+)(?::(\d+))?$/.exec(token);
  if (m && m[1]) {
    return { path: m[1], line: Number(m[2]), col: m[3] ? Number(m[3]) : undefined };
  }
  return { path: token };
}

/** Is `path` (suffix already removed) a file reference rather than prose, a URL or a number? */
export function looksLikeFilePath(path: string): boolean {
  if (path.length < 3 || path.length > 400) return false;
  const segs = path.split(/[\\/]/).filter(Boolean);
  if (segs.length === 0) return false;
  const last = segs[segs.length - 1];
  if (last.endsWith(".")) return false;
  const dot = last.lastIndexOf(".");
  const ext = dot > 0 ? last.slice(dot + 1) : "";
  const hasSlash = /[\\/]/.test(path);
  // Version numbers and decimals: 1.2.3, v0.59.0, 3.14
  if (/^v?\d+(\.\d+)+$/.test(last)) return false;
  if (!hasSlash) {
    if (BARE_NAMES.has(last)) return true;
    if (!ext || !BARE_EXT.has(ext.toLowerCase())) return false;
    // Library names written like files: "built on Node.js".
    return !JS_LIBRARY.test(last);
  }
  // `example.com/path` is a URL without its scheme.
  const first = segs[0];
  const firstDot = first.lastIndexOf(".");
  if (
    !/^[A-Za-z]:$/.test(first) &&
    firstDot > 0 &&
    DOMAIN_TLD.test(first.slice(firstDot + 1)) &&
    !/^[\\/.~]/.test(path)
  ) {
    return false;
  }
  // `and/or`, `true/false`, `1/2`: a slashed token needs a file-like last segment.
  if (BARE_NAMES.has(last)) return true;
  if (!ext || !/[A-Za-z]/.test(ext) || ext.length > 12) {
    // An absolute or ./ path to a dotless file (bin/conduit) is still a path.
    return /^(?:[A-Za-z]:[\\/]|~\/|\.{1,2}\/|\/)/.test(path) && segs.length >= 2;
  }
  return true;
}

/**
 * Find file references in `text`. URLs (anything inside `scheme://...` or `www.`) are
 * skipped whole. Results are in order and never overlap.
 */
export function findFileRefs(text: string): FileRef[] {
  const out: FileRef[] = [];
  // Mask URLs so their path parts are not picked up.
  const masked = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+|\bwww\.\S+|\bmailto:\S+/gi, (m) =>
    " ".repeat(m.length),
  );
  TOKEN_RE.lastIndex = 0;
  for (let m = TOKEN_RE.exec(masked); m; m = TOKEN_RE.exec(masked)) {
    let token = m[0];
    const start = m.index;
    // A token glued to a preceding word character is part of something else (`foo:bar.ts`).
    if (start > 0 && /[\w:]/.test(masked[start - 1]) && !/^[A-Za-z]:[\\/]/.test(token)) {
      continue;
    }
    // Trailing prose punctuation: "see src/a.ts." / "(src/a.ts)," -- not part of the name.
    const trimmed = token.replace(/[.,;:!?]+$/, "");
    if (!trimmed) continue;
    token = trimmed;
    const { path, line, col } = splitSuffix(token);
    if (!looksLikeFilePath(path)) continue;
    out.push({ start, end: start + token.length, token, path, line, col });
  }
  return out;
}

/** The whole of `text` is one file reference (an inline code span that IS a path). */
export function wholeFileRef(text: string): FileRef | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  const refs = findFileRefs(t);
  return refs.length === 1 && refs[0].start === 0 && refs[0].end === t.length ? refs[0] : null;
}

/** Join a document-relative path onto the document's folder, resolving `.` and `..`. */
export function joinDocPath(docDir: string, rel: string): string {
  const sep = docDir.includes("\\") && !docDir.includes("/") ? "\\" : "/";
  const clean = rel.split(/[?#]/)[0];
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    /* keep it as written */
  }
  const out = docDir.split(/[\\/]/);
  for (const seg of decoded.split(/[\\/]/)) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length > 1) out.pop();
    } else out.push(seg);
  }
  return out.join(sep);
}

export function dirOf(path: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i > 0 ? path.slice(0, i) : path;
}

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  ico: "image/x-icon",
  svg: "image/svg+xml",
};

export function imageMime(path: string): string | null {
  return IMAGE_MIME[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? null;
}

