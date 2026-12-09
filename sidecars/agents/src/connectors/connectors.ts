import type { CatalogEntry, ConnectRequest, Connector, ConnectorAuth, Project } from "@rooms/shared";
import type { Ledger } from "../ledger/ledger";
import type { WakeAccess } from "../leads/runtime";
import {
  addConnector,
  getConnector,
  listConnectors,
  removeConnector,
  saveConnectorState,
} from "../store/connectors";
import type { Db } from "../store/db";
import { ensureDirectChats } from "../store/directChats";
import { getProject } from "../store/projects";
import { CATALOG, catalogEntry } from "./catalog";
import type { Secrets } from "./secrets";
import { NotSignedIn, transportOf, type ReadTools } from "./service";
import { NeedsSignIn, type SignIns } from "./signIn";
import { hostWords, type HostWords } from "../conduit/hostWords";
import { wordsOf } from "./words";

/**
 * Connectors: services you connected, each speaking for itself in Rooms.
 *
 * Connecting one is three steps, and `check` is the last of them every time:
 *
 *   connect   it gets a row, a handle and a room, like anyone you can talk to
 *   sign in   in your browser, for a service that wants that
 *   check     the service is asked what it can do, and that is what its connector can do
 */
export interface Connectors {
  catalog(): readonly CatalogEntry[];
  list(): Connector[];
  /** Opens the page where a service's token is made. Only ever an address from the collection. False if it has none. */
  openTokenPage(catalogId: string): boolean;
  /** Resolves with a connector that is connected, or waiting for you in the browser. Anything else throws CannotConnect. */
  connect(request: ConnectRequest): Promise<Connected>;
  /** Sends your browser to the service's sign-in page. */
  signIn(connectorId: string): Promise<Connector>;
  /** Your browser has come back from the service. Returns who it was for. */
  signedIn(state: string, code: string): Promise<Project>;
  isWaitingFor(state: string): boolean;
  /** Asks the service what it can do, and records whether it could be reached. */
  check(connectorId: string): Promise<Connector>;
  disconnect(connectorId: string): boolean;
  /**
   * What a connector may reach during one wake: its own service, signed in.
   * Asked to "read", it gets only the tools the service says change nothing.
   */
  access(project: Project, maxCalls: number, may: "change" | "read"): Promise<WakeAccess>;
  /**
   * Where a call to this service goes and the sign-in to send with it, for the
   * pass-through (passThrough.ts). The whole service, as you would reach it yourself:
   * what an agent may then do with it is that agent's own permissions to decide.
   * Throws ConnectorNotReady when it is gone or needs signing in again.
   */
  target(connectorId: string): Promise<{ url: string; headers: Record<string, string> }>;
}

export interface Connected {
  agent: Project;
  connector: Connector;
}

/** The connector cannot work right now, for a reason the person can act on. The message is fit for the screen. */
export class ConnectorNotReady extends Error {}

/** The request to connect was wrong in a way the person can fix. */
export class CannotConnect extends Error {}

interface Deps {
  db: Db;
  ledger: Ledger;
  secrets: Secrets;
  signIns: SignIns;
  readTools: ReadTools;
  openInBrowser: (page: URL) => void;
  /** What the app around this is called, and where a sign-in is done in it. Rooms' own when absent. */
  words?: HostWords;
}

