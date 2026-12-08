import type { MouseEvent, ReactNode } from "react";
import { ChevronRightIcon } from '@agents/components/Icons';
import { cn } from '@agents/lib/cn';

interface TreeRowProps {
  label: string;
  /** Shown before the label: a folder mark for something at the top level. */
  leading?: ReactNode;
  /** Draws the label heavier, for a row at the top level of the tree. */
  strong?: boolean;
  expanded: boolean;
  onToggle: () => void;
  selected: boolean;
  onSelect: () => void;
  /** Shown at the right edge: a status word, an activity indicator. */
  trailing?: ReactNode;
  /** A menu button at the far right, outside the name's button. */
  actions?: ReactNode;
  /** A right click anywhere on the row. */
  onContextMenu?: (event: MouseEvent) => void;
}

/**
 * A row that has rows nested under it. It is two buttons side by side: the
 * name selects the row, and the arrow opens and closes what is beneath
 * without selecting anything. Whether selecting also opens the row is up to
 * the caller.
 */
export function TreeRow({ label, leading, strong = false, expanded, onToggle, selected, onSelect, trailing, actions, onContextMenu }: TreeRowProps) {
  return (
    <div
      onContextMenu={onContextMenu}
      className={cn("tw:group/row tw:flex tw:items-center tw:rounded-row tw:transition-colors tw:duration-[120ms]",
        selected ? "tw:bg-selection" : "tw:hover:bg-hover",
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={expanded ? `Collapse ${label}` : `Expand ${label}`}
        onClick={onToggle}
        className="tw:flex tw:cursor-pointer tw:items-center tw:self-stretch tw:pl-[5px] tw:pr-1 tw:text-dim tw:transition-[color,scale] tw:duration-100 tw:hover:text-bright tw:active:scale-75"
      >
        <ChevronRightIcon
          size={12}
          className={cn("tw:transition-transform tw:duration-150 tw:ease-settle", expanded && "tw:rotate-90")}
        />
      </button>

      <button
        type="button"
        aria-current={selected ? "page" : undefined}
        onClick={onSelect}
        className="tw:flex tw:min-w-0 tw:flex-1 tw:cursor-pointer tw:items-center tw:gap-1.5 tw:py-1 tw:pr-[7px] tw:text-left"
      >
        {leading}
        <span
          className={cn("tw:min-w-0 tw:flex-1 tw:truncate tw:text-bright",
            strong ? "tw:text-name tw:font-semibold tw:tracking-[0.15px]" : "tw:text-ui",
          )}
        >
          {label}
        </span>
        {trailing}
      </button>
      {actions}
    </div>
  );
}

/** The rows nested under a TreeRow, on Conduit's indent guide. */
export function TreeChildren({ children }: { children: ReactNode }) {
  return <ul className="tw:ml-[11px] tw:animate-rise-in tw:border-l tw:border-line tw:pl-1">{children}</ul>;
}
