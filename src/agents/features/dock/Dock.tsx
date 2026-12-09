import { setBrowserShown } from "@agents/api/browserLive";
import { useBrowserAvailability } from "@agents/api/queries";
import { useEffect, type ReactNode } from "react";
import { ErrorBoundary } from "@agents/components/ui";
import { PageDock } from "@agents/features/artifact/PageDock";
import { BrowserPane } from "@agents/features/browser/BrowserPane";
import { useAgentAtTheBrowser } from "@agents/features/browser/useAgentAtTheBrowser";
import { DockProvider } from "./DockProvider";
import { TOGGLE_BROWSER_DOCK } from "./toggleEvent";
import { useDock } from "./useDock";

/** Whatever is docked at the right of a chat. Draws nothing when nothing is. */
export function Dock() {
  const { docked, show, close } = useDock();
  // An agent starting to drive the browser opens it here, into an empty dock.
  useAgentAtTheBrowser();

  // This chat is on show, so its agent has someone to watch it browse. Said again once
  // the browser can be used: until then the engine's browser routes are closed.
  const { data: found } = useBrowserAvailability();
  const usable = found?.chrome === true && found.library;
  useEffect(() => {
    if (!usable) return;
    setBrowserShown(true);
    return () => setBrowserShown(false);
  }, [usable]);

  // Conduit's shortcut. Only a chat on show is listening.
  useEffect(() => {
    const toggle = () => (docked?.kind === "browser" ? close() : show({ kind: "browser" }));
    window.addEventListener(TOGGLE_BROWSER_DOCK, toggle);
    return () => window.removeEventListener(TOGGLE_BROWSER_DOCK, toggle);
  }, [docked, show, close]);

  if (docked?.kind === "page") return <PageDock artifact={docked.artifact} />;
  if (docked?.kind === "browser") return <BrowserPane onClose={close} />;
  return null;
}

/**
 * A chat with room for a dock at its right.
 *
 * In Rooms the dock belongs to the shell and sits beside whatever page shows. In Conduit
 * it belongs to a chat page and to nothing else: beside the workspace or the canvas it
 * would change the box every terminal is fitted to. `place` names the chat; a page an
 * agent wrote closes when it changes.
 */
export function ChatWithDock({ place, children }: { place: string; children: ReactNode }) {
  return (
    <DockProvider place={place}>
      {/* The chat and the dock share this box. Docked wide, the dock covers the chat, which stays as it was underneath. */}
      <div className="tw:relative tw:flex tw:min-h-0 tw:min-w-0 tw:flex-1">
        <div className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col">{children}</div>
        <ErrorBoundary name="what is docked here" resetKey={place}>
          <Dock />
        </ErrorBoundary>
      </div>
    </DockProvider>
  );
}
