#!/usr/bin/env node
// Builds the site. Run from this folder: `node build.mjs`. No dependencies.
//
//   src/layout.html + src/pages/*.html  ->  index.html and <path>/index.html
//   src/docs/**/*.md                    ->  docs/<name>/index.html and docs/<name>.md,
//                                           plus docs/<group>-all.md (a group is the first
//                                           folder: plugins.md and plugins/*.md are "plugins")
//   src/docs/figures/*.html             ->  drawn where a doc says ::figure <name>
//
// The changelog page is generated from the app's CHANGELOG.md, read from the
// `origin/main` branch of this same repository (pass a file path as the first
// argument to use another copy). If neither can be read, the build stops rather
// than publish an empty changelog.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SITE = "https://conduitproject.com";
const RELEASES = "https://github.com/arlofyi/conduit/releases/latest";

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const inline = (s) =>
  esc(s)
    .replace(/`([^`]+)`/g, (_, c) => `<code>${c.replace(/\*/g, "&#42;").replace(/\[/g, "&#91;")}</code>`)
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');

/* ---------- changelog ---------- */

function readChangelog() {
  const arg = process.argv[2];
  if (arg) return readFileSync(arg, "utf8");
  return execFileSync("git", ["show", "origin/main:CHANGELOG.md"], { cwd: here, encoding: "utf8", maxBuffer: 1 << 26 });
}

function parseChangelog(md) {
  const releases = [];
  let rel = null;
  let bullet = null;
  for (const line of md.split("\n")) {
    const head = line.match(/^## (\d+\.\d+\.\d+(?:-\d+)?)(?:\s+[—-]\s+(\d{4}-\d{2}-\d{2}))?/);
    if (head) {
      rel = { version: head[1], date: head[2] || "", bullets: [] };
      releases.push(rel);
      bullet = null;
    } else if (/^## /.test(line)) {
      rel = null; // "Unreleased" and anything else that is not a version
      bullet = null;
    } else if (rel && /^- /.test(line)) {
      bullet = line.slice(2);
      rel.bullets.push(bullet);
    } else if (rel && bullet !== null && line.trim() && !/^#/.test(line)) {
      rel.bullets[rel.bullets.length - 1] += " " + line.trim();
    } else if (!line.trim()) {
      bullet = null;
    }
  }
  return releases;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const prettyDate = (iso) => {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

function renderChangelog(releases) {
  return releases
    .filter((r) => r.bullets.length)
    .map((r) => {
      const items = r.bullets
        .map((b) => {
          const kind = (b.match(/^\*\*(Added|Changed|Fixed)/) || [])[1] || "";
          const text = inline(b).replace(/^<b>(Added|Changed|Fixed)\s+[—-]\s+/, "<b>");
          return `<li data-kind="${kind.toLowerCase()}"><span class="kind">${kind}</span><p>${text}</p></li>`;
        })
        .join("\n");
      return `<article class="log-rel" id="v${r.version}">
<header><a href="#v${r.version}" class="v">${r.version}</a><time datetime="${r.date}">${prettyDate(r.date)}</time></header>
<ul>
${items}
</ul>
</article>`;
    })
    .join("\n");
}

/* ---------- markdown, the subset the docs use ---------- */

const slug = (s) => s.toLowerCase().replace(/`/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// A small build-time highlighter: comments, strings, keywords, numbers, JSON keys.
// The palette is the site's own (see .tok-* in site.css), not a rainbow.
const JS_WORDS =
  "const|let|var|function|return|if|else|for|while|class|extends|new|await|async|try|catch|finally|throw|typeof|of|in|import|export|default|interface|type|declare|readonly|module|this|null|true|false|undefined";
const RULES = {
  js: [
    ["c", /\/\/[^\n]*|\/\*[\s\S]*?\*\//y],
    ["s", /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/y],
    ["k", new RegExp(`\\b(?:${JS_WORDS})\\b`, "y")],
    ["n", /\b\d[\d_.]*\b/y],
  ],
  json: [
    ["p", /"(?:\\.|[^"\\\n])*"(?=\s*:)/y],
    ["s", /"(?:\\.|[^"\\\n])*"/y],
    ["k", /\b(?:true|false|null)\b/y],
    ["n", /-?\b\d[\d.]*\b/y],
  ],
  sh: [
    ["c", /(?<=^|\s)#[^\n]*/my],
    ["s", /"(?:\\.|[^"\\])*"|'[^']*'/y],
  ],
  css: [
    ["c", /\/\*[\s\S]*?\*\//y],
    ["s", /"[^"\n]*"/y],
    ["p", /--[a-z-]+/y],
  ],
};
RULES.ts = RULES.js;
function highlight(code, lang) {
  const rules = RULES[lang];
  if (!rules) return esc(code);
  let out = "";
  let plain = "";
  let i = 0;
  scan: while (i < code.length) {
    for (const [cls, re] of rules) {
      re.lastIndex = i;
      const m = re.exec(code);
      if (m && m[0]) {
        out += esc(plain) + `<span class="tok-${cls}">${esc(m[0])}</span>`;
        plain = "";
        i += m[0].length;
        continue scan;
      }
    }
    plain += code[i++];
  }
  return out + esc(plain);
}

const codeBlock = (code, lang, title) =>
  `<figure class="code">${title ? `<figcaption>${esc(title)}</figcaption>` : ""}<button class="copy" type="button" aria-label="Copy code">Copy</button><pre class="cmd"${
    lang ? ` data-lang="${esc(lang)}"` : ""
  }><code>${highlight(code, lang)}</code></pre></figure>`;

const CALLOUTS = { NOTE: "Note", TIP: "Tip", IMPORTANT: "Important", WARNING: "Warning", CAUTION: "Caution" };
const pillTone = (t) => (/unstable|not |never|only|early/i.test(t) ? "warn" : /stable|every|all /i.test(t) ? "ok" : "");

// Two directives pull in things Markdown cannot hold:
//   ::figure <name> | <caption>      src/docs/figures/<name>.html, drawn in the page
//   ::source <path> | <lang> | <title>   a file from the app's repository, shown as code
const figuresDir = join(here, "src/docs/figures");
function readFigure(name) {
  const src = readFileSync(join(figuresDir, `${name}.html`), "utf8");
  const m = src.match(/^<!--\s*text:\s*([\s\S]*?)-->\n?/);
  if (!m) throw new Error(`figure ${name}: first line must be <!-- text: what the figure shows -->`);
  return { text: m[1].trim().replace(/\s+/g, " "), html: src.slice(m[0].length).trim() };
}
const sourceCache = new Map();
function readSource(path) {
  if (!sourceCache.has(path)) {
    let text = null;
    for (const ref of ["main", "origin/main"]) {
      try {
        text = execFileSync("git", ["show", `${ref}:${path}`], { cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
        break;
      } catch {}
    }
    if (text === null) throw new Error(`::source ${path}: not found on main or origin/main`);
    sourceCache.set(path, text.replace(/\n+$/, ""));
  }
  return sourceCache.get(path);
}
const directive = (line) => {
  const m = line.match(/^::(figure|source)\s+(.+)$/);
  if (!m) return null;
  const [a, b = "", c = ""] = m[2].split("|").map((x) => x.trim());
  return m[1] === "figure" ? { kind: "figure", name: a, caption: b } : { kind: "source", path: a, lang: b, title: c };
};

// The copy agents read: directives become plain Markdown, site links become absolute.
function plainMarkdown(md) {
  return md
    .split("\n")
    .map((line) => {
      const d = directive(line);
      if (!d) return line;
      if (d.kind === "figure") return `> Figure: ${d.caption ? d.caption.replace(/\.?$/, ". ") : ""}${readFigure(d.name).text}`;
      return "```" + d.lang + "\n" + readSource(d.path) + "\n```";
    })
    .join("\n")
    .replace(/\]\(\/(?!\/)/g, `](${SITE}/`);
}

// Handles: # headings, paragraphs, ``` fences (with title="…"), - and 1. lists,
// | tables, > callouts (GitHub's [!NOTE] kinds), "Availability:" pills, directives.
function renderMarkdown(md) {
  const lines = md.split("\n");
  const out = [];
  const toc = [];
  const used = new Map();
  const uid = (text) => {
    const base = slug(text) || "section";
    const n = (used.get(base) || 0) + 1;
    used.set(base, n);
    return n > 1 ? `${base}-${n}` : base;
  };
  let h1 = "";
  let i = 0;
  const isBlockStart = (l) => /^(#{1,3} |```|- |\d+\. |\||>|::(figure|source) )/.test(l);

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
    } else if (line.startsWith("```")) {
      const info = line.slice(3).trim();
      const lang = (info.match(/^[\w-]+/) || [""])[0];
      const title = (info.match(/title="([^"]*)"/) || [])[1] || "";
      const code = [];
      for (i++; i < lines.length && !lines[i].startsWith("```"); i++) code.push(lines[i]);
      i++;
      out.push(codeBlock(code.join("\n"), lang, title));
    } else if (directive(line)) {
      const d = directive(line);
      if (d.kind === "figure") {
        out.push(`<figure class="fig">${readFigure(d.name).html}${d.caption ? `<figcaption>${inline(d.caption)}</figcaption>` : ""}</figure>`);
      } else out.push(codeBlock(readSource(d.path), d.lang, d.title));
      i++;
    } else if (/^#{1,3} /.test(line)) {
      const level = line.match(/^#+/)[0].length;
      const text = line.slice(level + 1).trim();
      if (level === 1) h1 = text;
      else {
        const id = uid(text);
        if (level === 2) toc.push({ id, text });
        out.push(`<h${level} id="${id}"><a href="#${id}">${inline(text)}</a></h${level}>`);
      }
      i++;
    } else if (line.startsWith("|")) {
      const rows = [];
      for (; i < lines.length && lines[i].startsWith("|"); i++) rows.push(lines[i]);
      // A cell holds a literal pipe as \| (GitHub's own rule).
      const cells = (r) =>
        r
          .replace(/^\||\|$/g, "")
          .split(/(?<!\\)\|/)
          .map((c) => inline(c.trim().replace(/\\\|/g, "|")));
      const head = cells(rows[0]);
      const body = rows.slice(2).map(cells);
      out.push(
        `<div class="table"><table><thead><tr>${head.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${body
          .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`
      );
    } else if (/^(- |\d+\. )/.test(line)) {
      const ordered = /^\d/.test(line);
      const start = ordered ? Number(line.match(/^\d+/)[0]) : 1;
      const items = [];
      while (i < lines.length && (ordered ? /^\d+\. /.test(lines[i]) : lines[i].startsWith("- "))) {
        let item = lines[i++].replace(/^(- |\d+\. )/, "");
        for (; i < lines.length && /^ {2,}\S/.test(lines[i]); i++) item += " " + lines[i].trim();
        items.push(item);
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}${ordered && start > 1 ? ` start="${start}"` : ""}>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</${tag}>`);
    } else if (line.startsWith(">")) {
      const quote = [];
      for (; i < lines.length && lines[i].startsWith(">"); i++) quote.push(lines[i].replace(/^> ?/, ""));
      const kind = (quote[0].match(/^\[!(\w+)\]\s*$/) || [])[1];
      if (kind && !CALLOUTS[kind]) throw new Error(`unknown callout kind [!${kind}]`);
      if (kind) quote.shift();
      const blocks = quote
        .join("\n")
        .split(/\n\s*\n/)
        .map((b) => b.split("\n").map((l) => l.trim()).filter(Boolean))
        .filter((b) => b.length)
        .map((b) => (b.every((l) => l.startsWith("- ")) ? `<ul>${b.map((l) => `<li>${inline(l.slice(2))}</li>`).join("")}</ul>` : `<p>${inline(b.join(" "))}</p>`));
      out.push(
        `<aside class="callout${kind ? ` callout-${kind.toLowerCase()}` : ""}">${kind ? `<strong class="callout-kind">${CALLOUTS[kind]}</strong>` : ""}${blocks.join("")}</aside>`
      );
    } else if (/^Availability: /.test(line)) {
      const pills = line.slice(14).split(" · ").map((t) => t.trim()).filter(Boolean);
      out.push(`<p class="avail"><span class="avail-k">Availability</span>${pills.map((t) => `<span class="pill ${pillTone(t)}">${inline(t)}</span>`).join("")}</p>`);
      i++;
    } else {
      const para = [];
      for (; i < lines.length && lines[i].trim() && !isBlockStart(lines[i]) && !/^Availability: /.test(lines[i]); i++) para.push(lines[i].trim());
      out.push(`<p>${inline(para.join(" "))}</p>`);
    }
  }
  return { html: out.join("\n"), toc, h1 };
}

/* ---------- pages ---------- */

function frontMatter(src, open, close) {
  const c = src.indexOf(close, open.length);
  if (!src.startsWith(open) || c < 0) throw new Error("page is missing its front matter");
  const meta = {};
  for (const line of src.slice(open.length, c).split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: src.slice(c + close.length).replace(/^\n/, "") };
}

const dlButton = (os, label, cls) =>
  `<a class="btn ${cls}" data-os="${os}" data-asset="${os}" href="${RELEASES}" aria-label="Download Conduit for ${label}"><svg aria-hidden="true"><use href="#dl"/></svg>${label}</a>`;
// One button per desktop platform. site.js makes the visitor's own platform the solid one.
const downloads = [dlButton("mac", "macOS", "btn-solid"), dlButton("win", "Windows", "btn-ghost"), dlButton("linux", "Linux", "btn-ghost")].join("\n        ");

const releases = parseChangelog(readChangelog());
if (!releases.length) throw new Error("no releases parsed from CHANGELOG.md");
const globals = {
  downloads,
  changelog: renderChangelog(releases),
  release_count: String(releases.length),
  latest_version: releases[0].version,
};

const layout = readFileSync(join(here, "src/layout.html"), "utf8");
let built = 0;
const urls = []; // every page's canonical address, for sitemap.xml
const skills = []; // one entry per doc, for the agent skills index

function emit(name, meta, body) {
  const path = meta.path || "";
  const root = path ? "../".repeat(path.split("/").length) : "./";
  const vars = {
    ...globals,
    title: meta.title,
    description: meta.description,
    root,
    canonical: `${SITE}/${path ? path + "/" : ""}`,
    body_attr: meta.accent ? ` style="--accent:${meta.accent}"` : "",
  };
  const fill = (s) => s.replace(/\{\{(\w+)\}\}/g, (all, k) => (k in vars ? vars[k] : all));
  // The layout is filled first and the page spliced in after, so text inside a
  // rendered doc (meta.raw) is never treated as a placeholder.
  const content = meta.raw ? body : fill(fill(body)); // twice: a generated list may itself use {{root}}
  if (!meta.raw) {
    const left = content.match(/\{\{\w+\}\}/);
    if (left) throw new Error(`${name}: unfilled placeholder ${left[0]}`);
  }
  let html = fill(layout.replace("{{content}}", "\u0000")).replace("\u0000", () => content);
  if (meta.nav) html = html.replaceAll(`data-nav="${meta.nav}"`, `data-nav="${meta.nav}" aria-current="page"`);
  const out = path ? join(here, path, "index.html") : join(here, "index.html");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html);
  urls.push(vars.canonical);
  built++;
}

/* ---------- docs: read them all first, so pages and each other can list them ---------- */

const docsDir = join(here, "src/docs");
const mdFiles = (dir, base = "") =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "figures" ? [] : mdFiles(join(dir, e.name), `${base}${e.name}/`)) : e.name.endsWith(".md") ? [`${base}${e.name}`] : []
  );
const docs = mdFiles(docsDir)
  .map((file) => {
    const name = file.replace(/\.md$/, "");
    const { meta, body: md } = frontMatter(readFileSync(join(docsDir, file), "utf8"), "---\n", "\n---");
    for (const k of ["title", "description", "label", "order"]) if (!meta[k]) throw new Error(`${file}: front matter is missing "${k}"`);
    return { file, name, meta, md, group: name.split("/")[0], order: Number(meta.order), ...renderMarkdown(md) };
  })
  .sort((a, b) => a.group.localeCompare(b.group) || a.order - b.order);
const groups = [...new Set(docs.map((d) => d.group))];
const inGroup = (g) => docs.filter((d) => d.group === g);

// For src/pages/docs.html: {{docs_rows_<group>}} lists a group's pages.
for (const g of groups) {
  globals[`docs_rows_${g}`] = inGroup(g)
    .map((d) => `<li><b><a class="link" href="{{root}}docs/${d.name}/">${esc(d.meta.label)}</a></b><span>${inline(d.meta.summary || d.meta.description)}</span></li>`)
    .join("\n      ");
  globals[`docs_count_${g}`] = String(inGroup(g).length);
}

const pagesDir = join(here, "src/pages");
for (const file of readdirSync(pagesDir).filter((f) => f.endsWith(".html"))) {
  const { meta, body } = frontMatter(readFileSync(join(pagesDir, file), "utf8"), "<!--\n", "\n-->");
  emit(file, meta, body);
}

const cap = (s) => s[0].toUpperCase() + s.slice(1);
for (const doc of docs) {
  const { name, meta, md, html, toc, h1, group } = doc;
  const path = `docs/${name}`;
  const root = "../".repeat(path.split("/").length);
  const pages = inGroup(group);
  const at = pages.indexOf(doc);
  // Links in the Markdown are written site-absolute (/docs/x); make them relative here.
  const rel = (s) => s.replace(/href="\/(?!\/)/g, `href="${root}`);
  const side = pages
    .map((d) => {
      const here_ = d === doc;
      const sub = here_ && toc.length ? `\n      <div class="doc-sub">${toc.map((t) => `<a href="#${t.id}">${inline(t.text)}</a>`).join("")}</div>` : "";
      return `<a class="doc-page" href="${root}docs/${d.name}/"${here_ ? ' aria-current="page"' : ""}>${esc(d.meta.label)}</a>${sub}`;
    })
    .join("\n      ");
  const step = (d, dir) =>
    d
      ? `<a class="doc-step ${dir}" href="${root}docs/${d.name}/"><span>${dir === "prev" ? "Previous" : "Next"}</span><b>${esc(d.meta.label)}</b></a>`
      : "<span></span>";
  const page = `<section class="band hero">
  <div class="wrap">
    <div class="page-hero doc-hero">
      <p class="doc-crumb"><a href="${root}docs/">Docs</a><span>/</span>${at ? `<a href="${root}docs/${pages[0].name}/">${cap(group)}</a>` : cap(group)}</p>
      <h1>${inline(h1)}</h1>
      <p class="hero-sub">${inline(meta.lede || meta.description)}</p>
      <p class="hero-meta"><span><a class="link" href="${root}docs/${name}.md">This page as Markdown</a></span><span><a class="link" href="${root}docs/${group}-all.md">The whole ${group} guide in one file</a></span></p>
    </div>
  </div>
</section>
<section class="band">
  <div class="wrap doc">
    <nav class="doc-toc" aria-label="${cap(group)} guide">
      <h2>${cap(group)} guide</h2>
      ${side}
    </nav>
    <article class="prose">
${rel(html)}
      <nav class="doc-steps" aria-label="More pages">${step(pages[at - 1], "prev")}${step(pages[at + 1], "next")}</nav>
    </article>
  </div>
</section>`;
  emit(doc.file, { ...meta, path, nav: "docs", raw: true }, page);
  mkdirSync(dirname(join(here, "docs", `${name}.md`)), { recursive: true });
  writeFileSync(join(here, "docs", `${name}.md`), plainMarkdown(md));
}

// Each group is also one file: the whole guide for an agent, and an agent skill
// (agentskills.io discovery, v0.2.0).
for (const g of groups) {
  const pages = inGroup(g);
  const whole = pages.map((d) => plainMarkdown(d.md).replace(/^\n+/, "").replace(/\n+$/, "")).join("\n\n---\n\n") + "\n";
  writeFileSync(join(here, "docs", `${g}-all.md`), whole);
  const skillName = `conduit-${g}`;
  const description = pages[0].meta.skill || pages[0].meta.description;
  const skill = `---\nname: ${skillName}\ndescription: ${JSON.stringify(description)}\n---\n\n${whole}`;
  const skillDir = join(here, ".well-known/agent-skills", skillName);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), skill);
  skills.push({
    name: skillName,
    type: "skill-md",
    description,
    url: `${SITE}/.well-known/agent-skills/${skillName}/SKILL.md`,
    digest: `sha256:${createHash("sha256").update(skill).digest("hex")}`,
  });
}

// llms.txt keeps its hand-written sections; the docs list in it is generated.
{
  const file = join(here, "llms.txt");
  const txt = readFileSync(file, "utf8");
  const list = groups
    .map((g) =>
      [`- [The whole ${g} guide in one file](${SITE}/docs/${g}-all.md)`, ...inGroup(g).map((d) => `- [${d.h1}](${SITE}/docs/${d.name}.md): ${d.meta.summary || d.meta.description}`)].join("\n")
    )
    .join("\n");
  const next = txt.replace(/(## Developer docs\n\n)[\s\S]*?(\n\n## )/, (_, a, b) => a + list + b);
  if (next === txt && !txt.includes(list)) throw new Error("llms.txt: no '## Developer docs' section to fill");
  writeFileSync(file, next);
}

/* ---------- files for crawlers and agents ---------- */

writeFileSync(
  join(here, ".well-known/agent-skills/index.json"),
  JSON.stringify({ $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json", skills }, null, 2) + "\n"
);

writeFileSync(
  join(here, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.sort().map((u) => `  <url><loc>${u}</loc></url>`).join("\n")}
</urlset>
`
);

// The policy: everything is public and may be searched, quoted in answers and
// trained on. Change CONTENT_SIGNAL to change it; contentsignals.org has the terms.
const CONTENT_SIGNAL = "search=yes, ai-input=yes, ai-train=yes";
const AI_BOTS = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-Web", "Claude-User", "anthropic-ai", "Google-Extended", "PerplexityBot", "CCBot"];
writeFileSync(
  join(here, "robots.txt"),
  `# ${SITE}
# Agents: the documentation index is ${SITE}/llms.txt

User-agent: *
Content-Signal: ${CONTENT_SIGNAL}
Allow: /

${AI_BOTS.map((b) => `User-agent: ${b}`).join("\n")}
Content-Signal: ${CONTENT_SIGNAL}
Allow: /

Sitemap: ${SITE}/sitemap.xml
`
);

console.log(`built ${built} pages, ${releases.length} releases, latest ${globals.latest_version}`);
