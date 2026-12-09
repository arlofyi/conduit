import { useEffect } from "react";
import { useStore, type ToastAction, type ToastKind } from "../store";
import { toastLifeMs } from "../toastLife";

function ToastItem({
  id,
  body,
  kind,
  action,
  onDone,
}: {
  id: string;
  body: string;
  kind: ToastKind;
  action?: ToastAction;
  onDone: (id: string) => void;
}) {
  const hasAction = action !== undefined;
  useEffect(() => {
    const h = setTimeout(() => onDone(id), toastLifeMs(hasAction, kind, body));
    return () => clearTimeout(h);
  }, [id, onDone, hasAction, kind, body]);
  return (
    <div
      className={`toast ${kind}`}
      onClick={() => onDone(id)}
      role={kind === "error" ? "alert" : "status"}
    >
      {body}
      {action && (
        <button
          type="button"
          className="toast-action"
          onClick={(e) => {
            // The toast itself dismisses on a click; the button does its thing first.
            e.stopPropagation();
            onDone(id);
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

/** Mounted once at the app root. Renders the transient toast stack bottom-center. */
export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <ToastItem key={t.id} id={t.id} body={t.body} kind={t.kind} action={t.action} onDone={dismiss} />
      ))}
    </div>
  );
}
