import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Check, MailMinus } from "lucide-react";
import { api, errorMessage } from "@/lib/ipc";
import type { MessageView, UnsubscribeInfo } from "@/lib/types";
import { Button } from "@/components/ui";
import { useMail } from "./store";

/** "Unsubscribe" next to a mailing list sender, then "Unsubscribed". */
export function UnsubscribeButton({ message }: { message: MessageView }) {
  const [info, setInfo] = useState<UnsubscribeInfo | null>(null);
  const [done, setDone] = useState(false);
  if (message.draft || !message.from) return null;
  if (message.unsubscribed || done) {
    return (
      <span
        data-testid="unsubscribed"
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-fg/[0.06] px-2 text-[11px] font-medium leading-5 text-muted"
      >
        <Check className="size-3" aria-hidden />
        Unsubscribed
      </span>
    );
  }
  if (!message.canUnsubscribe) return null;
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          api.mail
            .unsubscribeInfo(message.id)
            .then(setInfo)
            .catch((err) => useMail.getState().pushToast({ message: errorMessage(err), tone: "error" }));
        }}
        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line-strong px-2 text-[11px] font-medium leading-[18px] text-muted hover:border-accent hover:text-accent"
      >
        <MailMinus className="size-3" aria-hidden />
        Unsubscribe
      </button>
      {info && (
        <UnsubscribeDialog
          info={info}
          messageId={message.id}
          onClose={() => setInfo(null)}
          onDone={() => {
            setInfo(null);
            setDone(true);
          }}
        />
      )}
    </>
  );
}

function body(info: UnsubscribeInfo) {
  switch (info.kind) {
    case "oneClick":
      return (
        <>
          Snail tells <b className="font-medium text-fg">{info.target}</b> to stop sending to{" "}
          <b className="font-medium text-fg">{info.accountEmail}</b>. Nothing opens in your browser.
        </>
      );
    case "mailto":
      return (
        <>
          Snail sends an unsubscribe email to <b className="font-medium text-fg">{info.target}</b> from{" "}
          <b className="font-medium text-fg">{info.accountEmail}</b>.
        </>
      );
    default:
      return (
        <>
          <b className="font-medium text-fg">{info.target}</b> only offers a web page for this. It opens in your
          browser, where you finish.
        </>
      );
  }
}

function UnsubscribeDialog({
  info,
  messageId,
  onClose,
  onDone,
}: {
  info: UnsubscribeInfo;
  messageId: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const okRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    okRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const run = async () => {
    setBusy(true);
    try {
      await api.mail.unsubscribe(messageId);
      onDone();
      useMail.getState().pushToast({
        message: info.kind === "web" ? `Opened ${info.target} to finish` : `Unsubscribed from ${info.list}`,
      });
      qc.invalidateQueries({ queryKey: ["thread"] });
    } catch (e) {
      setBusy(false);
      useMail.getState().pushToast({ message: `Couldn't unsubscribe: ${errorMessage(e)}`, tone: "error" });
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/25"
      data-floating-layer
      data-modal-layer
      data-hotkeys-blocked
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="alertdialog"
        aria-label={`Unsubscribe from ${info.list}?`}
        className="w-[360px] rounded-xl border border-line bg-elevated p-5 shadow-pop"
      >
        <h2 className="mb-2 text-[15px] font-medium">Unsubscribe from {info.list}?</h2>
        <p className="mb-4 text-[13px] leading-[1.45] text-muted">{body(info)}</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button ref={okRef} variant="primary" busy={busy} onClick={run}>
            {info.kind === "web" ? "Open page" : "Unsubscribe"}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
