import { Textarea } from "@headlessui/react";
import { AGENT_NOTES_MAX_LENGTH, type Project } from "@rooms/shared";
import { useState } from "react";
import { useSaveNotes } from '@agents/api/mutations';
import { useAgent } from '@agents/api/queries';
import { Button, Notice } from '@agents/components/ui';
import { TabSkeleton } from "./BriefTab";

/**
 * A hired agent's notes: what it wrote down for itself, which is all it
 * remembers from one conversation to the next. It rewrites them as it works,
 * most of all on a schedule. You can read them, correct them, or clear them.
 */
export function NotesTab({ agent }: { agent: Project }) {
  const { data, error, isLoading, mutate } = useAgent(agent.id);
  const [editing, setEditing] = useState(false);

  if (isLoading) return <TabSkeleton />;

  if (error || !data) {
    return (
      <Notice tone="error" actions={<Button onClick={() => void mutate()}>Try again</Button>}>
        The notes could not be loaded.
      </Notice>
    );
  }

  const { notes } = data.hired;
  if (editing) return <NotesEditor agent={agent} current={notes} onDone={() => setEditing(false)} />;

  return (
    <div className="tw:flex tw:flex-col tw:gap-4">
      <div className="tw:flex tw:items-center tw:gap-2">
        <p className="tw:min-w-0 tw:flex-1 tw:text-badge tw:text-dim">Written by {agent.displayName}, for itself</p>
        <Button onClick={() => setEditing(true)}>Edit</Button>
      </div>

      {notes ? (
        <p className="tw:select-text tw:whitespace-pre-wrap tw:text-body tw:leading-[1.6] tw:text-bright">{notes}</p>
      ) : (
        <p className="tw:text-ui tw:leading-relaxed tw:text-mid">
          Nothing yet. {agent.displayName} writes here what it will need next time: what it is watching, what you
          decided, what you corrected. It is handed these notes every time it is woken.
        </p>
      )}
    </div>
  );
}

function NotesEditor({ agent, current, onDone }: { agent: Project; current: string; onDone: () => void }) {
  const [text, setText] = useState(current);
  const { trigger: save, isMutating, error, reset } = useSaveNotes(agent.id);

  async function submit() {
    if (isMutating) return;
    try {
      await save(text.trim());
      onDone();
    } catch {
      // The reason is on screen under the box, and the text is still in it.
    }
  }

  return (
    <form
      className="tw:flex tw:flex-col tw:gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Textarea
        autoFocus
        value={text}
        rows={16}
        maxLength={AGENT_NOTES_MAX_LENGTH}
        aria-label={`Notes of ${agent.displayName}`}
        onChange={(event) => {
          setText(event.target.value);
          if (error) reset();
        }}
        className="tw:w-full tw:resize-y tw:rounded-control tw:border tw:border-line tw:bg-panel tw:px-2.5 tw:py-2 tw:text-title tw:leading-[1.55] tw:text-bright tw:outline-none tw:transition-colors tw:duration-[120ms] tw:focus:border-accent"
      />

      <div className="tw:flex tw:items-center tw:gap-2">
        <span className="tw:text-label tw:tabular-nums tw:text-dim">
          {text.length} / {AGENT_NOTES_MAX_LENGTH}
        </span>
        <div className="tw:ml-auto tw:flex tw:gap-2">
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={text.trim() === current} loading={isMutating}>
            Save
          </Button>
        </div>
      </div>

      {error && (
        <p role="alert" className="tw:select-text tw:text-note tw:text-bad">
          The notes were not saved. {error.message}
        </p>
      )}
    </form>
  );
}
