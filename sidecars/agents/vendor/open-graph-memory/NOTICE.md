# open-graph-memory, vendored

The `src/` folder here is `open-graph-memory` at commit
`a3101095f3275adccbb56d7a5054a36a21f8fd94` (2026-11-23), copied **unmodified**. Apache
License 2.0; see `LICENSE` beside this file.

It is copied in rather than installed because that commit lives in a repository Conduit's
build cannot read, and Conduit has to build from its own repository alone: in CI with no
secret, and on anyone's machine. It has no dependencies of its own beyond Node's
built-ins (`node:sqlite`, which the engine's build points at `runtime/sqlite.ts`).

Used by `src/memory/` for an agent's long memory: `recall`, `history`, the Memory tab.

To take a newer version: replace `src/` with that version's `src/`, update the commit
above, and run both test suites (`pnpm test`, and the Bun run in the engine's README).
If a file here is ever changed, say what changed in this file (the licence asks for it).
