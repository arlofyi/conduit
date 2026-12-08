import { Button } from "@headlessui/react";
import type { MouseEvent, ReactNode } from "react";
import { ChevronRightIcon } from '@agents/components/Icons';
import { cn } from '@agents/lib/cn';

interface SidebarRowProps {
  label: string;
  /** Shown before the label. */
  leading?: ReactNode;
  /** Shown at the right edge: a status, an activity indicator. */
  trailing?: ReactNode;
  selected?: boolean;
  /** Dims the label, for something that is there but not running. */
  muted?: boolean;
  /** Something in it is waiting to be read: the label is heavier and a dot follows it. */
  unread?: boolean;
  /** An action row such as "Add room": drawn in the accent color. */
  action?: boolean;
  onSelect: () => void;
  /** A menu button at the far right, shown when the row is pointed at (RowMenu.tsx). */
  actions?: ReactNode;
  /** A right click anywhere on the row. */
  onContextMenu?: (event: MouseEvent) => void;
}

/** One row in the sidebar (Conduit's .session-row): 12px text, 5px radius, one line. */
export function SidebarRow({
  label,
  leading,
  trailing,
  selected = false,
  muted = false,
  unread = false,
  action = false,
  onSelect,
  actions,
  onContextMenu,
}: SidebarRowProps) {
  const tone = action ? "tw:text-accent" : muted ? "tw:text-dim" : "tw:text-bright";

  const row = (
    <Button
      onClick={onSelect}
      aria-current={selected ? "page" : undefined}
      className={cn("tw:flex tw:min-w-0 tw:flex-1 tw:cursor-pointer tw:items-center tw:gap-[7px] tw:px-[7px] tw:py-1 tw:text-left tw:text-ui",
        tone,
        // With a menu beside it, the wrapper below is what is highlighted and pressed.
        !actions && "tw:w-full tw:rounded-row tw:transition-[color,background-color,scale] tw:duration-[120ms] tw:active:scale-[0.985]",
        !actions && (selected ? "tw:bg-selection" : "tw:data-hover:bg-hover"),
      )}
    >
      {leading}
      <span className={cn("tw:min-w-0 tw:flex-1 tw:truncate", unread && "tw:font-semibold")}>{label}</span>
      {unread && <span role="img" aria-label="Unread" className="tw:size-[6px] tw:shrink-0 tw:animate-pop-in tw:rounded-full tw:bg-accent" />}
      {trailing}
    </Button>
  );

  if (!actions) return row;

  // A button cannot hold a button, so the row and its menu sit side by side in one highlighted strip.
  return (
    <div
      onContextMenu={onContextMenu}
      className={cn("tw:group/row tw:flex tw:items-center tw:rounded-row tw:transition-colors tw:duration-[120ms]", selected ? "tw:bg-selection" : "tw:hover:bg-hover")}
    >
      {row}
      {actions}
    </div>
  );
}

interface SidebarFoldProps {
  /** What is folded away: "Quiet", "6 quiet repos". */
  label: string;
  /** How many rows are inside, when the label does not already say. */
  count?: number;
  open: boolean;
  onToggle: () => void;
}

/** A dim row that opens and closes a group of rows you rarely need. */
export function SidebarFold({ label, count, open, onToggle }: SidebarFoldProps) {
  return (
    <Button
      onClick={onToggle}
      aria-expanded={open}
      className="tw:flex tw:w-full tw:cursor-pointer tw:items-center tw:gap-[7px] tw:rounded-row tw:px-[7px] tw:py-1 tw:text-left tw:text-ui tw:text-mid tw:transition-[color,background-color,scale] tw:duration-[120ms] tw:active:scale-[0.985] tw:data-hover:bg-hover tw:data-hover:text-bright"
    >
      <span className="tw:min-w-0 tw:flex-1 tw:truncate">{label}</span>
      {count !== undefined && <span className="tw:text-label tw:tabular-nums tw:text-dim">{count}</span>}
      <ChevronRightIcon size={12} className={cn("tw:text-dim tw:transition-transform tw:duration-150 tw:ease-settle", open && "tw:rotate-90")} />
    </Button>
  );
}

/** The small heading above a group of rows (Conduit's .section-label), with room for one control at its right. */
export function SidebarSectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="tw:flex tw:items-center tw:px-[7px] tw:pb-0.5 tw:pt-2">
      <h2 className="tw:flex-1 tw:text-label tw:font-normal tw:text-dim">{children}</h2>
      {action}
    </div>
  );
}
