import { Menu, MenuButton, MenuItem, MenuItems } from "@headlessui/react";
import type { ArtifactRef } from "@rooms/shared";
import { useState } from "react";
import { useArtifact, useArtifacts } from "@agents/api/queries";
import { ChevronRightIcon, RefreshIcon } from "@agents/components/Icons";
import { CheckIcon } from "@agents/components/RoomsIcons";
import { Button, IconButton, Notice, Skeleton } from "@agents/components/ui";
import { MENU_ITEM } from "@agents/features/shell/RowMenu";
import { useWorkspace } from "@agents/features/workspace/useWorkspace";
import { cn } from "@agents/lib/cn";
import { frameSrc } from "./pageFrame";
import { DockFrame } from "@agents/features/dock/DockFrame";
import { useDock } from "@agents/features/dock/useDock";

/**
 * A page an agent wrote, open beside the conversation it was written in, so
 * you can read the page and answer about it at once.
 */
export function PageDock({ artifact }: { artifact: ArtifactRef }) {
  const { show, close } = useDock();
  /** Changing the frame's key throws it away and draws the page again from the start. */
  const [drawn, setDrawn] = useState(0);

  return (
    <DockFrame
      label={`Page: ${artifact.title}`}
      thing="the page"
      heading={<PageSwitcher artifact={artifact} onSwitch={(page) => show({ kind: "page", artifact: page })} />}
      actions={
        <IconButton label="Draw the page again" onClick={() => setDrawn((times) => times + 1)}>
          <RefreshIcon size={12} />
        </IconButton>
      }
      onClose={close}
    >
      {/* Keyed by the page too, so switching pages starts the new one fresh. */}
      <ArtifactPage key={`${artifact.id}:${drawn}`} artifact={artifact} />
    </DockFrame>
  );
}

/**
 * The page's name, and through it the other pages written in the same
 * conversation. With only one page there is nothing to switch to, and it is
 * a plain title.
 */
function PageSwitcher({ artifact, onSwitch }: { artifact: ArtifactRef; onSwitch: (artifact: ArtifactRef) => void }) {
  const { contacts } = useWorkspace();
  const { data } = useArtifacts(artifact.conversationId);

  const pages = data?.artifacts ?? [];
  const authorOf = (page: ArtifactRef) => contacts.find(({ project }) => project.id === page.projectId)?.project.displayName ?? "an agent";
  const title = <h2 className="tw:min-w-0 tw:truncate tw:text-title tw:font-semibold tw:text-bright">{artifact.title}</h2>;

  if (pages.length < 2) {
    return (
      <div className="tw:flex tw:min-w-0 tw:items-baseline tw:gap-2">
        {title}
        <span className="tw:shrink-0 tw:text-label tw:text-dim">by {authorOf(artifact)}</span>
      </div>
    );
  }

  return (
    <Menu>
      <MenuButton className="tw:flex tw:min-w-0 tw:cursor-pointer tw:items-center tw:gap-1.5 tw:rounded-control tw:px-1.5 tw:py-0.5 tw:outline-none tw:transition-colors tw:duration-[120ms] tw:data-focus:bg-hover tw:data-hover:bg-hover">
        {title}
        <ChevronRightIcon size={11} className="tw:shrink-0 tw:rotate-90 tw:text-mid" />
      </MenuButton>

      <MenuItems
        anchor={{ to: "bottom start", gap: 6, padding: 8 }}
        transition
        className="tw:z-50 tw:max-h-80 tw:w-72 tw:origin-top-left tw:overflow-y-auto tw:rounded-card tw:border tw:border-line tw:bg-panel tw:p-1 tw:shadow-menu tw:outline-none tw:transition tw:duration-100 tw:ease-out tw:data-closed:scale-95 tw:data-closed:opacity-0"
      >
        {pages.map((page) => (
          <MenuItem key={page.id}>
            <button type="button" onClick={() => onSwitch(page)} className={cn(MENU_ITEM, "tw:items-center tw:gap-2")}>
              <span className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col">
                <span className="tw:truncate">{page.title}</span>
                <span className="tw:truncate tw:text-label tw:text-dim">by {authorOf(page)}</span>
              </span>
              {page.id === artifact.id && <CheckIcon size={11} className="tw:shrink-0 tw:text-accent" />}
            </button>
          </MenuItem>
        ))}
      </MenuItems>
    </Menu>
  );
}

/**
 * The page itself. It is someone else's code, so it is drawn sealed. The
 * frame is sandboxed without same-origin access, which gives it an origin of
 * its own: it cannot read the app, its storage, or the engine's token. It
 * may run scripts, and nothing else: no pop-ups, no forms, no navigating the
 * window.
 *
 * Rooms fills this frame from a string. Here it is loaded from the engine
 * (routes/artifactPages.ts), which sends the page with a policy of its own that
 * stops it using the network. Filled from a string, the frame would take on
 * Conduit's window policy, which allows no inline script, and no page would run.
 */
function ArtifactPage({ artifact }: { artifact: ArtifactRef }) {
  const { close } = useDock();
  const { data, error, isLoading, mutate } = useArtifact(artifact.id);
  const src = frameSrc(data?.pageUrl);

  if (isLoading) {
    return (
      <div className="tw:flex tw:flex-col tw:gap-3 tw:p-5" aria-hidden>
        <Skeleton className="tw:h-5 tw:w-2/5" />
        <Skeleton className="tw:h-3 tw:w-full" />
        <Skeleton className="tw:h-3 tw:w-11/12" />
        <Skeleton className="tw:h-40 tw:w-full" />
      </div>
    );
  }

  if (error || !src) {
    return (
      <div className="tw:p-4">
        <Notice
          tone="error"
          actions={
            <>
              <Button onClick={() => void mutate()}>Try again</Button>
              <Button onClick={close}>Close</Button>
            </>
          }
        >
          This page is no longer here.
        </Notice>
      </div>
    );
  }

  return (
    <iframe
      title={artifact.title}
      src={src}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="tw:min-h-0 tw:w-full tw:flex-1 tw:animate-fade-in tw:border-0 tw:bg-panel"
    />
  );
}
