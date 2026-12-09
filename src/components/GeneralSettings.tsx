import { browserSetting, CHROME_PAGE, type BrowserFact } from "../browserSetup";
import { explain } from "../tell";
import { BoardSessionAccess } from "./BoardSessionAccess";
import { useEffect, useState } from "react";
import { desktopOs, shiftShortcut } from "../platform";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "../store";
import { Button, SettingRow } from "./ui";
import { Dropdown } from "./Dropdown";
import { LSP_PREFS, LSP_PREF_LABEL, type LspPref } from "../lsp/lspModel";

/** Mirrors `cli_shim::ShimStatus` (serde camelCase). */
type ShimStatus = {
  installed: boolean;
  path: string | null;
  dir: string | null;
  onPath: boolean;
  /** Installed by an older Conduit; the shim lacks this version's flags. */
  outdated: boolean;
};

/** Settings → General: startup / session behavior toggles. */
export function GeneralSettings() {
  const openBehavior = useStore((s) => s.openBehavior);
  const showWelcomeAgain = useStore((s) => s.showWelcomeAgain);
  const firstStepsHidden = useStore((s) => s.firstStepsHidden);
  const setFirstStepsHidden = useStore((s) => s.setFirstStepsHidden);
  const setShowSettings = useStore((s) => s.setShowSettings);
  const setOpenBehavior = useStore((s) => s.setOpenBehavior);
  const announceAsIde = useStore((s) => s.announceAsIde);
  const setAnnounceAsIde = useStore((s) => s.setAnnounceAsIde);
  const ideDiagnostics = useStore((s) => s.ideDiagnostics);
  const setIdeDiagnostics = useStore((s) => s.setIdeDiagnostics);
  const persistSessions = useStore((s) => s.persistSessions);
  const setPersistSessions = useStore((s) => s.setPersistSessions);
  const tmuxAvailable = useStore((s) => s.tmuxAvailable);
  const tmuxInstall = useStore((s) => s.tmuxInstall);
  const tmuxSupported = useStore((s) => s.tmuxSupported);
  const richSessionView = useStore((s) => s.richSessionView);
  const mdPreviewDefault = useStore((s) => s.mdPreviewDefault);
  const setMdPreviewDefault = useStore((s) => s.setMdPreviewDefault);
  const setRichSessionView = useStore((s) => s.setRichSessionView);
  const continuityViewEnabled = useStore((s) => s.continuityViewEnabled);
  const setContinuityViewEnabled = useStore((s) => s.setContinuityViewEnabled);
  const canvasEnabled = useStore((s) => s.canvasEnabled);
  const setCanvasEnabled = useStore((s) => s.setCanvasEnabled);
  const boardEnabled = useStore((s) => s.boardEnabled);
  const setBoardEnabled = useStore((s) => s.setBoardEnabled);
  const agentsEnabled = useStore((s) => s.agentsEnabled);
  const setAgentsEnabled = useStore((s) => s.setAgentsEnabled);
  const autoProjectColors = useStore((s) => s.autoProjectColors);
  const setAutoProjectColors = useStore((s) => s.setAutoProjectColors);
  const lspPref = useStore((s) => s.lspPref);
  const setLspPref = useStore((s) => s.setLspPref);
  const profileWindowMode = useStore((s) => s.profileWindowMode);
  const setProfileWindowMode = useStore((s) => s.setProfileWindowMode);
  const probeTmux = useStore((s) => s.probeTmux);
  const workspaceRoot = useStore((s) => s.workspaceRoot);
  const setWorkspaceRoot = useStore((s) => s.setWorkspaceRoot);

  const [shim, setShim] = useState<ShimStatus | null>(null);
  const [shimError, setShimError] = useState<string | null>(null);

  useEffect(() => {
    void invoke<ShimStatus>("cli_shim_status")
      .then(setShim)
      .catch(() => {});
  }, []);

  const [browser, setBrowser] = useState<BrowserFact | null>(null);
  const [browserBusy, setBrowserBusy] = useState(false);
  const [browserError, setBrowserError] = useState<string | null>(null);

  // Read on open and whenever the window is returned to: Chrome may have been installed meanwhile.
  useEffect(() => {
    const read = () =>
      void invoke<BrowserFact>("browser_fact")
        .then(setBrowser)
        .catch(() => {});
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);

  const runBrowser = async (cmd: "browser_lib_install" | "browser_lib_remove") => {
    setBrowserBusy(true);
    setBrowserError(null);
    try {
      await invoke(cmd);
    } catch (e) {
      setBrowserError(String(e));
    }
    setBrowser(await invoke<BrowserFact>("browser_fact").catch(() => null));
    setBrowserBusy(false);
  };
  const browserSays = browser ? browserSetting(browser) : null;

  const runShim = async (cmd: "install_cli_shim" | "remove_cli_shim") => {
    setShimError(null);
    try {
      setShim(await invoke<ShimStatus>(cmd));
    } catch (e) {
      setShimError(explain("change the conduit command", e, "cli-shim"));
    }
  };

  // Probe on first open rather than at app boot: it shells out, and nothing before
  // this panel needs the answer. `null` until it lands, which the copy below renders
  // as "checking" instead of flashing a false "not installed".
  useEffect(() => {
    if (tmuxAvailable === null) void probeTmux();
  }, [tmuxAvailable, probeTmux]);

  // Two different "off" states for session persistence. `supported === false` is the OS
  // (Windows has no tmux and never will), so it gets a statement of fact; anything else
  // is a missing install, which gets a way to fix it. Telling a Windows user to reach
  // for their package manager is advice that cannot be taken.
  const tmuxStatus =
    tmuxSupported === false ? (
      <>
        Not available on Windows — session persistence runs on tmux. Sessions end when
        Conduit does; Claude and agy still resume their conversation on the next launch.
      </>
    ) : tmuxAvailable === false ? (
      <>
        Needs tmux, which isn’t installed.
        {/* The command comes from the backend: it depends on the platform and on what is
            already there, so a hardcoded `brew install tmux` is wrong on every Linux and
            on a Mac without Homebrew. */}
        {tmuxInstall ? (
          <>
            {" "}
            Install it with <code>{tmuxInstall.command}</code> and reopen Settings.
          </>
        ) : (
          <> Install tmux with your system’s package manager and reopen Settings.</>
        )}
      </>
    ) : tmuxAvailable === null ? (
      <>Checking for tmux…</>
    ) : undefined;

  return (
    <div className="general-settings">
      <SettingRow
        id="welcome-again"
        title="The welcome"
        detail="What a new copy of Conduit opens on: what it needs on this computer, a first project, a theme. Showing it again changes nothing you have set up."
        trailing={
          <Button
            variant="secondary"
            onClick={() => {
              setShowSettings(false);
              showWelcomeAgain();
            }}
          >
            Show it again
          </Button>
        }
      />

      <SettingRow
        id="first-steps"
        title="Show first steps on Now"
        checked={!firstStepsHidden}
        onChange={(shown) => setFirstStepsHidden(!shown)}
        detail="A short list at the top of Now of the first things worth doing, ticked as you do them."
      />

      <SettingRow
        id="reopen-last"
        title="Reopen the last project on launch"
        checked={openBehavior === "last"}
        onChange={(on) => setOpenBehavior(on ? "last" : "none")}
        detail="Come back to whichever project you were in when you quit. Off = Conduit opens with nothing selected and waits for you to pick. Either way it never opens the topmost project just for being topmost, and the first launch after an update has nothing to remember yet, so it starts empty once."
      />

      <SettingRow
        id="announce-ide"
        title="Announce as IDE to Claude sessions"
        checked={announceAsIde}
        onChange={setAnnounceAsIde}
        detail="New Claude sessions connect to Conduit the way they connect to VS Code: review and edit proposed file changes in a side-by-side diff, and send editor selections to the session as context. Off = sessions run as plain terminals. Applies to sessions started after the change."
      />

      <SettingRow
        id="ide-diag-ts"
        title="Check TypeScript for Claude"
        checked={ideDiagnostics.typescript}
        onChange={(on) => setIdeDiagnostics({ ...ideDiagnostics, typescript: on })}
        detail="After a Claude session edits a file, Conduit runs the project's own TypeScript (tsc --noEmit, incremental, low priority) and hands Claude the errors its edit introduced, the way VS Code does. The same errors show as squiggles in Conduit's editor. Needs typescript installed in the project's node_modules. Claude Code's own LSP plugins are an alternative that works without Conduit."
      />

      <SettingRow
        id="ide-diag-rust"
        title="Check Rust for Claude"
        checked={ideDiagnostics.rust}
        onChange={(on) => setIdeDiagnostics({ ...ideDiagnostics, rust: on })}
        detail="The same for Rust projects, with cargo check. Off by default: cargo check shares the build directory's lock with the agent's own builds, so an agent running cargo test can be made to wait for it."
      />

      <SettingRow
        id="agents"
        title="Agents and services"
        checked={agentsEnabled}
        onChange={setAgentsEnabled}
        detail="Agents you hire, their schedules, and the services you connect all run on Conduit's agents engine. Off = the engine is stopped and never started: the Agents and Services sections leave the sidebar, schedules stop, and a service switched on for a coding agent stops answering until this is back on. Nothing is deleted."
      />

      {agentsEnabled && (
        <SettingRow
          id="in-app-browser"
          title="In-app browser"
          detail="Agents you hire browse the web in a browser of their own, docked beside their chat, where you can watch and take over. It runs the Google Chrome on this computer through a small driver that Conduit downloads from the npm registry and checks before installing. It keeps its own sign-ins, apart from yours."
          status={
            browserSays || browserError ? (
              <>
                {browserSays?.line}
                {browserError && <> {browserError}</>}
              </>
            ) : undefined
          }
          trailing={
            <>
              {browserSays?.needsChrome && (
                <Button variant="secondary" onClick={() => void invoke("open_external", { url: CHROME_PAGE.url }).catch(() => {})}>
                  {CHROME_PAGE.label}
                </Button>
              )}
              {browserSays?.action && (
                <Button variant="primary" disabled={browserBusy} onClick={() => void runBrowser("browser_lib_install")}>
                  {browserBusy ? "Installing" : browserSays.action === "update" ? "Update" : "Install"}
                </Button>
              )}
              {browserSays?.canRemove && (
                <Button variant="secondary" disabled={browserBusy} onClick={() => void runBrowser("browser_lib_remove")}>
                  Remove
                </Button>
              )}
            </>
          }
        />
      )}

      <SettingRow
        id="language-servers"
        title="Language servers in the editor"
        detail="Completion, hover, go to definition and errors as you type, for TypeScript, JavaScript and Rust. A language server is a program from the project or your computer, and it runs code the project names (TypeScript plugins, Rust build scripts), like opening the folder in another editor. Conduit installs none."
        trailing={
          <Dropdown
            className="dd-settings"
            value={lspPref}
            onChange={(v) => setLspPref(v as LspPref)}
            options={LSP_PREFS.map((p) => ({ value: p, label: LSP_PREF_LABEL[p] }))}
          />
        }
      />

      <SettingRow
        id="auto-colors"
        title="Color-code projects automatically"
        checked={autoProjectColors}
        onChange={setAutoProjectColors}
        detail="Every project gets a stable accent colour — sidebar folder, tab badges in mixed panes. Off = projects stay neutral unless you pick a colour yourself by right-clicking the project. Colours you pick stay either way."
      />

      <SettingRow
        id="profile-windows"
        title="Open profiles in their own windows"
        checked={profileWindowMode === "window"}
        onChange={(on) => setProfileWindowMode(on ? "window" : "switch")}
        status="Takes effect after restarting Conduit."
        detail="Picking a profile opens (or focuses) a separate window pinned to it, like Obsidian vaults, instead of re-filtering this one. Each window shows and runs only its profile's projects; closing a window leaves its sessions running."
      />

      <SettingRow
        id="md-preview-default"
        title="Open Markdown as preview"
        checked={mdPreviewDefault}
        onChange={setMdPreviewDefault}
        detail="Markdown files open formatted, with their pictures and Mermaid diagrams drawn. Click a diagram or picture to zoom it or save it as an image. Source is one click away in the editor's toolbar, and the choice is remembered per file while it is open."
      />

      <SettingRow
        id="rich-view"
        title="Rich session view"
        checked={richSessionView}
        onChange={setRichSessionView}
        detail="Adds a Chat button to each session tab that renders the conversation as messages and tool cards instead of terminal output, with a proper input box. The terminal keeps running underneath the whole time and is one click away; nothing is regenerated or summarized, so it costs no tokens. Claude sessions only, since it reads Claude’s transcript."
      />

      <SettingRow
        id="continuity-view"
        title="Continuity view"
        checked={continuityViewEnabled}
        onChange={setContinuityViewEnabled}
        detail={`A live map of this project's sessions: who is messaging whom through Continuity, and any question a Claude session is waiting on you to answer. ${shiftShortcut(desktopOs(navigator.userAgent), "K")}. Off = the view and its question cards are hidden, and questions appear in the terminal as usual.`}
      />
      <SettingRow
        id="canvas-enabled"
        title="Canvas"
        checked={canvasEnabled}
        onChange={setCanvasEnabled}
        detail={`One canvas across every project, where you arrange sessions by hand (${shiftShortcut(desktopOs(navigator.userAgent), "C")}). Off hides its button, shortcut and palette entry. Your canvas is kept and comes back when you turn this on.`}
      />
      <SettingRow
        id="board-enabled"
        title="Task board"
        checked={boardEnabled}
        onChange={setBoardEnabled}
        detail={`The per-project Kanban backed by .conduit/ files (${shiftShortcut(desktopOs(navigator.userAgent), "B")}). Off hides its button, shortcut and palette entry. Cards are kept and come back when you turn this on. Opening a project's board also gives the sessions started in that project the board's task tools; hiding the view does not take them away.`}
        status={<BoardSessionAccess />}
      />

      <SettingRow
        id="persist-sessions"
        title="Keep sessions running after you quit"
        checked={persistSessions && tmuxAvailable !== false}
        disabled={tmuxAvailable === false}
        onChange={setPersistSessions}
        status={tmuxStatus}
        detail="Each session runs inside tmux, so agents keep working when Conduit is closed and the next launch attaches to the live session instead of replaying the conversation. Scrollback and anything mid-run survive too. Off = a session ends when Conduit does."
      />

      <SettingRow
        id="workspace-root"
        title="Workspace root"
        detail="The folder HQ root chats read from — where your projects live. Leave empty for your home directory. Root chats can read anything under it but never modify files."
        control={
          <div className="setting-field">
            <input
              type="text"
              className="ui-input mono"
              value={workspaceRoot}
              placeholder="~ (home directory)"
              spellCheck={false}
              onChange={(e) => setWorkspaceRoot(e.target.value)}
            />
            <Button
              onClick={async () => {
                const dir = await open({
                  directory: true,
                  multiple: false,
                  title: "Choose workspace root",
                });
                if (typeof dir === "string") setWorkspaceRoot(dir);
              }}
            >
              Choose…
            </Button>
          </div>
        }
      />

      <SettingRow
        id="cli-shim"
        title={
          <>
            The <code>conduit</code> command
          </>
        }
        detail={
          <>
            Open a project from your terminal the way <code>code .</code> does.{" "}
            <code>conduit .</code> opens the current folder;{" "}
            <code>conduit . --agent claude</code> also starts one new session in it. With{" "}
            <code>--agent</code>, <code>--worktree &lt;slug&gt;</code> runs that session in its own
            worktree, <code>--name &lt;text&gt;</code> names its tab, and{" "}
            <code>--prompt-file &lt;file&gt;</code> sends the file&apos;s text as its first
            message. If Conduit is not running, it launches first.
          </>
        }
        status={
          shim?.installed || shimError ? (
            <>
              {shim?.installed && <>Installed at {shim.path}.</>}
              {shim?.installed && !shim.onPath && <> Add {shim.dir} to your PATH to use it.</>}
              {shimError && <> {shimError}</>}
            </>
          ) : undefined
        }
        trailing={
          <>
            {shim?.outdated && (
              <Button variant="primary" onClick={() => void runShim("install_cli_shim")}>
                Update
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={() =>
                void runShim(shim?.installed ? "remove_cli_shim" : "install_cli_shim")
              }
            >
              {shim?.installed ? "Remove" : "Install"}
            </Button>
          </>
        }
      />
    </div>
  );
}
