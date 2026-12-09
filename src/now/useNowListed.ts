import { useMemo } from "react";
import { useRoute } from "../router/useRoute";
import { useVisibleProjects } from "../hooks/useVisibleProjects";
import { heldOwner } from "../nowList";

/**
 * Who draws a held question, a held permission or a proposal right now: the Now page's
 * own card, or the app's floating dock. The rule is `heldOwner` (pure, tested); this
 * supplies the route and what Now lists, which is exactly what the page itself reads
 * (`useVisibleProjects`, stopped sessions left out). The docks and the page both ask
 * here, so an item is drawn once.
 */
export function useNowListed(): {
  /** True when the Now page draws this session's held items. */
  session: (sessionId: string) => boolean;
  /** True when the Now page draws this project's proposals. */
  project: (projectId: string) => boolean;
} {
  const route = useRoute();
  const projects = useVisibleProjects();
  return useMemo(() => {
    const sessions = new Set<string>();
    const ids = new Set<string>();
    for (const p of projects) {
      ids.add(p.id);
      for (const s of p.sessions) if (!s.stopped) sessions.add(s.id);
    }
    return {
      session: (id: string) => heldOwner(route.name, sessions.has(id)) === "now",
      project: (id: string) => heldOwner(route.name, ids.has(id)) === "now",
    };
  }, [route.name, projects]);
}
