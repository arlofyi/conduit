import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS, type TaskRef, type TaskPriority, type TaskStatus } from "@rooms/shared";
import { PersonIcon } from "@agents/components/RoomsIcons";
import { Avatar } from "@agents/components/ui";
import { cn } from "@agents/lib/cn";
import type { Person } from "./people";

/**
 * The small marks a task is read by: its state, its priority, who has it.
 * Each carries its word for screen readers, so none rests on shape or color
 * alone (R-UI-63).
 */

/** How much of the ring is filled in each state, and in which color. */
const STATUS_LOOK: Record<TaskStatus, { fill: number; tone: string }> = {
  backlog: { fill: 0, tone: "tw:text-dim" },
  todo: { fill: 0, tone: "tw:text-mid" },
  doing: { fill: 0.5, tone: "tw:text-accent" },
  review: { fill: 0.75, tone: "tw:text-warn" },
  done: { fill: 1, tone: "tw:text-good" },
  cancelled: { fill: 0, tone: "tw:text-dim" },
};

/** The radius of the invisible circle whose thick stroke is the filling, and its length around. */
const FILL_RADIUS = 2.6;
const FILL_LENGTH = 2 * Math.PI * FILL_RADIUS;

/**
 * A ring that fills as work moves along: empty, half, three quarters, whole
 * with a tick. The filling is one stroke whose length changes, so moving a
 * task from one state to the next is drawn as the ring filling up.
 */
export function StatusMark({ status, size = 14, className }: { status: TaskStatus; size?: number; className?: string }) {
  const { fill, tone } = STATUS_LOOK[status];

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      fill="none"
      role="img"
      aria-label={TASK_STATUS_LABELS[status]}
      className={cn("tw:shrink-0 tw:transition-colors tw:duration-200", tone, className)}
    >
      <circle
        cx="7"
        cy="7"
        r="5.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray={status === "backlog" ? "2 2.4" : undefined}
      />
      <circle
        cx="7"
        cy="7"
        r={FILL_RADIUS}
        stroke="currentColor"
        strokeWidth={FILL_RADIUS * 2}
        strokeDasharray={`${fill * FILL_LENGTH} ${FILL_LENGTH}`}
        transform="rotate(-90 7 7)"
        className="tw:transition-[stroke-dasharray] tw:duration-300 tw:ease-settle"
      />
      <path
        d="M4.4 7.2l1.8 1.8 3.4-3.7"
        stroke="var(--panel-bg)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
        strokeDasharray="1"
        strokeDashoffset={status === "done" ? 0 : 1}
        className="tw:transition-[stroke-dashoffset] tw:delay-150 tw:duration-200 tw:ease-out"
      />
      {status === "cancelled" && (
        <path d="M5 5l4 4M9 5l-4 4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      )}
    </svg>
  );
}

const PRIORITY_BARS: Record<TaskPriority, { lit: number; tone: string }> = {
  urgent: { lit: 3, tone: "tw:text-bad" },
  high: { lit: 3, tone: "tw:text-warn" },
  normal: { lit: 2, tone: "tw:text-mid" },
  low: { lit: 1, tone: "tw:text-dim" },
};

/** Three bars, more of them lit the more pressing the task. Urgent is all three, in the color of trouble. */
export function PriorityMark({ priority, size = 13, className }: { priority: TaskPriority; size?: number; className?: string }) {
  const { lit, tone } = PRIORITY_BARS[priority];

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 13 13"
      role="img"
      aria-label={`${TASK_PRIORITY_LABELS[priority]} priority`}
      className={cn("tw:shrink-0", tone, className)}
    >
      {[0, 1, 2].map((bar) => (
        <rect
          key={bar}
          x={1.5 + bar * 3.8}
          y={8 - bar * 3}
          width="2.4"
          height={3.5 + bar * 3}
          rx="1"
          fill="currentColor"
          opacity={bar < lit ? 1 : 0.25}
        />
      ))}
    </svg>
  );
}

/**
 * Who a task is with. Agents are the rounded squares they are everywhere
 * else. You are a circle, so your own work is found by shape before color.
 * Nobody is a dashed outline: a gap waiting to be filled.
 */
export function OwnerMark({ person, size = 16 }: { person: Person | null; size?: number }) {
  if (!person) {
    return (
      <span
        role="img"
        aria-label="Nobody has this"
        style={{ width: size, height: size }}
        className="tw:inline-block tw:shrink-0 tw:rounded-full tw:border tw:border-dashed tw:border-line-strong"
      />
    );
  }

  if (person.kind === "you") {
    return (
      <span
        role="img"
        aria-label="With you"
        style={{ width: size, height: size }}
        className="tw:inline-flex tw:shrink-0 tw:items-center tw:justify-center tw:rounded-full tw:border tw:border-accent-line tw:bg-accent-soft tw:text-accent"
      >
        <PersonIcon size={Math.round(size * 0.62)} />
      </span>
    );
  }

  return (
    <span role="img" aria-label={`With ${person.name}`} className="tw:inline-flex tw:shrink-0">
      <Avatar name={person.name} color={person.color ?? undefined} size={size} />
    </span>
  );
}

/** A project's color as a small square, the shape projects have in the sidebar. */
export function ProjectDot({ color, size = 8 }: { color: string; size?: number }) {
  return <span aria-hidden style={{ width: size, height: size, background: color }} className="tw:shrink-0 tw:rounded-[2px]" />;
}

/** "T-12", in figures that keep their width so a column of keys lines up. */
export function TaskKey({ task, className }: { task: Pick<TaskRef, "number">; className?: string }) {
  return <span className={cn("tw:shrink-0 tw:tabular-nums tw:text-label tw:text-dim", className)}>T-{task.number}</span>;
}
