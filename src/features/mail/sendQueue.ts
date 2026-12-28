// Undo send: a sent message waits a few seconds, saved as a draft, before it leaves.
// The timer lives here, not in a component, so switching views does not cancel it.

import { create } from "zustand";
import type { QueryClient } from "@tanstack/react-query";
import { api, errorMessage } from "@/lib/ipc";
import type { OutgoingMessage } from "@/lib/types";
import { openDraft } from "./compose";
import { useMail } from "./store";

export interface PendingSend {
  msg: OutgoingMessage & { draftId: string };
  /** Who it goes to, for the toast. */
  label: string;
  /** Epoch ms when it leaves. */
  at: number;
  seconds: number;
}

let timer = 0;
let queries: QueryClient | null = null;

export const useSendQueue = create<{ pending: PendingSend | null }>(() => ({ pending: null }));

function refresh() {
  for (const key of ["threads", "thread", "drafts", "folders"]) queries?.invalidateQueries({ queryKey: [key] });
}

async function deliver(p: PendingSend) {
  try {
    await api.mail.send(p.msg);
    useMail.getState().pushToast({ message: "Message sent" });
  } catch (e) {
    useMail.getState().pushToast({
      message: `Couldn't send: ${errorMessage(e)}`,
      tone: "error",
      action: { label: "Open draft", run: () => openDraft({ id: p.msg.draftId, message: p.msg }) },
    });
  }
  refresh();
}

/** Sends `msg` after `seconds`, unless undone first. A message already waiting goes now. */
export function sendLater(qc: QueryClient, msg: PendingSend["msg"], label: string, seconds: number) {
  queries = qc;
  sendPendingNow();
  const pending: PendingSend = { msg, label, seconds, at: Date.now() + seconds * 1000 };
  useSendQueue.setState({ pending });
  refresh();
  timer = window.setTimeout(() => {
    if (useSendQueue.getState().pending !== pending) return;
    useSendQueue.setState({ pending: null });
    void deliver(pending);
  }, seconds * 1000);
}

/** Cancels the waiting message and reopens it in the composer. */
export function undoSend(): boolean {
  const p = useSendQueue.getState().pending;
  if (!p) return false;
  window.clearTimeout(timer);
  useSendQueue.setState({ pending: null });
  openDraft({ id: p.msg.draftId, message: p.msg });
  return true;
}

/** Sends the waiting message at once, if there is one. */
export function sendPendingNow() {
  const p = useSendQueue.getState().pending;
  if (!p) return;
  window.clearTimeout(timer);
  useSendQueue.setState({ pending: null });
  void deliver(p);
}
