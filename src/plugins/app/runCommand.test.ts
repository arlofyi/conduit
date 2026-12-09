import { describe, expect, it, vi } from "vitest";
import { commandFailedLine, runCommand } from "./runCommand";

describe("runCommand", () => {
  it("runs the command and says nothing when it works", async () => {
    const onError = vi.fn();
    const run = vi.fn(() => Promise.resolve(1));
    runCommand(run, onError);
    await Promise.resolve();
    expect(run).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports a command that throws, without throwing itself", () => {
    const onError = vi.fn();
    const boom = new Error("boom");
    expect(() => runCommand(() => { throw boom; }, onError)).not.toThrow();
    expect(onError).toHaveBeenCalledWith(boom);
  });

  it("reports a command whose promise rejects", async () => {
    const onError = vi.fn();
    const boom = new Error("later");
    runCommand(() => Promise.reject(boom), onError);
    await new Promise((r) => setTimeout(r, 0));
    expect(onError).toHaveBeenCalledExactlyOnceWith(boom);
  });

  it("is not confused by a non-promise return value", () => {
    const onError = vi.fn();
    runCommand(() => ({ then: 3 }), onError);
    runCommand(() => null, onError);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("commandFailedLine", () => {
  it("names the command and the reason on one line", () => {
    expect(commandFailedLine("Hello: count", new Error("data is\n too large"))).toBe('"Hello: count" did not finish: data is too large');
    expect(commandFailedLine("Hello", "")).toBe('"Hello" did not finish.');
  });
});
