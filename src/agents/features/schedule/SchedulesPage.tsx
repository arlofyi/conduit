import { SCHEDULES_PER_AGENT, describeCadence, type Project, type Schedule, type ScheduleDraft } from "@rooms/shared";
import { useState, type FormEvent } from "react";
import { usePauseSchedule, useRemoveSchedule, useRunSchedule, useSaveSchedule } from '@agents/api/mutations';
import { useSchedules } from '@agents/api/queries';
import { ClockIcon, PlusIcon } from '@agents/components/Icons';
import { Button, Notice, Skeleton, Switch } from '@agents/components/ui';
import { cn } from '@agents/lib/cn';
import { ScheduleFields } from "./ScheduleFields";
import { ago } from "@agents/features/docs/docWords";
import { BLANK_SCHEDULE, STARTERS, isComplete, isRunning, lastRunWords, until } from "./scheduleWords";

/** What is being written: a new schedule from a starting point, or a change to one there is. */
type Writing = { schedule: Schedule | null; start: ScheduleDraft };

/**
 * An agent's schedules: the work it does on its own, on a clock. Here you
 * see when each last ran and when it runs next, pause one, run one now, and
 * write a new one. A run's report is the agent's next message in its room.
 * A page of the agent's pane (features/agent/AgentPane.tsx).
 */
