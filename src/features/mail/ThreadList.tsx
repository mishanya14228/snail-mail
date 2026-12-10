import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import clsx from "clsx";
import { Check, CloudDownload, Mail, MailOpen, Pin, RefreshCw, Search, Trash2, X } from "lucide-react";
import { api, errorMessage } from "@/lib/ipc";
import { useAccountMap } from "@/lib/queries";
import { useUi } from "@/lib/store";
import type { Mailbox, ThreadSummary } from "@/lib/types";
import { DragBar, EmptyState, IconButton, Spinner } from "@/components/ui";
import { useMailActions } from "./actions";
import { openDraft } from "./compose";
import { flattenThreads, isInboxLike, mailboxTitle, useDrafts, useFolders, useThreads } from "./queries";
import { buildRows, displayOrder, draftRows } from "./sections";
import { useMail } from "./store";
import { DraftRow, ROW_HEIGHT, ThreadRow } from "./ThreadRow";

const HEADER_HEIGHT = 30;

function SearchField() {
  const mailbox = useUi((s) => s.mailbox);
  const setMailbox = useUi((s) => s.setMailbox);
  const tick = useMail((s) => s.focusSearchTick);
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(mailbox.kind === "search" ? mailbox.query : "");

  useEffect(() => {
    if (mailbox.kind !== "search") setValue("");
  }, [mailbox]);

  useEffect(() => {
    if (tick > 0) {
      ref.current?.focus();
      ref.current?.select();
    }
  }, [tick]);

  const restore = () => {
    const { beforeSearch, setBeforeSearch } = useMail.getState();
    setValue("");
    if (mailbox.kind === "search") setMailbox(beforeSearch ?? { kind: "unified", role: "inbox" });
    setBeforeSearch(null);
    ref.current?.blur();
  };

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
      <input
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const q = value.trim();
            if (!q) return restore();
            if (mailbox.kind !== "search") useMail.getState().setBeforeSearch(mailbox);
            setMailbox({ kind: "search", query: q, accountId: null });
          } else if (e.key === "Escape") {
            e.preventDefault();
            restore();
          }
        }}
        placeholder="Search mail"
        aria-label="Search mail"
        className="h-8 w-full rounded-md border border-transparent bg-hover pl-8 pr-7 text-[13px] text-fg placeholder:text-faint focus:border-accent focus:bg-elevated focus:outline-none focus:ring-2 focus:ring-accent/20"
      />
      {value && (
        <button
          aria-label="Clear search"
          onClick={restore}
          className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-faint hover:text-fg"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

function BulkBar({ ids, threads }: { ids: number[]; threads: ThreadSummary[] }) {
  const { act } = useMailActions();
  const clear = useMail((s) => s.clearChecked);
  const chosen = threads.filter((t) => ids.includes(t.id));
  const anyUnread = chosen.some((t) => t.unreadCount > 0);
  const allPinned = chosen.length > 0 && chosen.every((t) => t.flagged);
  return (
    <div className="flex h-8 items-center gap-1 rounded-md bg-selected px-1.5" data-testid="bulk-bar">
      <IconButton size="sm" label="Clear selection (Esc)" onClick={clear}>
        <X className="size-3.5" />
      </IconButton>
      <span className="flex-1 text-[12.5px] font-medium text-accent">{ids.length} selected</span>
      <IconButton size="sm" label="Done (E)" onClick={() => act(ids, { kind: "done" })}>
        <Check className="size-4" />
      </IconButton>
      <IconButton size="sm" label={allPinned ? "Unpin (D)" : "Pin (D)"} onClick={() => act(ids, { kind: allPinned ? "unpin" : "pin" })}>
        <Pin className="size-4" />
      </IconButton>
      <IconButton
        size="sm"
        label={anyUnread ? "Mark as read (U)" : "Mark as unread (U)"}
        onClick={() => act(ids, { kind: anyUnread ? "markRead" : "markUnread" })}
      >
        {anyUnread ? <MailOpen className="size-4" /> : <Mail className="size-4" />}
      </IconButton>
      <IconButton size="sm" label="Trash (#)" onClick={() => act(ids, { kind: "trash" })}>
        <Trash2 className="size-4" />
      </IconButton>
    </div>
  );
}

function SearchStatus({ mailbox, count }: { mailbox: Extract<Mailbox, { kind: "search" }>; count: number }) {
  const qc = useQueryClient();
  const [state, setState] = useState<"idle" | "busy" | string>("idle");
  useEffect(() => setState("idle"), [mailbox.query]);
  return (
    <div className="flex items-center justify-between gap-2 px-4 pb-2 text-[12px] text-muted">
      <span className="truncate">
        {count} {count === 1 ? "result" : "results"} for “{mailbox.query}”
      </span>
      {state === "idle" || state === "busy" ? (
        <button
          disabled={state === "busy"}
          onClick={async () => {
            setState("busy");
            try {
              const n = await api.mail.searchServer(mailbox.query, mailbox.accountId);
              await qc.invalidateQueries({ queryKey: ["threads"] });
              setState(n > 0 ? `Found ${n} more on the server` : "Nothing more on the server");
            } catch (e) {
              setState(errorMessage(e));
            }
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium text-accent hover:bg-accent-soft disabled:opacity-60"
        >
          {state === "busy" ? <Spinner className="size-3" /> : <CloudDownload className="size-3.5" />}
          Search on server
        </button>
      ) : (
        <span className="shrink-0 text-faint">{state}</span>
      )}
    </div>
  );
}

export function ThreadList() {
  const mailbox = useUi((s) => s.mailbox);
  const selectedId = useUi((s) => s.selectedThreadId);
  const selectThread = useUi((s) => s.selectThread);
  const checked = useMail((s) => s.checked);
  const { data: folders } = useFolders();
  const accounts = useAccountMap();
  const query = useThreads(mailbox);
  const { act } = useMailActions();
  const [syncing, setSyncing] = useState(false);
  const qc = useQueryClient();

  const threads = useMemo(() => flattenThreads(query.data?.pages), [query.data]);
  const lift = isInboxLike(mailbox);
  const { data: drafts } = useDrafts();
  // The Drafts mailbox also lists local drafts that are still being written.
  const localDrafts = useMemo(() => {
    const isDrafts = (mailbox.kind === "unified" || mailbox.kind === "accountRole") && mailbox.role === "drafts";
    if (!isDrafts || !drafts) return [];
    return mailbox.kind === "accountRole" ? drafts.filter((d) => d.message.accountId === mailbox.accountId) : drafts;
  }, [mailbox, drafts]);
  const rows = useMemo(() => [...draftRows(localDrafts), ...buildRows(threads, lift)], [localDrafts, threads, lift]);
  const ordered = useMemo(() => displayOrder(threads, lift), [threads, lift]);
  // Account stripes only where conversations from several accounts mix.
  const multiAccount = accounts.size > 1 && (mailbox.kind === "unified" || mailbox.kind === "pins" || mailbox.kind === "search");

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (rows[i]?.type === "header" ? HEADER_HEIGHT : ROW_HEIGHT),
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: 8,
  });

  // Keep the selected thread in view during keyboard navigation.
  useEffect(() => {
    if (selectedId === null) return;
    const idx = rows.findIndex((r) => r.type === "thread" && r.thread.id === selectedId);
    if (idx >= 0) virtualizer.scrollToIndex(idx, { align: "auto" });
  }, [selectedId, rows, virtualizer]);

  // Reset scroll when switching mailboxes.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [mailbox]);

  // Infinite scroll, then ask the server for older mail once per mailbox.
  const olderAsked = useRef(new Set<string>());
  const items = virtualizer.getVirtualItems();
  const lastIndex = items.length ? items[items.length - 1].index : -1;
  useEffect(() => {
    if (lastIndex < rows.length - 6 || query.isFetching) return;
    if (query.hasNextPage) {
      query.fetchNextPage();
      return;
    }
    const key = JSON.stringify(mailbox);
    if (mailbox.kind === "search" || olderAsked.current.has(key) || rows.length === 0) return;
    olderAsked.current.add(key);
    api.mail
      .loadOlder(mailbox)
      .then((n) => {
        if (n > 0) qc.invalidateQueries({ queryKey: ["threads", mailbox] });
      })
      .catch(() => {});
  }, [lastIndex, rows.length, query, mailbox, qc]);

  const onRowClick = useCallback(
    (thread: ThreadSummary, e: React.MouseEvent) => {
      const state = useMail.getState();
      if (e.metaKey || e.ctrlKey) {
        const base = state.checked.length === 0 && selectedId !== null && selectedId !== thread.id ? [selectedId] : state.checked;
        const next = base.includes(thread.id) ? base.filter((id) => id !== thread.id) : [...base, thread.id];
        state.setChecked(next, thread.id);
        return;
      }
      if (e.shiftKey) {
        const anchor = state.anchor ?? selectedId;
        const a = ordered.findIndex((t) => t.id === anchor);
        const b = ordered.findIndex((t) => t.id === thread.id);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          state.setChecked(ordered.slice(lo, hi + 1).map((t) => t.id), anchor);
          return;
        }
      }
      state.clearChecked();
      state.setChecked([], thread.id);
      selectThread(thread.id);
    },
    [ordered, selectedId, selectThread],
  );

  const title = mailboxTitle(mailbox, folders);
  const accountLabel =
    mailbox.kind === "accountRole"
      ? accounts.get(mailbox.accountId)?.email
      : mailbox.kind === "folder"
        ? accounts.get(folders?.find((f) => f.id === mailbox.folderId)?.accountId ?? "")?.email
        : undefined;

  return (
    <section className="flex w-[384px] shrink-0 flex-col border-r border-line bg-bg" aria-label="Conversations">
      <DragBar className="gap-2 pl-5 pr-3">
        <div data-tauri-drag-region className="min-w-0 flex-1">
          <h1 data-tauri-drag-region className="truncate text-[17px] font-semibold leading-tight" data-testid="mailbox-title">
            {title}
          </h1>
          {accountLabel && (
            <div data-tauri-drag-region className="truncate text-[11px] text-faint">
              {accountLabel}
            </div>
          )}
        </div>
        <IconButton
          label="Sync now"
          onClick={async () => {
            setSyncing(true);
            try {
              await api.app.syncNow();
              await qc.invalidateQueries({ queryKey: ["threads"] });
            } finally {
              setTimeout(() => setSyncing(false), 400);
            }
          }}
        >
          <RefreshCw className={clsx("size-4", syncing && "animate-spin")} />
        </IconButton>
      </DragBar>

      <div className="px-3 pb-2">{checked.length > 0 ? <BulkBar ids={checked} threads={threads} /> : <SearchField />}</div>
      {mailbox.kind === "search" && !query.isLoading && <SearchStatus mailbox={mailbox} count={threads.length} />}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto pb-2" role="listbox" aria-label={title} aria-multiselectable>
        {query.isLoading ? (
          <div className="flex justify-center pt-10 text-faint">
            <Spinner />
          </div>
        ) : query.isError ? (
          <EmptyState title="Couldn't load conversations">{errorMessage(query.error)}</EmptyState>
        ) : rows.length === 0 ? (
          <MailboxEmpty mailbox={mailbox} />
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {items.map((vi) => {
              const row = rows[vi.index];
              return (
                <div
                  key={vi.key}
                  style={{ position: "absolute", top: 0, left: 0, right: 0, height: vi.size, transform: `translateY(${vi.start}px)` }}
                >
                  {row.type === "header" ? (
                    <div data-testid="section-header" className="flex h-full items-end px-5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-faint">
                      {row.label}
                    </div>
                  ) : row.type === "draft" ? (
                    <div className="pt-1">
                      <DraftRow
                        draft={row.draft}
                        onOpen={() => openDraft(row.draft)}
                        onDelete={() =>
                          api.mail
                            .deleteDraft(row.draft.id)
                            .finally(() => qc.invalidateQueries({ queryKey: ["drafts"] }))
                        }
                      />
                    </div>
                  ) : (
                    <div className="pt-1">
                      <ThreadRow
                        thread={row.thread}
                        account={accounts.get(row.thread.accountId)}
                        showAccount={multiAccount}
                        selected={row.thread.id === selectedId}
                        checked={checked.includes(row.thread.id)}
                        onClick={(e) => onRowClick(row.thread, e)}
                        onAction={(kind) => act([row.thread.id], { kind })}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {query.isFetchingNextPage && (
          <div className="flex justify-center py-3 text-faint">
            <Spinner className="size-4" />
          </div>
        )}
      </div>
    </section>
  );
}

function MailboxEmpty({ mailbox }: { mailbox: Mailbox }) {
  if (mailbox.kind === "unified" && mailbox.role === "inbox") {
    return (
      <EmptyState
        icon={
          <span className="flex size-14 items-center justify-center rounded-full bg-success/15 text-success">
            <Check className="size-7" strokeWidth={2.5} />
          </span>
        }
        title="Inbox zero"
      >
        You're all done. Enjoy the quiet.
      </EmptyState>
    );
  }
  if (mailbox.kind === "search") return <EmptyState title="No results">Try other words, or search on the server.</EmptyState>;
  if (mailbox.kind === "pins")
    return <EmptyState title="No pins">Press D on a conversation to pin it here.</EmptyState>;
  return <EmptyState title="Nothing here">No conversations in this mailbox.</EmptyState>;
}
