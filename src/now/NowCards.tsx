import { memo, useState } from "react";
import type { PendingAsk } from "../asks";
import type { PendingPermission } from "../permissionView";
import { AskCard } from "../components/AskCard";
import { PermissionCard } from "../components/PermissionCard";
import { Button } from "../components/ui";
import { EllipsisIcon, GitBranchIcon } from "../components/Icons";
import { modeLabel } from "../permissionMode";
import {
  agoWords,
  failureWords,
  needsWhat,
  spanWords,
  waitedWords,
  type AsleepRow,
  type NowRow,
} from "../nowList";
import { CARD_FRAME, Menu, Who, cardProps } from "./NowParts";
import { SessionReply } from "./SessionReply";
import { useLastWords } from "./useLastWords";
import { markSeenAfterHoldoff, openSession, startSession, stopSessionAsked } from "./nowActions";

/** Rows are rebuilt on every hook event of every session; a card redraws only when one
 *  of ITS fields moved. */
function sameRow(a: NowRow, b: NowRow): boolean {
  for (const k of Object.keys(a) as (keyof NowRow)[]) if (a[k] !== b[k]) return false;
  return true;
}
function sameProps<T extends { row: NowRow }>(a: T, b: T): boolean {
  for (const k of Object.keys(a) as (keyof T)[]) {
    if (k === "row") continue;
    if (a[k] !== b[k]) return false;
  }
  return sameRow(a.row, b.row);
}

function Branch({ name }: { name: string | null }) {
  if (!name) return null;
  return (
    <span className="tw:inline-flex tw:min-w-0 tw:items-center tw:gap-1 tw:text-label tw:text-dim" title={`Worktree branch ${name}`}>
      <GitBranchIcon size={11} />
      <span className="tw:truncate">{name}</span>
    </span>
  );
}

function Words({ text, quiet }: { text: string; quiet?: boolean }) {
  return (
    <p className={`tw:m-0 tw:line-clamp-3 tw:text-ui tw:leading-relaxed tw:select-text ${quiet ? "tw:text-dim" : "tw:text-mid"}`}>{text}</p>
  );
}

const actionRow = "tw:flex tw:shrink-0 tw:items-center tw:gap-1.5";

interface CardBase {
  row: NowRow;
  now: number;
  onPeek: (sessionId: string) => void;
}

/** One session waiting on the person, and what it waits for. */
export const NeedsCard = memo(function NeedsCard({
  row,
  now,
  ask,
  perm,
  onPeek,
}: CardBase & { ask: PendingAsk | undefined; perm: PendingPermission | undefined }) {
  const held = ask ?? perm;
  const waited = waitedWords(held ? { since: held.createdMs } : row, now);
  const what = needsWhat(row.needsKind);
  const claude = row.agent === "claude";
  // Last words only where there is no held card saying what is asked.
  const words = useLastWords(row.sessionId, held ? "" : row.agent, row.since ?? row.updatedAt);
  return (
    <article
      {...cardProps("needs", row.projectId, row.sessionId)}
      aria-label={`${row.sessionName} in ${row.projectName} needs you`}
      className={`${CARD_FRAME} tw:flex tw:flex-col tw:gap-3 tw:border-warn/40 tw:p-3.5`}
    >
      <header className="tw:flex tw:items-center tw:gap-3">
        <Who
          projectId={row.projectId}
          projectName={row.projectName}
          projectColor={row.projectColor}
          agent={row.agent}
          sessionName={row.sessionName}
          status={held ? "needsInput" : row.status}
        />
        <Branch name={row.branch} />
        <span className="tw:ml-auto tw:shrink-0 tw:text-label tw:tabular-nums tw:text-warn">{waited ? `waiting ${waited}` : "waiting"}</span>
      </header>

      {ask ? (
        <AskCard ask={ask} sessionName={row.sessionName} embedded className="now-held" />
      ) : perm ? (
        <PermissionCard perm={perm} sessionName={row.sessionName} embedded className="now-held" />
      ) : (
        <>
          <Words text={what.text} />
          {words && <Words text={`Last said: ${words}`} quiet />}
          {!claude && what.canReply && <Words text="Its last words can be read in its terminal." quiet />}
          {what.canReply && <SessionReply sessionId={row.sessionId} sessionName={row.sessionName} />}
        </>
      )}

      <footer className={`${actionRow} tw:justify-end`}>
        <Button variant="ghost" size="sm" data-now-action="peek" onClick={() => onPeek(row.sessionId)}>
          Peek
        </Button>
        <Button
          variant={held || what.canReply ? "secondary" : "primary"}
          size="sm"
          data-now-action="open"
          onClick={() => openSession(row.projectId, row.sessionId)}
        >
          Open
        </Button>
      </footer>
    </article>
  );
}, sameProps);

