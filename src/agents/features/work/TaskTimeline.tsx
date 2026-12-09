import { TASK_COMMENT_MAX_LENGTH, taskKey, type TaskEvent } from "@rooms/shared";
import { useState } from "react";
import { ArrowUpIcon } from "@agents/components/Icons";
import { Markdown } from "@agents/components/Markdown";
import { IconButton } from "@agents/components/ui";
import { formatClock, formatDay, formatFull } from "@agents/lib/time";
import { describeEvent, type HistoryNames } from "./history";
import { OwnerMark } from "./marks";
import { useWork } from "./useWork";

/**
 * Everything that happened to a task, oldest first: who made it, each change
 * in a line, and what was said along the way. Changes and comments share one
 * line of time, because the comment usually explains the change beside it.
 */
export function TaskTimeline({ events }: { events: TaskEvent[] }) {
  const { people, taskOf } = useWork();

  const names: HistoryNames = {
    actor: (id) => people.personOf(id).name,
    project: (id) => people.projectOf(id)?.displayName ?? "a project that was removed",
    task: (id) => {
      const task = taskOf(id);
      return task ? taskKey(task) : "a deleted task";
    },
  };

  return (
    <section aria-label="Activity">
      <h3 className="tw:mb-2 tw:text-ui tw:font-medium tw:text-bright">Activity</h3>

      <ol className="tw:relative tw:flex tw:flex-col tw:gap-2.5">
        {/* The thread the entries hang on. */}
        <span aria-hidden className="tw:absolute tw:bottom-2 tw:left-[7px] tw:top-2 tw:w-px tw:bg-line" />

        {events.map((event) => {
          const actor = people.personOf(event.actor);
          const when = `${formatDay(event.at)}, ${formatClock(event.at)}`;

          return (
            <li key={event.id} className="tw:relative tw:flex tw:animate-rise-in tw:gap-2.5">
              <span className="tw:relative tw:mt-px tw:flex tw:bg-panel tw:py-0.5">
                <OwnerMark person={actor} size={15} />
              </span>

              <div className="tw:min-w-0 tw:flex-1">
                <p className="tw:text-ui tw:leading-[19px] tw:text-mid">
                  <span className="tw:font-medium tw:text-bright">{actor.name}</span>{" "}
                  {event.kind === "comment" ? "" : describeEvent(event, names)}
                  <time dateTime={event.at} title={formatFull(event.at)} className="tw:pl-2 tw:text-label tw:text-dim">
                    {when}
                  </time>
                </p>
                {event.kind === "comment" && event.body && (
                  <div className="tw:mt-1 tw:select-text tw:rounded-card tw:border tw:border-line tw:bg-sidebar tw:px-2.5 tw:py-2">
                    <Markdown text={event.body} />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Where you add to a task's history. Kept apart from the timeline so it can stay in reach while the history scrolls. */
export function CommentBox({ taskId }: { taskId: string }) {
  const { act } = useWork();
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);

  async function send() {
    const text = body.trim();
    if (!text || sending) return;

    setSending(true);
    setBody("");
    await act.comment(taskId, text);
    setSending(false);
  }

  return (
    <div className="tw:flex tw:items-end tw:gap-1.5 tw:rounded-panel tw:border tw:border-line tw:bg-sidebar tw:py-1 tw:pl-2.5 tw:pr-1 tw:transition-colors tw:duration-[120ms] tw:focus-within:border-accent-line">
      <textarea
        value={body}
        rows={Math.min(6, body.split("\n").length)}
        maxLength={TASK_COMMENT_MAX_LENGTH}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void send();
          }
        }}
        placeholder="Leave a note for whoever has this"
        aria-label="Comment"
        className="tw:min-w-0 tw:flex-1 tw:resize-none tw:bg-transparent tw:py-1 tw:text-ui tw:leading-[18px] tw:text-bright tw:outline-none tw:placeholder:text-dim"
      />
      <IconButton
        label="Post the comment"
        disabled={!body.trim() || sending}
        onClick={() => void send()}
        className="tw:rounded-full tw:bg-accent tw:text-panel tw:not-data-disabled:data-hover:bg-accent-hover tw:not-data-disabled:data-hover:text-panel"
      >
        <ArrowUpIcon size={12} />
      </IconButton>
    </div>
  );
}
