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
      className={cn("tw:inline-flex tw:shrink-0 tw:items-center tw:justify-center tw:rounded-[28%] tw:border tw:font-semibold tw:uppercase tw:leading-none",
        !color && "tw:border-line tw:bg-selection tw:text-mid",
        className,
      )}
    >
      {name.trim().charAt(0) || "?"}
    </span>
  );
}
