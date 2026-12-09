import {
  AGENT_BRIEFING_MAX_LENGTH,
  AGENT_INSTRUCTIONS_MAX_LENGTH,
  AGENT_NAME_MAX_LENGTH,
  PERSONA_MAX_LENGTH,
  type Project,
  type ScheduleDraft,
} from "@rooms/shared";
import { conduitWords } from "@agents/lib/conduitWords";
import { useState, type FormEvent, type ReactNode } from "react";
import { useDraftAgent, useHireAgent } from '@agents/api/mutations';
import { Button, LongField, Modal, Notice, Switch, TextField } from '@agents/components/ui';
import { ScheduleFields } from '@agents/features/schedule/ScheduleFields';
import { BLANK_SCHEDULE, isComplete } from '@agents/features/schedule/scheduleWords';

interface HireDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called with the new agent, after the dialog has closed. */
  onHired: (agent: Project) => void;
}

/**
 * Hiring an agent, in two steps:
 *
 *   1. describe   a name and what you want it for
 *   2. review     what Claude drafted from that: its instructions, its persona, and a schedule
 *                 when the job is one done on a clock. You edit them, then hire.
 *
 * What you describe goes to Claude and nowhere else. Nothing is stored until
 * you press Hire, and closing the dialog throws the draft away.
 */
export function HireDialog({ open, onClose, onHired }: HireDialogProps) {
  return (
    <Modal open={open} onClose={onClose} title="Hire an agent" wide>
      {/* Mounted only while open, so every hiring starts from a blank form. */}
      {open && <HireFlow onClose={onClose} onHired={onHired} />}
    </Modal>
  );
}

interface Documents {
  instructions: string;
  persona: string;
  /** Kept while switched off, so turning it back on brings back what was written. */
  schedule: ScheduleDraft;
  scheduled: boolean;
}

const BLANK: Documents = { instructions: "", persona: "", schedule: BLANK_SCHEDULE, scheduled: false };

