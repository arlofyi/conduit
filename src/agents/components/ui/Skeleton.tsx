import type { CSSProperties } from "react";
import { cn } from '@agents/lib/cn';

/** A placeholder bar shown where content is about to load. */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <span
      aria-hidden
      style={style}
      className={cn("tw:block tw:animate-pulse-soft tw:rounded-row tw:bg-selection", className)}
    />
  );
}
