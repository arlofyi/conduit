import {
  CADENCE_MAX_MINUTES,
  CADENCE_MIN_MINUTES,
  WEEKDAY_NAMES,
  WEEKDAYS,
  describeCadence,
  type Cadence,
  type Weekday,
} from "@rooms/shared";
import { Segmented, Stepper } from '@agents/components/ui';
import { cn } from '@agents/lib/cn';
import { DEFAULT_CADENCE } from "./scheduleWords";

interface CadenceFieldProps {
  value: Cadence;
  onChange: (cadence: Cadence) => void;
}

type Unit = "minutes" | "hours";
const UNIT_MINUTES: Record<Unit, number> = { minutes: 1, hours: 60 };

/**
 * How often a schedule runs: at a time of day on the days you pick, or again
 * and again a set time apart. Under it, the choice read back in words.
 */
export function CadenceField({ value, onChange }: CadenceFieldProps) {
  return (
    <fieldset className="tw:flex tw:flex-col tw:gap-2.5">
      <legend className="tw:pb-1.5 tw:text-ui tw:font-medium tw:text-bright">How often</legend>

      <Segmented
        label="Rhythm"
        value={value.kind}
        options={[
          { value: "daily", label: "At a time of day" },
          { value: "every", label: "Repeating" },
        ]}
        onChange={(kind) => onChange(kind === "daily" ? DEFAULT_CADENCE : { kind: "every", minutes: 240 })}
      />

      {/* Keyed by kind, so the controls of the other rhythm fade in rather than swap in place. */}
      <div key={value.kind} className="tw:flex tw:animate-fade-in tw:flex-wrap tw:items-center tw:gap-2.5">
        {value.kind === "daily" ? <Daily value={value} onChange={onChange} /> : <Repeating value={value} onChange={onChange} />}
      </div>

      <p className="tw:text-note tw:text-mid">
        {value.kind === "daily" && value.weekdays.length === 0 ? "Pick at least one day." : `${describeCadence(value)}, while Conduit is open.`}
      </p>
    </fieldset>
  );
}

type DailyCadence = Extract<Cadence, { kind: "daily" }>;
type RepeatingCadence = Extract<Cadence, { kind: "every" }>;

function Daily({ value, onChange }: { value: DailyCadence; onChange: (cadence: Cadence) => void }) {
  const toggle = (day: Weekday) =>
    onChange({
      ...value,
      weekdays: value.weekdays.includes(day) ? value.weekdays.filter((other) => other !== day) : [...value.weekdays, day],
    });

  return (
    <>
      <input
        type="time"
        aria-label="Time of day"
        value={value.time}
        required
        // Cleared, the browser gives an empty string. The time it had stays until a whole new one is typed.
        onChange={(event) => event.target.value && onChange({ ...value, time: event.target.value })}
        className="tw:h-[26px] tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:px-2 tw:font-mono tw:text-ui tw:text-bright tw:outline-none tw:transition-colors tw:duration-[120ms] tw:hover:border-accent-line tw:focus:border-accent"
      />

      <div role="group" aria-label="Days of the week" className="tw:flex tw:gap-1">
        {WEEKDAYS.map((day) => (
          <button
            key={day}
            type="button"
            aria-pressed={value.weekdays.includes(day)}
            onClick={() => toggle(day)}
            className={cn("tw:h-[26px] tw:min-w-9 tw:cursor-pointer tw:rounded-control tw:border tw:px-1.5 tw:text-label tw:transition-[color,background-color,border-color,scale] tw:duration-[120ms] tw:active:scale-95",
              value.weekdays.includes(day)
                ? "tw:border-accent-line tw:bg-accent-soft tw:text-bright"
                : "tw:border-line tw:text-dim tw:hover:border-accent-line tw:hover:text-mid",
            )}
          >
            {WEEKDAY_NAMES[day]}
          </button>
        ))}
      </div>
    </>
  );
}

function Repeating({ value, onChange }: { value: RepeatingCadence; onChange: (cadence: Cadence) => void }) {
  // Whole hours are shown as hours. Anything else is in minutes.
  const unit: Unit = value.minutes % 60 === 0 ? "hours" : "minutes";
  const per = UNIT_MINUTES[unit];

  return (
    <>
      <span className="tw:text-ui tw:text-mid">Every</span>
      <Stepper
        label={`How many ${unit}`}
        value={value.minutes / per}
        min={Math.ceil(CADENCE_MIN_MINUTES / per)}
        max={Math.floor(CADENCE_MAX_MINUTES / per)}
        step={unit === "minutes" ? 15 : 1}
        onChange={(count) => onChange({ kind: "every", minutes: count * per })}
      />
      <Segmented
        label="Unit"
        value={unit}
        options={[
          { value: "minutes", label: "minutes" },
          { value: "hours", label: "hours" },
        ]}
        onChange={(next) => onChange({ kind: "every", minutes: next === "hours" ? 60 : 30 })}
      />
    </>
  );
}
