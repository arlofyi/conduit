import type { Message, ParticipantKind, Project } from "@rooms/shared";
import { conduitWords } from "@agents/lib/conduitWords";
import { memo } from "react";
import { useLiveText } from '@agents/api/liveText';
import { RefreshIcon } from '@agents/components/Icons';
import { Avatar, Button, CopyButton, IconButton, Notice, Pulse } from '@agents/components/ui';
import { formatClock, formatFull } from '@agents/lib/time';
import { MessageBody } from "./MessageBody";
import { ArtifactCards } from "@agents/features/artifact/ArtifactCards";
import { StartedSessions } from "@agents/features/lead/StartedSessions";
import { ReplyTrail, StopButton } from "./ReplyTrail";

interface MessageGroupProps {
  /** One author's consecutive messages. Never empty. */
  messages: Message[];
  /** The lead who wrote them, or null when you did. */
  project: Project | null;
  onStop: () => void;
  onRerun: (messageId: string) => void;
  /** The id of the message the current exchange starts at. Messages from it on can be answered again. */
  rerunFrom: string | null;
}

/** What a reply made with no steps is said to have come from. It differs by who wrote it. */
const UNAIDED: Record<ParticipantKind, string> = {
  project: "Answered from its brief",
  product: "Answered from its brief",
  hired: "Answered without looking anything up",
  connector: "Answered without using its tools",
};

/**
 * One avatar, one name, one timestamp, then the bodies stacked (R-UI-17 to 21).
 * You and leads share this layout, left aligned, with no bubbles: a room has
 * several speakers, and one uniform row is the only layout that stays readable.
 */
export const MessageGroup = memo(function MessageGroup({
  messages,
  project,
  onStop,
  onRerun,
  rerunFrom,
}: MessageGroupProps) {
  const first = messages[0]!;
  const name = project ? project.displayName : "You";

  return (
    <article className="tw:flex tw:animate-rise-in tw:gap-3">
      <Avatar name={project ? name : "U"} color={project?.color} className="tw:mt-0.5" />

      <div className="tw:min-w-0 tw:flex-1">
        <header className="tw:flex tw:items-baseline tw:gap-2">
          <span className="tw:text-title tw:font-semibold tw:text-bright">{name}</span>
          <time dateTime={first.createdAt} title={formatFull(first.createdAt)} className="tw:text-label tw:text-dim">
            {formatClock(first.createdAt)}
          </time>
        </header>

        <div className="tw:mt-0.5 tw:flex tw:flex-col tw:gap-2">
          {messages.map((message) => (
            <MessageEntry
              key={message.id}
              message={message}
              name={name}
              unaidedLabel={UNAIDED[project?.kind ?? "project"]}
              // Ids sort by time, so "from this message on" is a comparison.
              canRerun={rerunFrom !== null && message.id >= rerunFrom && message.status !== "failed"}
              onStop={onStop}
              onRerun={onRerun}
            />
          ))}
        </div>
      </div>
    </article>
  );
});

interface MessageEntryProps {
  message: Message;
  name: string;
  /** What to say of a reply that looked nothing up. It depends on who wrote it. */
  unaidedLabel: string;
  /** True when this message can be answered again: it is part of the exchange still under way. */
  canRerun: boolean;
  onStop: () => void;
  onRerun: (messageId: string) => void;
}

/**
 * Under a reply that is being written: a sign that more is coming, and the
 * way to stop it. Before the first word there is nothing here, because the
 * trail above already shows what the lead is doing and carries the stop.
 */
function WritingFooter({ message, onStop }: { message: Message; onStop: () => void }) {
  const text = useLiveText(message.id, message.body);
  if (text.length === 0) return null;

  return (
    <div className="tw:mt-1 tw:flex tw:items-center tw:gap-2">
      <Pulse className="tw:size-1.5" />
      <StopButton onStop={onStop} />
    </div>
  );
}

/** One message and whatever its state adds beneath it: a stop control, a marker, an error. */
function MessageEntry({ message, name, unaidedLabel, canRerun, onStop, onRerun }: MessageEntryProps) {
  return (
    <div className="tw:group/entry tw:relative">
      {/* Out of the way until the message is pointed at, or one of the buttons is reached by keyboard. */}
      <div className="tw:absolute tw:-top-1 tw:right-0 tw:flex tw:items-center tw:gap-0.5 tw:rounded-control tw:bg-panel tw:opacity-0 tw:transition-opacity tw:duration-150 tw:focus-within:opacity-100 tw:group-hover/entry:opacity-100">
        {message.status !== "streaming" && message.body.trim() && <CopyButton label="Copy this message" text={() => message.body} />}
        {canRerun && (
          <IconButton
            label={message.authorKind === "user" ? "Have this answered again" : "Have this reply written again"}
            onClick={() => onRerun(message.id)}
          >
            <RefreshIcon size={12} />
          </IconButton>
        )}
      </div>

      <ReplyTrail message={message} unaidedLabel={unaidedLabel} onStop={onStop} />
      <MessageBody message={message} />
      {/* Drawn only inside a project's Lead chat: elsewhere there is nothing to give them (see the component). */}
      {message.authorKind === "lead" && <StartedSessions message={message} />}
      {message.authorKind === "lead" && <ArtifactCards message={message} />}

      {message.status === "streaming" && <WritingFooter message={message} onStop={onStop} />}

      {message.status === "stopped" && <p className="tw:mt-1 tw:text-note tw:text-dim">(stopped)</p>}

      {message.status === "failed" && (
        <Notice
          tone="error"
          className="tw:mt-1.5 tw:max-w-xl"
          actions={
            <Button size="sm" onClick={() => onRerun(message.id)}>
              Retry
            </Button>
          }
        >
          <strong className="tw:font-medium">{name} could not reply.</strong>
          {message.failure && <span className="tw:text-mid"> {conduitWords(message.failure.message)}</span>}
        </Notice>
      )}
    </div>
  );
}
