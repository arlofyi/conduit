import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Terminals } from "../terminal";
import { createSessionScreens, ScreenMoved } from "./live";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", `${name}.txt`), "utf8");

/** A terminal that shows one screen after another, and remembers what was typed into it. */
function terminalShowing(...screens: string[]) {
  const typed: string[] = [];
  let showing = 0;

  const terminals: Terminals = {
    read: async () => ({ running: true, cols: 160, rows: 45, cursor: { x: 0, y: 0 }, screen: screens[Math.min(showing, screens.length - 1)]! }),
    sendMessage: async () => undefined,
    sendInput: async (_session, data) => {
      typed.push(data);
      showing += 1;
    },
  };
  return { screens: createSessionScreens(terminals), typed };
}

const DOWN = "\x1b[B";
const UP = "\x1b[A";
const SHIFT_TAB = "\x1b[Z";

const footer = (words: string) => `output\n${"─".repeat(40)}\n❯ \n${"─".repeat(40)}\n  ${words}`;

describe("answering a prompt", () => {
  it("moves the terminal's cursor to the option and presses Enter", async () => {
    const { screens, typed } = terminalShowing(fixture("perm"));
    await screens.answer("s1", { option: 3, label: "No" });

    expect(typed).toEqual([DOWN.repeat(3), "\r"]);
  });

  it("presses only Enter for the option the cursor is already on", async () => {
    const { screens, typed } = terminalShowing(fixture("perm"));
    await screens.answer("s1", { option: 0, label: "Yes" });

    expect(typed).toEqual(["\r"]);
  });

  it("types your own words on an option that takes them, then presses Enter", async () => {
    const { screens, typed } = terminalShowing(fixture("ask1"));
    await screens.answer("s1", { option: 3, label: "Type something.", text: " Purple " });

    expect(typed).toEqual([DOWN.repeat(3), "Purple", "\r"]);
  });

  it("sends nothing when the prompt is no longer the one you were shown", async () => {
    const { screens, typed } = terminalShowing(fixture("ask1"));

    await expect(screens.answer("s1", { option: 3, label: "No" })).rejects.toBeInstanceOf(ScreenMoved);
    await expect(screens.answer("s1", { option: 3, label: "Type something." })).rejects.toThrow("needs you to write");
    expect(typed).toEqual([]);
  });

  it("moves up when the cursor is below the option", async () => {
    const below = fixture("perm").replace(" ❯ 1. Yes", "   1. Yes").replace("   4. No", " ❯ 4. No");
    const { screens, typed } = terminalShowing(below);
    await screens.answer("s1", { option: 1, label: (await screens.live("s1")).prompt!.options[1]!.label });

    expect(typed).toEqual([UP.repeat(2), "\r"]);
  });
});

describe("changing the mode", () => {
  it("presses Shift+Tab until the terminal shows the mode asked for", async () => {
    const { screens, typed } = terminalShowing(footer("⏸ manual mode on"), footer("⏵⏵ accept edits on (shift+tab to cycle)"), footer("⏸ plan mode on (shift+tab to cycle)"));

    expect(await screens.setMode("s1", "plan")).toBe("plan");
    expect(typed).toEqual([SHIFT_TAB, SHIFT_TAB]);
  });

  it("presses nothing when it is already in that mode", async () => {
    const { screens, typed } = terminalShowing(footer("⏵⏵ auto mode on (shift+tab to cycle)"));

    expect(await screens.setMode("s1", "auto")).toBe("auto");
    expect(typed).toEqual([]);
  });

  it("gives up on a mode the session never comes round to", async () => {
    const { screens } = terminalShowing(footer("⏸ manual mode on"), footer("⏵⏵ accept edits on"), footer("⏸ plan mode on"), footer("⏸ manual mode on"), footer("⏵⏵ accept edits on"), footer("⏸ plan mode on"), footer("⏸ manual mode on"));

    await expect(screens.setMode("s1", "bypassPermissions")).rejects.toThrow("does not offer that mode");
  });

  it("is refused while a prompt is up, when the screen shows no mode", async () => {
    const { screens, typed } = terminalShowing(fixture("perm"));

    await expect(screens.setMode("s1", "plan")).rejects.toBeInstanceOf(ScreenMoved);
    expect(typed).toEqual([]);
  });
});
