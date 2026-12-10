import { BrowserButton } from "@agents/features/browser/BrowserButton";
import type { Project } from "@rooms/shared";
import { useCallback, useMemo, useState } from "react";
import { useDirectChats, useProjects } from "@agents/api/queries";
import { Badge, Button, ConfirmModal, ErrorBoundary, Notice, Spinner } from "@agents/components/ui";
import { Composer } from "@agents/features/conversation/Composer";
import { ConnectionLine } from "@agents/features/conversation/ConnectionLine";
import { ConversationHeader } from "@agents/features/conversation/ConversationHeader";
import { MessageStream } from "@agents/features/conversation/MessageStream";
import { ChatWithDock } from "@agents/features/dock/Dock";
import type { LeadSession } from "./sessionCards";
import { SessionCardsContext } from "./StartedSessions";
import { BriefDialog } from "./BriefDialog";
import { useLead } from "./useLead";

interface LeadViewProps {
  projectId: string;
  /** Conduit's own name for the project, or null once Conduit no longer lists it. */
  projectName: string | null;
  /**
   * The project's Conductor session, when it has one. While it does, Conduit's fleet server
   * lets the Lead read and nothing more (src-tauri/src/fleet_caller.rs), and this says so.
   */
  conductorName: string | null;
  /** Removes that Conductor session, through Conduit's own removal. */
  onRemoveConductor: () => Promise<void>;
  /** The project's sessions as they are now, for the cards under a reply that started one. */
  sessions: readonly LeadSession[];
  /** Shows a session's terminal. Conduit closes this view as it does. */
  onOpenSession: (sessionId: string) => void;
  /** Shows the project's own workspace (its panes). Conduit closes this view as it does. */
  onOpenWorkspace: () => void;
}

/**
 * A project's Lead: its chat, filling whatever it is put in. The screens are the ones a
 * hired agent's chat uses; what differs is how the conversation is found (Conduit and the
 * engine are both asked, in `useLead`) and the line about a Conductor.
 *
 * Everything Conduit knows comes in as props. Nothing under `src/agents` reads Conduit's
 * store, which is what keeps these screens a readable copy of Rooms'.
 */
export function LeadView({
  projectId,
  projectName,
  conductorName,
  onRemoveConductor,
  sessions,
  onOpenSession,
  onOpenWorkspace,
}: LeadViewProps) {
  const { phase, retry } = useLead(projectId, projectName !== null);
  const cards = useMemo(() => ({ sessions, open: onOpenSession }), [sessions, onOpenSession]);

  return (
    <SessionCardsContext value={cards}>
    <div className="agents-root tw:flex tw:h-full tw:min-w-0 tw:flex-1 tw:flex-col tw:bg-panel tw:text-ui tw:text-bright">
      {phase.kind === "ready" ? (
        <ChatWithDock place={`lead:${projectId}`}>
        <LeadChat
          conversationId={phase.conversationId}
          projectId={projectId}
          projectName={projectName ?? ""}
          conductorName={conductorName}
          onRemoveConductor={onRemoveConductor}
          onOpenWorkspace={onOpenWorkspace}
        />
        </ChatWithDock>
      ) : phase.kind === "loading" ? (
        <div role="status" className="tw:m-auto tw:flex tw:items-center tw:gap-2 tw:text-mid">
          <Spinner size={12} />
          Opening the Lead
        </div>
      ) : phase.kind === "gone" ? (
        <p className="tw:m-auto tw:select-text tw:text-dim">This project is no longer here.</p>
      ) : (
        <div className="tw:m-auto tw:w-full tw:max-w-[440px] tw:px-6">
          {/* A Lead that will not open must not be a dead end: the project is still there. */}
          <Notice
            tone="error"
            actions={
              <>
                <Button onClick={retry}>Try again</Button>
                <Button variant="ghost" onClick={onOpenWorkspace}>
                  Open workspace
                </Button>
              </>
            }
          >
            {phase.reason}
          </Notice>
        </div>
      )}
    </div>
    </SessionCardsContext>
  );
}

