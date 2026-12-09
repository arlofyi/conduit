import type { Route } from "../router/routes";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { HomePage } from "./HomePage";
import { WorkspacePage } from "./WorkspacePage";
import { CanvasPage } from "./CanvasPage";
import { RoomPage } from "./RoomPage";
import { NowPage } from "./NowPage";
import { WorkPage } from "./WorkPage";
import { DocsPage } from "./DocsPage";
import { AgentPage } from "./AgentPage";
import { LeadPage } from "./LeadPage";
import { PluginPage } from "./PluginPage";

/**
 * Exactly one page for the route. A page change is a real unmount and mount: terminals on
 * the page being left detach (their sessions keep running in Rust) and the next page's
 * terminals attach to theirs.
 *
 * Adding a page: one `Route` member (src/router/routes.ts), one row in the route table, and
 * one case here. The switch is exhaustive, so a `Route` member with no case fails `tsc`.
 *
 * `WorkspacePage` is keyed by project id: a project change is a fresh instance (its entry
 * effect and its right column's mounted-shell set assume one), while a change of mode or
 * session within the project re-renders the same one.
 *
 * Error boundaries: every page without terminals is wrapped, so one crashing view cannot
 * blank the app. Each boundary is keyed by its page (a room by its chat id, an agent's chat
 * by its agent, a Lead by its project, a plugin's page by its plugin and page ids): they sit
 * in the same slot with the same type, so without a key one instance would be reused and a
 * tripped crash screen would follow the person to the next page. `WorkspacePage` and `CanvasPage` are NOT, and nothing between here and
 * them may be: a boundary's "Reload panel" remounts its children, which would tear down
 * every terminal on the page mid-turn. They place their own boundaries around overlays.
 */
export function PageSwitch({ route }: { route: Route }) {
  switch (route.name) {
    case "home":
      return (
        <ErrorBoundary key="home" name="home">
          <HomePage />
        </ErrorBoundary>
      );
    case "project":
      return (
        <WorkspacePage
          key={route.projectId}
          projectId={route.projectId}
          mode={route.mode}
          sessionId={route.sessionId}
        />
      );
    case "canvas":
      return <CanvasPage />;
    case "room":
      return (
        <ErrorBoundary key={`room:${route.chatId}`} name="root-chat">
          <RoomPage />
        </ErrorBoundary>
      );
    case "now":
      return (
        <ErrorBoundary key="now" name="now">
          <NowPage />
        </ErrorBoundary>
      );
    case "work":
      return (
        <ErrorBoundary key="work" name="work">
          <WorkPage taskId={route.taskId ?? null} />
        </ErrorBoundary>
      );
    case "docs":
      return (
        <ErrorBoundary key="docs" name="docs">
          <DocsPage />
        </ErrorBoundary>
      );
    case "agent":
      return (
        <ErrorBoundary key={`agent:${route.agentId}`} name="agent">
          <AgentPage agentId={route.agentId} />
        </ErrorBoundary>
      );
    case "lead":
      return (
        <ErrorBoundary key={`lead:${route.projectId}`} name="lead">
          <LeadPage projectId={route.projectId} />
        </ErrorBoundary>
      );
    case "plugin":
      return (
        <ErrorBoundary key={`plugin:${route.pluginId}:${route.viewId}`} name={`plugin:${route.pluginId}`}>
          <PluginPage pluginId={route.pluginId} viewId={route.viewId} />
        </ErrorBoundary>
      );
    default:
      return unreachable(route);
  }
}

/** A `Route` member with no case above makes this call a type error. */
function unreachable(route: never): null {
  void route;
  return null;
}
