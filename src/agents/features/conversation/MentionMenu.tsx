import { cn } from '@agents/lib/cn';
import type { MentionOption, PickerTrigger } from "./mentionQuery";

interface MentionMenuProps {
  id: string;
  options: MentionOption[];
  highlighted: number;
  onPick: (option: MentionOption) => void;
  /** "@" lists who can be tagged, the default. "/" lists commands, which need more room for what they do. */
  trigger?: PickerTrigger;
}

/**
 * The list that opens above the composer while you type "@", or "/" where commands are taken. Focus stays in
 * the text box the whole time: the box owns the keys and points at the
 * highlighted row with aria-activedescendant, as a combobox does.
 */
export function MentionMenu({ id, options, highlighted, onPick, trigger = "@" }: MentionMenuProps) {
  return (
    <ul
      id={id}
      role="listbox"
      aria-label={trigger === "/" ? "Commands" : "Tag a project"}
      className={cn("tw:absolute tw:bottom-full tw:left-0 tw:z-20 tw:mb-1.5 tw:max-h-60 tw:overflow-y-auto tw:rounded-card tw:border tw:border-line tw:bg-panel tw:p-1 tw:shadow-menu",
        trigger === "/" ? "tw:w-[min(34rem,100%)]" : "tw:w-72",
      )}
    >
      {options.map((option, index) => (
        <li
          key={option.handle}
          id={`${id}-${option.handle}`}
          role="option"
          aria-selected={index === highlighted}
          // mousedown, not click: a click would first take focus away from the text box.
          onMouseDown={(event) => {
            event.preventDefault();
            onPick(option);
          }}
          className={cn("tw:flex tw:cursor-pointer tw:items-baseline tw:gap-2 tw:rounded-row tw:px-2 tw:py-[5px] tw:text-ui",
            index === highlighted ? "tw:bg-accent/16 tw:text-bright" : "tw:text-mid tw:hover:bg-hover",
          )}
        >
          <span className="tw:shrink-0 tw:font-mono tw:text-ui">
            {trigger}
            {option.handle}
          </span>
          <span className="tw:min-w-0 tw:truncate tw:text-label tw:text-dim">{option.label}</span>
        </li>
      ))}
    </ul>
  );
}
