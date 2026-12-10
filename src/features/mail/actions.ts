import { useCallback } from "react";
import {
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import { api, errorMessage } from "@/lib/ipc";
import { useUi } from "@/lib/store";
import type {
  MailAction,
  Mailbox,
  ThreadPage,
  ThreadSummary,
} from "@/lib/types";
import { flattenThreads, isInboxLike, threadsKey } from "./queries";
import { displayOrder } from "./sections";
import { useMail } from "./store";

type Pages = InfiniteData<ThreadPage, number>;

/** Would `action` make the thread leave the list currently shown for `mailbox`? */
export function removesFrom(action: MailAction, mailbox: Mailbox): boolean {
  const role =
    mailbox.kind === "unified" || mailbox.kind === "accountRole"
      ? mailbox.role
      : null;
  switch (action.kind) {
    case "done":
      return role === "inbox";
    case "trash":
      return role !== "trash";
    case "spam":
      return role !== "junk";
    case "delete":
      return true;
    case "move":
      return mailbox.kind === "folder"
        ? mailbox.folderId !== action.folderId
        : role === "inbox" || role === "archive";
    case "moveToInbox":
      return (
        role === "archive" ||
        role === "trash" ||
        role === "junk" ||
        role === "all"
      );
    case "unpin":
      return mailbox.kind === "pins";
    default:
      return false;
  }
}

const LABELS: Partial<Record<MailAction["kind"], [string, string]>> = {
  done: ["Marked as done", "Marked as done"],
  trash: ["Moved to Trash", "Moved to Trash"],
  spam: ["Moved to Spam", "Moved to Spam"],
  move: ["Moved", "Moved"],
  moveToInbox: ["Moved to Inbox", "Moved to Inbox"],
  delete: ["Deleted forever", "Deleted forever"],
};

function describe(action: MailAction, count: number): string | null {
  const l = LABELS[action.kind];
  if (!l) return null;
  return count > 1 ? `${l[1]} · ${count} conversations` : l[0];
}

function patchSummaries(
  qc: QueryClient,
  ids: Set<number>,
  patch: (t: ThreadSummary) => ThreadSummary,
) {
  qc.setQueriesData<Pages>({ queryKey: ["threads"] }, (data) =>
    data
      ? {
          ...data,
          pages: data.pages.map((p) => ({
            ...p,
            threads: p.threads.map((t) => (ids.has(t.id) ? patch(t) : t)),
          })),
        }
      : data,
  );
}

function removeFromList(qc: QueryClient, mailbox: Mailbox, ids: Set<number>) {
  qc.setQueryData<Pages>(threadsKey(mailbox), (data) =>
    data
      ? {
          ...data,
          pages: data.pages.map((p) => ({
            ...p,
            threads: p.threads.filter((t) => !ids.has(t.id)),
          })),
        }
      : data,
  );
}

/** The thread to select after `ids` leave the list: the next one below, else the one above. */
export function nextSelection(
  list: ThreadSummary[],
  ids: Set<number>,
  current: number | null,
): number | null {
  if (current === null || !ids.has(current)) return current;
  const idx = list.findIndex((t) => t.id === current);
  for (let i = idx + 1; i < list.length; i++)
    if (!ids.has(list[i].id)) return list[i].id;
  for (let i = idx - 1; i >= 0; i--)
    if (!ids.has(list[i].id)) return list[i].id;
  return null;
}

export function useMailActions() {
  const qc = useQueryClient();

  const refresh = useCallback(() => {
    qc.invalidateQueries({ queryKey: ["threads"] });
    qc.invalidateQueries({ queryKey: ["thread"] });
    qc.invalidateQueries({ queryKey: ["folders"] });
    qc.invalidateQueries({ queryKey: ["unread"] });
  }, [qc]);

  const undo = useCallback(
    async (token: string) => {
      try {
        await api.mail.undo(token);
        useMail.getState().pushToast({ message: "Undone" });
      } catch (e) {
        useMail
          .getState()
          .pushToast({ message: errorMessage(e), tone: "error" });
      } finally {
        refresh();
      }
    },
    [refresh],
  );

  /** Applies an action to whole threads, optimistically. */
  const act = useCallback(
    async (threadIds: number[], action: MailAction) => {
      if (threadIds.length === 0) return;
      const { mailbox, selectedThreadId, selectThread } = useUi.getState();
      const ids = new Set(threadIds);

      if (removesFrom(action, mailbox)) {
        const pages = qc.getQueryData<Pages>(threadsKey(mailbox))?.pages;
        const list = displayOrder(
          flattenThreads(pages),
          isInboxLike(mailbox),
          useMail.getState().listFilter,
          selectedThreadId,
        );
        const next = nextSelection(list, ids, selectedThreadId);
        removeFromList(qc, mailbox, ids);
        if (next !== selectedThreadId) selectThread(next);
      }
      if (action.kind === "markRead")
        patchSummaries(qc, ids, (t) => ({ ...t, unreadCount: 0 }));
      if (action.kind === "markUnread")
        patchSummaries(qc, ids, (t) => ({
          ...t,
          unreadCount: Math.max(1, t.unreadCount),
        }));
      if (action.kind === "pin")
        patchSummaries(qc, ids, (t) => ({ ...t, flagged: true }));
      if (action.kind === "unpin")
        patchSummaries(qc, ids, (t) => ({ ...t, flagged: false }));
      useMail.getState().clearChecked();

      try {
        const res = await api.mail.action(threadIds, action, mailbox);
        const message = describe(action, threadIds.length);
        if (message)
          useMail.getState().pushToast({ message, undoToken: res.undoToken });
      } catch (e) {
        useMail
          .getState()
          .pushToast({ message: errorMessage(e), tone: "error" });
      } finally {
        refresh();
      }
    },
    [qc, refresh],
  );

  /** Applies an action to single messages inside a thread. */
  const actOnMessages = useCallback(
    async (messageIds: number[], action: MailAction) => {
      try {
        const res = await api.mail.messageAction(messageIds, action);
        const message = describe(action, 1);
        if (message)
          useMail.getState().pushToast({ message, undoToken: res.undoToken });
      } catch (e) {
        useMail
          .getState()
          .pushToast({ message: errorMessage(e), tone: "error" });
      } finally {
        refresh();
      }
    },
    [refresh],
  );

  /** Marks a thread read in the list without a toast (used when it is opened). */
  const markReadQuietly = useCallback(
    async (threadId: number) => {
      patchSummaries(qc, new Set([threadId]), (t) => ({
        ...t,
        unreadCount: 0,
      }));
      try {
        await api.mail.action(
          [threadId],
          { kind: "markRead" },
          useUi.getState().mailbox,
        );
      } finally {
        qc.invalidateQueries({ queryKey: ["folders"] });
        qc.invalidateQueries({ queryKey: ["unread"] });
      }
    },
    [qc],
  );

  return { act, actOnMessages, undo, refresh, markReadQuietly };
}
