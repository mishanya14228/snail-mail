import { useEffect } from "react";
import clsx from "clsx";
import { X } from "lucide-react";
import { useMailActions } from "./actions";
import { useMail } from "./store";

const LIFETIME_MS = 6000;

/** Bottom-center toast with Undo, like Spark's "Marked as done · Undo". */
export function MailToasts() {
  const toasts = useMail((s) => s.toasts);
  const dismiss = useMail((s) => s.dismissToast);
  const { undo } = useMailActions();
  const toast = toasts[toasts.length - 1];

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => dismiss(toast.id), toast.tone === "error" ? 9000 : LIFETIME_MS);
    return () => window.clearTimeout(t);
  }, [toast, dismiss]);

  if (!toast) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center">
      <div
        role="status"
        data-testid="toast"
        className={clsx(
          "pointer-events-auto flex h-10 items-center gap-3 rounded-full pl-4 pr-1.5 text-[13px] shadow-pop",
          toast.tone === "error" ? "bg-danger text-white" : "bg-[#2a2a2e] text-white dark:bg-[#3a3a3f]",
        )}
      >
        <span className="max-w-[420px] truncate">{toast.message}</span>
        {toast.undoToken && (
          <button
            onClick={() => {
              const token = toast.undoToken!;
              dismiss(toast.id);
              undo(token);
            }}
            className="rounded-full px-2.5 py-1 font-semibold text-[#8ab4f8] hover:bg-white/10"
          >
            Undo
          </button>
        )}
        {toast.action && (
          <button
            onClick={() => {
              dismiss(toast.id);
              toast.action!.run();
            }}
            className="rounded-full px-2.5 py-1 font-semibold text-[#8ab4f8] hover:bg-white/10"
          >
            {toast.action.label}
          </button>
        )}
        <button
          aria-label="Dismiss"
          onClick={() => dismiss(toast.id)}
          className="flex size-7 items-center justify-center rounded-full text-white/70 hover:bg-white/10 hover:text-white"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
