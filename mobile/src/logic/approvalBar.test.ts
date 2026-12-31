import { approvalBar, type LiveCard } from "./approvalBar";
import type { PendingItem } from "./pending";

const permission = (key: string, toolName = "Bash"): LiveCard => ({
  key,
  item: { kind: "permission", id: key, sessionId: "s", toolName, input: {} } as unknown as PendingItem,
});
const question = (key: string): LiveCard => ({ key, item: { kind: "ask", id: key, sessionId: "s", toolUseId: "t", questions: [] } as unknown as PendingItem });

describe("the bar for an approval out of sight", () => {
  it("an approval off screen shows the bar", () => {
    expect(approvalBar([permission("p1")], new Set(["other"]))).toEqual({ key: "p1", text: "Approval needed · Bash" });
  });

  it("a question off screen says so", () => {
    expect(approvalBar([question("q1")], new Set())).toEqual({ key: "q1", text: "The agent is asking you something" });
  });

  it("on screen shows nothing", () => {
    expect(approvalBar([permission("p1")], new Set(["p1"]))).toBeNull();
    expect(approvalBar([], new Set())).toBeNull();
    // not measured yet: a bar that flashes on opening a chat is noise
    expect(approvalBar([permission("p1")], null)).toBeNull();
  });

  it("the oldest is named and the rest counted", () => {
    const live = [permission("p1", "Write"), permission("p2"), question("q1")];
    expect(approvalBar(live, new Set())).toEqual({ key: "p1", text: "Approval needed · Write, and 2 more" });
    expect(approvalBar(live, new Set(["p1"]))).toEqual({ key: "p2", text: "Approval needed · Bash, and 1 more" });
  });
});
