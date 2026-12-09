import type { MemoryClaim, Project } from "@rooms/shared";
import { conduitWords } from "@agents/lib/conduitWords";
import { useMemo, useState } from "react";
import { useRetractClaim } from '@agents/api/mutations';
import { useAgentMemory } from '@agents/api/queries';
import { ChevronRightIcon } from '@agents/components/Icons';
import { Button, Notice } from '@agents/components/ui';
import { ago } from "@agents/features/docs/docWords";
import { cn } from '@agents/lib/cn';
import { formatFull } from '@agents/lib/time';
import { TabSkeleton } from "./BriefTab";

/**
 * A hired agent's memory: every fact it has taken from what it was told,
 * what leads answered it and what it reported, most recently learned first.
 * Each one opens to the words it came from. A fact that is wrong is marked
 * wrong, not deleted: the agent stops holding it, and can still say it once did.
 */
export function MemoryTab({ agent }: { agent: Project }) {
  const { data, error, isLoading, mutate } = useAgentMemory(agent.id);
  const [filter, setFilter] = useState("");

  const shown = useMemo(() => {
    const words = filter.trim().toLowerCase();
    const claims = data?.claims ?? [];
    return words ? claims.filter((claim) => claim.text.toLowerCase().includes(words)) : claims;
  }, [data, filter]);

  if (isLoading) return <TabSkeleton />;

  if (error || !data) {
    return (
      <Notice tone="error" actions={<Button onClick={() => void mutate()}>Try again</Button>}>
        The memory could not be loaded.
      </Notice>
    );
  }

  return (
    <div className="tw:flex tw:flex-col tw:gap-3">
      {data.unavailable === "no_embedder" && (
        <Notice tone="warn">
          Memory is off right now. It needs the embedding model, which runs in Ollama on this computer and is not
          answering. Until it does, nothing new is remembered and nothing can be searched. {agent.displayName} still
          has its notes.
        </Notice>
      )}

      {data.total === 0 ? (
        <p className="tw:text-ui tw:leading-relaxed tw:text-mid">
          Nothing yet. After each reply {agent.displayName} gives, what was said is read into small dated facts, each
          tied to the words it came from. It searches them when it needs to say what changed or what was decided.
        </p>
      ) : (
        <>
          <div className="tw:flex tw:items-center tw:gap-2">
            <input
              type="search"
              aria-label="Find in memory"
              placeholder="Find in memory"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              className="tw:h-[26px] tw:min-w-0 tw:flex-1 tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:px-2 tw:text-ui tw:text-bright tw:outline-none tw:transition-colors tw:duration-[120ms] tw:placeholder:text-dim tw:hover:border-accent-line tw:focus:border-accent"
            />
            <span className="tw:shrink-0 tw:text-label tw:tabular-nums tw:text-dim" title="Facts it holds true now">
              {filter.trim() ? `${shown.length} of ${data.total}` : data.total}
            </span>
          </div>

          {shown.length === 0 && <p className="tw:text-ui tw:text-mid">Nothing in memory says that.</p>}

          <ul className="tw:flex tw:flex-col">
            {shown.map((claim) => (
              <ClaimRow key={claim.id} agentId={agent.id} claim={claim} />
            ))}
          </ul>

          {data.total > data.claims.length && (
            <p className="tw:text-note tw:text-dim">
              The {data.claims.length} most recent are listed. {agent.displayName} can search all {data.total}.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function ClaimRow({ agentId, claim }: { agentId: string; claim: MemoryClaim }) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const retract = useRetractClaim(agentId, claim.id);

  return (
    <li className="tw:border-b tw:border-line/60 tw:last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="tw:group tw:flex tw:w-full tw:cursor-pointer tw:items-start tw:gap-1.5 tw:py-2 tw:text-left"
      >
        <ChevronRightIcon
          size={12}
          className={cn("tw:mt-[3px] tw:shrink-0 tw:text-dim tw:transition-transform tw:duration-150 tw:ease-settle tw:group-hover:text-bright", open && "tw:rotate-90")}
        />
        <span className="tw:min-w-0 tw:flex-1">
          <span className="tw:block tw:select-text tw:text-ui tw:leading-normal tw:text-bright">{claim.text}</span>
          <span className="tw:block tw:pt-0.5 tw:text-label tw:text-dim" title={formatFull(claim.recordedAt)}>
            Learned {ago(claim.recordedAt)}
            {claim.validFrom && `, true from ${claim.validFrom}`}
          </span>
        </span>
      </button>

      {open && (
        <div className="tw:flex tw:animate-fade-in tw:flex-col tw:gap-2 tw:pb-3 tw:pl-[18px]">
          {claim.sources.map((source) => (
            <blockquote key={source.id} className="tw:border-l-2 tw:border-line tw:pl-2.5">
              <p className="tw:select-text tw:text-note tw:leading-normal tw:text-mid">{source.excerpt}</p>
              <footer className="tw:pt-0.5 tw:text-label tw:text-dim">
                {ago(source.at)}, in {conduitWords(source.where)}
              </footer>
            </blockquote>
          ))}

          <div className="tw:flex tw:items-center tw:gap-2">
            {confirming ? (
              <>
                <Button variant="danger" loading={retract.isMutating} onClick={() => void retract.trigger().catch(() => undefined)}>
                  Mark wrong
                </Button>
                <Button variant="ghost" onClick={() => setConfirming(false)}>
                  Keep
                </Button>
                <span className="tw:text-label tw:text-dim">It stops holding this. The record that it once did stays.</span>
              </>
            ) : (
              <Button variant="ghost" onClick={() => setConfirming(true)}>
                This is wrong
              </Button>
            )}
          </div>

          {retract.error && (
            <p role="alert" className="tw:select-text tw:text-note tw:text-bad">
              {retract.error.message}
            </p>
          )}
        </div>
      )}
    </li>
  );
}
