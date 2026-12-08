import type { ReactNode } from "react";
import { cn } from '@agents/lib/cn';

type Tone = "info" | "warn" | "error";

const TONES: Record<Tone, string> = {
  info: "tw:border-line tw:text-mid",
  warn: "tw:border-warn/45 tw:bg-warn/8 tw:text-bright",
  error: "tw:border-bad/50 tw:bg-bad/9 tw:text-bright",
};

interface NoticeProps {
  tone?: Tone;
  /** Buttons or links shown at the right edge. */
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** An inline notice: an error, a warning, or a neutral note. */
export function Notice({ tone = "info", actions, className, children }: NoticeProps) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn("tw:flex tw:animate-rise-in tw:select-text tw:items-center tw:gap-3 tw:rounded-control tw:border tw:px-2.5 tw:py-[7px] tw:text-note tw:leading-normal",
        TONES[tone],
        className,
      )}
    >
      <div className="tw:min-w-0 tw:flex-1">{children}</div>
      {actions && <div className="tw:flex tw:shrink-0 tw:items-center tw:gap-2">{actions}</div>}
    </div>
  );
}
