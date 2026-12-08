import {
  CADENCE_MAX_MINUTES,
  CADENCE_MIN_MINUTES,
  EVERY_DAY,
  PERSONA_MAX_LENGTH,
  SCHEDULE_PROMPT_MAX_LENGTH,
  SCHEDULE_TITLE_MAX_LENGTH,
  WORKDAYS,
  type Cadence,
  type Project,
  type ScheduleDraft,
} from "@rooms/shared";
import {
  DRAFT_INSTRUCTIONS_HEADING,
  DRAFT_PERSONA_HEADING,
  DRAFT_SCHEDULE_HEADING,
  draftAgentPrompt,
  draftAgentSystemPrompt,
} from "./prompts";
import { collectText, NO_ACCESS, type LeadRuntime } from "./runtime";

export interface AgentDraft {
  instructions: string;
  persona: string;
  /** Null when the job is only answering when asked, or when what came back could not be read as a schedule. */
  schedule: ScheduleDraft | null;
}

/** Nobody is hired yet, so the draft is written by a stand-in with no tools at all. */
const DRAFTER: Project = {
  id: "drafter",
  kind: "hired",
  handle: "drafter",
  displayName: "Drafter",
  repoPath: null,
  productId: null,
  color: "",
};

/**
 * Drafts a new agent from its name and what you want it for: instructions,
 * a persona, and a schedule when the job is one done on a clock. You edit
 * all of it before hiring, so nothing here is stored.
 */
export async function draftAgent(runtime: LeadRuntime, name: string, briefing: string): Promise<AgentDraft> {
  const wake = runtime.wake({
    project: DRAFTER,
    reason: "refresh_brief",
    systemPrompt: draftAgentSystemPrompt(),
    prompt: draftAgentPrompt(name, briefing),
    // Writing a few short documents needs no lookups.
    access: NO_ACCESS,
    limits: { effort: "quick", firstTextTimeoutMs: 45_000 },
  });

  return parseDraft(await collectText(wake));
}

/** Splits the reply at its headings. Exported for tests. */
export function parseDraft(text: string): AgentDraft {
  const instructionsAt = text.indexOf(DRAFT_INSTRUCTIONS_HEADING);
  const personaAt = text.indexOf(DRAFT_PERSONA_HEADING);
  const scheduleAt = text.indexOf(DRAFT_SCHEDULE_HEADING, personaAt);

  if (instructionsAt === -1 || personaAt === -1 || personaAt < instructionsAt) {
    throw new Error("The draft did not come back in the expected shape.");
  }

  // The schedule is the optional part. Without its heading the persona runs to the end.
  const personaEnd = scheduleAt === -1 ? text.length : scheduleAt;

  return {
    instructions: text.slice(instructionsAt + DRAFT_INSTRUCTIONS_HEADING.length, personaAt).trim(),
    persona: text
      .slice(personaAt + DRAFT_PERSONA_HEADING.length, personaEnd)
      .trim()
      .slice(0, PERSONA_MAX_LENGTH),
    schedule: scheduleAt === -1 ? null : parseSchedule(text.slice(scheduleAt + DRAFT_SCHEDULE_HEADING.length)),
  };
}

/** Reads the three lines of a drafted schedule. Anything that does not fit is no schedule: you can still add one by hand. */
function parseSchedule(text: string): ScheduleDraft | null {
  const line = (label: string) => new RegExp(`^${label}:\\s*(.+)$`, "im").exec(text)?.[1]?.trim();
  const title = line("Title");
  const cadence = parseCadence(line("When") ?? "");
  // "Do" is the last of the three and may run over several lines.
  const prompt = /^Do:\s*([\s\S]+)$/im.exec(text)?.[1]?.trim();

  if (!title || !cadence || !prompt) return null;
  return { title: title.slice(0, SCHEDULE_TITLE_MAX_LENGTH), prompt: prompt.slice(0, SCHEDULE_PROMPT_MAX_LENGTH), cadence };
}

/** "daily 09:00", "weekdays 18:30", "every 4 hours", "every 30 minutes". Exported for tests. */
export function parseCadence(when: string): Cadence | null {
  const daily = /^(daily|weekdays)\s+(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)$/i.exec(when.trim());
  if (daily) {
    const time = `${daily[2]!.padStart(2, "0")}:${daily[3]}`;
    return { kind: "daily", time, weekdays: daily[1]!.toLowerCase() === "weekdays" ? WORKDAYS : EVERY_DAY };
  }

  const every = /^every\s+(\d+)\s+(minute|hour|day)s?$/i.exec(when.trim());
  if (!every) return null;

  const minutes = Number(every[1]) * { minute: 1, hour: 60, day: 1440 }[every[2]!.toLowerCase() as "minute" | "hour" | "day"];
  return { kind: "every", minutes: Math.min(Math.max(minutes, CADENCE_MIN_MINUTES), CADENCE_MAX_MINUTES) };
}
