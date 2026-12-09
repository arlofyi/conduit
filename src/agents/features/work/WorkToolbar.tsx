import { isClosed, TASK_PRIORITIES, TASK_PRIORITY_LABELS, YOU, type TaskPriority } from "@rooms/shared";
import type { ReactNode, RefObject } from "react";
import { CloseIcon, PlusIcon } from "@agents/components/Icons";
import { BoardIcon, FilterIcon, ListIcon, SearchIcon, TagIcon } from "@agents/components/RoomsIcons";
import { Button, IconButton, Kbd, Picker, Segmented, type PickerOption } from "@agents/components/ui";
import { cn } from "@agents/lib/cn";
import { countFilters, GROUPINGS, labelsInUse, NO_FILTER, SORTINGS, type SortBy, type TaskFilter } from "./arrange";
import { FIELD_LABELS } from "./fields";
import { OwnerMark, PriorityMark, ProjectDot } from "./marks";
import type { People } from "./people";
import { Count } from "./TaskSignals";
import { useWork, type WorkLayout } from "./useWork";

const SORT_LABELS: Record<SortBy, string> = {
  manual: "Your order",
  priority: "Priority",
  due: "Due date",
  updated: "Last changed",
};

const LAYOUTS: Array<{ value: WorkLayout; label: ReactNode }> = [
  { value: "board", label: <><BoardIcon size={11} /> Board</> },
  { value: "list", label: <><ListIcon size={11} /> List</> },
];

const MENU_BUTTON =
  "tw:flex tw:h-[26px] tw:shrink-0 tw:items-center tw:gap-1.5 tw:whitespace-nowrap tw:rounded-control tw:border tw:border-line tw:px-2 tw:text-ui tw:text-mid tw:transition-colors tw:duration-[120ms] tw:hover:border-accent-edge tw:hover:text-bright tw:data-open:border-accent-edge tw:data-open:text-bright";

interface WorkToolbarProps {
  searchRef: RefObject<HTMLInputElement | null>;
  onShowShortcuts: () => void;
}

/** The head of the Work view: what you are looking at, how it is arranged, and the way to add to it. */
export function WorkToolbar({ searchRef, onShowShortcuts }: WorkToolbarProps) {
  const work = useWork();
  const { tasks, layout, setLayout, groupBy, setGroupBy, sortBy, setSortBy, filter, setFilter, startAdding } = work;

  const open = tasks.filter((task) => !isClosed(task.status) && task.parentId === null);
  const withYou = open.filter((task) => task.assignee === YOU).length;
  const active = countFilters(filter);

  return (
    <header className="tw:shrink-0 tw:border-b tw:border-line">
      {/* Conduit's title-bar inset, as the agent chats have it (ConversationHeader). Rooms pads by --titlebar-h. */}
      <div className="tw:drag-region" data-tauri-drag-region />
      <div className="tw:flex tw:items-center tw:gap-2 tw:px-4 tw:pb-2.5">
        <h1 className="tw:text-heading tw:font-semibold tw:text-bright">Work</h1>
        <p className="tw:mr-auto tw:flex tw:items-baseline tw:gap-1 tw:pl-1 tw:text-ui tw:text-dim">
          <Count value={open.length} /> open
          {withYou > 0 && (
            <>
              <span aria-hidden>·</span>
              <span className="tw:text-mid">
                <Count value={withYou} /> with you
              </span>
            </>
          )}
        </p>

        <label className="tw:flex tw:h-[26px] tw:w-44 tw:items-center tw:gap-1.5 tw:rounded-control tw:border tw:border-line tw:px-2 tw:text-dim tw:transition-colors tw:duration-[120ms] tw:focus-within:border-accent tw:hover:border-accent-line">
          <SearchIcon size={11} />
          <input
            ref={searchRef}
            value={filter.text}
            onChange={(event) => setFilter({ ...filter, text: event.target.value })}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") event.currentTarget.blur();
            }}
            placeholder="Find a task"
            aria-label="Find a task"
            className="tw:min-w-0 tw:flex-1 tw:bg-transparent tw:text-ui tw:text-bright tw:outline-none tw:placeholder:text-dim"
          />
          {!filter.text && <Kbd>/</Kbd>}
        </label>

        <Picker
          label="Filter"
          placeholder="Filter by"
          multiple
          options={filterOptions(work.people, labelsInUse(tasks))}
          selected={selectedFilters(filter)}
          onPick={(value) => setFilter(toggleFilter(filter, value))}
          className={cn(MENU_BUTTON, active > 0 && "tw:border-accent-line tw:text-bright")}
        >
          <FilterIcon size={11} />
          Filter
          {active > 0 && <span className="tw:tabular-nums tw:text-accent">{active}</span>}
        </Picker>

        <Picker
          label="Group by"
          placeholder="Group by"
          options={GROUPINGS.map((value) => ({ value, label: FIELD_LABELS[value] }))}
          selected={[groupBy]}
          onPick={(value) => setGroupBy(value as typeof groupBy)}
          className={MENU_BUTTON}
        >
          <span className="tw:text-dim">Group</span>
          {FIELD_LABELS[groupBy]}
        </Picker>

        {layout === "list" && (
          <Picker
            label="Sort by"
            placeholder="Sort by"
            options={SORTINGS.map((value) => ({ value, label: SORT_LABELS[value] }))}
            selected={[sortBy]}
            onPick={(value) => setSortBy(value as SortBy)}
            className={MENU_BUTTON}
          >
            <span className="tw:text-dim">Sort</span>
            {SORT_LABELS[sortBy]}
          </Picker>
        )}

        <Segmented label="Layout" value={layout} options={LAYOUTS} onChange={setLayout} />

        <IconButton label="Keyboard shortcuts" onClick={onShowShortcuts}>
          <span className="tw:text-ui tw:font-medium">?</span>
        </IconButton>

        <Button variant="primary" onClick={() => startAdding()}>
          <PlusIcon size={11} />
          New task
          <Kbd className="tw:border-panel/25 tw:bg-transparent tw:text-panel/80">C</Kbd>
        </Button>
      </div>

      {active > 0 && <FilterChips filter={filter} setFilter={setFilter} people={work.people} />}
    </header>
  );
}

