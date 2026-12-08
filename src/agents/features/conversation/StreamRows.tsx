import type { Message, Project, RepoProgress } from "@rooms/shared";
import { useJoinProgress } from '@agents/api/liveJoining';
import { CheckIcon } from '@agents/components/RoomsIcons';
import { Avatar, Skeleton, Spinner } from '@agents/components/ui';
import { cn } from '@agents/lib/cn';
import { formatDay } from '@agents/lib/time';

/** The small rows of a message stream that are not messages from a person or a lead. */

/** A line across the stream where the day changes (Conduit's .hq-divider). */
export function DayDivider({ at }: { at: string }) {
  return (
    <div role="separator" className="tw:flex tw:items-center tw:gap-3 tw:text-label tw:text-mid">
      <span className="tw:h-px tw:flex-1 tw:bg-line" />
      {formatDay(at)}
      <span className="tw:h-px tw:flex-1 tw:bg-line" />
    </div>
  );
}

/** An event in the conversation, centred and muted (Conduit's .hq-note). */
export function SystemRow({ message }: { message: Message }) {
  return (
    <div className="tw:flex tw:animate-rise-in tw:justify-center">
      <span className="tw:inline-flex tw:max-w-full tw:items-center tw:rounded-full tw:border tw:border-line/60 tw:bg-selection/40 tw:px-3 tw:py-[3px] tw:text-note tw:text-mid">
        {message.body}
      </span>
    </div>
  );
}

/**
 * Stands in for a lead's reply while it reads its project for the first time
 * (R-LEAD-11), and says what it is reading. A product's lead reads several
 * repos side by side, so each of them gets a tile of its own.
 */
export function JoiningRow({ project, conversationId }: { project: Project; conversationId: string }) {
  const progress = useJoinProgress(conversationId, project.id);
  const repos = progress?.repos ?? [];
  const read = repos.filter((repo) => repo.state === "done").length;

  const doing = progress?.doing ?? (repos.length > 0 ? `reading its repos, ${read} of ${repos.length}` : "joining");

  return (
    <div className="tw:flex tw:animate-rise-in tw:gap-3" role="status">
      <Avatar name={project.displayName} color={project.color} className="tw:mt-0.5" />

      <div className="tw:min-w-0 tw:flex-1">
        <div className="tw:flex tw:items-center tw:gap-2">
          <span className="tw:shrink-0 tw:text-title tw:font-semibold tw:text-bright">{project.displayName}</span>
          <span className="tw:flex tw:min-w-0 tw:items-center tw:gap-1.5 tw:text-note tw:text-mid">
            <Spinner size={11} />
            <span className="tw:truncate">{doing}</span>
          </span>
        </div>

        {repos.length > 0 && (
          <ul className="tw:mt-2 tw:grid tw:grid-cols-[repeat(auto-fill,minmax(132px,1fr))] tw:gap-1.5">
            {repos.map((repo) => (
              <RepoTile key={repo.handle} repo={repo} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const REPO_STATE_WORD: Record<RepoProgress["state"], string> = {
  waiting: "waiting",
  reading: "reading",
  done: "brief written",
  failed: "could not be read",
};

function RepoTile({ repo }: { repo: RepoProgress }) {
  return (
    <li
      className={cn("tw:min-w-0 tw:animate-pop-in tw:rounded-control tw:border tw:px-2 tw:py-1 tw:text-label tw:transition-[border-color,opacity] tw:duration-300",
        repo.state === "reading" ? "tw:border-accent-line" : "tw:border-line",
        repo.state === "waiting" && "tw:opacity-55",
      )}
    >
      <span className="tw:flex tw:items-center tw:gap-1 tw:text-ui tw:text-bright">
        {repo.state === "done" && <CheckIcon size={10} className="tw:shrink-0 tw:animate-pop-in tw:text-good" />}
        <span className="tw:truncate">{repo.handle}</span>
      </span>
      <span className={cn("tw:block tw:truncate", repo.state === "failed" ? "tw:text-bad" : "tw:text-mid")}>
        {repo.doing ?? REPO_STATE_WORD[repo.state]}
      </span>
    </li>
  );
}

const SKELETON_WIDTHS = ["62%", "88%", "40%", "74%"];

/** Shown while a conversation's history loads. */
export function StreamSkeleton() {
  return (
    <div className="tw:flex tw:flex-col tw:gap-5" aria-hidden>
      {SKELETON_WIDTHS.map((width, index) => (
        <div key={width} className="tw:flex tw:gap-3">
          <Skeleton className="tw:size-7 tw:rounded-[28%]" />
          <div className="tw:flex tw:flex-1 tw:flex-col tw:gap-2 tw:pt-1">
            <Skeleton className="tw:h-2.5 tw:w-24" />
            <Skeleton className="tw:h-2.5" style={{ width }} />
            {index % 2 === 0 && <Skeleton className="tw:h-2.5 tw:w-1/3" />}
          </div>
        </div>
      ))}
    </div>
  );
}
