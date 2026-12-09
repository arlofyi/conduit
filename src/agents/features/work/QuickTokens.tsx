import { TASK_PRIORITY_LABELS, type TaskPriority } from "@rooms/shared";
import type { ReactNode } from "react";
import { CalendarIcon, TagIcon } from "@agents/components/RoomsIcons";
import { readDue, toDay } from "./days";
import { OwnerMark, PriorityMark, ProjectDot } from "./marks";
import type { People } from "./people";
import type { QuickAdd, QuickToken } from "./quickSyntax";
import { useWork } from "./useWork";

/**
 * What a line being typed has been understood to say, shown back as chips
 * before anything is saved. A word that named nothing is called out, so a
 * mistyped handle is not silently kept as part of the title.
 */
export function QuickTokens({ parsed }: { parsed: QuickAdd }) {
  const { people } = useWork();
  if (parsed.tokens.length + parsed.unknown.length === 0) return null;

  return (
    <ul className="tw:flex tw:flex-wrap tw:items-center tw:gap-1">
      {parsed.tokens.map((token) => {
        const { mark, label } = readToken(token, people);
        return (
          <li
            key={`${token.kind}:${token.value}`}
            className="tw:flex tw:h-5 tw:animate-pop-in tw:items-center tw:gap-1.5 tw:rounded-full tw:border tw:border-line tw:bg-sidebar tw:px-2 tw:text-label tw:text-soft"
          >
            {mark}
            {label}
          </li>
        );
      })}
      {parsed.unknown.map((word) => (
        <li key={word} className="tw:flex tw:h-5 tw:items-center tw:rounded-full tw:border tw:border-warn/40 tw:px-2 tw:text-label tw:text-warn">
          {word} matches nothing, so it stays in the title
        </li>
      ))}
    </ul>
  );
}

function readToken(token: QuickToken, people: People): { mark: ReactNode; label: string } {
  switch (token.kind) {
    case "priority":
      return { mark: <PriorityMark priority={token.value as TaskPriority} size={11} />, label: TASK_PRIORITY_LABELS[token.value as TaskPriority] };
    case "owner": {
      const person = people.personOf(token.value);
      return { mark: <OwnerMark person={person} size={13} />, label: person.name };
    }
    case "project": {
      const project = people.projectOf(token.value);
      return { mark: project && <ProjectDot color={project.color} size={7} />, label: project?.displayName ?? token.raw };
    }
    case "due":
      return { mark: <CalendarIcon size={11} />, label: `Due ${readDue(token.value, toDay(new Date())).label.toLowerCase()}` };
    case "label":
      return { mark: <TagIcon size={11} />, label: token.value };
  }
}
