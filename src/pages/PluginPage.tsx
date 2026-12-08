import { usePoint } from "../extensions/usePoint";
import { pluginPageState } from "../extensions/select";
import { useStore } from "../store";
import { Button } from "../components/ui";

/** Route `/plugin/<pluginId>/<viewId>`: a page a running plugin registered. `PageSwitch`
 *  already wraps it in an `ErrorBoundary` keyed by the page, so the plugin's component
 *  renders here directly. When the plugin is not running (turned off, or unloaded while
 *  the page was showing) the route stays and this says so: the registry is not watched to
 *  move the person away. "Go back" leaves the way every cover does (`closeRootChat`). */
export function PluginPage({ pluginId, viewId }: { pluginId: string; viewId: string }) {
  const state = pluginPageState(usePoint("pages"), pluginId, viewId);
  const closeCover = useStore((s) => s.closeRootChat);
  if ("missing" in state) {
    return (
      <div className="global-view tw:flex tw:flex-col tw:items-start tw:gap-3">
        <p>This page&apos;s plugin is not running.</p>
        <Button onClick={closeCover}>Go back</Button>
      </div>
    );
  }
  const Page = state.entry.component;
  return (
    <div className="tw:flex tw:h-full tw:min-h-0 tw:w-full tw:min-w-0 tw:flex-1 tw:flex-col tw:overflow-auto">
      <Page />
    </div>
  );
}
