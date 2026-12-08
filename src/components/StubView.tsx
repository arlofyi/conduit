/** A global view that is named in the sidebar but not built yet (Work, Docs). */
export function StubView({ name }: { name: string }) {
  return (
    <div className="global-view stub-view">
      <h2>{name}</h2>
      <p>Not built yet.</p>
    </div>
  );
}