/** One running session: what it is doing and for how long. */
export const WorkingTile = memo(function WorkingTile({
  row,
  now,
  context,
  jobs,
  onPeek,
}: CardBase & {
  /** Context window in use, 0..1, when Conduit knows it. */
  context: number | undefined;
  /** Names of this session's running jobs, joined; "" for none. */
  jobs: string;
}) {
  const ran = row.since !== undefined ? spanWords(now - row.since) : null;
  const mode = row.permissionMode && row.permissionMode !== "default" ? modeLabel(row.permissionMode) : null;
  const doing = row.compacting ? "Compacting its context…" : row.activity?.trim() || "Working";
  const pct = context === undefined ? null : Math.round(context * 100);
  return (
    <article
      {...cardProps("working", row.projectId, row.sessionId)}
      aria-label={`${row.sessionName} in ${row.projectName} is working`}
      className={`${CARD_FRAME} tw:flex tw:min-w-0 tw:flex-col tw:gap-2 tw:border-line tw:p-3`}
    >
      <header className="tw:flex tw:items-center tw:gap-2">
        <Who
          projectId={row.projectId}
          projectName={row.projectName}
          projectColor={row.projectColor}
          agent={row.agent}
          sessionName={row.sessionName}
          status={row.status}
          compacting={row.compacting}
        />
        <span className="tw:ml-auto tw:shrink-0 tw:text-label tw:tabular-nums tw:text-dim">{ran ?? ""}</span>
      </header>
      <p className="tw:m-0 tw:line-clamp-2 tw:min-h-[2lh] tw:text-ui tw:leading-snug tw:text-mid" title={doing}>
        {doing}
      </p>
      <div className="tw:flex tw:flex-wrap tw:items-center tw:gap-x-3 tw:gap-y-1 tw:text-label tw:text-dim">
        <Branch name={row.branch} />
        {mode && <span title="Permission mode">mode: {mode}</span>}
        {pct !== null && (
          <span className={pct >= 85 ? "tw:text-warn" : undefined} title="How full its context window is">
            context {pct}%{pct >= 85 ? " (nearly full)" : ""}
          </span>
        )}
        {jobs && (
          <span className="tw:min-w-0 tw:truncate" title={`Running jobs: ${jobs}`}>
            jobs: {jobs}
          </span>
        )}
      </div>
      <footer className={`${actionRow} tw:justify-end`}>
        <Menu
          label={`More for ${row.sessionName}`}
          trigger={<EllipsisIcon size={14} />}
          triggerClass="ui-btn ui-btn-ghost ui-btn-sm"
          items={[
            {
              id: "stop",
              label: "Stop session…",
              hint: "Ends its agent mid-turn. Asks first.",
              danger: true,
              onSelect: () => void stopSessionAsked(row.projectId, row.sessionId, row.sessionName),
            },
          ]}
        />
        <Button variant="ghost" size="sm" data-now-action="peek" onClick={() => onPeek(row.sessionId)}>
          Peek
        </Button>
        <Button variant="secondary" size="sm" data-now-action="open" onClick={() => openSession(row.projectId, row.sessionId)}>
          Open
        </Button>
      </footer>
    </article>
  );
}, sameProps);

