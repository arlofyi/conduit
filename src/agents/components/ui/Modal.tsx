import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import type { CSSProperties, ReactNode, Ref } from "react";
import { cn } from '@agents/lib/cn';
import { CloseIcon } from "../Icons";
import { IconButton } from "./IconButton";

/**
 * What every dialog in the app is made of, so they all rest on the page the
 * same way: the scrim that dims and softens what is behind, and the surface
 * with its rounded corners, hairline edge and layered shadow. A dialog that
 * draws its own panel (the palettes, Settings) uses these two directly.
 *
 * Leaving is quicker than arriving: you asked for it to go.
 */
export const DIALOG_SCRIM =
  "tw:fixed tw:inset-0 tw:bg-scrim tw:backdrop-blur-[2px] tw:transition-opacity tw:duration-200 tw:ease-out tw:data-closed:opacity-0 tw:data-leave:duration-100";

export const DIALOG_SURFACE =
  "agents-root tw:rounded-modal tw:border tw:border-line-strong/60 tw:bg-panel tw:shadow-modal " +
  "tw:transition tw:duration-200 tw:ease-settle tw:data-closed:scale-[0.97] tw:data-closed:opacity-0 tw:data-leave:duration-100 tw:data-leave:ease-in";

/** How wide a dialog may grow. `task` is the working size: a page with a column beside it. */
const WIDTHS = {
  narrow: "tw:max-w-[440px]",
  wide: "tw:max-w-[600px]",
  task: "tw:max-w-[940px]",
} as const;

export type ModalSize = keyof typeof WIDTHS;

interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  size?: ModalSize;
  /** Names the dialog for screen readers when it has no visible title of its own. */
  label?: string;
  className?: string;
  /** For a dialog that grows from where it was opened: the point it scales from. */
  style?: CSSProperties;
  panelRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}

/**
 * A centred dialog with nothing in it: the scrim, the surface, and the
 * behaviour (Escape and a click outside close it, focus stays inside and goes
 * back where it was). Modal puts a title on it. A dialog with a layout of its
 * own, such as a task, fills it directly.
 */
export function ModalShell({ open, onClose, size = "narrow", label, className, style, panelRef, children }: ModalShellProps) {
  return (
    <Dialog open={open} onClose={onClose} aria-label={label} className="tw:relative tw:z-50">
      <DialogBackdrop transition className={DIALOG_SCRIM} />

      <div className="tw:fixed tw:inset-0 tw:flex tw:items-center tw:justify-center tw:p-6">
        <DialogPanel
          ref={panelRef}
          transition
          style={style}
          className={cn("tw:flex tw:max-h-[min(86vh,calc(100vh-48px))] tw:w-full tw:flex-col", DIALOG_SURFACE, WIDTHS[size], className)}
        >
          {children}
        </DialogPanel>
      </div>
    </Dialog>
  );
}

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** A roomier dialog, for forms with long text. */
  wide?: boolean;
  children: ReactNode;
}

/**
 * A centred dialog for one focused task: a title, then whatever it is for.
 * The smaller sibling of PaneModal, with the same surface and the same way
 * out at the top right.
 */
export function Modal({ open, onClose, title, wide = false, children }: ModalProps) {
  return (
    <ModalShell open={open} onClose={onClose} size={wide ? "wide" : "narrow"}>
      <header className="tw:flex tw:items-start tw:gap-3 tw:pb-2 tw:pl-[22px] tw:pr-3 tw:pt-[18px]">
        <DialogTitle className="tw:min-w-0 tw:flex-1 tw:pt-1 tw:text-heading tw:font-semibold tw:text-bright">{title}</DialogTitle>
        <IconButton label="Close" onClick={onClose}>
          <CloseIcon size={13} />
        </IconButton>
      </header>
      {children}
    </ModalShell>
  );
}
