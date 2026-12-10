import { DialogTitle, Textarea } from "@headlessui/react";
import { BRIEF_EDIT_MAX_CHARS, BRIEF_NOTES_MAX_CHARS, type Brief, type Project } from "@rooms/shared";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRefreshBrief, useSaveBrief, useSaveBriefNotes } from "@agents/api/mutations";
import { useBrief } from "@agents/api/queries";
import { CloseIcon } from "@agents/components/Icons";
import { Button, IconButton, ModalShell, Notice, Skeleton, Spinner } from "@agents/components/ui";
import { cn } from "@agents/lib/cn";
import { renderMarkdown } from "@agents/lib/markdown";
import { formatFull } from "@agents/lib/time";

interface BriefDialogProps {
  open: boolean;
  onClose: () => void;
  project: Project;
}

/**
 * A Lead's brief, from its chat: what it knows about its project before it looks at the
 * repo. Two parts. "From you" is the person's own, read beside the brief and never touched
 * by a rewrite. The Lead's part is drawn as it wrote it; the person may edit it, or have
 * the Lead write it again from the repo.
 *
 * Closing with unsaved text is refused (the box stays open and says so), because a click
 * outside a dialog is easy to make and a typed paragraph is not.
 */
export function BriefDialog({ open, onClose, project }: BriefDialogProps) {
  const { data, error, isLoading, mutate } = useBrief(open ? project.id : null);
  const [notesDirty, setNotesDirty] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [held, setHeld] = useState(false);

  const dirty = notesDirty || (editing !== null && editing !== (data?.brief?.body ?? ""));
  const onNotesDirty = useCallback((next: boolean) => setNotesDirty(next), []);

  // Once nothing is left unsaved, the warning has nothing to warn about.
  useEffect(() => {
    if (!dirty) setHeld(false);
  }, [dirty]);

  function close() {
    if (dirty) {
      setHeld(true);
      return;
    }
    setEditing(null);
    setHeld(false);
    onClose();
  }

  function discard() {
    setNotesDirty(false);
    setEditing(null);
    setHeld(false);
    onClose();
  }

  return (
    <ModalShell open={open} onClose={close} size="task" label={`${project.displayName}'s brief`}>
      <header className="tw:flex tw:items-start tw:gap-3 tw:border-b tw:border-line tw:pb-3 tw:pl-[22px] tw:pr-3 tw:pt-[18px]">
        <div className="tw:min-w-0 tw:flex-1 tw:pt-1">
          <DialogTitle className="tw:text-heading tw:font-semibold tw:text-bright">What the Lead knows</DialogTitle>
          <p className="tw:mt-0.5 tw:text-note tw:text-dim">
            {project.displayName}'s Lead starts every reply from this. Tell it what the repo does not show.
          </p>
        </div>
        <IconButton label="Close" onClick={close}>
          <CloseIcon size={13} />
        </IconButton>
      </header>

      <div className="tw:min-h-0 tw:flex-1 tw:overflow-y-auto tw:px-[22px] tw:py-4">
        {held && (
          <div className="tw:mb-4">
            <Notice tone="warn" actions={<Button onClick={discard}>Discard and close</Button>}>
              You have changes that are not saved. Save them, or discard them to close.
            </Notice>
          </div>
        )}

        {isLoading && !data ? (
          <LoadingBody />
        ) : error && !data ? (
          <Notice tone="error" actions={<Button onClick={() => void mutate()}>Try again</Button>}>
            The brief could not be loaded.
          </Notice>
        ) : (
          <div className="tw:flex tw:flex-col tw:gap-7">
            <NotesSection
              project={project}
              saved={data?.notes?.body ?? ""}
              savedAt={data?.notes?.body ? data.notes.writtenAt : null}
              onDirty={onNotesDirty}
            />
            <LeadSection
              project={project}
              brief={data?.brief ?? null}
              refreshing={data?.refreshing === true}
              refreshFailed={data?.refreshFailed ?? null}
              editing={editing}
              setEditing={setEditing}
            />
          </div>
        )}
      </div>
    </ModalShell>
  );
}

const FIELD =
  "tw:w-full tw:resize-y tw:rounded-control tw:border tw:bg-panel tw:px-2.5 tw:py-2 tw:text-title tw:leading-[1.55] tw:text-bright tw:outline-none tw:transition-colors tw:duration-[120ms] tw:focus:border-accent";

function SectionHead({ title, detail, children }: { title: string; detail: string; children?: ReactNode }) {
  return (
    <div className="tw:mb-2 tw:flex tw:items-end tw:gap-3">
      <div className="tw:min-w-0 tw:flex-1">
        <h3 className="tw:text-ui tw:font-semibold tw:text-bright">{title}</h3>
        <p className="tw:mt-0.5 tw:text-note tw:leading-normal tw:text-dim">{detail}</p>
      </div>
      {children}
    </div>
  );
}

