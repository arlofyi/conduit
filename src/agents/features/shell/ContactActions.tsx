import type { Project } from "@rooms/shared";
import { useState } from "react";
import { useDismissAgent } from "@agents/api/mutations";
import { ConfirmModal } from "@agents/components/ui";
import { AgentPane } from "@agents/features/agent/AgentPane";
import { RowMenu, type RowMenuControl, type RowMenuItem } from "./RowMenu";

type Showing = "about" | "schedules" | "leaving" | null;

interface ContactActionsProps {
  /** An agent you hired. */
  contact: Project;
  /** The row's own, so a right click on the row opens this menu (RowMenu.tsx). */
  menu: RowMenuControl;
}

/**
 * What you can do to an agent from its row: look at what is written down about it, set
 * its schedules, and let it go.
 *
 * Rooms' ContactActions also serves services and products. Cut here: Conduit has no
 * services, and its products are its own (src/components/Sidebar.tsx), so this is the
 * hired-agent third of that file and nothing else.
 */
export function ContactActions({ contact, menu }: ContactActionsProps) {
  const [showing, setShowing] = useState<Showing>(null);
  const done = () => setShowing(null);

  const items: RowMenuItem[] = [
    { label: "Schedules", run: () => setShowing("schedules") },
    { label: "Persona and instructions", run: () => setShowing("about") },
    { label: "Let go", run: () => setShowing("leaving"), danger: true, separated: true },
  ];

  return (
    <>
      <RowMenu menu={menu} inRow label={`Actions for ${contact.displayName}`} items={items} />
      <AgentPane
        project={showing === "about" || showing === "schedules" ? contact : null}
        section={showing === "schedules" ? "schedules" : "persona"}
        onClose={done}
      />
      <Leaving contact={contact} open={showing === "leaving"} onClose={done} />
    </>
  );
}

function Leaving({ contact, open, onClose }: { contact: Project; open: boolean; onClose: () => void }) {
  const dismiss = useDismissAgent(contact.id);

  return (
    <ConfirmModal
      open={open}
      onClose={onClose}
      title={`Let go: ${contact.displayName}?`}
      confirmLabel="Let go"
      onConfirm={() => dismiss.trigger()}
      busy={dismiss.isMutating}
      error={dismiss.error}
    >
      <p>
        <span className="tw:text-bright">{contact.displayName}</span> leaves the sidebar, and its schedules stop.
        What it said stays.
      </p>
    </ConfirmModal>
  );
}
