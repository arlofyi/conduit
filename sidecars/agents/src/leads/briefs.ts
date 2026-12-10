import { describeStep, type Brief, type JoinProgress, type Project, type RepoProgress } from "@rooms/shared";
import type { Ledger } from "../ledger/ledger";
import type { Db } from "../store/db";
import { logEvent } from "../store/events";
import { listProductRepos, reposChangedAt } from "../store/products";
import { guardedAccess, type DeniedIn } from "./access";
import { BRIEF_LIMITS, cleanBrief, commitsSince, STALE_AFTER_COMMITS, writeFirstBrief } from "./firstBrief";
import { toldOf } from "./knowledge";
import { productBriefPrompt, productBriefSystemPrompt } from "./prompts";
import { collectText, type LeadRuntime, type OnStep } from "./runtime";

/**
 * Briefs: getting one written when a speaker needs it and has none.
 *
 *   project  its lead reads the repo and writes it (firstBrief.ts)
 *   product  its lead writes it from the briefs of the repos under it, so each
 *            of those is written first if it is missing. It is written again
 *            when you change which repos the product has.
 *   hired    has no brief. What it knows is the instructions you gave it.
 */
export interface Briefs {
  /** True when this speaker has to write its brief before it can answer. */
  isDue(project: Project): boolean;
  /**
   * The brief as it stands, written first if it is due. Null for a hired agent.
   * `report` hears how the writing is getting on. If the brief is already being
   * written for someone else, that first caller's report is the one that hears it.
   */
  ensure(project: Project, report?: ReportJoining): Promise<Brief | null>;
  /**
   * True when a project's brief exists but the repo has moved on since: at least
   * STALE_AFTER_COMMITS commits newer than it. A product goes out of date by its own
   * rule (isDue). Never throws: a repo git cannot read is not stale.
   */
  isStale(project: Project): Promise<boolean>;
  /** Writes the brief again, whether or not it is due. One write per speaker at a time. */
  refresh(project: Project, report?: ReportJoining): Promise<Brief | null>;
  /**
   * Starts a refresh in the background when the brief is stale, checking at most every
   * STALE_CHECK_MS per project. Returns at once; a failure is logged, never thrown.
   */
  refreshIfStale(project: Project): void;
  /** True while this speaker's brief is being written. */
  isWriting(projectId: string): boolean;
  /** Why the last write of this speaker's brief failed, until one succeeds. */
  lastFailure(projectId: string): string | null;
}

/** How often a lead's turn may look at whether its brief is out of date. */
export const STALE_CHECK_MS = 30 * 60_000;

export type ReportJoining = (progress: JoinProgress) => void;

interface Deps {
  db: Db;
  ledger: Ledger;
  runtime: LeadRuntime;
  /** Inside Conduit: what in a repo is private and is not read into a brief (access.ts). */
  deniedIn?: DeniedIn;
  /** The clock, for tests. */
  now?: () => number;
}

/** A product brief is mostly put together from briefs already written. The reads are for checking how repos connect. */
const PRODUCT_BRIEF_READS = 12;

