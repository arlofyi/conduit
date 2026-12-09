import { TASK_BODY_MAX_LENGTH, TASK_TITLE_MAX_LENGTH, taskKey, type TaskRef } from "@rooms/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTask } from "@agents/api/queries";
import { ChevronRightIcon, CloseIcon } from "@agents/components/Icons";
import { Markdown } from "@agents/components/Markdown";
import { CheckIcon, TrashIcon } from "@agents/components/RoomsIcons";
import { Button, IconButton, ModalShell, Notice, Skeleton } from "@agents/components/ui";
import { formatDay } from "@agents/lib/time";
import { Subtasks } from "./Subtasks";
import { TaskActions } from "./TaskActions";
import { taskElementId } from "./TaskCard";
import { TaskKey } from "./marks";
import { TaskProperties } from "./TaskProperties";
import { CommentBox, TaskTimeline } from "./TaskTimeline";
import { useWork } from "./useWork";
import { stepThrough, TASK_DIALOG } from "./useWorkKeys";

/** How long the dialog takes to leave. The card it came from is given the keyboard back once it has. */
const LEAVE_MS = 120;

/**
 * One task, opened in front of the rest. The board stays where it was behind
 * it, dimmed. The task is a page: what it is and what was said about it on the
 * left, what it is set to on the right.
 *
 * `order` is every task on screen, in the order J and K step through them.
 */
export function TaskModal({ order }: { order: string[] }) {
  const { openId, taskOf, openTask, focus } = useWork();
  const opened = openId ? taskOf(openId) : undefined;

  // The task that was last open is kept, so the dialog still has something to show while it leaves.
  const [shown, setShown] = useState(opened);
  if (opened && opened !== shown) setShown(opened);

  const panelRef = useGrowFrom(Boolean(opened), openId);
  useFocusBack(opened?.id);

  const step = (by: number) => {
    const next = shown && stepThrough(order, shown.id, by);
    if (next) (focus(next), openTask(next, { step: true }));
  };

  return (
    <ModalShell
      open={Boolean(opened)}
      onClose={() => openTask(null)}
      size="task"
      label={shown ? `${taskKey(shown)} ${shown.title}` : undefined}
      panelRef={panelRef}
      // A fixed height, so stepping from a short task to a long one does not make the dialog jump.
      className="tw:h-[min(740px,calc(100vh-48px))] tw:overflow-hidden"
    >
      {shown && (
        <div {...{ [TASK_DIALOG]: "" }} className="tw:@container tw:flex tw:min-h-0 tw:flex-1 tw:flex-col">
          <TaskHeader task={shown} at={order.indexOf(shown.id)} of={order.length} onStep={step} />
          {/* Keyed by the task, so stepping to another starts its fields afresh. */}
          <TaskPage key={shown.id} task={shown} />
        </div>
      )}
    </ModalShell>
  );
}

/**
 * Makes the dialog grow out of the card that was clicked, by scaling from
 * that card's centre instead of its own. With no card on screen (the task was
 * open when the app started) it grows from its middle.
 */
function useGrowFrom(open: boolean, taskId: string | null) {
  const panelRef = useRef<HTMLDivElement>(null);
  const firstId = useRef(taskId);
  if (!open) firstId.current = null;
  else firstId.current ??= taskId;

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const card = firstId.current && document.getElementById(taskElementId(firstId.current));
    if (!open || !panel) return;
    if (!card) return void (panel.style.transformOrigin = "");

    // The dialog sits in the middle of the window. Its own box cannot be measured mid-scale, but its laid-out size can.
    const left = (window.innerWidth - panel.offsetWidth) / 2;
    const top = (window.innerHeight - panel.offsetHeight) / 2;
    const from = card.getBoundingClientRect();
    panel.style.transformOrigin = `${from.left + from.width / 2 - left}px ${from.top + from.height / 2 - top}px`;
  }, [open, panelRef]);

  return panelRef;
}

