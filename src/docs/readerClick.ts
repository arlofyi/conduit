// What a click in Reading mode lands on. A link is checked first, so a link inside a
// diagram (Mermaid wraps a `click … href` node in an <a>) is handled as a link, which never
// navigates the window, and not as a click on the diagram.

export function clickTarget(target: EventTarget | null): "anchor" | "diagram" | null {
  const el = target as Element | null;
  if (!el || typeof el.closest !== "function") return null;
  if (el.closest("a")) return "anchor";
  if (el.closest(".mermaid-diagram")) return "diagram";
  return null;
}
