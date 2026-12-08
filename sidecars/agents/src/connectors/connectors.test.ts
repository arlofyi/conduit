import type { Connector, ConnectorTool } from "@rooms/shared";
import { describe, expect, it } from "vitest";
import { createSqliteLedger } from "../ledger/sqliteLedger";
import { getConnector } from "../store/connectors";
import { openMemoryDb } from "../store/db";
import { listDirectChats } from "../store/directChats";
import { getProject, listProjects } from "../store/projects";
import { CannotConnect, ConnectorNotReady, createConnectors } from "./connectors";
import { createMemorySecrets } from "./secrets";
import { NotSignedIn, type ReadTools } from "./service";
import { NeedsSignIn, type SignIns } from "./signIn";

const TOOLS: ConnectorTool[] = [
  { name: "search_issues", description: "Find issues.", readOnly: true },
  { name: "create_issue", description: "Open an issue.", readOnly: false },
];

const SIGN_IN_PAGE = new URL("https://service.example/authorize?state=abc");

interface Fakes {
  /** What the service does when asked for its tools. */
  readTools?: ReadTools;
  /** Whether a browser sign-in has been finished, for a service that wants one. */
  signedIn?: boolean;
}

function setup({ readTools = async () => TOOLS, signedIn = false }: Fakes = {}) {
  const db = openMemoryDb();
  const ledger = createSqliteLedger(db);
  const secrets = createMemorySecrets();
  const opened: URL[] = [];
  const state = { signedIn };

  const signIns: SignIns = {
    async headersFor(connector: Connector): Promise<Record<string, string>> {
      if (connector.auth === "none") return {};
      if (connector.auth === "token") {
        const { token } = secrets.read(connector.projectId);
        if (!token) throw new NeedsSignIn();
        return { Authorization: `Bearer ${token}` };
      }
      if (!state.signedIn) throw new NeedsSignIn();
      return { Authorization: "Bearer from-the-browser" };
    },
    begin: async () => SIGN_IN_PAGE,
    async finish(_state, _code) {
      state.signedIn = true;
      return listProjects(db).find((project) => project.kind === "connector")!.id;
    },
    isWaiting: (given) => given === "abc",
  };

  const connectors = createConnectors({
    db,
    ledger,
    secrets,
    signIns,
    readTools,
    openInBrowser: (page) => void opened.push(page),
  });

  return { db, ledger, secrets, connectors, opened };
}