/** When the dialog closes, the keyboard goes to the card of the task it was on, which J and K may have changed. */
function useFocusBack(openId: string | undefined) {
  const last = useRef(openId);

  useEffect(() => {
    if (openId) return void (last.current = openId);

    const card = last.current && taskElementId(last.current);
    const timer = setTimeout(() => card && document.getElementById(card)?.focus({ preventScroll: true }), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [openId]);
}

interface TaskHeaderProps {
  task: TaskRef;
  /** Where the task is among the ones on screen, from 0. -1 when a filter has hidden it. */
  at: number;
  of: number;
  onStep: (by: number) => void;
}

function TaskHeader({ task, at, of, onStep }: TaskHeaderProps) {
  const { openTask, taskOf, act } = useWork();
  const parent = task.parentId ? taskOf(task.parentId) : undefined;

  return (
    <header className="tw:flex tw:h-12 tw:shrink-0 tw:items-center tw:gap-1.5 tw:border-b tw:border-line/70 tw:pl-6 tw:pr-3">
      {parent && (
        <>
          <button
            type="button"
            onClick={() => openTask(parent.id)}
            className="tw:flex tw:min-w-0 tw:cursor-pointer tw:items-center tw:gap-1.5 tw:rounded-row tw:px-1 tw:py-0.5 tw:text-label tw:text-mid tw:hover:bg-selection tw:hover:text-bright"
          >
            <TaskKey task={parent} className="tw:text-inherit" />
            <span className="tw:truncate">{parent.title}</span>
          </button>
          <ChevronRightIcon size={10} className="tw:text-dim" />
        </>
      )}
      <CopyKey task={task} />

      <span className="tw:ml-auto tw:flex tw:items-center tw:gap-0.5">
        {at !== -1 && (
          <>
            <span className="tw:pr-1.5 tw:text-label tw:tabular-nums tw:text-dim">
              {at + 1} of {of}
            </span>
            <IconButton label="Previous task (K)" disabled={at === 0} onClick={() => onStep(-1)}>
              <ChevronRightIcon size={12} className="tw:-rotate-90" />
            </IconButton>
            <IconButton label="Next task (J)" disabled={at === of - 1} onClick={() => onStep(1)}>
              <ChevronRightIcon size={12} className="tw:rotate-90" />
            </IconButton>
            <span aria-hidden className="tw:mx-1.5 tw:h-4 tw:w-px tw:bg-line" />
          </>
        )}
        <DeleteButton onDelete={() => (openTask(parent?.id ?? null), void act.remove(task.id))} />
        <IconButton label="Close" onClick={() => openTask(null)}>
          <CloseIcon size={13} />
        </IconButton>
      </span>
    </header>
  );
}

/** The task's key, which is also how you refer to it: paste T-12 into a chat and it links back here. */
function CopyKey({ task }: { task: TaskRef }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_400);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      title="Copy the key. Pasted into a chat, it links back to this task."
      onClick={() => void navigator.clipboard.writeText(taskKey(task)).then(() => setCopied(true))}
      className="tw:flex tw:cursor-pointer tw:items-center tw:gap-1.5 tw:rounded-row tw:px-1 tw:py-0.5 tw:text-label tw:text-mid tw:transition-colors tw:duration-100 tw:hover:bg-selection tw:hover:text-bright"
    >
      <TaskKey task={task} className="tw:text-inherit" />
      {copied && (
        <span className="tw:flex tw:animate-rise-in tw:items-center tw:gap-1 tw:text-good">
          <CheckIcon size={10} /> Copied
        </span>
      )}
    </button>
  );
}

/** Deleting cannot be undone, so the first press only asks. The question goes away if it is not answered. */
function DeleteButton({ onDelete }: { onDelete: () => void }) {
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(false), 4_000);
    return () => clearTimeout(timer);
  }, [asking]);

  if (asking) {
    return (
      <Button variant="danger" onClick={onDelete} className="tw:animate-rise-in">
        Delete for good
      </Button>
    );
  }

  return (
    <IconButton label="Delete this task" onClick={() => setAsking(true)}>
      <TrashIcon size={12} />
    </IconButton>
  );
}

/** The side column's width, shared by the page and the comment box under it so the two line up. */
const WITH_SIDE = "tw:@3xl:grid-cols-[minmax(0,1fr)_264px]";

/**
 * The task itself. Wide, it is two columns that scroll together, with the
 * settings staying in view. Narrow, the settings fold in under the title.
 * The comment box stays at the foot either way.
 */
