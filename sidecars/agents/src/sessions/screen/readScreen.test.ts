import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readMode, readPrompt, screenLines } from "./readScreen";

// Real screens of Claude Code 2.1.325, 160 columns wide, with paths and names changed.
const screen = (name: string) => screenLines(readFileSync(join(import.meta.dirname, "fixtures", `${name}.txt`), "utf8"), 45);
const prompt = (name: string) => readPrompt(screen(name), 160)!;

describe("a permission prompt", () => {
  const read = prompt("perm");

  it("is read as a title, what it says, the command and the question", () => {
    expect(read).toMatchObject({
      title: "Bash command",
      detail: ['Tip: auto mode handles these prompts for you — choose "switch to auto mode" below', "Create empty file made-by-test.txt"],
      code: "touch made-by-test.txt",
      question: "Do you want to proceed?",
      hint: "Esc to cancel · Tab to amend",
      steps: [],
    });
  });

  it("has its options in order, with the one under the cursor marked", () => {
    expect(read.options.map((option) => [option.key, option.label, option.selected])).toEqual([
      ["1", "Yes", true],
      ["2", expect.stringMatching(/^Yes, and always allow access to \/Users\/ana\/code\/\S+ from this project$/), false],
      ["3", "Yes, and switch to auto mode · auto mode handles these prompts for you", false],
      ["4", "No", false],
    ]);
  });
});

describe("a question with choices", () => {
  it("keeps each choice with its description, and the choices that follow the rule", () => {
    const read = prompt("ask1");

    expect(read.question).toBe("Which color do you prefer?");
    expect(read.steps).toEqual([{ label: "Color", done: false }, { label: "Toppings", done: false }, { label: "Submit", done: false }]);
    expect(read.options.map((option) => [option.key, option.label, option.description, option.takesText])).toEqual([
      ["1", "Red", "Warm and loud", false],
      ["2", "Blue", "Calm", false],
      ["3", "Green", "Fresh", false],
      ["4", "Type something.", null, true],
      ["5", "Chat about this", null, false],
    ]);
    expect(read.hint).toBe("Enter to select · Tab/Arrow keys to navigate · Esc to cancel");
  });

  it("reads tick boxes, and the row that submits them, in a choose-several question", () => {
    const read = prompt("ask2");

    expect(read.steps[0]).toEqual({ label: "Color", done: true });
    expect(read.options.map((option) => [option.key, option.label, option.checked])).toEqual([
      ["1", "Cheese", false],
      ["2", "Olives", false],
      ["3", "Mushrooms", false],
      ["4", "Type something", false],
      [null, "Submit", null],
      ["5", "Chat about this", null],
    ]);
  });

  it("reads the review of the answers before they are sent", () => {
    const read = prompt("ask3");

    expect(read).toMatchObject({ title: "Review your answers", question: "Ready to submit your answers?" });
    expect(read.detail).toEqual(["● Which color do you prefer?", "→ Blue", "● Which toppings do you want?", "→ Cheese, Mushrooms"]);
    expect(read.options.map((option) => option.label)).toEqual(["Submit answers", "Cancel"]);
  });
});

describe("a plan to approve", () => {
  it("shows the plan as written, and does not take its numbered lines for options", () => {
    const read = prompt("plan");

    expect(read.title).toBe("Ready to code?");
    expect(read.code).toContain("1. Read note.txt, then append one new line");
    expect(read.question).toBe("Claude has written up a plan and is ready to execute. Would you like to proceed?");
    expect(read.options.map((option) => [option.label, option.description, option.takesText])).toEqual([
      ["Yes, and use auto mode", null, false],
      ["Yes, manually approve edits", null, false],
      ["Tell Claude what to change", "shift+tab to approve with this feedback", true],
    ]);
  });
});

describe("a screen with no prompt on it", () => {
  const idle = ["output", "─".repeat(40), "❯ Try \"how do I log an error?\"", "─".repeat(40), "  Personal | @ana | Fable 5.2", "  ⏵⏵ accept edits on (shift+tab to cycle)"];

  it("is not taken for one because the message box starts with the cursor mark", () => {
    expect(readPrompt(idle, 160)).toBeNull();
    expect(readPrompt(["just output", "more output"], 160)).toBeNull();
  });

  it("says the mode at its foot", () => {
    expect(readMode(idle)).toBe("acceptEdits");
    expect(readMode(["  ⏸ manual mode on"])).toBe("default");
    expect(readMode(["  ⏸ plan mode on (shift+tab to cycle)"])).toBe("plan");
    expect(readMode(["  ⏵⏵ auto mode on (shift+tab to cycle)"])).toBe("auto");
    expect(readMode(["  ⏵⏵ bypass permissions on"])).toBe("bypassPermissions");
  });

  it("says no mode while a prompt covers the foot of the screen", () => {
    expect(readMode(screen("perm"))).toBeNull();
  });
});

describe("a question asked on its own", () => {
  it("is headed by its name, without the tick box drawn beside it", () => {
    const lone = ["─".repeat(40), "☐ Name", "What should the file be called?", "❯ 1. alpha.txt", "  2. beta.txt", "Enter to select"];
    expect(readPrompt(lone, 160)).toMatchObject({ title: "Name", question: "What should the file be called?" });
  });
});

describe("a list with no numbers", () => {
  it("is read by where its rows sit", () => {
    const trust = ["─".repeat(40), " Accessing workspace:", " Is this a project you trust?", " ❯ No, exit", "   Yes, I trust this folder", " Enter to confirm · Esc to cancel"];

    expect(readPrompt(trust, 160)).toMatchObject({
      title: "Accessing workspace:",
      question: "Is this a project you trust?",
      options: [{ label: "No, exit", selected: true, key: null }, { label: "Yes, I trust this folder", selected: false }],
      hint: "Enter to confirm · Esc to cancel",
    });
  });
});
