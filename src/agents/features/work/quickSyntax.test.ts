import { YOU } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import { parseQuickAdd, toCreateRequest, type QuickAddContext } from "./quickSyntax";

const context: QuickAddContext = {
  owners: new Map([["cto", "agent_cto"], ["arlo", "proj_arlo"]]),
  projects: new Map([["arlo", "proj_arlo"]]),
  today: "2026-11-25",
};

const parse = (line: string) => parseQuickAdd(line, context);

describe("parseQuickAdd", () => {
  it("reads a whole line", () => {
    const parsed = parse("Fix login redirect !high @cto #arlo due:fri +auth");

    expect(parsed.title).toBe("Fix login redirect");
    expect(parsed.unknown).toEqual([]);
    expect(toCreateRequest(parsed)).toEqual({
      title: "Fix login redirect",
      priority: "high",
      assignee: "agent_cto",
      projectId: "proj_arlo",
      dueOn: "2026-11-27",
      labels: ["auth"],
    });
  });

  it("takes @me as you", () => {
    expect(toCreateRequest(parse("Review the plan @me")).assignee).toBe(YOU);
  });

  it("reads tokens anywhere in the line and keeps the title's words in order", () => {
    expect(parse("!urgent Ship #arlo the fix").title).toBe("Ship the fix");
  });

  it("lets the last word of a kind win, and collects labels", () => {
    const request = toCreateRequest(parse("Tidy !low !high +ui +ui +docs"));
    expect(request.priority).toBe("high");
    expect(request.labels).toEqual(["ui", "docs"]);
  });

  it("leaves a word that names nothing in the title, and says so", () => {
    const parsed = parse("Ask @nobody about #nowhere due:someday !soon");
    expect(parsed.title).toBe("Ask @nobody about #nowhere due:someday !soon");
    expect(parsed.unknown).toEqual(["@nobody", "#nowhere", "due:someday", "!soon"]);
    expect(parsed.tokens).toEqual([]);
  });

  it("does not mistake ordinary writing for a token", () => {
    const parsed = parse("Port C# code + tests, 50% done !");
    expect(parsed.title).toBe("Port C# code + tests, 50% done !");
    expect(parsed.unknown).toEqual([]);
  });

  it("lays what was typed over what the column already implies", () => {
    const request = toCreateRequest(parse("Write docs !low"), { status: "doing", priority: "high" });
    expect(request).toEqual({ title: "Write docs", status: "doing", priority: "low" });
  });
});
