/**
 * Stands in for `playwright-core` in the compiled engine (build.ts points the import here).
 *
 * Inside Conduit the engine has no in-app browser: the tools that drive one are not
 * offered and its routes are closed (see README, "What differs"). But the library was
 * still being compiled in, and it cannot be: it finds its own files through `__dirname`,
 * which the compiler fixes to the folder it was BUILT in. The binary then looked for
 * `<the build machine's checkout>/node_modules/.../playwright-core/package.json` as it
 * started, and stopped when that was not there, which is every machine but the one that
 * built it. Found on 2026-12-09 when the Windows build was first run on a Windows machine;
 * the macOS build had the same fault and only ever ran where it was built.
 *
 * So the library is left out, and anything that still reaches for a browser is told why.
 */
const unavailable = (): never => {
  throw new Error("There is no in-app browser in Conduit's agents engine.");
};

export const chromium = {
  launch: unavailable,
  launchPersistentContext: unavailable,
  connectOverCDP: unavailable,
};