function HireFlow({ onClose, onHired }: Omit<HireDialogProps, "open">) {
  const [name, setName] = useState("");
  const [briefing, setBriefing] = useState("");
  /** Null on step one. Set once there is something to review. */
  const [documents, setDocuments] = useState<Documents | null>(null);

  const draft = useDraftAgent();
  const hire = useHireAgent();

  const hasName = name.trim().length >= 2;

  async function writeDraft(event: FormEvent) {
    event.preventDefault();
    if (!hasName || briefing.trim().length < 8 || draft.isMutating) return;

    try {
      const { schedule, ...written } = await draft.trigger({ name: name.trim(), briefing: briefing.trim() });
      setDocuments({ ...written, schedule: schedule ?? BLANK_SCHEDULE, scheduled: schedule !== null });
    } catch {
      // The reason is on screen, with the way round it: write the two documents yourself.
    }
  }

  async function submitHire(event: FormEvent) {
    event.preventDefault();
    if (!documents || hire.isMutating) return;

    try {
      const { agent } = await hire.trigger({
        name: name.trim(),
        instructions: documents.instructions.trim(),
        persona: documents.persona.trim(),
        schedule: documents.scheduled ? documents.schedule : null,
      });
      onClose();
      onHired(agent);
    } catch {
      // The reason is on screen and everything you wrote is still in the form.
    }
  }

  if (!documents) {
    return (
      <form onSubmit={(event) => void writeDraft(event)} className="tw:flex tw:flex-col">
        <div className="tw:flex tw:flex-col tw:gap-4 tw:px-[22px] tw:pb-1">
          <TextField
            label="Name"
            autoFocus
            value={name}
            maxLength={AGENT_NAME_MAX_LENGTH}
            placeholder="CTO"
            hint="A role or a name. It is how the agent is listed in the sidebar."
            onChange={(event) => setName(event.target.value)}
          />

          <LongField
            label="What should it do?"
            value={briefing}
            rows={4}
            maxLength={AGENT_BRIEFING_MAX_LENGTH}
            placeholder="Challenges my architecture choices across all my projects. Blunt. Tells me when I am over-engineering."
            onChange={setBriefing}
          />

          {draft.error && (
            <Notice
              tone="warn"
              actions={<Button onClick={() => setDocuments(BLANK)}>Write it myself</Button>}
            >
              {conduitWords(draft.error.message)}
            </Notice>
          )}

          <p className="tw:text-note tw:leading-normal tw:text-dim">
            Claude reads this and drafts the agent for you to edit: its instructions, its persona, and a schedule if
            the job is one done regularly. A hired agent belongs to no project. It keeps its own notes and can search the web. With Ollama running on this computer it also remembers what was said.
          </p>
        </div>

        <DialogFooter>
          <Button size="md" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="md"
            variant="primary"
            type="submit"
            disabled={!hasName || briefing.trim().length < 8}
            loading={draft.isMutating}
          >
            {draft.isMutating ? "Drafting" : "Draft it"}
          </Button>
        </DialogFooter>
      </form>
    );
  }

  const ready =
    documents.instructions.trim().length > 0 &&
    documents.persona.trim().length > 0 &&
    (!documents.scheduled || isComplete(documents.schedule));

  return (
    <form onSubmit={(event) => void submitHire(event)} className="tw:flex tw:min-h-0 tw:flex-col">
      <div className="tw:flex tw:min-h-0 tw:flex-col tw:gap-4 tw:overflow-y-auto tw:px-[22px] tw:pb-1">
        <LongField
          label="Instructions"
          hint="Who it is and how it should work. It reads this every time it is woken."
          value={documents.instructions}
          rows={9}
          maxLength={AGENT_INSTRUCTIONS_MAX_LENGTH}
          onChange={(instructions) => setDocuments({ ...documents, instructions })}
        />

        <LongField
          label="Persona"
          hint='What the agent is for, in a few lines. One sentence, then "Ask me about:" and "Not mine:".'
          value={documents.persona}
          rows={6}
          maxLength={PERSONA_MAX_LENGTH}
          onChange={(persona) => setDocuments({ ...documents, persona })}
        />

        <section className="tw:flex tw:flex-col tw:gap-4 tw:border-t tw:border-line tw:pt-4">
          <div className="tw:flex tw:items-center tw:gap-3">
            <div className="tw:min-w-0 tw:flex-1">
              <h3 className="tw:text-ui tw:font-medium tw:text-bright">Works on a schedule</h3>
              <p className="tw:pt-0.5 tw:text-note tw:leading-normal tw:text-mid">
                It does a piece of work by itself, on a clock, and reports in its chat. You can add more later.
              </p>
            </div>
            <Switch
              label="Works on a schedule"
              checked={documents.scheduled}
              onChange={(scheduled) => setDocuments({ ...documents, scheduled })}
            />
          </div>

          {documents.scheduled && (
            <div className="tw:flex tw:animate-fade-in tw:flex-col tw:gap-4">
              <ScheduleFields value={documents.schedule} onChange={(schedule) => setDocuments({ ...documents, schedule })} />
            </div>
          )}
        </section>

        {hire.error && <Notice tone="error">{conduitWords(hire.error.message)}</Notice>}
      </div>

      <DialogFooter>
        <Button size="md" variant="ghost" className="tw:mr-auto" onClick={() => setDocuments(null)}>
          Back
        </Button>
        <Button size="md" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="md" variant="primary" type="submit" disabled={!ready} loading={hire.isMutating}>
          Hire {name.trim()}
        </Button>
      </DialogFooter>
    </form>
  );
}

function DialogFooter({ children }: { children: ReactNode }) {
  return <footer className="tw:flex tw:shrink-0 tw:items-center tw:justify-end tw:gap-2 tw:px-[22px] tw:py-4">{children}</footer>;
}
