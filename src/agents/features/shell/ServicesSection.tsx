import { useIsUnread } from "@agents/api/unread";
import { Avatar } from "@agents/components/ui";
import { useAgentsStatus } from "@agents/features/workspace/AgentsProvider";
import { useWorkspace, type Contact } from "@agents/features/workspace/useWorkspace";
import { LeadActivity } from "./LeadActivity";
import { SidebarRow } from "./SidebarRow";

/**
 * The services you connected, as rows for Conduit's sidebar. A connected service is
 * someone you can talk to: it answers through the service's own tools.
 *
 * Rows only, like AgentsSection. A row has no menu here on purpose: what you do to a
 * service (sign in again, disconnect) is on Settings, MCP servers, where the same service
 * is also switched on for your coding agents. Two places to disconnect one thing is how
 * they end up disagreeing.
 */
export function ServicesSection() {
  const { contacts } = useWorkspace();
  const { loading, error } = useAgentsStatus();
  const services = contacts.filter((contact) => contact.project.kind === "connector");

  // AgentsSection, just above, already says why the engine cannot be reached.
  if (error || loading) return null;
  if (services.length === 0) {
    return (
      <p className="agents-root tw:px-[7px] tw:pb-1 tw:text-label tw:leading-normal tw:text-dim">
        None connected. Sentry, Linear, Stripe and more.
      </p>
    );
  }

  return (
    <ul className="agents-root tw:mb-1">
      {services.map((contact) => (
        <li key={contact.chat.id}>
          <ServiceRow contact={contact} />
        </li>
      ))}
    </ul>
  );
}

function ServiceRow({ contact }: { contact: Contact }) {
  const { view, open } = useWorkspace();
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
    />
  );
}