/** One session that finished its turn and has not been looked at. */
export const FinishedRow = memo(function FinishedRow({ row, now, onPeek }: CardBase) {
  // Marked, and waiting out the last of the done-holdoff before it leaves the list.
  const [marked, setMarked] = useState(false);
  const [replying, setReplying] = useState(false);
  const words = useLastWords(row.sessionId, row.agent, row.updatedAt);
  const when = row.updatedAt !== undefined ? agoWords(now - row.updatedAt) : null;
  const failed = row.failed ? failureWords(row.failed) : null;
  return (
    <article
      {...cardProps("finished", row.projectId, row.sessionId)}
      aria-label={`${row.sessionName} in ${row.projectName} ${failed ? "stopped on an error" : "finished"}`}
      className={`${CARD_FRAME} tw:flex tw:flex-col tw:gap-2 tw:p-3 ${failed ? "tw:border-bad/45" : "tw:border-line"} ${marked ? "tw:opacity-55" : ""}`}
    >
      <header className="tw:flex tw:items-center tw:gap-3">
        <Who
          projectId={row.projectId}
          projectName={row.projectName}
          projectColor={row.projectColor}
          agent={row.agent}
          sessionName={row.sessionName}
          status={row.status}
        />
        <Branch name={row.branch} />
        <span className="tw:ml-auto tw:shrink-0 tw:text-label tw:tabular-nums tw:text-dim">{when ?? ""}</span>
      </header>
      {failed && (
        <p className="tw:m-0 tw:text-ui tw:font-medium tw:text-bad">
          Turn failed: {failed}
        </p>
      )}
      {words ? (
        <Words text={words} />
      ) : words === undefined ? (
        <Words text="Reading its last words…" quiet />
      ) : (
        !failed && <Words text={row.agent === "claude" ? "Finished its turn." : "Finished its turn. Its reply is in its terminal."} quiet />
      )}
      {replying && (
        <SessionReply sessionId={row.sessionId} sessionName={row.sessionName} autoFocus onSent={() => setReplying(false)} />
      )}
      <footer className={`${actionRow} tw:justify-end`}>
        <Button
          variant="ghost"
          size="sm"
          data-now-action="seen"
          disabled={marked}
          title="Clear it from this list without opening it (E)"
          onClick={() => {
            setMarked(true);
            markSeenAfterHoldoff(row.sessionId);
          }}
        >
          {marked ? "Marked seen" : "Mark seen"}
        </Button>
        <Button variant="ghost" size="sm" data-now-action="peek" onClick={() => onPeek(row.sessionId)}>
          Peek
        </Button>
        <Button variant="ghost" size="sm" data-now-action="reply" aria-expanded={replying} onClick={() => setReplying((v) => !v)}>
          Reply
        </Button>
        <Button variant="secondary" size="sm" data-now-action="open" onClick={() => openSession(row.projectId, row.sessionId)}>
          Open
        </Button>
      </footer>
    </article>
  );
}, sameProps);

/** One idle session from the last day: a single quiet line. */
export const EarlierRow = memo(function EarlierRow({ row, now, onPeek }: CardBase) {
  const [replying, setReplying] = useState(false);
  const when = row.updatedAt !== undefined ? agoWords(now - row.updatedAt) : null;
  return (
    <article
      {...cardProps("earlier", row.projectId, row.sessionId)}
      aria-label={`${row.sessionName} in ${row.projectName}, idle`}
      className="now-card tw:flex tw:flex-col tw:gap-2 tw:rounded-control tw:px-2 tw:py-1.5 tw:outline-none tw:hover:bg-hover"
    >
      <div className="tw:flex tw:items-center tw:gap-3">
        <Who
          projectId={row.projectId}
          projectName={row.projectName}
          projectColor={row.projectColor}
          agent={row.agent}
          sessionName={row.sessionName}
          status={row.status}
        />
        {row.ended && <span className="tw:shrink-0 tw:text-label tw:text-dim">agent exited</span>}
        <span className="tw:ml-auto tw:shrink-0 tw:text-label tw:tabular-nums tw:text-dim">{when ?? ""}</span>
        <span className={actionRow}>
          <Button variant="ghost" size="sm" data-now-action="peek" onClick={() => onPeek(row.sessionId)}>
            Peek
          </Button>
          <Button variant="ghost" size="sm" data-now-action="reply" aria-expanded={replying} onClick={() => setReplying((v) => !v)}>
            Reply
          </Button>
          <Button variant="ghost" size="sm" data-now-action="open" onClick={() => openSession(row.projectId, row.sessionId)}>
            Open
          </Button>
        </span>
      </div>
      {replying && (
        <SessionReply sessionId={row.sessionId} sessionName={row.sessionName} autoFocus onSent={() => setReplying(false)} />
      )}
    </article>
  );
}, sameProps);

/** A session with no process. Starting it is a click the person makes; nothing here
 *  starts one by itself. */
export const AsleepLine = memo(function AsleepLine({ row }: { row: AsleepRow }) {
  return (
    <li className="tw:flex tw:items-center tw:gap-3 tw:px-2 tw:py-1">
      <Who
        projectId={row.projectId}
        projectName={row.projectName}
        projectColor={row.projectColor}
        agent={row.agent}
        sessionName={row.sessionName}
        status={undefined}
        loaded={false}
      />
      <span className="tw:ml-auto tw:shrink-0 tw:text-label tw:text-dim">{row.why === "stopped" ? "stopped" : "not started this run"}</span>
      <span className={actionRow}>
        <Button variant="ghost" size="sm" aria-label={`Start ${row.sessionName}`} onClick={() => void startSession(row.sessionId)}>
          Start
        </Button>
        <Button variant="ghost" size="sm" aria-label={`Open ${row.sessionName}`} onClick={() => openSession(row.projectId, row.sessionId)}>
          Open
        </Button>
      </span>
    </li>
  );
});
