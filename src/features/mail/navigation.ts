import { useUi } from "@/lib/store";
import type { Address } from "@/lib/types";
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

/**
 * Narrows the current list to conversations from `from`, keeping the open conversation.
 * A second sender replaces the first rather than stacking.
 */
export function filterBySender(from: Address) {
  const { mailbox } = useUi.getState();
  const within = mailbox.kind === "sender" ? mailbox.within : mailbox;
  useUi.setState({ mailbox: { kind: "sender", email: from.email, name: from.name, within }, mode: "mail" });
  useMail.getState().clearChecked();
}

/** Drops the sender filter, keeping the open conversation. */
export function clearSenderFilter() {
  const { mailbox } = useUi.getState();
  if (mailbox.kind === "sender") useUi.setState({ mailbox: mailbox.within });
}
