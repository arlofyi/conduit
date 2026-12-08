import { describeStep, REPLY_LOOKUPS, summariseSteps, type Message, type ReplyStep } from "@rooms/shared";
import { useState } from "react";
import { useLiveText } from '@agents/api/liveText';
import { ChevronRightIcon } from '@agents/components/Icons';
import { CheckIcon } from '@agents/components/RoomsIcons';
import { StopIcon } from '@agents/components/RoomsIcons';
import { Button, Spinner } from '@agents/components/ui';
import { cn } from '@agents/lib/cn';

interface ReplyTrailProps {
  message: Message;
  /** What to say of a finished reply that looked nothing up: "Answered from its brief". */
  unaidedLabel: string;
  onStop: () => void;
}

/**
 * How a lead's reply came about.
 *
 * Before it has written anything, its steps stack up as they happen: what it
 * has read, and what it is reading now. Once it starts writing they fold into
 * one line, which stays on the finished reply and opens again on a click. A
 * reply that looked nothing up says so, since that is worth knowing too.
 */
export function ReplyTrail({ message, unaidedLabel, onStop }: ReplyTrailProps) {
  const text = useLiveText(message.id, message.body);
  const steps = message.steps;

  // Your own messages, system rows, and replies from before steps were kept.
  if (message.authorKind !== "lead" || (steps === null && message.status !== "streaming")) return null;

  const taken = steps ?? [];
  if (message.status === "streaming" && text.length === 0) return <LiveSteps steps={taken} onStop={onStop} />;

  return <FoldedSteps steps={taken} message={message} unaidedLabel={unaidedLabel} />;
}

/** The steps so far, with the latest one marked as going on. "Thinking" stands in until there is a first. */
function LiveSteps({ steps, onStop }: { steps: readonly ReplyStep[]; onStop: () => void }) {
  const finished = steps.slice(0, -1);
  const current = steps.at(-1);

  return (
    <ol role="status" className="tw:mt-0.5 tw:flex tw:flex-col tw:gap-0.5 tw:text-ui">
      {finished.map((step, index) => (
        <StepLine key={index} step={step} />
      ))}
      <li className="tw:flex tw:min-w-0 tw:animate-rise-in tw:items-center tw:gap-2 tw:text-mid">
        <span className="tw:flex tw:w-3 tw:shrink-0 tw:justify-center">
          <Spinner size={11} />
        </span>
        <span className="tw:truncate">{current ? describeStep(current, "doing") : "Thinking"}</span>
        <StopButton onStop={onStop} />
      </li>
    </ol>
  );
}

function StepLine({ step }: { step: ReplyStep }) {
  return (
    <li className="tw:flex tw:min-w-0 tw:animate-rise-in tw:items-center tw:gap-2 tw:text-mid">
      <span className="tw:flex tw:w-3 tw:shrink-0 tw:justify-center tw:text-good">
        <CheckIcon size={10} className="tw:animate-pop-in" />
      </span>
      <span className="tw:truncate">{describeStep(step, "done")}</span>
    </li>
  );
}

/** Ends the reply where it is. What has been written so far is kept. */
export function StopButton({ onStop }: { onStop: () => void }) {
  return (
    <Button variant="ghost" onClick={onStop} className="tw:h-[20px] tw:shrink-0 tw:gap-1 tw:px-1.5 tw:text-label tw:text-dim tw:hover:text-bright">
      <StopIcon size={9} />
      Stop
    </Button>
  );
}

interface FoldedStepsProps extends Omit<ReplyTrailProps, "onStop"> {
  steps: readonly ReplyStep[];
}

function FoldedSteps({ steps, message, unaidedLabel }: FoldedStepsProps) {
  const [open, setOpen] = useState(false);
  const summary = summariseSteps(steps);
  const took = message.status === "streaming" || message.tookMs === null ? null : formatTook(message.tookMs);

  // Nothing was looked up. Say so once the reply is in, and say nothing while it is still being written.
  if (!summary) {
    if (message.status !== "complete") return null;
    return <p className="tw:mb-1 tw:text-label tw:text-dim">{[unaidedLabel, took].filter(Boolean).join(" · ")}</p>;
  }

  const spent = steps.length >= REPLY_LOOKUPS;

  return (
    <div className="tw:mb-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="tw:inline-flex tw:max-w-full tw:cursor-pointer tw:items-center tw:gap-1 tw:rounded-row tw:border tw:border-line tw:py-px tw:pl-1 tw:pr-2 tw:text-label tw:text-mid tw:transition-[color,border-color,scale] tw:duration-[120ms] tw:hover:border-accent-line tw:hover:text-bright tw:active:scale-[0.97]"
      >
        <ChevronRightIcon size={11} className={cn("tw:shrink-0 tw:transition-transform tw:duration-150 tw:ease-settle", open && "tw:rotate-90")} />
        <span className="tw:truncate">{summary}</span>
        {spent && <span className="tw:shrink-0 tw:text-warn">· used all {REPLY_LOOKUPS} lookups</span>}
        {took && <span className="tw:shrink-0 tw:text-dim">· {took}</span>}
      </button>

      {open && (
        <ol className="tw:mt-1 tw:flex tw:flex-col tw:gap-0.5 tw:text-ui">
          {steps.map((step, index) => (
            <StepLine key={index} step={step} />
          ))}
        </ol>
      )}
    </div>
  );
}

/** "14s" under a minute, "1m 20s" over. */
function formatTook(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
