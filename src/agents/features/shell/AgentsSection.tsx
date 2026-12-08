import { useAgentsStatus } from "@agents/features/workspace/AgentsProvider";
import { useWorkspace } from "@agents/features/workspace/useWorkspace";
import { AgentRow } from "./AgentRow";

/**
 * The agents you hired, as rows for Conduit's sidebar. Rows only: the heading and its "+"
 * are Conduit's (`useHireAgent` opens the dialog).
 */
export function AgentsSection() {
  const { contacts: everyone } = useWorkspace();
  const { loading, error, retry } = useAgentsStatus();
  // Services have a section of their own (ServicesSection.tsx).
  const contacts = everyone.filter((contact) => contact.project.kind === "hired");

  if (error) {
    return (
      <div className="agents-root tw:px-[7px] tw:pb-1 tw:text-label tw:leading-normal tw:text-dim">
        <p className="tw:select-text">{error}</p>
        <button type="button" onClick={retry} className="tw:mt-1 tw:cursor-pointer tw:text-mid tw:hover:text-bright">
          Try again
        </button>
      </div>
    );
  }
  if (loading) return null;
  if (contacts.length === 0) {
    return (
      <p className="agents-root tw:px-[7px] tw:pb-1 tw:text-label tw:leading-normal tw:text-dim">
        None hired. An agent works across every project.
      </p>
    );
  }

  return (
    <ul className="agents-root tw:mb-1">
      {contacts.map((contact) => (
        <li key={contact.chat.id}>
          <AgentRow contact={contact} />
        </li>
      ))}
    </ul>
  );
}
