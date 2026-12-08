import { describe, expect, it } from "vitest";
import type { WakeAccess } from "./runtime";
import { resultsIn, stepAfterResult, stepOf } from "./stepOf";

const oneRepo: WakeAccess = { kind: "repo", roots: ["/work/arlo"], maxReads: 8 };
const product: WakeAccess = { kind: "repo", roots: ["/work/arlo", "/work/arlo-desktop"], maxReads: 8 };
const web: WakeAccess = { kind: "web", maxCalls: 8 };

describe("stepOf", () => {
  it("gives a file from the repo's root", () => {
    expect(stepOf("Read", { file_path: "/work/arlo/src/main.ts" }, oneRepo)).toEqual({ kind: "read", subject: "src/main.ts" });
  });

  it("names the repo when there are several to read from", () => {
    expect(stepOf("Read", { file_path: "/work/arlo-desktop/package.json" }, product)).toEqual({
      kind: "read",
      subject: "arlo-desktop/package.json",
    });
  });

  it("keeps what was searched for, and where", () => {
    expect(stepOf("Grep", { pattern: "TODO", path: "/work/arlo/src" }, oneRepo)).toEqual({
      kind: "search",
      subject: "TODO",
      where: "src",
    });
    expect(stepOf("Glob", { pattern: "**/*.md" }, oneRepo)).toEqual({ kind: "find", subject: "**/*.md" });
  });

  it("keeps a web search by its query and a page by its site", () => {
    expect(stepOf("WebSearch", { query: "tauri sidecar" }, web)).toEqual({ kind: "web_search", subject: "tauri sidecar" });
    expect(stepOf("WebFetch", { url: "https://tauri.app/develop/sidecar/" }, web)).toEqual({
      kind: "web_page",
      subject: "tauri.app",
    });
  });

  it("does not fall over on a call with nothing in it", () => {
    expect(stepOf("Read", null, oneRepo)).toEqual({ kind: "read", subject: "" });
    expect(stepOf("Mystery", {}, web)).toEqual({ kind: "other", subject: "Mystery" });
  });

  it("says a service's tool as words, without the service's name in front", () => {
    const linear: WakeAccess = { kind: "service", name: "linear", url: "https://mcp.linear.app/mcp", transport: "http", headers: {}, tools: ["create_issue"], maxCalls: 12 };

    expect(stepOf("mcp__linear__create_issue", { title: "Fix login" }, linear)).toEqual({ kind: "tool", subject: "create issue" });
  });
});

describe("a Lead's calls to Conduit", () => {
  it("shows a started session by the name it was given", () => {
    expect(stepOf("mcp__conduit-fleet__fleet_spawn", { name: "fix-auth", task: "..." }, oneRepo)).toEqual({
      kind: "start_session",
      subject: "this project",
      label: "fix-auth",
    });
  });

  it("shows work sent to a session", () => {
    expect(stepOf("mcp__conduit-fleet__fleet_send", { id: "s9", text: "..." }, oneRepo)).toMatchObject({
      kind: "message_session",
      label: "s9",
      sessionId: "s9",
    });
  });

  it("keeps no id that is not shaped like one", () => {
    const step = stepOf("mcp__conduit-fleet__fleet_send", { id: "the auth one", text: "..." }, oneRepo);

    expect(step.sessionId).toBeUndefined();
  });

  describe("once Conduit has answered", () => {
    const spawn = "mcp__conduit-fleet__fleet_spawn";
    const shown = stepOf(spawn, { name: "fix-auth", task: "..." }, oneRepo);

    it("a started session gains Conduit's id and the name Conduit gave it", () => {
      const answer = JSON.stringify({ id: "a1b2-c3", name: "fix-auth 2", branch: null, worktreePath: null });

      expect(stepAfterResult(spawn, shown, answer)).toEqual({
        kind: "start_session",
        subject: "this project",
        label: "fix-auth 2",
        sessionId: "a1b2-c3",
      });
    });

    it("a refusal in words changes nothing", () => {
      expect(stepAfterResult(spawn, shown, "worker-cap-reached")).toBeNull();
      expect(stepAfterResult(spawn, shown, '"text"')).toBeNull();
      expect(stepAfterResult(spawn, shown, JSON.stringify({ id: "has spaces" }))).toBeNull();
      expect(stepAfterResult(spawn, shown, JSON.stringify({ name: "no id" }))).toBeNull();
    });

    it("no other tool's result changes its step", () => {
      const listed = stepOf("mcp__conduit-fleet__fleet_list", {}, oneRepo);

      expect(stepAfterResult("mcp__conduit-fleet__fleet_list", listed, JSON.stringify({ id: "s1" }))).toBeNull();
      expect(stepAfterResult("Read", { kind: "read", subject: "a.ts" }, JSON.stringify({ id: "s1" }))).toBeNull();
    });
  });

  describe("reading a tool's result out of what the SDK hands back", () => {
    const user = (content: unknown, parent: string | null = null) => ({
      type: "user",
      parent_tool_use_id: parent,
      message: { role: "user", content },
    });

    it("joins the text parts of a result", () => {
      const message = user([
        { type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: '{"id":' }, { type: "text", text: '"s1"}' }] },
      ]);

      expect(resultsIn(message)).toEqual([{ toolUseId: "t1", text: '{"id":"s1"}' }]);
    });

    it("takes a result given as plain text", () => {
      expect(resultsIn(user([{ type: "tool_result", tool_use_id: "t1", content: "done" }]))).toEqual([
        { toolUseId: "t1", text: "done" },
      ]);
    });

    it("leaves out a failed call, a subagent's result, and anything it does not know", () => {
      expect(resultsIn(user([{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "no" }]))).toEqual([]);
      expect(resultsIn(user([{ type: "tool_result", tool_use_id: "t1", content: "x" }], "parent"))).toEqual([]);
      expect(resultsIn(user("just words"))).toEqual([]);
      expect(resultsIn({ type: "assistant", parent_tool_use_id: null, message: { content: [] } })).toEqual([]);
      expect(resultsIn(null)).toEqual([]);
    });
  });

  it("names the others in words", () => {
    expect(stepOf("mcp__conduit-fleet__fleet_list", {}, oneRepo)).toEqual({ kind: "sessions", subject: "this project" });
    expect(stepOf("mcp__conduit-fleet__fleet_peek", { id: "s9" }, oneRepo)).toEqual({ kind: "tool", subject: "peek" });
    expect(stepOf("mcp__conduit-fleet__task_list", {}, oneRepo)).toEqual({ kind: "tool", subject: "task list" });
  });
});

