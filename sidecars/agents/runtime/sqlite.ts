/**
 * `node:sqlite`, as much of it as this program uses, over Bun's own SQLite.
 *
 * Conduit ships this sidecar as ONE binary compiled with Bun (no Node, no node_modules),
 * and Bun has no `node:sqlite`: the compiled program stopped at boot with "No such
 * built-in module". The build (build.ts) points every `node:sqlite` import here, the
 * sidecar's own (`src/store/db.ts`) and open-graph-memory's.
 *
 * What is covered is what is used, and nothing more: `new DatabaseSync(path)`, `exec`,
 * `close`, and `prepare` giving `get` / `all` / `run` with positional parameters.
 * Anything else is absent on purpose, so a new use fails loudly at build or at the call
 * instead of quietly behaving differently.
 *
 * The one behaviour that differs between the two and is relied on: a query with no row.
 * Node answers `undefined`, Bun answers `null`, and the sidecar tests `=== undefined` and
 * uses `?? default` on a whole row. `get` is translated; everything else is the same.
 */
import { Database, type SQLQueryBindings, type Statement } from "bun:sqlite";

export interface RunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export class StatementSync {
  constructor(private readonly statement: Statement) {}

  get(...params: SQLQueryBindings[]): unknown {
    const row = this.statement.get(...params);
    return row === null ? undefined : row;
  }

  all(...params: SQLQueryBindings[]): unknown[] {
    return this.statement.all(...params);
  }

  run(...params: SQLQueryBindings[]): RunResult {
    return this.statement.run(...params);
  }
}

export class DatabaseSync {
  private readonly db: Database;

  constructor(path: string) {
    // create: node:sqlite makes the file when it is not there, and so must this.
    this.db = new Database(path, { create: true, readwrite: true });
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  prepare(sql: string): StatementSync {
    return new StatementSync(this.db.prepare(sql));
  }

  close(): void {
    this.db.close();
  }
}