// ---- Filters, as one flat list you narrow by typing ----

/** A filter choice is stored as "kind:value" so every kind fits one picker. */
const FLAGS = { withMe: "With me", agentsOnly: "With an agent", closed: "Show closed and cancelled" } as const;
type Flag = keyof typeof FLAGS;

const LISTS = { projects: "project", owners: "owner", priorities: "priority", labels: "label" } as const;
type ListKey = keyof typeof LISTS;

function filterOptions(people: People, labels: string[]): PickerOption[] {
  return [
    ...(Object.keys(FLAGS) as Flag[]).map((flag) => ({ value: `flag:${flag}`, label: FLAGS[flag] })),
    ...people.owners.map((person) => ({
      value: `owners:${person.id}`,
      label: `Owner: ${person.name}`,
      mark: <OwnerMark person={person} size={14} />,
    })),
    ...people.projects.map((project) => ({
      value: `projects:${project.id}`,
      label: `Project: ${project.displayName}`,
      mark: <ProjectDot color={project.color} />,
    })),
    ...TASK_PRIORITIES.map((priority) => ({
      value: `priorities:${priority}`,
      label: `Priority: ${TASK_PRIORITY_LABELS[priority]}`,
      mark: <PriorityMark priority={priority} size={12} />,
    })),
    ...labels.map((label) => ({ value: `labels:${label}`, label: `Label: ${label}`, mark: <TagIcon size={11} /> })),
  ];
}

function selectedFilters(filter: TaskFilter): string[] {
  return [
    ...(Object.keys(FLAGS) as Flag[]).filter((flag) => filter[flag]).map((flag) => `flag:${flag}`),
    ...(Object.keys(LISTS) as ListKey[]).flatMap((key) => filter[key].map((value) => `${key}:${value}`)),
  ];
}

function toggleFilter(filter: TaskFilter, choice: string): TaskFilter {
  const separator = choice.indexOf(":");
  const kind = choice.slice(0, separator);
  const value = choice.slice(separator + 1);

  if (kind === "flag") return { ...filter, [value]: !filter[value as Flag] };

  const current = filter[kind as ListKey] as string[];
  const next = current.includes(value) ? current.filter((other) => other !== value) : [...current, value];
  return { ...filter, [kind]: next };
}

function FilterChips({ filter, setFilter, people }: { filter: TaskFilter; setFilter: (filter: TaskFilter) => void; people: People }) {
  const chips = selectedFilters(filter).map((choice) => ({ choice, ...readChoice(choice, people) }));

  return (
    <ul className="tw:flex tw:flex-wrap tw:items-center tw:gap-1.5 tw:px-4 tw:pb-2.5">
      {chips.map(({ choice, label, mark }) => (
        <li key={choice} className="tw:flex tw:h-[22px] tw:animate-pop-in tw:items-center tw:gap-1.5 tw:rounded-full tw:border tw:border-accent-line tw:bg-accent-soft tw:pl-2 tw:pr-0.5 tw:text-label tw:text-bright">
          {mark}
          {label}
          <button
            type="button"
            aria-label={`Remove the filter ${label}`}
            onClick={() => setFilter(toggleFilter(filter, choice))}
            className="tw:flex tw:size-4 tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-full tw:text-mid tw:hover:bg-selection tw:hover:text-bright"
          >
            <CloseIcon size={9} />
          </button>
        </li>
      ))}
      <li>
        <button
          type="button"
          onClick={() => setFilter({ ...NO_FILTER, text: filter.text })}
          className="tw:cursor-pointer tw:rounded-row tw:px-1.5 tw:py-0.5 tw:text-label tw:text-dim tw:hover:text-bright"
        >
          Clear
        </button>
      </li>
    </ul>
  );
}

function readChoice(choice: string, people: People): { label: string; mark?: ReactNode } {
  const separator = choice.indexOf(":");
  const kind = choice.slice(0, separator);
  const value = choice.slice(separator + 1);

  switch (kind) {
    case "flag":
      return { label: FLAGS[value as Flag] };
    case "owners": {
      const person = people.personOf(value);
      return { label: person.name, mark: <OwnerMark person={person} size={13} /> };
    }
    case "projects": {
      const project = people.projectOf(value);
      return { label: project?.displayName ?? "A removed project", mark: project && <ProjectDot color={project.color} size={7} /> };
    }
    case "priorities":
      return { label: TASK_PRIORITY_LABELS[value as TaskPriority], mark: <PriorityMark priority={value as TaskPriority} size={11} /> };
    default:
      return { label: value, mark: <TagIcon size={10} /> };
  }
}
