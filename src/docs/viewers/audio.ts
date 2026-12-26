// The audio player's rules. Pure.

/** A waveform needs the whole recording decoded in memory; past these it gets a plain bar. */
export const WAVE_MAX_SECONDS = 20 * 60;
export const WAVE_MAX_BYTES = 30 * 1024 * 1024;
export const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export const SKIP = 10;

/** 83.4 is "1:23", 3725 is "1:02:05". */
export function clock(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/** How loud each of `count` equal parts is, from 0 to 1, the loudest being 1. */
export function peaks(samples: Float32Array, count: number): number[] {
  const out = Array.from({ length: count }, (_, i) => {
    let most = 0;
    const end = Math.floor(((i + 1) * samples.length) / count);
    for (let k = Math.floor((i * samples.length) / count); k < end; k++) most = Math.max(most, Math.abs(samples[k]));
    return most;
  });
  const top = Math.max(...out);
  return top > 0 ? out.map((v) => v / top) : out;
}

export function nextSpeed(now: number): number {
  return SPEEDS[(SPEEDS.indexOf(now as (typeof SPEEDS)[number]) + 1) % SPEEDS.length] ?? 1;
}

/** A remembered speed, or 1 for anything that is not one of ours. */
export function speedFrom(raw: string | null): number {
  const n = Number(raw);
  return (SPEEDS as readonly number[]).includes(n) ? n : 1;
}

/** The time a `[[file.m4a#t=83]]` link asks for. */
export function timeOf(heading: string | null | undefined): number | null {
  const m = /^t=(\d+(?:\.\d+)?)/.exec(heading ?? "");
  return m ? Number(m[1]) : null;
}
