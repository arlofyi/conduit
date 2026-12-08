import type { Project } from "@rooms/shared";
import type { ChatFn, EmbedFn } from "open-graph-memory";
import { collectText, NO_ACCESS, type LeadRuntime } from "../leads/runtime";

/**
 * The two model calls open-graph-memory makes, as Rooms provides them.
 * Reading a conversation into claims goes through the same runtime as every
 * lead. Vectors come from a local Ollama, so nothing said in a room leaves
 * this Mac to be embedded.
 */

/** The model open-graph-memory's extractor was measured with. Reading a transcript into facts does not need the leads' model. */
export const EXTRACTOR_MODEL = "claude-haiku-5-5";

/** Nobody speaks here. The wake needs a participant to run as, and has no tools at all. */
const CLERK: Project = { id: "memory-clerk", kind: "hired", handle: "memory-clerk", displayName: "Memory", repoPath: null, productId: null, color: "" };

export function extractorChat(runtime: LeadRuntime): ChatFn {
  return async (messages) => {
    const system = messages.find((message) => message.role === "system")?.content ?? "";
    const prompt = messages.filter((message) => message.role !== "system").map((message) => message.content).join("\n\n");

    return collectText(
      runtime.wake({
        project: CLERK,
        reason: "refresh_brief",
        systemPrompt: system,
        prompt,
        access: NO_ACCESS,
        model: EXTRACTOR_MODEL,
        // Nobody is waiting on it, so it is not given up on for being slow.
        limits: { effort: "quick", firstTextTimeoutMs: null },
      }),
    );
  };
}

/** Thrown when the embedding model cannot be reached. Memory is then off, and says so. */
export class EmbedderUnreachable extends Error {
  constructor(cause: unknown) {
    super("The local embedding model could not be reached.", { cause });
    this.name = "EmbedderUnreachable";
  }
}

export function ollamaEmbed({ embedUrl, embedModel }: { embedUrl: string; embedModel: string }): EmbedFn {
  return async (texts) => {
    try {
      const response = await fetch(`${embedUrl}/api/embed`, {
        method: "POST",
        body: JSON.stringify({ model: embedModel, input: texts }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) throw new Error(`Ollama answered ${response.status}: ${(await response.text()).slice(0, 200)}`);

      return ((await response.json()) as { embeddings: number[][] }).embeddings;
    } catch (error) {
      throw new EmbedderUnreachable(error);
    }
  };
}
