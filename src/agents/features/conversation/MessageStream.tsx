import type { Message, Project } from "@rooms/shared";
import { useCallback, useMemo, type ReactNode } from "react";
import { useRerunMessage, useStopReply } from '@agents/api/mutations';
import { useMessages } from '@agents/api/queries';
import { ArrowDownIcon } from '@agents/components/RoomsIcons';
import { Button, EmptyState, Notice, Spinner } from '@agents/components/ui';
import { groupMessages } from "./groupMessages";
import { MessageGroup } from "./MessageGroup";
import { DayDivider, JoiningRow, StreamSkeleton, SystemRow } from "./StreamRows";
import { useEarlierMessages } from "./useEarlierMessages";
import { useStickToBottom } from "./useStickToBottom";

interface MessageStreamProps {
  conversationId: string;
  /** Who wrote a lead message. Called with the message's author project id. */
  projectOf: (projectId: string) => Project | undefined;
  /** Leads that are reading their project for the first time, shown as joining. */
  joining: Project[];
  /** What to say when there are no messages yet. */
  emptyState: ReactNode;
}

/**
 * The scrolling history of one conversation: oldest at the top, newest at
 * the bottom. It works the same for a project room and a common room. It
 * reads the messages cache and nothing else. Live events change that cache
 * from outside (api/workspaceEvents.ts), and this component re-renders with
 * the result.
 */
export function MessageStream({ conversationId, projectOf, joining, emptyState }: MessageStreamProps) {
  const { data, error, isLoading, mutate } = useMessages(conversationId);
  const { trigger: stop } = useStopReply(conversationId);
  const { trigger: rerun } = useRerunMessage(conversationId);

  const messages = data?.messages;
  const items = useMemo(() => groupMessages(messages ?? []), [messages]);
  const { scrollRef, contentRef, isPinned, jumpToLatest } = useStickToBottom(
    conversationId,
    messages !== undefined,
  );
  const earlier = useEarlierMessages(conversationId, data, scrollRef);

  // Stable identities, so a memoised group does not re-render when its neighbours change.
  const onStop = useCallback(() => void stop(), [stop]);
  const onRerun = useCallback((messageId: string) => void rerun(messageId), [rerun]);
  const rerunFrom = useMemo(() => currentExchangeStart(messages ?? []), [messages]);

  if (isLoading) {
    return (
      <StreamFrame>
        <StreamSkeleton />
      </StreamFrame>
    );
  }

  if (error && !messages) {
    return (
      <StreamFrame>
        <Notice tone="error" actions={<Button onClick={() => void mutate()}>Try again</Button>}>
          This conversation could not be loaded.
        </Notice>
      </StreamFrame>
    );
  }

  if (items.length === 0 && joining.length === 0) {
    return <EmptyState>{emptyState}</EmptyState>;
  }

  return (
    <div className="tw:relative tw:min-h-0 tw:flex-1">
      <div ref={scrollRef} className="tw:h-full tw:overflow-y-auto tw:px-5 tw:py-6">
        <div ref={contentRef} className="tw:mx-auto tw:flex tw:w-full tw:max-w-[720px] tw:flex-col tw:gap-4">
          {data?.hasEarlier && <EarlierRow {...earlier} />}

          {items.map((item) => {
            switch (item.kind) {
              case "day":
                return <DayDivider key={item.key} at={item.at} />;
              case "system":
                return <SystemRow key={item.key} message={item.message} />;
              case "group": {
                const authorId = item.messages[0]!.authorProjectId;
                return (
                  <MessageGroup
                    key={item.key}
                    messages={item.messages}
                    project={authorId ? (projectOf(authorId) ?? null) : null}
                    onStop={onStop}
                    onRerun={onRerun}
                    rerunFrom={rerunFrom}
                  />
                );
              }
            }
          })}

          {joining.map((project) => (
            <JoiningRow key={project.id} project={project} conversationId={conversationId} />
          ))}
        </div>
      </div>

      {!isPinned && (
        <Button
          onClick={jumpToLatest}
          className="tw:absolute tw:bottom-3 tw:left-1/2 tw:-translate-x-1/2 tw:animate-pop-in tw:rounded-full tw:shadow-menu"
        >
          <ArrowDownIcon size={12} />
          Jump to latest
        </Button>
      )}

      <LatestReplyAnnouncer messages={messages ?? []} projectOf={projectOf} />
    </div>
  );
}

/**
 * The id of your latest message, from which on a message can be answered
 * again: that message, and the replies to it. Anything earlier is settled
 * history, and answering it again would really answer what came after it.
 * Null while a reply is being written, when nothing should be set off twice.
 */
function currentExchangeStart(messages: readonly Message[]): string | null {
  if (messages.some((message) => message.status === "streaming")) return null;
  return messages.findLast((message) => message.authorKind === "user")?.id ?? null;
}

/** Sits where the page before will arrive: a quiet mark while it loads, and a way to ask again when it did not. */
function EarlierRow({ isLoading, error, load }: ReturnType<typeof useEarlierMessages>) {
  if (error) {
    return (
      <Notice tone="error" actions={<Button size="sm" onClick={load}>Try again</Button>}>
        Earlier messages could not be loaded.
      </Notice>
    );
  }

  return (
    <div role="status" className="tw:flex tw:h-8 tw:items-center tw:justify-center tw:gap-2 tw:text-label tw:text-dim">
      {isLoading && <Spinner size={12} />}
      {isLoading ? "Loading earlier messages" : "Scroll up for earlier messages"}
    </div>
  );
}

function StreamFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="tw:min-h-0 tw:flex-1 tw:overflow-hidden tw:px-5 tw:py-6">
      <div className="tw:mx-auto tw:w-full tw:max-w-[720px]">{children}</div>
    </div>
  );
}

/**
 * Tells a screen reader about a lead's reply once, when it is complete
 * (R-UI-62). Announcing each streamed piece would read the reply out in shreds.
 */
function LatestReplyAnnouncer({
  messages,
  projectOf,
}: {
  messages: Message[];
  projectOf: MessageStreamProps["projectOf"];
}) {
  const latest = messages.findLast((message) => message.authorKind === "lead" && message.status !== "streaming");
  const name = latest?.authorProjectId ? projectOf(latest.authorProjectId)?.displayName : undefined;

  return (
    <div aria-live="polite" className="tw:sr-only">
      {latest && name && `${name}: ${latest.body}`}
    </div>
  );
}
