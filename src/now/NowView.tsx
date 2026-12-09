import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { useVisibleProjects } from "../hooks/useVisibleProjects";
import { useJobs } from "../hooks/useJobs";
import { FirstSteps } from "../welcome/FirstSteps";
import { DecisionCard, useDecisionRouting } from "../components/PendingDecisions";
import { ChevronRightIcon, PlusIcon } from "../components/Icons";
import type { PendingAsk } from "../asks";
import type { PendingPermission } from "../permissionView";
import {
  SECTION_IDS,
  countsOf,
  heldSessions,
  jobsBySession,
  needsWhat,
  nowBoard,
  shownJobs,
  summarySentence,
  tallyCells,
  type NowRow,
} from "../nowList";
import { AsleepLine, EarlierRow, FinishedRow, NeedsCard, WorkingTile } from "./NowCards";
import { CARD_FRAME, Kbd, Menu, Section } from "./NowParts";
import { JobsPanel, ServiceLine, TasksPanel, UpNextPanel, UsagePanelLite } from "./SidePanels";
import { SessionPeek, type PeekTarget } from "./SessionPeek";
import { NowTasksContext } from "./tasks";
import { askForNewProject, askForNewSession } from "./nowActions";
import { useClock } from "./useClock";
import { useNowKeys } from "./useNowKeys";

/** Every duration on the page is re-read this often, from one timer. */
const CLOCK_MS = 20_000;
const EARLIER_KEY = "conduit.nowEarlierOpen";

function readEarlierOpen(): boolean {
  try {
    return localStorage.getItem(EARLIER_KEY) === "1";
  } catch {
    return false;
  }
}

/** The oldest held item of each session: the one its card shows. */
function oldestBySession<T extends { session: string; createdMs: number }>(items: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const item of Object.values(items)) {
    const cur = out[item.session];
    if (!cur || item.createdMs < cur.createdMs) out[item.session] = item;
  }
  return out;
}

/**
 * Now: what waits on the person, what is running and what finished, across the projects
 * this window shows, with the actions to deal with each in place. Every decision (who is
 * listed where, in what order, the words, the keys) is `src/nowList.ts`; this draws it.
 *
 * It mounts no terminal, and being here is not being "in front" of any session, so a
 * finished session stays listed until the person opens it or marks it seen.
 */