/** What the person tells the Lead. Always editable; empty is allowed and clears it. */
function NotesSection({
  project,
  saved,
  savedAt,
  onDirty,
}: {
  project: Project;
  saved: string;
  savedAt: string | null;
  onDirty: (dirty: boolean) => void;
}) {
  const [text, setText] = useState(saved);
  const { trigger: save, isMutating: saving, error, reset } = useSaveBriefNotes(project.id);
  const dirty = text.trim() !== saved.trim();

  // A save elsewhere (another window) moves the saved text; follow it while nothing is typed here.
  useEffect(() => {
    if (!dirty) setText(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);

  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  async function submit() {
    if (!dirty || saving) return;
    try {
      await save(text.trim());
    } catch {
      // The reason is under the box, and the text is still in it.
    }
  }

  return (
    <section>
      <SectionHead
        title="From you"
        detail="The Lead reads this beside its brief, and it wins where they disagree. Rewriting the brief never changes it."
      />
      <Textarea
        value={text}
        rows={6}
        maxLength={BRIEF_NOTES_MAX_CHARS}
        placeholder="For example: Jev, TypeSafe AI's classifier, labels every post. When its confidence is below 0.8, Sonnet takes over."
        aria-label={`What you tell ${project.displayName}'s Lead`}
        aria-invalid={error ? true : undefined}
        onChange={(event) => {
          setText(event.target.value);
          if (error) reset();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void submit();
        }}
        className={cn(FIELD, error ? "tw:border-bad/60" : "tw:border-line")}
      />
      <div className="tw:mt-2 tw:flex tw:items-center tw:gap-2">
        <span className="tw:text-label tw:tabular-nums tw:text-dim">
          {savedAt && !dirty ? `Saved ${formatFull(savedAt)}` : `${text.length} / ${BRIEF_NOTES_MAX_CHARS}`}
        </span>
        <div className="tw:ml-auto tw:flex tw:gap-2">
          {dirty && (
            <Button variant="ghost" onClick={() => setText(saved)}>
              Undo changes
            </Button>
          )}
          <Button variant="primary" disabled={!dirty} loading={saving} onClick={() => void submit()}>
            Save
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="tw:mt-1 tw:select-text tw:text-note tw:text-bad">
          It was not saved. {error.message}
        </p>
      )}
    </section>
  );
}

/** The Lead's own brief: read, edited as plain text, or written again from the repo. */
function LeadSection({
  project,
  brief,
  refreshing,
  refreshFailed,
  editing,
  setEditing,
}: {
  project: Project;
  brief: Brief | null;
  refreshing: boolean;
  refreshFailed: string | null;
  editing: string | null;
  setEditing: (text: string | null) => void;
}) {
  const html = useMemo(() => (brief ? renderMarkdown(brief.body) : ""), [brief]);
  const { trigger: save, isMutating: saving, error: saveError, reset } = useSaveBrief(project.id);
  const { trigger: refresh, isMutating: starting, error: refreshError } = useRefreshBrief(project.id);
  const busy = refreshing || starting;

  async function submit() {
    if (editing === null || !editing.trim() || saving) return;
    try {
      await save(editing.trim());
      setEditing(null);
    } catch {
      // Shown under the box; the text stays.
    }
  }

  const detail = brief
    ? `Version ${brief.version}, written by ${brief.writtenBy === "user" ? "you" : "the Lead"}, ${formatFull(brief.writtenAt)}. ` +
      "The Lead rewrites it from the repo when enough has changed; your edits are kept unless the repo shows they no longer hold."
    : "The Lead writes it by reading the repo, the first time it is needed.";

  return (
    <section>
      <SectionHead title="The Lead's brief" detail={detail}>
        {editing === null && (
          <div className="tw:flex tw:shrink-0 tw:gap-2">
            {brief && (
              <Button onClick={() => setEditing(brief.body)} disabled={busy}>
                Edit
              </Button>
            )}
            <Button
              onClick={() => void refresh().catch(() => undefined)}
              disabled={busy}
              loading={starting}
              title="Have the Lead read the repo and write its brief again"
            >
              {brief ? "Rewrite from the repo" : "Write it now"}
            </Button>
          </div>
        )}
      </SectionHead>

      {busy && (
        <p role="status" className="tw:mb-3 tw:flex tw:items-center tw:gap-2 tw:text-title tw:text-mid">
          <Spinner size={12} />
          The Lead is reading the repo and writing its brief. This takes about a minute; you can close this.
        </p>
      )}

      {!busy && (refreshError || refreshFailed) && (
        <div className="tw:mb-3">
          <Notice tone="error">
            The brief was not rewritten. {refreshError?.message ?? refreshFailed}
          </Notice>
        </div>
      )}

      {editing !== null ? (
        <div className="tw:flex tw:flex-col tw:gap-2">
          <Textarea
            autoFocus
            value={editing}
            rows={18}
            maxLength={BRIEF_EDIT_MAX_CHARS}
            aria-label={`${project.displayName}'s brief`}
            aria-invalid={saveError ? true : undefined}
            onChange={(event) => {
              setEditing(event.target.value);
              if (saveError) reset();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void submit();
            }}
            className={cn(FIELD, "tw:font-mono tw:text-note", saveError ? "tw:border-bad/60" : "tw:border-line")}
          />
          <div className="tw:flex tw:items-center tw:gap-2">
            <span className="tw:text-label tw:tabular-nums tw:text-dim">
              {editing.length} / {BRIEF_EDIT_MAX_CHARS}
            </span>
            <div className="tw:ml-auto tw:flex tw:gap-2">
              <Button variant="ghost" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={!editing.trim() || editing === brief?.body} loading={saving} onClick={() => void submit()}>
                Save
              </Button>
            </div>
          </div>
          {saveError && (
            <p role="alert" className="tw:select-text tw:text-note tw:text-bad">
              The brief was not saved. {saveError.message}
            </p>
          )}
        </div>
      ) : brief ? (
        // Safe: renderMarkdown sanitizes against an allowlist (lib/markdown.ts).
        <div className="prose tw:select-text" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        !busy && <p className="tw:text-title tw:text-mid">No brief yet.</p>
      )}
    </section>
  );
}

function LoadingBody() {
  return (
    <div className="tw:flex tw:flex-col tw:gap-2.5" aria-hidden>
      <Skeleton className="tw:h-3 tw:w-2/5" />
      <Skeleton className="tw:h-2.5 tw:w-full" />
      <Skeleton className="tw:h-2.5 tw:w-11/12" />
      <Skeleton className="tw:h-2.5 tw:w-3/5" />
    </div>
  );
}
