/**
 * Who opens a file name tapped inside rendered agent text. `AssistantMarkdown` is memoized on
 * its text alone, so the handler arrives by context, not by prop; with no provider (the
 * general chat, a private session) file names render as plain text.
 */
import { createContext, useContext } from "react";

export const FileLinkContext = createContext<((token: string) => void) | null>(null);

export function useFileLink(): ((token: string) => void) | null {
  return useContext(FileLinkContext);
}
