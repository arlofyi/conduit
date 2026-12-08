import type { Message } from "@rooms/shared";
import { createContext, use } from "react";
import { ChevronRightIcon, TerminalIcon } from "@agents/components/Icons";
import { cn } from "@agents/lib/cn";
import { cardLine, touchedSessions, type LeadSession, type TouchedSession } from "./sessionCards";

/**
 * What the cards need from Conduit: the project's sessions as they are now, and how to
 * open one. Given by a Lead's screen and by nothing else, so in a hired agent's chat (no
 * provider) a reply draws no cards at all.
 */
export interface SessionCards {
  sessions: readonly LeadSession[];
  open: (sessionId: string) => void;
}

export const SessionCardsContext = createContext<SessionCards | null>(null);

/**
 * The sessions a Lead's reply started in Conduit or sent more work to, each as a card
 * under it. A card opens the session's terminal. Rooms has the same cards
 * (features/session/StartedSessions.tsx there) and finds a session by its name; here a
 * card is drawn only for a step that carries Conduit's own id (sessionCards.ts).
 *
 * Nothing is stored for these: they are read off the reply's own steps, and each card
 * finds its session in what Conduit is running right now.
 */
export function StartedSessions({ message }: { message: Message }) {
  const cards = use(SessionCardsContext);
  if (!cards) return null;

  const touched = touchedSessions(message.steps ?? []);
  if (touched.length === 0) return null;

  return (
    <ul className="tw:mt-2 tw:flex tw:list-none tw:flex-wrap tw:gap-2 tw:p-0">
      {touched.map((entry) => (
        <SessionCard
          key={entry.sessionId}
          touched={entry}
          session={cards.sessions.find((candidate) => candidate.id === entry.sessionId)}
          onOpen={cards.open}
        />
      ))}
    </ul>
  );
}

interface SessionCardProps {
  touched: TouchedSession;
  session: LeadSession | undefined;
  onOpen: (sessionId: string) => void;
}

function SessionCard({ touched, session, onOpen }: SessionCardProps) {
  return (
    <li className="tw:animate-pop-in">
      <button
        type="button"
        // A session that was removed has no terminal to open.
        disabled={!session}
        onClick={() => onOpen(touched.sessionId)}
        title={session ? "Open this session" : undefined}
        className={cn(
          "tw:group/card tw:flex tw:max-w-80 tw:items-center tw:gap-2.5 tw:rounded-card tw:border tw:border-line tw:bg-sidebar/70 tw:py-2 tw:pl-2 tw:pr-3 tw:text-left tw:transition-[border-color,background-color,translate,box-shadow] tw:duration-200 tw:ease-settle",
          session
            ? "tw:cursor-pointer tw:hover:-translate-y-0.5 tw:hover:border-accent-line tw:hover:bg-accent-wash tw:hover:shadow-menu tw:active:translate-y-0"
            : "tw:cursor-default tw:opacity-60",
        )}
      >
        <span className="tw:flex tw:h-8 tw:w-8 tw:shrink-0 tw:items-center tw:justify-center tw:rounded-control tw:bg-accent-soft tw:text-accent">
          <TerminalIcon size={15} />
        </span>
        <span className="tw:min-w-0 tw:flex-1">
          <span className="tw:block tw:truncate tw:text-ui tw:font-medium tw:text-bright">{session?.name ?? touched.label}</span>
          <span className={cn("tw:block tw:truncate tw:text-label", session?.needsYou ? "tw:text-warn" : "tw:text-mid")}>
            {cardLine(touched, session)}
          </span>
        </span>
        {session && (
          <ChevronRightIcon
            size={13}
            className="tw:shrink-0 tw:text-dim tw:transition-[translate,color] tw:duration-200 tw:ease-settle tw:group-hover/card:translate-x-0.5 tw:group-hover/card:text-accent"
          />
        )}
      </button>
    </li>
  );
}
