/**
 * What the centre column is showing. Exactly one thing at a time.
 *
 *   channel  a common room, like #projects
 *   room     a project room: your chat with one project's lead
 *   project  the watch view: a project's Conduit sessions and what they are doing
 *   work     the tracker: every task, with one of them opened beside the rest
 *   now      what every agent is doing, sorted by what it asks of you
 *   docs     the pages you and your agents keep: all of them, or one opened to read and write
 */
export type View =
  | { kind: "channel"; channelId: string }
  | { kind: "room"; conversationId: string }
  | { kind: "project"; projectId: string; sessionId: string | null }
  | { kind: "work"; taskId: string | null }
  | { kind: "now" }
  | { kind: "docs"; docId: string | null };

/** A view as a short string, for remembering it between launches. */
export function encodeView(view: View): string {
  switch (view.kind) {
    case "channel":
      return `channel:${view.channelId}`;
    case "room":
      return `room:${view.conversationId}`;
    case "project":
      return view.sessionId ? `project:${view.projectId}/${view.sessionId}` : `project:${view.projectId}`;
    case "work":
      return view.taskId ? `work:${view.taskId}` : "work";
    case "now":
      return "now";
    case "docs":
      return view.docId ? `docs:${view.docId}` : "docs";
  }
}

export function decodeView(encoded: string | null | undefined): View | null {
  if (!encoded) return null;
  if (encoded === "work") return { kind: "work", taskId: null };
  if (encoded === "now") return { kind: "now" };
  if (encoded === "docs") return { kind: "docs", docId: null };

  const separator = encoded.indexOf(":");
  const kind = encoded.slice(0, separator);
  const rest = encoded.slice(separator + 1);
  if (separator === -1 || rest.length === 0) return null;

  switch (kind) {
    case "channel":
      return { kind, channelId: rest };
    case "room":
      return { kind, conversationId: rest };
    case "project": {
      const [projectId, sessionId] = rest.split("/");
      return projectId ? { kind, projectId, sessionId: sessionId || null } : null;
    }
    case "work":
      return { kind, taskId: rest };
    case "docs":
      return { kind, docId: rest };
    default:
      return null;
  }
}
