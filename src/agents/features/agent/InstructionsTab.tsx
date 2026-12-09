import { Textarea } from "@headlessui/react";
import { AGENT_INSTRUCTIONS_MAX_LENGTH, type Project } from "@rooms/shared";
import { useState } from "react";
import { useDismissAgent, useSaveInstructions } from '@agents/api/mutations';
import { useAgent } from '@agents/api/queries';
import { Button, Notice } from '@agents/components/ui';
import { cn } from '@agents/lib/cn';
import { formatFull } from '@agents/lib/time';
import { TabSkeleton } from "./BriefTab";

interface InstructionsTabProps {
  agent: Project;
  /** Called after the agent has been let go, so the pane can close. */
  onDismissed: () => void;
}

/**
 * A hired agent's instructions: who it is and how it should work, as you
 * wrote them. It reads them every time it is woken. This is also where you
 * let the agent go.
 */
export function InstructionsTab({ agent, onDismissed }: InstructionsTabProps) {
  const { data, error, isLoading, mutate } = useAgent(agent.id);
  const [editing, setEditing] = useState(false);

  if (isLoading) return <TabSkeleton />;

  if (error || !data) {
    return (
      <Notice tone="error" actions={<Button onClick={() => void mutate()}>Try again</Button>}>
        The instructions could not be loaded.
      </Notice>
    );
  }

  if (editing) {
    return <InstructionsEditor agent={agent} current={data.hired.instructions} onDone={() => setEditing(false)} />;
  }

  return (
    <div className="tw:flex tw:flex-col tw:gap-4">
      <div className="tw:flex tw:items-center tw:gap-2">
        <p className="tw:min-w-0 tw:flex-1 tw:text-badge tw:text-dim">Hired {formatFull(data.hired.hiredAt)}</p>
        <Button onClick={() => setEditing(true)}>Edit</Button>
      </div>

      <p className="tw:select-text tw:whitespace-pre-wrap tw:text-body tw:leading-[1.6] tw:text-bright">{data.hired.instructions}</p>

      <p className="tw:text-note tw:leading-normal tw:text-dim">
        {agent.displayName} belongs to no project. It can search the web, keeps tasks in the tracker, and reads or
        writes your notes if Settings, under Docs, lets hired agents in. It cannot open or change a file in a
        project, and cannot start or reach a session.
      </p>

      <DismissAgent agent={agent} onDismissed={onDismissed} />
    </div>
  );
}

function InstructionsEditor({ agent, current, onDone }: { agent: Project; current: string; onDone: () => void }) {
  const [text, setText] = useState(current);
  const { trigger: save, isMutating: isSaving, error, reset } = useSaveInstructions(agent.id);

  const trimmed = text.trim();
  const canSave = trimmed.length > 0 && trimmed !== current && !isSaving;

  async function submit() {
    if (!canSave) return;
    try {
      await save(trimmed);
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
        maxLength={AGENT_INSTRUCTIONS_MAX_LENGTH}
        aria-label={`Instructions of ${agent.displayName}`}
        aria-invalid={error ? true : undefined}
        onChange={(event) => {
          setText(event.target.value);
          if (error) reset();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void submit();
        }}
        className={cn("tw:w-full tw:resize-y tw:rounded-control tw:border tw:bg-panel tw:px-2.5 tw:py-2 tw:text-title tw:leading-[1.55] tw:text-bright tw:outline-none",
          "tw:transition-colors tw:duration-[120ms] tw:focus:border-accent",
          error ? "tw:border-bad/60" : "tw:border-line",
        )}
      />

      <div className="tw:flex tw:items-center tw:gap-2">
        <span className="tw:text-label tw:tabular-nums tw:text-dim">
          {text.length} / {AGENT_INSTRUCTIONS_MAX_LENGTH}
        </span>
        <div className="tw:ml-auto tw:flex tw:gap-2">
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={!canSave} loading={isSaving}>
            Save
          </Button>
        </div>
      </div>

      {error && (
        <p role="alert" className="tw:select-text tw:text-note tw:text-bad">
          The instructions were not saved. {error.message}
        </p>
      )}
    </form>
  );
}

/** Letting an agent go takes two clicks, because it cannot be undone from here. */
function DismissAgent({ agent, onDismissed }: { agent: Project; onDismissed: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const { trigger: dismiss, isMutating, error } = useDismissAgent(agent.id);

  async function letGo() {
    try {
      await dismiss();
      onDismissed();
    } catch {
      // The reason is shown below.
    }
  }

  return (
    <section className="tw:mt-2 tw:flex tw:flex-col tw:gap-2 tw:border-t tw:border-line tw:pt-4">
      {confirming ? (
        <Notice
          tone="warn"
          actions={
            <>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                Keep
              </Button>
              <Button variant="danger" loading={isMutating} onClick={() => void letGo()}>
                Let go
              </Button>
            </>
          }
        >
          {agent.displayName} leaves the sidebar, and its chat goes with it. You can hire another under the same name later.
        </Notice>
      ) : (
        <Button variant="danger" className="tw:self-start" onClick={() => setConfirming(true)}>
          Let {agent.displayName} go
        </Button>
      )}

      {error && (
        <p role="alert" className="tw:text-note tw:text-bad">
          {error.message}
        </p>
      )}
    </section>
  );
}
