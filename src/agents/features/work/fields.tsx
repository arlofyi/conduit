import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_STATUSES,
  type TaskRef,
} from "@rooms/shared";
import type { ReactNode } from "react";
import { Picker, type PickerOption } from "@agents/components/ui";
import { groupKeyOf, NO_GROUP, patchForGroup, type GroupBy } from "./arrange";
import { OwnerMark, PriorityMark, ProjectDot, StatusMark } from "./marks";
import type { People } from "./people";
import { useWork } from "./useWork";

/**
 * The four properties a task can be grouped by are also the four it is most
 * often changed by: its state, its priority, its owner, its project. So one
 * description of each serves the column headers, the pickers on a card, the
 * rows of an open task and the keyboard shortcuts.
 */

export const FIELD_LABELS: Record<GroupBy, string> = {
  status: "Status",
  priority: "Priority",
  owner: "Owner",
  project: "Project",
};

const FIELD_PLACEHOLDERS: Record<GroupBy, string> = {
  status: "Move to",
  priority: "Set priority",
  owner: "Give to",
  project: "File under",
};

export function fieldOptions(field: GroupBy, people: People): PickerOption[] {
  switch (field) {
    case "status":
      return TASK_STATUSES.map((status, index) => ({
        value: status,
        label: TASK_STATUS_LABELS[status],
        mark: <StatusMark status={status} />,
        hint: String(index + 1),
      }));
    case "priority":
      return TASK_PRIORITIES.map((priority) => ({
        value: priority,
        label: TASK_PRIORITY_LABELS[priority],
        mark: <PriorityMark priority={priority} />,
      }));
    case "owner":
      return [
        ...people.owners.map((person) => ({
          value: person.id,
          label: person.name,
          mark: <OwnerMark person={person} size={15} />,
          hint: person.handle ? `@${person.handle}` : undefined,
        })),
        { value: NO_GROUP, label: "Nobody", mark: <OwnerMark person={null} size={15} /> },
      ];
    case "project":
      return [
        ...people.projects.map((project) => ({
          value: project.id,
          label: project.displayName,
          mark: <ProjectDot color={project.color} />,
          hint: project.kind === "product" ? "product" : undefined,
        })),
        { value: NO_GROUP, label: "No project" },
      ];
  }
}

/** What a group, or a value of a field, is called and marked with: a column's header, a property's value. */
export function fieldValue(field: GroupBy, key: string, people: People): { label: string; mark: ReactNode } {
  switch (field) {
    case "status":
      return { label: TASK_STATUS_LABELS[key as TaskRef["status"]] ?? key, mark: <StatusMark status={key as TaskRef["status"]} /> };
    case "priority":
      return {
        label: TASK_PRIORITY_LABELS[key as TaskRef["priority"]] ?? key,
        mark: <PriorityMark priority={key as TaskRef["priority"]} />,
      };
    case "owner": {
      const person = key === NO_GROUP ? null : people.personOf(key);
      return { label: person?.name ?? "Nobody", mark: <OwnerMark person={person} size={15} /> };
    }
    case "project": {
      const project = key === NO_GROUP ? undefined : people.projectOf(key);
      return {
        label: project?.displayName ?? (key === NO_GROUP ? "No project" : "A project that was removed"),
        mark: project ? <ProjectDot color={project.color} /> : null,
      };
    }
  }
}

interface FieldPickerProps {
  task: TaskRef;
  field: GroupBy;
  className?: string;
  /** What the control shows while closed. */
  children: ReactNode;
}

/** A control that changes one of a task's four main properties through a popover. */
export function FieldPicker({ task, field, className, children }: FieldPickerProps) {
  const { people, act } = useWork();

  return (
    <Picker
      label={FIELD_LABELS[field]}
      placeholder={FIELD_PLACEHOLDERS[field]}
      options={fieldOptions(field, people)}
      selected={[groupKeyOf(task, field)]}
      onPick={(value) => void act.update(task.id, patchForGroup(field, value))}
      className={className}
    >
      {children}
    </Picker>
  );
}

export { FIELD_PLACEHOLDERS };
