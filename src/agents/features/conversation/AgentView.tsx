import { useAgentsStatus } from "@agents/features/workspace/AgentsProvider";
import { useWorkspace } from "@agents/features/workspace/useWorkspace";
import { ChatWithDock } from "@agents/features/dock/Dock";
import { DirectChatView } from "./DirectChatView";

/** The chat with one agent you hired, filling whatever it is put in. */
export function AgentView({ agentId }: { agentId: string }) {
  const { contacts } = useWorkspace();
  const { loading, error } = useAgentsStatus();
  const contact = contacts.find((entry) => entry.project.id === agentId);

  return (
    <div className="agents-root tw:flex tw:h-full tw:min-w-0 tw:flex-1 tw:flex-col tw:bg-panel tw:text-ui tw:text-bright">
      {contact ? (
        // Keyed, so one agent's draft and scroll never show under another's name.
        <ChatWithDock key={contact.chat.id} place={`agent:${agentId}`}>
          <DirectChatView contact={contact} />
        </ChatWithDock>
      ) : (
        <p className="tw:m-auto tw:select-text tw:text-dim">
          {error ?? (loading ? "" : "This agent is no longer here.")}
        </p>
      )}
    </div>
  );
}
