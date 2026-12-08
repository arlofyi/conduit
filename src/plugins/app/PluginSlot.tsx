import { Component, type ReactNode } from "react";
import { firstSlotReport, slotErrorKey } from "../../extensions/select";
import { reportPluginError } from "./host";

// Reported once per key however often the slot re-renders, until the plugin is stopped
// (`clearSlotReports`, called by the host), so a fixed plugin's next failure is reported.
export { clearSlotReports } from "../../extensions/select";

interface Props {
  pluginId: string;
  what: string;
  children: ReactNode;
}
interface State {
  failed: boolean;
  /** The `pluginId:what` the failure belongs to; a new one clears it. */
  key: string;
}

/** Error boundary around one plugin-supplied component: a throw hides it, never the app. */
export class PluginSlot extends Component<Props, State> {
  state: State = { failed: false, key: slotErrorKey(this.props.pluginId, this.props.what) };

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    const key = slotErrorKey(props.pluginId, props.what);
    return key === state.key ? null : { failed: false, key };
  }

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    const key = slotErrorKey(this.props.pluginId, this.props.what);
    if (!firstSlotReport(key)) return;
    reportPluginError(this.props.pluginId, this.props.what, error);
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
