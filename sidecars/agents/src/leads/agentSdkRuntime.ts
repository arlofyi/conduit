import {
  createSdkMcpServer,
  query,
  tool,
  type HookCallback,
  type McpServerConfig,
  type Options,
  type SDKAssistantMessageError,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { newId, type LeadFailure, type ReplyStep } from "@rooms/shared";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  allowingAppTools,
  allowingOutside,
  createRepoGuard,
  createServiceGuard,
  createWebGuard,
  READ_TOOLS,
  serviceToolName,
  WEB_TOOLS,
  preferring,
  type ToolGuard,
} from "./repoGuard";
import { resultsIn, stepAfterResult, stepOf } from "./stepOf";
import {
  APP_TOOL_CALLS,
  type AppTool,
  type LeadRuntime,
  type Wake,
  type WakeAccess,
  type WakeEvent,
  type WakeRequest,
} from "./runtime";

/** The one place the lead model is named. Model names never reach the screen. */
const LEAD_MODEL = "claude-opus-5-5";

const SDK_EFFORT = { quick: "low", thorough: "medium" } as const;

/**
 * Where a wake with no repo runs. It is an empty folder, so even if a file
 * tool were somehow offered there would be nothing in it to read.
 */
const EMPTY_WORKDIR = join(tmpdir(), "conduit-rooms-no-repo");

interface Sandbox {
  cwd: string;
  /** The built-in tools offered. */
  tools: string[];
  /** Tools that would ask before running, approved here because nobody is there to ask. The guard limits them. */
  allowedTools: string[];
  guard: ToolGuard;
  budget: number;
  /** Outside tool servers this wake talks to. Only a connector has one: its own service. */
  servers: Record<string, McpServerConfig>;
}

/** The tools, the folder and the guard that go with each kind of access. One place, so they cannot disagree. */
function sandboxFor(access: WakeAccess): Sandbox {
  if (access.kind === "repo") {
    return {
      cwd: access.roots[0],
      tools: [...READ_TOOLS],
      // Reads inside the working folder need no approval. Nothing is pre-approved beyond that.
      allowedTools: [],
      guard: createRepoGuard(access.roots, access.maxReads, access.denied),
      budget: access.maxReads,
      servers: {},
    };
  }

  mkdirSync(EMPTY_WORKDIR, { recursive: true });

  if (access.kind === "service") {
    const names = access.tools.map((tool) => serviceToolName(access.name, tool));
    return {
      cwd: EMPTY_WORKDIR,
      tools: [],
      allowedTools: names,
      guard: createServiceGuard(names, access.maxCalls),
      budget: access.maxCalls,
      servers: {
        // alwaysLoad puts the service's tools in front of the model from its first word, instead of behind a search.
        [access.name]: { type: access.transport, url: access.url, headers: access.headers, alwaysLoad: true },
      },
    };
  }

  return {
    cwd: EMPTY_WORKDIR,
    tools: [...WEB_TOOLS],
    allowedTools: [...WEB_TOOLS],
    guard: createWebGuard(access.maxCalls),
    budget: access.maxCalls,
    servers: {},
  };
}

/** The name app tools are grouped under. The model sees each one as mcp__rooms__<name>. */
const APP_SERVER = "rooms";
const appToolName = (name: string) => `mcp__${APP_SERVER}__${name}`;

/** Offers a wake's app tools to the model as an in-process tool server. Nothing is started and no port is opened. */
function appServer(appTools: readonly AppTool[]) {
  return createSdkMcpServer({
    name: APP_SERVER,
    tools: appTools.map((appTool) =>
      tool(appTool.name, appTool.description, appTool.input, async (input) => ({
        content: [{ type: "text", text: await appTool.run(input) }],
      })),
    ),
  });
}

/** Room for the reads, the denied calls that follow a spent budget, and the answer. */
const TURNS_BEYOND_READS = 4;

/** The lead runtime over the Claude Agent SDK: one query() per wake. */
export interface AgentSdkRuntimeOptions {
  /**
   * The `claude` to run. Left out, the SDK runs the one in its own package folder. That
   * folder does not exist when this program is one compiled binary (inside Conduit), so
   * there it must be named.
   */
  claudePath?: string | null;
}

export function createAgentSdkRuntime({ claudePath = null }: AgentSdkRuntimeOptions = {}): LeadRuntime {
  return {
    wake(request) {
      const abort = new AbortController();
      const state: WakeState = { stopRequested: false, timedOut: false };

      return {
        id: newId("wake"),
        events: runWake(request, abort, state, claudePath),
        stop() {
          state.stopRequested = true;
          abort.abort();
        },
      } satisfies Wake;
    },
  };
}

interface WakeState {
  stopRequested: boolean;
  timedOut: boolean;
}

