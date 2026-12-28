import { useEffect, useState } from "react";
import clsx from "clsx";
import { Send, X } from "lucide-react";
import { useMailActions } from "./actions";
import { undoSend, useSendQueue, type PendingSend } from "./sendQueue";
import { useMail } from "./store";

const LIFETIME_MS = 6000;

/** Bottom-center toast with Undo, like Spark's "Marked as done · Undo". */
export function MailToasts() {
  const pending = useSendQueue((s) => s.pending);
  return pending ? <SendingToast key={pending.at} pending={pending} /> : <ActionToasts />;
}

/** "Sending to Sam Lee in 7 s · Undo", with a bar running down to zero. */
function SendingToast({ pending }: { pending: PendingSend }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(t);
  }, []);
  const left = Math.max(0, pending.at - now);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center">
      <div
        role="status"
        data-testid="sending-toast"
        className="pointer-events-auto relative flex h-10 items-center gap-3 overflow-hidden rounded-full bg-[#2a2a2e] pl-4 pr-1.5 text-[13px] text-white shadow-pop dark:bg-[#3a3a3f]"
      >
        <Send className="size-3.5 shrink-0 text-white/70" aria-hidden />
        <span className="max-w-[360px] truncate">
          Sending to {pending.label} in <b className="tabular-nums">{Math.ceil(left / 1000)} s</b>
        </span>
        <button
          onClick={() => undoSend()}
          className="rounded-full px-2.5 py-1 font-semibold text-[#8ab4f8] hover:bg-white/10"
        >
          Undo
        </button>
        <span
          aria-hidden
          className="absolute bottom-0 left-0 h-[3px] bg-[#6d9bff] transition-[width] duration-200 ease-linear"
          style={{ width: `${(left / (pending.seconds * 1000)) * 100}%` }}
        />
      </div>
    </div>
  );
}

function ActionToasts() {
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
