import { describe, expect, it } from "vitest";
import { deliver, type DeliverDeps, type DeliverRequest } from "./phoneDeliver";
import type { SendPlan, SendResult } from "./sessionSendRule";
import delivering from "./phoneDeliver.ts?raw";
import wiring from "./phoneDeliverDeps.ts?raw";

const ask = (over: Partial<DeliverRequest> = {}): DeliverRequest => ({
  key: "phone/m1",
  projectId: "p",
  sessionId: "s",
  text: "hello",
  restart: false,
  session: null,
  ...over,
});

/** Writes down what was done, in order. */
function desk(plan: SendPlan["kind"], over: Partial<DeliverDeps> = {}) {
  const did: string[] = [];
  const deps: DeliverDeps = {
    add: (_p, session, prompt) => did.push(`add ${session.id} ${prompt ?? "-"}`),
    stop: async () => void did.push("stop"),
    plan: async () => ({ kind: plan }) as SendPlan,
    start: async () => {
      did.push("start");
      return { ok: true, how: "started" };
    },
    send: async (_s, text) => {
      did.push(`send ${text}`);
      return { ok: true, how: "started" };
    },
    promptLeft: () => false,
    ...over,
  };
  return { did, deps };
}

const record = (agent: string) => ({ id: "s9", agent }) as DeliverRequest["session"];

describe("a phone's message, handed to the window", () => {
  it("starts a stopped session with the message", async () => {
    const { did, deps } = desk("start-with-prompt");
    expect(await deliver(ask(), deps)).toEqual({ ok: true, onlyStarted: false, message: "" });
    expect(did).toEqual(["send hello"]);
  });

  it("restart stops first, then sends", async () => {
    const { did, deps } = desk("start-with-prompt");
    await deliver(ask({ restart: true }), deps);
    expect(did).toEqual(["stop", "send hello"]);
  });

  // Rust knows whether the agent is ready, asking or gone; the window does not.
  it("never types: a session that is up, or takes no first message, goes back to Rust", async () => {
    const answers: Record<string, string[]> = {
      type: [],
      "wait-then-type": ["start"],
      "start-then-type": ["start"],
      "start-only": ["start"],
    };
    for (const [kind, expected] of Object.entries(answers)) {
      const { did, deps } = desk(kind as SendPlan["kind"]);
      expect(await deliver(ask(), deps), kind).toEqual({ ok: false, onlyStarted: true, message: "" });
      expect(did, kind).toEqual(expected);
    }
  });

  it("the answer carries the reason a start failed", async () => {
    const no: SendResult = { ok: false, reason: "start-failed", message: "Api could not be started." };
    const want = { ok: false, onlyStarted: false, message: "Api could not be started." };
    expect(await deliver(ask(), desk("start-with-prompt", { send: async () => no }).deps)).toEqual(want);
    expect(await deliver(ask(), desk("start-only", { start: async () => no }).deps)).toEqual(want);
    // and something thrown is still an answer, or the message would wait a minute for nothing
    const broken = desk("start-with-prompt", {
      send: async () => {
        throw new Error("boom");
      },
    });
    const got = await deliver(ask(), broken.deps);
    expect(got.ok || got.onlyStarted).toBe(false);
    expect(got.message).not.toBe("");
  });

  it("a session that is gone says so", async () => {
    const got = await deliver(ask(), desk("gone").deps);
    expect(got).toMatchObject({ ok: false, onlyStarted: false });
    expect(got.message).toContain("no longer exists");
  });

  it("a new session is added with its first message, then started", async () => {
    const { did, deps } = desk("gone");
    const got = await deliver(ask({ sessionId: "s9", session: record("claude") }), deps);
    expect(got).toEqual({ ok: true, onlyStarted: false, message: "" });
    expect(did).toEqual(["add s9 hello", "start"]);
  });

  it("a new session whose agent takes no first message is only started", async () => {
    const { did, deps } = desk("gone");
    const got = await deliver(ask({ sessionId: "s9", session: record("gemini") }), deps);
    expect(got).toEqual({ ok: false, onlyStarted: true, message: "" });
    expect(did).toEqual(["add s9 -", "start"]);
  });

  it("a new session with nothing said is simply started", async () => {
    const { did, deps } = desk("gone");
    const got = await deliver(ask({ text: "", sessionId: "s9", session: record("gemini") }), deps);
    expect(got).toEqual({ ok: true, onlyStarted: false, message: "" });
    expect(did).toEqual(["add s9 -", "start"]);
  });

  it("a first message the start did not take is not called delivered", async () => {
    const { deps } = desk("gone", { promptLeft: () => true });
    const got = await deliver(ask({ sessionId: "s9", session: record("claude") }), deps);
    expect(got).toEqual({ ok: false, onlyStarted: true, message: "" });
  });

  // The session starter tries a failed start again by itself. With the message still queued,
  // that delivered what the phone had just been told was not sent.
  it("a new session that did not start keeps nothing of the message", async () => {
    const no: SendResult = { ok: false, reason: "start-failed", message: "No." };
    const throws = async (): Promise<SendResult> => {
      throw new Error("x");
    };
    for (const start of [async () => no, throws]) {
      const taken: string[] = [];
      const { deps } = desk("gone", { start, promptLeft: (s) => taken.push(s) > 0 });
      expect((await deliver(ask({ sessionId: "s9", session: record("claude") }), deps)).ok).toBe(false);
      expect(taken).toEqual(["s9"]);
    }
  });

  it("replaces only the agent, and never types by itself", () => {
    expect(wiring).toContain("stopInPlace(projectId, sessionId, { keepShells: true })");
    expect(wiring).toContain("sendToSession(sessionId, text, { neverType: true })");
  });

  it("delivering leaves the route and the selected tab alone", () => {
    const moves = /selectSession|selectProject|openTab|openToSide|setActive|navigate|stopSession\b|focus:\s*true/;
    for (const source of [delivering, wiring]) expect(source.match(moves)?.[0]).toBeUndefined();
  });
});
