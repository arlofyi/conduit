import { isCloudConsentError } from "../cloudConsent";
import { useEffect, useLayoutEffect, useRef } from "react";
import { tellError } from "../tell";
import { sayFailure } from "../plainError";
import { reportError } from "../reportError";
import { Terminal as Xterm, type ILink, type IDisposable } from "@xterm/xterm";
import {
  cellFromPoint,
  decPrivateSeq,
  partitionMouseModes,
  parseOsc52,
  sgrWheelReport,
  wheelLines,
} from "../terminalMouse";
import { FitAddon } from "@xterm/addon-fit";
import { attachRenderer, disposePane, type RendererHandle } from "../terminalRenderer";
import { REAL_ADDONS } from "../terminalRendererAddons";
import { invoke, Channel } from "@tauri-apps/api/core";
import { currentTerminalTheme, registerTerminal } from "../themes";
import { useStore, type SessionRole } from "../store";
import { SessionChat } from "./SessionChat";
import { openFileToken, sessionBases } from "../fileOpen";
import { DiffReviewOverlay } from "./DiffReviewOverlay";
import { TurnReviewOverlay } from "./TurnReviewOverlay";
import { diffKey } from "../ideBridge";
import { fontForZoom } from "../terminalZoom";
import { coveredByReview, isMacPlatform } from "../keyboardGuards";
import { markEnded, runtimeOf } from "../sessionRuntime";
import { ensureSpawned } from "../sessionSpawn";
import { channelLive, onMountAction } from "../terminalMount";

// The hint lines a waiting pane shows. Written on the transition AND on a fresh mount (a new
// xterm starts empty, so a stopped or parked session would otherwise show a blank pane).
const STOPPED_HINT =
  "\x1b[2m── session stopped. Click here or press any key to resume ──\x1b[0m\r\n";
const PARKED_HINT =
  "\x1b[2m── session closed to save memory. Click here or press any key to resume ──\x1b[0m\r\n";

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// Base terminal font size; the View-menu zoom offsets it (editors scale from their own
// 12px base in CodeEditorPane — the two surfaces deliberately keep their 1px gap).
export const TERM_BASE_FONT = 13;

interface Props {
  sessionId: string;
  projectId: string;
  workingDirectory: string;
  visible: boolean;
  /** Slug to pass as `claude --worktree <slug>` for an isolated session. */
  worktreeName?: string;
  /** Plain login shell instead of launching `claude` (the bottom-panel terminal). */
  shellOnly?: boolean;
  /**
   * The workingDirectory has been confirmed by the session-dir resolver
   * (useSessionDirs). The PTY is not spawned until this is true, so a worktree
   * shell never spawns into a not-yet-created directory (the old "shell lands in
   * ~" bug). Agent terminals omit it (default true) — pty_spawn resolves their
   * worktree race natively via worktree::spawn_target.
   */
  dirReady?: boolean;
  /** "conductor" attaches the fleet MCP server + persona at spawn; default "worker". */
  role?: SessionRole;
  /**
   * The user stopped this session (hibernate). Its processes are retired by Rust and NOT
   * started again until this goes false. A terminal mounted across the stop keeps its
   * xterm, so its scrollback survives the cycle; one mounted while stopped shows the
   * stopped hint on an empty screen.
   */
  stopped?: boolean;
  /**
   * Grab keyboard focus when this terminal becomes visible. The center agent terminal
   * wants this so switching Claude tabs lands your cursor in Claude. The secondary
   * right-panel shell opts out (except when the user explicitly opens the Terminal tab)
   * so it never steals focus from the agent on a session switch. Defaults to true.
   */
  focusOnReveal?: boolean;
  /** Clicking into the terminal body makes its editor group the active group (center
   *  terminals only — the right-panel shell has no group and omits this). */
  onFocusGroup?: () => void;
  /** Positioning applied to the host (e.g. left/width % for the active group's slot). */
  style?: React.CSSProperties;
  /**
   * Canvas zoom, when this terminal is being placed by the canvas.
   *
   * Undefined everywhere else, which is what keeps pane mode byte-for-byte unchanged.
   * The canvas sizes the host box in SCREEN pixels (`logical × canvasScale`) and carries
   * no `scale()` transform, so the glyphs must be rasterized at `base × canvasScale` or
   * they would be the wrong size rather than merely soft.
   */
  canvasScale?: number;
}

/**
 * One terminal VIEW onto a session. The session's process belongs to Rust, and whether it
 * exists lives in `sessionRuntime` (`runtimeOf(id).spawned`), which outlives this
 * component. Unmounting disposes the xterm and DETACHES it (`pty_detach`); the process
 * keeps running exactly as it was. Mounting one again attaches to it (`ensureSpawned` with
 * a fresh channel), and Rust repaints. Inside a page, terminals are still never reordered
 * or reparented, and visibility is toggled by CSS from the parent.
 *
 * A terminal attaches lazily, the first time it is visible (sidestepping fit()-on-hidden =
 * 0×0). If the session's process does not exist yet, that attach is the spawn.
 */
