import {
  useInfiniteQuery,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import { api } from "@/lib/ipc";
import type { Folder, Mailbox, ThreadDetail, ThreadSummary } from "@/lib/types";

export const PAGE_SIZE = 50;

export const threadsKey = (mailbox: Mailbox) => ["threads", mailbox] as const;
export const threadKey = (threadId: number) => ["thread", threadId] as const;

/** The newest message of a thread whose detail is already loaded (the open thread's is). */
export function latestCachedMessage(
  qc: QueryClient,
  threadId: number,
): number | null {
  const hit = qc
    .getQueriesData<ThreadDetail>({ queryKey: threadKey(threadId) })
    .find(([, d]) => d?.messages?.length);
  const msgs = hit?.[1]?.messages;
  return msgs ? msgs[msgs.length - 1].id : null;
}

export function useFolders() {
  return useQuery({
    queryKey: ["folders"],
    queryFn: api.mail.folders,
    staleTime: 15_000,
  });
}

export function useThreads(mailbox: Mailbox) {
  return useInfiniteQuery({
    queryKey: threadsKey(mailbox),
    queryFn: ({ pageParam }) => api.mail.threads(mailbox, pageParam, PAGE_SIZE),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.hasMore
        ? pages.reduce((n, p) => n + p.threads.length, 0)
        : undefined,
    staleTime: 10_000,
  });
}

/** Flattens loaded pages, dropping duplicates that shifted between pages. */
export function flattenThreads(
  pages: { threads: ThreadSummary[] }[] | undefined,
): ThreadSummary[] {
  if (!pages) return [];
  const seen = new Set<number>();
  const out: ThreadSummary[] = [];
  for (const p of pages)
    for (const t of p.threads) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t);
    }
  return out;
}

export function useThread(threadId: number | null, mailbox: Mailbox) {
  return useQuery({
    queryKey:
      threadId === null
        ? ["thread", "none"]
        : [...threadKey(threadId), mailbox],
    queryFn: () => api.mail.thread(threadId!, mailbox),
    enabled: threadId !== null,
    staleTime: 10_000,
  });
}

export function useMessageBody(messageId: number, allowRemote: boolean) {
  return useQuery({
    queryKey: ["thread", "body", messageId, allowRemote],
    queryFn: () => api.mail.body(messageId, allowRemote),
    staleTime: Infinity,
    gcTime: 5 * 60_000,
  });
}

export function useUnreadCount() {
  return useQuery({ queryKey: ["unread"], queryFn: api.mail.unreadCount });
}

export function useDrafts() {
  return useQuery({ queryKey: ["drafts"], queryFn: api.mail.drafts });
}

// ---------------------------------------------------------------------------------------------
// Mailbox helpers

export const ROLE_LABELS: Record<string, string> = {
  inbox: "Inbox",
  sent: "Sent",
  drafts: "Drafts",
  archive: "Archive",
  all: "All Mail",
  trash: "Trash",
  junk: "Spam",
  flagged: "Starred",
  important: "Important",
};

export function mailboxTitle(
  mailbox: Mailbox,
  folders: Folder[] | undefined,
): string {
  switch (mailbox.kind) {
    case "unified":
    case "accountRole":
      return ROLE_LABELS[mailbox.role] ?? mailbox.role;
    case "folder":
      return folders?.find((f) => f.id === mailbox.folderId)?.name ?? "Folder";
    case "pins":
      return "Pins";
    case "search":
      return "Search";
  }
}

/** Mailboxes where pinned threads are lifted into their own section. */
export function isInboxLike(mailbox: Mailbox): boolean {
  return (
    (mailbox.kind === "unified" || mailbox.kind === "accountRole") &&
    mailbox.role === "inbox"
  );
}

export function mailboxAccount(
  mailbox: Mailbox,
  folders: Folder[] | undefined,
): string | null {
  if (mailbox.kind === "accountRole") return mailbox.accountId;
  if (mailbox.kind === "folder")
    return folders?.find((f) => f.id === mailbox.folderId)?.accountId ?? null;
  if (mailbox.kind === "search") return mailbox.accountId;
  return null;
}

export function sameMailbox(a: Mailbox, b: Mailbox): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
