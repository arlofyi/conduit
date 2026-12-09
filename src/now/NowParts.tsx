import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useStore } from "../store";
import { resolveProjectColor } from "../layout";
import { AgentGlyph, glyphStateFor } from "../components/AgentGlyph";
import type { AgentId } from "../agents";

/** What every card carries so the keyboard can land on it and act on it (`useNowKeys`). */
export function cardProps(kind: "needs" | "working" | "finished" | "earlier", projectId: string, sessionId: string) {
  return {
    "data-now-card": kind,
    "data-project": projectId,
    "data-session": sessionId,
    tabIndex: 0,
  } as const;
}

/** A project's colour, as a small square. Goes through the one resolver, so it agrees with
 *  the sidebar; a project with no colour draws the neutral fallback. */
export function ProjectMark({ projectId, color }: { projectId: string; color: string | null }) {
  const auto = useStore((s) => s.autoProjectColors);
  const accent = resolveProjectColor(projectId, color, auto);
  return (
    <span
      aria-hidden
      className="tw:size-2 tw:shrink-0 tw:rounded-[2px] tw:bg-dim"
      style={accent ? { background: accent } : undefined}
    />
  );
}

/** Project, agent and session name: the line that says whose card this is. */
export function Who({
  projectId,
  projectName,
  projectColor,
  agent,
  sessionName,
  status,
  compacting,
  loaded = true,
}: {
  projectId: string;
  projectName: string;
  projectColor: string | null;
  agent: string;
  sessionName: string;
  status: string | undefined;
  compacting?: boolean;
  /** False for a session with no process, which draws no state ring. */
  loaded?: boolean;
}) {
  return (
    <span className="tw:flex tw:min-w-0 tw:items-center tw:gap-2">
      <ProjectMark projectId={projectId} color={projectColor} />
      <span className="tw:max-w-[40%] tw:shrink-0 tw:truncate tw:text-label tw:text-mid">{projectName}</span>
      <AgentGlyph id={agent as AgentId} size={14} state={glyphStateFor(status, loaded, compacting)} />
      <span className="tw:min-w-0 tw:truncate tw:text-name tw:font-semibold tw:text-bright">{sessionName}</span>
    </span>
  );
}

/** A section of the page: the heading the tally scrolls to, a count, and what is in it. */
export function Section({
  id,
  title,
  count,
  warn = false,
  children,
}: {
  id: string;
  title: string;
  count: number;
  warn?: boolean;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-label={title} className="tw:flex tw:scroll-mt-4 tw:flex-col tw:gap-2.5">
      <h3 className="tw:m-0 tw:flex tw:items-baseline tw:gap-2 tw:text-ui tw:font-medium">
        <span className={warn && count > 0 ? "tw:text-warn" : "tw:text-mid"}>{title}</span>
        <span className="tw:text-label tw:tabular-nums tw:text-dim">{count}</span>
      </h3>
      {children}
    </section>
  );
}

/** A small titled block in the side column. */
export function SidePanel({ id, title, note, children }: { id?: string; title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} aria-label={title} className="tw:flex tw:scroll-mt-4 tw:flex-col tw:gap-2">
      <h3 className="tw:m-0 tw:flex tw:items-baseline tw:gap-2 tw:text-ui tw:font-medium tw:text-mid">
        {title}
        {note !== undefined && <span className="tw:text-label tw:font-normal tw:tabular-nums tw:text-dim">{note}</span>}
      </h3>
      {children}
    </section>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="tw:inline-flex tw:h-4 tw:min-w-4 tw:items-center tw:justify-center tw:rounded-[4px] tw:border tw:border-line tw:px-1 tw:font-sans tw:text-micro tw:text-mid">
      {children}
    </kbd>
  );
}

export interface MenuItem {
  id: string;
  label: string;
  /** A second, quieter line. */
  hint?: string;
  danger?: boolean;
  onSelect: () => void;
}

/**
 * A button that opens a short list of actions. Conduit draws its own menus (no native
 * controls); this is the smallest one that is still a real menu: arrows move, Enter and
 * Space pick, Escape closes and gives focus back to the button, a click elsewhere closes.
 */
export function Menu({
  trigger,
  label,
  items,
  empty,
  triggerClass,
  align = "end",
}: {
  /** What the button shows. */
  trigger: ReactNode;
  /** The button's accessible name, and the menu's. */
  label: string;
  items: MenuItem[];
  /** Said inside the menu when there is nothing to pick. */
  empty?: string;
  triggerClass: string;
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    list.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      return close(true);
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    if (rows.length === 0) return;
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : (at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
    rows[next].focus();
  };

  return (
    <span ref={wrap} className="tw:relative tw:inline-flex">
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        title={label}
        className={triggerClass}
        onClick={() => setOpen((v) => !v)}
      >
        {trigger}
      </button>
      {open && (
        <div
          ref={list}
          id={id}
          role="menu"
          aria-label={label}
          onKeyDown={onKeyDown}
          className={`tw:absolute tw:top-full tw:z-30 tw:mt-1 tw:flex tw:max-h-[320px] tw:min-w-[200px] tw:max-w-[300px] tw:flex-col tw:overflow-y-auto tw:rounded-card tw:border tw:border-line-strong tw:bg-panel tw:p-1 tw:shadow-[0_10px_28px_-10px_rgba(0,0,0,0.55)] tw:animate-fade-in ${align === "end" ? "tw:right-0" : "tw:left-0"}`}
        >
          {items.length === 0 && empty && <p className="tw:m-0 tw:px-2 tw:py-1.5 tw:text-note tw:text-mid">{empty}</p>}
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className={`tw:flex tw:w-full tw:cursor-pointer tw:flex-col tw:rounded-row tw:px-2 tw:py-1.5 tw:text-left tw:text-ui tw:outline-none tw:hover:bg-hover tw:focus-visible:bg-selection ${item.danger ? "tw:text-bad" : "tw:text-bright"}`}
              onClick={() => {
                close(true);
                item.onSelect();
              }}
            >
              <span className="tw:truncate">{item.label}</span>
              {item.hint && <span className="tw:truncate tw:text-label tw:text-dim">{item.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** The frame every card shares: a quiet surface with a visible focus ring (`.now-card`). */
export const CARD_FRAME = "now-card tw:rounded-card tw:border tw:bg-sidebar tw:outline-none";
