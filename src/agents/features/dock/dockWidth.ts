/** The dock is never narrower than its contents can be used at, and always leaves the conversation room to be read. */
export const NARROWEST_PX = 360;
export const CONVERSATION_KEEPS_PX = 340;

/** Where the dragged width is remembered, per machine. */
export const DOCK_WIDTH_KEY = "conduit.dock.width";

export const readWidth = (stored: unknown) => (typeof stored === "number" && stored >= NARROWEST_PX ? stored : null);

/**
 * The dock's width while its edge is dragged. The dock and the conversation share one
 * box; the dock takes from the pointer to that box's right-hand side.
 */
export function dockWidth(pointerX: number, shared: { right: number; width: number }): number {
  const widest = shared.width - CONVERSATION_KEEPS_PX;
  return Math.round(Math.min(Math.max(shared.right - pointerX, NARROWEST_PX), widest));
}
