import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { desktopOs, revealLabel } from "../platform";
import { useStore } from "../store";
import { useDocsStore } from "./docsStore";
import { renderNote, type ReadingContext } from "./reading";
import { sectionOf } from "./section";
import type { NoteRead, VaultAsset, VaultIndex } from "./types";
import { backlinks, displayName, folderOf } from "./vaultTree";

/** How deep a note embedded in a note embedded in a note goes. */
const EMBED_DEPTH = 3;
const DOWNLOAD_POLL_MS = 1000;
const DOWNLOAD_TRIES = 60;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

function fail(e: unknown): void {
  useStore.getState().pushToast(String(e), "error");
}

// The file list and aliases are the same for every note of one index. Building them once
// per index (not per note, per embed, per render) is also what lets reading.ts keep one
// link resolver per index.
const shared = new WeakMap<VaultIndex, { files: string[]; aliases: Record<string, string[]> }>();

function contextFor(index: VaultIndex, path: string): ReadingContext {
  let base = shared.get(index);
  if (!base) {
    const aliases: Record<string, string[]> = {};
    for (const n of index.notes) if (n.aliases.length > 0) aliases[n.path] = n.aliases;
    base = { files: [...index.notes.map((n) => n.path), ...index.files.map((f) => f.path)], aliases };
    shared.set(index, base);
  }
  return { path, files: base.files, aliases: base.aliases };
}

/** Draw vault images into the `img[data-vault-asset]` slots the renderer left. */
function fillImages(root: HTMLElement, alive: () => boolean): void {
  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>("img[data-vault-asset]:not([src])"))) {
    const path = img.getAttribute("data-vault-asset") ?? "";
    invoke<VaultAsset>("vault_asset", { path })
      .then((a) => {
        if (alive() && img.isConnected) img.src = `data:${a.mime};base64,${a.base64}`;
      })
      .catch(() => {
        if (alive() && img.isConnected) img.alt = `${displayName(path)} (can't be shown)`;
      });
  }
}

/** Fill the `div.docs-embed-note` slots with the notes they name, a few levels deep. */
function fillEmbeds(root: HTMLElement, index: VaultIndex, depth: number, seen: Set<string>, alive: () => boolean): void {
  for (const slot of Array.from(root.querySelectorAll<HTMLElement>("div.docs-embed-note[data-vault-embed]:not([data-filled])"))) {
    slot.setAttribute("data-filled", "true");
    const path = slot.getAttribute("data-vault-embed") ?? "";
    const heading = slot.getAttribute("data-heading");
    const block = slot.getAttribute("data-block");
    const title = document.createElement("a");
    title.className = "docs-link docs-embed-title";
    title.setAttribute("data-vault-target", path);
    title.setAttribute("data-unresolved", "false");
    if (heading) title.setAttribute("data-heading", heading);
    title.textContent = displayName(path) + (heading ? ` > ${heading}` : "");
    slot.appendChild(title);
    if (depth >= EMBED_DEPTH || seen.has(path)) continue;
    invoke<NoteRead>("vault_read", { path })
      .then((read) => {
        if (!alive() || !slot.isConnected || read.kind !== "text") return;
        const meta = index.notes.find((n) => n.path === path);
        const part = sectionOf(read.text, meta?.headings ?? [], heading, block);
        if (part === null) return;
        const body = document.createElement("div");
        body.className = "docs-embed-body";
        // renderNote sanitizes; the embedded note gets the same boundary as the open one.
        body.innerHTML = renderNote(part, contextFor(index, path));
        slot.appendChild(body);
        fillImages(body, alive);
        fillEmbeds(body, index, depth + 1, new Set([...seen, path]), alive);
      })
      .catch(() => {});
  }
}

