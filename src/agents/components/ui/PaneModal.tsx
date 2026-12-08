import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import type { KeyboardEvent, ReactNode } from "react";
import { cn } from '@agents/lib/cn';
import { CloseIcon } from "../Icons";
import { IconButton } from "./IconButton";
import { DIALOG_SCRIM, DIALOG_SURFACE } from "./Modal";

/**
 * The one large dialog of the app, laid out the way Settings is: a list of
 * sections down the left when there are several, and one page on the right
 * under a title. Settings, an agent's documents and a page an agent wrote
 * all open in it. Nothing slides in from an edge.
 *
 * With `nav` it has the list. Without, it is the page alone under its title.
 */

export interface PaneNavItem<Id extends string> {
  id: Id;
  label: string;
  /** The heading it is listed under. Items with none come first, under no heading. */
  group?: string | null;
}

interface PaneNav<Id extends string> {
  /** Names the list for screen readers: "Settings sections". */
  label: string;
  items: readonly PaneNavItem<Id>[];
  /** Null when no one section is on show, as while searching. */
  current: Id | null;
  onPick: (id: Id) => void;
  /** Shown above the list: a search box. */
  top?: ReactNode;
}

/** `pane` is Settings' size. `page` is as large as the window allows, for something to read or look at. */
const SIZES = {
  pane: "tw:h-[min(84vh,640px)] tw:max-w-[860px]",
  page: "tw:h-[min(90vh,960px)] tw:max-w-[1120px]",
} as const;

interface PaneModalProps<Id extends string> {
  open: boolean;
  onClose: () => void;
  title: string;
  /** A quieter line beside the title: a handle, an author. */
  subtitle?: string;
  /** Shown after the title: a "Saved" mark, a button. */
  headerExtra?: ReactNode;
  nav?: PaneNav<Id>;
  size?: keyof typeof SIZES;
  /** What the close button is called: "Close settings". */
  closeLabel?: string;
  onKeyDown?: (event: KeyboardEvent) => void;
  /** Everything under the title. Wrap a page in PaneBody for the usual padding and scrolling. */
  children: ReactNode;
}

export function PaneModal<Id extends string>({
  open,
  onClose,
  title,
  subtitle,
  headerExtra,
  nav,
  size = "pane",
  closeLabel = "Close",
  onKeyDown,
  children,
}: PaneModalProps<Id>) {
  return (
    <Dialog open={open} onClose={onClose} className="tw:relative tw:z-50">
      <DialogBackdrop transition className={DIALOG_SCRIM} />

      <div className="tw:fixed tw:inset-0 tw:flex tw:items-center tw:justify-center tw:p-6">
        <DialogPanel transition onKeyDown={onKeyDown} className={cn("tw:flex tw:w-full tw:overflow-hidden", SIZES[size], DIALOG_SURFACE)}>
          {nav && (
            <aside className="tw:flex tw:w-[196px] tw:shrink-0 tw:flex-col tw:border-r tw:border-line tw:bg-sidebar">
              {nav.top}
              <PaneNavList nav={nav} />
            </aside>
          )}

          <div className="tw:flex tw:min-w-0 tw:flex-1 tw:flex-col">
            <header className="tw:flex tw:h-12 tw:shrink-0 tw:items-center tw:gap-3 tw:border-b tw:border-line/70 tw:pl-6 tw:pr-3">
              <DialogTitle className="tw:truncate tw:text-heading tw:font-semibold tw:text-bright">{title}</DialogTitle>
              {subtitle && <span className="tw:truncate tw:text-label tw:text-dim">{subtitle}</span>}
              {headerExtra}
              <IconButton label={closeLabel} onClick={onClose} className="tw:ml-auto">
                <CloseIcon size={13} />
              </IconButton>
            </header>

            {children}
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}

interface PaneBodyProps {
  /** Changes when the page changes, so each page starts at its top and fades in. */
  pageKey?: string;
  children: ReactNode;
}

/** One page of a pane: padded, and scrolling on its own under the title. */
export function PaneBody({ pageKey, children }: PaneBodyProps) {
  return (
    <div key={pageKey} className="tw:min-h-0 tw:flex-1 tw:animate-fade-in tw:overflow-y-auto tw:px-6 tw:pb-6 tw:pt-3">
      {children}
    </div>
  );
}

/** The sections, under their headings. Up and Down move through them, and the page follows. */
function PaneNavList<Id extends string>({ nav }: { nav: PaneNav<Id> }) {
  const { items, current, onPick } = nav;

  function step(event: KeyboardEvent<HTMLElement>) {
    const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (by === 0) return;
    event.preventDefault();

    const at = items.findIndex((item) => item.id === current);
    const next = items[Math.min(items.length - 1, Math.max(0, at + by))]!;

    onPick(next.id);
    event.currentTarget.querySelector<HTMLElement>(`[data-section="${next.id}"]`)?.focus();
  }

  return (
    <nav aria-label={nav.label} onKeyDown={step} className={cn("tw:min-h-0 tw:flex-1 tw:overflow-y-auto tw:px-1.5 tw:pb-2", !nav.top && "tw:pt-1.5")}>
      {grouped(items).map((group) => (
        <div key={group.title ?? "top"} className="tw:pt-1.5">
          {group.title && <p className="tw:px-2 tw:pb-1 tw:pt-1.5 tw:text-micro tw:font-medium tw:uppercase tw:tracking-[0.06em] tw:text-dim">{group.title}</p>}
          {group.items.map((item) => {
            const on = item.id === current;
            return (
              <button
                key={item.id}
                type="button"
                data-section={item.id}
                aria-current={on ? "page" : undefined}
                // One stop for Tab. The arrows move within.
                tabIndex={on || (current === null && item.id === items[0]?.id) ? 0 : -1}
                onClick={() => onPick(item.id)}
                className={cn("tw:flex tw:h-[26px] tw:w-full tw:cursor-pointer tw:items-center tw:rounded-row tw:px-2 tw:text-left tw:text-ui tw:transition-colors tw:duration-100",
                  on ? "tw:bg-selection tw:text-bright" : "tw:text-mid tw:hover:bg-hover tw:hover:text-bright",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/** Items under their headings, in the order given. Neighbours with the same heading share it. */
function grouped<Id extends string>(items: readonly PaneNavItem<Id>[]) {
  const groups: Array<{ title: string | null; items: PaneNavItem<Id>[] }> = [];

  for (const item of items) {
    const title = item.group ?? null;
    const last = groups.at(-1);
    if (last && last.title === title) last.items.push(item);
    else groups.push({ title, items: [item] });
  }
  return groups;
}
