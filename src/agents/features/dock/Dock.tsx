import type { ReactNode } from "react";
import { ErrorBoundary } from "@agents/components/ui";
import { PageDock } from "@agents/features/artifact/PageDock";
import { DockProvider } from "./DockProvider";
import { useDock } from "./useDock";

/** Whatever is docked at the right of a chat. Draws nothing when nothing is. */
export function Dock() {
  const { docked } = useDock();

  if (docked?.kind === "page") return <PageDock artifact={docked.artifact} />;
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
