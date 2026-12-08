import type { ReactNode } from "react";
import { cn } from '@agents/lib/cn';
import { UndoIcon } from "../RoomsIcons";

interface SettingRowProps {
  /** Lets something else in the app point at this row and scroll to it. */
  id?: string;
  title: ReactNode;
  /** What the setting does, in a sentence or two. Always on show: a setting nobody understands is not a choice. */
  detail?: ReactNode;
  /** A fact about right now, under the detail: "Needs tmux, which is not installed." */
  status?: ReactNode;
  /** A compact control at the right of the title: a switch, a select, a stepper. */
  control?: ReactNode;
  /** True when the value is not the one Rooms ships with. Draws the mark that puts it back. */
  changed?: boolean;
  onReset?: () => void;
  /** What putting it back means, for the mark's tooltip: "Back to Rooms". */
  resetLabel?: string;
  /** Dims the row, for a setting that another one has switched off. */
  muted?: boolean;
  /** A control too wide for the right edge, or a preview. Drawn under the text. */
  children?: ReactNode;
}

/**
 * One setting: what it is called, what it does, and the control that
 * changes it (Conduit's .setting-row). Rows stack with a hairline between
 * them and no boxes, so a page reads as a list and not as a wall of cards.
 */
export function SettingRow({
  id,
  title,
  detail,
  status,
  control,
  changed = false,
  onReset,
  resetLabel = "Back to the default",
  muted = false,
  children,
}: SettingRowProps) {
  return (
    <div
      id={id}
      data-setting
      className="tw:group/row tw:relative tw:scroll-mt-3 tw:border-line/70 tw:py-3 tw:not-first:border-t tw:data-flash:animate-setting-flash"
    >
      <div className={cn("tw:flex tw:items-start tw:gap-4 tw:transition-opacity tw:duration-150", muted && "tw:opacity-50")}>
        <div className="tw:min-w-0 tw:flex-1">
          <div className="tw:flex tw:items-center tw:gap-1.5">
            <h3 className="tw:text-name tw:font-medium tw:text-bright">{title}</h3>
            {changed && onReset && (
              <button
                type="button"
                onClick={onReset}
                aria-label={resetLabel}
                title={resetLabel}
                className="tw:group/reset tw:inline-flex tw:h-4 tw:animate-pop-in tw:cursor-pointer tw:items-center tw:gap-1 tw:rounded-full tw:pl-[5px] tw:pr-1 tw:text-micro tw:text-accent tw:transition-colors tw:duration-[120ms] tw:hover:bg-accent-soft"
              >
                {/* A dot at rest, so a changed setting can be spotted down a long page. It opens into the way back on hover. */}
                <span className="tw:size-[5px] tw:rounded-full tw:bg-accent tw:group-hover/reset:hidden tw:group-focus-visible/reset:hidden" />
                <UndoIcon size={10} className="tw:hidden tw:group-hover/reset:block tw:group-focus-visible/reset:block" />
                <span className="tw:hidden tw:pr-0.5 tw:group-hover/reset:inline tw:group-focus-visible/reset:inline">Reset</span>
              </button>
            )}
          </div>
          {detail && <p className="tw:mt-0.5 tw:max-w-[62ch] tw:select-text tw:text-note tw:leading-relaxed tw:text-mid">{detail}</p>}
          {status && <p className="tw:mt-1 tw:max-w-[62ch] tw:select-text tw:text-note tw:leading-relaxed tw:text-warn">{status}</p>}
        </div>

        {control && <div className="tw:flex tw:shrink-0 tw:items-center tw:pt-px">{control}</div>}
      </div>

      {children && <div className={cn("tw:mt-2.5 tw:transition-opacity tw:duration-150", muted && "tw:opacity-50")}>{children}</div>}
    </div>
  );
}
