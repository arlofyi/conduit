import type { ReactNode } from "react";
import { cn } from '@agents/lib/cn';

type Tone = "neutral" | "accent" | "muted" | "good" | "warn" | "bad";

const TONES: Record<Tone, string> = {
  neutral: "tw:border-line tw:text-mid",
  muted: "tw:border-line/70 tw:text-dim",
  accent: "tw:border-accent/40 tw:bg-accent/10 tw:text-accent",
  good: "tw:border-good/40 tw:text-good",
  warn: "tw:border-warn/40 tw:text-warn",
  bad: "tw:border-bad/40 tw:text-bad",
};

/** A small status label: a phase, a state, where a value came from. */
export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={cn("tw:inline-flex tw:h-[17px] tw:shrink-0 tw:items-center tw:whitespace-nowrap tw:rounded-full tw:border tw:px-[7px] tw:text-badge tw:leading-none",
        TONES[tone],
      )}
    >
      {children}
    </span>
  );
}
