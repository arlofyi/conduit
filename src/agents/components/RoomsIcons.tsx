// Icons Rooms needs that Conduit does not have. Same style as Icons.tsx:
// 24px viewBox, stroke based, 1.8 stroke width, round caps, currentColor.

type IconProps = { size?: number; className?: string };

const svg = (size: number, className: string | undefined, children: React.ReactNode) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    style={{ flexShrink: 0 }}
    aria-hidden
  >
    {children}
  </svg>
);

export const ImageIcon = ({ size = 15, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="M4.5 17.5l4.6-4.4 3.2 3 2.6-2.4 4.6 4.1" />
    </>,
  );

export const ArrowDownIcon = ({ size = 14, className }: IconProps) =>
  svg(size, className, <path d="M12 5v14M6 13l6 6 6-6" />);

export const StopIcon = ({ size = 12, className }: IconProps) =>
  svg(size, className, <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />);

export const PaletteIcon = ({ size = 13, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" stroke="none" />
    </>,
  );

export const CheckIcon = ({ size = 12, className }: IconProps) =>
  svg(size, className, <path d="M5 12.5l4.5 4.5L19 7.5" />);

export const CopyIcon = ({ size = 12, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </>,
  );

/** Arrows to two corners: pointing out to make something larger, in to bring it back. */
export const ExpandIcon = ({ size = 12, className, inward = false }: IconProps & { inward?: boolean }) =>
  svg(
    size,
    className,
    inward ? <path d="M10 4v6H4M14 20v-6h6M10 10L4 4M14 14l6 6" /> : <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />,
  );

export const GlobeIcon = ({ size = 12, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9S14.6 18.4 12 21c-2.6-2.6-3.8-5.6-3.8-9S9.400 5.600 12 3z" />
    </>,
  );

export const ArrowLeftIcon = ({ size = 12, className }: IconProps) => svg(size, className, <path d="M19 12H5M11 6l-6 6 6 6" />);

export const ArrowRightIcon = ({ size = 12, className }: IconProps) => svg(size, className, <path d="M5 12h14M13 6l6 6-6 6" />);

export const HashIcon = ({ size = 13, className }: IconProps) =>
  svg(size, className, <path d="M9 4L7 20M17 4l-2 16M4 9h16M3 15h16" />);

export const PowerIcon = ({ size = 12, className }: IconProps) =>
  svg(size, className, <path d="M12 3v8M6.3 6.8a8 8 0 1 0 11.4 0" />);

export const PlugIcon = ({ size = 13, className }: IconProps) =>
  svg(size, className, <path d="M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0zM12 17v4" />);

export const SearchIcon = ({ size = 13, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>,
  );

export const ExternalIcon = ({ size = 12, className }: IconProps) =>
  svg(size, className, <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />);

/** Work: three columns of different heights, as a board has. */
export const BoardIcon = ({ size = 13, className }: IconProps) =>
  svg(size, className, <path d="M5 4v13M12 4v8M19 4v16" strokeWidth={3.4} />);

export const ListIcon = ({ size = 13, className }: IconProps) =>
  svg(size, className, <path d="M4 6h16M4 12h16M4 18h16" />);

export const CalendarIcon = ({ size = 12, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>,
  );

export const CommentIcon = ({ size = 12, className }: IconProps) =>
  svg(size, className, <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-5 4v-4.2A2.5 2.5 0 0 1 4 13.5z" />);

export const SubtasksIcon = ({ size = 12, className }: IconProps) =>
  svg(size, className, <path d="M5 4v6a3 3 0 0 0 3 3h3M5 10v6a3 3 0 0 0 3 3h3M15 13h5M15 19h5" />);

export const BlockedIcon = ({ size = 12, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M6 18L18 6" />
    </>,
  );

export const FilterIcon = ({ size = 12, className }: IconProps) =>
  svg(size, className, <path d="M4 6h16M7 12h10M10 18h4" />);

export const PersonIcon = ({ size = 12, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <circle cx="12" cy="8.5" r="3.6" />
      <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
    </>,
  );

export const TagIcon = ({ size = 12, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <path d="M3.5 12.2V5a1.5 1.5 0 0 1 1.5-1.5h7.2a1.5 1.5 0 0 1 1.060.44l7 7a1.5 1.5 0 0 1 0 2.120l-7.2 7.2a1.5 1.5 0 0 1-2.120 0l-7-7a1.5 1.5 0 0 1-.44-1.060z" />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" />
    </>,
  );

export const TrashIcon = ({ size = 12, className }: IconProps) =>
  svg(size, className, <path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.5h6.4a1.5 1.5 0 0 0 1.5-1.5l.8-12" />);

export const HandOffIcon = ({ size = 12, className }: IconProps) =>
  svg(size, className, <path d="M4 12h13M12 6l6 6-6 6M20 5v14" />);

export const GearIcon = ({ size = 15, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" />
    </>,
  );

export const UndoIcon = ({ size = 15, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <path d="M8.5 5.5 4 10l4.5 4.5" />
      <path d="M4 10h10.5a5 5 0 0 1 0 10H11" />
    </>,
  );

export const MoreIcon = ({ size = 14, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </>,
  );

/** Now: a point with what surrounds it in view. */
export const NowIcon = ({ size = 13, className }: IconProps) =>
  svg(
    size,
    className,
    <>
      <circle cx="12" cy="12" r="2.2" />
      <path d="M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8" />
    </>,
  );
