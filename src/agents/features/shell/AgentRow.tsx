import { useIsUnread } from "@agents/api/unread";
import { Avatar } from "@agents/components/ui";
import { useWorkspace, type Contact } from "@agents/features/workspace/useWorkspace";
import { ContactActions } from "./ContactActions";
import { LeadActivity } from "./LeadActivity";
import { useRowMenu } from "./RowMenu";
import { SidebarRow } from "./SidebarRow";

/** An agent you hired, in the sidebar. It sits with your rooms, since it belongs to no project. */
export function AgentRow({ contact }: { contact: Contact }) {
  const { view, open } = useWorkspace();
  const menu = useRowMenu();
  const { project, chat } = contact;
  const unread = useIsUnread(chat.id);

  return (
    <SidebarRow
      label={project.displayName}
      leading={<Avatar name={project.displayName} color={project.color} size={15} />}
      trailing={<LeadActivity contact={contact} />}
      selected={view?.kind === "room" && view.conversationId === chat.id}
      unread={unread}
      onSelect={() => open({ kind: "room", conversationId: chat.id })}
      actions={<ContactActions contact={project} menu={menu} />}
      onContextMenu={menu.onContextMenu}
    />
  );
}
