import { describe, it, expect, beforeEach, vi } from "vitest";
import { workerCommandEntry, WorkerCommands } from "./workerCommands";
import { list, resetForTests } from "../extensions/registry";

const declared = [{ id: "ping", title: "Ping", hotkey: "Mod+P" }];

describe("workerCommandEntry", () => {
  it("only a declared command becomes an entry, with the manifest's title", () => {
    const e = workerCommandEntry("logger", declared, "ping", () => {})!;
    expect(e).toMatchObject({ id: "logger:ping", label: "Ping", hotkey: "Mod+P" });
    expect(workerCommandEntry("logger", declared, "other", () => {})).toBeNull();
  });

  it("keeps a command whose hotkey has no modifier, without the shortcut", () => {
    const bare = [{ id: "enter", title: "Grab Enter", hotkey: "Enter" }];
    const e = workerCommandEntry("logger", bare, "enter", () => {})!;
    expect(e).toMatchObject({ id: "logger:enter", label: "Grab Enter" });
    expect(e.hotkey).toBeUndefined();
  });
});

describe("WorkerCommands", () => {
  beforeEach(() => resetForTests());

  it("rejects an undeclared id", () => {
    const c = new WorkerCommands("logger", declared, () => {});
    expect(() => c.register("other")).toThrow("command not declared in manifest: other");
  });

  it("registers a declared command whose run sends its id", () => {
    const send = vi.fn();
    new WorkerCommands("logger", declared, send).register("ping");
    const [e] = list("commands");
    expect(e).toMatchObject({ id: "logger:ping", label: "Ping" });
    e.run();
    expect(send).toHaveBeenCalledWith("ping");
  });

  it("rejects a duplicate", () => {
    const c = new WorkerCommands("logger", declared, () => {});
    c.register("ping");
    expect(() => c.register("ping")).toThrow();
  });

  it("unregister removes it, and an unknown id is harmless", () => {
    const c = new WorkerCommands("logger", declared, () => {});
    c.register("ping");
    c.unregister("nope");
    expect(list("commands")).toHaveLength(1);
    c.unregister("ping");
    expect(list("commands")).toHaveLength(0);
  });

  it("stop empties the list and a later register adds nothing", () => {
    const c = new WorkerCommands("logger", declared, () => {});
    c.register("ping");
    c.stop();
    expect(list("commands")).toHaveLength(0);
    c.register("ping");
    expect(list("commands")).toHaveLength(0);
  });
});
