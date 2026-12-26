import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { openSidecar } from "../sidecarOpen";
import { sidecarPath } from "../sidecar";
import { displayName } from "../vaultTree";
import { SKIP, WAVE_MAX_BYTES, WAVE_MAX_SECONDS, clock, nextSpeed, peaks, speedFrom } from "./audio";
import { OpenInApp } from "./OpenInApp";

const SPEED_KEY = "conduit.docs.audioSpeed";
const BARS = 160;

function readSpeed(): number {
  try {
    return speedFrom(localStorage.getItem(SPEED_KEY));
  } catch {
    return 1;
  }
}

const ICONS = {
  play: "M5 3.200v9.600L13 8z",
  pause: "M4.500 3h2.500v10H4.500zM9 3h2.500v10H9z",
};

/** A recording: play, a waveform to seek on, speed, and a note at the moment being heard. */
export function AudioPlayer({ path, url, blob, start, onUnplayable }: { path: string; url: string; blob: Blob; start: number | null; onUnplayable: () => void }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [speed, setSpeed] = useState(readSpeed);
  const [wave, setWave] = useState<number[] | null>(null);

  useEffect(() => {
    if (audio.current) audio.current.playbackRate = speed;
  }, [speed, url]);

  const seek = (to: number) => {
    const el = audio.current;
    if (!el || !length) return;
    el.currentTime = Math.max(0, Math.min(length, to));
    setTime(el.currentTime);
  };
  // A link to a moment, once there is something to seek in.
  useEffect(() => {
    if (start !== null) seek(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, length > 0]);

  useEffect(() => {
    if (!length || length > WAVE_MAX_SECONDS || blob.size > WAVE_MAX_BYTES) return;
    let live = true;
    // Decoded at a low rate: enough for a picture, a sixth of the memory.
    void blob
      .arrayBuffer()
      .then((b) => new OfflineAudioContext(1, 1, 8000).decodeAudioData(b))
      .then((d) => live && setWave(peaks(d.getChannelData(0), BARS)))
      // It still plays; there is only no picture of it.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [blob, length]);

  const toggle = () => {
    const el = audio.current;
    if (!el) return;
    if (el.paused) void el.play().catch(onUnplayable);
    else el.pause();
  };
  const faster = () => {
    const next = nextSpeed(speed);
    setSpeed(next);
    try {
      localStorage.setItem(SPEED_KEY, String(next));
    } catch {
      // Only remembered when it can be.
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // Space on a button presses that button.
    if (e.key === " " && (e.target as HTMLElement).tagName !== "BUTTON") toggle();
    else if (e.key === "ArrowLeft") seek(time - (e.shiftKey ? 1 : SKIP));
    else if (e.key === "ArrowRight") seek(time + (e.shiftKey ? 1 : SKIP));
    else if (e.key === "Home") seek(0);
    else if (e.key === "End") seek(length);
    else return;
    e.preventDefault();
  };
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.type === "pointerdown") e.currentTarget.setPointerCapture(e.pointerId);
    else if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const box = e.currentTarget.getBoundingClientRect();
    seek(((e.clientX - box.left) / box.width) * length);
  };

  const done = length ? time / length : 0;
  const canNote = sidecarPath(path) !== null && !/^_conduit\//i.test(path);
  return (
    <div className="docs-audio" onKeyDown={onKeyDown}>
      <audio
        ref={audio}
        src={url}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onDurationChange={(e) => {
          const d = e.currentTarget.duration;
          setLength(Number.isFinite(d) ? d : 0);
          e.currentTarget.playbackRate = speed;
        }}
        onError={onUnplayable}
      />
      <div className="docs-audio-title">{displayName(path)}</div>
      <div
        className={`docs-audio-track${wave ? "" : " plain"}`}
        role="slider"
        tabIndex={0}
        aria-label="Position"
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.round(time)}
        aria-valuetext={`${clock(time)} of ${clock(length)}`}
        onPointerDown={drag}
        onPointerMove={drag}
      >
        {wave ? (
          wave.map((v, i) => <i key={i} className={(i + 0.5) / BARS <= done ? "done" : undefined} style={{ height: `${Math.max(4, v * 100)}%` }} />)
        ) : (
          <b style={{ width: `${done * 100}%` }} />
        )}
      </div>
      <div className="docs-audio-times">
        <span>{clock(time)}</span>
        <span>{clock(length)}</span>
      </div>
      <div className="docs-audio-row">
        <button className="docs-btn docs-audio-speed" onClick={faster} aria-label={`Speed ${speed} times`} title="Playback speed">
          {speed}×
        </button>
        <span className="docs-audio-main">
          <button className="docs-btn" onClick={() => seek(time - SKIP)} aria-label={`Back ${SKIP} seconds`}>
            −{SKIP} s
          </button>
          <button className="docs-audio-play" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
            <svg viewBox="0 0 16 16" width="20" height="20" aria-hidden="true" fill="currentColor">
              <path d={playing ? ICONS.pause : ICONS.play} />
            </svg>
          </button>
          <button className="docs-btn" onClick={() => seek(time + SKIP)} aria-label={`Forward ${SKIP} seconds`}>
            +{SKIP} s
          </button>
        </span>
        <OpenInApp path={path} />
      </div>
      {canNote && (
        <button className="docs-btn docs-audio-note" onClick={() => void openSidecar(path, { time: Math.floor(time) })}>
          Add a note at {clock(time)}
        </button>
      )}
    </div>
  );
}