/** One note in Reading mode. Read-only in this stage: the editor arrives next. */
export function NoteReader({ path }: { path: string }) {
  const index = useDocsStore((s) => s.index);
  const heading = useDocsStore((s) => s.openHeading);
  const openTick = useDocsStore((s) => s.openTick);
  const lastDiff = useDocsStore((s) => s.lastDiff);
  const historyAt = useDocsStore((s) => s.historyAt);
  const historyLen = useDocsStore((s) => s.history.length);
  const open = useDocsStore((s) => s.open);
  const back = useDocsStore((s) => s.back);
  const forward = useDocsStore((s) => s.forward);
  const search = useDocsStore((s) => s.search);

  const [read, setRead] = useState<NoteRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [image, setImage] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const isNote = /\.md$/i.test(path);
  const isImage = IMAGE_EXT.test(path);

  // (Re)read when the note changes, or when the vault says this file moved under us.
  const touched = lastDiff !== null && (lastDiff.changed.includes(path) || lastDiff.added.includes(path));
  const reloadKey = touched ? lastDiff : null;
  useEffect(() => {
    let stale = false;
    setError(null);
    setImage(null);
    if (!isNote) {
      setRead(null);
      if (isImage) {
        invoke<VaultAsset>("vault_asset", { path })
          .then((a) => !stale && setImage(`data:${a.mime};base64,${a.base64}`))
          .catch((e) => !stale && setError(String(e)));
      }
      return () => {
        stale = true;
      };
    }
    invoke<NoteRead>("vault_read", { path })
      .then((r) => !stale && setRead(r))
      .catch((e) => {
        if (!stale) {
          setRead(null);
          setError(String(e));
        }
      });
    return () => {
      stale = true;
    };
  }, [path, isNote, isImage, reloadKey]);

  useEffect(() => {
    setDownloading(false);
    setMenuOpen(false);
  }, [path]);

  const html = useMemo(() => {
    if (!index || read?.kind !== "text") return null;
    return renderNote(read.text, contextFor(index, path));
    // The file list changes which links resolve, so the index is a dependency.
  }, [read, index, path]);

  // After the HTML is in the DOM: images, embedded notes, and the place to scroll to.
  useEffect(() => {
    const root = bodyRef.current;
    if (!root || html === null || !index) return;
    let live = true;
    const alive = () => live;
    fillImages(root, alive);
    fillEmbeds(root, index, 1, new Set([path]), alive);
    return () => {
      live = false;
    };
  }, [html, index, path]);

  useEffect(() => {
    const root = bodyRef.current;
    if (!root || html === null) return;
    if (!heading) {
      root.parentElement?.scrollTo({ top: 0 });
      return;
    }
    const want = heading.trim().toLowerCase();
    const target = Array.from(root.querySelectorAll("h1,h2,h3,h4,h5,h6")).find(
      (h) => (h.textContent ?? "").trim().toLowerCase() === want,
    );
    target?.scrollIntoView({ block: "start" });
  }, [html, heading, openTick]);

  const onClick = (e: MouseEvent) => {
    const el = (e.target as HTMLElement).closest("a");
    if (!el) return;
    e.preventDefault();
    if (el.classList.contains("docs-tag")) {
      search(`#${el.getAttribute("data-tag") ?? ""}`);
      return;
    }
    if (el.classList.contains("docs-link")) {
      if (el.getAttribute("data-unresolved") === "true") {
        useStore.getState().pushToast(`“${el.getAttribute("data-vault-target") ?? ""}” doesn't exist yet.`);
        return;
      }
      open(el.getAttribute("data-vault-target") ?? "", el.getAttribute("data-heading"));
      return;
    }
    const href = el.getAttribute("href");
    if (href && /^https?:\/\//i.test(href)) invoke("open_external", { url: href }).catch(fail);
  };

  const download = async () => {
    setDownloading(true);
    try {
      await invoke("vault_download", { path });
      for (let i = 0; i < DOWNLOAD_TRIES; i++) {
        await new Promise((r) => setTimeout(r, DOWNLOAD_POLL_MS));
        if (useDocsStore.getState().openPath !== path) return;
        const r = await invoke<NoteRead>("vault_read", { path });
        if (r.kind !== "notDownloaded") {
          setRead(r);
          void invoke("vault_refresh");
          return;
        }
      }
      fail("iCloud hasn't delivered this note yet. Try again in a moment.");
    } catch (e) {
      fail(e);
    } finally {
      setDownloading(false);
    }
  };

  const reveal = async () => {
    try {
      const abs = await invoke<string>("vault_absolute_path", { path });
      await invoke("reveal_path", { path: abs });
    } catch (e) {
      fail(e);
    }
  };

  const copyPath = async () => {
    try {
      const abs = await invoke<string>("vault_absolute_path", { path });
      await invoke("clipboard_write_text", { text: abs });
      useStore.getState().pushToast("Path copied.");
    } catch (e) {
      fail(e);
    }
  };

  const links = useMemo(() => (index ? backlinks(index, path) : []), [index, path]);
  const linkers = useMemo(() => {
    const by = new Map<string, number>();
    for (const l of links) by.set(l.from, (by.get(l.from) ?? 0) + 1);
    return Array.from(by.entries());
  }, [links]);
  const folder = folderOf(path);
  const revealText = revealLabel(desktopOs(navigator.userAgent));

  return (
    <section className="docs-reader">
      <header className="docs-reader-head">
        <button className="docs-nav" disabled={historyAt <= 0} onClick={back} aria-label="Back">
          ‹
        </button>
        <button className="docs-nav" disabled={historyAt >= historyLen - 1} onClick={forward} aria-label="Forward">
          ›
        </button>
        <div className="docs-crumbs" title={path}>
          {folder !== "" && <span className="docs-crumb-folder">{folder.split("/").join(" / ")} / </span>}
          <span className="docs-crumb-name">{displayName(path)}</span>
        </div>
        <span className="docs-mode" title="Editing arrives with the next update">
          Reading
        </span>
        <div className="docs-reader-menu">
          <button className="docs-nav" onClick={() => setMenuOpen((v) => !v)} aria-label="More" aria-expanded={menuOpen}>
            ⋯
          </button>
          {menuOpen && (
            <div className="docs-menu docs-menu-anchored" onMouseLeave={() => setMenuOpen(false)}>
              <button onClick={() => (setMenuOpen(false), invoke("vault_open_in_obsidian", { path }).catch(fail))}>
                Open in Obsidian
              </button>
              <button onClick={() => (setMenuOpen(false), void reveal())}>{revealText}</button>
              <button onClick={() => (setMenuOpen(false), void copyPath())}>Copy path</button>
            </div>
          )}
        </div>
      </header>

      <div className="docs-reader-scroll">
        {error && <p className="docs-notice">{error}</p>}

        {!isNote && isImage && image && <img className="docs-image-view" src={image} alt={displayName(path)} />}
        {!isNote && !isImage && (
          <div className="docs-notice">
            <p>Docs can't show this kind of file.</p>
            <button className="docs-btn" onClick={() => void reveal()}>
              {revealText}
            </button>
          </div>
        )}

        {read?.kind === "notDownloaded" && (
          <div className="docs-notice">
            <p>This note is in iCloud and not on this computer yet.</p>
            <button className="docs-btn primary" disabled={downloading} onClick={() => void download()}>
              {downloading ? "Downloading from iCloud…" : "Download"}
            </button>
          </div>
        )}
        {read?.kind === "tooLarge" && (
          <div className="docs-notice">
            <p>This note is too large to show here ({(read.size / (1024 * 1024)).toFixed(1)} MB).</p>
            <button className="docs-btn" onClick={() => void reveal()}>
              {revealText}
            </button>
          </div>
        )}
        {read?.kind === "notText" && (
          <div className="docs-notice">
            <p>This file is named like a note but isn't text.</p>
            <button className="docs-btn" onClick={() => void reveal()}>
              {revealText}
            </button>
          </div>
        )}

        {html !== null && (
          <>
            <h1 className="docs-title">{displayName(path)}</h1>
            <div
              ref={bodyRef}
              className="docs-note"
              onClick={onClick}
              // Sanitized by renderNote (whitelist over the parsed DOM); see reading.ts.
              dangerouslySetInnerHTML={{ __html: html }}
            />
            {linkers.length > 0 && (
              <footer className="docs-backlinks">
                <h3>Backlinks</h3>
                {linkers.map(([from, n]) => (
                  <button key={from} className="docs-backlink" onClick={() => open(from)} title={from}>
                    {displayName(from)}
                    {n > 1 && <span className="docs-backlink-count">{n}</span>}
                  </button>
                ))}
              </footer>
            )}
          </>
        )}
      </div>
    </section>
  );
}
