import type { Project } from "@rooms/shared";
import { z } from "zod";
import type { InAppBrowser } from "../browser/browser";
import { describeReading } from "../browser/readPage";
import type { AppTool } from "./runtime";

/**
 * The browser inside the app, as an agent works it: open a page, read it,
 * click something, type into something. Every tool answers with the page as
 * it then stands, so the agent always acts on what is really there.
 *
 * It is the same browser you see in the app, on the tab that is on show, so
 * you can watch an agent work and take over at any moment. It has its own
 * sign-ins and none of yours: an agent is signed in only where you signed
 * that browser in yourself.
 */
export function browserTools(browser: Pick<InAppBrowser, "as"> & Partial<Pick<InAppBrowser, "watched">>, speaker: Project): AppTool[] {
  // Asked as the turn begins. With this agent's chat on show, the
  // person expects to see where the agent goes: a page fetched out of sight is not that.
  const onShow = browser.watched?.() ?? false;
  const mine = browser.as(speaker.id);
  const element = z.number().int().min(1).describe("The number the page's last reading gave the element.");

  return [
    {
      name: "browser_open",
      description:
        (onShow
          ? "The person is at this chat right now and watches the browser beside it. To read or look at a web page, use this and not WebFetch, so they see what you see. "
          : "") +
        "Open a web page in the app's browser and read it. Use it when a page has to be seen as a person sees it, or worked: clicked, filled in, signed into. " +
        "For looking something up, the web search you already have is quicker. The person can see this browser and may be watching.",
      input: { url: z.string().min(1).describe("The address to open: example.com/pricing.") },
      ...(onShow
        ? {
            instead: {
              of: "WebFetch",
              say: "The person is at this chat and watches the browser beside it. Open that page with browser_open so they see it. If the browser cannot open it, use WebFetch again.",
            },
          }
        : {}),
      step: ({ url }) => ({ kind: "web_page", subject: String(url) }),
      run: async ({ url }) => describeReading(await mine.open(String(url))),
    },
    {
      name: "browser_read",
      description: "Read the page the app's browser is showing now: its text, and what on it can be clicked or typed into, each with a number.",
      input: {},
      step: () => ({ kind: "web_page", subject: "the page in the browser" }),
      run: async () => describeReading(await mine.read()),
    },
    {
      name: "browser_click",
      description:
        "Click something on the page, by its number from the last reading. Answers with the page as it is afterwards. " +
        "Do not click anything that buys, pays, sends or deletes unless the person asked for exactly that.",
      input: { element },
      step: ({ element: number }) => ({ kind: "tool", subject: `click ${String(number)}` }),
      run: async ({ element: number }) => describeReading(await mine.click(Number(number))),
    },
    {
      name: "browser_type",
      description:
        "Type into a field on the page, by its number from the last reading. What was in the field is replaced. Answers with the page as it is afterwards. " +
        "Never type a password, a card number or anything else secret: ask the person to do that part themselves in the browser.",
      input: {
        element,
        text: z.string().max(2_000).describe("What to type."),
        submit: z.boolean().optional().describe("Press Enter afterwards, as for a search box."),
      },
      step: ({ element: number }) => ({ kind: "tool", subject: `type into ${String(number)}` }),
      run: async ({ element: number, text, submit }) => describeReading(await mine.type(Number(number), String(text), submit === true)),
    },
  ];
}
