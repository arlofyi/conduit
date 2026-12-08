import { LeadPanel } from "../components/LeadPanel";

/** Route `/lead/<projectId>`: a project's Lead. Keyed by project, so one project's Lead
 *  never shows under another's name. */
export function LeadPage({ projectId }: { projectId: string }) {
  return <LeadPanel key={projectId} projectId={projectId} />;
}
