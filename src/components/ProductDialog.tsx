import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useVisibleProjects } from "../hooks/useVisibleProjects";

/**
 * "New product" and "Name and projects": one dialog. A product is a group, so all there
 * is to say about one is its name and which projects are under it.
 *
 * The checklist is the projects this window shows. A project already under ANOTHER
 * product can be ticked: it moves here (a project is under one product at a time).
 */
export function ProductDialog() {
  const dialog = useStore((s) => s.productDialog);
  if (!dialog) return null;
  // Keyed, so the form starts from the product being opened rather than the last one.
  return <ProductForm key={dialog.productId ?? "new"} productId={dialog.productId} />;
}

function ProductForm({ productId }: { productId: string | null }) {
  const product = useStore((s) => s.products.find((g) => g.id === productId) ?? null);
  const products = useStore((s) => s.products);
  const projects = useVisibleProjects();
  const close = useStore((s) => s.closeProductDialog);
  const addProduct = useStore((s) => s.addProduct);
  const renameProduct = useStore((s) => s.renameProduct);
  const setProjectProduct = useStore((s) => s.setProjectProduct);

  const [name, setName] = useState(product?.name ?? "");
  const [checked, setChecked] = useState<Set<string>>(
    () => new Set(productId ? projects.filter((p) => p.productId === productId).map((p) => p.id) : []),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const clean = name.trim();
  const toggle = (id: string) =>
    setChecked((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  async function save() {
    if (!clean || busy) return;
    setBusy(true);
    setProblem(null);
    if (!productId) {
      // A failed save used to close the dialog as if it had worked.
      if (!(await addProduct(clean, [...checked]))) {
        setProblem("The product could not be saved. Nothing was changed.");
        setBusy(false);
        return;
      }
    } else {
      if (clean !== product?.name) await renameProduct(productId, clean);
      for (const p of projects) {
        const was = p.productId === productId;
        const now = checked.has(p.id);
        if (now && !was) await setProjectProduct(p.id, productId);
        if (!now && was) await setProjectProduct(p.id, null);
      }
      // The store changes only what Rust accepted, so what it holds now is what was saved.
      const st = useStore.getState();
      const saved =
        st.products.find((g) => g.id === productId)?.name === clean &&
        st.projects.every((p) => (p.productId === productId) === checked.has(p.id));
      if (!saved) {
        setProblem("Some of this could not be saved. The list shows what was.");
        setChecked(new Set(st.projects.filter((p) => p.productId === productId).map((p) => p.id)));
        setBusy(false);
        return;
      }
    }
    close();
  }

  const nameOf = (id: string | null | undefined) => products.find((g) => g.id === id)?.name;

  return (
    <div className="dialog-overlay" onClick={busy ? undefined : close}>
      <div
        className="dialog product-dialog"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
          if (e.key === "Enter") void save();
        }}
      >
        <div className="dialog-title">{product ? product.name : "New product"}</div>
        <div className="dialog-label">Name</div>
        <input
          ref={input}
          className="dialog-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Arlo"
        />
        <div className="dialog-label product-dialog-list-label">Projects under this product</div>
        {projects.length === 0 ? (
          <div className="product-dialog-empty">No projects yet.</div>
        ) : (
          <div className="product-dialog-list">
            {projects.map((p) => {
              const other = p.productId && p.productId !== productId ? nameOf(p.productId) : null;
              return (
                <label key={p.id} className="product-dialog-row">
                  <input
                    type="checkbox"
                    checked={checked.has(p.id)}
                    onChange={() => toggle(p.id)}
                  />
                  <span className="name">{p.name}</span>
                  {other && <span className="product-dialog-other">in {other}</span>}
                </label>
              );
            })}
          </div>
        )}
        {problem && (
          <div className="dialog-note" role="alert">
            {problem}
          </div>
        )}
        <div className="dialog-actions">
          <button onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="primary" onClick={() => void save()} disabled={!clean || busy}>
            {product ? "Save" : "Create"}
          </button>
        </div>
      </div>
    </div>
  );
}
