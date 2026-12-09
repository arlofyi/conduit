import {
  controlRow,
  IDLE,
  LIFECYCLE_TIMEOUT_MS,
  lifecycleStep,
  needsRestart,
  NOT_CONNECTED_DETAIL,
  PRIVATE_CONTROL,
  STARTED,
  START_TIMED_OUT,
  STOP_TIMED_OUT,
} from "./sessionSheet";

describe("controlRow", () => {
  it("is on, with its own line, only when connected and not private", () => {
    expect(controlRow({ silo: false, ready: true, detail: "Stop the current turn" })).toEqual({ disabled: false, detail: "Stop the current turn" });
  });
  it("is off while not connected, and says why", () => {
    expect(controlRow({ silo: false, ready: false, detail: "x" })).toEqual({ disabled: true, detail: NOT_CONNECTED_DETAIL });
  });
  it("a private session's reason wins: connecting would not help", () => {
    expect(controlRow({ silo: true, ready: false, detail: "x" })).toEqual({ disabled: true, detail: PRIVATE_CONTROL });
    expect(controlRow({ silo: true, ready: true, detail: "x" }).disabled).toBe(true);
  });
});

describe("lifecycleStep", () => {
  it("does nothing while idle", () => {
    expect(lifecycleStep(IDLE, { stopped: true, now: 5 })).toEqual({ next: IDLE });
  });
  it("a restart starts the session only once the list shows it stopped", () => {
    const l = { phase: "stopping" as const, at: 1000 };
    expect(lifecycleStep(l, { stopped: false, now: 1500 })).toEqual({ next: l });
    expect(lifecycleStep(l, { stopped: null, now: 1500 })).toEqual({ next: l });
    expect(lifecycleStep(l, { stopped: true, now: 2000 })).toEqual({ next: { phase: "starting", at: 2000 }, wake: true });
  });
  it("a restart whose stop never shows is given up, and nothing is started", () => {
    const r = lifecycleStep({ phase: "stopping", at: 1000 }, { stopped: false, now: 1000 + LIFECYCLE_TIMEOUT_MS });
    expect(r).toEqual({ next: IDLE, note: { text: STOP_TIMED_OUT, ok: false } });
    expect(r.wake).toBeUndefined();
  });
  it("a start ends when the list shows the session running, and attaches again", () => {
    const l = { phase: "starting" as const, at: 1000 };
    expect(lifecycleStep(l, { stopped: true, now: 1500 })).toEqual({ next: l });
    expect(lifecycleStep(l, { stopped: false, now: 3000 })).toEqual({ next: IDLE, wake: true, note: { text: STARTED, ok: true } });
  });
  it("a start the computer never shows is reported, not left spinning", () => {
    expect(lifecycleStep({ phase: "starting", at: 0 }, { stopped: true, now: LIFECYCLE_TIMEOUT_MS })).toEqual({
      next: IDLE,
      note: { text: START_TIMED_OUT, ok: false },
    });
    // a session running by the deadline still counts as started
    expect(lifecycleStep({ phase: "starting", at: 0 }, { stopped: false, now: LIFECYCLE_TIMEOUT_MS }).note?.ok).toBe(true);
  });
});

describe("needsRestart", () => {
  it("reads the computer's own words (session_options.rs)", () => {
    expect(needsRestart("Effort applies when the session next starts.")).toBe(true);
    expect(needsRestart("Model applies when the session next starts.")).toBe(true);
    expect(needsRestart("Moved to Work. It is mid-turn, so the switch applies when the session next starts.")).toBe(true);
    expect(needsRestart("Restarting to apply.")).toBe(false);
    expect(needsRestart("Switched to opus.")).toBe(false);
    expect(needsRestart(null)).toBe(false);
  });
});
