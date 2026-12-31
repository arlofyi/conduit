/**
 * A Markdown file as a self-contained HTML page for the phone's document viewer (DocView, a
 * WebView): formatted, themed, pinch-zoomable, with text size, diagrams and the file's own
 * pictures. Pure (the markdown-it instance is passed in), so jest runs it.
 *
 * The file is untrusted: an agent or a cloned repo wrote it. So:
 * - markdown-it runs with `html: false` (raw HTML is shown as text, never parsed);
 * - the page's CSP is `default-src 'none'`: no network at all, so a remote image or font can
 *   never tell a server the phone opened the file, and only `data:` images load;
 * - a remote image is never fetched (shown as its alt text); a RELATIVE one is parked in
 *   `data-local-src` and the viewer fetches it from the computer through the bridge;
 * - links never navigate the WebView: the page posts them to React Native, which decides.
 */

import { findFileRefs, wholeFileRef } from "./fileLinks";

/** The few markdown-it surfaces used here (react-native-markdown-display re-exports it). */
export interface MdToken {
  type: string;
  tag: string;
  content: string;
  info: string;
  attrs: [string, string][] | null;
  children: MdToken[] | null;
  nesting: number;
  attrGet(name: string): string | null;
  attrSet(name: string, value: string): void;
}
type Rule = (tokens: MdToken[], idx: number, options: unknown, env: unknown, self: MdRenderer) => string;
interface MdRenderer {
  rules: Record<string, Rule | undefined>;
  renderToken(tokens: MdToken[], idx: number, options: unknown): string;
  renderInlineAsText?(tokens: MdToken[], options: unknown, env: unknown): string;
}
export interface MdParser {
  render(src: string, env?: unknown): string;
  renderer: MdRenderer;
  core: { ruler: { push(name: string, fn: (state: { tokens: MdToken[]; Token: new (type: string, tag: string, nesting: number) => MdToken }) => void): void } };
  utils: { escapeHtml(s: string): string };
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** A heading's anchor id (`#getting-started`), GitHub-style. */
export function slug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-");
}

/** A relative image path: no scheme, not protocol-relative, not an anchor. */
export function isLocalSrc(src: string): boolean {
  const t = src.trim();
  return t !== "" && !/^[a-z][a-z0-9+.-]*:/i.test(t) && !t.startsWith("//") && !t.startsWith("#");
}

const installed = new WeakSet<object>();

/** Teach a markdown-it instance the document rules. Idempotent per instance. */
export function installDocRules(md: MdParser): void {
  if (installed.has(md)) return;
  installed.add(md);
  const esc = md.utils.escapeHtml;

  // File paths in prose and inline code become `<a class="file-link" data-file>`.
  md.core.ruler.push("conduit_file_links", (state) => {
    for (const block of state.tokens) {
      if (block.type !== "inline" || !block.children) continue;
      const out: MdToken[] = [];
      let inLink = 0;
      for (const t of block.children) {
        if (t.type === "link_open") inLink++;
        if (t.type === "link_close") inLink--;
        if (inLink === 0 && t.type === "code_inline") {
          const ref = wholeFileRef(t.content);
          if (ref) {
            const open = new state.Token("file_open", "a", 1);
            open.attrSet("data-file", ref.token);
            out.push(open, t, new state.Token("file_close", "a", -1));
            continue;
          }
        }
        if (inLink === 0 && t.type === "text") {
          const refs = findFileRefs(t.content);
          if (refs.length) {
            let at = 0;
            for (const r of refs) {
              if (r.start > at) out.push(textToken(state.Token, t.content.slice(at, r.start)));
              const open = new state.Token("file_open", "a", 1);
              open.attrSet("data-file", r.token);
              out.push(open, textToken(state.Token, t.content.slice(r.start, r.end)), new state.Token("file_close", "a", -1));
              at = r.end;
            }
            if (at < t.content.length) out.push(textToken(state.Token, t.content.slice(at)));
            continue;
          }
        }
        out.push(t);
      }
      block.children = out;
    }
  });
  md.renderer.rules.file_open = (tokens, idx) => `<a class="file-link" data-file="${esc(tokens[idx].attrGet("data-file") ?? "")}">`;
  md.renderer.rules.file_close = () => "</a>";

  // Images: never a live remote src. Relative ones wait for the viewer to fill them in.
  md.renderer.rules.image = (tokens, idx) => {
    const t = tokens[idx];
    const src = t.attrGet("src") ?? "";
    const alt = esc((t.children ?? []).map((c) => c.content).join("") || t.content || "");
    if (isLocalSrc(src)) return `<img data-local-src="${esc(src)}" alt="${alt}">`;
    return `<span class="img-blocked">[${alt || "image"}]</span>`;
  };

  // Headings get ids, so `[see below](#usage)` scrolls.
  const heading = md.renderer.rules.heading_open;
  md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
    const inline = tokens[idx + 1];
    const text = (inline?.children ?? []).map((c) => c.content).join("");
    if (text) tokens[idx].attrSet("id", slug(text));
    return heading ? heading(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);
  };
}

