import { useWorkspace } from "@agents/features/workspace/useWorkspace";
import { connectionLine } from "./connectionWords";

/** One line above the composer while the engine cannot be reached (connectionWords.ts). */
export function ConnectionLine() {
  const line = connectionLine(useWorkspace().connection);
  if (line === null) return null;
  return (
    <p role="status" className="tw:mx-4 tw:mb-1 tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:px-3 tw:py-1.5 tw:text-note tw:leading-normal tw:text-mid">
      {line}
    </p>
  );
}
