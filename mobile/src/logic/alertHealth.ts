/**
 * Why the phone would stay quiet, in words (Settings), and how an in-app banner buzzes.
 *
 * Conduit asks for sound and vibration, but Android gives the last word to the person: silent
 * mode, Do Not Disturb, or one kind of alert switched off or muted. The app cannot override
 * those. It can read them (modules/bg-watch AlertChannels.health) and say which one it is.
 */
import type { AlertHealth } from "../../modules/bg-watch";
import type { BannerKind } from "./banner";

export interface AlertProblem {
  title: string;
  subtitle: string;
  /** the kind whose Android page fixes it; null: nothing in Conduit's own pages does */
  kind: AlertHealth["channels"][number]["kind"] | null;
}

/** As the channels are named in Android's settings (AlertChannels.kt). */
const NAMES: Record<AlertHealth["channels"][number]["kind"], string> = {
  needs: "Agent needs you",
  failed: "Agent failed",
  finished: "Agent finished",
};

/** The one thing most in the way, or null. */
export function alertProblem(h: AlertHealth | null): AlertProblem | null {
  if (!h) return null;
  // First: it makes the ringer read as silent as well.
  if (h.doNotDisturb)
    return { title: "Do Not Disturb is on", subtitle: "Your phone holds alerts back until it is off, or until you let Conduit through.", kind: null };
  if (h.ringer === "silent")
    return { title: "Your phone is on silent", subtitle: "Alerts appear, without sound or vibration, until you turn silent mode off.", kind: null };
  const off = h.channels.find((c) => !c.shown);
  if (off) return { title: `“${NAMES[off.kind]}” alerts are off`, subtitle: "They were switched off in Android's settings.", kind: off.kind };
  const silent = h.channels.find((c) => !c.sound && !c.vibrates);
  if (silent)
    return { title: `“${NAMES[silent.kind]}” alerts are silent`, subtitle: "Android has their sound and vibration off.", kind: silent.kind };
  const mute = h.channels.find((c) => !c.sound);
  if (mute) return { title: `“${NAMES[mute.kind]}” alerts only vibrate`, subtitle: "Android has their sound off.", kind: mute.kind };
  const still = h.channels.find((c) => !c.vibrates);
  if (still) return { title: `“${NAMES[still.kind]}” alerts don't vibrate`, subtitle: "Android has their vibration off.", kind: still.kind };
  return null;
}

/** The buzz of a banner (wait, buzz, wait, buzz ... ms); null on a silent phone. */
export function buzzFor(kind: BannerKind, ringer: AlertHealth["ringer"] | undefined): number[] | null {
  if (ringer === "silent") return null;
  return kind === "finished" || kind === "stopped" ? [0, 150] : [0, 200, 120, 200];
}