function textToken(Token: new (type: string, tag: string, nesting: number) => MdToken, content: string): MdToken {
  const t = new Token("text", "", 0);
  t.content = content;
  return t;
}

/** Does this document need the diagram library? */
export function hasMermaid(source: string): boolean {
  return /^\s{0,3}(```|~~~)\s*mermaid\b/im.test(source);
}

/** Colours the page takes from the app theme. */
export interface DocTheme {
  dark: boolean;
  bg: string;
  surface: string;
  text: string;
  textMid: string;
  textDim: string;
  border: string;
  accent: string;
  code: string;
}

/** Text exactly as it was written, for a page (his own messages are not markdown). */
export const plainHtml = (text: string): string => `<div class="plain">${escapeHtml(text)}</div>`;

/** Inline a script safely: no `</script` can end the element early. */
export function inlineScript(js: string): string {
  return `<script>${js.replace(/<\/(script)/gi, "<\\/$1")}</script>`;
}

/**
 * The whole page. `mermaidLib` is the vendored mermaid build, included only when the
 * document has a diagram (it is a few MB). `textScale` multiplies the base size (A-/A+).
 */
export function buildDocHtml(opts: { bodyHtml: string; theme: DocTheme; textScale: number; mermaidLib?: string | null }): string {
  const t = opts.theme;
  const size = Math.round(16 * opts.textScale * 100) / 100;
  const css = `
:root{color-scheme:${t.dark ? "dark" : "light"};font-size:${size}px}
*{box-sizing:border-box}
html,body{margin:0;background:${t.bg};color:${t.text};-webkit-text-size-adjust:100%}
body{font:1rem/1.6 -apple-system,system-ui,Roboto,"Segoe UI",sans-serif;padding:16px 16px 48px;overflow-wrap:break-word;word-wrap:break-word;-webkit-user-select:text;user-select:text}
.plain{white-space:pre-wrap}
::selection{background:${t.accent};color:${t.bg}}
h1,h2,h3,h4,h5,h6{line-height:1.3;margin:1.2em 0 .5em;font-weight:650}
h1{font-size:1.6em;padding-bottom:.3em;border-bottom:1px solid ${t.border}}
h2{font-size:1.3em;padding-bottom:.25em;border-bottom:1px solid ${t.border}}
h3{font-size:1.12em}
body>:first-child{margin-top:0}
p,ul,ol,table,blockquote,pre,figure{margin:0 0 .9em}
ul,ol{padding-left:1.4em}
li{margin:.2em 0}
a{color:${t.accent};text-decoration:none}
a.file-link{color:inherit;text-decoration:underline dotted ${t.accent};text-underline-offset:2px}
code{font-family:ui-monospace,Menlo,"Roboto Mono",monospace;font-size:.88em;background:${t.code};padding:.1em .3em;border-radius:4px}
a.file-link code{color:${t.text}}
pre{background:${t.surface};border:1px solid ${t.border};border-radius:8px;padding:10px 12px;overflow-x:auto;-webkit-overflow-scrolling:touch}
pre code{background:none;padding:0;font-size:.8em;line-height:1.5}
blockquote{border-left:3px solid ${t.border};padding-left:12px;color:${t.textMid}}
hr{border:0;border-top:1px solid ${t.border};margin:1.4em 0}
table{border-collapse:collapse;display:block;overflow-x:auto;max-width:100%}
th,td{border:1px solid ${t.border};padding:6px 9px;text-align:left}
th{background:${t.surface}}
img{max-width:100%;height:auto;border-radius:6px}
img[data-local-src]:not([src]){display:inline-block;min-width:3em;min-height:2em;background:${t.surface};border:1px dashed ${t.border}}
.img-blocked,.img-missing{color:${t.textDim};font-style:italic}
input[type=checkbox]{margin-right:.4em}
.mermaid-diagram{background:${t.surface};border:1px solid ${t.border};border-radius:8px;padding:10px;overflow-x:auto;text-align:center}
.mermaid-diagram svg{max-width:100%;height:auto}
.mermaid-error{color:${t.textDim};font-size:.8em;margin:-.6em 0 .9em}
.tap-hint{color:${t.textDim};font-size:.72em;text-align:center;margin:-.6em 0 .9em}
`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,minimum-scale=1,maximum-scale=6,user-scalable=yes">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:">
<style>${css}</style></head><body>${opts.bodyHtml}
${opts.mermaidLib ? inlineScript(opts.mermaidLib) : ""}
${inlineScript(docScript(t))}
</body></html>`;
}

/**
 * The page's own script: reports taps (links, file names, pictures, diagrams) to React
 * Native, draws diagrams when the library is present, and takes text size and fetched
 * pictures back through `window.__conduit`. ES2017, no modules.
 */
export function docScript(t: DocTheme): string {
  return `(function(){
var RN=window.ReactNativeWebView;
function post(m){if(RN)RN.postMessage(JSON.stringify(m));}
function svgSize(svg){var vb=(svg.getAttribute('viewBox')||'').split(/[\\s,]+/).map(Number);
 if(vb.length===4&&vb[2]>0&&vb[3]>0)return{w:vb[2],h:vb[3]};var r=svg.getBoundingClientRect();return{w:r.width||800,h:r.height||600};}
function rasterize(svg,name){
 var s=svgSize(svg);var k=Math.max(.1,Math.min(3,4096/Math.max(s.w,s.h)));
 var w=Math.round(s.w*k),h=Math.round(s.h*k);
 var c=svg.cloneNode(true);c.setAttribute('width',w);c.setAttribute('height',h);c.removeAttribute('style');
 if(!c.getAttribute('xmlns'))c.setAttribute('xmlns','http://www.w3.org/2000/svg');
 var xml=new XMLSerializer().serializeToString(c);
 var img=new Image();
 img.onload=function(){try{var cv=document.createElement('canvas');cv.width=w;cv.height=h;var x=cv.getContext('2d');
  x.fillStyle=${JSON.stringify(t.surface)};x.fillRect(0,0,w,h);x.drawImage(img,0,0,w,h);
  post({t:'image',data:cv.toDataURL('image/png'),name:name||'diagram'});}catch(e){post({t:'error',message:String(e)});}};
 img.onerror=function(){post({t:'error',message:'The diagram could not be drawn as a picture.'});};
 img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(xml);
}
document.addEventListener('click',function(e){
 var el=e.target;if(!el||!el.closest)return;
 var f=el.closest('[data-file]');
 if(f){e.preventDefault();post({t:'file',token:f.getAttribute('data-file')});return;}
 var a=el.closest('a');
 if(a){e.preventDefault();var h=a.getAttribute('href')||'';
  if(h.charAt(0)==='#'){var id=decodeURIComponent(h.slice(1)).toLowerCase();var tg=document.getElementById(id);if(tg)tg.scrollIntoView({behavior:'smooth'});}
  else if(h)post({t:'link',href:h});return;}
 var fig=el.closest('.mermaid-diagram');
 if(fig){var sv=fig.querySelector('svg');if(sv)rasterize(sv,fig.getAttribute('data-name'));return;}
 var im=el.closest('img');
 if(im&&im.src&&im.src.indexOf('data:image/')===0){post({t:'image',data:im.src,name:im.getAttribute('data-local-src')||im.alt||'image'});}
},true);
window.__conduit={
 scale:function(s){document.documentElement.style.fontSize=(16*s)+'px';},
 image:function(src,url){var l=document.querySelectorAll('img[data-local-src]');for(var i=0;i<l.length;i++){if(l[i].getAttribute('data-local-src')===src){if(url){l[i].src=url;}else{l[i].className='img-missing';l[i].outerHTML='<span class="img-missing">['+(l[i].alt||src).replace(/[<>&"]/g,'')+']</span>';}}}}
};
function drawDiagrams(){
 var blocks=document.querySelectorAll('pre>code.language-mermaid');
 if(!window.mermaid){
  // The library did not load: say so under each fence instead of leaving bare code.
  Array.prototype.forEach.call(blocks,function(code){var pre=code.parentNode;var note=document.createElement('div');note.className='mermaid-error';note.textContent='Diagram not drawn: the diagram library did not load on this phone.';pre.parentNode.insertBefore(note,pre.nextSibling);});
  return;
 }
 try{window.mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:${JSON.stringify(t.dark ? "dark" : "default")},htmlLabels:false,flowchart:{htmlLabels:false}});}catch(e){}
 var n=0;
 Array.prototype.forEach.call(blocks,function(code){var pre=code.parentNode;var k=++n;var id='m'+k;
  window.mermaid.render(id,code.textContent).then(function(r){
   var fig=document.createElement('figure');fig.className='mermaid-diagram';fig.setAttribute('data-name','diagram '+k);fig.innerHTML=r.svg;
   var hint=document.createElement('div');hint.className='tap-hint';hint.textContent='Tap the diagram to zoom or save it';
   pre.parentNode.replaceChild(fig,pre);fig.parentNode.insertBefore(hint,fig.nextSibling);
  }).catch(function(err){var d=document.getElementById('d'+id);if(d)d.remove();var note=document.createElement('div');note.className='mermaid-error';note.textContent='Diagram not drawn: '+String(err&&err.message||err).split('\\n')[0];pre.parentNode.insertBefore(note,pre.nextSibling);});
 });
}
drawDiagrams();
var want=[];var l=document.querySelectorAll('img[data-local-src]');for(var i=0;i<l.length;i++){var s=l[i].getAttribute('data-local-src');if(want.indexOf(s)<0)want.push(s);}
post({t:'ready',images:want});
})();`;
}

/** What the page posts back. Anything else is ignored. */
export type DocMessage =
  | { t: "ready"; images: string[] }
  | { t: "file"; token: string }
  | { t: "link"; href: string }
  | { t: "image"; data: string; name: string }
  | { t: "error"; message: string };

export function parseDocMessage(raw: string): DocMessage | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== "object") return null;
  const o = m as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : null);
  switch (o.t) {
    case "ready":
      return { t: "ready", images: Array.isArray(o.images) ? o.images.filter((x): x is string => typeof x === "string").slice(0, 200) : [] };
    case "file":
      return str("token") ? { t: "file", token: str("token")! } : null;
    case "link":
      return str("href") ? { t: "link", href: str("href")! } : null;
    case "image": {
      const data = str("data");
      return data && /^data:image\/(png|jpeg|gif|webp|bmp);base64,/.test(data) ? { t: "image", data, name: str("name") ?? "image" } : null;
    }
    case "error":
      return { t: "error", message: str("message") ?? "error" };
    default:
      return null;
  }
}

/** The JS that feeds a fetched picture into the page (string args JSON-escaped). */
export function injectImage(src: string, dataUrl: string | null): string {
  return `window.__conduit&&window.__conduit.image(${JSON.stringify(src)},${JSON.stringify(dataUrl)});true;`;
}

export function injectScale(scale: number): string {
  return `window.__conduit&&window.__conduit.scale(${Number(scale) || 1});true;`;
}
