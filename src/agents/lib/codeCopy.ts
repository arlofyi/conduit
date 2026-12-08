/**
 * Puts a "Copy" button on every block of code in rendered Markdown.
 *
 * The Markdown arrives as a string of HTML that has already been sanitised
 * (lib/markdown.ts), and is drawn with innerHTML. So the button is added to
 * the string, and the click is caught by whoever listens for clicks in prose
 * (lib/useProseClicks.ts). The markup added here is ours alone: no part of it
 * comes from the text.
 */
export const COPY_CODE = "data-copy-code";

const BUTTON = `<button type="button" class="copy-code" ${COPY_CODE} aria-label="Copy this code">Copy</button>`;

export function addCopyButtons(html: string): string {
  return html.includes("<pre") ? html.replaceAll(/<pre(?=[\s>])([^>]*)>/g, `<pre$1>${BUTTON}`) : html;
}
