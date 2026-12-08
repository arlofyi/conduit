import type { CSSProperties } from "react";
import { cn } from '@agents/lib/cn';

interface AvatarProps {
  /** The first letter is shown. */
  name: string;
  /** The project's color from Conduit. Omit for the neutral avatar used for you. */
  color?: string;
  size?: number;
  className?: string;
}

/**
 * A letter on a tint of the project's color (R-UI-20). Conduit has no project
 * icons, only colors, so the tint is what makes a lead recognisable at a glance.
 */
export function Avatar({ name, color, size = 28, className }: AvatarProps) {
  const style: CSSProperties = {
    width: size,
    height: size,
    fontSize: Math.round(size * 0.43),
    ...(color && {
      color,
      background: `color-mix(in srgb, ${color} 18%, transparent)`,
      borderColor: `color-mix(in srgb, ${color} 34%, transparent)`,
    }),
  };

  return (
    <span
      aria-hidden
      style={style}
      // Grid, where Rooms has flex. Conduit's WebKit does not centre the letter in a flex
      // box this small: measured in the running window on 2026-12-08, a 15px avatar drew
      // its letter at (1.9, 7.5), bottom-left, with every flex property applied; the same
      // box as a grid drew it at (5.4, 3.5). Chrome centres both.
      className={cn("tw:inline-grid tw:shrink-0 tw:place-items-center tw:rounded-[28%] tw:border tw:font-semibold tw:uppercase tw:leading-none",
        !color && "tw:border-line tw:bg-selection tw:text-mid",
        className,
      )}
    >
      {name.trim().charAt(0) || "?"}
    </span>
  );
}
