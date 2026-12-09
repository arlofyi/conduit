import type { BrowserInput, BrowserTab } from "@rooms/shared";
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type WheelEvent } from "react";
import { sendBrowserInput, setBrowserView, useAgentPointer, watchFrames } from "@agents/api/browserLive";
import { Spinner } from "@agents/components/ui";
import { cn } from "@agents/lib/cn";
import { AgentCursor } from "./AgentCursor";

/** A moving pointer is sent no more often than this. The page does not need every pixel of the way. */
const MOVE_EVERY_MS = 40;

const BUTTONS = ["left", "middle", "right"] as const;

interface BrowserViewProps {
  tab: BrowserTab;
  /** The agent driving the browser this moment, by name. Null when you are the only one at it. */
  drivenBy: string | null;
}

/**
 * The page itself. What you see is a picture of the tab, sent by the sidecar
 * each time the page changes, and what you do over it (the mouse, the wheel,
 * the keys) is sent back to the real page behind the picture.
 *
 * While an agent drives, the picture is edged in the app's accent, says who
 * is working there, and carries the agent's pointer.
 */
export function BrowserView({ tab, drivenBy }: BrowserViewProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const movedAt = useRef(0);
  const [painted, setPainted] = useState(false);
  /** How many pixels of the pane one pixel of the page takes. One, unless the pane is past the largest page there is. */
  const [scale, setScale] = useState(1);
  const pointer = useAgentPointer();

  // The page is drawn at the size of the pane, so it lays itself out for the room it has.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;

    const report = () => setBrowserView(box.clientWidth, box.clientHeight, true);
    const observer = new ResizeObserver(report);
    observer.observe(box);
    return () => {
      observer.disconnect();
      setBrowserView(box.clientWidth || 1, box.clientHeight || 1, false);
    };
  }, []);

  useEffect(() => {
    setPainted(false);

    return watchFrames(tab.id, (image) => {
      const picture = imageRef.current;
      if (!picture) return;

      picture.src = `data:image/jpeg;base64,${image}`;
      setPainted(true);
    });
  }, [tab.id]);

  /** Where on the page a place on the picture is. */
  function placeOf(event: MouseEvent | WheelEvent): { x: number; y: number } {
    const picture = imageRef.current!;
    const box = picture.getBoundingClientRect();
    const ratio = picture.naturalWidth > 0 ? picture.naturalWidth / box.width : 1;
    return { x: Math.round((event.clientX - box.left) * ratio), y: Math.round((event.clientY - box.top) * ratio) };
  }

  const send = (input: BrowserInput) => sendBrowserInput(tab.id, input);

  function onMove(event: MouseEvent) {
    if (performance.now() - movedAt.current < MOVE_EVERY_MS) return;
    movedAt.current = performance.now();
    send({ kind: "move", ...placeOf(event) });
  }

  function onKey(event: KeyboardEvent, down: boolean) {
    // Command with a key is yours and the app's: copy, paste, the shortcuts. The page gets the rest.
    if (event.metaKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send({ kind: "key", down, key: event.key });
  }

  function onPaste(event: ClipboardEvent) {
    const text = event.clipboardData.getData("text/plain");
    if (!text) return;
    event.preventDefault();
    send({ kind: "text", text });
  }

  return (
    <div className="tw:relative tw:min-h-0 tw:flex-1 tw:bg-black/20">
      <div
        ref={boxRef}
        tabIndex={0}
        role="application"
        aria-label={`${tab.title}, in the browser. Click to type into the page.`}
        onMouseMove={onMove}
        onMouseDown={(event) => {
          event.currentTarget.focus();
          send({ kind: "press", ...placeOf(event), button: BUTTONS[event.button] ?? "left" });
        }}
        onMouseUp={(event) => send({ kind: "release", ...placeOf(event), button: BUTTONS[event.button] ?? "left" })}
        onWheel={(event) => send({ kind: "wheel", ...placeOf(event), deltaX: event.deltaX, deltaY: event.deltaY })}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => onKey(event, true)}
        onKeyUp={(event) => onKey(event, false)}
        onPaste={onPaste}
        className="tw:absolute tw:inset-0 tw:overflow-hidden tw:outline-none"
      >
        <img
          ref={imageRef}
          alt=""
          draggable={false}
          onLoad={(event) => setScale(event.currentTarget.clientWidth / (event.currentTarget.naturalWidth || 1))}
          className={cn("tw:block tw:size-full tw:select-none tw:object-fill tw:transition-opacity tw:duration-150", painted ? "tw:opacity-100" : "tw:opacity-0")}
        />

        {!painted && (
          <div role="status" className="tw:absolute tw:inset-0 tw:flex tw:items-center tw:justify-center tw:gap-2 tw:text-label tw:text-dim">
            <Spinner size={12} /> {tab.loading ? "Loading the page" : "Waiting for the page"}
          </div>
        )}

        {drivenBy && pointer?.tabId === tab.id && <AgentCursor pointer={pointer} scale={scale} />}
      </div>

      {drivenBy && (
        <>
          <div aria-hidden className="tw:browser-driven tw:pointer-events-none tw:absolute tw:inset-0 tw:z-10" />
          <p
            role="status"
            className="tw:pointer-events-none tw:absolute tw:left-1/2 tw:top-0 tw:z-20 tw:flex tw:-translate-x-1/2 tw:animate-pop-in tw:items-center tw:gap-2 tw:rounded-b-card tw:bg-accent tw:px-4 tw:py-1.5 tw:text-ui tw:font-semibold tw:text-[#f4ede6] tw:shadow-menu"
          >
            <span className="tw:size-1.5 tw:animate-pulse tw:rounded-full tw:bg-[#f4ede6]" />
            {drivenBy} is working here
          </p>
        </>
      )}
    </div>
  );
}
