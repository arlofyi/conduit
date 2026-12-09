import { BrowserButton } from "@agents/features/browser/BrowserButton";
import type { Project } from "@rooms/shared";
import { useCallback, useMemo, useState } from "react";
import { Button, ErrorBoundary } from '@agents/components/ui';
import { AgentPane, type AgentSection } from '@agents/features/agent/AgentPane';
import type { Contact } from '@agents/features/workspace/useWorkspace';
import { Composer } from "./Composer";
import { ConnectionLine } from "./ConnectionLine";
import { ConversationHeader } from "./ConversationHeader";
import { MessageStream } from "./MessageStream";

/**
 * A direct chat with a hired agent. Header, history, composer, and the
 * pane holding what is written down about the agent.
 */
export function DirectChatView({ contact }: { contact: Contact }) {
  const { chat, project } = contact;
  /** Which section of the agent's pane is open. Null while the pane is closed. */
  const [about, setAbout] = useState<AgentSection | null>(null);

  const projectOf = useCallback(() => project, [project]);
  const joining = useMemo(() => (chat.leadStatus === "joining" ? [project] : []), [chat.leadStatus, project]);

  return (
    <>
      <ConversationHeader
        title={project.displayName}
        status={chat.leadStatus}
        actions={
          // An agent you hired has schedules and a persona. A connected service has
          // neither here: its own details (sign in again, disconnect) are on Settings,
          // MCP servers, and the pane's tabs would be asking the engine for an agent's.
          <>
            {project.kind === "hired" && (
              <>
                <Button onClick={() => setAbout("schedules")}>Schedules</Button>
                <Button onClick={() => setAbout("persona")}>Persona</Button>
              </>
            )}
            <BrowserButton />
          </>
        }
      />

      <ErrorBoundary name="this conversation" resetKey={chat.id}>
        <MessageStream conversationId={chat.id} projectOf={projectOf} joining={joining} emptyState={welcome(project)} />
      </ErrorBoundary>

      <ConnectionLine />

      {/* Keyed by chat, so each conversation gets its own draft and focus. */}
      <Composer
        key={chat.id}
        conversationId={chat.id}
        placeholder={`Message ${project.handle}`}
      />

      <AgentPane project={about ? project : null} section={about ?? undefined} onClose={() => setAbout(null)} />
    </>
  );
}

/** What an empty conversation says, so you know who is on the other end. */
function welcome(project: Project): string {
  if (project.kind === "connector") {
    return `This is ${project.displayName}. Ask it what is going on there, or to do something, and it works through the service's own tools.`;
  }
  return `This is your direct line to ${project.displayName}. Give it a schedule and it works on its own.`;
}
