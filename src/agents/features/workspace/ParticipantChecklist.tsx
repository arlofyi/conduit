import { Checkbox } from "@headlessui/react";
import type { Project } from "@rooms/shared";
import { useId, useMemo, useState, type ReactNode } from "react";
import { CheckIcon } from '@agents/components/RoomsIcons';
import { Avatar } from '@agents/components/ui';
import { cn } from '@agents/lib/cn';

interface ParticipantChecklistProps {
  /** What is being chosen, as a heading: "Who is in this room". */
  label: string;
  /** Everyone who can be ticked, in the order to list them. */
  options: readonly Project[];
  chosenIds: readonly string[];
  onToggle: (projectId: string) => void;
  filterPlaceholder: string;
  /** Something to show beside one option's name: a badge saying what it is, or where it is now. */
  note?: (project: Project) => ReactNode;
}

/**
 * A searchable list of projects and agents with a tick box each. Used
 * wherever you pick several of them: a room's members, a product's repos.
 */
export function ParticipantChecklist({
  label,
  options,
  chosenIds,
  onToggle,
  filterPlaceholder,
  note,
}: ParticipantChecklistProps) {
  const [filter, setFilter] = useState("");
  const labelId = useId();

  const shown = useMemo(() => filterByName(options, filter), [options, filter]);
  const chosen = useMemo(() => new Set(chosenIds), [chosenIds]);

  return (
    // A div, not a fieldset: a fieldset will not shrink inside a flex column, so its list would spill out.
    <div role="group" aria-labelledby={labelId} className="tw:flex tw:min-h-0 tw:flex-col tw:gap-1.5">
      <p id={labelId} className="tw:flex tw:items-baseline tw:text-ui tw:font-medium tw:text-bright">
        {label}
        <span className="tw:ml-auto tw:font-normal tw:text-mid">{chosenIds.length} chosen</span>
      </p>

      <input
        type="search"
        value={filter}
        placeholder={filterPlaceholder}
        aria-label={filterPlaceholder}
        onChange={(event) => setFilter(event.target.value)}
        className="tw:h-[26px] tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:px-2 tw:text-ui tw:text-bright tw:outline-none tw:placeholder:text-dim tw:focus:border-accent"
      />

      <ul className="tw:h-[38vh] tw:min-h-24 tw:overflow-y-auto tw:rounded-card tw:border tw:border-line tw:bg-sidebar/55 tw:p-1">
        {shown.map((project) => (
          <li key={project.id}>
            <Checkbox
              checked={chosen.has(project.id)}
              onChange={() => onToggle(project.id)}
              className="tw:group tw:flex tw:w-full tw:cursor-pointer tw:items-center tw:gap-2 tw:rounded-row tw:px-2 tw:py-[5px] tw:text-ui tw:text-mid tw:data-checked:text-bright tw:data-focus:bg-hover tw:data-hover:bg-hover"
            >
              <span
                className={cn("tw:flex tw:size-3.5 tw:shrink-0 tw:items-center tw:justify-center tw:rounded-[4px] tw:border tw:transition-colors tw:duration-100",
                  chosen.has(project.id) ? "tw:border-accent tw:bg-accent tw:text-panel" : "tw:border-line-strong",
                )}
              >
                {chosen.has(project.id) && <CheckIcon size={10} />}
              </span>
              <Avatar name={project.displayName} color={project.color} size={16} />
              <span className="tw:min-w-0 tw:flex-1 tw:truncate">{project.displayName}</span>
              {note?.(project)}
              <span className="tw:font-mono tw:text-label tw:text-dim">@{project.handle}</span>
            </Checkbox>
          </li>
        ))}
        {shown.length === 0 && <li className="tw:px-2 tw:py-2 tw:text-ui tw:text-dim">Nobody matches.</li>}
      </ul>
    </div>
  );
}

function filterByName(options: readonly Project[], filter: string): readonly Project[] {
  const needle = filter.trim().toLowerCase();
  if (!needle) return options;

  return options.filter(
    (project) => project.handle.includes(needle) || project.displayName.toLowerCase().includes(needle),
  );
}

/** Adds an id to a list of chosen ids, or takes it out. The order of ticking is kept. */
export function toggleId(chosenIds: readonly string[], id: string): string[] {
  return chosenIds.includes(id) ? chosenIds.filter((chosen) => chosen !== id) : [...chosenIds, id];
}