export function SchedulesPage({ agent }: { agent: Project }) {
  const { data, error, isLoading, mutate } = useSchedules(agent.id);
  const [writing, setWriting] = useState<Writing | null>(null);

  const schedules = data?.schedules ?? [];
  const full = schedules.length >= SCHEDULES_PER_AGENT;

  if (writing) return <ScheduleEditor agent={agent} writing={writing} onDone={() => setWriting(null)} />;

  return (
    <>
      <header className="tw:flex tw:items-center tw:gap-3 tw:pb-3">
        <p className="tw:min-w-0 tw:flex-1 tw:text-note tw:leading-normal tw:text-mid">
          What {agent.displayName} does on its own, on a clock. Each run is reported in its room.
        </p>
        {schedules.length > 0 && (
          <Button variant="primary" disabled={full} title={full ? `An agent has at most ${SCHEDULES_PER_AGENT}.` : undefined} onClick={() => setWriting({ schedule: null, start: BLANK_SCHEDULE })}>
            <PlusIcon size={11} /> New
          </Button>
        )}
      </header>

      <div>
        {isLoading && (
          <div className="tw:flex tw:flex-col tw:gap-2">
            <Skeleton className="tw:h-[58px]" />
            <Skeleton className="tw:h-[58px]" />
          </div>
        )}

        {error && !data && (
          <Notice tone="error" actions={<Button onClick={() => void mutate()}>Try again</Button>}>
            The schedules could not be loaded.
          </Notice>
        )}

        {data && schedules.length === 0 && <Starters agent={agent} onPick={(start) => setWriting({ schedule: null, start })} />}

        {schedules.length > 0 && (
          <ul className="tw:flex tw:flex-col tw:gap-2">
            {schedules.map((schedule) => (
              <ScheduleRow key={schedule.id} schedule={schedule} onEdit={() => setWriting({ schedule, start: schedule })} />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

/** With no schedule yet: what one is, and a few to start from. */
function Starters({ agent, onPick }: { agent: Project; onPick: (start: ScheduleDraft) => void }) {
  return (
    <div className="tw:flex tw:flex-col tw:gap-3">
      <p className="tw:text-ui tw:leading-relaxed tw:text-mid">
        {agent.displayName} only works when you message it. Give it a schedule and it does a piece of work by itself,
        every morning or every few hours, and tells you what it found.
      </p>

      <ul className="tw:flex tw:flex-col tw:gap-2">
        {STARTERS.map((starter) => (
          <li key={starter.title}>
            <button
              type="button"
              onClick={() => onPick(starter)}
              className="tw:group tw:flex tw:w-full tw:cursor-pointer tw:flex-col tw:gap-1 tw:rounded-card tw:border tw:border-line tw:px-3.5 tw:py-3 tw:text-left tw:transition-[border-color,background-color,scale] tw:duration-[120ms] tw:hover:border-accent-line tw:hover:bg-hover tw:active:scale-[0.99]"
            >
              <span className="tw:flex tw:items-baseline tw:gap-2">
                <span className="tw:text-ui tw:font-medium tw:text-bright">{starter.title}</span>
                <span className="tw:text-label tw:text-dim">{describeCadence(starter.cadence)}</span>
              </span>
              <span className="tw:line-clamp-2 tw:text-note tw:leading-normal tw:text-mid">{starter.prompt}</span>
            </button>
          </li>
        ))}
      </ul>

      <Button className="tw:self-start" onClick={() => onPick(BLANK_SCHEDULE)}>
        <PlusIcon size={11} /> Write my own
      </Button>
    </div>
  );
}

function ScheduleRow({ schedule, onEdit }: { schedule: Schedule; onEdit: () => void }) {
  const pause = usePauseSchedule(schedule.id);
  const run = useRunSchedule(schedule.id);

  const running = isRunning(schedule);
  const lastRun = lastRunWords(schedule, schedule.lastRunAt ? ago(schedule.lastRunAt) : "");
  const problem = pause.error ?? run.error;

  return (
    <li className={cn("tw:rounded-card tw:border tw:border-line tw:transition-opacity tw:duration-150", !schedule.enabled && "tw:opacity-70")}>
      <div className="tw:flex tw:items-center tw:gap-3 tw:px-3.5 tw:py-3">
        <button type="button" onClick={onEdit} title="Edit this schedule" className="tw:group tw:flex tw:min-w-0 tw:flex-1 tw:cursor-pointer tw:flex-col tw:gap-1 tw:text-left">
          <span className="tw:truncate tw:text-ui tw:font-medium tw:text-bright tw:group-hover:text-accent">{schedule.title}</span>
          <span className="tw:flex tw:flex-wrap tw:items-center tw:gap-x-2 tw:text-label tw:text-mid">
            <span className="tw:inline-flex tw:items-center tw:gap-1">
              <ClockIcon size={11} /> {describeCadence(schedule.cadence)}
            </span>
            <span className="tw:text-dim">{schedule.nextRunAt ? `Next ${until(schedule.nextRunAt)}` : "Paused"}</span>
            {lastRun && (
              <span className={cn(running ? "tw:text-accent" : schedule.lastOutcome === "failed" ? "tw:text-bad" : "tw:text-dim")}>{lastRun}</span>
            )}
          </span>
        </button>

        <Button disabled={running} loading={run.isMutating} onClick={() => void run.trigger().catch(() => undefined)}>
          Run now
        </Button>
        <Switch
          label={`${schedule.title} is ${schedule.enabled ? "on" : "paused"}`}
          checked={schedule.enabled}
          disabled={pause.isMutating}
          onChange={(enabled) => void pause.trigger(enabled).catch(() => undefined)}
        />
      </div>

      {problem && (
        <p role="alert" className="tw:select-text tw:border-t tw:border-line tw:px-3.5 tw:py-2 tw:text-note tw:text-bad">
          {problem.message}
        </p>
      )}
    </li>
  );
}

function ScheduleEditor({ agent, writing, onDone }: { agent: Project; writing: Writing; onDone: () => void }) {
  const { schedule } = writing;
  const [draft, setDraft] = useState<ScheduleDraft>(() => ({ title: writing.start.title, prompt: writing.start.prompt, cadence: writing.start.cadence }));
  const save = useSaveSchedule(agent.id, schedule?.id ?? null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!isComplete(draft) || save.isMutating) return;

    try {
      await save.trigger({ ...draft, title: draft.title.trim(), prompt: draft.prompt.trim() });
      onDone();
    } catch {
      // The reason is on screen above the buttons, and what you wrote is still in the form.
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="tw:flex tw:flex-col">
      <h3 className="tw:pb-3 tw:text-title tw:font-semibold tw:text-bright">{schedule ? "Edit schedule" : `New schedule for ${agent.displayName}`}</h3>

      <div className="tw:flex tw:flex-col tw:gap-4">
        <ScheduleFields value={draft} onChange={setDraft} autoFocus={!schedule} />
        {save.error && <Notice tone="error">{save.error.message}</Notice>}
      </div>

      <footer className="tw:flex tw:items-center tw:justify-end tw:gap-2 tw:pt-4">
        {schedule && <RemoveSchedule schedule={schedule} onRemoved={onDone} />}
        <Button size="md" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="md" variant="primary" type="submit" disabled={!isComplete(draft)} loading={save.isMutating}>
          {schedule ? "Save" : "Add schedule"}
        </Button>
      </footer>
    </form>
  );
}

/** Removing takes two clicks. What the agent already reported stays in its room. */
function RemoveSchedule({ schedule, onRemoved }: { schedule: Schedule; onRemoved: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const remove = useRemoveSchedule(schedule.id);

  // Named so it cannot be mistaken for window.confirm (src/confirm.seam.test.ts).
  async function carryOut() {
    try {
      await remove.trigger();
      onRemoved();
    } catch {
      // Said in the button's title, and the schedule is still there to try again.
    }
  }

  return (
    <div className="tw:mr-auto tw:flex tw:items-center tw:gap-2">
      {confirming ? (
        <>
          <Button size="md" variant="danger" loading={remove.isMutating} title={remove.error?.message} onClick={() => void carryOut()}>
            {remove.error ? "Try again" : "Remove it"}
          </Button>
          <Button size="md" variant="ghost" onClick={() => setConfirming(false)}>
            Keep
          </Button>
        </>
      ) : (
        <Button size="md" variant="ghost" className="tw:text-bad" onClick={() => setConfirming(true)}>
          Remove
        </Button>
      )}
    </div>
  );
}
