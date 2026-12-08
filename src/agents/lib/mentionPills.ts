import { splitMentions } from "@rooms/shared";
import { addPills } from "./textPills";

/**
 * Wraps each "@handle" of a known project in a pill (R-UI-24). Unknown
 * handles are left as plain text.
 */
export function addMentionPills(html: string, knownHandles: ReadonlySet<string>): string {
  if (!html.includes("@")) return html;

  return addPills(html, (text) => {
    const parts = splitMentions(text);
    if (!parts.some((part) => part.handle && knownHandles.has(part.handle))) return null;

    return parts.map((part) => ({
      text: part.text,
      pill: part.handle && knownHandles.has(part.handle) ? { className: "mention" } : undefined,
    }));
  });
}
