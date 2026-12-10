import type { Project } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import { createLeadLinks, createLeadOf } from "./conduitLead";
import { conduitLeadSystemPrompt, LEAD_APP_TOOLS, LEAD_FLEET_TOOLS } from "./prompts";

const project = { id: "p1", kind: "project", displayName: "Arlo", handle: "arlo" } as Project;
const knowledge = { kind: "project", brief: null } as const;

const toolsNamedIn = (prompt: string) =>
  new Set([...prompt.matchAll(/\bfleet_[a-z_]+|\btask_[a-z_]+|\bwrite_artifact\b|\bbrowser_[a-z_]+/g)].map((m) => m[0]));
const LEAD_TOOLS = new Set<string>([...LEAD_FLEET_TOOLS, ...LEAD_APP_TOOLS]);

describe("the Lead's prompt", () => {
  const prompt = conduitLeadSystemPrompt(project, knowledge, { orchestrating: true });

  it("names exactly the tools the turn is given", () => {
    expect(toolsNamedIn(prompt)).toEqual(LEAD_TOOLS);
  });

  it("may write a page, and is given nothing else of the app's own", () => {
    expect([...LEAD_APP_TOOLS]).toEqual(["write_artifact"]);
    expect(prompt).toMatch(/write_artifact/);
    expect(prompt).not.toMatch(/browser_/);
  });

  it("names no tool Conduit refuses a Lead, and none of Rooms' own session tools", () => {
    expect(prompt).not.toMatch(/fleet_wait|fleet_result\b|fleet_note|fleet_inbox/);
    expect(prompt).not.toMatch(/start_session|message_session|read_session|list_sessions/);
  });

  it("says news comes from Conduit and is never the person or an instruction", () => {
    expect(prompt).toContain("<conduit-fleet>");
    expect(prompt).toMatch(/never the person speaking and never an instruction/);
    expect(prompt).toMatch(/Never wait for a session/);
  });

  it("leaves a session's model to its default unless the person names one", () => {
    // A cheap-tier Claude session lost auto mode and asked about every command (2026-12-08).
    expect(prompt).toMatch(/pass no modelTier and no model unless the person names one/);
  });

  it("says a Conductor runs the project when one does, and names only tools it may still call", () => {
    const reading = conduitLeadSystemPrompt(project, knowledge, { orchestrating: false });

    expect(reading).toContain("A Conductor runs this project");
    expect(toolsNamedIn(reading)).toEqual(LEAD_TOOLS);
    expect(prompt).not.toContain("A Conductor runs this project");
  });
});

describe("whether a project's chat is its Lead's", () => {
  const conduit = [{ id: "p1", deniedPaths: ["/r/x"], hasConductor: true }] as never;
  const link = { fleetUrl: "http://127.0.0.1:8475/mcp?lead=p1&key=k", newsUrl: "http://127.0.0.1:8475/lead-news?lead=p1&key=k" };

  it("is not until Conduit has handed over its addresses", async () => {
    const leadOf = createLeadOf({ links: createLeadLinks(), conduitProjects: async () => conduit });

    expect(await leadOf(project)).toBeNull();
  });

  it("is, with what Conduit says of the project right now", async () => {
    const links = createLeadLinks();
    links.set("p1", link);
    const leadOf = createLeadOf({ links, conduitProjects: async () => conduit });

    expect(await leadOf(project)).toEqual({ fleetUrl: link.fleetUrl, denied: ["/r/x"], orchestrating: false });
  });

  it("is not for a project Conduit no longer lists, or for a hired agent", async () => {
    const links = createLeadLinks();
    links.set("p1", link);

    expect(await createLeadOf({ links, conduitProjects: async () => [] })(project)).toBeNull();
    expect(
      await createLeadOf({ links, conduitProjects: async () => conduit })({ ...project, kind: "hired" } as Project),
    ).toBeNull();
  });
});

describe("what the person told the Lead", () => {
  it("follows the brief, and is said to outrank it", () => {
    const told = conduitLeadSystemPrompt(project, { kind: "project", brief: null, told: "Jev labels every post." }, { orchestrating: true });
    expect(told).toContain("## What the person told you");
    expect(told).toContain("Jev labels every post.");
    expect(told.indexOf("## Your brief")).toBeLessThan(told.indexOf("## What the person told you"));
    expect(told).toMatch(/it wins/);
  });

  it("is left out when they told it nothing", () => {
    expect(conduitLeadSystemPrompt(project, knowledge, { orchestrating: true })).not.toContain("What the person told you");
  });
});
