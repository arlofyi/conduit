import { isClosed, TASK_LABEL_MAX_LENGTH, TASK_LABELS_MAX, type TaskRef } from "@rooms/shared";
import type { ReactNode } from "react";
import { DayPicker, Picker, type DayChoice } from "@agents/components/ui";
import { cn } from "@agents/lib/cn";
import { groupKeyOf, labelsInUse, type GroupBy } from "./arrange";
import { addDays, fromDay, nextWeekday, toDay } from "./days";
import { FIELD_LABELS, FieldPicker, fieldValue } from "./fields";
import { StatusMark } from "./marks";
import { DueMark } from "./TaskSignals";
import { useWork } from "./useWork";

/** What every value in the grid looks like while closed: quiet until pointed at. */
const VALUE =
  "tw:flex tw:min-h-[26px] tw:w-full tw:min-w-0 tw:items-center tw:gap-2 tw:rounded-control tw:px-1.5 tw:text-left tw:text-ui tw:text-bright tw:transition-colors tw:duration-100 tw:hover:bg-selection tw:data-open:bg-selection";

const EMPTY = "tw:text-dim";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="tw:flex tw:h-[26px] tw:items-center tw:text-ui tw:text-dim">{label}</dt>
      <dd className="tw:min-w-0">{children}</dd>
    </>
  );
}

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });

function dueChoices(): DayChoice[] {
  const today = toDay(new Date());
  const withHint = (label: string, day: string): DayChoice => ({ label, day, hint: weekday.format(fromDay(day)) });

  return [
    withHint("Today", today),
    withHint("Tomorrow", addDays(today, 1)),
    withHint("End of the week", nextWeekday(addDays(today, -1), 5)),
    withHint("Next week", nextWeekday(today, 1)),
  ];
}

/** A task's properties, each one changed where it is read. */
export function TaskProperties({ task }: { task: TaskRef }) {
  const { tasks, people, taskOf, act } = useWork();
  const fields: GroupBy[] = ["status", "priority", "owner", "project"];

  const toggle = (list: string[], value: string) =>
    list.includes(value) ? list.filter((other) => other !== value) : [...list, value];

  // A task cannot wait on itself, on its own subtasks, or on work that is already over.
  const blockers = tasks.filter(
    (other) => other.id !== task.id && other.parentId !== task.id && (!isClosed(other.status) || task.blockedBy.includes(other.id)),
  );

  return (
    <dl className="tw:grid tw:grid-cols-[84px_1fr] tw:gap-x-2 tw:gap-y-0.5">
      {fields.map((field) => {
        const key = groupKeyOf(task, field);
        const { label, mark } = fieldValue(field, key, people);
        return (
          <Row key={field} label={FIELD_LABELS[field]}>
            <FieldPicker task={task} field={field} className={VALUE}>
              {mark}
              <span className={cn("tw:truncate", key === "none" && EMPTY)}>{label}</span>
            </FieldPicker>
          </Row>
        );
      })}

      <Row label="Due">
        <DayPicker
          label="Due date"
          value={task.dueOn}
          choices={dueChoices()}
          onChange={(dueOn) => void act.update(task.id, { dueOn })}
          className={VALUE}
        >
          {task.dueOn ? <DueMark task={task} /> : <span className={EMPTY}>No due date</span>}
        </DayPicker>
      </Row>

      <Row label="Labels">
        <Picker
          label="Labels"
          placeholder="Add a label"
          multiple
          options={[...new Set([...task.labels, ...labelsInUse(tasks)])].map((label) => ({ value: label, label }))}
          selected={task.labels}
          onPick={(label) => void act.update(task.id, { labels: toggle(task.labels, label) })}
          onCreate={
            task.labels.length < TASK_LABELS_MAX
              ? (typed) => void act.update(task.id, { labels: [...task.labels, typed.toLowerCase().slice(0, TASK_LABEL_MAX_LENGTH)] })
              : undefined
          }
          createLabel={(typed) => `Add the label "${typed.toLowerCase()}"`}
          className={cn(VALUE, "tw:flex-wrap tw:py-1")}
        >
          {task.labels.length === 0 && <span className={EMPTY}>None</span>}
          {task.labels.map((label) => (
            <span key={label} className="tw:rounded-full tw:border tw:border-line tw:px-1.5 tw:text-badge tw:leading-[16px] tw:text-soft">
              {label}
            </span>
          ))}
        </Picker>
      </Row>

      <Row label="Blocked by">
        <Picker
          label="Blocked by"
          placeholder="Waits on"
          multiple
          options={blockers.map((other) => ({
            value: other.id,
            label: `T-${other.number} ${other.title}`,
            mark: <StatusMark status={other.status} size={12} />,
          }))}
          selected={task.blockedBy}
          onPick={(id) => void act.update(task.id, { blockedBy: toggle(task.blockedBy, id) })}
          className={cn(VALUE, "tw:flex-wrap tw:py-1")}
        >
          {task.blockedBy.length === 0 && <span className={EMPTY}>Nothing</span>}
          {task.blockedBy.map((id) => {
            const blocker = taskOf(id);
            if (!blocker) return null;
            return (
              <span key={id} className={cn("tw:flex tw:items-center tw:gap-1 tw:text-ui", isClosed(blocker.status) ? "tw:text-dim tw:line-through" : "tw:text-bad")}>
                <StatusMark status={blocker.status} size={11} />
                T-{blocker.number}
              </span>
            );
          })}
        </Picker>
      </Row>
    </dl>
  );
}
