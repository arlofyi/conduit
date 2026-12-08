import { describe, it, expect } from "vitest";
import { workerCommandEntry } from "./workerCommands";

describe("workerCommandEntry", () => {
  it("only a declared command becomes an entry, with the manifest's title", () => {
    const declared = [{ id: "ping", title: "Ping", hotkey: "Mod+P" }];
    const e = workerCommandEntry("logger", declared, "ping", () => {})!;
    expect(e).toMatchObject({ id: "logger:ping", label: "Ping", hotkey: "Mod+P" });
    expect(workerCommandEntry("logger", declared, "other", () => {})).toBeNull();
  });
});
