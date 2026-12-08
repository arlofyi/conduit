// Hash history. `createRouter` takes its environment so tests can pass a fake;
// the exported `router` binds to the real window on first use.
import { formatRoute, parseRoute, sameRoute, type Route } from "./routes";

export type Env = Pick<Window, "addEventListener" | "removeEventListener"> & {
  location: { hash: string };
  history: Pick<History, "pushState" | "replaceState" | "back" | "forward" | "go" | "state">;
};

export type Router = {
  current(): Route;
  navigate(r: Route, o?: { replace?: boolean }): void;
  /** One step back / forward to the nearest entry `alive` accepts; nothing when none. */
  back(): void;
  forward(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  /** Which routes back/forward may land on. Default: every route. */
  setAlive(fn: (r: Route) => boolean): void;
  subscribe(fn: () => void): () => void;
};

const read = (env: Env): Route => parseRoute(env.location.hash.replace(/^#/, ""));

const indexOf = (state: unknown): number | null => {
  const i = (state as { i?: unknown } | null)?.i;
  return typeof i === "number" && Number.isInteger(i) && i >= 0 ? i : null;
};

export function createRouter(env: Env, opts?: { alive?: (r: Route) => boolean }): Router {
  let alive = opts?.alive ?? (() => true);
  let cur = read(env);
  // The entries this router created, in history order, and where we are in them. Every
  // push/replace writes `{ i: index }` as the history state, so a popstate says where it
  // landed and back/forward can jump over entries that no longer exist in ONE `go(delta)`.
  let entries: Route[] = [cur];
  let idx = 0;
  const subs = new Set<() => void>();
  const notify = () => subs.forEach((f) => f());

  // Mark the entry we start on (keeps its URL), so going back to it later has an index.
  env.history.replaceState({ i: 0 }, "", env.location.hash);

  // popstate and hashchange both report one move; only a real change notifies.
  const sync = () => {
    const next = read(env);
    const i = indexOf(env.history.state);
    if (i !== null && i < entries.length && sameRoute(entries[i], next)) {
      idx = i;
    } else if (!sameRoute(next, cur)) {
      // An entry with no index we know: from before a page reload (dev reload only, the
      // app never reloads in production) or a hand-edited hash. Start the list over here.
      entries = [next];
      idx = 0;
      env.history.replaceState({ i: 0 }, "", env.location.hash);
    }
    if (sameRoute(next, cur)) return;
    cur = next;
    notify();
  };

  // Always listening, so current() stays right even with no subscriber.
  env.addEventListener("popstate", sync);
  env.addEventListener("hashchange", sync);

  const find = (dir: -1 | 1): number | null => {
    for (let j = idx + dir; j >= 0 && j < entries.length; j += dir) if (alive(entries[j])) return j;
    return null;
  };
  const step = (dir: -1 | 1) => {
    const j = find(dir);
    if (j !== null) env.history.go(j - idx);
  };

  return {
    current: () => cur,
    navigate(r, o) {
      if (sameRoute(r, cur)) return;
      const url = "#" + formatRoute(r);
      if (o?.replace) {
        entries[idx] = r;
        env.history.replaceState({ i: idx }, "", url);
      } else {
        entries = entries.slice(0, idx + 1);
        entries.push(r);
        idx++;
        env.history.pushState({ i: idx }, "", url);
      }
      cur = r;
      notify();
    },
    back: () => step(-1),
    forward: () => step(1),
    canGoBack: () => find(-1) !== null,
    canGoForward: () => find(1) !== null,
    setAlive(fn) { alive = fn; },
    subscribe(fn) {
      subs.add(fn);
      return () => { subs.delete(fn); };
    },
  };
}

let real: Router | null = null;
const bound = (): Router => (real ??= createRouter(window as unknown as Env));

export const router: Router = {
  current: () => bound().current(),
  navigate: (r, o) => bound().navigate(r, o),
  back: () => bound().back(),
  forward: () => bound().forward(),
  canGoBack: () => bound().canGoBack(),
  canGoForward: () => bound().canGoForward(),
  setAlive: (fn) => bound().setAlive(fn),
  subscribe: (fn) => bound().subscribe(fn),
};
