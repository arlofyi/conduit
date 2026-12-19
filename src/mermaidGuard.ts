// Which Mermaid diagrams may not be drawn on their own. Pure, so it is tested in node.
//
// A node's metadata block can name an image (`A@{ img: "https://..." }`), and Mermaid
// fetches it with `new Image()` while it renders, whatever `securityLevel` says (measured in
// WebKitGTK, stage 0 review). The diagram text is whatever an agent or a repository wrote, so
// such a diagram is not drawn: like a remote image in a note, it must not contact a server
// the text chose.

import { isRemoteImageSrc } from "./remoteImage";

const META_BLOCK = /@\{([^}]*)\}/g;
const IMG_FIELD = /\bimg\s*:\s*(?:"([^"]*)"|'([^']*)'|([^,}\s]+))/gi;

function hostOf(src: string): string {
  try {
    return new URL(src.replace(/[\u0000-\u0020]+/g, "")).host.toLowerCase() || "elsewhere";
  } catch {
    return "elsewhere";
  }
}

/** The host of the first image node that names another site, or null when there is none.
 *  `"elsewhere"` when the address names no readable host. */
export function remoteImageInDiagram(source: string): string | null {
  for (const block of source.matchAll(META_BLOCK)) {
    for (const m of block[1].matchAll(IMG_FIELD)) {
      const src = m[1] ?? m[2] ?? m[3] ?? "";
      if (isRemoteImageSrc(src)) return hostOf(src);
    }
  }
  return null;
}
