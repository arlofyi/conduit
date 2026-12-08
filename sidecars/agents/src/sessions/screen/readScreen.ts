import type { PromptOption, PromptStep, SessionModeId, SessionPrompt } from "@rooms/shared";

/**
 * Reading what Claude Code has drawn on a terminal's screen: the prompt it
 * has stopped on, and the mode it says it is in.
 *
 * Nothing here knows the kinds of prompt there are. It reads the shape they
 * all share, taken from real screens (the fixtures beside this file):
 *
 *   ────────────────────────────────   a rule opens the prompt
 *    Bash command                      a title
 *    Create empty file x.txt           what it says about it
 *   ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌   dashed rules fence off a command or a plan
 *    touch x.txt
 *   ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 *    Do you want to proceed?           the question: the last line before the options
 *    ❯ 1. Yes                          options, one of them under the cursor
 *      2. No
 *    Esc to cancel · Tab to amend      the keys it takes
 *
 * Options are told from other text by where they sit: all of them start in
 * the same column, two in from the cursor mark. Text further in belongs to
 * the option above it. Text further out ends the list.
 */

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
const CURSOR = "❯";

const isRule = (line: string) => /^\s*[─━]{8,}\s*$/.test(line);
const isDashedRule = (line: string) => /^\s*[╌┄]{8,}\s*$/.test(line);
const isBlank = (line: string) => line.trim() === "";

/** The screen as plain lines: the last `rows` of what was captured, with the colors taken out. */
export function screenLines(screen: string, rows: number): string[] {
  const lines = screen.replace(ANSI, "").split("\n").map((line) => line.replace(/\s+$/, ""));
  return rows > 0 ? lines.slice(-rows) : lines;
}

// ---- The mode ----

const MODE_BY_WORDS: Record<string, SessionModeId> = {
  "manual mode": "default",
  "default mode": "default",
  "accept edits": "acceptEdits",
  "plan mode": "plan",
  "auto mode": "auto",
  "bypass permissions": "bypassPermissions",
  "don't ask": "dontAsk",
};

/** The line Claude Code keeps at the foot of the screen: "⏵⏵ accept edits on (shift+tab to cycle)". */
const MODE_LINE = /[⏵⏸]\s+(.+?) on(?:\s|$)/;

/** The mode the terminal says the session is in. Null when it does not say: a prompt is up, or the agent is not Claude. */
export function readMode(lines: readonly string[]): SessionModeId | null {
  for (const line of lines.slice(-6).reverse()) {
    const words = MODE_LINE.exec(line)?.[1]?.trim().toLowerCase();
    if (words && MODE_BY_WORDS[words]) return MODE_BY_WORDS[words];
  }
  return null;
}

// ---- The prompt ----

/** Options that are a place to write your own answer. Typing replaces their label. */
const TAKES_TEXT = /^(Type something|Tell Claude what to change)/i;

/** The row of tabs over a prompt with several parts: "←  ☒ Color  ☐ Toppings  ✔ Submit  →". */
const STEPS_LINE = /^\s*←\s+(.*?)\s+→\s*$/;

/** An option row from the cursor's column on: the mark or two spaces, a number if it has one, a tick box if it has one. */
const ROW = /^(❯ | {2})(?:(\d+)\. )?(?:\[(.)\] )?(\s*)(\S.*)$/;

interface Row {
  line: number;
  key: string | null;
  box: string | null;
  label: string;
  selected: boolean;
  /** The column its label, or its tick box, starts in. */
  column: number;
  description: string[];
}

/** The prompt on screen, if the session has stopped on one. */
export function readPrompt(lines: readonly string[], cols: number): SessionPrompt | null {
  const at = cursorLine(lines);
  if (at === -1) return null;

  const column = lines[at]!.indexOf(CURSOR);
  const rows = optionRows(lines, at, column, cols);
  if (rows.length === 0) return null;

  const first = rows[0]!.line;
  let top = lastIndexBefore(lines, first, isRule);

  // A plan is closed by a rule of its own before the question. What is above that rule is still the prompt.
  const ruleBefore = lastIndexBefore(lines, top, isRule);
  if (top > 0 && lines.slice(ruleBefore + 1, top).some(isDashedRule)) top = ruleBefore;
  const above = lines.slice(top + 1, first);

  const stepsAt = above.findIndex((line) => STEPS_LINE.test(line));
  const steps = stepsAt === -1 ? [] : readSteps(above[stepsAt]!);
  const text = above.filter((_, index) => index !== stepsAt);

  // What is fenced by dashed rules is shown as it is: a command, a plan.
  const fenceOpens = text.findIndex(isDashedRule);
  const fenceCloses = text.findLastIndex(isDashedRule);
  const fenced = fenceOpens !== -1 && fenceCloses > fenceOpens;
  const code = fenced ? unindent(text.slice(fenceOpens + 1, fenceCloses)) : null;

  const said = (fenced ? [...text.slice(0, fenceOpens), ...text.slice(fenceCloses + 1)] : text)
    .filter((line) => !isBlank(line) && !isDashedRule(line) && !isRule(line))
    .map((line) => line.trim());
  const question = said.pop() ?? null;
  // A single line above the options is the question, with no title over it.
  // A lone question carries its heading as a tick box with a name: "☐ Name".
  const title = said.shift()?.replace(/^[☐☒]\s+/, "") ?? null;

  const last = rows.at(-1)!;
  const after = lines.slice(last.line + 1 + last.description.length).find((line) => !isBlank(line) && !isRule(line));

  return {
    steps,
    title,
    detail: said,
    code,
    question,
    options: rows.map(toOption),
    hint: after && /\b(Esc|Enter|Tab|ctrl\+)/i.test(after) ? after.trim() : null,
  };
}

