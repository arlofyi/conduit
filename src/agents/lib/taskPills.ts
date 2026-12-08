import { addPills, type TextPart } from "./textPills";

/** A task's key as people and agents write it: T-12. Not part of a longer word. */
const TASK_KEY = /\bT-(\d{1,6})\b/g;

/**
 * Wraps each "T-12" that names a task that exists in a pill you can click to
 * open it. A key with no task behind it is left as plain text. `idOf` maps a
 * task's number to its id.
 */
export function addTaskPills(html: string, idOf: ReadonlyMap<number, string>): string {
  if (idOf.size === 0 || !html.includes("T-")) return html;

  return addPills(html, (text) => {
    const parts: TextPart[] = [];
    let from = 0;

    for (const match of text.matchAll(TASK_KEY)) {
      const taskId = idOf.get(Number(match[1]));
      if (!taskId) continue;

      parts.push({ text: text.slice(from, match.index) });
      parts.push({ text: match[0], pill: { className: "task-ref", data: { task: taskId } } });
      from = match.index + match[0].length;
    }

    if (parts.length === 0) return null;
    return [...parts, { text: text.slice(from) }];
  });
}
