import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ConnectorTool } from "@rooms/shared";

/**
 * Asking a service what it can do. This is the only place Rooms itself talks
 * to a connector's server. During a reply it is the model's runtime that
 * calls the tools, with the same address and headers.
 */
export type ReadTools = (url: string, headers: Record<string, string>) => Promise<ConnectorTool[]>;

/** The service answered that it does not know who is calling. */
export class NotSignedIn extends Error {
  constructor() {
    super("The service did not accept the sign-in.");
    this.name = "NotSignedIn";
  }
}

/** How a server at this address is spoken to. The older kind, which only a few still use, ends in /sse. */
export function transportOf(url: string): "http" | "sse" {
  return new URL(url).pathname.replace(/\/$/, "").endsWith("/sse") ? "sse" : "http";
}

const ANSWER_WITHIN_MS = 20_000;

/** More than any real service offers. A server that keeps handing out pages is cut off here. */
const MOST_TOOLS = 300;

export const readTools: ReadTools = async (url, headers) => {
  const client = new Client({ name: "conduit-rooms", version: "0.0.0" });
  const options = { requestInit: { headers } };
  const transport =
    transportOf(url) === "sse"
      ? new SSEClientTransport(new URL(url), options)
      : new StreamableHTTPClientTransport(new URL(url), options);

  try {
    await client.connect(transport, { timeout: ANSWER_WITHIN_MS });

    const tools: ConnectorTool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools({ cursor }, { timeout: ANSWER_WITHIN_MS });
      for (const tool of page.tools) {
        tools.push({
          name: tool.name,
          description: firstLine(tool.description ?? ""),
          readOnly: tool.annotations?.readOnlyHint === true,
        });
      }
      cursor = page.nextCursor;
    } while (cursor && tools.length < MOST_TOOLS);

    return tools;
  } catch (error) {
    throw isUnauthorized(error) ? new NotSignedIn() : error;
  } finally {
    await client.close().catch(() => undefined);
  }
};

const DESCRIPTION_MAX_LENGTH = 200;

/** Tool descriptions run to pages. One line is enough to say what a tool is for. */
function firstLine(description: string): string {
  const line = description.trim().split("\n")[0] ?? "";
  return line.length > DESCRIPTION_MAX_LENGTH ? `${line.slice(0, DESCRIPTION_MAX_LENGTH)}...` : line;
}

/** Both transports report a refused request as an error carrying the HTTP status. */
function isUnauthorized(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 401 || (error instanceof Error && /\b401\b|unauthorized/i.test(error.message));
}
