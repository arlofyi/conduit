import { stat } from "node:fs/promises";
import type { ContextFill, SessionInsight, SessionTodo } from "@rooms/shared";
import {
  contentBlocks,
  findTranscript,
  isTypedByPerson,
  parse,
  readTail,
  toolItem,
  type TranscriptRecord,
} from "./transcript";

/**
 * What a session's agent is doing, worked out from the transcript Claude Code
 * writes as it goes: which model, how full its context is, its to-do list,
 * and the tool call it is waiting on. Nothing is asked of the agent. This is
 * a second reader over the same file the chat view reads.
 *
 * The context rules are Conduit's (src-tauri/src/context_window.rs there).
 */

const DEFAULT_WINDOW = 200_000;
const LARGE_WINDOW = 1_000_000;

/**
 * The context window a model runs in, or null for a model Rooms does not
 * know. It goes by family and not by the id: Claude Code runs Opus and Sonnet
 * sessions in a million-token window while the id in the transcript stays bare.
 */
export function windowFor(model: string | null): number | null {
  const name = model?.toLowerCase();
  if (!name) return null;

  // Haiku first, so a stray "1m" in its id cannot inflate it.
  if (name.includes("haiku")) return DEFAULT_WINDOW;
  if (/opus|sonnet|fable|mythos/.test(name)) return LARGE_WINDOW;
  if (name.split(/[^a-z0-9]+/).includes("1m")) return LARGE_WINDOW;
  return null;
}

/** The last result per file, with the size and time it was read at. An open view polls, and most polls find nothing new. */
const lastRead = new Map<string, { size: number; mtimeMs: number; insight: SessionInsight }>();

/** Null when the agent has written nothing down for this conversation yet. */
export async function readInsight(conversationId: string): Promise<SessionInsight | null> {
  const path = await findTranscript(conversationId);
  if (!path) return null;

  const { size, mtimeMs } = await stat(path);
  const cached = lastRead.get(path);
  if (cached && cached.size === size && cached.mtimeMs === mtimeMs) return cached.insight;

  const { text, truncated } = await readTail(path);
  const lines = text.split("\n");
  // A tail starts mid-line more often than not. That first fragment is not a whole record.
  if (truncated) lines.shift();

  const insight = insightOf(lines);
  lastRead.set(path, { size, mtimeMs, insight });
  return insight;
}

/** Exported for tests. Takes the transcript's lines, oldest first. */
export function insightOf(lines: readonly string[]): SessionInsight {
  let model: string | null = null;
  let used: number | null = null;
  let outputTokens: number | null = null;
  let todos: SessionTodo[] | null = null;
  let toolsThisTurn = 0;

  /** One reply is written as several records that repeat its usage. It is counted once. */
  const counted = new Set<string>();
  /** Tool calls that have not been answered yet, in the order they were made. */
  const waiting = new Map<string, { tool: string; text: string }>();

  for (const line of lines) {
    const record = parse(line);
    // A sidechain is a subagent's own conversation, with its own context and its own tools.
    if (!record || record.isSidechain) continue;

    const blocks = contentBlocks(record.message?.content);

    if (record.type === "user") {
      for (const block of blocks) {
        if (block.type === "tool_result" && block.tool_use_id) waiting.delete(block.tool_use_id);
      }
      if (startsATurn(record, blocks)) {
        toolsThisTurn = 0;
        // Whatever was still waiting when the person wrote again was stopped, not finished.
        waiting.clear();
      }
      continue;
    }

    if (record.type !== "assistant") continue;

    const usage = record.message?.usage;
    if (usage) {
      model = record.message?.model ?? model;
      // What the model was sent for this reply is what its context holds now. What it wrote back is not part of that.
      used = tokens(usage, "input_tokens") + tokens(usage, "cache_read_input_tokens") + tokens(usage, "cache_creation_input_tokens");

      const reply = record.message?.id ?? record.uuid ?? "";
      if (!counted.has(reply)) {
        counted.add(reply);
        outputTokens = (outputTokens ?? 0) + tokens(usage, "output_tokens");
      }
    }

    for (const block of blocks) {
      if (block.type !== "tool_use" || !block.name) continue;

      toolsThisTurn += 1;
      todos = todosAfter(todos, block.name, block.input ?? {});

      const { tool = block.name, text } = toolItem("", null, block.name, block.input ?? {});
      if (block.id) waiting.set(block.id, { tool, text });
    }
  }

  return {
    model,
    context: contextFill(used, model),
    outputTokens,
    todos,
    doing: [...waiting.values()].at(-1) ?? null,
    toolsThisTurn,
  };
}

function startsATurn(record: TranscriptRecord, blocks: ReturnType<typeof contentBlocks>): boolean {
  const text = blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n")
    .trim();

  return isTypedByPerson(record, text);
}

const tokens = (usage: Record<string, unknown>, key: string) => (typeof usage[key] === "number" ? (usage[key] as number) : 0);

function contextFill(used: number | null, model: string | null): ContextFill | null {
  const window = windowFor(model);
  if (used === null || window === null) return null;

  // A conversation can run past its window in the moment between a compaction starting and finishing.
  return { used, window, fraction: Math.min(1, used / window) };
}

// ---- The agent's to-do list ----

const TODO_STATES: Record<string, SessionTodo["state"]> = {
  pending: "pending",
  in_progress: "doing",
  completed: "done",
};

/**
 * The to-do list after one more tool call. Claude Code has kept its list two
 * ways. The older tool, TodoWrite, writes the whole list each time. The newer
 * ones add a task (TaskCreate) and change one by its number (TaskUpdate),
 * numbering them from 1 in the order they were made.
 */
function todosAfter(todos: SessionTodo[] | null, tool: string, input: Record<string, unknown>): SessionTodo[] | null {
  switch (tool) {
    case "TodoWrite": {
      if (!Array.isArray(input.todos)) return todos;
      return (input.todos as Array<Record<string, unknown>>).flatMap((todo) =>
        typeof todo.content === "string" ? [{ text: todo.content, state: stateOf(todo.status) }] : [],
      );
    }

    case "TaskCreate": {
      const text = typeof input.subject === "string" ? input.subject : null;
      return text ? [...(todos ?? []), { text, state: "pending" }] : todos;
    }

    case "TaskUpdate": {
      const index = Number(input.taskId) - 1;
      if (!todos?.[index]) return todos;

      if (typeof input.status !== "string") return todos;
      // A deleted task is shown as closed and keeps its place, so the tasks after it keep their numbers.
      const state = input.status === "deleted" ? "done" : stateOf(input.status);
      return todos.map((todo, at) => (at === index ? { ...todo, state } : todo));
    }

    default:
      return todos;
  }
}

const stateOf = (status: unknown): SessionTodo["state"] => TODO_STATES[String(status)] ?? "pending";
