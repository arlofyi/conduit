import { Textarea } from "@headlessui/react";
import { MESSAGE_MAX_LENGTH } from "@rooms/shared";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { ArrowUpIcon } from '@agents/components/Icons';
import { ImageIcon } from '@agents/components/RoomsIcons';
import { Spinner } from '@agents/components/ui';
import { cn } from '@agents/lib/cn';
import { AttachmentTray, DropHint } from "./AttachmentTray";
import { IMAGE_ACCEPT, type ImageAttachments } from "./useImageAttachments";
import { MentionMenu } from "./MentionMenu";
import type { MentionOption } from "./mentionQuery";
import { useMentionPicker } from "./useMentionPicker";

/** The input grows from one line to eight, then scrolls inside itself (R-UI-32). */
const MAX_LINES = 8;
const LINE_HEIGHT_PX = 15 * 1.55;

const NOBODY: readonly MentionOption[] = [];

interface ComposerBoxProps {
  text: string;
  onTextChange: (text: string) => void;
  /**
   * Sends the trimmed text, along with whatever pictures `images` holds.
   * Resolve when it is sent, reject to keep everything in the box.
   */
  onSend: (text: string) => Promise<unknown>;
  isSending: boolean;
  /** Why the last send failed, shown beneath the box (R-UI-31). */
  error?: Error | null;
  /** Called when you start typing again after a failed send. */
  onClearError?: () => void;
  placeholder: string;
  disabled?: boolean;
  /** Who can be tagged with "@" here. Leave out where tagging does nothing. */
  mentionable?: readonly MentionOption[];
  /** The commands a message starting with "/" can be here: a session's. Leave out where "/" means nothing. */
  commands?: readonly MentionOption[];
  /** Shown under the box, at its left: a control that belongs with what you send, such as a session's mode. */
  below?: ReactNode;
  /**
   * The pictures attached to this message. Pass it where pictures can be
   * sent, and the box takes them by button, by paste and by drop. Leave it
   * out where they cannot.
   */
  images?: ImageAttachments;
  /** Changes when the box should take focus again, such as on switching conversation. */
  focusKey: string;
}

/**
 * The text box you write in, wherever that is: a room, or a session. It owns
 * the keys (Enter sends, Shift+Enter starts a new line, R-UI-34), the growing
 * height, the "@" picker, and the taking in of pictures. What sending means
 * is the caller's business.
 */
