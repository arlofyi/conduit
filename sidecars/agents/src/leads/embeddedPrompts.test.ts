import type { Project } from "@rooms/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  directChatSystemPrompt,
  draftAgentSystemPrompt,
  EMBEDDED_HIRED_TOOLS,
  scheduledPrompt,
  scheduledSystemPrompt,
  setPromptsHost,
  taskHandOffSystemPrompt,
  type Knowledge,
} from "./prompts";

const agent = { id: "a1", kind: "hired", displayName: "Strategist", handle: "strategist" } as Project;
const service = { id: "c1", kind: "connector", displayName: "Sentry", handle: "sentry" } as Project;

const hired: Knowledge = {
  kind: "hired",
  instructions: "Think ahead.",
  notes: "",
  projects: "",
  services: "- Sentry (@sentry): Errors.",
  tasks: "T-1 Todo",
  docs: "Quarterly plan",
};
const connector: Knowledge = { kind: "connector", summary: "Errors.", tools: "" };

/** A parameter of recall, which the schedule prompt names. Not a tool. */
const PARAMETERS = new Set(["as_of"]);

/**
 * Every tool a prompt names: each word shaped like a tool's name, and the two tools whose
 * names are plain words, which are counted only where the prompt presents them as tools.
 */
const toolsNamedIn = (prompt: string) =>
  new Set([
    ...(prompt.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []).filter((word) => !PARAMETERS.has(word)),
    ...(/\brecall searches your memory\b/.test(prompt) ? ["recall"] : []),
    ...(/\bhistory shows what your memory holds\b/.test(prompt) ? ["history"] : []),
  ]);

/** Words that promise what an agent inside Conduit does not have. */
const NOT_IN_CONDUIT = /Conduit Rooms|\brooms?\b|a lead's summary|start_session|message_session|list_sessions|read_session|write_artifact|browser_|artifact|tags? you|@arlo/i;

describe("what a hired agent is told inside Conduit", () => {
  beforeEach(() => setPromptsHost(true));
  afterEach(() => setPromptsHost(false));

  const prompts = () => ({
    chat: directChatSystemPrompt(agent, hired),
    schedule: scheduledSystemPrompt(agent, hired),
    task: taskHandOffSystemPrompt(agent, hired),
  });

  it("names every tool it can be offered, and no other", () => {
    expect(toolsNamedIn(prompts().chat)).toEqual(new Set(EMBEDDED_HIRED_TOOLS));
  });

  it("names no tool it is not offered when woken by a schedule or handed a task", () => {
    const offered = new Set<string>(EMBEDDED_HIRED_TOOLS);
    for (const prompt of [prompts().schedule, prompts().task]) {
      for (const tool of toolsNamedIn(prompt)) expect(offered).toContain(tool);
    }
  });

  it("says nothing of rooms, of sessions it could start, or of pages", () => {
    for (const prompt of Object.values(prompts())) expect(prompt).not.toMatch(NOT_IN_CONDUIT);
    expect(scheduledPrompt(agent, { title: "Daily", prompt: "Look." }, [], new Date(0))).not.toMatch(NOT_IN_CONDUIT);
  });

  it("says where it is and that it cannot reach a session", () => {
    expect(prompts().chat).toContain("You are in Conduit,");
    expect(prompts().chat).toMatch(/You cannot start one, see one, read what one wrote, or send one anything/);
    expect(prompts().chat).toMatch(/ask_lead puts one question to a project's Lead/);
  });

  it("is told on a schedule that it can reach the Leads and have briefs written", () => {
    // A Project Manager on a schedule once reported it could not reach any Lead while holding all three.
    const schedule = prompts().schedule;
    for (const tool of ["ask_lead", "read_brief", "write_briefs"]) expect(schedule).toContain(tool);
    expect(schedule).toMatch(/reach every project's Lead from here, schedule or not/);
  });

  it("is not handed the titles of docs no tool of its can read", () => {
    expect(prompts().chat).not.toContain("Quarterly plan");
    expect(prompts().chat).toContain("T-1 Todo");
  });

  it("lists the connected services without saying it can ask them", () => {
    expect(prompts().chat).toContain("- Sentry (@sentry): Errors.");
    expect(prompts().chat).toMatch(/You cannot ask one yourself/);
  });

  it("drafts a new agent's instructions from what an agent can do there", () => {
    expect(draftAgentSystemPrompt()).toMatch(/cannot read code, change a file, start or reach a coding session/);
    expect(draftAgentSystemPrompt()).not.toMatch(/start agent sessions that do work in a repo/);
  });
});

describe("what a connected service is told inside Conduit", () => {
  beforeEach(() => setPromptsHost(true));
  afterEach(() => setPromptsHost(false));

  it("names no app tool at all: it has only its service's own", () => {
    const prompt = directChatSystemPrompt(service, connector);

    expect(toolsNamedIn(prompt)).toEqual(new Set());
    expect(prompt).not.toMatch(NOT_IN_CONDUIT);
    expect(prompt).toContain("You are in Conduit,");
  });
});

describe("outside Conduit", () => {
  it("is told what Rooms tells it, unchanged", () => {
    const prompt = directChatSystemPrompt(agent, hired);

    expect(prompt).toContain("You are in Conduit Rooms,");
    expect(prompt).toContain("ask_lead");
    expect(prompt).toContain("write_artifact");
    expect(prompt).toContain("Quarterly plan");
    expect(draftAgentSystemPrompt()).toMatch(/start agent sessions that do work in a repo/);
  });
});
