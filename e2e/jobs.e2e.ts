import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { E2E_DATA_DIR } from "../wdio.conf";
import { runShim } from "./shim";

/**
 * `conduit run`, as the user sees it: an agent hands Conduit a command through the real
 * shim, and it shows under Activity, with its output, and can be stopped there.
 *
 * `src-tauri/tests/cli_jobs.rs` covers the shim-to-engine chain. What only this can check
 * is the window: the Jobs segment existing only while there are jobs, the Activity tab's
 * count of running ones, the live output, the Stop
 * button, and the list following a job to its end.
 *
 * No agent is spawned: the shim is run directly, exactly as an agent's shell tool would.
 */

type ShimStatus = { installed: boolean; path: string | null };

const env = { ...process.env, CONDUIT_DATA_DIR_NAME: E2E_DATA_DIR };
delete (env as Record<string, string | undefined>).CONDUIT_SESSION_ID;

const text = (selector: string): Promise<string[]> =>
  browser.execute(
    (sel: string) => Array.from(document.querySelectorAll(sel)).map((e) => (e.textContent ?? "").trim()),
    selector,
  ) as Promise<string[]>;

const clickFirst = (selector: string, startsWith?: string): Promise<boolean> =>
  browser.execute(
    (sel: string, want: string | null) => {
      const el = Array.from(document.querySelectorAll<HTMLElement>(sel)).find(
        (e) => want === null || (e.textContent ?? "").trim().startsWith(want),
      );
      el?.click();
      return !!el;
    },
    selector,
    startsWith ?? null,
  ) as Promise<boolean>;

// Jobs are a segment of the bottom panel's Activity tab. The tab carries the number of
// running jobs; the segment exists only while the project has a job. The tab itself can be
// there with no job at all (Decisions and Messages live in it too), so only the segment
// answers "is there a job".
const activityTab = async () =>
  (await text(".bottom-panel .panel-tab")).find((t) => t.startsWith("Activity"));
const jobsSegment = async () => (await text(".bottom-panel .seg-btn")).find((t) => t === "Jobs");

// `conduit.cmd` has no jobs yet and says so (cli_shim.rs).
(process.platform === "win32" ? describe.skip : describe)("jobs started with conduit run", () => {
  let shim: string;
  let project: string;

  before(async () => {
    const status = (await browser.execute(() =>
      (window as any).__TAURI__.core.invoke("install_cli_shim"),
    )) as ShimStatus;
    if (!status?.path) throw new Error("install_cli_shim did not report a path");
    shim = status.path;
    // realpath: the shim reports `pwd -P`, and macOS's tmpdir is a symlink.
    project = join(realpathSync(mkdtempSync(join(tmpdir(), "conduit-e2e-jobs-"))), "jobs-project");
    mkdirSync(project, { recursive: true });
    runShim(shim, [project], env);
    await browser.waitUntil(
      async () => (await text(".project-block .name")).includes("jobs-project"),
      { timeout: 20_000, timeoutMsg: "the project never appeared in the sidebar" },
    );
  });

  it("has no Jobs segment until there is a job", async () => {
    // Open Activity if it exists (continuity may have put it there) so the segments render.
    await clickFirst(".bottom-panel .panel-tab", "Activity");
    expect(await jobsSegment()).toBeUndefined();
  });

  it("shows a running job with its output", async () => {
    const id = execFileSync(shim, ["run", "--bg", "--name", "e2e-job", "echo hello-from-job; sleep 60"], {
      env,
      cwd: project,
      encoding: "utf8",
    }).trim();
    expect(id).toMatch(/^j\d+$/);

    await browser.waitUntil(async () => (await activityTab()) === "Activity 1", {
      timeout: 10_000,
      timeoutMsg: "the Activity tab did not show one running job",
    });
    expect(await clickFirst(".bottom-panel .panel-tab", "Activity")).toBe(true);
    await browser.waitUntil(async () => (await jobsSegment()) === "Jobs", {
      timeout: 5_000,
      timeoutMsg: "the Jobs segment did not appear",
    });
    expect(await clickFirst(".bottom-panel .seg-btn", "Jobs")).toBe(true);

    await browser.waitUntil(async () => (await text(".job-row .job-name")).includes("e2e-job"), {
      timeout: 5_000,
      timeoutMsg: "the job is not listed",
    });
    expect((await text(".job-row .job-meta"))[0]).toContain("running");
    await browser.waitUntil(async () => ((await text(".job-output"))[0] ?? "").includes("hello-from-job"), {
      timeout: 5_000,
      timeoutMsg: "the job's output never showed",
    });
  });

  it("stops the job from the panel", async () => {
    expect(await clickFirst(".job-stop")).toBe(true);
    await browser.waitUntil(async () => ((await text(".job-row .job-meta"))[0] ?? "").includes("stopped"), {
      timeout: 15_000,
      timeoutMsg: "the job did not read as stopped after Stop",
    });
    // Nothing running: the tab drops its count, the finished job keeps its segment, and
    // the Stop button is gone.
    expect(await activityTab()).toBe("Activity");
    expect(await jobsSegment()).toBe("Jobs");
    expect(await text(".job-stop")).toEqual([]);
  });

  it("reports a failed command's exit code in the shell and in the list", async () => {
    const run = spawnSync(shim, ["run", "--name", "fails", "echo about-to-fail; exit 3"], {
      env,
      cwd: project,
      encoding: "utf8",
    });
    expect(run.status).toBe(3);
    expect(run.stdout).toBe("about-to-fail\n");
    await browser.waitUntil(
      async () => (await text(".job-row")).some((row) => row.includes("fails") && row.includes("exit 3")),
      { timeout: 10_000, timeoutMsg: "the failed job is not shown with its exit code" },
    );
  });
});
