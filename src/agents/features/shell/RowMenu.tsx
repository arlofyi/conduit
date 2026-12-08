import { Menu, MenuButton, MenuItem, MenuItems } from "@headlessui/react";
import { Fragment, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { MoreIcon } from '@agents/components/RoomsIcons';
import { POPOVER_SURFACE } from '@agents/components/ui/Picker';
import { cn } from '@agents/lib/cn';

/**
 * The menu of a row: what you can do to the thing the row stands for.
 *
 * It opens two ways and is one menu either way. A right click opens it at
 * the pointer, where a context menu belongs. The dots that show when the row
 * is pointed at open it beside themselves. In the sidebar both fan out over
 * the page, so the menu never covers the rows it sits among.
 *
 * How: the menu hangs from an anchor that is not seen, a button of no size
 * that is moved to where the menu should open and then pressed. So the
 * keyboard, the focus and the closing are HeadlessUI's, however it was opened.
 */

/** Where the menu opens: a point on screen, and which way it grows from there. */
interface OpenedAt {
  x: number;
  y: number;
  /** `beside` grows right and down from the point. `under` hangs below it, its right edge on the point. */
  grows: "beside" | "under";
}

export interface RowMenuControl {
  /** For the row: a right click anywhere on it. */
  onContextMenu: (event: MouseEvent) => void;
  /** For the menu itself. Not for the row. */
  anchor: {
    ref: React.RefObject<HTMLButtonElement | null>;
    at: OpenedAt;
    openFromDots: (dots: HTMLElement, grows: OpenedAt["grows"]) => void;
    closed: () => void;
  };
}

/** One per row. The row takes `onContextMenu`, and the row's menu takes the whole thing. */
export function useRowMenu(): RowMenuControl {
  const ref = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<OpenedAt>({ x: 0, y: 0, grows: "beside" });
  /** The dots, when the menu was opened from them, to hand the keyboard back to. */
  const cameFrom = useRef<HTMLElement | null>(null);

  function openAt(next: OpenedAt, from: HTMLElement | null) {
    cameFrom.current = from;
    // The anchor has to be in its new place before it is pressed, or the menu opens where it last was.
    flushSync(() => setAt(next));
    ref.current?.click();
  }

  return {
    onContextMenu(event) {
      event.preventDefault();
      // Opened with the pointer, nothing had the keyboard that should get it back.
      openAt({ x: event.clientX, y: event.clientY, grows: "beside" }, null);
    },
    anchor: {
      ref,
      at,
      openFromDots(dots, grows) {
        const box = dots.getBoundingClientRect();
        // Beside: from the dots' top right corner, a little clear of them. Under: from their bottom right.
        openAt(grows === "beside" ? { x: box.right + 6, y: box.top, grows } : { x: box.right, y: box.bottom + 4, grows }, dots);
      },
      closed() {
        // Without scrolling: handing the keyboard back must not move the sidebar under the pointer.
        cameFrom.current?.focus({ preventScroll: true });
        cameFrom.current = null;
      },
    },
  };
}

/** How a menu item looks, in every row's menu. */
export const MENU_ITEM = "tw:flex tw:w-full tw:cursor-pointer tw:rounded-row tw:px-2 tw:py-[5px] tw:text-left tw:text-ui tw:text-bright tw:data-focus:bg-hover";

interface RowMenuShellProps {
  menu: RowMenuControl;
  /** Names whose menu it is, for screen readers: "Actions for Strategist". */
  label: string;
  /** In a sidebar row the dots are small and out of sight until the row is pointed at. */
  inRow?: boolean;
  /** A Tailwind width for the menu. */
  width?: string;
  /** The menu's items. */
  children: ReactNode;
}

/** A row's menu with whatever items it is given. RowMenu below is this with a plain list. */
export function RowMenuShell({ menu, label, inRow = false, width = "tw:w-48", children }: RowMenuShellProps) {
  const { ref, at, openFromDots, closed } = menu.anchor;

  return (
    <Menu>
      {({ open }) => (
        <>
          <WhenClosed open={open} then={closed} />

          {/* The anchor. Never seen and never reached by Tab. It only says where the menu opens. */}
          <MenuButton ref={ref} tabIndex={-1} aria-hidden className="tw:pointer-events-none tw:fixed tw:size-0 tw:opacity-0" style={{ left: at.x, top: at.y }} />

          <button
            type="button"
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={open}
            title="Actions"
            // In a sidebar row it fans out over the page. In a page's header, at the right edge, it hangs under the dots.
            onClick={(event) => openFromDots(event.currentTarget, inRow ? "beside" : "under")}
            className={cn("tw:inline-flex tw:shrink-0 tw:cursor-pointer tw:items-center tw:justify-center tw:text-mid tw:transition-[color,background-color,opacity] tw:duration-100 tw:hover:bg-selection tw:hover:text-bright",
              open && "tw:bg-selection tw:text-bright",
              inRow ? "tw:mr-0.5 tw:size-5 tw:rounded-row tw:focus-visible:opacity-100 tw:group-hover/row:opacity-100" : "tw:size-[26px] tw:rounded-control",
              inRow && !open && "tw:opacity-0",
            )}
          >
            <MoreIcon size={inRow ? 12 : 14} />
          </button>

          <MenuItems
            anchor={{ to: at.grows === "beside" ? "bottom start" : "bottom end", gap: 2, padding: 8 }}
            transition
            // Not modal: the rest of the page stays live, so a right click on another row opens that row's menu at once.
            modal={false}
            className={cn(POPOVER_SURFACE, width, "tw:p-1", at.grows === "beside" ? "tw:origin-top-left" : "tw:origin-top-right")}
          >
            {children}
          </MenuItems>
        </>
      )}
    </Menu>
  );
}

/** Runs `then` each time the menu goes from open to closed. */
function WhenClosed({ open, then }: { open: boolean; then: () => void }) {
  const wasOpen = useRef(false);

  useEffect(() => {
    if (wasOpen.current && !open) then();
    wasOpen.current = open;
  }, [open, then]);

  return null;
}

export interface RowMenuItem {
  label: string;
  /** A line under the label, for an action whose name alone does not say what it does. */
  hint?: string;
  run: () => void;
  /** Drawn in red, for what cannot be taken back. */
  danger?: boolean;
  /** Puts a line above it, to set it apart from what comes before. */
  separated?: boolean;
}

export const MenuSeparator = () => <div role="separator" className="tw:mx-1 tw:my-1 tw:border-t tw:border-line" />;

interface RowMenuProps extends Omit<RowMenuShellProps, "children"> {
  items: RowMenuItem[];
  /** Something that is not a plain item, shown above the items: a choice of color. */
  top?: ReactNode;
}

/** A row's menu as a plain list of things to do. */
export function RowMenu({ items, top, ...shell }: RowMenuProps) {
  return (
    <RowMenuShell {...shell}>
      {top}
      {items.map((item) => (
        <Fragment key={item.label}>
          {item.separated && <MenuSeparator />}
          <MenuItem>
            <button type="button" onClick={item.run} className={cn(MENU_ITEM, "tw:flex-col", item.danger && "tw:text-bad")}>
              {item.label}
              {item.hint && <span className="tw:text-label tw:text-dim">{item.hint}</span>}
            </button>
          </MenuItem>
        </Fragment>
      ))}
    </RowMenuShell>
  );
}
