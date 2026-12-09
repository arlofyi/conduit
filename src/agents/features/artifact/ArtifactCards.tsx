import type { Message } from "@rooms/shared";
import { useArtifacts } from "@agents/api/queries";
import { ChevronRightIcon, FileIcon } from "@agents/components/Icons";
import { cn } from "@agents/lib/cn";
import { useDock } from "@agents/features/dock/useDock";

interface ArtifactCardsProps {
  message: Message;
}

/**
 * The pages a reply came with, each as a card under it. Clicking one opens
 * the page beside the conversation (PageDock.tsx), and clicking the one
 * that is open closes it.
 *
 * It reads the conversation's list of artifacts, which every reply in the
 * conversation shares as one cached request, and picks out its own.
 */
export function ArtifactCards({ message }: ArtifactCardsProps) {
  const { data } = useArtifacts(message.conversationId);
  const dock = useDock();

  const own = data?.artifacts.filter((artifact) => artifact.messageId === message.id) ?? [];
  if (own.length === 0) return null;

  return (
    <ul className="tw:mt-2 tw:flex tw:flex-wrap tw:gap-2">
      {own.map((artifact) => {
        const isOpen = dock.docked?.kind === "page" && dock.docked.artifact.id === artifact.id;

        return (
          <li key={artifact.id} className="tw:animate-pop-in">
            <button
              type="button"
              aria-pressed={isOpen}
              onClick={() => (isOpen ? dock.close() : dock.show({ kind: "page", artifact }))}
              className={cn(
                "tw:group/card tw:flex tw:max-w-80 tw:cursor-pointer tw:items-center tw:gap-2.5 tw:rounded-card tw:border tw:py-2 tw:pl-2 tw:pr-3 tw:text-left tw:transition-[border-color,background-color,translate,box-shadow] tw:duration-200 tw:ease-settle tw:hover:-translate-y-0.5 tw:hover:border-accent-line tw:hover:bg-accent-wash tw:hover:shadow-menu tw:active:translate-y-0",
                isOpen ? "tw:border-accent-line tw:bg-accent-wash" : "tw:border-line tw:bg-sidebar/70",
              )}
            >
              <span className="tw:flex tw:size-8 tw:shrink-0 tw:items-center tw:justify-center tw:rounded-control tw:bg-accent-soft tw:text-accent">
                <FileIcon size={15} />
              </span>
              <span className="tw:min-w-0 tw:flex-1">
                <span className="tw:block tw:truncate tw:text-ui tw:font-medium tw:text-bright">{artifact.title}</span>
                <span className="tw:block tw:text-label tw:text-mid">{isOpen ? "Page, open beside this" : "Page"}</span>
              </span>
              <ChevronRightIcon
                size={13}
                className="tw:shrink-0 tw:text-dim tw:transition-[translate,color] tw:duration-200 tw:ease-settle tw:group-hover/card:translate-x-0.5 tw:group-hover/card:text-accent"
              />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
