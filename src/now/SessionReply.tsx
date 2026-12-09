import { memo, useEffect, useRef, useState } from "react";
import { Button } from "../components/ui";
import { sendToSession, startSession, type SendResult } from "./nowActions";

/** A draft outlives the row it was typed in: a session moving from "Needs you" to
 *  "Working" remounts its card, and the words must not vanish with it. Runtime only. */
const drafts = new Map<string, string>();

type Phase =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "sent"; started: boolean }
  | { kind: "refused"; reason: string; canStart: boolean };

/**
 * Write to a session from the Now page. Enter sends, Shift+Enter is a new line, Escape
 * leaves the field. What "send" does is decided in `nowList.replyPlan`; this only shows
 * the outcome, and a message that was not delivered stays in the box.
 */
export const SessionReply = memo(function SessionReply({
  sessionId,
  sessionName,
  asleep = false,
  autoFocus = false,
  onSent,
}: {
  sessionId: string;
  sessionName: string;
  /** The session has no process; a Claude one is started with the message. */
  asleep?: boolean;
  autoFocus?: boolean;
  onSent?: () => void;
}) {
  const [text, setText] = useState(() => drafts.get(sessionId) ?? "");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const field = useRef<HTMLTextAreaElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const change = (value: string) => {
    setText(value);
    if (value) drafts.set(sessionId, value);
    else drafts.delete(sessionId);
    if (phase.kind !== "idle" && phase.kind !== "sending") setPhase({ kind: "idle" });
  };

  const send = async () => {
    const message = text.trim();
    if (!message || phase.kind === "sending") return;
    setPhase({ kind: "sending" });
    const result: SendResult = await sendToSession(sessionId, message);
    if (result.ok) drafts.delete(sessionId);
    if (!alive.current) return;
    if (result.ok) {
      setText("");
      setPhase({ kind: "sent", started: result.started });
      onSent?.();
    } else {
      setPhase({ kind: "refused", reason: result.reason, canStart: result.canStart });
    }
  };

  const busy = phase.kind === "sending";
  return (
    <div className="tw:flex tw:flex-col tw:gap-1.5">
      <div className="tw:flex tw:items-end tw:gap-2">
        <textarea
          ref={field}
          data-now-reply
          rows={1}
          autoFocus={autoFocus}
          value={text}
          disabled={busy}
          aria-label={`Message to ${sessionName}`}
          placeholder={asleep ? "Message (starts the session)" : "Message"}
          className="now-reply tw:min-h-[30px] tw:max-h-[120px] tw:min-w-0 tw:flex-1 tw:resize-none tw:rounded-control tw:border tw:border-line tw:bg-panel tw:px-2.5 tw:py-1.5 tw:font-sans tw:text-ui tw:leading-snug tw:text-bright tw:outline-none tw:placeholder:text-dim tw:focus:border-accent"
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <Button variant="primary" size="md" disabled={busy || !text.trim()} onClick={() => void send()}>
          {busy ? "Sending" : asleep ? "Start and send" : "Send"}
        </Button>
      </div>
      {phase.kind === "sent" && (
        <p role="status" className="tw:m-0 tw:text-label tw:text-mid">
          {phase.started ? `Starting ${sessionName} with your message as its first prompt.` : `Sent to ${sessionName}.`}
        </p>
      )}
      {phase.kind === "refused" && (
        <p role="alert" className="tw:m-0 tw:flex tw:flex-wrap tw:items-center tw:gap-2 tw:text-label tw:text-warn">
          <span className="tw:min-w-0">Not sent. {phase.reason}</span>
          {phase.canStart && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void startSession(sessionId);
                setPhase({ kind: "idle" });
              }}
            >
              Start it
            </Button>
          )}
        </p>
      )}
    </div>
  );
});
