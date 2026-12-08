/** Text inside these is shown as written. A handle or a task key in a code sample is not a reference. */
const SKIP_INSIDE = new Set(["CODE", "PRE", "A"]);

/** A stretch of text, and the pill to draw it as when it is a reference to something. */
export interface TextPart {
  text: string;
  pill?: { className: string; data?: Record<string, string> };
}

/**
 * Rewrites the plain text of rendered HTML, turning the parts that refer to
 * something into pills. `split` cuts one run of text into parts, and returns
 * null when there is nothing in it to mark.
 *
 * It works on already sanitized HTML and only ever adds a <span> holding
 * text, so it cannot introduce anything the sanitizer would have removed.
 */
export function addPills(html: string, split: (text: string) => TextPart[] | null): string {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);

  const textNodes: Text[] = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode as Text);

  for (const node of textNodes) {
    if (isInside(node, SKIP_INSIDE)) continue;

    const parts = split(node.data);
    if (!parts) continue;

    node.replaceWith(
      ...parts.map((part) => {
        if (!part.pill) return part.text;

        const pill = body.ownerDocument.createElement("span");
        pill.className = part.pill.className;
        pill.textContent = part.text;
        Object.assign(pill.dataset, part.pill.data);
        return pill;
      }),
    );
  }

  return body.innerHTML;
}

function isInside(node: Node, tags: ReadonlySet<string>): boolean {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (tags.has(parent.tagName)) return true;
  }
  return false;
}
