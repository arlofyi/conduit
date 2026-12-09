import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ChatRows } from "../components/SessionChat";
import { Button } from "../components/ui";
import { CloseIcon } from "../components/Icons";
import { groupTools, type TranscriptItem } from "../chatItems";
import { handleRichClick } from "../richContent";
import { sessionBases } from "../fileOpen";
import { agentMeta, type AgentId } from "../agents";
import { SessionReply } from "./SessionReply";
import { Who } from "./NowParts";
import { openSession } from "./nowActions";
import type { SessionTail } from "./useLastWords";

/** How much of the conversation a peek shows. */
const PEEK_ITEMS = 60;

export interface PeekTarget {
  projectId: string;
  projectName: string;
  projectColor: string | null;
  sessionId: string;
  sessionName: string;
  agent: string;
  status: string | undefined;
  asleep: boolean;
  /** Why text must not be sent to it right now (a menu is on its screen), or undefined. */
  noReply?: string;
}

/**
 * The end of one session's conversation, in a panel over the page. It reads the tail of
 * the transcript (Claude only) and draws it with the rich session view's own rows; it
 * mounts no terminal, so opening and closing it costs the session nothing. It reads once
 * when opened and again when that session reports something, never on a timer.
 */
export function SessionPeek({ target, onClose }: { target: PeekTarget; onClose: () => void }) {
  const claude = target.agent === "claude";
  const [tail, setTail] = useState<SessionTail<TranscriptItem> | null>(null);
  const [failed, setFailed] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const { sessionId } = target;

  useEffect(() => {
    if (!claude) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      invoke<SessionTail<TranscriptItem>>("session_tail", { sessionId, limit: PEEK_ITEMS })
        .then((t) => alive && (setTail(t), setFailed(false)))
        .catch(() => alive && setFailed(true));
    };
    read();
    // The transcript is written a moment after the hook fires; one read per burst.
    const unlisten = listen<{ session: string }>("hook", ({ payload }) => {
      if (payload.session !== sessionId) return;
      clearTimeout(timer);
      timer = setTimeout(read, 600);
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      void unlisten.then((off) => off());
    };
  }, [sessionId, claude]);

  const rows = useMemo(() => (tail ? groupTools(tail.items) : []), [tail]);

  // The newest words are what a peek is for: keep the end in view as it grows.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [rows]);

  useEffect(() => {
    panel.current?.focus();
  }, []);

  const open = () => {
    onClose();
    openSession(target.projectId, sessionId);
  };

  return (
    <div
      className="now-peek-scrim tw:absolute tw:inset-0 tw:z-20 tw:flex tw:justify-end tw:bg-scrim tw:animate-fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={`${target.sessionName}: the end of its conversation`}
        tabIndex={-1}
        data-now-peek
        className="tw:flex tw:h-full tw:w-[min(560px,100%)] tw:flex-col tw:border-l tw:border-line-strong tw:bg-panel tw:outline-none"
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          // Escape in the reply box leaves the box first; a second one closes the panel.
          if ((e.target as HTMLElement).matches("textarea")) return panel.current?.focus();
          onClose();
        }}
      >
        <header className="tw:flex tw:h-11 tw:shrink-0 tw:items-center tw:gap-2 tw:border-b tw:border-line tw:pl-4 tw:pr-2">
          <Who
            projectId={target.projectId}
            projectName={target.projectName}
            projectColor={target.projectColor}
            agent={target.agent}
            sessionName={target.sessionName}
            status={target.status}
            loaded={!target.asleep}
          />
          <span className="tw:ml-auto tw:flex tw:shrink-0 tw:items-center tw:gap-1">
            <Button variant="secondary" size="sm" onClick={open}>
              Open
            </Button>
            <button
              type="button"
              aria-label="Close"
              title="Close (Esc)"
              className="tw:inline-flex tw:size-7 tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-control tw:text-dim tw:hover:bg-selection tw:hover:text-bright tw:focus-visible:outline-2 tw:focus-visible:outline-accent"
              onClick={onClose}
            >
              <CloseIcon size={12} />
            </button>
          </span>
        </header>

        {claude ? (
          <div className="tw:relative tw:min-h-0 tw:flex-1">
            <div className="chat-pane">
              <div
                ref={scroller}
                className="hq-scroll"
                onClick={(e) => {
                  const where = sessionBases(sessionId);
                  handleRichClick(e, { projectId: where?.projectId, bases: where?.bases });
                }}
              >
                <div className="hq-column">
                  {tail === null ? (
                    <p className="tw:m-0 tw:py-6 tw:text-note tw:text-mid">
                      {failed ? "The conversation could not be read." : "Reading the conversation…"}
                    </p>
                  ) : rows.length === 0 ? (
                    <p className="tw:m-0 tw:py-6 tw:text-note tw:text-mid">Nothing has been said in this conversation yet.</p>
                  ) : (
                    <>
                      {tail.earlier && (
                        <p className="tw:m-0 tw:pb-3 tw:text-label tw:text-dim">
                          Only the end is shown. Open the session for everything before it.
                        </p>
                      )}
                      <ChatRows rows={rows} />
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="tw:flex tw:min-h-0 tw:flex-1 tw:flex-col tw:items-start tw:gap-3 tw:p-4">
            <p className="tw:m-0 tw:text-ui tw:leading-relaxed tw:text-mid">
              Conduit reads conversations only for Claude Code. A {agentMeta(target.agent as AgentId).label} session's
              conversation can be read in its terminal.
            </p>
            <Button variant="primary" size="md" onClick={open}>
              Open the session
            </Button>
          </div>
        )}

        <footer className="tw:shrink-0 tw:border-t tw:border-line tw:p-3">
          {target.noReply ? (
            <p className="tw:m-0 tw:text-note tw:leading-relaxed tw:text-mid">{target.noReply}</p>
          ) : (
            <SessionReply sessionId={sessionId} sessionName={target.sessionName} asleep={target.asleep} />
          )}
        </footer>
      </div>
    </div>
  );
}
