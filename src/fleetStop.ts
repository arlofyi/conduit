// src/fleetStop.ts -- the words of the "may this session be stopped?" question an
// orchestrator's `fleet_stop` raises (`conductor-confirm`, fleet.rs), and what to say when
// the answer arrived too late. Pure, so the wording is tested without the window.

export interface StopRequest {
  /** Who asked. Absent from a build before the field existed: read as the Conductor. */
  by?: string;
  name: string;
  branch: string;
  dirty: boolean;
  /** How long Rust waits for the answer before taking it as "no". */
  timeoutSecs?: number;
}

/** "The Lead" or "The Conductor". An unknown value is the Conductor, the older of the two. */
export function stopAsker(by: string | undefined): string {
  return by === "lead" ? "The Lead" : "The Conductor";
}

/** The question. It says what a stop does (the process ends, files stay, the session can
 *  be started again) and how long the question stays open. */
export function stopConfirmMessage(r: StopRequest): string {
  const where = r.branch ? ` (${r.branch})` : "";
  const head = `${stopAsker(r.by)} wants to stop "${r.name}"${where}.`;
  const body = r.dirty
    ? "It has uncommitted changes. Those stay on disk, but its running process will be ended."
    : "Its running process will be ended.";
  const tail = "You can start the session again from the sidebar.";
  const wait = r.timeoutSecs
    ? ` This question is answered "no" after ${r.timeoutSecs} seconds.`
    : "";
  return `${head}\n\n${body} ${tail}${wait}\n\nAllow?`;
}

/** What to tell the person once their answer has been sent. `delivered` is Rust's word on
 *  whether the request was still waiting. A "yes" that arrived too late stopped nothing
 *  and must say so; a late "no" changes nothing and needs no words. */
export function lateAnswerNotice(
  r: Pick<StopRequest, "name" | "by">,
  approved: boolean,
  delivered: boolean,
): string | null {
  if (delivered || !approved) return null;
  return `"${r.name}" was not stopped: the request had already timed out. Ask ${stopAsker(r.by).replace(/^The /, "the ")} again, or stop it from the sidebar.`;
}
