import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Where a connector's sign-in is kept: a token you pasted, or what a service
 * handed back when you signed in through the browser.
 *
 * It is one file beside the database, readable only by you. It is not in the
 * database because the database gets copied (backups before a migration),
 * read by tools and sent whole to the app in places. Nothing in here ever
 * leaves the sidecar except as the header of a request to the service it
 * belongs to.
 */
export interface Secrets {
  read(connectorId: string): ConnectorSecret;
  /** Merges `change` into what is kept for this connector. */
  save(connectorId: string, change: Partial<ConnectorSecret>): void;
  forget(connectorId: string): void;
}

export interface ConnectorSecret {
  /** A token you pasted, sent as it is. */
  token?: string;
  /** The app registration a service gave Rooms, kept so it is not registered again on every sign-in. */
  client?: Record<string, unknown>;
  /** What signing in gave back: the access token and, usually, one to renew it with. */
  tokens?: Record<string, unknown>;
  /** When `tokens` were handed over, in milliseconds, so their age can be told. */
  tokensSavedAt?: number;
}

const FILE = "connector-secrets.json";
const OWNER_ONLY = 0o600;

export function createSecrets(dataDir: string): Secrets {
  const path = join(dataDir, FILE);

  function readAll(): Record<string, ConnectorSecret> {
    if (!existsSync(path)) return {};
    try {
      return JSON.parse(readFileSync(path, "utf8")) as Record<string, ConnectorSecret>;
    } catch {
      // A file that cannot be read is treated as empty: every connector then asks you to sign in again.
      return {};
    }
  }

  function writeAll(all: Record<string, ConnectorSecret>): void {
    writeFileSync(path, JSON.stringify(all), { mode: OWNER_ONLY });
    // The mode above only applies when the file is created.
    chmodSync(path, OWNER_ONLY);
  }

  return {
    read: (connectorId) => readAll()[connectorId] ?? {},

    save(connectorId, change) {
      const all = readAll();
      writeAll({ ...all, [connectorId]: { ...all[connectorId], ...change } });
    },

    forget(connectorId) {
      const { [connectorId]: _gone, ...rest } = readAll();
      writeAll(rest);
    },
  };
}

/** Secrets that live only as long as the process. For tests. */
export function createMemorySecrets(): Secrets {
  const all = new Map<string, ConnectorSecret>();

  return {
    read: (connectorId) => all.get(connectorId) ?? {},
    save: (connectorId, change) => void all.set(connectorId, { ...all.get(connectorId), ...change }),
    forget: (connectorId) => void all.delete(connectorId),
  };
}
