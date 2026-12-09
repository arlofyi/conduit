import { describe, expect, it } from "vitest";
import { serial } from "./serial";

describe("sending one thing at a time", () => {
  it("starts the next only when the one before has ended, whichever is slower", async () => {
    const seen: string[] = [];
    const send = serial();
    const slow = () => new Promise<void>((done) => setTimeout(() => (seen.push("closed"), done()), 20));
    const fast = async () => void seen.push("opened");

    send(slow);
    await send(fast);
    expect(seen).toEqual(["closed", "opened"]);
  });

  it("goes on after one that failed", async () => {
    const seen: string[] = [];
    const send = serial();
    send(() => Promise.reject(new Error("offline")));
    await send(async () => void seen.push("next"));
    expect(seen).toEqual(["next"]);
  });
});
