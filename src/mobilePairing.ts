// Pure helpers for Settings → Mobile and the pair prompt. No store / Tauri imports, so vitest
// (node env) can load it.
import qrcode from "qrcode-generator";

/** Mirrors `tailscale::TailscaleState` (serde tag "state", camelCase). */
export type TailscaleState =
  | { state: "notInstalled" }
  | { state: "stopped" }
  | { state: "needsLogin" }
  | {
      state: "running";
      tailnet: string;
      selfName: string;
      dnsName: string;
      ipv4: string | null;
      ipv6: string | null;
      userId: number;
    }
  | { state: "unknown"; reason: string };

export function tailscaleRow(s: TailscaleState): { label: string; action: "install" | "open" | null } {
  switch (s.state) {
    case "notInstalled":
      return { label: "Tailscale is not installed", action: "install" };
    case "stopped":
      return { label: "Tailscale is off on this computer", action: "open" };
    case "needsLogin":
      return { label: "Sign in to Tailscale", action: "open" };
    case "running":
      return { label: `Connected · ${s.tailnet} · this computer is ${s.dnsName}`, action: null };
    case "unknown":
      return { label: `Couldn't read Tailscale: ${s.reason}`, action: "open" };
  }
}

/** Mirrors `pairing::QrPayload`. */
export interface QrPayload {
  v: number;
  macName: string;
  dnsName: string;
  ip: string;
  port: number;
  secret: string;
}

/** Mirrors `pairing::PairRequestView`; `expiresAt` is unix SECONDS. */
export interface PairRequest {
  id: string;
  deviceName: string;
  code: string;
  login: string | null;
  peer: string;
  via: "secret" | "request";
  expiresAt: number;
}

/** Mirrors `mobile_devices::DeviceView`; timestamps are unix seconds. */
export interface MobileDevice {
  id: string;
  name: string;
  tailscaleLogin: string | null;
  createdAt: number;
  lastSeen: number | null;
}

export interface MobileSettings {
  enabled: boolean;
  port: number | null;
  /** paired phones may open this computer's local web apps (port mirroring) */
  mirroring: boolean;
  devices: MobileDevice[];
}

export function qrSvg(text: string): string {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

export function secondsLeft(expiresAt: number, now: number): number {
  return Math.max(0, Math.floor(expiresAt - now));
}

/** "never" / "just now" / "5 min ago" … for a unix-seconds timestamp. */
export function lastSeenLabel(lastSeen: number | null, now: number): string {
  if (lastSeen == null) return "never";
  const d = Math.max(0, now - lastSeen);
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
  return `${Math.floor(d / 86400)} d ago`;
}

/**
 * What the Settings -> Mobile pairing card shows. A QR code is single-use: the moment a phone
 * scans it the secret is spent on this computer (`pairing::consume_secret`), so the card must
 * stop drawing it -- a second phone scanning the same picture is refused.
 */
export type PairCard =
  | { phase: "idle" }
  /** the QR is on screen and still good */
  | { phase: "showing" }
  /** a phone scanned it; the 4-digit prompt is up and waits for Allow or Deny */
  | { phase: "scanned"; requestId: string; deviceName: string }
  /** that request ended (`how` is `pair-resolved`'s word) */
  | { phase: "done"; how: string; deviceName: string };

export type PairCardEvent =
  | { t: "start" }
  | { t: "cancel" }
  | { t: "request"; req: Pick<PairRequest, "id" | "deviceName" | "via"> }
  | { t: "resolved"; id: string; how: string };

export function pairCardStep(card: PairCard, ev: PairCardEvent): PairCard {
  switch (ev.t) {
    case "start":
      return { phase: "showing" };
    case "cancel":
      return { phase: "idle" };
    case "request":
      // Only a scan spends the code. A phone asking to pair by address (`via: "request"`)
      // leaves the QR good.
      if (card.phase !== "showing" || ev.req.via !== "secret") return card;
      return { phase: "scanned", requestId: ev.req.id, deviceName: ev.req.deviceName };
    case "resolved":
      if (card.phase !== "scanned" || card.requestId !== ev.id) return card;
      return { phase: "done", how: ev.how, deviceName: card.deviceName };
  }
}

/** The line under the card once its code is spent; null while idle or showing the QR. */
export function pairCardText(card: PairCard): string | null {
  if (card.phase === "scanned") {
    return `${card.deviceName} scanned the code. Compare the 4 digits in the prompt with the phone, then choose Allow or Deny.`;
  }
  if (card.phase !== "done") return null;
  switch (card.how) {
    case "allowed":
      return `${card.deviceName} is paired. Each code works once: start again to pair another phone.`;
    case "declined":
      return `${card.deviceName} was not paired. Start again for a new code.`;
    case "expired":
      return "Nobody answered the prompt in time, so the phone was not paired. Start again for a new code.";
    case "off":
      return "Mobile access was turned off, so the phone was not paired.";
    case "failed":
      return "The phone could not be saved. Start again for a new code.";
    default:
      // "cancelled" (the phone left), "replaced" (a newer request from the same phone)
      return "That pairing did not finish. Start again for a new code.";
  }
}
