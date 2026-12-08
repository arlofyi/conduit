/**
 * Boots the COMPILED engine and talks to it, on whatever system this runs on.
 *
 *   bun run smoke.ts [path to the binary]
 *
 * The unit tests run the program's parts under a test runner. This runs the thing that
 * ships: one executable, alone, in an empty folder. It is how Linux and Windows are
 * checked at all (.github/workflows/agents-engine.yml): nobody has those machines on a
 * desk, and "it compiled" says nothing about whether it starts.
 *
 * It uses no model: nothing here spends anyone's Claude plan.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const here = import.meta.dir;
const arch = { arm64: "aarch64", x64: "x86_64" }[process.arch as "arm64" | "x64"];
const os = { darwin: "apple-darwin", linux: "unknown-linux-gnu", win32: "pc-windows-msvc" }[
  process.platform as "darwin" | "linux" | "win32"
];
const exe = process.platform === "win32" ? ".exe" : "";
const binary = resolve(process.argv[2] ?? join(here, "../../src-tauri/binaries", `conduit-agents-${arch}-${os}${exe}`));

const root = mkdtempSync(join(tmpdir(), "conduit-agents-smoke-"));
const dataDir = join(root, "engine");
const conduitDir = join(root, "conduit");
const port = 8579;
const base = `http://127.0.0.1:${port}`;

let failed = false;
function check(what: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failed = true;
}

if (!existsSync(binary)) {
  console.error(`No engine binary at ${binary}. Build it first: bun run build.ts`);
  process.exit(1);
}

const engine = Bun.spawn([binary], {
  env: {
    ...process.env,
    CONDUIT_EMBEDDED: "1",
    ROOMS_DATA_DIR: dataDir,
    CONDUIT_DATA_DIR: conduitDir,
    ROOMS_SIDECAR_PORT: String(port),
    CONDUIT_PARENT_PID: String(process.pid),
    ROOMS_ALLOWED_ORIGINS: "tauri://localhost",
  },
  stdout: "pipe",
  stderr: "pipe",
});

try {
  // It says it is listening by writing its runtime file.
  const runtimeFile = join(dataDir, "sidecar.json");
  const deadline = Date.now() + 20_000;
  while (!existsSync(runtimeFile) && Date.now() < deadline && engine.exitCode === null) await Bun.sleep(100);

  if (!existsSync(runtimeFile)) {
    const said = (await new Response(engine.stderr).text()) + (await new Response(engine.stdout).text());
    check("the engine starts", false, said.trim().split("\n").slice(-6).join(" | ") || `exit ${engine.exitCode}`);
  } else {
    const runtime = JSON.parse(readFileSync(runtimeFile, "utf8")) as { port: number; token: string; pid: number };
    check("the engine starts and says where it is", runtime.port === port && runtime.token.length === 64 && runtime.pid === engine.pid);
    const token = { "x-rooms-token": runtime.token };

    check("a call with no token is refused", (await fetch(`${base}/api/projects`)).status === 401);
    check("a call from a web page is refused", (await fetch(`${base}/api/projects`, { headers: { ...token, origin: "http://evil.example" } })).status === 401);

    const projects = await fetch(`${base}/api/projects`, { headers: token });
    check("the database opens and answers", projects.status === 200, String(projects.status));

    // Inside Conduit, what reaches a session does not exist.
    check("a closed route answers 404", (await fetch(`${base}/api/sessions`, { headers: token })).status === 404);

    const hired = await fetch(`${base}/api/agents`, {
      method: "POST",
      headers: { ...token, "content-type": "application/json" },
      body: JSON.stringify({ name: "Smoke", instructions: "Answer briefly.", persona: "Terse." }),
    });
    check("an agent can be hired (a write, in a transaction)", hired.status === 201, String(hired.status));

    const listed = (await (await fetch(`${base}/api/projects`, { headers: token })).json()) as { projects: { kind: string }[] };
    check("and is there to be read back", listed.projects.some((project) => project.kind === "hired"));

    const catalog = (await (await fetch(`${base}/api/connectors/catalog`, { headers: token })).json()) as { entries: unknown[] };
    check("the service catalogue is there", catalog.entries.length > 10, String(catalog.entries.length));

    check("the pass-through refuses a call with no key", (await fetch(`${base}/api/mcp/anything`, { method: "POST", body: "{}" })).status === 401);

    check("nothing was written into Conduit's own folder", !existsSync(conduitDir) || readdirSync(conduitDir).length === 0);
  }
} finally {
  engine.kill();
  await engine.exited;
  // Windows lets go of an open database a moment after the process ends.
  for (let i = 0; i < 20; i += 1) {
    try {
      rmSync(root, { recursive: true, force: true });
      break;
    } catch {
      await Bun.sleep(100);
    }
  }
}

console.log(failed ? "\nThe engine did not pass." : "\nThe engine works on this system.");
process.exit(failed ? 1 : 0);