/**
 * The line the cursor mark is on, when that is an option and not the box you
 * type messages in. The message box also starts with the mark, but sits
 * between two rules with the status lines under it.
 */
function cursorLine(lines: readonly string[]): number {
  const at = lines.findLastIndex((line) => line.trimStart().startsWith(CURSOR));
  if (at === -1) return -1;

  const ruleAbove = at > 0 && isRule(lines[at - 1]!);
  const ruleBelow = lines.slice(at + 1).findIndex(isRule);
  if (!ruleAbove || ruleBelow === -1) return at;

  // Between two rules. It is the message box unless what is between them reads as options.
  const between = lines.slice(at, at + 1 + ruleBelow);
  const column = lines[at]!.indexOf(CURSOR);
  return between.length > 1 && between.every((line) => ROW.test(line.slice(column))) ? at : -1;
}

/** Every option of the list the cursor is in, top to bottom. */
function optionRows(lines: readonly string[], at: number, column: number, cols: number): Row[] {
  const rowAt = (index: number): Row | null => {
    const line = lines[index] ?? "";
    if (line.slice(0, column).trim() !== "") return null;

    const match = ROW.exec(line.slice(column));
    if (!match) return null;

    const [whole, mark, key = null, box = null, , label = ""] = match;
    // Where the tick box starts if it has one, and its label if not.
    const content = column + whole.length - label.length - (box === null ? 0 : 4);
    return { line: index, key, box, label: label.trim(), selected: mark!.startsWith(CURSOR), column: content, description: [] };
  };

  /** How far in a line's text starts. Infinity for a blank line. */
  const indentOf = (index: number) => {
    const line = lines[index] ?? "";
    return isBlank(line) ? Infinity : line.length - line.trimStart().length;
  };

  // The extent of the list: from the cursor outwards, until text that starts further out than an option does.
  const inList = (index: number) => index >= 0 && index < lines.length && (isRule(lines[index]!) || isBlank(lines[index]!) || indentOf(index) >= column + 2 || index === at);
  let from = at;
  while (inList(from - 1) && !(isRule(lines[from - 1]!) && !hasOptionBeyond(from - 1, -1))) from--;
  let to = at;
  while (inList(to + 1) && !(isRule(lines[to + 1]!) && !hasOptionBeyond(to + 1, 1))) to++;

  /** Whether an option follows a rule, as "Chat about this" does. A rule with none after it closes the prompt. */
  function hasOptionBeyond(rule: number, step: 1 | -1): boolean {
    const next = rule + step;
    return next >= 0 && next < lines.length && !isRule(lines[next]!) && !isBlank(lines[next]!) && indentOf(next) === column + 2;
  }

  const candidates = [];
  for (let index = from; index <= to; index++) candidates.push(index);

  const numbered = candidates.some((index) => rowAt(index)?.key);
  const boxed = candidates.some((index) => rowAt(index)?.box);
  const boxColumn = candidates.map(rowAt).find((row) => row?.box)?.column;

  const rows: Row[] = [];
  for (const index of candidates) {
    const line = lines[index]!;
    if (isRule(line) || isBlank(line)) continue;

    const row = rowAt(index);
    const startsRow =
      row !== null &&
      (row.selected ||
        (numbered
          ? // In a numbered list an option has its number. The one exception is a row of a choose-several
            // list that is an action, not a choice ("Submit"): no number, and lined up with the tick boxes.
            row.key !== null || (boxed && row.column === boxColumn)
          : row.column === column + 2));

    if (startsRow) rows.push(row!);
    else if (rows.length > 0) rows.at(-1)!.description.push(line.trim());
  }

  // A label too long for the terminal runs on to the next line. That line is more label, not a description.
  for (const row of rows) {
    const [next] = row.description;
    if (next && (lines[row.line] ?? "").length >= cols - 3) {
      row.label = `${row.label} ${next}`;
      row.description.shift();
    }
  }
  return rows;
}

function toOption(row: Row, index: number): PromptOption {
  return {
    index,
    key: row.key,
    label: row.label,
    description: row.description.join(" ") || null,
    selected: row.selected,
    checked: row.box === null ? null : row.box.trim() !== "",
    takesText: TAKES_TEXT.test(row.label),
  };
}

function readSteps(line: string): PromptStep[] {
  const inner = STEPS_LINE.exec(line)?.[1] ?? "";
  return inner
    .split(/\s{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => ({ label: part.replace(/^[☐☒✔✓]\s*/, ""), done: part.startsWith("☒") }));
}

/** Lines with the indent they share taken off, so a command reads as it was written. */
function unindent(lines: readonly string[]): string {
  const kept = lines.filter((line) => !isBlank(line));
  const indent = Math.min(...kept.map((line) => line.length - line.trimStart().length));
  return kept.map((line) => line.slice(indent)).join("\n");
}

function lastIndexBefore(lines: readonly string[], before: number, test: (line: string) => boolean): number {
  for (let index = before - 1; index >= 0; index--) if (test(lines[index]!)) return index;
  return -1;
}
