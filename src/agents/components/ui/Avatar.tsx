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

/** The letter's size for a box of this size. Never under 8px: at 6px it was a speck. */
export const letterSize = (size: number): number => Math.max(8, Math.round(size * 0.43));

/**
 * A letter on a tint of the project's color (R-UI-20). Conduit has no project
 * icons, only colors, so the tint is what makes a lead recognisable at a glance.
 */
export function Avatar({ name, color, size = 28, className }: AvatarProps) {
  const style: CSSProperties = {
    width: size,
    height: size,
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
      className={cn("tw:relative tw:inline-block tw:shrink-0 tw:rounded-[28%] tw:border tw:leading-none",
        !color && "tw:border-line tw:bg-selection tw:text-mid",
        className,
      )}
    >
      {/* The letter is drawn, not laid out. As text in a flex box, and then in a grid, a 6px
          letter was seen at the box's bottom-left corner in Conduit's window; under grid the
          layout itself reported it centred (measured 2026-12-09: glyph at 5.2, 3.5 in a 15px
          box), so the cause is not known. An SVG <text> is placed by its own coordinates. */}
      <svg
        viewBox={`0 0 ${size} ${size}`}
        className="tw:absolute tw:left-1/2 tw:top-1/2 tw:block tw:-translate-x-1/2 tw:-translate-y-1/2"
        style={{ width: size, height: size }}
      >
        <text
          x={size / 2}
          y={size / 2}
          dy="0.35em"
          textAnchor="middle"
          fontSize={letterSize(size)}
          fontWeight={600}
          fill="currentColor"
        >
          {(name.trim().charAt(0) || "?").toUpperCase()}
        </text>
      </svg>
    </span>
  );
}