export function NowView() {
  const loaded = useStore((s) => s.stateLoaded);
  const projects = useVisibleProjects();
  const live = useStore((s) => s.live);
  const asks = useStore((s) => s.asks);
  const permissions = useStore((s) => s.permissions);
  const parked = useStore((s) => s.parkedSessions);
  const contexts = useStore((s) => s.sessionContext);
  const decisions = useStore((s) => s.pendingDecisions);
  const tasks = use(NowTasksContext).tasks;
  const allJobs = useJobs();
  const now = useClock(CLOCK_MS);
  const routing = useDecisionRouting();

  const askOf = useMemo(() => oldestBySession<PendingAsk>(asks), [asks]);
  const permOf = useMemo(() => oldestBySession<PendingPermission>(permissions), [permissions]);
  const held = useMemo(() => heldSessions(Object.values(asks), Object.values(permissions)), [asks, permissions]);
  const board = useMemo(() => nowBoard(projects, live, { held, parked, nowMs: now }), [projects, live, held, parked, now]);
  const counts = countsOf(board);

  const { listed, names } = useMemo(() => {
    const ids = new Set<string>();
    const byId: Record<string, string> = {};
    for (const p of projects) {
      for (const s of p.sessions) {
        ids.add(s.id);
        byId[s.id] = s.name;
      }
    }
    return { listed: ids, names: byId };
  }, [projects]);
  const jobs = useMemo(() => shownJobs(allJobs, listed), [allJobs, listed]);
  const jobsOf = useMemo(() => jobsBySession(jobs), [jobs]);

  // Proposals for the projects this window shows. The floating stack leaves these to us.
  const proposals = useMemo(() => {
    const ids = new Set(projects.map((p) => p.id));
    return decisions.filter((d) => ids.has(d.projectId));
  }, [decisions, projects]);

  const [earlierOpen, setEarlierOpen] = useState(readEarlierOpen);
  const toggleEarlier = useCallback((open: boolean) => {
    setEarlierOpen(open);
    try {
      localStorage.setItem(EARLIER_KEY, open ? "1" : "0");
    } catch {
      // A machine that cannot remember it just starts closed next time.
    }
  }, []);

  // Peek: one session at a time; closing gives focus back to the card it was opened from.
  const [peekId, setPeekId] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const openPeek = useCallback((sessionId: string) => setPeekId(sessionId), []);
  const closePeek = useCallback(() => setPeekId(null), []);
  // Focus goes back once the panel is gone from the page, in an effect and not in an
  // animation frame: a window that is covered or minimised runs no frames, and the card
  // would never get focus back.
  const peekedBefore = useRef<string | null>(null);
  useEffect(() => {
    const was = peekedBefore.current;
    peekedBefore.current = peekId;
    if (was && !peekId) {
      root.current?.querySelector<HTMLElement>(`[data-now-card][data-session="${CSS.escape(was)}"]`)?.focus();
    }
  }, [peekId]);
  const peek = useMemo((): PeekTarget | null => {
    if (!peekId) return null;
    const of = (row: NowRow, noReply?: string): PeekTarget => ({
      projectId: row.projectId,
      projectName: row.projectName,
      projectColor: row.projectColor,
      sessionId: row.sessionId,
      sessionName: row.sessionName,
      agent: row.agent,
      status: row.status,
      asleep: false,
      noReply,
    });
    const needs = board.needsYou.find((r) => r.sessionId === peekId);
    if (needs) {
      if (held.has(peekId)) return of(needs, "It is waiting on the answer its card asks for. Answer there first.");
      const what = needsWhat(needs.needsKind);
      return of(needs, what.canReply ? undefined : what.text);
    }
    const row = [...board.working, ...board.finished, ...board.earlier].find((r) => r.sessionId === peekId);
    return row ? of(row) : null;
  }, [peekId, board, held]);
  // The session left the page (stopped, removed, hidden): the panel goes with it.
  useEffect(() => {
    if (peekId && !peek) setPeekId(null);
  }, [peekId, peek]);

  useNowKeys(root, peek !== null);

  const newSessionItems = useMemo(
    () => projects.map((p) => ({ id: p.id, label: p.name, hint: p.path, onSelect: () => askForNewSession(p.id) })),
    [projects],
  );
  const newSession = (
    <Menu
      label="New session"
      trigger={
        <>
          <PlusIcon size={11} /> New session
        </>
      }
      triggerClass="ui-btn ui-btn-secondary ui-btn-md tw:inline-flex tw:items-center tw:gap-1.5"
      items={newSessionItems}
      empty="Add a project first: a session runs in a project's folder."
    />
  );

  const goTo = (cell: { id: string; target: string }) => {
    if (cell.id === "earlier") toggleEarlier(true);
    requestAnimationFrame(() => document.getElementById(cell.target)?.scrollIntoView({ block: "start", behavior: "auto" }));
  };

  const busy = counts.waiting + counts.working + counts.finished + proposals.length > 0;

  return (
    <div ref={root} data-now-page className="now-page tw:relative tw:h-full tw:min-w-0 tw:flex-1 tw:overflow-hidden tw:bg-panel tw:font-sans tw:text-bright">
      <div className="tw:h-full tw:overflow-y-auto tw:px-8 tw:pb-10 tw:pt-10">
        <div className="tw:mx-auto tw:flex tw:max-w-[1120px] tw:flex-col tw:gap-6">
          <header className="tw:flex tw:items-end tw:gap-4">
            <div className="tw:min-w-0 tw:flex-1">
              <h2 className="tw:m-0 tw:text-[18px] tw:font-semibold tw:text-bright">Now</h2>
              {loaded && (
                <p data-now-summary className="tw:m-0 tw:mt-1 tw:text-ui tw:text-mid">
                  {summarySentence(counts)}
                  {proposals.length > 0 && `, ${proposals.length} ${proposals.length === 1 ? "proposal" : "proposals"} to answer`}
                </p>
              )}
            </div>
            {loaded && newSession}
          </header>

          <FirstSteps />

          {loaded && (
            <>
              <nav aria-label="Counts" className="tw:grid tw:grid-cols-4 tw:gap-2">
                {tallyCells(board, tasks === null ? null : tasks.length).map((cell) => (
                  <button
                    key={cell.id}
                    type="button"
                    data-now-tally={cell.id}
                    className="tw:flex tw:cursor-pointer tw:flex-col tw:gap-0.5 tw:rounded-card tw:border tw:border-line tw:bg-sidebar tw:px-3 tw:py-2 tw:text-left tw:hover:border-line-strong tw:focus-visible:outline-2 tw:focus-visible:outline-accent"
                    onClick={() => goTo(cell)}
                  >
                    <span
                      className={`tw:text-heading tw:font-semibold tw:tabular-nums ${
                        cell.count === 0 ? "tw:text-dim" : cell.warn ? "tw:text-warn" : "tw:text-bright"
                      }`}
                    >
                      {cell.count}
                    </span>
                    <span className={`tw:text-label ${cell.count === 0 ? "tw:text-dim" : "tw:text-mid"}`}>{cell.label}</span>
                  </button>
                ))}
              </nav>

              <div className="now-grid">
                <div className="tw:flex tw:min-w-0 tw:flex-col tw:gap-7">
                  {!busy && (
                    <div data-now-quiet className={`${CARD_FRAME} tw:flex tw:flex-col tw:items-start tw:gap-3 tw:border-line tw:p-5`}>
                      <div>
                        <p className="tw:m-0 tw:text-name tw:font-semibold tw:text-bright">All quiet</p>
                        <p className="tw:m-0 tw:mt-1 tw:text-ui tw:text-mid">
                          {projects.length === 0
                            ? "Add a project to start a session in it."
                            : "Nothing is waiting on you and no session is running."}
                        </p>
                      </div>
                      {projects.length === 0 ? (
                        <button type="button" className="ui-btn ui-btn-primary ui-btn-md" onClick={askForNewProject}>
                          Add a project
                        </button>
                      ) : (
                        newSession
                      )}
                    </div>
                  )}

                  {/* All quiet already says nothing is waiting: a "Needs you 0" heading under it is noise. */}
                  {(busy || board.needsYou.length + proposals.length > 0) && (
                  <Section id={SECTION_IDS.needs} title="Needs you" count={board.needsYou.length + proposals.length} warn>
                    {board.needsYou.length + proposals.length === 0 ? (
                      busy && <p className="tw:m-0 tw:text-note tw:text-dim">Nothing is waiting on you.</p>
                    ) : (
                      <div className="tw:flex tw:flex-col tw:gap-2.5">
                        {board.needsYou.map((row) => (
                          <NeedsCard
                            key={row.sessionId}
                            row={row}
                            now={now}
                            ask={askOf[row.sessionId]}
                            perm={askOf[row.sessionId] ? undefined : permOf[row.sessionId]}
                            onPeek={openPeek}
                          />
                        ))}
                        {proposals.map((d) => (
                          <article
                            key={d.id}
                            data-now-proposal={d.id}
                            aria-label={`A room proposes work in ${d.projectName}`}
                            className={`${CARD_FRAME} tw:border-warn/40 tw:p-3.5`}
                          >
                            <DecisionCard decision={d} availability={routing.availability} threshold={routing.threshold} flush />
                          </article>
                        ))}
                      </div>
                    )}
                  </Section>
                  )}

                  {board.working.length > 0 && (
                    <Section id={SECTION_IDS.working} title="Working" count={board.working.length}>
                      <div className="now-tiles">
                        {board.working.map((row) => (
                          <WorkingTile
                            key={row.sessionId}
                            row={row}
                            now={now}
                            context={contexts[row.sessionId]?.fraction}
                            jobs={jobsOf[row.sessionId] ?? ""}
                            onPeek={openPeek}
                          />
                        ))}
                      </div>
                    </Section>
                  )}

                  {board.finished.length > 0 && (
                    <Section id={SECTION_IDS.finished} title="Finished, your move" count={board.finished.length}>
                      <div className="tw:flex tw:flex-col tw:gap-2">
                        {board.finished.map((row) => (
                          <FinishedRow key={row.sessionId} row={row} now={now} onPeek={openPeek} />
                        ))}
                      </div>
                    </Section>
                  )}

                  <section id={SECTION_IDS.earlier} aria-label="Earlier" className="tw:flex tw:scroll-mt-4 tw:flex-col tw:gap-2">
                    <button
                      type="button"
                      aria-expanded={earlierOpen}
                      aria-controls="now-earlier-body"
                      className="tw:flex tw:cursor-pointer tw:items-center tw:gap-1.5 tw:self-start tw:rounded-row tw:py-0.5 tw:pr-2 tw:text-ui tw:font-medium tw:text-mid tw:hover:text-bright tw:focus-visible:outline-2 tw:focus-visible:outline-accent"
                      onClick={() => toggleEarlier(!earlierOpen)}
                    >
                      <ChevronRightIcon size={11} className={earlierOpen ? "tw:rotate-90" : undefined} />
                      Earlier
                      <span className="tw:text-label tw:font-normal tw:tabular-nums tw:text-dim">
                        {board.earlier.length} idle
                        {board.asleep.length > 0 && `, ${board.asleep.length} not running`}
                      </span>
                    </button>
                    {earlierOpen && (
                      <div id="now-earlier-body" className="tw:flex tw:flex-col tw:gap-3">
                        {board.earlier.length === 0 ? (
                          <p className="tw:m-0 tw:px-2 tw:text-note tw:text-dim">No session has gone idle in the last 24 hours.</p>
                        ) : (
                          <div className="tw:flex tw:flex-col">
                            {board.earlier.map((row) => (
                              <EarlierRow key={row.sessionId} row={row} now={now} onPeek={openPeek} />
                            ))}
                          </div>
                        )}
                        {board.asleep.length > 0 && (
                          <div className="tw:flex tw:flex-col tw:gap-1">
                            <p className="tw:m-0 tw:px-2 tw:text-label tw:text-dim">
                              Not running. Starting one is your click; nothing here starts by itself.
                            </p>
                            <ul className="tw:m-0 tw:flex tw:list-none tw:flex-col tw:p-0">
                              {board.asleep.map((row) => (
                                <AsleepLine key={row.sessionId} row={row} />
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </section>

                  <p className="tw:m-0 tw:flex tw:flex-wrap tw:items-center tw:gap-x-3 tw:gap-y-1.5 tw:text-label tw:text-dim" aria-label="Keyboard">
                    <span className="tw:inline-flex tw:items-center tw:gap-1"><Kbd>J</Kbd><Kbd>K</Kbd> move</span>
                    <span className="tw:inline-flex tw:items-center tw:gap-1"><Kbd>Enter</Kbd> open</span>
                    <span className="tw:inline-flex tw:items-center tw:gap-1"><Kbd>P</Kbd> peek</span>
                    <span className="tw:inline-flex tw:items-center tw:gap-1"><Kbd>R</Kbd> reply</span>
                    <span className="tw:inline-flex tw:items-center tw:gap-1"><Kbd>1</Kbd>-<Kbd>9</Kbd> answer</span>
                    <span className="tw:inline-flex tw:items-center tw:gap-1"><Kbd>E</Kbd> mark seen</span>
                    <span className="tw:inline-flex tw:items-center tw:gap-1"><Kbd>Esc</Kbd> leave a field</span>
                  </p>
                </div>

                <aside aria-label="Also now" className="tw:flex tw:min-w-0 tw:flex-col tw:gap-6">
                  <ServiceLine />
                  <TasksPanel now={now} />
                  <UpNextPanel now={now} />
                  <UsagePanelLite />
                  <JobsPanel jobs={jobs} names={names} now={now} />
                </aside>
              </div>
            </>
          )}
        </div>
      </div>
      {peek && <SessionPeek key={peek.sessionId} target={peek} onClose={closePeek} />}
    </div>
  );
}
