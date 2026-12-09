import { memo, use, useMemo } from "react";
import { useStore } from "../store";
import { useAgentSchedules } from "../agents/index";
import {
  agyRow,
  claudeRow,
  codexRow,
  commandCodeRow,
  meterView,
} from "../usageRows";
import { indicatorMeta } from "../components/ClaudeStatusPill";
import { jobDuration, type Job } from "../jobs";
import { SECTION_IDS, dueWords, inWords, upcomingRuns, usageLines } from "../nowList";
import { SidePanel } from "./NowParts";
import { NowTasksContext } from "./tasks";

const rowClass = "tw:flex tw:items-baseline tw:gap-2 tw:text-ui";
const listClass = "tw:m-0 tw:flex tw:list-none tw:flex-col tw:gap-1.5 tw:p-0";
const emptyClass = "tw:m-0 tw:text-note tw:text-dim";

/** The person's own open tasks. Draws nothing until someone provides a task list. */
export function TasksPanel({ now }: { now: number }) {
  const { tasks, onOpenTask } = use(NowTasksContext);
  if (tasks === null) return null;
  return (
    <SidePanel id={SECTION_IDS.tasks} title="Your tasks" note={tasks.length}>
      {tasks.length === 0 ? (
        <p className={emptyClass}>No open tasks.</p>
      ) : (
        <ul className={listClass}>
          {tasks.slice(0, 8).map((t) => {
            const due = dueWords(t.dueOn, now);
            return (
              <li key={t.id}>
                <button
                  type="button"
                  className="tw:flex tw:w-full tw:cursor-pointer tw:items-baseline tw:gap-2 tw:rounded-row tw:px-1.5 tw:py-1 tw:text-left tw:text-ui tw:hover:bg-hover tw:focus-visible:outline-2 tw:focus-visible:outline-accent"
                  onClick={() => onOpenTask(t.id)}
                >
                  <span className="tw:shrink-0 tw:text-label tw:tabular-nums tw:text-dim">{t.key}</span>
                  <span className="tw:min-w-0 tw:flex-1 tw:truncate tw:text-bright">{t.title}</span>
                  {due && <span className={`tw:shrink-0 tw:text-label ${due.late ? "tw:text-bad" : "tw:text-dim"}`}>{due.text}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {tasks.length > 8 && <p className={emptyClass}>and {tasks.length - 8} more</p>}
    </SidePanel>
  );
}

/** When each hired agent next runs by schedule. Only while the agents engine is on and
 *  has answered; it reads schedules alone, never the engine's own idea of sessions. */
export function UpNextPanel({ now }: { now: number }) {
  const enabled = useStore((s) => s.agentsEnabled);
  if (!enabled) return null;
  return <UpNextList now={now} />;
}

function UpNextList({ now }: { now: number }) {
  const { state, schedules, names } = useAgentSchedules();
  const runs = useMemo(() => upcomingRuns(schedules, names), [schedules, names]);
  if (state === "off" || state === "loading") return null;
  return (
    <SidePanel title="Up next">
      {state === "error" ? (
        <p className={emptyClass}>The agents engine did not answer, so scheduled runs are unknown.</p>
      ) : runs.length === 0 ? (
        <p className={emptyClass}>No agent has a scheduled run.</p>
      ) : (
        <ul className={listClass}>
          {runs.map((r) => (
            <li key={r.id} className={rowClass}>
              <span className="tw:shrink-0 tw:font-medium tw:text-bright">{r.agentName}</span>
              <span className="tw:min-w-0 tw:flex-1 tw:truncate tw:text-mid" title={r.title}>
                {r.title}
              </span>
              <span className="tw:shrink-0 tw:text-label tw:tabular-nums tw:text-dim" title={new Date(r.at).toLocaleString()}>
                {r.at <= now ? "due now" : inWords(r.at - now)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </SidePanel>
  );
}

/** The account windows closest to their limit. Number and bar come from one `meterView`
 *  call, in the direction Settings chose, so they cannot disagree. */
export function UsagePanelLite() {
  const claudeUsage = useStore((s) => s.claudeUsage);
  const agyMap = useStore((s) => s.agyUsageByAccount);
  const commandCodeUsage = useStore((s) => s.commandCodeUsage);
  const codexUsage = useStore((s) => s.codexUsage);
  const prefs = useStore((s) => s.usagePrefs);
  const lines = useMemo(
    () =>
      usageLines(
        [
          ...claudeUsage.map(claudeRow),
          ...Object.values(agyMap).map(agyRow),
          ...commandCodeUsage.filter((u) => u.usage.windows?.length).map(commandCodeRow),
          ...(codexUsage?.windows.length ? [codexRow(codexUsage)] : []),
        ],
        prefs.windows,
      ),
    [claudeUsage, agyMap, commandCodeUsage, codexUsage, prefs.windows],
  );
  if (lines.length === 0) return null;
  const low = Math.max(0, Math.min(1, prefs.lowThresholdPct / 100));
  return (
    <SidePanel title="Usage" note="closest to a limit">
      <ul className={`${listClass} tw:gap-2.5`}>
        {lines.map((line) => {
          const v = meterView(line.window, prefs.metric);
          const tight = 1 - v.severity <= low;
          return (
            <li key={line.key} className="tw:flex tw:flex-col tw:gap-1">
              <div className={rowClass}>
                <span className="tw:min-w-0 tw:flex-1 tw:truncate tw:text-mid" title={`${line.account}: ${line.window.label}`}>
                  {line.account} <span className="tw:text-dim">{line.window.label}</span>
                </span>
                <span className={`tw:shrink-0 tw:text-label tw:tabular-nums ${tight ? "tw:font-medium tw:text-bad" : "tw:text-dim"}`}>
                  {v.pct}% {v.word}
                  {tight ? " (low)" : ""}
                  {line.stale ? " (earlier reading)" : ""}
                </span>
              </div>
              <div className="tw:h-1 tw:overflow-hidden tw:rounded-full tw:bg-selection" aria-hidden>
                <div
                  className={`tw:h-full tw:origin-left tw:rounded-full ${tight ? "tw:bg-bad" : "tw:bg-mid"}`}
                  style={{ transform: `scaleX(${v.fraction})` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </SidePanel>
  );
}

/** Commands agents handed to Conduit that are still running. */
export const JobsPanel = memo(function JobsPanel({ jobs, names, now }: { jobs: Job[]; names: Record<string, string>; now: number }) {
  if (jobs.length === 0) return null;
  return (
    <SidePanel title="Running jobs" note={jobs.length}>
      <ul className={listClass}>
        {jobs.map((j) => (
          <li key={j.id} className={rowClass}>
            <span className="tw:min-w-0 tw:flex-1 tw:truncate tw:font-mono tw:text-label tw:text-bright" title={j.command}>
              {j.name}
            </span>
            <span className="tw:min-w-0 tw:shrink tw:truncate tw:text-label tw:text-dim">{j.owner ? names[j.owner] ?? "" : "no session"}</span>
            <span className="tw:shrink-0 tw:text-label tw:tabular-nums tw:text-dim">{jobDuration(j, now)}</span>
          </li>
        ))}
      </ul>
    </SidePanel>
  );
});

/** Claude's service status, only when something is wrong with it. */
export function ServiceLine() {
  const status = useStore((s) => s.claudeStatus);
  const bad = status && (status.indicator === "minor" || status.indicator === "major" || status.indicator === "critical");
  if (!bad) return null;
  return (
    <p role="status" className="tw:m-0 tw:rounded-control tw:border tw:border-warn/40 tw:px-2.5 tw:py-2 tw:text-note tw:leading-relaxed tw:text-mid">
      <span className="tw:font-medium tw:text-warn">Claude service: {indicatorMeta(status.indicator).label}.</span>{" "}
      {status.description}
    </p>
  );
}