export function TerminalView({
  sessionId,
  projectId,
  workingDirectory,
  visible,
  // `worktreeName` and `role` stay in Props for the callers, but the spawn arguments are
  // built from the store by `ensureSpawned`, the one builder of `pty_spawn` arguments.
  shellOnly = false,
  dirReady = true,
  stopped = false,
  focusOnReveal = true,
  onFocusGroup,
  style,
  canvasScale,
}: Props) {
  // Feature switch AND per-session state: the toggle only exists when the preference is
  // on, and only covers the sessions the user actually opened it for.
  const chatOpen = useStore((s) => s.richSessionView && !!s.richViewOpen[sessionId]);
  // First parked openDiff for this session (FIFO — later ones queue behind it).
  const pendingIdeDiff = useStore(
    (s) => s.pendingDiffs.find((d) => d.sessionId === sessionId) ?? null,
  );
  // Hidden = the user chose to answer claude's prompt in the terminal; still parked.
  const ideDiffHidden = useStore(
    (s) => !!pendingIdeDiff && !!s.hiddenDiffs[diffKey(pendingIdeDiff)],
  );
  const setDiffHidden = useStore((s) => s.setDiffHidden);
  const turnReviewOpen = useStore((s) => s.turnReviewSessionId === sessionId);
  const toggleRichView = useStore((s) => s.toggleRichView);
  /** Read at reveal time by the fit/spawn effect. A REF, not a dep: adding chatOpen to
   *  that effect's deps would re-run a fit (and its spawn branch) on every toggle, which
   *  is a lot of machinery to move for a question it only needs to ask once. */
  const chatOpenRef = useRef(chatOpen);
  useEffect(() => {
    chatOpenRef.current = chatOpen;
  }, [chatOpen]);
  const innerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Xterm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  /** THIS mount is wired to the session's output (its channel is the one Rust holds).
   *  Not "the process exists": that is `runtimeOf(sessionId).spawned`, which outlives the
   *  mount. Starts false on every mount; set when an attach (or the spawn it causes)
   *  begins, cleared by a stop, a shell respawn, or a failed attach. */
  const attachedRef = useRef(false);
  /** This mount's id for Rust (`attachment`), so a late detach from an old mount cannot
   *  silence a newer one. One per mount; a shell respawn inside the mount reuses it. */
  const attachmentRef = useRef<string>("");
  if (!attachmentRef.current) attachmentRef.current = crypto.randomUUID();
  /** Bumped for every channel this mount creates; a channel whose number is no longer the
   *  latest drops its data (a shell respawn creates a second channel in one mount). */
  const channelSeqRef = useRef(0);
  /** The runtime gen of a shell kill this mount is waiting on (`respawnShell`), else null.
   *  No attach may start meanwhile: a pty_spawn landing before the kill would re-attach to
   *  the doomed PTY. The kill's own continuation attaches when it lands. */
  const killPendingRef = useRef<number | null>(null);
  const resizeTimer = useRef<number | null>(null);
  const disposedRef = useRef(false);
  /** The live renderer addon. Declared up here, not next to its effect, because the
   *  create effect's cleanup has to dispose it BEFORE it disposes the xterm. */
  const rendererRef = useRef<RendererHandle | null>(null);
  /** Latest workingDirectory for closures created in the mount-once effect (openPath). */
  const wdRef = useRef(workingDirectory);
  useEffect(() => {
    wdRef.current = workingDirectory;
  }, [workingDirectory]);
  /** Set when THIS mount's screen holds something a cold spawn's scrollback replay would
   *  duplicate: the screen a stop left behind, or a hint line. Consumed by the next attach,
   *  which clears the pane first. A ref (not the stop effect doing the reset directly)
   *  because the resume can arrive through either the stop transition or the reveal path,
   *  depending on whether the pane was on screen when the flag cleared. Mount-local: a
   *  fresh mount starts on an empty screen and owes no reset. */
  const resetOnAttachRef = useRef(false);
  /** Which hint line this mount has on screen, so each is written once per mount. */
  const hintShownRef = useRef<"stopped" | "parked" | null>(null);
  /** Keystrokes typed while `pty_spawn` (a spawn or an attach) is in flight, sent in order
   *  once it resolves. `pty_spawn` runs off the UI thread (and one at a time), while
   *  `pty_write` stays on it to keep keystroke order -- so a key pressed as a session opens
   *  would otherwise reach Rust before the session exists and be dropped. Both used to share
   *  one thread, which queued the write behind the spawn for free. Holds the channel number
   *  it waits on, so a superseded attach resolving late cannot release input meant for its
   *  replacement. */
  const spawnPendingRef = useRef<number | null>(null);
  const pendingInputRef = useRef<string[]>([]);

  // Settings → Sessions. `parked`: this session came back from the last run and waits for
  // you (a click, a key, or opening it). Decided once at launch (store.load). Which sessions
  // start by themselves is `useSessionStarter`'s job, not this view's.
  const parked = useStore((s) => !!s.parkedSessions[sessionId]);
  /** Resume a parked or stopped pane from a key or click inside it. Returns true when it
   *  did, so the key that woke the session is not also typed into it. Reassigned every
   *  render because the input handlers are bound once, at create time. */
  const wakeRef = useRef<() => boolean>(() => false);
  wakeRef.current = () => {
    // Only a session whose process does not exist can be woken.
    if (runtimeOf(sessionId).spawned || shellOnly) return false;
    const st = useStore.getState();
    if (stopped) {
      void st.startSession(projectId, sessionId);
      return true;
    }
    if (parked) {
      st.unparkSession(sessionId);
      return true;
    }
    return false;
  };
  const rendererPref = useStore((s) => s.terminalRenderer);
  // Attach THIS mount to the session: spawn it if its process does not exist, else
  // re-attach (Rust swaps our channel in and repaints). Guarded by attachedRef, so the
  // reveal path and the stop-transition path cannot both attach one mount. A spawn that
  // resumes (Claude via --resume, agy via --conversation) comes back live the same way.
  const attach = (cols: number, rows: number) => {
    if (attachedRef.current || killPendingRef.current !== null) return;
    attachedRef.current = true;
    // Resuming a hibernated session: clear the pane first. Its tmux session is gone, so the
    // spawn is COLD, and a cold spawn's first frame is the scrollback snapshot Rust replays
    // (`take_cold_scrollback`). That snapshot is the same screen this terminal is still
    // showing — without the reset the user would see it twice, the exact duplication
    // `warm_spawns` exists to prevent on the reattach path. The snapshot is the better copy
    // anyway: it also survives quitting the app, which the live buffer does not.
    if (resetOnAttachRef.current) {
      resetOnAttachRef.current = false;
      termRef.current?.reset();
    }
    hintShownRef.current = null;
    // The channel goes quiet when the mount is disposed, when the session's process ends
    // (`markEnded` bumps the runtime gen: a stop, a shell respawn, a failed spawn), or when
    // this mount has since made a newer channel — so a doomed PTY's late output (including
    // its "[process exited]" notice) cannot paint into the pane. The gen it is judged
    // against is the one at the moment `pty_spawn` is ISSUED (`onIssue`), not now: the call
    // may wait in the per-session queue behind a start that fails and moves the gen on, and
    // then become the real spawn itself. See `channelLive`.
    let issuedGen: number | null = null;
    const seq = ++channelSeqRef.current;
    const live = () =>
      channelLive({
        disposed: disposedRef.current,
        issuedGen,
        runtimeGen: runtimeOf(sessionId).gen,
        mountSeq: seq,
        latestMountSeq: channelSeqRef.current,
      });
    const channel = new Channel<string>();
    channel.onmessage = (msg) => {
      if (!live()) return;
      termRef.current?.write(b64ToBytes(msg));
    };
    spawnPendingRef.current = seq;
    const releaseInput = (deliver: boolean) => {
      if (spawnPendingRef.current !== seq) return;
      const queued = pendingInputRef.current;
      pendingInputRef.current = [];
      spawnPendingRef.current = null;
      if (!deliver || disposedRef.current) return;
      for (const data of queued) void invoke("pty_write", { sessionId, data }).catch(() => {});
    };
    void ensureSpawned(sessionId, {
      cols,
      rows,
      channel,
      attachment: attachmentRef.current,
      onIssue: (g) => {
        issuedGen = g;
      },
      // A shell runs where its row says (the respawn check compares against the same
      // value); an agent's directory is built from the store by `ensureSpawned`.
      workingDirectory: shellOnly ? wdRef.current : undefined,
    })
      .then((outcome) => {
        if (outcome === "skipped") {
          // Nothing was issued (the agent was stopped while this waited in the queue): no
          // process to send the held keys to, and this mount is not attached. Only the
          // latest attach of this mount may clear the flag; a newer one owns it.
          releaseInput(false);
          if (seq === channelSeqRef.current) attachedRef.current = false;
          return;
        }
        // Unmounted while the attach was in flight: the cleanup's detach may have reached
        // Rust BEFORE this attach stored the channel, so detach again now that it has.
        if (disposedRef.current) {
          void invoke("pty_detach", { sessionId, attachment: attachmentRef.current }).catch(
            () => {},
          );
          return;
        }
        // Held keys go out if this is still the mount's latest attach (releaseInput checks
        // that) and the mount is alive -- not a gen test: keys belong to the session.
        releaseInput(true);
        // Cold-spawn repaint. When the agent resumes (`claude --resume <id>`, agy
        // `--conversation=<id>`) it replays into the alternate screen and nothing repaints
        // it, so the pane can come back blank or half-drawn — the long-standing "resume
        // looks broken" symptom. pty_spawn's RE-ATTACH path already nudges the winsize
        // itself, so an "attached" outcome skips this: a second nudge would send a running
        // agent four size changes on every return to a page.
        if (outcome !== "spawned") return;
        window.setTimeout(() => {
          // live(): judged by the ISSUED gen, so it holds for a queued attach that became
          // the real spawn, and fails once that process has since ended.
          if (!live() || !attachedRef.current) return;
          const t = termRef.current;
          if (!t || !visibleRef.current) return;
          void invoke("pty_resize", { sessionId, cols: t.cols, rows: t.rows + 1 })
            .then(() => invoke("pty_resize", { sessionId, cols: t.cols, rows: t.rows }))
            .catch(() => {});
        }, 400);
      })
      .catch((e) => {
        releaseInput(false);
        // Only if this is still the latest attempt: a stop or respawn in between already
        // reset the flag, and a newer attach owns it now.
        // Not a gen test: a failed real spawn moves the gen itself (markEnded), and its
        // error must still be shown. A superseded attach's error belongs to no pane.
        const latest = seq === channelSeqRef.current;
        if (latest) attachedRef.current = false;
        if (!disposedRef.current && latest && !shellOnly && isCloudConsentError(e)) {
          // Not a failure: the session waits for the person's yes, which the window asks for.
          useStore.getState().holdForCloudConsent(sessionId);
          termRef.current?.write("\r\n[Waiting for you to allow this session to start.]\r\n");
        } else if (!disposedRef.current && latest) {
          // In words, in the pane: the raw reason (which may name paths) goes to the log.
          reportError("error", e, `spawn:${sessionId}`);
          const what = shellOnly ? "start this shell" : "start this session";
          termRef.current?.write(`\r\n[${sayFailure(what, e)}]\r\n`);
        }
      });
  };

  /** A companion shell whose process runs in the wrong directory: a confirmed worktree was
   *  deleted (fall back to the project root) or a deleted one came back, possibly while no
   *  terminal was mounted. Kill + respawn the shell there; scrollback for this pane is
   *  intentionally sacrificed. NEVER applied to agent terminals — an agent is never
   *  restarted for a directory change. */
  const respawnShell = () => {
    if (!shellOnly || !runtimeOf(sessionId).spawned) return;
    // End the runtime FIRST (bumps the gen) so the doomed PTY's channel goes silent, then
    // reset.
    const gen = markEnded(sessionId, null);
    attachedRef.current = false;
    killPendingRef.current = gen;
    termRef.current?.reset();
    // Await the kill before respawning: if pty_spawn could land first, it would
    // re-attach to the doomed PTY and the kill would leave a dead pane.
    void invoke("pty_kill", { sessionId })
      .catch(() => {})
      .then(() => {
        if (killPendingRef.current === gen) killPendingRef.current = null;
        if (disposedRef.current || gen !== runtimeOf(sessionId).gen) return;
        const term = termRef.current;
        if (term && visibleRef.current && dirReady) {
          attach(term.cols || 80, term.rows || 24);
        }
      });
  };

  // Create the xterm instance exactly once.
  useEffect(() => {
    const term = new Xterm({
      fontFamily: '"SF Mono", SFMono-Regular, Menlo, monospace',
      fontSize: TERM_BASE_FONT + useStore.getState().fontZoom,
      lineHeight: 1.0,
      theme: currentTerminalTheme(),
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 5000,
      macOptionIsMeta: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    if (innerRef.current) term.open(innerRef.current);
    // The renderer addon is attached by its own effect below, not here: it has to be able
    // to swap when the preference changes, and this effect must stay one-shot because
    // re-running it would recreate the xterm and detach it from the session (losing this
    // pane's screen and scrollback; the process itself keeps running).
    const writeSeq = (data: string) => {
      if (wakeRef.current()) return;
      if (spawnPendingRef.current !== null) {
        pendingInputRef.current.push(data);
        return;
      }
      void invoke("pty_write", { sessionId, data }).catch(() => {});
    };

    term.onData((d) => writeSeq(d));

    // The open-path / clipboard modifier is Cmd on macOS, Ctrl on Windows & Linux (VS Code parity).
    // `navigator.platform` is deprecated and occasionally empty in webviews, so fall back to UA.
    const isMac = isMacPlatform(navigator.platform || navigator.userAgent);
    const openModHeld = (ev: { metaKey: boolean; ctrlKey: boolean }) =>
      isMac ? ev.metaKey : ev.ctrlKey;

    // --- Cmd/Ctrl+Click a file path -> open it in Conduit's editor (VS Code parity) ---
    // Track whether the modifier is held so path tokens only light up / activate with it;
    // a plain click keeps normal terminal selection.
    let cmdHeld = false;
    const onMod = (ev: KeyboardEvent) => {
      cmdHeld = openModHeld(ev);
    };
    const onBlur = () => {
      cmdHeld = false;
    };
    window.addEventListener("keydown", onMod, true);
    window.addEventListener("keyup", onMod, true);
    window.addEventListener("blur", onBlur);

    const openPath = async (raw: string) => {
      if (disposedRef.current) return;
      // The session's real directory first: an agent pane is handed the PROJECT root for a
      // worktree session (pty_spawn finds the worktree itself), so its relative paths would
      // otherwise miss every file the agent created in the worktree.
      const own = sessionBases(sessionId)?.bases ?? [];
      const bases = [...own, wdRef.current].filter((b, i, a) => b && a.indexOf(b) === i);
      // Beside this terminal, not over it: the file and the agent that named it stay
      // on screen together. A companion shell's id is no tab, so it falls back to the
      // active pane.
      await openFileToken(projectId, raw, bases, { quiet: true, beside: sessionId });
    };

    // Absolute (/…), home (~/…), explicit-relative (./,../) or workspace-relative
    // (>=2 segments) path with an optional :line or :line:col suffix. Deliberately permissive —
    // the Rust resolver verifies existence, so a false match at worst underlines a dead token.
    const PATH_SOURCE =
      "(?:(?:~\\/|\\.\\.?\\/|\\/)[\\w.\\-@]+(?:\\/[\\w.\\-@]+)*|[\\w.\\-@]+(?:\\/[\\w.\\-@]+)+)(?::\\d+(?::\\d+)?)?";

    const linkDisposable = term.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        if (!cmdHeld) return callback(undefined);
        const buf = term.buffer.active;
        // Walk up to the first row of the (possibly wrapped) logical line.
        let start = bufferLineNumber - 1;
        while (start > 0 && buf.getLine(start)?.isWrapped) start--;
        // Concatenate the wrapped rows at FULL width so a string index -> cell math stays exact.
        // Caveat: a wide/CJK or combined (emoji/ZWJ) glyph earlier in the line emits a different
        // number of JS chars than terminal columns, so a token after it can be mis-ranged — a
        // benign missed/misplaced underline (the resolver still only opens files that exist).
        const cols = term.cols;
        let text = "";
        let row = start;
        for (;;) {
          const line = buf.getLine(row);
          if (!line) break;
          text += line.translateToString(false);
          const next = buf.getLine(row + 1);
          if (next?.isWrapped) row++;
          else break;
        }
        const re = new RegExp(PATH_SOURCE, "g");
        const links: ILink[] = [];
        let m: RegExpExecArray | null;
        while ((m = re.exec(text))) {
          const raw = m[0];
          const s = m.index;
          const e = s + raw.length - 1;
          links.push({
            range: {
              start: { x: (s % cols) + 1, y: start + Math.floor(s / cols) + 1 },
              end: { x: (e % cols) + 1, y: start + Math.floor(e / cols) + 1 },
            },
            text: raw,
            activate: (ev: MouseEvent, matched: string) => {
              if (!openModHeld(ev)) return;
              void openPath(matched);
            },
          });
        }
        callback(links.length ? links : undefined);
      },
    });

    // VS Code-parity key chords. xterm sends a bare `\r` for Enter (Shift or not),
    // so `claude` can't tell Shift+Enter apart; and Cmd+Backspace isn't wired to a
    // delete sequence. Emit the right bytes and skip xterm's default for these two.
    // (Option+Backspace is left to xterm's native macOptionIsMeta handling, which
    // already produces delete-word.)
    // Clipboard: xterm's canvas isn't a text input, so copy/paste must be wired by hand.
    // macOS uses Cmd+C / Cmd+V; Windows & Linux use Ctrl+Shift+C / Ctrl+Shift+V, plus the
    // "smart" Ctrl+C that copies the current selection (then releases it so a second
    // Ctrl+C still sends SIGINT) and Ctrl+V to paste — matching Windows Terminal.
    // Written on the Rust side for the same reason paste reads there: WebKit only allows a
    // browser clipboard write inside a user gesture, and an OSC 52 copy arrives from the
    // PTY some milliseconds after the mouse-up that caused it.
    const writeClipboard = (text: string) => {
      void invoke("clipboard_write_text", { text }).catch(() =>
        navigator.clipboard.writeText(text).catch(() => {}),
      );
    };
    const copySelection = () => {
      const sel = term.getSelection();
      if (sel) writeClipboard(sel);
      term.clearSelection();
    };
    // OSC 52: how a copy made INSIDE the pane gets out. tmux sends one when a copy-mode
    // selection is copied (`set-clipboard on`) -- which is what a drag is in an agent pane
    // whose agent has exited -- and agents with their own selection send one too. xterm has
    // no built-in handler, so without this every such copy was silently dropped.
    const osc52 = term.parser.registerOscHandler(52, (data) => {
      const text = parseOsc52(data);
      if (text !== null) writeClipboard(text);
      return true;
    });
    // Read the clipboard on the Rust side, not via `navigator.clipboard.readText()`:
    // WKWebView gates browser clipboard reads behind a native "Paste" consent popup
    // (macOS 26+) and the canvas terminal has no editable target for it, so the browser
    // path silently fails. Rust reads the OS clipboard directly. A clipboard image comes
    // back as a temp-PNG path, which Claude Code's TUI attaches as a file.
    const pasteClipboard = () => {
      void invoke<{ kind: "text" | "image" | "empty"; text?: string; path?: string }>(
        "clipboard_read_for_paste",
      )
        .then((r) => {
          if (disposedRef.current) return;
          if (r.kind === "text" && r.text) term.paste(r.text);
          else if (r.kind === "image" && r.path) term.paste(r.path);
        })
        .catch((e) => {
          // The one way this fails is a picture on the clipboard that could not be written
          // to a file for the agent to read. The paste key then used to do nothing at all.
          tellError(
            "Could not paste: the picture on the clipboard could not be saved as a file. Copy it again and paste once more.",
            e,
            "paste",
          );
        });
    };

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const k = e.key.toLowerCase();
      // Copy
      if (k === "c" && !e.altKey) {
        // !e.shiftKey: Cmd+C is the only mac copy binding -- nobody copies with
        // Cmd+Shift+C -- so excluding it here costs nothing and closes the one remaining
        // overlap with the canvas toggle (Cmd/Ctrl+Shift+C), which on mac now relies on
        // this NOT firing rather than on a blanket terminal guard (see App.tsx).
        const macCopy = isMac && e.metaKey && !e.ctrlKey && !e.shiftKey;
        const winCopyShift = !isMac && e.ctrlKey && e.shiftKey;
        const winCopySmart = !isMac && e.ctrlKey && !e.shiftKey && term.hasSelection();
        if (macCopy || winCopyShift || winCopySmart) {
          if (term.hasSelection()) {
            copySelection();
            e.preventDefault();
            return false;
          }
          // No selection on Windows Ctrl+C → fall through so it sends SIGINT.
          if (winCopyShift) {
            e.preventDefault();
            return false;
          }
        }
      }
      // Paste (Ctrl+V and Ctrl+Shift+V both paste on Windows/Linux; Cmd+V on macOS)
      if (k === "v" && !e.altKey) {
        const macPaste = isMac && e.metaKey && !e.ctrlKey;
        const winPaste = !isMac && e.ctrlKey;
        if (macPaste || winPaste) {
          e.preventDefault();
          pasteClipboard();
          return false;
        }
      }
      const plain = !e.ctrlKey && !e.metaKey;
      // Shift+Enter → newline (same ESC CR that the working Option+Enter sends)
      if (e.key === "Enter" && e.shiftKey && !e.altKey && plain) {
        e.preventDefault();
        writeSeq("\x1b\r");
        return false;
      }
      // Cmd+Backspace → delete to start of line (Ctrl-U)
      if (e.key === "Backspace" && e.metaKey && !e.altKey && !e.ctrlKey) {
        e.preventDefault();
        writeSeq("\x15");
        return false;
      }
      // Cmd+Left / Cmd+Right → start / end of line (readline Ctrl-A / Ctrl-E). VS Code parity.
      if (e.key === "ArrowLeft" && e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey) {
        e.preventDefault();
        writeSeq("\x01");
        return false;
      }
      if (e.key === "ArrowRight" && e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey) {
        e.preventDefault();
        writeSeq("\x05");
        return false;
      }
      return true;
    });

    // --- Mouse ownership for a bare shell pane (the WHY is in terminalMouse.ts) ---
    // tmux runs with `mouse on`, which the wheel needs and the buttons must not have: in a
    // pane whose program wants no mouse, tmux answers a drag with `copy-mode -M` (the
    // `[0/27]` badge and a stray second cursor) and a right-click with its own
    // Split/Kill `display-menu`. Refusing to enter mouse REPORTING hands selection,
    // word/line click and the context menu below back to xterm — the behaviour a native
    // terminal has whenever the foreground program is not asking for the mouse.
    // Agent panes are left alone: Claude Code turns tracking on itself, so tmux already
    // forwards their events to the program, which is the correct native answer there.
    // Trade: a mouse-aware TUI run INSIDE this shell (vim `set mouse=a`) loses the mouse.
    //
    // ALL OF IT is a workaround for tmux, so none of it may apply to a pane that has no
    // tmux under it — Windows above all, where tmux does not exist and the shell is a bare
    // cmd.exe. There, nothing consumes the re-encoded wheel report and xterm's own buffer
    // IS the real history, so swallowing the gesture just made shell panes unscrollable.
    // Read lazily, inside the handlers: `tmuxAvailable` is probed asynchronously at boot
    // and this effect never re-runs, so deciding at mount would let a pane that beat the
    // probe pin the wrong answer for its whole life.
    const underTmux = () => {
      const st = useStore.getState();
      return st.persistSessions && st.tmuxAvailable !== false;
    };
    const mouseDisposables: IDisposable[] = [];
    if (shellOnly) {
      for (const final of ["h", "l"] as const) {
        mouseDisposables.push(
          term.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
            if (!underTmux()) return false; // no tmux to fight — xterm owns the mouse
            const { mouse, other } = partitionMouseModes(params);
            if (mouse.length === 0) return false; // not ours — xterm's own handler runs
            // A combined `CSI ? 1002;1006 h` still owes its other half; replay it.
            if (other.length > 0) term.write(decPrivateSeq(other, final));
            return true;
          }),
        );
      }
      // The wheel is the half tmux keeps. Re-encode the gesture as the report xterm would
      // have sent and never scroll xterm's own buffer, which under tmux holds repaint
      // fragments rather than history.
      let wheelCarry = 0;
      term.attachCustomWheelEventHandler((ev) => {
        // No tmux under this pane: xterm's buffer holds the real history, so let it scroll.
        if (!underTmux()) return true;
        // Defensive: if the swallow above ever stops taking (an xterm upgrade moving the
        // parser registry), hand the wheel back instead of leaving the pane unscrollable.
        if (term.modes.mouseTrackingMode !== "none") return true;
        // Do NOT bail out on `term.buffer.active.type === "alternate"`. tmux is itself a
        // full-screen program to this xterm, so the buffer is ALWAYS alternate under it and
        // the check sent every wheel to xterm's arrow-key fallback -- the wheel walked the
        // shell's history instead of scrolling. Whether the INNER program is full-screen is
        // tmux's knowledge (`#{alternate_on}`), and its WheelUpPane binding decides there.
        const host = innerRef.current;
        if (!host) return true;
        const rect = host.getBoundingClientRect();
        const moved = wheelLines(
          wheelCarry,
          ev.deltaY,
          ev.deltaMode,
          rect.height / term.rows,
          term.rows,
        );
        wheelCarry = moved.acc;
        if (moved.lines !== 0) {
          const { col, row } = cellFromPoint(
            ev.clientX - rect.left,
            ev.clientY - rect.top,
            rect.width,
            rect.height,
            term.cols,
            term.rows,
          );
          writeSeq(sgrWheelReport(moved.lines < 0 ? "up" : "down", col, row));
        }
        return false;
      });
    }

    // Right-click: copy the selection if there is one, otherwise paste — the classic
    // terminal convention (and the discoverable path for users without the key chords).
    const onContextMenu = (ev: MouseEvent) => {
      ev.preventDefault();
      if (term.hasSelection()) copySelection();
      else pasteClipboard();
    };
    innerRef.current?.addEventListener("contextmenu", onContextMenu);
    // A click inside a parked or stopped pane resumes it, the same as a key does.
    const onWakeClick = () => {
      wakeRef.current();
    };
    innerRef.current?.addEventListener("mousedown", onWakeClick);

    termRef.current = term;
    const unregister = registerTerminal(term);
    fitRef.current = fit;

    // Re-fit when the host area changes size (window resize, panel toggles).
    //
    // On the canvas the box is `logical × zoom`, so a ZOOM changes it too — and refitting
    // for a zoom is exactly what must not happen: it renegotiates cols/rows with the PTY
    // and reflows the agent's output. The box and the font scale by the same factor, so
    // the grid is already correct; only a change in the LOGICAL size (the resize grip)
    // is a real resize — see `fitInputsChanged`, which every fit path below asks.
    const ro = new ResizeObserver(() => {
      if (!visibleRef.current) return;
      if (!fitInputsChanged()) return;
      scheduleFit();
    });
    if (innerRef.current) ro.observe(innerRef.current);

    // Web fonts can settle after first paint, changing cell metrics — refit then.
    //
    // Deliberately NOT behind fitInputsChanged(): this is a font-FAMILY metrics change (the
    // fallback face swapping for the real one), not a box or base-font-size change, so the
    // gate cannot see it and would wrongly skip, leaving the terminal on cols computed from
    // the fallback font's cell width for the rest of its life. Fires once, at startup.
    void document.fonts?.ready.then(() => {
      if (visibleRef.current) scheduleFit();
    });

    // Window resize (including fullscreen / Stage Manager) — same gate as the ResizeObserver
    // above, and for the same reason: at a non-1 canvas zoom the box moves without the logical
    // size moving, and refitting there is the PTY-reflow-on-zoom bug arriving another way.
    const onWinResize = () => {
      if (visibleRef.current && fitInputsChanged()) scheduleFit();
    };
    window.addEventListener("resize", onWinResize);

    return () => {
      unregister();
      disposedRef.current = true;
      // Unmounting is a DETACH, never a teardown: the session keeps running in Rust exactly
      // as it was, and the next mount attaches to it. So no markEnded, pty_kill,
      // stop_session or pty_resize here. The attachment id makes Rust ignore this if a
      // newer mount has already swapped its own channel in.
      if (attachedRef.current) {
        attachedRef.current = false;
        void invoke("pty_detach", { sessionId, attachment: attachmentRef.current }).catch(
          () => {},
        );
      }
      pendingInputRef.current = [];
      spawnPendingRef.current = null;
      if (resizeTimer.current) window.clearTimeout(resizeTimer.current);
      window.removeEventListener("resize", onWinResize);
      ro.disconnect();
      linkDisposable.dispose();
      window.removeEventListener("keydown", onMod, true);
      window.removeEventListener("keyup", onMod, true);
      window.removeEventListener("blur", onBlur);
      innerRef.current?.removeEventListener("contextmenu", onContextMenu);
      innerRef.current?.removeEventListener("mousedown", onWakeClick);
      mouseDisposables.forEach((d) => d.dispose());
      osc52.dispose();
      // Renderer addon first, xterm second — see disposePane. React runs this cleanup
      // before the renderer effect's own, so a bare term.dispose() here would be the one
      // that disposes the addon, and its throw would take the whole UI down with it.
      disposePane(rendererRef.current, term);
      rendererRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Renderer addon, swapped in place when Settings → Terminal changes. Swapping the addon
  // is the whole point of keeping this separate from the effect above: the xterm instance
  // and its PTY survive untouched, so a renderer change costs a repaint and nothing else.
  // Placed after the create effect, so `termRef.current` is already populated on mount.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    rendererRef.current = attachRenderer(term, rendererPref, REAL_ADDONS);
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, [rendererPref]);

  // Track latest `visible` for the ResizeObserver closure.
  const visibleRef = useRef(visible);

  // Read by the ResizeObserver closure, which is created once. A layout effect so the ref
  // is current before the browser can deliver a resize for the box this scale just changed.
  const canvasScaleRef = useRef(canvasScale);
  useLayoutEffect(() => {
    canvasScaleRef.current = canvasScale;
  }, [canvasScale]);

  /** The logical size AND base font size this terminal last fitted at. Both, because a fit's
   *  result depends on the box and the cell metrics, and only one of the two things that
   *  change `options.fontSize` should cause a refit — see fitInputsChanged. */
  const lastFitRef = useRef<{ w: number; h: number; base: number } | null>(null);

  useEffect(() => {
    visibleRef.current = visible;
    if (!visible) return;
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return;

    requestAnimationFrame(() => {
      // The font-zoom effect skips a hidden terminal (see its own guard) so as not to
      // rebuild an atlas nobody is looking at. Apply that pending size now, BEFORE the fit
      // gate below reads the base font -- otherwise a fit that does run here would compute
      // cols/rows from the stale cell metrics this pane still had while backgrounded.
      const base = TERM_BASE_FONT + useStore.getState().fontZoom;
      const wanted =
        canvasScaleRef.current === undefined ? base : fontForZoom(canvasScaleRef.current, base);
      if (term.options.fontSize !== wanted) term.options.fontSize = wanted;

      // Gated the same way as every other fit path: on the canvas `visible` toggles on
      // every zoom step and every pan that scrolls a card in or out (viewport culling), so
      // an unconditional fit() here would reflow a running agent on a reveal that never
      // changed its logical size or base font.
      if (fitInputsChanged()) {
        try {
          fit.fit();
        } catch {
          /* not measurable yet */
        }
      }
      // A pane that was hidden mid-frame can come back showing a stale composite -- the
      // same failure a re-attach has. Cheap, and only on the transition to visible.
      try {
        term.refresh(0, term.rows - 1);
      } catch {
        /* not measurable yet */
      }
      const cols = term.cols;
      const rows = term.rows;

      if (attachedRef.current) {
        void invoke("pty_resize", { sessionId, cols, rows }).catch(() => {});
      } else {
        // Not attached yet in THIS mount. The process may not exist, may have been started
        // headless by useSessionStarter, or may have been left running by an earlier mount.
        const rt = runtimeOf(sessionId);
        const action = onMountAction({
          shellOnly,
          stopped,
          parked,
          dirReady,
          spawned: rt.spawned,
          spawnedDir: rt.spawnedDir,
          workingDirectory,
        });
        if (action === "attach") {
          attach(cols, rows);
        } else if (action === "respawn-shell") {
          respawnShell();
        } else if (action === "hint-stopped" && hintShownRef.current !== "stopped") {
          // A fresh xterm for a stopped session is empty: say why. Cleared by the attach
          // that answers it.
          hintShownRef.current = "stopped";
          resetOnAttachRef.current = true;
          term.write(STOPPED_HINT);
        } else if (action === "hint-parked" && hintShownRef.current !== "parked") {
          // Back from the last run, not asked for yet: say so instead of starting an agent
          // nobody requested. The hint is cleared by the attach that answers it.
          hintShownRef.current = "parked";
          resetOnAttachRef.current = true;
          term.write(PARKED_HINT);
        }
        // "wait": the directory is not confirmed yet; dirReady is a dep, so this runs again.
      }
      // Only the agent terminal pulls focus on reveal; the right-panel shell opts out
      // (focusOnReveal=false on a session switch) so it can't steal focus from Claude.
      // The effect re-subscribes on every `visible` change, so this captures the value
      // at the moment of reveal.
      //
      // A session revealed with the rich view open must NOT pull focus either: the
      // terminal is behind the chat pane, so focusing it would put the caret somewhere
      // invisible and swallow the next thing typed. The same goes for one under a review.
      if (focusOnReveal && !chatOpenRef.current && !coveredByReview(document, shellOnly)) term.focus();
      // Late fallback: catches a fit whose inputs settle AFTER the first frame -- the
      // gate must be evaluated INSIDE the timeout callback, not before it, or it would
      // just re-read the same DOM/store state the immediate fit above already saw and
      // could never answer differently. The reason this exists at all, traced against
      // docs/superpowers/specs/2026-07-07-editor-polish-tier2-design.md §6: the View-menu
      // font zoom skips fitting a HIDDEN terminal (see that effect's own comment), so a
      // zoom applied while this pane was backgrounded leaves cols/rows stale until reveal
      // -- this is "the existing reveal-refit path" that design doc names. Gated the same
      // as the fit above, and for the same reason: a canvas zoom changes neither the box
      // nor the base font, so it still never fires here, but a base-font change made while
      // hidden does and must still be corrected on reveal.
      window.setTimeout(() => {
        if (fitInputsChanged()) scheduleFit();
      }, 120);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, dirReady, stopped, parked]);

  // (Eager restore-on-open used to live here. Starting sessions without a visible terminal
  // is now `useSessionStarter`'s job, mounted in App; this view only attaches.)

  // Shell-only: the resolved directory changed after spawn — a confirmed worktree was
  // deleted (fall back to the project root) or a deleted one came back. Compared against
  // the RUNTIME's directory, so this also fires on mount when the directory changed while
  // no terminal was mounted. `respawnShell` does nothing for an agent terminal.
  useEffect(() => {
    if (!shellOnly) return;
    const rt = runtimeOf(sessionId);
    if (!rt.spawned || rt.spawnedDir === workingDirectory) return;
    respawnShell();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workingDirectory]);

  // Session hibernate: the user stopped or restarted this session WHILE this terminal was
  // mounted. (A terminal mounted on an already-stopped session gets its hint from the
  // reveal path's `onMountAction`.)
  //
  // Tearing an AGENT's processes down without deleting the session happens only on an
  // explicit user gesture (tab close, sidebar Stop, bulk stop-idle), in Rust. Tab switches,
  // layout changes, group moves and directory changes must still never reach an agent.
  const prevStoppedRef = useRef(stopped);
  useEffect(() => {
    const was = prevStoppedRef.current;
    prevStoppedRef.current = stopped;
    if (was === stopped) return; // first run, or a re-render with no transition

    if (stopped) {
      // Never ran, in this mount or headless — nothing to do. `attachedRef` is checked too
      // because useSessionStarter may already have marked the runtime ended: it reacts to
      // the same store change synchronously, before this effect runs.
      if (!attachedRef.current && !runtimeOf(sessionId).spawned) return;
      // End the runtime FIRST (bumps the gen) so the doomed PTY's trailing frames
      // (including its "[process exited]" notice) can't paint over the stop marker below.
      // The starter may have done it already; a second call only bumps the gen again.
      markEnded(sessionId, "stopped");
      attachedRef.current = false;
      resetOnAttachRef.current = true;
      // Deliberately NO reset() here: a stopped tab keeps showing where the session got to.
      // The clear happens at the NEXT attach, just before Rust replays the snapshot.
      if (hintShownRef.current !== "stopped") {
        hintShownRef.current = "stopped";
        termRef.current?.write("\r\n" + STOPPED_HINT);
      }
      // No pty_kill here. Tearing down the processes belongs to the `stop_session` /
      // `stop_idle_sessions` command that set this flag, and it uses RETIRE. `pty_kill` is
      // DESTROY — it would delete the scrollback snapshot the resume depends on, so a
      // second teardown from this side would quietly undo the feature.
      return;
    }

    // Restarting. Only attach if this pane is actually on screen; a hidden one picks it up
    // through the reveal path above (which also gates on `stopped`).
    // The repaint nudge lives in attach, so it covers this path and the reveal path
    // equally — a stopped session can resume through either, depending on whether its pane
    // was already on screen when the flag cleared.
    const term = termRef.current;
    if (!term || !visibleRef.current || !dirReady) return;
    attach(term.cols || 80, term.rows || 24);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopped]);

  // App-wide font zoom (View menu) and canvas zoom, which reach the terminal the same way:
  // by changing the rasterized glyph size rather than by scaling a finished bitmap.
  //
  // Outside the canvas, setting options.fontSize changes cell metrics WITHOUT firing the
  // ResizeObserver (the host box is unchanged), so cols/rows must be renegotiated with the
  // PTY explicitly. ON the canvas the opposite holds and the fit must be skipped: the box
  // already scaled by the same factor, so the grid is right, and refitting would only add
  // +/-1 drift from font-metric rounding -- which resizes the PTY and reflows the agent.
  // Hidden keep-alive terminals skip the fit (0x0 hazard) and pick the new size up through
  // the reveal-refit path.
  //
  // The immediate scheduleFit() below goes through fitInputsChanged() like every other fit
  // path, so the gate's baseline never goes stale behind its back -- a fit that fires
  // without updating lastFitRef is what makes a future caller wrongly think a base change
  // is still pending and refit again for nothing. On the canvas canvasScale === undefined
  // short-circuits first, so the gate is never even consulted there; a base-font change on
  // a canvas terminal is still picked up one reveal later, which is correct -- a base
  // change is a real metrics change and does deserve a fit, unlike a zoom.
  const fontZoom = useStore((s) => s.fontZoom);
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const base = TERM_BASE_FONT + fontZoom;
    const size = canvasScale === undefined ? base : fontForZoom(canvasScale, base);
    if (term.options.fontSize === size) return;
    // A hidden terminal picks the size up on reveal (below). Setting it here would rebuild
    // the glyph atlas for a pane nobody is looking at, which is exactly the cost the
    // canvas's culling exists to avoid.
    if (!visibleRef.current) return;
    term.options.fontSize = size;
    if (canvasScale === undefined && visibleRef.current && fitInputsChanged()) scheduleFit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontZoom, canvasScale]);

  /**
   * Would a fit be answering a real change?
   *
   * Two inputs decide a fit's outcome: the host's LOGICAL (unscaled) box, and the cell
   * metrics, which follow the BASE font size. A canvas zoom moves neither — it scales the box
   * and the effective font by the same factor, so cols/rows are already correct and refitting
   * would only add +/-1 drift that resizes the PTY and reflows the agent. A resize grip moves
   * the box; a View-menu font zoom moves the base. Both of those are real.
   *
   * Baselining the EFFECTIVE font here instead of the base would fire on every canvas zoom,
   * which is exactly the reflow this gate exists to prevent.
   *
   * Updates the baseline when it answers true, so a caller that then fits stays in step.
   */
  function fitInputsChanged(): boolean {
    const el = innerRef.current;
    if (!el) return true; // not measurable — fit, exactly as before this gate existed
    const scale = canvasScaleRef.current || 1; // `||`, not `??`: a 0 scale would divide to Infinity
    const w = el.clientWidth / scale;
    const h = el.clientHeight / scale;
    const base = TERM_BASE_FONT + useStore.getState().fontZoom;
    const last = lastFitRef.current;
    if (last && last.base === base && Math.abs(last.w - w) < 1 && Math.abs(last.h - h) < 1) {
      return false;
    }
    lastFitRef.current = { w, h, base };
    return true;
  }

  function scheduleFit() {
    if (disposedRef.current) return;
    if (resizeTimer.current) window.clearTimeout(resizeTimer.current);
    resizeTimer.current = window.setTimeout(() => {
      const term = termRef.current;
      const fit = fitRef.current;
      if (!term || !fit || disposedRef.current) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      // Only a mount wired to the process negotiates its size; a mount that is not
      // attached yet sends its size with the attach.
      if (attachedRef.current) {
        void invoke("pty_resize", {
          sessionId,
          cols: term.cols,
          rows: term.rows,
        }).catch(() => {});
      }
    }, 80);
  }

  return (
    <div
      className={`term-host ${visible ? "visible" : "hidden"}`}
      style={style}
      onMouseDown={onFocusGroup}
    >
      <div ref={innerRef} className="term-inner" />
      {/* The rich view COVERS the terminal, it does not replace it. `.term-inner` above
          stays mounted and attached the whole time this is on screen. Unmounting the
          xterm disposes it and detaches from the session (the process is Rust's and keeps
          running), but it would lose this pane's screen and scrollback, so an overlay
          must never cause it; and inside a page terminals are never reordered or
          reparented. Closing the pane reveals the terminal exactly as it was, mid-run.

          Companion shells are excluded: they have no transcript, so there would be
          nothing to render but an empty pane over a working shell. */}
      {chatOpen && !shellOnly && (
        <SessionChat sessionId={sessionId} onClose={() => toggleRichView(sessionId)} />
      )}
      {/* IDE diff review: same overlay contract as SessionChat above — covers, never
          replaces. Keyed by diffId so each review mounts a fresh Monaco diff. */}
      {pendingIdeDiff && !shellOnly && !ideDiffHidden && (
        <DiffReviewOverlay key={pendingIdeDiff.diffId} diff={pendingIdeDiff} />
      )}
      {pendingIdeDiff && !shellOnly && ideDiffHidden && (
        <div className="diff-waiting-chip">
          <span>Diff review waiting — answer it in the terminal, or</span>
          <button onClick={() => setDiffHidden(diffKey(pendingIdeDiff), false)}>
            Show diff
          </button>
        </div>
      )}
      {/* Last-turn review: the same covers-never-replaces overlay contract. Below a
          pending diff review in priority -- a live question beats a look back. */}
      {turnReviewOpen && !shellOnly && !(pendingIdeDiff && !ideDiffHidden) && (
        <TurnReviewOverlay sessionId={sessionId} />
      )}
    </div>
  );
}