export function createConnectors({ db, ledger, secrets, signIns, readTools, openInBrowser, words = hostWords(false) }: Deps): Connectors {
  function require(connectorId: string): { agent: Project; connector: Connector } {
    const agent = getProject(db, connectorId);
    const connector = getConnector(db, connectorId);
    if (!agent || !connector) throw new CannotConnect("That service is not connected.");
    return { agent, connector };
  }

  /** What is being connected, from the collection or from what was typed. */
  function describe(request: ConnectRequest): { name: string; catalogId: string | null; url: string; auth: ConnectorAuth; summary: string } {
    if ("catalogId" in request) {
      const entry = catalogEntry(request.catalogId);
      if (!entry) throw new CannotConnect("That service is not in the collection.");

      const already = listConnectors(db).some((connector) => connector.catalogId === entry.id);
      if (already) throw new CannotConnect(`${entry.name} is already connected.`);
      if (entry.auth === "token" && !request.token) throw new CannotConnect(`${entry.name} needs a token.`);

      return { name: entry.name, catalogId: entry.id, url: entry.url, auth: entry.auth, summary: entry.summary };
    }

    return {
      name: request.name,
      catalogId: null,
      url: safeAddress(request.url),
      // Without a token it is tried as it is. A service that refuses is then asked how to sign in.
      auth: request.token ? "token" : "none",
      summary: `A service at ${new URL(request.url).hostname}.`,
    };
  }

  async function check(connectorId: string): Promise<Connector> {
    const { agent, connector } = require(connectorId);

    try {
      const tools = await readTools(connector.url, await signIns.headersFor(connector));
      saveConnectorState(db, connectorId, { status: "connected", tools });

      // Written once. After that it is yours to edit, like any persona.
      if (!ledger.readPersona(connectorId)) {
        ledger.writePersona(connectorId, personaOf(agent, connector.summary, tools.map((tool) => tool.name)), "lead");
      }
    } catch (error) {
      if (error instanceof NeedsSignIn || error instanceof NotSignedIn) {
        saveConnectorState(
          db,
          connectorId,
          connector.auth === "token"
            ? { status: "failed", problem: `${agent.displayName} did not accept that token.` }
            : { status: "needs_sign_in", problem: null, auth: "oauth" },
        );
      } else {
        console.error(`[sidecar] could not reach ${agent.handle}:`, error);
        saveConnectorState(db, connectorId, { status: "failed", problem: `${agent.displayName} could not be reached.` });
      }
    }

    return getConnector(db, connectorId)!;
  }

  async function signIn(connectorId: string): Promise<Connector> {
    const { agent, connector } = require(connectorId);

    try {
      // A custom service found to want a sign-in is stored as "oauth" by check, so this reads it as one.
      const page = await signIns.begin({ ...connector, auth: "oauth" });
      if (!page) return check(connectorId);

      openInBrowser(page);
      saveConnectorState(db, connectorId, { status: "needs_sign_in", problem: null, auth: "oauth" });
    } catch (error) {
      console.error(`[sidecar] could not start signing in to ${agent.handle}:`, error);
      saveConnectorState(db, connectorId, {
        status: "failed",
        problem: `${agent.displayName} would not let ${words.app} start a sign-in. It may only allow apps it has approved.`,
      });
    }

    return getConnector(db, connectorId)!;
  }

  return {
    catalog: () => CATALOG,
    list: () => listConnectors(db),

    openTokenPage(catalogId) {
      const createAt = catalogEntry(catalogId)?.token?.createAt;
      if (createAt) openInBrowser(new URL(createAt));
      return Boolean(createAt);
    },

    async connect(request) {
      const described = describe(request);
      const agent = addConnector(db, described);
      ensureDirectChats(db);

      if (request.token) secrets.save(agent.id, { token: request.token });

      const checked = await check(agent.id);
      const connector = checked.status === "needs_sign_in" ? await signIn(agent.id) : checked;

      // A first attempt that failed leaves nothing behind, so it can simply be tried again.
      if (connector.status === "failed") {
        removeConnector(db, agent.id);
        secrets.forget(agent.id);
        throw new CannotConnect(connector.problem ?? `${agent.displayName} could not be connected.`);
      }

      return { agent, connector };
    },

    signIn,

    async signedIn(state, code) {
      const connectorId = await signIns.finish(state, code);
      await check(connectorId);
      return require(connectorId).agent;
    },

    isWaitingFor: (state) => signIns.isWaiting(state),
    check,

    disconnect(connectorId) {
      const removed = removeConnector(db, connectorId);
      if (removed) secrets.forget(connectorId);
      return removed;
    },

    async target(connectorId) {
      const connector = getConnector(db, connectorId);
      if (!connector) throw new ConnectorNotReady("That service is no longer connected.");

      try {
        return { url: connector.url, headers: await signIns.headersFor(connector) };
      } catch {
        saveConnectorState(db, connectorId, { status: "needs_sign_in", problem: null });
        throw new ConnectorNotReady("That service needs you to sign in again.");
      }
    },

    async access(project, maxCalls, may) {
      const connector = getConnector(db, project.id);
      if (!connector) throw new ConnectorNotReady(`${project.displayName} is no longer connected.`);

      let headers: Record<string, string>;
      try {
        headers = await signIns.headersFor(connector);
      } catch {
        saveConnectorState(db, project.id, { status: "needs_sign_in", problem: null });
        throw new ConnectorNotReady(`${project.displayName} needs you to sign in again. ${words.signInAgain}`);
      }

      const tools = may === "change" ? connector.tools : connector.tools.filter((tool) => tool.readOnly);
      return {
        kind: "service",
        name: project.handle,
        url: connector.url,
        transport: transportOf(connector.url),
        headers,
        tools: tools.map((tool) => tool.name),
        maxCalls,
      };
    },
  };
}

/** A service is reached over https. Plain http is only for a server on this Mac. */
function safeAddress(address: string): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new CannotConnect("That is not a web address.");
  }

  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new CannotConnect("A service's address must start with https://.");
  }
  return url.toString();
}

const TOOLS_IN_PERSONA = 24;

/**
 * What the gate reads to decide whether a message is for this connector. It
 * is put together, not written by a model: the service's own tool names say
 * what it is for better than a paraphrase would.
 */
function personaOf(agent: Project, summary: string, toolNames: readonly string[]): string {
  const can = toolNames.slice(0, TOOLS_IN_PERSONA).map(wordsOf).join(", ");

  return (
    `${agent.displayName} is a connected service, not a project. ${summary}\n` +
    `Ask it about anything that lives in ${agent.displayName}, or to do something there.` +
    (can ? `\nIt can: ${can}.` : "")
  );
}
