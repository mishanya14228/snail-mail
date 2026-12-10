import { useUi } from "@/lib/store";
import { useMail } from "./store";

/** Shows a thread (e.g. from a notification click): unified inbox with that thread open. */
export function openMailThread(target: { accountId: string; threadId: number }) {
  const ui = useUi.getState();
  ui.setMailbox({ kind: "unified", role: "inbox" });
  ui.selectThread(target.threadId);
  useMail.getState().clearChecked();
}

export function openUnifiedInbox() {
  useUi.getState().setMailbox({ kind: "unified", role: "inbox" });
  useMail.getState().clearChecked();
}
