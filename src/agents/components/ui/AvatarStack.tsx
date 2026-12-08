import type { CSSProperties } from "react";
import { cn } from '@agents/lib/cn';

export interface StackedPerson {
  id: string;
  name: string;
  /** Its color. The face is a tint of it. */
  color: string;
  /** Said after the name when the face is pointed at: "writing", "reading the repo". */
  doing?: string;
  /** Rings the face, for someone who is at work this moment. */
  active?: boolean;
}

interface AvatarStackProps {
  /** What a screen reader calls the group: "In this room". */
  label: string;
  people: readonly StackedPerson[];
  /** Faces past this many are folded into a count. */
  most?: number;
  size?: number;
  onPick: (id: string) => void;
}

/**
 * A row of round faces, each overlapping the one before, for showing who is
 * in something without spending a line on it. Pointing at a face names it
 * and lifts it clear of its neighbours. Clicking picks it.
 */
export function AvatarStack({ label, people, most = 6, size = 24, onPick }: AvatarStackProps) {
  const shown = people.slice(0, most);
  const more = people.length - shown.length;
  // Each face is drawn with an edge of two pixels, and overlaps the one before by about a quarter.
  const overlap = Math.round(size * 0.24) + 2;

  return (
    <ul aria-label={label} className="tw:flex tw:shrink-0 tw:items-center">
      {shown.map((person, index) => (
        <li key={person.id} style={{ marginLeft: index === 0 ? 0 : -overlap, zIndex: shown.length - index }} className="tw:relative tw:hover:z-50!">
          <button
            type="button"
            title={person.doing ? `${person.name}, ${person.doing}` : person.name}
            aria-label={person.doing ? `${person.name}, ${person.doing}` : person.name}
            onClick={() => onPick(person.id)}
            style={faceOf(person.color, size)}
            className={cn("tw:flex tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-full tw:font-semibold tw:uppercase tw:leading-none tw:outline-none",
              "tw:box-content tw:transition-[translate,scale,box-shadow] tw:duration-150 tw:ease-settle",
              "tw:hover:-translate-y-0.5 tw:hover:scale-110 tw:focus-visible:-translate-y-0.5 tw:focus-visible:scale-110 tw:active:scale-100",
              person.active && "tw:shadow-[0_0_0_1.5px_var(--accent)]",
            )}
          >
            {person.name.trim().charAt(0) || "?"}
          </button>
        </li>
      ))}

      {more > 0 && (
        <li
          style={{ marginLeft: -overlap, width: size, height: size, fontSize: Math.round(size * 0.4), border: EDGE }}
          title={people.slice(most).map((person) => person.name).join(", ")}
          className="tw:relative tw:box-content tw:flex tw:items-center tw:justify-center tw:rounded-full tw:bg-selection tw:font-medium tw:text-mid"
        >
          +{more}
        </li>
      )}
    </ul>
  );
}

/** The edge of a face is the page's own color, which is what parts it from the face it overlaps. */
const EDGE = "2.5px solid var(--panel-bg)";

/** A face: the letter in the person's color, on a tint of it laid over the page so nothing behind shows through. */
function faceOf(color: string, size: number): CSSProperties {
  return {
    width: size,
    height: size,
    fontSize: Math.round(size * 0.43),
    // The letter is the color lifted towards white, so it stays readable on its own tint.
    color: `color-mix(in srgb, ${color} 55%, white)`,
    background: `color-mix(in srgb, ${color} 38%, var(--panel-bg))`,
    border: EDGE,
  };
}
