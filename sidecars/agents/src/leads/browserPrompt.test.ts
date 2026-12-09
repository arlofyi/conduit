import { describe, expect, it } from "vitest";
import { withBrowser } from "./prompts";

const tool = (name: string) => ({ name });

describe("what an agent with the browser is told before anything else", () => {
  const told = withBrowser("You are Scout.", [tool("save_notes"), tool("browser_open"), tool("browser_read")]);

  it("is to open a page it is asked to look at in the browser, not with WebFetch", () => {
    expect(told.startsWith("You are Scout.\n\n## Your browser\n")).toBe(true);
    expect(told).toMatch(/open it with browser_open, never with WebFetch/);
    expect(told).toMatch(/The person can see this browser beside the chat/);
  });

  it("keeps the search for finding things, and WebFetch for what the browser cannot open", () => {
    expect(told).toMatch(/WebSearch is still how you find pages/);
    expect(told).toMatch(/Use WebFetch only when browser_open could not open the page/);
  });

  it("is told nothing about a browser it was not given", () => {
    expect(withBrowser("You are Scout.", [tool("save_notes")])).toBe("You are Scout.");
    expect(withBrowser("You are Scout.", [])).toBe("You are Scout.");
  });
});
