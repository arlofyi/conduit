import type { Message } from "@rooms/shared";
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLiveText } from '@agents/api/liveText';
import { useKnownHandles } from '@agents/features/workspace/useKnownHandles';
import { cn } from '@agents/lib/cn';
import { addCopyButtons } from '@agents/lib/codeCopy';
import { renderMarkdown } from '@agents/lib/markdown';
import { addMentionPills } from '@agents/lib/mentionPills';
import { addTaskPills } from '@agents/lib/taskPills';

/** A body taller than this many rendered lines is clipped (R-UI-25). */
const CLIP_LINES = 20;
const LINE_HEIGHT_PX = 14 * 1.6;
const CLIP_HEIGHT_PX = Math.round(CLIP_LINES * LINE_HEIGHT_PX);

/** Bodies you expanded stay expanded until the app is closed. */
const expanded = new Set<string>();

/** Empty task map for Conduit (no tasks here, cut from Rooms) */
const EMPTY_TASK_IDS = new Map<number, string>();

/**
 * The text of one message, as rendered Markdown.
 *
 * While a reply streams, its text comes from the live store rather than the
 * messages cache, so only this component re-renders as it grows. Parsing
 * Markdown on every keystroke-sized piece would be wasteful, so the parse
 * runs on a deferred copy and React drops intermediate ones when it is busy.
 */
export function MessageBody({ message }: { message: Message }) {
  const text = useLiveText(message.id, message.body);
  const deferredText = useDeferredValue(text);
  const knownHandles = useKnownHandles();
  // In two steps, so a mention changing somewhere redraws the pills without parsing every message again.
  const parsed = useMemo(() => addCopyButtons(renderMarkdown(deferredText)), [deferredText]);
  const html = useMemo(() => addTaskPills(addMentionPills(parsed, knownHandles), EMPTY_TASK_IDS), [parsed, knownHandles]);

  const isStreaming = message.status === "streaming";
  const { ref, overflows, isExpanded, expand } = useClip(message.id, html, isStreaming);

  if (text.length === 0) return null;

  return (
    <div>
      <div
        ref={ref}
        className={cn("prose", overflows && !isExpanded && "tw:overflow-hidden")}
        style={overflows && !isExpanded ? { maxHeight: CLIP_HEIGHT_PX } : undefined}
        // Safe: renderMarkdown sanitizes against an allowlist, and the pills add only text in a span.
        dangerouslySetInnerHTML={{ __html: html }}
      />

      {overflows && !isExpanded && (
        <button
          type="button"
          onClick={expand}
          className="tw:mt-1 tw:cursor-pointer tw:text-note tw:text-mid tw:hover:text-bright"
        >
          Show more
        </button>
      )}
    </div>
  );
}

/** Measures the rendered body and reports whether it is tall enough to clip. */
function useClip(messageId: string, html: string, isStreaming: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [isExpanded, setExpanded] = useState(() => expanded.has(messageId));

  useLayoutEffect(() => {
    // A reply being written is never clipped: you are reading it as it arrives.
    if (isStreaming || !ref.current) return setOverflows(false);
    setOverflows(ref.current.scrollHeight > CLIP_HEIGHT_PX + LINE_HEIGHT_PX);
  }, [html, isStreaming]);

  const expand = () => {
    expanded.add(messageId);
    setExpanded(true);
  };

  return { ref, overflows, isExpanded, expand };
}
