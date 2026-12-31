/**
 * The real file system behind logic/outboxStore.ts, in the DOCUMENT folder on both systems:
 * neither clears it, and these are the only copies of what he wrote. On Android it is outside
 * Google's backup for the reason given in offlineFs.ts. Native module: never imported by
 * anything under jest.
 */
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { OUTBOX_ROOT, OutboxStore, type OutboxFs } from "../logic/outboxStore";

const parts = (path: string) => path.split("/").filter(Boolean);
const fileAt = (path: string) => new File(Paths.document, OUTBOX_ROOT, ...parts(path));
const dirAt = (path: string) => new Directory(Paths.document, OUTBOX_ROOT, ...parts(path));

function ensureParent(path: string): void {
  const dir = dirAt(parts(path).slice(0, -1).join("/"));
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
}

const expoOutboxFs: OutboxFs = {
  async read(path) {
    try {
      const f = fileAt(path);
      return f.exists ? await f.text() : null;
    } catch {
      return null;
    }
  },
  write(path, text) {
    ensureParent(path);
    const tmp = fileAt(`${path}.tmp`);
    tmp.create({ overwrite: true });
    tmp.write(text);
    // deletes the old file, then renames: `OutboxStore` reads a `.tmp` left alone in between
    tmp.moveSync(fileAt(path), { overwrite: true });
  },
  copyIn(uri, path) {
    ensureParent(path);
    new File(uri).copySync(fileAt(path), { overwrite: true });
  },
  uri: (path) => fileAt(path).uri,
  list(dir) {
    const d = dirAt(dir);
    return d.exists ? d.list().filter((e) => e instanceof File).map((e) => e.name) : [];
  },
  listDirs(dir) {
    const d = dirAt(dir);
    return d.exists ? d.list().filter((e) => e instanceof Directory).map((e) => e.name) : [];
  },
  remove(path) {
    const f = fileAt(path);
    if (f.exists) f.delete();
  },
  removeDir(path) {
    const d = dirAt(path);
    if (d.exists) d.delete();
  },
};

/** The one outbox for the app. */
export const outboxStore = new OutboxStore(expoOutboxFs, { newId: () => Crypto.randomUUID(), now: () => Date.now() });

/** A saved file's body, for its upload; null when it is no longer there. */
export async function savedFile(uri: string): Promise<string | null> {
  try {
    const f = new File(uri);
    return f.exists ? await f.base64() : null;
  } catch {
    return null;
  }
}
