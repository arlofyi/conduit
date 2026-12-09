import type { CreateTaskRequest, TaskRef } from "@rooms/shared";
import { useMemo, useState } from "react";
import { toDay } from "./days";
import { parseQuickAdd, toCreateRequest, type QuickAdd, type QuickAddContext } from "./quickSyntax";
import { useWork } from "./useWork";

export interface QuickLine {
  line: string;
  setLine: (line: string) => void;
  parsed: QuickAdd;
  saving: boolean;
  /** Makes the task. Answers it, or null when there was no title or the sidecar refused. */
  submit: () => Promise<TaskRef | null>;
}

/** One line being typed into a task: what it says so far, and how to save it. */
export function useQuickLine(preset: Partial<CreateTaskRequest> = {}): QuickLine {
  const { people, act } = useWork();
  const [line, setLine] = useState("");
  const [saving, setSaving] = useState(false);

  const context = useMemo<QuickAddContext>(
    () => ({
      owners: new Map(people.owners.flatMap((person) => (person.handle ? [[person.handle.toLowerCase(), person.id]] : []))),
      projects: new Map(people.projects.map((project) => [project.handle.toLowerCase(), project.id])),
      today: toDay(new Date()),
    }),
    [people],
  );

  const parsed = useMemo(() => parseQuickAdd(line, context), [line, context]);

  async function submit(): Promise<TaskRef | null> {
    if (!parsed.title.trim()) return null;

    // The line is cleared before the answer comes, so the next task can be typed straight away.
    // If the sidecar refuses, the words come back, unless something new has been typed since.
    const typed = line;
    setLine("");
    setSaving(true);
    const task = await act.create(toCreateRequest(parsed, preset));
    setSaving(false);

    if (!task) setLine((current) => current || typed);
    return task;
  }

  return { line, setLine, parsed, saving, submit };
}