export function ComposerBox({
  text,
  onTextChange,
  onSend,
  isSending,
  error = null,
  onClearError,
  placeholder,
  disabled = false,
  mentionable = NOBODY,
  commands = NOBODY,
  below,
  images,
  focusKey,
}: ComposerBoxProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  const [caret, setCaret] = useState(0);
  /** Where to put the caret after the next render, once inserted text is in the box. */
  const pendingCaret = useRef<number | null>(null);
  const menuId = useId();

  const insert = (nextText: string, nextCaret: number) => {
    pendingCaret.current = nextCaret;
    onTextChange(nextText);
    setCaret(nextCaret);
  };
  const mentions = useMentionPicker({ text, caret, options: mentionable, onInsert: insert });
  const slash = useMentionPicker({ text, caret, options: commands, onInsert: insert, trigger: "/" });
  // A message starts with "/" or it does not, so at most one of the two is open.
  const picker = slash.matches ? slash : mentions;

  const attached = images?.items ?? [];
  const canSend = (text.trim().length > 0 || attached.length > 0) && !isSending && !disabled;
  const canAttach = images !== undefined && !disabled;

  useAutoGrow(inputRef, text);
  useEffect(() => inputRef.current?.focus(), [focusKey]);
  useTypeToFocus(inputRef, disabled);

  useLayoutEffect(() => {
    if (pendingCaret.current === null) return;
    inputRef.current?.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [text]);

  async function submit() {
    if (!canSend) return;

    try {
      lastSent.set(focusKey, text.trim());
      await onSend(text.trim());
    } catch {
      // The caller shows why through `error`, and the text is still in the box.
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter while an input method is composing picks a candidate. It must do nothing else.
    if (event.nativeEvent.isComposing) return;

    if (picker.handleKey(event)) {
      event.preventDefault();
      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
      return;
    }

    // Up in an empty box brings back what you last sent here, to send again or to fix.
    const recalled = lastSent.get(focusKey);
    if (event.key === "ArrowUp" && text === "" && recalled) {
      event.preventDefault();
      insert(recalled, recalled.length);
      return;
    }

    if (event.key === "Escape") event.currentTarget.blur();
  }

  /** A paste that carries pictures attaches them. Any other paste is left to the text box. */
  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files);
    if (!canAttach || files.length === 0) return;

    event.preventDefault();
    images.add(files);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    if (!canAttach) return;

    event.preventDefault();
    setDraggingOver(false);
    images.add(Array.from(event.dataTransfer.files));
  }

  const activeOption = picker.matches?.[picker.highlighted];

  return (
    <div className="tw:shrink-0 tw:px-5 tw:pb-4 tw:pt-3">
      <div className="tw:relative tw:mx-auto tw:w-full tw:max-w-[720px]">
        {picker.matches && (
          <MentionMenu
            id={menuId}
            options={picker.matches}
            highlighted={picker.highlighted}
            onPick={picker.pick}
            trigger={slash.matches ? "/" : "@"}
          />
        )}

        <div
          onDragOver={(event) => {
            if (!canAttach) return;
            event.preventDefault();
            setDraggingOver(true);
          }}
          onDragLeave={() => setDraggingOver(false)}
          onDrop={onDrop}
          className={cn("tw:rounded-composer tw:border tw:bg-selection/40 tw:py-2 tw:pl-3.5 tw:pr-2",
            "tw:transition-[border-color,background-color,box-shadow] tw:duration-300",
            "tw:focus-within:border-accent tw:focus-within:bg-selection/60 tw:focus-within:shadow-composer",
            draggingOver ? "tw:border-accent tw:bg-accent-wash" : error ? "tw:border-bad/50" : "tw:border-line/60",
          )}
        >
          {images && <AttachmentTray images={images} />}
          {draggingOver && <DropHint />}

          <div className="tw:flex tw:items-end tw:gap-2">
            <Textarea
              ref={inputRef}
              rows={1}
              value={text}
              maxLength={MESSAGE_MAX_LENGTH}
              placeholder={placeholder}
              disabled={disabled}
              aria-label={placeholder}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "composer-error" : undefined}
              aria-controls={picker.matches ? menuId : undefined}
              aria-activedescendant={activeOption ? `${menuId}-${activeOption.handle}` : undefined}
              onChange={(event) => {
                onTextChange(event.target.value);
                setCaret(event.target.selectionStart);
                if (error) onClearError?.();
              }}
              onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              className="tw:min-w-0 tw:flex-1 tw:resize-none tw:bg-transparent tw:py-[5px] tw:text-composer tw:leading-[1.55] tw:text-bright tw:outline-none tw:placeholder:text-mid tw:disabled:cursor-not-allowed"
            />

            {images && (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  accept={IMAGE_ACCEPT}
                  multiple
                  hidden
                  onChange={(event) => {
                    images.add(Array.from(event.target.files ?? []));
                    // Cleared, so choosing the same file again is still a change.
                    event.target.value = "";
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  disabled={!canAttach}
                  aria-label="Attach pictures"
                  title="Attach pictures. You can also paste or drop them."
                  className="tw:group/attach tw:flex tw:size-[34px] tw:shrink-0 tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-full tw:text-mid tw:transition-[color,background-color,scale] tw:duration-150 tw:hover:bg-selection tw:hover:text-bright tw:active:scale-90 tw:disabled:cursor-not-allowed tw:disabled:opacity-50"
                >
                  <ImageIcon className="tw:transition-transform tw:duration-200 tw:ease-settle tw:group-hover/attach:-rotate-6 tw:group-hover/attach:scale-110" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => void submit()}
              disabled={!canSend}
              aria-label="Send"
              title="Send"
              className={cn(
                // The button grows into place when there is something to send, and gives under a press.
                "tw:flex tw:size-[34px] tw:shrink-0 tw:items-center tw:justify-center tw:rounded-full tw:transition-[color,background-color,box-shadow,scale] tw:duration-200 tw:ease-settle",
                canSend
                  ? "tw:cursor-pointer tw:bg-accent tw:text-panel tw:shadow-send tw:hover:scale-105 tw:hover:bg-accent-pressed tw:active:scale-90"
                  : "tw:scale-90 tw:bg-selection tw:text-mid",
              )}
            >
              {isSending ? <Spinner size={14} className="tw:text-mid" /> : <ArrowUpIcon size={15} />}
            </button>
          </div>
        </div>

        {below && <div className="tw:mt-1.5 tw:flex tw:items-center tw:px-1.5">{below}</div>}

        {images?.problem && (
          // Keyed by what it says, so a second refusal shakes its head again.
          <p key={images.problem} role="alert" className="tw:mt-1.5 tw:animate-nudge tw:select-text tw:px-3.5 tw:text-note tw:text-warn">
            {images.problem}
          </p>
        )}

        {error && (
          <p id="composer-error" role="alert" className="tw:mt-1.5 tw:select-text tw:px-3.5 tw:text-note tw:text-bad">
            Your message was not sent. {error.message}
          </p>
        )}
      </div>
    </div>
  );
}

/** What you last sent in each conversation, for as long as the app is open. Up in an empty box brings it back. */
const lastSent = new Map<string, string>();

/**
 * Typing with nothing in focus goes to the message box, as it does in any
 * chat: you should not have to click into the box to answer. Keys held with
 * Command or Control are shortcuts, and are left alone, as is anything typed
 * while a dialog or a menu is open.
 */
function useTypeToFocus(ref: React.RefObject<HTMLTextAreaElement | null>, disabled: boolean) {
  useEffect(() => {
    if (disabled) return;

    // The window's own event, not React's, which this file's other handlers take.
    function onKeyDown(event: globalThis.KeyboardEvent) {
      const printable = event.key.length === 1 && event.key !== " ";
      if (!printable || event.metaKey || event.ctrlKey || event.altKey) return;
      if (document.activeElement !== document.body) return;
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;

      // The box has focus by the time the key is typed, so the letter lands in it.
      ref.current?.focus();
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ref, disabled]);
}

/** Sizes the textarea to its content, up to MAX_LINES. */
function useAutoGrow(ref: React.RefObject<HTMLTextAreaElement | null>, text: string) {
  useLayoutEffect(() => {
    const input = ref.current;
    if (!input) return;

    const maxHeight = Math.round(MAX_LINES * LINE_HEIGHT_PX) + 10;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, maxHeight)}px`;
    input.style.overflowY = input.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [ref, text]);
}
