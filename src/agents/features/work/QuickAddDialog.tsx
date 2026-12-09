import { Dialog, DialogBackdrop, DialogPanel } from "@headlessui/react";
import type { CreateTaskRequest } from "@rooms/shared";
import type { KeyboardEvent } from "react";
import { DIALOG_SCRIM, DIALOG_SURFACE, Kbd, PickerPanel, Spinner } from "@agents/components/ui";
import { cn } from "@agents/lib/cn";
import { groupKeyOf, patchForGroup } from "./arrange";
import { FIELD_PLACEHOLDERS, fieldOptions } from "./fields";
import { QuickTokens } from "./QuickTokens";
import { useQuickLine } from "./useQuickLine";
import { useWork, type QuickField } from "./useWork";

function Palette({ open, onClose, width, children }: { open: boolean; onClose: () => void; width: string; children: React.ReactNode }) {
  return (
    <Dialog open={open} onClose={onClose} className="tw:relative tw:z-50">
      <DialogBackdrop transition className={DIALOG_SCRIM} />
      <div className="tw:fixed tw:inset-0 tw:flex tw:items-start tw:justify-center tw:p-6 tw:pt-[16vh]">
        <DialogPanel transition className={cn("tw:w-full tw:overflow-hidden", DIALOG_SURFACE, width)}>
          {children}
        </DialogPanel>
      </div>
    </Dialog>
  );
}

interface QuickAddProps {
  /** What the new task already is, from where the box was opened. Null while the box is closed. */
  preset: Partial<CreateTaskRequest> | null;
  onClose: () => void;
}

/**
 * The quick-add box: one line, read as you type. Enter makes the task and
 * closes. Cmd+Enter makes it and stays, for writing several in a row.
 */
export function QuickAdd({ preset, onClose }: QuickAddProps) {
  return (
    <Palette open={preset !== null} onClose={onClose} width="tw:max-w-[560px]">
      {/* Mounted only while open, so every opening starts with an empty line. */}
      {preset && <QuickAddLine preset={preset} onClose={onClose} />}
    </Palette>
  );
}

function QuickAddLine({ preset, onClose }: { preset: Partial<CreateTaskRequest>; onClose: () => void }) {
  const { line, setLine, parsed, saving, submit } = useQuickLine(preset);
  const { focus } = useWork();

  async function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    event.preventDefault();

    const stay = event.metaKey || event.ctrlKey;
    const task = await submit();
    if (!task) return;

    focus(task.id);
    if (!stay) onClose();
  }

  return (
    <>
      <div className="tw:flex tw:items-center tw:gap-2 tw:border-b tw:border-line tw:px-4">
        <input
          autoFocus
          value={line}
          onChange={(event) => setLine(event.target.value)}
          onKeyDown={(event) => void onKeyDown(event)}
          placeholder="What needs doing?"
          aria-label="New task"
          className="tw:min-w-0 tw:flex-1 tw:bg-transparent tw:py-3 tw:text-title tw:text-bright tw:outline-none tw:placeholder:text-dim"
        />
        {saving && <Spinner size={13} />}
      </div>

      <div className="tw:flex tw:min-h-[38px] tw:flex-wrap tw:items-center tw:gap-x-3 tw:gap-y-1.5 tw:px-4 tw:py-2">
        {parsed.tokens.length + parsed.unknown.length > 0 ? (
          <QuickTokens parsed={parsed} />
        ) : (
          <p className="tw:text-label tw:text-dim">
            Add <span className="tw:text-mid">!high</span> <span className="tw:text-mid">@cto</span>{" "}
            <span className="tw:text-mid">#project</span> <span className="tw:text-mid">due:fri</span>{" "}
            <span className="tw:text-mid">+label</span> anywhere in the line.
          </p>
        )}
        <p className="tw:ml-auto tw:flex tw:shrink-0 tw:items-center tw:gap-1.5 tw:text-label tw:text-dim">
          <Kbd>↵</Kbd> add <Kbd>⌘↵</Kbd> add another
        </p>
      </div>
    </>
  );
}

interface QuickSetProps {
  /** Which task, and which of its properties. Null while closed. */
  target: { taskId: string; field: QuickField } | null;
  onClose: () => void;
}

/** A property picker opened from the keyboard, for the card the keyboard is on. */
export function QuickSet({ target, onClose }: QuickSetProps) {
  const { taskOf, people, act } = useWork();
  const task = target && taskOf(target.taskId);

  return (
    <Palette open={Boolean(task)} onClose={onClose} width="tw:max-w-[300px]">
      {task && target && (
        <>
          <p className="tw:truncate tw:px-2.5 tw:pt-2 tw:text-label tw:text-dim">{task.title}</p>
          <PickerPanel
            placeholder={FIELD_PLACEHOLDERS[target.field]}
            options={fieldOptions(target.field, people)}
            selected={[groupKeyOf(task, target.field)]}
            onPick={(value) => {
              void act.update(task.id, patchForGroup(target.field, value));
              onClose();
            }}
          />
        </>
      )}
    </Palette>
  );
}