async function* runWake(
  request: WakeRequest,
  abort: AbortController,
  state: WakeState,
  claudePath: string | null,
): AsyncGenerator<WakeEvent> {
  const firstTextTimer = startFirstTextTimer(request, abort, state);
  let hasText = false;
  /** Each tool call still waiting for its result, with the step it was shown as. */
  const waiting = new Map<string, Called>();
  let stepsGiven = 0;

  try {
    const messages = query({
      prompt: request.prompt,
      options: sessionOptions(request, abort, claudePath),
    });

    for await (const message of messages) {
      const text = textDelta(message, hasText);
      if (text) {
        hasText = true;
        clearTimeout(firstTextTimer);
        yield { type: "text", text };
        continue;
      }

      for (const called of callsIn(message, request)) {
        waiting.set(called.toolUseId, { ...called, index: stepsGiven });
        stepsGiven += 1;
        yield { type: "step", step: called.step };
      }

      for (const result of resultsIn(message)) {
        const called = waiting.get(result.toolUseId);
        waiting.delete(result.toolUseId);
        const changed = called && stepAfterResult(called.toolName, called.step, result.text);
        if (called && changed) yield { type: "step_changed", index: called.index, step: changed };
      }

      const failure = failureIn(message);
      if (failure) {
        yield { type: "failed", failure };
        return;
      }

      if (message.type === "result") {
        yield { type: "finished" };
        return;
      }
    }

    // The stream ended without a result message, which only happens when it was cut.
    yield endOfCutStream(state);
  } catch (error) {
    yield state.stopRequested || state.timedOut
      ? endOfCutStream(state)
      : { type: "failed", failure: failureFromError(error) };
  } finally {
    clearTimeout(firstTextTimer);
  }
}

/**
 * A wake starts from nothing and may only read. Each line here closes one way
 * the SDK's defaults would break that (specs/conflicts.md C11 and C12).
 */
/** Exported for tests. */
export function sessionOptions(request: WakeRequest, abort: AbortController, claudePath: string | null = null): Options {
  const sandbox = sandboxFor(request.access);
  const appTools = request.appTools ?? [];
  const appToolNames = appTools.map((appTool) => appToolName(appTool.name));
  const appToolCalls = request.appToolCalls ?? APP_TOOL_CALLS;
  const outside = request.outside;
  const appGuard = allowingAppTools(sandbox.guard, appToolNames, appToolCalls);
  const allowed = outside ? allowingOutside(appGuard, outside.name, outside.maxCalls) : appGuard;
  // The browser, while the person has it open, in place of a page fetched out of sight.
  const guard = preferring(
    allowed,
    appTools.flatMap((appTool) => (appTool.instead ? [appTool.instead] : [])),
  );

  return {
    ...(claudePath ? { pathToClaudeCodeExecutable: claudePath } : {}),
    model: request.model ?? LEAD_MODEL,
    effort: SDK_EFFORT[request.limits.effort],
    cwd: sandbox.cwd,
    systemPrompt: request.systemPrompt,
    abortController: abort,
    includePartialMessages: true,
    maxTurns:
      sandbox.budget + (appTools.length > 0 ? appToolCalls : 0) + (outside?.maxCalls ?? 0) + TURNS_BEYOND_READS,

    // Only this wake's tools exist for it. Anything else that would ask is denied.
    tools: sandbox.tools,
    // App tools would ask before running too. They are approved here and limited by the guard.
    // An outside server's tools are approved as a group: under "dontAsk" one that is not
    // on this list is refused before the server is reached.
    allowedTools: [...sandbox.allowedTools, ...appToolNames, ...(outside ? [`mcp__${outside.name}`] : [])],
    permissionMode: "dontAsk",
    hooks: {
      PreToolUse: [
        { hooks: [guardHook(guard)], onFailure: "block" },
      ],
    },

    // No memory between wakes, and none of your personal Claude Code setup.
    persistSession: false,
    settingSources: [],
    // The only tool servers a wake ever sees: ours, when it was given app tools, and a connector's own service.
    mcpServers: {
      ...sandbox.servers,
      ...(appTools.length > 0 ? { [APP_SERVER]: appServer(appTools) } : {}),
      // alwaysLoad, as for a connector: its tools are in front of the model from the first word.
      ...(outside ? { [outside.name]: { type: "http", url: outside.url, alwaysLoad: true } } : {}),
    },
    strictMcpConfig: true,
    env: {
      ...process.env,
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_AGENT_SDK_CLIENT_APP: "conduit-rooms/0.0.0",
    },
  };
}

function guardHook(guard: ToolGuard): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};

    const decision = guard.check(input.tool_name, input.tool_input);
    if (decision.allow) return {};

    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: decision.reason,
      },
    };
  };
}

