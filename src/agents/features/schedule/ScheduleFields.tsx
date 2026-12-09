import { SCHEDULE_PROMPT_MAX_LENGTH, SCHEDULE_TITLE_MAX_LENGTH, type ScheduleDraft } from "@rooms/shared";
import { LongField, TextField } from '@agents/components/ui';
import { CadenceField } from "./CadenceField";

interface ScheduleFieldsProps {
  value: ScheduleDraft;
  onChange: (draft: ScheduleDraft) => void;
  autoFocus?: boolean;
}

/** What a schedule says: its name, what the agent does each time, and how often. Used wherever one is written. */
export function ScheduleFields({ value, onChange, autoFocus = false }: ScheduleFieldsProps) {
  return (
    <>
      <TextField
        label="Name"
        autoFocus={autoFocus}
        value={value.title}
        maxLength={SCHEDULE_TITLE_MAX_LENGTH}
        placeholder="Morning review"
        onChange={(event) => onChange({ ...value, title: event.target.value })}
      />

      <LongField
        label="What it does each time"
        hint="Written to the agent. Say what to check, what to update, and what to report."
        value={value.prompt}
        rows={5}
        maxLength={SCHEDULE_PROMPT_MAX_LENGTH}
        placeholder="Go through the open tasks in Work. Bring each one in line with what is really happening, and tell me what needs me today."
        onChange={(prompt) => onChange({ ...value, prompt })}
      />

      <CadenceField value={value.cadence} onChange={(cadence) => onChange({ ...value, cadence })} />
    </>
  );
}