interface LeadChatProps {
  conversationId: string;
  projectId: string;
  projectName: string;
  conductorName: string | null;
  onRemoveConductor: () => Promise<void>;
  onOpenWorkspace: () => void;
}

function LeadChat({ conversationId, projectId, projectName, conductorName, onRemoveConductor, onOpenWorkspace }: LeadChatProps) {
  // The engine's own record of the project and its chat: who the replies are from, and
  // whether the Lead is speaking. Read from the lists every agent screen already keeps.
  const projects = useProjects();
  const chats = useDirectChats();
  const project = projects.data?.projects.find((candidate) => candidate.id === projectId);
  const chat = chats.data?.directChats.find((candidate) => candidate.id === conversationId);

  const projectOf = useCallback((id: string): Project | undefined => (id === projectId ? project : undefined), [project, projectId]);
  const joining = useMemo(() => (project && chat?.leadStatus === "joining" ? [project] : []), [chat?.leadStatus, project]);
  const [briefOpen, setBriefOpen] = useState(false);

  return (
    <>
      <ConversationHeader
        title={projectName}
        // Before the list arrives the Lead is simply there, waiting to be spoken to.
        status={chat?.leadStatus ?? "listening"}
        actions={
          <>
            <Badge tone="accent">Lead</Badge>
            <Button
              variant="secondary"
              onClick={() => setBriefOpen(true)}
              disabled={!project}
              title="Read and edit what the Lead knows about this project"
            >
              Brief
            </Button>
            <Button variant="secondary" onClick={onOpenWorkspace} title="Show this project's panes">
              Open workspace
            </Button>
            <BrowserButton />
          </>
        }
      />

      <ErrorBoundary name="this conversation" resetKey={conversationId}>
        <MessageStream
          conversationId={conversationId}
          projectOf={projectOf}
          joining={joining}
          emptyState={`This is the Lead for ${projectName}. Ask it about the repository, or give it a task: it starts sessions, briefs them, and tells you here when one finishes or needs you.`}
        />
      </ErrorBoundary>

      {conductorName !== null && <ConductorLine conductorName={conductorName} onRemove={onRemoveConductor} />}

      <ConnectionLine />

      {/* Keyed by conversation, so each project's Lead keeps its own draft and focus. */}
      <Composer key={conversationId} conversationId={conversationId} placeholder="Message the Lead" />

      {project && <BriefDialog open={briefOpen} onClose={() => setBriefOpen(false)} project={project} />}
    </>
  );
}

/**
 * Shown while the project has a Conductor session. One orchestrator per project: with a
 * Conductor present the Lead answers questions and starts nothing, and the person is the
 * one who chooses which of the two runs the project.
 */
function ConductorLine({ conductorName, onRemove }: { conductorName: string; onRemove: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await onRemove();
    } catch (cause) {
      const failure = cause instanceof Error ? cause : new Error(typeof cause === "string" ? cause : "The session could not be removed.");
      setError(failure);
      throw failure;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="tw:mx-auto tw:w-full tw:max-w-[760px] tw:shrink-0 tw:px-5 tw:pb-2">
      <Notice tone="warn" actions={<Button onClick={() => setAsking(true)}>Let the Lead run this project</Button>}>
        This project has a Conductor session, and it runs the project. The Lead can answer questions but won't start,
        message or stop sessions.
      </Notice>

      <ConfirmModal
        open={asking}
        onClose={() => {
          setAsking(false);
          setError(null);
        }}
        title="Remove the Conductor session?"
        confirmLabel="Remove it"
        onConfirm={remove}
        busy={busy}
        error={error}
      >
        <p>
          <span className="tw:text-bright">{conductorName}</span> is stopped and removed, with its terminal. The other
          sessions in this project are left as they are, and the Lead takes over starting and briefing them.
        </p>
      </ConfirmModal>
    </div>
  );
}
