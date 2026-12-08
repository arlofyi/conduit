import { describe, expect, it } from "vitest";
import { createLeadLinks } from "./conduitLead";
import {
  createLeadNewsPoller,
  NEWS_RETRY_MS,
  NEWS_SETTLE_MS,
  newsLine,
  type NewsItem,
  type NewsReply,
} from "./leadNews";

const NEWS_URL = "http://127.0.0.1:8475/lead-news?lead=p1&key=k";

const item = (seq: number, name = `w${seq}`): NewsItem => ({
  seq,
  workerId: name,
  workerName: name,
  kind: "finished",
  text: `<conduit-fleet>\nworker "${name}" finished its turn\n</conduit-fleet>`,
});

const reply = (items: NewsItem[], extra: Partial<NewsReply> = {}): NewsReply => ({
  epoch: "run-1",
  known: true,
  orchestrating: true,
  items,
  ...extra,
});

/**
 * A poller whose polls are answered from a script, one entry per poll. When the script
 * runs out the poll never answers, which is Conduit holding a request with nothing to say.
 */
function harness(script: Array<NewsReply | Error>, options: { busyFor?: number; wakeFails?: number } = {}) {
  const links = createLeadLinks();
  links.set("p1", { fleetUrl: "http://127.0.0.1:8475/mcp?lead=p1&key=k", newsUrl: NEWS_URL });

  const urls: string[] = [];
  const sleeps: number[] = [];
  const wakes: Array<{ items: NewsItem[]; orchestrating: boolean }> = [];
  let busyChecks = 0;
  let wakeFailures = options.wakeFails ?? 0;

  const poller = createLeadNewsPoller({
    links,
    fetchNews: (url) => {
      urls.push(url);
      const next = script.shift();
      if (next === undefined) return new Promise<NewsReply>(() => undefined);
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
    isBusy: () => (busyChecks += 1) <= (options.busyFor ?? 0),
    wake: async (_projectId, items, orchestrating) => {
      if (wakeFailures > 0) {
        wakeFailures -= 1;
        throw new Error("the wake failed");
      }
      wakes.push({ items, orchestrating });
    },
    sleep: async (ms) => void sleeps.push(ms),
  });

  /** Lets the loop run until every scripted poll has been asked and it is waiting on Conduit. */
  const idle = async () => {
    for (let turn = 0; turn < 200 && script.length > 0; turn += 1) await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 5));
  };

  return { poller, links, urls, sleeps, wakes, idle };
}

const afterOf = (url: string) => Number(new URL(url).searchParams.get("after"));
const epochOf = (url: string) => new URL(url).searchParams.get("epoch");

describe("asking Conduit for a Lead's news", () => {
  it("turns a batch into one wake and acknowledges it on the next poll", async () => {
    const h = harness([reply([item(1)]), reply([item(1), item(2)])]);
    h.poller.watch("p1");
    await h.idle();

    expect(h.wakes).toHaveLength(1);
    expect(h.wakes[0]!.items.map((i) => i.seq)).toEqual([1, 2]);
    expect(h.sleeps).toEqual([NEWS_SETTLE_MS]);
    // First poll, the second look after settling, then the poll that acknowledges.
    expect(h.urls.map(afterOf)).toEqual([0, 0, 2]);
    expect(epochOf(h.urls[2]!)).toBe("run-1");
  });

  it("holds news while a reply is being written, then delivers everything in one wake", async () => {
    const all = [1, 2, 3, 4, 5].map((seq) => item(seq));
    const h = harness([reply(all.slice(0, 1)), reply(all)], { busyFor: 2 });
    h.poller.watch("p1");
    await h.idle();

    expect(h.sleeps).toEqual([NEWS_SETTLE_MS, NEWS_SETTLE_MS, NEWS_SETTLE_MS]);
    expect(h.wakes).toHaveLength(1);
    expect(h.wakes[0]!.items).toHaveLength(5);
  });

  it("keeps a poll that had nothing to say from waking anyone", async () => {
    const h = harness([reply([]), reply([])]);
    h.poller.watch("p1");
    await h.idle();

    expect(h.wakes).toEqual([]);
    expect(h.sleeps).toEqual([]);
  });

  it("starts from zero when Conduit's run changes", async () => {
    const h = harness([
      reply([item(7)]),
      reply([item(7)]),
      // Conduit restarted: the engine's `after=7` was read as 0 and this is everything.
      reply([item(1, "again")], { epoch: "run-2" }),
      reply([item(1, "again")], { epoch: "run-2" }),
    ]);
    h.poller.watch("p1");
    await h.idle();

    expect(h.wakes.map((w) => w.items[0]!.workerName)).toEqual(["w7", "again"]);
    expect(afterOf(h.urls[2]!)).toBe(7);
    // The second look and the acknowledgement speak of the new run only.
    expect(afterOf(h.urls[3]!)).toBe(0);
    expect(epochOf(h.urls[3]!)).toBe("run-2");
    expect(afterOf(h.urls[4]!)).toBe(1);
  });

  it("does not acknowledge what it failed to deliver", async () => {
    const h = harness([reply([item(1)]), reply([item(1)]), reply([item(1)]), reply([item(1)])], { wakeFails: 1 });
    h.poller.watch("p1");
    await h.idle();

    expect(h.sleeps).toContain(NEWS_RETRY_MS);
    expect(h.urls.slice(0, 4).map(afterOf)).toEqual([0, 0, 0, 0]);
    expect(h.wakes).toHaveLength(1);
    expect(afterOf(h.urls[4]!)).toBe(1);
  });

  it("stops asking about a project Conduit no longer has, and lets its addresses go", async () => {
    const h = harness([reply([], { known: false })]);
    h.poller.watch("p1");
    await h.idle();

    expect(h.links.get("p1")).toBeNull();
    expect(h.urls).toHaveLength(1);
  });

  it("keeps asking after a poll that failed", async () => {
    const h = harness([new Error("connection refused"), reply([])]);
    h.poller.watch("p1");
    await h.idle();

    expect(h.sleeps).toEqual([NEWS_RETRY_MS]);
    expect(h.urls.length).toBeGreaterThanOrEqual(2);
  });

  it("watches a project once however often its chat is opened", async () => {
    const h = harness([reply([])]);
    h.poller.watch("p1");
    h.poller.watch("p1");
    await h.idle();

    // One loop: the scripted poll, then one held poll. A second loop would have asked twice more.
    expect(h.urls).toHaveLength(2);
  });

  it("asks nothing for a project it was given no addresses for", async () => {
    const h = harness([reply([])]);
    h.poller.watch("other");
    await new Promise((r) => setTimeout(r, 5));

    expect(h.urls).toEqual([]);
  });
});

describe("the line a piece of news becomes in the chat", () => {
  it("says what became of the session", () => {
    expect(newsLine(item(1, "fix-auth"))).toBe("fix-auth finished.");
    expect(newsLine({ ...item(1, "fix-auth"), kind: "failed" })).toBe("fix-auth stopped on an error.");
    expect(newsLine({ ...item(1, "fix-auth"), kind: "needsInput" })).toBe("fix-auth needs you.");
  });

  it("carries no markup or control characters from a session's name", () => {
    expect(newsLine(item(1, "<b>x</b>\u0007\n"))).toBe("bx/b finished.");
    expect(newsLine(item(1, "  "))).toBe("A session finished.");
  });
});
