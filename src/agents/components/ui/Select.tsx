import { Listbox, ListboxButton, ListboxOption, ListboxOptions } from "@headlessui/react";
import { cn } from '@agents/lib/cn';
import { ChevronRightIcon } from "../Icons";
import { CheckIcon } from "../RoomsIcons";
import { POPOVER_SURFACE } from "./Picker";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** A line under the label saying what choosing it means. */
  detail?: string;
  disabled?: boolean;
}

interface SelectProps<T extends string> {
  /** Names the choice for screen readers. */
  label: string;
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}

/**
 * One of several, where the choices are too many or too wordy for a Segmented
 * (Conduit's Dropdown). Each option can carry a line that explains it, so the
 * list teaches what the choices are.
 */
export function Select<T extends string>({ label, value, options, onChange, disabled, className }: SelectProps<T>) {
  const chosen = options.find((option) => option.value === value);

  return (
    <Listbox value={value} onChange={onChange} disabled={disabled}>
      <ListboxButton
        aria-label={label}
        className={cn("tw:inline-flex tw:h-[26px] tw:w-44 tw:items-center tw:gap-2 tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:pl-2.5 tw:pr-1.5 tw:text-left tw:text-ui tw:text-bright tw:outline-none",
          "tw:transition-[border-color,background-color] tw:duration-[120ms] tw:not-data-disabled:cursor-pointer tw:data-disabled:opacity-45",
          "tw:data-focus:border-accent tw:not-data-disabled:data-hover:border-accent-edge tw:data-open:border-accent",
          className,
        )}
      >
        <span className="tw:min-w-0 tw:flex-1 tw:truncate">{chosen?.label ?? value}</span>
        <ChevronRightIcon size={10} className="tw:rotate-90 tw:text-dim" />
      </ListboxButton>

      <ListboxOptions
        anchor={{ to: "bottom end", gap: 4 }}
        transition
        className={cn(POPOVER_SURFACE, "tw:max-h-72 tw:w-(--button-width) tw:min-w-60 tw:origin-top-right tw:overflow-y-auto tw:p-1")}
      >
        {options.map((option) => (
          <ListboxOption
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            className="tw:group tw:flex tw:cursor-pointer tw:items-start tw:gap-2 tw:rounded-row tw:px-2 tw:py-[5px] tw:data-disabled:cursor-default tw:data-disabled:opacity-45 tw:data-focus:bg-selection"
          >
            <span className="tw:flex tw:h-[18px] tw:w-3 tw:shrink-0 tw:items-center tw:justify-center tw:text-accent">
              {option.value === value && <CheckIcon size={11} />}
            </span>
            <span className="tw:flex tw:min-w-0 tw:flex-col">
              <span className="tw:text-ui tw:text-bright">{option.label}</span>
              {option.detail && <span className="tw:text-label tw:leading-snug tw:text-mid">{option.detail}</span>}
            </span>
          </ListboxOption>
        ))}
      </ListboxOptions>
    </Listbox>
  );
}