describe("connecting a service", () => {
  it("gives it a handle, a room, its tools and a persona", async () => {
    const { db, ledger, connectors } = setup();

    const { agent, connector } = await connectors.connect({ catalogId: "context7" });

    expect(agent).toMatchObject({ kind: "connector", handle: "context7", displayName: "Context7" });
    expect(connector).toMatchObject({ status: "connected", tools: TOOLS, problem: null });
    expect(listDirectChats(db).some((chat) => chat.projectId === agent.id)).toBe(true);
    expect(ledger.readPersona(agent.id)?.body).toContain("search issues, create issue");
  });

  it("sends the browser to sign in when the service wants that", async () => {
    const { connectors, opened } = setup();

    const { connector } = await connectors.connect({ catalogId: "sentry" });

    expect(connector.status).toBe("needs_sign_in");
    expect(opened).toEqual([SIGN_IN_PAGE]);
  });

  it("is connected once the browser comes back", async () => {
    const { db, connectors } = setup();
    const { agent } = await connectors.connect({ catalogId: "sentry" });

    const back = await connectors.signedIn("abc", "code");

    expect(back.id).toBe(agent.id);
    expect(getConnector(db, agent.id)).toMatchObject({ status: "connected", tools: TOOLS });
  });

  it("treats one added by address as needing a sign-in when it refuses", async () => {
    const { connectors, opened } = setup({
      readTools: async (_url, headers) => {
        if (!headers.Authorization) throw new NotSignedIn();
        return TOOLS;
      },
    });

    const { connector } = await connectors.connect({ name: "Our API", url: "https://api.ours.example/mcp" });

    expect(connector).toMatchObject({ status: "needs_sign_in", auth: "oauth", catalogId: null });
    expect(opened).toHaveLength(1);
  });

  it("says so when a token is refused, opens no browser, and leaves nothing behind", async () => {
    const { connectors, opened } = setup({
      readTools: async () => {
        throw new NotSignedIn();
      },
    });

    await expect(connectors.connect({ catalogId: "github", token: "ghp_not-a-real-one" })).rejects.toThrow(
      "GitHub did not accept that token.",
    );
    expect(opened).toEqual([]);
    expect(connectors.list()).toEqual([]);
  });

  it("says so when the service cannot be reached, and can be tried again", async () => {
    let reachable = false;
    const { connectors } = setup({
      readTools: async () => {
        if (!reachable) throw new Error("getaddrinfo ENOTFOUND");
        return TOOLS;
      },
    });

    await expect(connectors.connect({ catalogId: "deepwiki" })).rejects.toThrow("DeepWiki could not be reached.");

    reachable = true;
    expect((await connectors.connect({ catalogId: "deepwiki" })).agent.handle).toBe("deepwiki");
  });

  it("keeps one that stops answering later, marked as failed", async () => {
    let reachable = true;
    const { connectors } = setup({
      readTools: async () => {
        if (!reachable) throw new Error("ECONNRESET");
        return TOOLS;
      },
    });
    const { agent } = await connectors.connect({ catalogId: "deepwiki" });

    reachable = false;
    expect(await connectors.check(agent.id)).toMatchObject({ status: "failed", tools: TOOLS });
  });

  it("refuses a second copy, a missing token, and an address that is not https", async () => {
    const { connectors } = setup();
    await connectors.connect({ catalogId: "context7" });

    await expect(connectors.connect({ catalogId: "context7" })).rejects.toThrow("Context7 is already connected.");
    await expect(connectors.connect({ catalogId: "github" })).rejects.toThrow(CannotConnect);
    await expect(connectors.connect({ name: "Plain", url: "http://plain.example/mcp" })).rejects.toThrow("https://");
    await expect(connectors.connect({ name: "Local", url: "http://localhost:3000/mcp" })).resolves.toBeTruthy();
  });

  it("never takes the handle Rooms keeps for its own tools", async () => {
    const { connectors } = setup();
    const { agent } = await connectors.connect({ name: "Rooms", url: "https://rooms.example/mcp" });
    expect(agent.handle).toBe("rooms-2");
  });
});

describe("what a connector may reach in a wake", () => {
  it("has every tool when you asked, and only the harmless ones when an agent did", async () => {
    const { connectors } = setup();
    const { agent } = await connectors.connect({ catalogId: "context7" });

    const yours = await connectors.access(agent, 12, "change");
    const theirs = await connectors.access(agent, 4, "read");

    expect(yours).toMatchObject({ kind: "service", name: "context7", transport: "http", maxCalls: 12 });
    expect(yours.kind === "service" && yours.tools).toEqual(["search_issues", "create_issue"]);
    expect(theirs.kind === "service" && theirs.tools).toEqual(["search_issues"]);
  });

  it("cannot work without its sign-in, and is marked as needing one", async () => {
    const { db, connectors } = setup();
    const { agent } = await connectors.connect({ catalogId: "sentry" });

    await expect(connectors.access(agent, 12, "change")).rejects.toThrow(ConnectorNotReady);
    expect(getConnector(db, agent.id)?.status).toBe("needs_sign_in");
  });
});

describe("disconnecting", () => {
  it("takes it out of the workspace and forgets its sign-in", async () => {
    const { db, secrets, connectors } = setup();
    const { agent } = await connectors.connect({ catalogId: "github", token: "ghp_not-a-real-one" });

    expect(connectors.disconnect(agent.id)).toBe(true);

    expect(listProjects(db)).toEqual([]);
    expect(connectors.list()).toEqual([]);
    expect(secrets.read(agent.id)).toEqual({});
    // The row stays, so what it said keeps its name.
    expect(getProject(db, agent.id)?.displayName).toBe("GitHub");
  });
});
