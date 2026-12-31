import { BridgeClient } from "./BridgeClient";
import { SLASH_SUBMIT_DELAY_MS } from "./protocol";

/** The one socket the client opens, with a switch for "open or not". */
class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.last = this;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
}

function client() {
  const c = new BridgeClient({ addresses: ["ws://127.0.0.1:8455"], mac: null }, { onMessage: () => {} });
  return { c, ws: FakeSocket.last! };
}

describe("BridgeClient: every send says whether it went out", () => {
  const real = (globalThis as { WebSocket?: unknown }).WebSocket;
  beforeEach(() => {
    jest.useFakeTimers();
    (globalThis as { WebSocket?: unknown }).WebSocket = FakeSocket;
  });
  afterEach(() => {
    jest.useRealTimers();
    (globalThis as { WebSocket?: unknown }).WebSocket = real;
  });

  it("interrupt and prompt answer false, and send nothing, while the socket is not open", () => {
    const { c, ws } = client();
    expect(c.interrupt("s1")).toBe(false);
    expect(c.prompt("s1", "hello")).toBe(false);
    expect(c.prompt("s1", "/compact")).toBe(false);
    expect(ws.sent).toEqual([]);
    jest.advanceTimersByTime(SLASH_SUBMIT_DELAY_MS + 1);
    expect(ws.sent).toEqual([]); // no stray Enter for a paste that never went
    c.close();
  });

  it("opening a chat reads it, starts nothing, and leaving it is said", () => {
    const { c, ws } = client();
    ws.readyState = FakeSocket.OPEN;
    c.attach("s1");
    c.leave();
    expect(ws.sent.map((f) => JSON.parse(f))).toEqual([
      { type: "attach", session_id: "s1", read: true },
      { type: "viewing", sessionId: null },
    ]);
    c.close();
  });

  it("answer true once it is open", () => {
    const { c, ws } = client();
    ws.readyState = FakeSocket.OPEN;
    expect(c.interrupt("s1")).toBe(true);
    expect(c.prompt("s1", "hello")).toBe(true);
    expect(ws.sent.map((f) => JSON.parse(f).type)).toEqual(["interrupt", "input"]);
    c.close();
  });

  it("a slash command whose Enter cannot follow its text reports it, and never retries", () => {
    const { c, ws } = client();
    ws.readyState = FakeSocket.OPEN;
    const lost = jest.fn();
    expect(c.prompt("s1", "/compact", lost)).toBe(true);
    expect(ws.sent).toHaveLength(1);
    ws.readyState = 3; // the link dropped before the Enter was due
    jest.advanceTimersByTime(SLASH_SUBMIT_DELAY_MS + 1);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(ws.sent).toHaveLength(1);
    ws.readyState = FakeSocket.OPEN;
    jest.advanceTimersByTime(60_000);
    expect(ws.sent).toHaveLength(1);
    c.close();
  });

  it("a slash command on a link that holds sends the text, then the Enter, and reports nothing", () => {
    const { c, ws } = client();
    ws.readyState = FakeSocket.OPEN;
    const lost = jest.fn();
    expect(c.prompt("s1", "/compact", lost)).toBe(true);
    jest.advanceTimersByTime(SLASH_SUBMIT_DELAY_MS + 1);
    expect(ws.sent.map((f) => JSON.parse(f).data)).toEqual(["\u001b[200~/compact\u001b[201~", "\r"]);
    expect(lost).not.toHaveBeenCalled();
    c.close();
  });
});
