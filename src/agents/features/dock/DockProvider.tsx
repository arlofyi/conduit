import { useEffect, useMemo, useState, type ReactNode } from "react";
import { DockContext, type Docked } from "./useDock";

interface DockProviderProps {
  /** Changes when you go somewhere else in the app. */
  place: string;
  children: ReactNode;
}

/** Holds what is docked beside the centre of the window. The dock itself is drawn by the shell (Dock.tsx). */
export function DockProvider({ place, children }: DockProviderProps) {
  const [docked, setDocked] = useState<Docked | null>(null);

  // A page belongs to the conversation it was written in, so it closes when you leave. The browser is yours and stays.
  useEffect(() => setDocked((current) => (current?.kind === "page" ? null : current)), [place]);

  const value = useMemo(() => ({ docked, show: setDocked, close: () => setDocked(null) }), [docked]);
  return <DockContext value={value}>{children}</DockContext>;
}
