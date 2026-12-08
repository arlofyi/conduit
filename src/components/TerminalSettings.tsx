import { useStore } from "../store";
import type { TerminalRenderer } from "../terminalRenderer";
import { Dropdown } from "./Dropdown";
import { SettingRow } from "./ui";

/** Settings → Terminal: how terminal panes are drawn, and the shells' prompt. */
export function TerminalSettings() {
  const terminalRenderer = useStore((s) => s.terminalRenderer);
  const setTerminalRenderer = useStore((s) => s.setTerminalRenderer);
  const shellShortPrompt = useStore((s) => s.shellShortPrompt);
  const setShellShortPrompt = useStore((s) => s.setShellShortPrompt);

  return (
    <div className="general-settings">
      <SettingRow
        id="terminal-renderer"
        title="Renderer"
        trailing={
          <Dropdown
            className="dd-settings"
            value={terminalRenderer}
            options={[
              { value: "webgl", label: "WebGL (default)" },
              { value: "canvas", label: "Canvas" },
            ]}
            onChange={(v) => setTerminalRenderer(v as TerminalRenderer)}
          />
        }
        detail="WebGL draws each pane in one GPU pass, which keeps heavy output and fast scrolling smooth. It costs one GPU context per open pane, and the system caps how many can exist at once — with a great many panes open, the oldest lose their context and fall back to canvas on their own. Choose Canvas to rasterize on the CPU instead: steadier with a large fleet of sessions, slower under a flood of output. Changing this repaints every open pane; sessions and scrollback are unaffected."
      />
      <SettingRow
        id="shell-short-prompt"
        title="Short prompt in shells"
        checked={shellShortPrompt}
        onChange={setShellShortPrompt}
        detail="Shows just the folder (conduit %) in the shells beside a session, instead of your user and computer name too. Only the system's standard prompt is shortened: one you set up yourself (powerlevel10k, starship, your own PS1) is left alone. zsh and bash. Applies to shells opened after the change."
      />
    </div>
  );
}
