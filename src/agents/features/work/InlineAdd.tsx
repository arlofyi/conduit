import type { CreateTaskRequest } from "@rooms/shared";
import { useState } from "react";
import { PlusIcon } from "@agents/components/Icons";
import { QuickTokens } from "./QuickTokens";
import { useQuickLine } from "./useQuickLine";

interface InlineAddProps {
  /** What a task made here already is: the column's state, the group's owner. */
  preset: Partial<CreateTaskRequest>;
  label?: string;
}

/**
 * "Add task" at the foot of a column or a group. It opens into a line that
 * stays open after each task, because tasks are usually written in runs.
 * Escape, or leaving it empty, closes it.
 */
export function InlineAdd({ preset, label = "Add task" }: InlineAddProps) {
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="tw:flex tw:w-full tw:cursor-pointer tw:items-center tw:gap-1.5 tw:rounded-row tw:px-2 tw:py-1.5 tw:text-left tw:text-ui tw:text-dim tw:transition-colors tw:duration-[120ms] tw:hover:bg-hover tw:hover:text-mid"
      >
        <PlusIcon size={11} />
        {label}
      </button>
    );
  }

  return <InlineLine preset={preset} onClose={() => setOpen(false)} />;
}

function InlineLine({ preset, onClose }: { preset: Partial<CreateTaskRequest>; onClose: () => void }) {
  const { line, setLine, parsed, submit } = useQuickLine(preset);

  return (
    <div className="tw:flex tw:animate-rise-in tw:flex-col tw:gap-1.5 tw:rounded-card tw:border tw:border-accent-line tw:bg-sidebar tw:px-2.5 tw:py-2">
      <input
        autoFocus
        value={line}
        onChange={(event) => setLine(event.target.value)}
        onBlur={() => !line.trim() && onClose()}
        onKeyDown={(event) => {
          // Keeps the view's own shortcuts from hearing what is typed here.
          event.stopPropagation();
          if (event.key === "Enter") void submit();
          if (event.key === "Escape") onClose();
        }}
        placeholder="Title, then !high @owner due:fri"
        aria-label="New task"
        className="tw:w-full tw:bg-transparent tw:text-name tw:text-bright tw:outline-none tw:placeholder:text-dim"
      />
      <QuickTokens parsed={parsed} />
    </div>
  );
}
