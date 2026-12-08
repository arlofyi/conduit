export type AppEventName =
  | "session.start" | "session.stop" | "session.rename" | "session.status"
  | "hook" | "fleet.spawn" | "project.change" | "layout.change" | "route.change";

type Listener = (payload: unknown) => void;

export class AppEvents {
  private listeners = new Map<AppEventName, Set<Listener>>();

  on(name: AppEventName, fn: Listener): () => void {
    let set = this.listeners.get(name);
    if (!set) { set = new Set(); this.listeners.set(name, set); }
    // Wrap so the same function registered twice gets two independent handles.
    const entry: Listener = (p) => fn(p);
    set.add(entry);
    return () => { set!.delete(entry); };
  }

  emit(name: AppEventName, payload: unknown, onError?: (e: unknown) => void): void {
    const set = this.listeners.get(name);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(payload); } catch (e) { onError?.(e); }
    }
  }
}
