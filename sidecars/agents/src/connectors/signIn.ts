import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Connector } from "@rooms/shared";
import { randomBytes } from "node:crypto";
import type { Secrets } from "./secrets";

/**
 * Signing in to a connector's service.
 *
 * A service that takes a token is sent the one you pasted. One that signs in
 * through the browser uses OAuth: Rooms registers itself with the service,
 * sends your browser to the service's own page, and is handed a token when
 * you come back. Rooms never sees your password. The discovery, registration
 * and token exchange are the MCP SDK's. What is here is where the results
 * are kept, and knowing when a token has run out.
 */
export interface SignIns {
  /**
   * The headers that tell this connector's service who is calling. Renews a
   * sign-in that has run out, when the service allows that without you.
   * Throws NeedsSignIn when only you can fix it.
   */
  headersFor(connector: Connector): Promise<Record<string, string>>;
  /** Starts a sign-in. Returns the page to send the browser to, or null if the service already knows you. */
  begin(connector: Connector): Promise<URL | null>;
  /** Finishes the sign-in the browser has come back from. Returns which connector it was for. */
  finish(state: string, code: string): Promise<string>;
  /** Whether a sign-in with this state was started here and is still waiting. */
  isWaiting(state: string): boolean;
}

/** Only you can fix this: sign in, or paste a token that works. */
export class NeedsSignIn extends Error {
  constructor() {
    super("This service needs you to sign in.");
    this.name = "NeedsSignIn";
  }
}

interface Deps {
  secrets: Secrets;
  /** Where the service sends the browser once you have signed in. */
  redirectUrl: string;
  /** Finds a connector by id, so a finished sign-in can be matched to its service. */
  connectorOf: (connectorId: string) => Connector | null;
  /** The name a service shows on its own "allow access" page. Rooms' unless given (conduit/hostWords.ts). */
  appName?: string;
}

/** A sign-in the browser has been sent off for. */
interface Waiting {
  connectorId: string;
  /** The secret half of the PKCE pair, which proves the code is being redeemed by whoever asked for it. */
  codeVerifier: string;
  startedAt: number;
}

/** How long you have to finish signing in. After that the page says to start again. */
const SIGN_IN_WINDOW_MS = 10 * 60_000;

/** A token this close to running out is renewed first, so it cannot run out mid-reply. */
const RENEW_BEFORE_MS = 60_000;

export function createSignIns({ secrets, redirectUrl, connectorOf, appName = "Conduit Rooms" }: Deps): SignIns {
  const waiting = new Map<string, Waiting>();
  /** One renewal per connector at a time. Many services retire a renewal token the moment it is used. */
  const renewing = new Map<string, Promise<void>>();

  const clientMetadata: OAuthClientMetadata = {
    client_name: appName,
    redirect_uris: [redirectUrl],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    // Rooms runs on your Mac and cannot keep a secret from you, so it registers as a public client.
    token_endpoint_auth_method: "none",
  };

  /**
   * What the SDK reads and writes while it signs in. `attempt` is filled in
   * by a sign-in that sends the browser away, and given back whole by one
   * that is finishing.
   */
  function providerFor(connectorId: string, attempt: Partial<Waiting> & { page?: URL; state?: string }): OAuthClientProvider {
    return {
      redirectUrl,
      clientMetadata,

      state() {
        attempt.state = randomBytes(24).toString("base64url");
        return attempt.state;
      },

      clientInformation: () => secrets.read(connectorId).client as OAuthClientInformationMixed | undefined,
      saveClientInformation: (client) => secrets.save(connectorId, { client }),

      tokens: () => secrets.read(connectorId).tokens as OAuthTokens | undefined,
      saveTokens: (tokens) => secrets.save(connectorId, { tokens, tokensSavedAt: Date.now() }),

      saveCodeVerifier(codeVerifier) {
        attempt.codeVerifier = codeVerifier;
      },
      codeVerifier() {
        if (!attempt.codeVerifier) throw new Error("This sign-in was not started here.");
        return attempt.codeVerifier;
      },

      // The page is handed back to whoever began the sign-in. Nothing is opened from in here.
      redirectToAuthorization(page) {
        attempt.page = page;
      },

      invalidateCredentials(scope) {
        if (scope === "all" || scope === "tokens") secrets.save(connectorId, { tokens: undefined, tokensSavedAt: undefined });
        if (scope === "all" || scope === "client") secrets.save(connectorId, { client: undefined });
      },
    };
  }

  function dropStaleSignIns(): void {
    const cutoff = Date.now() - SIGN_IN_WINDOW_MS;
    for (const [state, attempt] of waiting) {
      if (attempt.startedAt < cutoff) waiting.delete(state);
    }
  }

  /** Has the service renew the token. It can, without you, when it gave a renewal token at sign-in. */
  function renew(connector: Connector): Promise<void> {
    let inFlight = renewing.get(connector.projectId);
    if (!inFlight) {
      inFlight = auth(providerFor(connector.projectId, {}), { serverUrl: connector.url })
        .then((result) => {
          // "REDIRECT" means it wanted the browser. Nobody is there to send.
          if (result !== "AUTHORIZED") throw new NeedsSignIn();
        })
        .finally(() => renewing.delete(connector.projectId));
      renewing.set(connector.projectId, inFlight);
    }
    return inFlight;
  }

  async function oauthToken(connector: Connector): Promise<string> {
    const kept = secrets.read(connector.projectId);
    if (!kept.tokens) throw new NeedsSignIn();

    if (!isFresh(kept.tokens as OAuthTokens, kept.tokensSavedAt)) {
      try {
        await renew(connector);
      } catch {
        throw new NeedsSignIn();
      }
    }

    const token = (secrets.read(connector.projectId).tokens as OAuthTokens | undefined)?.access_token;
    if (!token) throw new NeedsSignIn();
    return token;
  }

  return {
    async headersFor(connector) {
      switch (connector.auth) {
        case "none":
          return {};
        case "token": {
          const { token } = secrets.read(connector.projectId);
          if (!token) throw new NeedsSignIn();
          return bearer(token);
        }
        case "oauth":
          return bearer(await oauthToken(connector));
      }
    },

    async begin(connector) {
      dropStaleSignIns();

      const attempt: Partial<Waiting> & { page?: URL; state?: string } = {};
      const result = await auth(providerFor(connector.projectId, attempt), { serverUrl: connector.url });
      if (result === "AUTHORIZED") return null;

      if (!attempt.page || !attempt.state || !attempt.codeVerifier) {
        throw new Error("The service did not say where to sign in.");
      }
      waiting.set(attempt.state, {
        connectorId: connector.projectId,
        codeVerifier: attempt.codeVerifier,
        startedAt: Date.now(),
      });
      return attempt.page;
    },

    async finish(state, code) {
      dropStaleSignIns();

      const attempt = waiting.get(state);
      const connector = attempt && connectorOf(attempt.connectorId);
      if (!attempt || !connector) throw new Error("This sign-in was not started here, or took too long.");

      waiting.delete(state);
      await auth(providerFor(connector.projectId, attempt), { serverUrl: connector.url, authorizationCode: code });
      return connector.projectId;
    },

    isWaiting: (state) => waiting.has(state),
  };
}

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

/** A token with no stated lifetime is used until the service refuses it. */
function isFresh(tokens: OAuthTokens, savedAt: number | undefined): boolean {
  if (tokens.expires_in === undefined || savedAt === undefined) return true;
  return savedAt + tokens.expires_in * 1_000 - RENEW_BEFORE_MS > Date.now();
}
