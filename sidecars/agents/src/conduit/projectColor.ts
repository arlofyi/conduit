import { PROJECT_COLORS } from "@rooms/shared";

/**
 * projectHue and projectAccent as in ~/ooozzy/conduit src/layout.ts (commit
 * 27df471), over the same palette. A project with no color chosen in Conduit
 * gets the same derived color here as it shows there.
 */

function projectHue(projectId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < projectId.length; i++) {
    h ^= projectId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ((h % 360) * 137) % 360;
}

export function projectAccent(projectId: string): string {
  return PROJECT_COLORS[projectHue(projectId) % PROJECT_COLORS.length]!.hex;
}
