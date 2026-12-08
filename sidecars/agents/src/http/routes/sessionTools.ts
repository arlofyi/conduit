import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { routes } from "@rooms/shared";
import { Hono } from "hono";
import type { AppTool } from "../../leads/runtime";
import { docTools } from "../../leads/docTools";
import { taskTools } from "../../leads/taskTools";
import type { HostedSession } from "../../store/sessions";
import { getProject } from "../../store/projects";
import type { AppContext } from "../context";
import { notFound } from "../errors";

/**
 * The tools Rooms gives the agent in a session it hosts: the tracker it
 * shares with you and the leads. A session started from a task can read that
 * task, say what it did, and move it along, instead of the work being
 * recorded only in a terminal nobody is watching.
 *
 * The agent reaches them over MCP, the protocol agents use for tools. Each
 * call stands alone: nothing is kept between one and the next, so a restart
 * of the sidecar in the middle of a session costs it nothing.
 */
export function sessionToolRoutes(ctx: AppContext): Hono {
  const app = new Hono();

  app.all(routes.sessionTools(":sessionId"), async (c) => {
    const session = ctx.hosted.get(c.req.param("sessionId") ?? "");
    if (!session) throw notFound("That session");

    const server = new McpServer({ name: "rooms", version: "1.0.0" });
    for (const tool of toolsFor(ctx, session)) offer(server, tool);

    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });

  return app;
}

/** The same task tools a lead has, used in the name of the session's project, plus one that finds the session's own task. */
function toolsFor(ctx: AppContext, session: HostedSession): AppTool[] {
  const project = getProject(ctx.db, session.projectId);
  if (!project) return [];

  const myTask: AppTool = {
    name: "my_task",
    description:
      "Read the task this session was started for: what done looks like, its subtasks, what blocks it and the latest comments. " +
      "Call it first when you are unsure what you were asked to do. When you finish, comment on the task with what you changed and how you checked it.",
    input: {},
    step: () => ({ kind: "read_task", subject: project.handle, label: "its own task" }),
    run: async () => {
      const task = ctx.work.ofSession(session.id);
      return task ? ctx.work.describe(task, 5) : "This session was not started from a task. Use list_tasks to see the work that is tracked.";
    },
  };

  return [myTask, ...taskTools(ctx.db, ctx.work, project), ...docTools(ctx.db, ctx.docs, ctx.work, project)];
}

function offer(server: McpServer, tool: AppTool): void {
  server.tool(tool.name, tool.description, tool.input, async (input) => {
    try {
      return { content: [{ type: "text", text: await tool.run(input as Record<string, unknown>) }] };
    } catch (error) {
      // A refusal is something the agent can put right, so it is told why in words instead of being failed.
      return { content: [{ type: "text", text: (error as Error).message }], isError: true };
    }
  });
}
