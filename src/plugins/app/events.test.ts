import { describe, expect, it, vi } from "vitest";
import { AppEvents } from "./events";

describe("AppEvents", () => {
  it("a throwing listener does not stop the others", () => {
    const ev = new AppEvents(); const seen: unknown[] = []; const errs: unknown[] = [];
    ev.on("hook", () => { throw new Error("x"); });
    ev.on("hook", (p) => seen.push(p));
    ev.emit("hook", 1, (e) => errs.push(e));
    expect(seen).toEqual([1]); expect(errs).toHaveLength(1);
  });
  it("off removes the listener", () => {
    const ev = new AppEvents(); const fn = vi.fn(); const off = ev.on("hook", fn); off();
    ev.emit("hook", 1); expect(fn).not.toHaveBeenCalled();
  });
});
