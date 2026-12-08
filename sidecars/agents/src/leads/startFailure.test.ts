import { describe, expect, it } from "vitest";
import { failureFromError } from "./agentSdkRuntime";

describe("why a wake could not start, in words", () => {
  it("names the Claude Code version that is too old and the one that is needed", () => {
    const sdk =
      "This Claude Code (version 2.1.325) is too old to read MCP servers over stdin, which is how this SDK sends them by default, so the session was ended and no further prompt was sent. Update the Claude Code you start through pathToClaudeCodeExecutable or spawnClaudeCodeProcess to 2.1.326 or newer, stop setting those options to use the bundled one, or set mcpServersDelivery: 'argv'";
    expect(failureFromError(new Error(sdk))).toEqual({
      code: "runtime_error",
      message: "Claude Code 2.1.325 is too old for this. Update Claude Code to 2.1.326 or newer, then try again.",
    });
  });

  it("still says so when the versions cannot be read out of the message", () => {
    expect(failureFromError(new Error("This Claude Code is too old to read MCP servers over stdin")).message).toBe(
      "Claude Code is too old for this. Update Claude Code, then try again.",
    );
  });

  it("keeps its one sentence for anything else", () => {
    expect(failureFromError(new Error("spawn ENOENT")).message).toBe("The lead could not start.");
    expect(failureFromError("boom").message).toBe("The lead could not start.");
  });
});