function startFirstTextTimer(
  request: WakeRequest,
  abort: AbortController,
  state: WakeState,
): NodeJS.Timeout | undefined {
  const timeout = request.limits.firstTextTimeoutMs;
  if (timeout === null) return undefined;

  return setTimeout(() => {
    state.timedOut = true;
    abort.abort();
  }, timeout);
}

/**
 * The text a stream event adds to the reply, if any.
 *
 * A lead can write, read a file, then write again. Those arrive as separate
 * text blocks, so a blank line is put between them to keep paragraphs apart.
 */
function textDelta(message: SDKMessage, hasText: boolean): string | null {
  if (message.type !== "stream_event" || message.parent_tool_use_id !== null) return null;

  const { event } = message;
  if (event.type === "content_block_start" && event.content_block.type === "text") {
    return hasText ? "\n\n" : null;
  }
  if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
    return event.delta.text;
  }
  return null;
}

/** A tool call and the step it is shown as. `index` is the step's place among this wake's steps. */
interface Called {
  toolUseId: string;
  toolName: string;
  step: ReplyStep;
  index: number;
}

/** One step for each tool the lead has just decided to call. */
function callsIn(message: SDKMessage, request: WakeRequest): Omit<Called, "index">[] {
  if (message.type !== "assistant" || message.parent_tool_use_id !== null) return [];

  return message.message.content.flatMap((block) =>
    block.type === "tool_use"
      ? [{ toolUseId: block.id, toolName: block.name, step: stepFor(block.name, block.input, request) }]
      : [],
  );
}

/** A call to an app tool is the step that tool says it is. Any other call is read from its name and input. */
function stepFor(toolName: string, toolInput: unknown, request: WakeRequest) {
  const appTool = request.appTools?.find((candidate) => appToolName(candidate.name) === toolName);
  return appTool
    ? appTool.step((toolInput ?? {}) as Record<string, unknown>)
    : stepOf(toolName, toolInput, request.access);
}

function failureIn(message: SDKMessage): LeadFailure | null {
  if (message.type === "assistant" && message.error) {
    return failureFromApiError(message.error);
  }
  if (message.type === "result" && message.subtype !== "success") {
    return {
      code: "runtime_error",
      message:
        message.subtype === "error_max_turns"
          ? "The lead ran out of steps before it could answer."
          : "The lead stopped with an error.",
    };
  }
  return null;
}

const AUTH_FAILURE: LeadFailure = {
  code: "auth_required",
  message:
    "Leads are not signed in. Add ANTHROPIC_API_KEY to .env.local, or sign in to Claude Code on this Mac.",
};

function failureFromApiError(error: SDKAssistantMessageError): LeadFailure {
  switch (error) {
    case "authentication_failed":
    case "oauth_org_not_allowed":
    case "cloud_credential_error":
      return AUTH_FAILURE;
    case "billing_error":
    case "account_on_hold":
    case "verification_required":
      return { code: "auth_required", message: "The Claude account needs attention before leads can reply." };
    case "rate_limit":
      return { code: "runtime_error", message: "Claude is rate limited right now. Try again in a moment." };
    case "overloaded":
    case "server_error":
      return { code: "runtime_error", message: "Claude is having trouble right now. Try again in a moment." };
    default:
      return { code: "runtime_error", message: "The lead could not finish its reply." };
  }
}

/** Exported for tests. */
export function failureFromError(error: unknown): LeadFailure {
  const text = error instanceof Error ? error.message : String(error);

  if (/not logged in|invalid api key|authentication/i.test(text)) return AUTH_FAILURE;

  // The Agent SDK refuses a Claude Code older than it needs once a wake carries a
  // service's tools. Inside Conduit the `claude` is the user's own install, so this is
  // theirs to fix, and only if they are told which version they have and which they need.
  if (/too old to read MCP servers/i.test(text)) {
    const has = /version (\d+\.\d+\.\d+)/.exec(text)?.[1];
    const needs = /to (\d+\.\d+\.\d+) or newer/.exec(text)?.[1];
    return {
      code: "runtime_error",
      message:
        has && needs
          ? `Claude Code ${has} is too old for this. Update Claude Code to ${needs} or newer, then try again.`
          : "Claude Code is too old for this. Update Claude Code, then try again.",
    };
  }

  // The screen gets one sentence for every way a start can fail. The log gets the
  // runtime's own words, or there is nothing to tell a missing `claude` from a bad
  // option. It is the runtime's error, never anything that was said in the conversation.
  console.error("[sidecar] a wake could not start:", text.slice(0, 600));
  return { code: "runtime_error", message: "The lead could not start." };
}

function endOfCutStream(state: WakeState): WakeEvent {
  if (state.stopRequested) return { type: "stopped" };

  return {
    type: "failed",
    failure: state.timedOut
      ? { code: "timed_out", message: "The lead took too long to start answering." }
      : { code: "runtime_error", message: "The lead's reply was cut off." },
  };
}
