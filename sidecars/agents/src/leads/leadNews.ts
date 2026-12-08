import type { LeadLinks } from "./conduitLead";

/**
 * News of the sessions a project's Lead is driving, asked of Conduit.
 *
 * Conduit cannot push: it makes no outgoing calls. So this asks, with a request Conduit
 * holds open until there is something to say (`GET /lead-news`, fleet_mcp.rs). What comes
 * back becomes one wake of the Lead in its chat.
 *
 * - **News is acknowledged by number, and only once the Lead has been woken with it.**
 *   Each poll says the highest number already delivered (`after`); Conduit drops those and
 *   answers the rest. A wake that fails acknowledges nothing, so the same news is offered
 *   again.
 * - **Workers that finish together are one wake.** After the first item arrives this
 *   waits a moment and asks again, and while a reply is being written in the chat it
 *   holds what it has and keeps collecting.
 * - **Conduit's numbers start again when Conduit restarts.** Its reply names the run
 *   (`epoch`); a poll carrying another run's name is answered from the beginning.
 * - **A project Conduit no longer has is let go**: its addresses are dropped and the
 *   asking stops.
 *
 * The address carries a key. It is never logged; a failed poll is retried without a word
 * about where it went.
 */

export interface NewsItem {
  seq: number;
  workerId: string;
  workerName: string;
  kind: "finished" | "failed" | "needsInput";
  /** Conduit's report of this one item, already wrapped in <conduit-fleet> tags. */
  text: string;
}

export interface NewsReply {
  epoch: string;
  known: boolean;
  orchestrating: boolean;
  items: NewsItem[];
}

export interface LeadNewsPoller {
  /** Starts asking for a project's news. Asking for one already watched does nothing. */
  watch(projectId: string): void;
  stop(): void;
}

/** How long to wait after the first item, so workers finishing together are one wake. */
export const NEWS_SETTLE_MS = 2_000;
/** How long to wait after a poll or a wake that failed. */
export const NEWS_RETRY_MS = 5_000;

interface Deps {
  links: LeadLinks;
  fetchNews: (url: string, signal: AbortSignal) => Promise<NewsReply>;
  /** True while a reply is being written in that project's chat. */
  isBusy: (projectId: string) => boolean;
  /** Wakes the Lead with these items. Resolves once its reply is settled. */
  wake: (projectId: string, items: NewsItem[], orchestrating: boolean) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
}

export function createLeadNewsPoller({ links, fetchNews, isBusy, wake, sleep }: Deps): LeadNewsPoller {
  const watching = new Set<string>();
  const abort = new AbortController();

  async function run(projectId: string): Promise<void> {
    let after = 0;
    let epoch: string | null = null;

    const ask = (newsUrl: string) =>
      fetchNews(`${newsUrl}&after=${after}${epoch ? `&epoch=${encodeURIComponent(epoch)}` : ""}`, abort.signal);

    while (!abort.signal.aborted) {
      const link = links.get(projectId);
      if (!link) return;

      try {
        let reply = await ask(link.newsUrl);
        if (!reply.known) {
          links.drop(projectId);
          return;
        }
        if (reply.epoch !== epoch) {
          // Another run of Conduit: its numbers began again, and it answered from the start.
          epoch = reply.epoch;
          after = 0;
        }
        if (reply.items.length === 0) continue;

        // Something happened. Give the others a moment, and never interrupt a reply.
        do {
          await sleep(NEWS_SETTLE_MS);
          if (abort.signal.aborted) return;
        } while (isBusy(projectId));

        // Asked again with the same `after`: everything not yet delivered, in one list.
        reply = await ask(link.newsUrl);
        if (!reply.known || reply.epoch !== epoch || reply.items.length === 0) continue;

        await wake(projectId, reply.items, reply.orchestrating);
        after = Math.max(...reply.items.map((item) => item.seq));
      } catch {
        if (abort.signal.aborted) return;
        await sleep(NEWS_RETRY_MS);
      }
    }
  }

  return {
    watch(projectId) {
      if (watching.has(projectId)) return;
      watching.add(projectId);
      void run(projectId).finally(() => watching.delete(projectId));
    },
    stop() {
      abort.abort();
    },
  };
}

/** How long one poll may take: Conduit holds it up to 25 s, plus room to answer. */
const POLL_TIMEOUT_MS = 40_000;

/** The real poll. Anything but a well-formed answer is a failure, and the caller retries. */
export async function fetchNews(url: string, signal: AbortSignal): Promise<NewsReply> {
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(POLL_TIMEOUT_MS)]) });
  if (!response.ok) throw new Error(`Conduit answered ${response.status} to a news poll.`);

  const reply = (await response.json()) as Partial<NewsReply>;
  if (typeof reply.epoch !== "string" || typeof reply.known !== "boolean" || !Array.isArray(reply.items)) {
    throw new Error("Conduit's news reply had an unexpected shape.");
  }
  return { epoch: reply.epoch, known: reply.known, orchestrating: reply.orchestrating === true, items: reply.items };
}

/** One line for the chat: what became of a session. The name is a person's text, so it is cleaned. */
export function newsLine(item: NewsItem): string {
  // eslint-disable-next-line no-control-regex
  const name = item.workerName.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 80) || "A session";

  switch (item.kind) {
    case "finished":
      return `${name} finished.`;
    case "failed":
      return `${name} stopped on an error.`;
    case "needsInput":
      return `${name} needs you.`;
  }
}
