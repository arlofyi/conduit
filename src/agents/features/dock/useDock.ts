import type { ArtifactRef } from "@rooms/shared";
import { createContext, use } from "react";

/** What is open beside the centre of the window: a page an agent wrote, or the browser. */
export type Docked = { kind: "page"; artifact: ArtifactRef } | { kind: "browser" };

export interface DockValue {
  /** Null when nothing is docked. */
  docked: Docked | null;
  show: (docked: Docked) => void;
  close: () => void;
}

/** In its own file so that a change to the provider during development does not make a second context. */
export const DockContext = createContext<DockValue | null>(null);

export function useDock(): DockValue {
  const dock = use(DockContext);
  if (!dock) throw new Error("useDock must be used inside <DockProvider>.");
  return dock;
}
