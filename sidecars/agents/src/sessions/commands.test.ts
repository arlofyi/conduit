import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionCommands } from "./commands";

let folder: string;

function write(path: string, text: string) {
  mkdirSync(join(folder, path, ".."), { recursive: true });
  writeFileSync(join(folder, path), text);
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "rooms-commands-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const named = async (name: string) => (await sessionCommands(folder)).find((command) => command.name === name);

describe("the commands a session takes", () => {
  it("include the built-in ones, and say which open a picker", async () => {
    write(".claude/skills/.keep", "");

    expect(await named("compact")).toMatchObject({ source: "built-in", argumentHint: "[instructions]", opensDialog: false });
    expect(await named("model")).toMatchObject({ source: "built-in", opensDialog: true });
  });

  it("include the project's skills and commands, named as the session names them", async () => {
    write(".claude/skills/deploy/SKILL.md", "---\ndescription: Ship it to staging\nargument-hint: [env]\n---\nSteps.");
    write(".claude/commands/frontend/component.md", "Make a component.\n");
    write(".claude/skills/hidden/SKILL.md", "---\nuser-invocable: false\n---\nFor the model only.");

    expect(await named("deploy")).toMatchObject({ source: "project", description: "Ship it to staging", argumentHint: "[env]" });
    expect(await named("frontend:component")).toMatchObject({ source: "project", description: "Make a component." });
    expect(await named("hidden")).toBeUndefined();
  });

  it("read a description written as a block", async () => {
    write(".claude/skills/review/SKILL.md", "---\nname: look-over\ndescription: >\n  Read the diff\n  and say what is wrong.\n---\n");

    expect(await named("look-over")).toMatchObject({ description: "Read the diff and say what is wrong." });
  });
});
