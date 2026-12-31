import { bubbleMenu, copyText } from "./bubbleMenu";

describe("the menu on a held message", () => {
  it("offers the whole of it, or a part, for both sides", () => {
    for (const role of ["user", "assistant"] as const) expect(bubbleMenu(role).map((e) => e.label)).toEqual(["Copy", "Select text"]);
  });

  it("copies his words as he wrote them, and the agent's without the markup", () => {
    expect(copyText("user", "use **two** stars")).toBe("use **two** stars");
    expect(copyText("assistant", "use **two** stars")).toBe("use two stars");
  });
});