function TaskPage({ task }: { task: TaskRef }) {
  const { people } = useWork();
  const detail = useTask(task.id);

  return (
    <>
      <div className="tw:min-h-0 tw:flex-1 tw:overflow-y-auto tw:overscroll-contain">
        <div className={`tw:grid tw:gap-x-8 tw:px-7 tw:pb-7 tw:pt-5 ${WITH_SIDE}`}>
          {/* Keyed by the title too, so a rename made elsewhere replaces what the field holds. */}
          <TitleField key={task.title} task={task} />

          <aside className="tw:my-4 tw:flex tw:flex-col tw:gap-5 tw:border-y tw:border-line/70 tw:py-4 tw:@3xl:sticky tw:@3xl:top-5 tw:@3xl:col-start-2 tw:@3xl:row-span-2 tw:@3xl:row-start-1 tw:@3xl:my-0 tw:@3xl:self-start tw:@3xl:border-y-0 tw:@3xl:border-l tw:@3xl:py-0 tw:@3xl:pl-6">
            <TaskProperties task={task} />
            <TaskActions task={task} />
            <p className="tw:text-label tw:leading-relaxed tw:text-dim">
              Made by {people.personOf(task.createdBy).name} · {formatDay(task.createdAt)}
              <br />
              Last changed · {formatDay(task.updatedAt)}
            </p>
          </aside>

          <div className="tw:flex tw:min-w-0 tw:flex-col tw:gap-7 tw:@3xl:col-start-1 tw:@3xl:pt-3">
            {detail.data ? (
              <BodyField taskId={task.id} saved={detail.data.task.body} />
            ) : (
              !detail.error && <Skeleton className="tw:h-16" />
            )}
            {!task.parentId && <Subtasks task={task} subtasks={detail.data?.subtasks ?? []} />}

            {detail.error && !detail.data ? (
              <Notice
                tone="error"
                actions={
                  <Button size="sm" onClick={() => void detail.mutate()}>
                    Try again
                  </Button>
                }
              >
                This task's history could not be loaded.
              </Notice>
            ) : detail.data ? (
              <TaskTimeline events={detail.data.events} />
            ) : (
              <div className="tw:flex tw:flex-col tw:gap-2.5" aria-hidden>
                <Skeleton className="tw:h-2.5 tw:w-20" />
                <Skeleton className="tw:h-2.5 tw:w-3/4" />
                <Skeleton className="tw:h-2.5 tw:w-1/2" />
              </div>
            )}
          </div>
        </div>
      </div>

      <footer className={`tw:grid tw:shrink-0 tw:gap-x-8 tw:border-t tw:border-line/70 tw:px-7 tw:py-3 ${WITH_SIDE}`}>
        <CommentBox taskId={task.id} />
      </footer>
    </>
  );
}

/** Grows a textarea to fit what is in it, so a title or a note never scrolls inside its own box. */
function useAutoHeight(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = "0";
    element.style.height = `${element.scrollHeight}px`;
  }, [value]);

  return ref;
}

function TitleField({ task }: { task: TaskRef }) {
  const { act } = useWork();
  const [title, setTitle] = useState(task.title);
  const ref = useAutoHeight(title);

  function save() {
    const next = title.trim();
    if (!next) return setTitle(task.title);
    if (next !== task.title) void act.update(task.id, { title: next });
  }

  return (
    <textarea
      ref={ref}
      value={title}
      rows={1}
      maxLength={TASK_TITLE_MAX_LENGTH}
      aria-label="Title"
      onChange={(event) => setTitle(event.target.value.replace(/\n/g, " "))}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === "Escape") {
          // Escape here leaves the field. The dialog stays, and a second Escape closes it.
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.blur();
        }
      }}
      className="tw:-mx-2 tw:resize-none tw:overflow-hidden tw:rounded-control tw:bg-transparent tw:px-2 tw:py-1 tw:text-display tw:font-semibold tw:leading-[1.25] tw:tracking-[-0.01em] tw:text-bright tw:outline-none tw:transition-colors tw:duration-100 tw:hover:bg-hover tw:focus:bg-sidebar"
    />
  );
}

/** The description: read as prose, and written as plain Markdown when you click into it. */
function BodyField({ taskId, saved }: { taskId: string; saved: string }) {
  const { act } = useWork();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(saved);
  const ref = useAutoHeight(editing ? body : "");

  function save() {
    setEditing(false);
    if (body.trim() !== saved.trim()) void act.update(taskId, { body: body.trim() });
  }

  if (editing) {
    return (
      <textarea
        ref={ref}
        autoFocus
        value={body}
        maxLength={TASK_BODY_MAX_LENGTH}
        aria-label="Description"
        placeholder="What does done look like? Markdown works."
        onChange={(event) => setBody(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          const done = event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey));
          if (!done) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.blur();
        }}
        className="tw:-mx-2 tw:min-h-[96px] tw:resize-none tw:rounded-control tw:border tw:border-accent-line tw:bg-sidebar tw:px-2.5 tw:py-2 tw:text-body tw:leading-[1.6] tw:text-bright tw:outline-none tw:placeholder:text-dim"
      />
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="Edit the description"
      onClick={(event) => {
        // A link in the description is for following, not for editing.
        if (!(event.target instanceof HTMLAnchorElement)) (setBody(saved), setEditing(true));
      }}
      onKeyDown={(event) => event.key === "Enter" && (event.preventDefault(), setBody(saved), setEditing(true))}
      className="tw:-mx-2 tw:cursor-text tw:rounded-control tw:px-2 tw:py-1 tw:transition-colors tw:duration-100 tw:hover:bg-hover"
    >
      {saved ? (
        <Markdown text={saved} className="tw:select-text" />
      ) : (
        <p className="tw:text-body tw:text-dim">Add a description: what done looks like, and what the owner needs to know.</p>
      )}
    </div>
  );
}
