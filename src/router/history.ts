// Hash history. `createRouter` takes its environment so tests can pass a fake;
// the exported `router` binds to the real window on first use.
import { formatRoute, parseRoute, sameRoute, type Route } from "./routes";

export type Env = Pick<Window, "addEventListener" | "removeEventListener"> & {
  location: { hash: string };
  history: Pick<History, "pushState" | "replaceState" | "back" | "forward">;
};

export type Router = {
  current(): Route;
  navigate(r: Route, o?: { replace?: boolean }): void;
  back(): void;
  forward(): void;
  subscribe(fn: () => void): () => void;
};

const read = (env: Env): Route => parseRoute(env.location.hash.replace(/^#/, ""));

export function createRouter(env: Env): Router {
  let cur = read(env);
  const subs = new Set<() => void>();
  const notify = () => subs.forEach((f) => f());

  // popstate and hashchange both report one move; only a real change notifies.
  const sync = () => {
    const next = read(env);
    if (sameRoute(next, cur)) return;
    cur = next;
    notify();
  };

  // Always listening, so current() stays right even with no subscriber.
  env.addEventListener("popstate", sync);
  env.addEventListener("hashchange", sync);

  return {
    current: () => cur,
    navigate(r, o) {
      if (sameRoute(r, cur)) return;
      const url = "#" + formatRoute(r);
      if (o?.replace) env.history.replaceState(null, "", url);
      else env.history.pushState(null, "", url);
      cur = r;
      notify();
    },
    back: () => env.history.back(),
    forward: () => env.history.forward(),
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
  subscribe: (fn) => bound().subscribe(fn),
};
