import { useMemo } from "react";
import { cn } from "@agents/lib/cn";
import { addCopyButtons } from "@agents/lib/codeCopy";
import { renderMarkdown, splitInsights } from "@agents/lib/markdown";

/**
 * Markdown as an agent wrote it, drawn as prose. An `★ Insight` block, which
 * Claude writes between two rules of dashes, is drawn as a card of its own
 * instead of as the rules it arrived with.
 */
interface MarkdownProps {
  text: string;
  /** Gives paragraphs, lists and tables more air, for long answers. */
  roomy?: boolean;
  className?: string;
}

export function Markdown({ text, roomy = false, className }: MarkdownProps) {
  const segments = useMemo(
    () => splitInsights(text).map((segment) => ({ kind: segment.kind, html: addCopyButtons(renderMarkdown(segment.text)) })),
    [text],
  );

  const prose = cn("prose", roomy && "prose-roomy");

  return (
    <div className={cn("tw:flex tw:flex-col", roomy ? "tw:gap-4" : "tw:gap-2", className)}>
      {segments.map((segment, index) =>
        segment.kind === "insight" ? (
          <aside
            key={index}
            className={cn("tw:rounded-card tw:border tw:border-accent-line tw:bg-accent-wash", roomy ? "tw:px-4 tw:py-3" : "tw:px-3 tw:py-2")}
          >
            <p className={cn("tw:text-label tw:font-medium tw:text-accent", roomy ? "tw:mb-2" : "tw:mb-1")}>★ Insight</p>
            {/* Safe: renderMarkdown sanitizes against an allowlist (lib/markdown.ts). */}
            <div className={prose} dangerouslySetInnerHTML={{ __html: segment.html }} />
          </aside>
        ) : (
          <div key={index} className={prose} dangerouslySetInnerHTML={{ __html: segment.html }} />
        ),
      )}
    </div>
  );
}
