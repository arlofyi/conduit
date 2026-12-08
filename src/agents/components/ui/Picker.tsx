import {
  Combobox,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
  Popover,
  PopoverButton,
  PopoverPanel,
} from "@headlessui/react";
import { useMemo, useState, type ReactNode } from "react";
import { cn } from '@agents/lib/cn';
import { CheckIcon } from "../RoomsIcons";

export interface PickerOption {
  value: string;
  label: string;
  /** Drawn before the label: a status mark, an avatar, a color. */
  mark?: ReactNode;
  /** Dimmed at the right edge: a handle, a shortcut. */
  hint?: ReactNode;
}

interface PickerPanelProps {
  options: PickerOption[];
  /** The values chosen now. Each is drawn with a tick. */
  selected: readonly string[];
  onPick: (value: string) => void;
  placeholder: string;
  /** Given, a typed word that matches no option can be picked as a new one. */
  onCreate?: (typed: string) => void;
  /** Says what picking the typed word would do: `Add label "auth"`. */
  createLabel?: (typed: string) => string;
}

const CREATE = "\u0000create";

/**
 * A list you narrow by typing: arrows move, Enter picks. It is the inside of
 * every property popover, and stands alone inside a dialog when a shortcut
 * opens it.
 */
export function PickerPanel({ options, selected, onPick, placeholder, onCreate, createLabel }: PickerPanelProps) {
  const [typed, setTyped] = useState("");
  const needle = typed.trim().toLowerCase();

  const matches = useMemo(
    () => (needle ? options.filter((option) => option.label.toLowerCase().includes(needle)) : options),
    [options, needle],
  );
  const canCreate = Boolean(onCreate) && needle.length > 0 && !options.some((option) => option.label.toLowerCase() === needle);

  function pick(value: string | null) {
    if (value === null) return;
    if (value === CREATE) onCreate?.(typed.trim());
    else onPick(value);
    setTyped("");
  }

  return (
    <Combobox<string | null> value={null} onChange={pick}>
      <ComboboxInput
        autoFocus
        value={typed}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(event) => setTyped(event.target.value)}
        className="tw:w-full tw:border-b tw:border-line tw:bg-transparent tw:px-2.5 tw:py-2 tw:text-ui tw:text-bright tw:outline-none tw:placeholder:text-dim"
      />

      <ComboboxOptions static className="tw:max-h-64 tw:overflow-y-auto tw:p-1 tw:empty:hidden">
        {matches.map((option) => (
          <ComboboxOption key={option.value} value={option.value} className={OPTION}>
            {option.mark && <span className="tw:flex tw:w-4 tw:shrink-0 tw:justify-center">{option.mark}</span>}
            <span className="tw:min-w-0 tw:flex-1 tw:truncate">{option.label}</span>
            {option.hint && <span className="tw:shrink-0 tw:text-label tw:text-dim">{option.hint}</span>}
            {selected.includes(option.value) && <CheckIcon size={11} className="tw:text-accent" />}
          </ComboboxOption>
        ))}
        {canCreate && (
          <ComboboxOption value={CREATE} className={cn(OPTION, "tw:text-accent")}>
            {createLabel?.(typed.trim()) ?? `Add "${typed.trim()}"`}
          </ComboboxOption>
        )}
      </ComboboxOptions>

      {matches.length === 0 && !canCreate && <p className="tw:px-2.5 tw:py-2 tw:text-ui tw:text-dim">Nothing matches.</p>}
    </Combobox>
  );
}

const OPTION =
  "tw:flex tw:cursor-pointer tw:items-center tw:gap-2 tw:rounded-row tw:px-1.5 tw:py-[5px] tw:text-ui tw:text-mid tw:data-focus:bg-selection tw:data-focus:text-bright";

/** The surface every popover in the app opens on. It grows out of the control that opened it. */
export const POPOVER_SURFACE =
  "agents-root tw:z-50 tw:rounded-card tw:border tw:border-line tw:bg-panel tw:shadow-menu tw:outline-none tw:origin-top-left tw:transition tw:duration-100 tw:ease-out tw:data-closed:scale-95 tw:data-closed:opacity-0";

interface PickerProps extends Omit<PickerPanelProps, "onPick"> {
  onPick: (value: string) => void;
  /** Names the control for screen readers and as its tooltip. */
  label: string;
  /** Stays open after a pick, for choosing several. */
  multiple?: boolean;
  className?: string;
  /** What the control shows while closed. */
  children: ReactNode;
}

/** A control that opens a PickerPanel beneath itself. */
export function Picker({ label, multiple = false, className, children, onPick, ...panel }: PickerProps) {
  return (
    <Popover className="tw:relative tw:min-w-0">
      <PopoverButton aria-label={label} title={label} className={cn("tw:cursor-pointer tw:outline-none", className)}>
        {children}
      </PopoverButton>

      <PopoverPanel anchor={{ to: "bottom start", gap: 4 }} transition className={cn(POPOVER_SURFACE, "tw:w-56")}>
        {({ close }) => (
          <PickerPanel
            {...panel}
            onPick={(value) => {
              onPick(value);
              if (!multiple) close();
            }}
          />
        )}
      </PopoverPanel>
    </Popover>
  );
}
