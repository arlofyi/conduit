import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { CloseIcon } from "@agents/components/Icons";
import { ExpandIcon } from "@agents/components/RoomsIcons";
import { IconButton } from "@agents/components/ui";
import { cn } from "@agents/lib/cn";
import { useStoredValue } from "@agents/lib/useStoredValue";
import { DOCK_WIDTH_KEY, dockWidth, readWidth } from "./dockWidth";

interface DockFrameProps {
  /** What a screen reader calls the dock: "Page: Hello world", "Browser". */
  label: string;
  /** The left of the header: a title, or a row of tabs. */
  heading: ReactNode;
  /** Buttons of its own, drawn before the two every dock has. */
  actions?: ReactNode;
  /** What "widen" is called for this dock: "the page", "the browser". */
  thing: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * The frame of whatever is docked at the right of the window: its edge to
 * drag, its header, and the two buttons every dock has. The conversation
 * stays where it is and stays live beside it. Drag the edge to give either
 * more room, double-click it to reset, or widen the dock to the whole window.
 */
export function DockFrame({ label, heading, actions, thing, onClose, children }: DockFrameProps) {
  const [width, setWidth] = useStoredValue<number | null>(DOCK_WIDTH_KEY, null, readWidth);
  const [wide, setWide] = useState(false);
  const dockRef = useRef<HTMLElement>(null);

  /** Dragging the edge: the dock runs from the pointer to the window's right-hand side. */
  function resize(event: PointerEvent<HTMLDivElement>) {
    const shell = dockRef.current?.parentElement;
    if (!shell || event.buttons !== 1) return;

    setWidth(dockWidth(event.clientX, shell.getBoundingClientRect()));
  }

  return (
    <section
      ref={dockRef}
      aria-label={label}
      style={wide || width === null ? undefined : { width }}
      className={cn(
        "tw:flex tw:min-w-0 tw:animate-fade-in tw:flex-col tw:border-line tw:bg-panel",
        // Wide, it lies over the conversation, which stays as it was underneath.
        wide ? "tw:absolute tw:inset-0 tw:z-10" : "tw:relative tw:shrink-0 tw:border-l",
        !wide && width === null && "tw:w-[58%]",
      )}
    >
      {!wide && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Drag to resize"
          onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
          onPointerMove={resize}
          onDoubleClick={() => setWidth(null)}
          title="Drag to resize. Double-click to reset."
          className="tw:group/edge tw:absolute tw:inset-y-0 tw:-left-[3px] tw:z-20 tw:w-[6px] tw:cursor-col-resize"
        >
          <span className="tw:absolute tw:inset-y-0 tw:left-[2px] tw:w-[2px] tw:bg-accent tw:opacity-0 tw:transition-opacity tw:duration-150 tw:group-hover/edge:opacity-60 tw:group-active/edge:opacity-100" />
        </div>
      )}

      <header className="tw:shrink-0 tw:border-b tw:border-line/60">
        <div className="tw:drag-region" data-tauri-drag-region />
        <div className="tw:flex tw:items-center tw:gap-1 tw:pb-2 tw:pl-4 tw:pr-2.5">
          <div className="tw:flex tw:min-w-0 tw:flex-1 tw:items-center">{heading}</div>

          <div className="tw:flex tw:shrink-0 tw:items-center tw:gap-0.5">
            {actions}
            <IconButton label={wide ? "Show the conversation beside it" : `Give ${thing} the whole window`} onClick={() => setWide(!wide)}>
              <ExpandIcon size={12} inward={wide} />
            </IconButton>
            <IconButton label={`Close ${thing}`} onClick={onClose}>
              <CloseIcon size={12} />
            </IconButton>
          </div>
        </div>
      </header>

      {children}
    </section>
  );
}