export function createBriefs({ db, ledger, runtime, deniedIn, now = Date.now }: Deps): Briefs {
  /** One write in flight per speaker, so a persona and a first message never start two. */
  const writing = new Map<string, Promise<Brief>>();
  /** When each project's brief was last looked at for being out of date. */
  const checkedAt = new Map<string, number>();
  /** The last write that failed, by speaker, cleared by the next one that works. */
  const failures = new Map<string, string>();

  function isDue(project: Project): boolean {
    // Neither has a repo to write a brief from.
    if (project.kind === "hired" || project.kind === "connector") return false;

    const brief = ledger.readBrief(project.id);
    if (!brief) return true;
    if (project.kind === "project") return false;

    const changedAt = reposChangedAt(db, project.id);
    return changedAt !== null && brief.writtenAt < changedAt;
  }

  /**
   * Writes a product's brief. Its repos are read side by side, so progress is
   * reported as a picture of all of them, replaced each time one moves on.
   */
  async function writeProductBrief(product: Project, report?: ReportJoining): Promise<Brief> {
    const repos = listProductRepos(db, product.id);

    const progress = new Map<string, RepoProgress>(
      repos.map((repo) => [repo.id, { handle: repo.handle, state: isDue(repo) ? "waiting" : "done", doing: null }]),
    );
    const tell = (doing: string | null) => report?.({ doing, repos: [...progress.values()] });
    const move = (repo: Project, to: Pick<RepoProgress, "state" | "doing">) => {
      progress.set(repo.id, { handle: repo.handle, ...to });
      tell(null);
    };

    // A repo whose brief cannot be written is described to the product lead as unknown. It does not stop the others.
    await Promise.all(
      repos.filter(isDue).map(async (repo) => {
        move(repo, { state: "reading", doing: null });
        try {
          await ensure(repo, ({ doing }) => move(repo, { state: "reading", doing }));
          move(repo, { state: "done", doing: null });
        } catch {
          move(repo, { state: "failed", doing: null });
        }
      }),
    );

    const wake = runtime.wake({
      project: product,
      reason: "refresh_brief",
      systemPrompt: productBriefSystemPrompt(product),
      prompt: productBriefPrompt(
        product,
        repos.map((repo) => ({ repo, brief: ledger.readBrief(repo.id) })),
        toldOf(ledger, product),
      ),
      access: await guardedAccess(db, product, PRODUCT_BRIEF_READS, deniedIn),
      limits: BRIEF_LIMITS,
    });

    tell(`Writing up ${product.displayName}`);
    const body = await collectText(wake, (step) => tell(describeStep(step, "doing")));
    return ledger.writeBrief(product.id, cleanBrief(body), "lead");
  }

  async function writeProjectBrief(project: Project, report?: ReportJoining): Promise<Brief> {
    const onStep: OnStep = (step) => report?.({ doing: describeStep(step, "doing"), repos: [] });

    const denied = deniedIn ? await deniedIn(project) : [];
    if (denied === null) throw new Error(`Conduit could not say what is private in ${project.displayName}, so its repo was not read.`);
    // A rewrite starts from the brief as it stands and what the person told the lead.
    return writeFirstBrief(project, runtime, ledger, onStep, denied, {
      brief: ledger.readBrief(project.id),
      told: toldOf(ledger, project),
    });
  }

  function write(project: Project, report?: ReportJoining): Promise<Brief> {
    let inFlight = writing.get(project.id);
    if (!inFlight) {
      const started = project.kind === "product" ? writeProductBrief(project, report) : writeProjectBrief(project, report);
      inFlight = started
        .then(
          (brief) => {
            failures.delete(project.id);
            return brief;
          },
          (error: unknown) => {
            failures.set(project.id, error instanceof Error ? error.message : String(error));
            throw error;
          },
        )
        .finally(() => writing.delete(project.id));
      writing.set(project.id, inFlight);
    }
    return inFlight;
  }

  function ensure(project: Project, report?: ReportJoining): Promise<Brief | null> {
    if (!isDue(project)) return Promise.resolve(ledger.readBrief(project.id));
    return write(project, report);
  }

  function refresh(project: Project, report?: ReportJoining): Promise<Brief | null> {
    if (project.kind !== "project" && project.kind !== "product") return Promise.resolve(null);
    return write(project, report);
  }

  async function isStale(project: Project): Promise<boolean> {
    if (project.kind !== "project" || !project.repoPath) return false;
    const brief = ledger.readBrief(project.id);
    if (!brief) return false;
    const count = await commitsSince(project.repoPath, brief.writtenAt);
    return count !== null && count >= STALE_AFTER_COMMITS;
  }

  function refreshIfStale(project: Project): void {
    if (project.kind !== "project" || writing.has(project.id)) return;
    const last = checkedAt.get(project.id);
    if (last !== undefined && now() - last < STALE_CHECK_MS) return;
    checkedAt.set(project.id, now());

    void isStale(project)
      .then((stale) => (stale ? write(project) : null))
      .then((brief) => {
        if (brief) logEvent(db, "brief_refreshed", null, { projectId: project.id, version: brief.version, stale: true });
      })
      .catch((error) => console.error(`[sidecar] could not refresh the brief of ${project.handle}:`, error));
  }

  return { isDue, ensure, isStale, refresh, refreshIfStale, isWriting: (projectId) => writing.has(projectId),
    lastFailure: (projectId) => failures.get(projectId) ?? null,
  };
}
