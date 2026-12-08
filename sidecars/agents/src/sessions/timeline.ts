import { open, stat } from "node:fs/promises";
import type { ProjectTimeline, TimelineResponse, TimelineSession } from "@rooms/shared";
import type { HostedSessions } from "./hosted";
import type { KnownSession, Sessions } from "./sessions";
import { spansOf, type Moment, type Window } from "./spans";
import { contentBlocks, findTranscript, isTypedByPerson, parse } from "./transcript";

/**
 * Reads the timeline: for every session, when it was working over the last
 * few hours. A Claude session's times come from its transcript, where every
 * record carries one. Any other agent leaves no such record, so it is shown
 * by what Rooms itself knows: when it was started and what it is doing now.
 */
export async function readTimeline(sessions: Sessions, hosted: HostedSessions, hours: number): Promise<TimelineResponse> {
  const now = Date.now();
  const window: Window = { from: now - hours * 60 * 60_000, now };

  const byProject = new Map<string, TimelineSession[]>();

  await Promise.all(
    (await sessions.all()).map(async (session) => {
      const spans = spansOf(await momentsOf(session, hosted, window), liveEdgeOf(session), window);
      if (spans.length === 0) return;

      const { id, host, name, agent, status, branch } = session;
      byProject.set(session.projectId, [...(byProject.get(session.projectId) ?? []), { id, host, name, agent, status, branch, spans }]);
    }),
  );

  const projects: ProjectTimeline[] = [...byProject].map(([projectId, inProject]) => ({
    projectId,
    // Oldest first, so a session keeps its place on its lane as newer ones arrive.
    sessions: inProject.sort((a, b) => a.spans[0]!.from.localeCompare(b.spans[0]!.from)),
  }));

  return { from: new Date(window.from).toISOString(), to: new Date(now).toISOString(), projects };
}

const liveEdgeOf = (session: KnownSession) => ({
  status: session.status,
  since: session.since ? Date.parse(session.since) : null,
});

async function momentsOf(session: KnownSession, hosted: HostedSessions, window: Window): Promise<Moment[]> {
  if (session.agent === "claude") return transcriptMoments(session.conversationId, window.from);

  // No transcript to read. What is known is when Rooms started it, and that it has been at it since.
  const startedAt = hosted.get(session.id)?.createdAt;
  if (!startedAt) return [];

  const endedAt = session.status === "working" ? window.now : Date.parse(session.since ?? startedAt);
  return [
    { at: Date.parse(startedAt), prompt: true },
    { at: Math.max(Date.parse(startedAt), endedAt), prompt: false },
  ];
}

// ---- A transcript's moments ----

/** The first read reaches this far back from the end. A long session's window can hold far more, so it grows. */
const FIRST_READ_BYTES = 1024 * 1024;
/** Never more than this, however long the window. A day of one agent's work fits well inside it. */
const MOST_BYTES = 48 * 1024 * 1024;

/** What was read from each file, and the size and time it was read at. This route is polled, and most polls find nothing new. */
const lastRead = new Map<string, { size: number; mtimeMs: number; since: number; moments: Moment[] }>();

async function transcriptMoments(conversationId: string, since: number): Promise<Moment[]> {
  const path = await findTranscript(conversationId);
  if (!path) return [];

  const { size, mtimeMs } = await stat(path);
  // Untouched since before the window began: nothing in it can be inside the window.
  if (mtimeMs < since) return [];

  const cached = lastRead.get(path);
  if (cached && cached.size === size && cached.mtimeMs === mtimeMs && cached.since <= since) {
    return cached.moments.filter((moment) => moment.at >= since - LOOK_BEHIND_MS);
  }

  const moments = await readBackTo(path, size, since - LOOK_BEHIND_MS);
  lastRead.set(path, { size, mtimeMs, since, moments });
  return moments;
}

/** Read a little before the window too, so a turn that straddles its start begins where it really began. */
const LOOK_BEHIND_MS = 30 * 60_000;

/** Reads from the end of a file, further back each time, until what was read reaches before `since` or the file runs out. */
async function readBackTo(path: string, size: number, since: number): Promise<Moment[]> {
  const file = await open(path, "r");

  try {
    for (let bytes = FIRST_READ_BYTES; ; bytes *= 4) {
      const start = Math.max(0, size - Math.min(bytes, MOST_BYTES));
      const buffer = Buffer.alloc(size - start);
      await file.read(buffer, 0, buffer.length, start);

      const lines = buffer.toString("utf8").split("\n");
      // A read that starts partway into the file starts partway into a line.
      if (start > 0) lines.shift();

      const moments = lines.flatMap(momentOf);
      const reachedBack = moments.length > 0 && moments[0]!.at < since;
      if (start === 0 || reachedBack || bytes >= MOST_BYTES) return moments.filter((moment) => moment.at >= since);
    }
  } finally {
    await file.close();
  }
}

const TIMESTAMP = /"timestamp":"([^"]+)"/;

/**
 * One line of a transcript as a moment. Lines are large and there are many,
 * so only a line that might be the person speaking is parsed in full. For
 * the rest, the time is all that is wanted, and it is picked out directly.
 */
export function momentOf(line: string): Moment[] {
  const stamp = TIMESTAMP.exec(line)?.[1];
  const at = stamp ? Date.parse(stamp) : NaN;
  if (Number.isNaN(at)) return [];

  return [{ at, prompt: line.includes('"type":"user"') && isPrompt(line) }];
}

/** True for something the person typed. A subagent's conversation is recorded alongside, and none of its prompts are yours. */
function isPrompt(line: string): boolean {
  const record = parse(line);
  if (!record || record.type !== "user" || record.isSidechain) return false;

  const text = contentBlocks(record.message?.content)
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("\n")
    .trim();

  return isTypedByPerson(record, text);
}
