import { describe, expect, it } from "vitest";
import {
  lastSeenLabel,
  pairCardStep,
  pairCardText,
  qrSvg,
  secondsLeft,
  tailscaleRow,
  type PairCard,
  type TailscaleState,
} from "./mobilePairing";

describe("tailscaleRow", () => {
  it("not installed offers install", () => {
    expect(tailscaleRow({ state: "notInstalled" })).toEqual({
      label: "Tailscale is not installed",
      action: "install",
    });
  });
  it("stopped and needsLogin offer open", () => {
    expect(tailscaleRow({ state: "stopped" })).toEqual({ label: "Tailscale is off on this computer", action: "open" });
    expect(tailscaleRow({ state: "needsLogin" })).toEqual({ label: "Sign in to Tailscale", action: "open" });
  });
  it("running shows tailnet and name, no action", () => {
    const s: TailscaleState = {
      state: "running",
      tailnet: "me.ts.net",
      selfName: "mac",
      dnsName: "mac.me.ts.net",
      ipv4: "100.1.2.3",
      ipv6: null,
      userId: 1,
    };
    expect(tailscaleRow(s)).toEqual({
      label: "Connected · me.ts.net · this computer is mac.me.ts.net",
      action: null,
    });
  });
  it("unknown carries the reason", () => {
    expect(tailscaleRow({ state: "unknown", reason: "boom" })).toEqual({
      label: "Couldn't read Tailscale: boom",
      action: "open",
    });
  });
});

describe("qrSvg", () => {
  it("returns a deterministic svg", () => {
    const a = qrSvg('{"v":1}');
    expect(a.startsWith("<svg")).toBe(true);
    expect(qrSvg('{"v":1}')).toBe(a);
    expect(qrSvg('{"v":2}')).not.toBe(a);
  });
});

describe("lastSeenLabel", () => {
  it("formats", () => {
    expect(lastSeenLabel(null, 1000)).toBe("never");
    expect(lastSeenLabel(990, 1000)).toBe("just now");
    expect(lastSeenLabel(1000 - 300, 1000)).toBe("5 min ago");
    expect(lastSeenLabel(1000 - 7200, 1000)).toBe("2 h ago");
  });
});

describe("secondsLeft", () => {
  it("counts down and clamps at 0", () => {
    expect(secondsLeft(100, 70)).toBe(30);
    expect(secondsLeft(100, 100)).toBe(0);
    expect(secondsLeft(100, 500)).toBe(0);
  });
});

describe("the pairing card", () => {
  const showing: PairCard = { phase: "showing" };
  const scan = { t: "request" as const, req: { id: "pair-1", deviceName: "iPhone", via: "secret" as const } };

  it("stops showing the QR the moment a phone scans it", () => {
    const next = pairCardStep(showing, scan);
    expect(next).toEqual({ phase: "scanned", requestId: "pair-1", deviceName: "iPhone" });
    expect(pairCardText(next)).toContain("iPhone scanned the code");
  });

  it("keeps the QR when a phone asks to pair by address: that spends no code", () => {
    const byAddress = { t: "request" as const, req: { id: "pair-2", deviceName: "Pixel", via: "request" as const } };
    expect(pairCardStep(showing, byAddress)).toBe(showing);
  });

  it("ignores a scan when no QR of its own is up", () => {
    const idle: PairCard = { phase: "idle" };
    expect(pairCardStep(idle, scan)).toBe(idle);
  });

  it("says how its own request ended, and ignores another request's end", () => {
    const scanned = pairCardStep(showing, scan);
    expect(pairCardStep(scanned, { t: "resolved", id: "pair-9", how: "allowed" })).toBe(scanned);
    const allowed = pairCardStep(scanned, { t: "resolved", id: "pair-1", how: "allowed" });
    expect(pairCardText(allowed)).toContain("iPhone is paired");
    expect(pairCardText(pairCardStep(scanned, { t: "resolved", id: "pair-1", how: "declined" }))).toContain("was not paired");
    expect(pairCardText(pairCardStep(scanned, { t: "resolved", id: "pair-1", how: "expired" }))).toContain("in time");
    expect(pairCardText(pairCardStep(scanned, { t: "resolved", id: "pair-1", how: "off" }))).toContain("turned off");
    expect(pairCardText(pairCardStep(scanned, { t: "resolved", id: "pair-1", how: "cancelled" }))).toContain("did not finish");
  });

  it("a new code or a cancel starts over; no line while idle or showing", () => {
    const done: PairCard = { phase: "done", how: "allowed", deviceName: "iPhone" };
    expect(pairCardStep(done, { t: "start" })).toEqual({ phase: "showing" });
    expect(pairCardStep(showing, { t: "cancel" })).toEqual({ phase: "idle" });
    expect(pairCardText({ phase: "idle" })).toBeNull();
    expect(pairCardText(showing)).toBeNull();
  });
});
