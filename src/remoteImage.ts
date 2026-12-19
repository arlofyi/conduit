// Remote images wait for a click. An `<img src="https://...">` is a request to a server
// someone else chose, sent the moment the note or chat is drawn, and its address can carry
// what the page around it says (a note an agent wrote, a private session's reply). So both
// sanitisers park a remote `src` here, and the reader's click handler loads it on request.
//
// Pure DOM helpers: no store, no Tauri, so the node-env and happy-dom tests can import it.

/** Where a parked image keeps its address until it is clicked. */
export const REMOTE_ATTR = "data-remote-src";
/** The class a parked image carries, which the click handlers and `theme.css` look for. */
export const REMOTE_CLASS = "remote-image";

/** Control characters and spaces, which a browser drops from an address before it reads
 *  the scheme (`ht<TAB>tps:`, a leading `\u0001`). The allow-list check drops them too. */
function compact(src: string): string {
  return src.replace(/[\u0000-\u0020]+/g, "");
}

/** True for any address the browser would fetch from somewhere else: a scheme other than
 *  `data:` or `blob:`, or a protocol-relative `//host/x`, read after {@link compact}. Decided
 *  by exclusion, because a test on the raw text (`^https?:`) let respelled addresses load on
 *  draw. A relative path has no scheme and is not remote here. */
export function isRemoteImageSrc(src: string): boolean {
  const c = compact(src);
  if (c.startsWith("//")) return true;
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(c);
  if (!m) return false;
  const scheme = m[1].toLowerCase();
  return scheme !== "data" && scheme !== "blob";
}

function hostOf(src: string): string {
  try {
    return new URL(compact(src)).host || "elsewhere";
  } catch {
    return "elsewhere";
  }
}

/** Move `src` into {@link REMOTE_ATTR} so nothing is fetched, and say in `alt` where the
 *  image would come from. The original `alt` is kept in `title` for {@link revealRemoteImage}. */
export function parkRemoteImage(img: Element): void {
  const src = img.getAttribute("src");
  if (src === null) return;
  img.setAttribute(REMOTE_ATTR, src);
  img.removeAttribute("src");
  img.classList.add(REMOTE_CLASS);
  const alt = img.getAttribute("alt");
  if (alt !== null && alt !== "") img.setAttribute("title", alt);
  img.setAttribute("alt", `Remote image from ${hostOf(src)}. Click to load.`);
}

/** Load a parked image: its address goes back into `src` and its own `alt` comes back from
 *  `title`. False when the element was not parked. */
export function revealRemoteImage(img: Element): boolean {
  const src = img.getAttribute(REMOTE_ATTR);
  if (src === null || !img.classList.contains(REMOTE_CLASS)) return false;
  img.removeAttribute(REMOTE_ATTR);
  img.classList.remove(REMOTE_CLASS);
  const title = img.getAttribute("title");
  if (title !== null) {
    img.setAttribute("alt", title);
    img.removeAttribute("title");
  } else {
    img.removeAttribute("alt");
  }
  img.setAttribute("src", src);
  return true;
}

/** A click handler's first step: when the click landed on a parked image (or inside one),
 *  load it and answer true, so the caller stops there. A parked image inside a link loads
 *  rather than following the link. */
export function revealClicked(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null;
  const img = el?.closest(`img.${REMOTE_CLASS}`);
  return img ? revealRemoteImage(img) : false;
}
