import { Switch as HeadlessSwitch } from "@headlessui/react";

interface SwitchProps {
  /** Names what is switched, for screen readers. */
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

/**
 * On or off (Conduit's .ui-switch). A switch is for a setting that is one or
 * the other. Picking items out of a list is a checkbox, and one of several is
 * a Segmented or a Select.
 */
export function Switch({ label, checked, onChange, disabled }: SwitchProps) {
  return (
    <HeadlessSwitch
      aria-label={label}
      checked={checked}
      onChange={onChange}
      disabled={disabled}
      className="tw:group tw:relative tw:inline-flex tw:h-[18px] tw:w-[30px] tw:shrink-0 tw:items-center tw:rounded-full tw:border tw:border-line tw:bg-sidebar tw:transition-[background-color,border-color] tw:duration-150 tw:ease-out tw:not-data-disabled:cursor-pointer tw:data-checked:border-accent tw:data-checked:bg-accent tw:data-disabled:opacity-45"
    >
      {/* The knob stretches a little under a press, the way a physical one gives. */}
      <span className="tw:ml-0.5 tw:size-3 tw:rounded-full tw:bg-mid tw:transition-[translate,width,background-color] tw:duration-200 tw:ease-settle tw:group-data-checked:translate-x-3 tw:group-data-checked:bg-panel tw:group-not-data-disabled:group-active:w-3.5 tw:group-data-checked:group-not-data-disabled:group-active:translate-x-2.5" />
    </HeadlessSwitch>
  );
}
