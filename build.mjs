#!/usr/bin/env node
// Builds the site. Run from this folder: `node build.mjs`. No dependencies.
//
//   src/layout.html + src/pages/*.html  ->  index.html and <path>/index.html
//   src/docs/*.md                       ->  docs/<name>/index.html and docs/<name>.md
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

// Handles: # headings, paragraphs, ``` fences, - and 1. lists, | tables, > callouts.
function renderMarkdown(md) {
  const lines = md.split("\n");
  const out = [];
  const toc = [];
  let h1 = "";
  let i = 0;
  const isBlockStart = (l) => /^(#{1,3} |```|- |\d+\. |\||> )/.test(l);

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
    } else if (line.startsWith("```")) {
      const lang = line.slice(3).trim();
      const code = [];
      for (i++; i < lines.length && !lines[i].startsWith("```"); i++) code.push(lines[i]);
      i++;
      out.push(`<pre class="cmd"${lang ? ` data-lang="${lang}"` : ""}><code>${esc(code.join("\n"))}</code></pre>`);
    } else if (/^#{1,3} /.test(line)) {
      const level = line.match(/^#+/)[0].length;
      const text = line.slice(level + 1).trim();
      if (level === 1) h1 = text;
      else {
        const id = slug(text);
        if (level === 2) toc.push({ id, text });
        out.push(`<h${level} id="${id}"><a href="#${id}">${inline(text)}</a></h${level}>`);
      }
      i++;
    } else if (line.startsWith("|")) {
      const rows = [];
      for (; i < lines.length && lines[i].startsWith("|"); i++) rows.push(lines[i]);
      const cells = (r) => r.replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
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
      for (; i < lines.length && (ordered ? /^\d+\. /.test(lines[i]) : lines[i].startsWith("- ")); i++) {
        items.push(lines[i].replace(/^(- |\d+\. )/, ""));
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}${ordered && start > 1 ? ` start="${start}"` : ""}>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</${tag}>`);
    } else if (line.startsWith("> ")) {
      const quote = [];
      for (; i < lines.length && lines[i].startsWith("> "); i++) quote.push(lines[i].slice(2));
      out.push(`<aside class="callout"><p>${inline(quote.join(" "))}</p></aside>`);
    } else {
      const para = [];
      for (; i < lines.length && lines[i].trim() && !isBlockStart(lines[i]); i++) para.push(lines[i].trim());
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
  const content = meta.raw ? body : fill(body);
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

const pagesDir = join(here, "src/pages");
for (const file of readdirSync(pagesDir).filter((f) => f.endsWith(".html"))) {
  const { meta, body } = frontMatter(readFileSync(join(pagesDir, file), "utf8"), "<!--\n", "\n-->");
  emit(file, meta, body);
}

const docsDir = join(here, "src/docs");
for (const file of readdirSync(docsDir).filter((f) => f.endsWith(".md"))) {
  const name = file.replace(/\.md$/, "");
  const { meta, body: md } = frontMatter(readFileSync(join(docsDir, file), "utf8"), "---\n", "\n---");
  const { html, toc, h1 } = renderMarkdown(md);
  const path = `docs/${name}`;
  // Links in the Markdown are written site-absolute (/docs/x); make them relative here.
  const rel = (s) => s.replace(/href="\/(?!\/)/g, 'href="../../');
  const page = `<section class="band hero">
  <div class="wrap">
    <div class="page-hero">
      <h1>${inline(h1)}</h1>
      <p class="hero-sub">${inline(meta.lede || meta.description)}</p>
      <p class="hero-meta"><span><a class="link" href="../">All docs</a></span><span><a class="link" href="../${name}.md">Markdown copy for agents</a></span></p>
    </div>
  </div>
</section>
<section class="band">
  <div class="wrap doc">
    <nav class="doc-toc" aria-label="On this page">
      <h2>On this page</h2>
      ${toc.map((t) => `<a href="#${t.id}">${inline(t.text)}</a>`).join("\n      ")}
    </nav>
    <article class="prose">
${rel(html)}
    </article>
  </div>
</section>`;
  emit(file, { ...meta, path, nav: "docs", raw: true }, page);
  const plain = md.replace(/\]\(\/(?!\/)/g, `](${SITE}/`);
  writeFileSync(join(here, "docs", `${name}.md`), plain);

  // The same guide as an agent skill (agentskills.io discovery, v0.2.0).
  const skillName = `conduit-${name}`;
  const skill = `---\nname: ${skillName}\ndescription: ${JSON.stringify(meta.description)}\n---\n\n${plain.replace(/^\n+/, "")}`;
  const skillDir = join(here, ".well-known/agent-skills", skillName);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, "SKILL.md"), skill);
  skills.push({
    name: skillName,
    type: "skill-md",
    description: meta.description,
    url: `${SITE}/.well-known/agent-skills/${skillName}/SKILL.md`,
    digest: `sha256:${createHash("sha256").update(skill).digest("hex")}`,
  });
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
