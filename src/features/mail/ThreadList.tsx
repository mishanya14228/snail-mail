import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import clsx from "clsx";
import { DropdownMenu } from "radix-ui";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  Layers,
  Mail,
  MailOpen,
  Pin,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { api, errorMessage } from "@/lib/ipc";
import { useAccountMap } from "@/lib/queries";
import { useUi } from "@/lib/store";
import type { Account, Mailbox, SearchScope, ThreadSummary } from "@/lib/types";
import { DragBar, EmptyState, IconButton, Spinner } from "@/components/ui";
import { useMailActions } from "./actions";
import { openDraft, openReply } from "./compose";
import { formatListDate } from "./format";
import {
  baseMailbox,
  flattenThreads,
  isInboxLike,
  latestCachedMessage,
  mailboxTitle,
  PINS_MAILBOX,
  shelfPins,
  useDrafts,
  useFolders,
  useThreads,
} from "./queries";
import { clearSenderFilter } from "./navigation";
import { buildRows, draftRows, NO_FILTER, splitThreads } from "./sections";
import { useMail } from "./store";
import { ThreadMenu } from "./ThreadMenu";
import {
  DRAFT_ROW_HEIGHT,
  DraftRow,
  EXPANDED_ROW_HEIGHT,
  ROW_HEIGHT,
  senders,
  ThreadRow,
  type RowAction,
} from "./ThreadRow";

const HEADER_HEIGHT = 30;
/** How far the arrows move the pinned shelf: about one card. */
const SHELF_STEP = 184;

/**
 * A short name for an account in the filter menu: its domain, which tells apart addresses
 * that share a user name, or the whole address when two accounts share the domain too.
 */
export function accountLabel(account: Account, all: Account[]): string {
  const domain = account.email.split("@")[1] ?? account.email;
  const shared = all.some((a) => a.id !== account.id && a.email.split("@")[1] === domain);
  return shared ? account.email : domain;
}

/** All / Unread, plus an account menu where conversations from several accounts mix. */
function ListFilterBar({ accounts }: { accounts: Account[] }) {
  const filter = useMail((s) => s.listFilter);
  const setFilter = useMail((s) => s.setListFilter);
  const current = accounts.find((a) => a.id === filter.accountId);
  return (
    <div className="flex items-center gap-2 px-3 pb-2" data-testid="list-filter">
      <div role="tablist" aria-label="Show" className="flex rounded-lg bg-hover p-0.5">
        {[false, true].map((unreadOnly) => {
          const on = filter.unreadOnly === unreadOnly;
          return (
            <button
              key={String(unreadOnly)}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setFilter({ unreadOnly })}
              className={clsx(
                "rounded-md px-3 py-1 text-[12px] font-semibold transition-colors",
                on ? "bg-elevated text-fg shadow-sm" : "text-muted hover:text-fg",
              )}
            >
              {unreadOnly ? "Unread" : "All"}
            </button>
          );
        })}
      </div>
      <span className="flex-1" />
      {accounts.length > 1 && (
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger
            data-testid="account-filter"
            className={clsx(
              "inline-flex h-7 min-w-0 max-w-[190px] items-center gap-1.5 rounded-lg border pl-2.5 pr-1.5 text-[12px] font-medium text-fg transition-colors data-[state=open]:bg-hover",
              current ? "border-accent bg-selected" : "border-line hover:bg-hover",
            )}
          >
            <span className="flex shrink-0">
              {(current ? [current] : accounts).map((a) => (
                <span
                  key={a.id}
                  className="-mr-0.5 size-2 rounded-full ring-[1.5px] ring-bg"
                  style={{ backgroundColor: a.color }}
                />
              ))}
            </span>
            <span className="ml-1 truncate">{current ? accountLabel(current, accounts) : "All accounts"}</span>
            <ChevronDown className="size-3.5 shrink-0 text-muted" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              data-floating-layer
              align="end"
              sideOffset={4}
              className="z-[80] min-w-[210px] rounded-lg border border-line bg-elevated p-1 text-[13px] text-fg shadow-pop"
            >
              <DropdownMenu.RadioGroup
                value={filter.accountId ?? ""}
                onValueChange={(v) => setFilter({ accountId: v || null })}
              >
                <DropdownMenu.RadioItem
                  value=""
                  className="flex h-8 cursor-default select-none items-center gap-2.5 rounded-md px-2.5 outline-none data-[highlighted]:bg-hover"
                >
                  <Layers className="size-3.5 text-muted" />
                  <span className="flex-1">All accounts</span>
                  <DropdownMenu.ItemIndicator>
                    <Check className="size-3.5 text-accent" />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
                <DropdownMenu.Separator className="mx-1.5 my-1 h-px bg-line" />
                {accounts.map((a) => (
                  <DropdownMenu.RadioItem
                    key={a.id}
                    value={a.id}
                    title={a.email}
                    className="flex h-8 cursor-default select-none items-center gap-2.5 rounded-md px-2.5 outline-none data-[highlighted]:bg-hover"
                  >
                    <span className="mx-[3px] size-2 shrink-0 rounded-full" style={{ backgroundColor: a.color }} />
                    <span className="flex-1 truncate">{accountLabel(a, accounts)}</span>
                    <DropdownMenu.ItemIndicator>
                      <Check className="size-3.5 text-accent" />
                    </DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.RadioGroup>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </div>
  );
}

/** Pinned conversations as a row of cards above the list that scrolls sideways. */
function PinnedShelf({
  threads,
  hasMore,
  accounts,
  showAccount,
  selectedId,
  onOpen,
}: {
  threads: ThreadSummary[];
  /** The Pins mailbox holds more than has loaded. */
  hasMore: boolean;
  accounts: Map<string, Account>;
  showAccount: boolean;
  selectedId: number | null;
  onOpen: (t: ThreadSummary, e: React.MouseEvent) => void;
}) {
  const setMailbox = useUi((s) => s.setMailbox);
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    setEdges({ start: el.scrollLeft <= 1, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 });
  }, []);
  useEffect(measure, [measure, threads.length]);
  const step = (dir: number) => scroller.current?.scrollBy({ left: dir * SHELF_STEP, behavior: "smooth" });

  // A mouse wheel scrolls the shelf sideways. React's onWheel is passive and cannot stop the
  // page from scrolling, so this listens directly. At either end the wheel goes on to the page.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return; // trackpad swipes are already sideways
      const unit =
        e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? el.clientWidth : 1;
      const max = el.scrollWidth - el.clientWidth;
      const next = Math.min(max, Math.max(0, el.scrollLeft + e.deltaY * unit));
      if (Math.abs(next - el.scrollLeft) < 1) return;
      e.preventDefault();
      el.scrollLeft = next;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Keep the open pin in view, e.g. while moving with J/K.
  useEffect(() => {
    scroller.current
      ?.querySelector<HTMLElement>(`[data-pin-id="${selectedId}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }, [selectedId]);

  const arrow =
    "flex size-6 items-center justify-center rounded-md border border-line bg-elevated text-muted hover:bg-hover hover:text-fg disabled:opacity-40 disabled:hover:bg-elevated";
  return (
    <div className="border-b border-line pb-3" data-testid="pinned-shelf">
      <div className="flex items-center gap-1.5 pb-2 pl-5 pr-3 text-[11px] font-semibold uppercase tracking-wider text-muted">
        <Pin className="size-3" />
        Pinned
        <span className="font-medium tracking-normal text-faint">
          {threads.length}
          {hasMore ? "+" : ""}
        </span>
        <span className="flex-1" />
        {!(edges.start && edges.end) && (
          <>
            <button
              type="button"
              aria-label="Previous pins"
              className={arrow}
              disabled={edges.start}
              onClick={() => step(-1)}
            >
              <ChevronLeft className="size-3.5" />
            </button>
            <button type="button" aria-label="Next pins" className={arrow} disabled={edges.end} onClick={() => step(1)}>
              <ChevronRight className="size-3.5" />
            </button>
          </>
        )}
      </div>
      <div
        ref={scroller}
        onScroll={measure}
        className="flex snap-x snap-proximity scroll-px-3 gap-2 overflow-x-auto px-3 pb-0.5 pt-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {threads.map((t) => {
          const account = accounts.get(t.accountId);
          const unread = t.unreadCount > 0;
          return (
            <button
              key={t.id}
              type="button"
              data-testid="pinned-card"
              data-pin-id={t.id}
              aria-current={t.id === selectedId}
              onClick={(e) => onOpen(t, e)}
              className={clsx(
                "flex w-[176px] shrink-0 snap-start flex-col gap-1 rounded-xl bg-pin-bg px-2.5 py-2 text-left transition-shadow",
                t.id === selectedId ? "ring-2 ring-accent" : "ring-1 ring-pin-line hover:ring-pin-fg/40",
              )}
            >
              <span className="flex w-full items-center gap-1.5 text-[11.5px] font-semibold text-pin-fg">
                {showAccount && account && (
                  <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: account.color }} />
                )}
                <span className="min-w-0 flex-1 truncate">{senders(t, account?.email)}</span>
                {unread && <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-label="Unread" />}
                <span className="shrink-0 font-medium tabular-nums">{formatListDate(t.lastDate)}</span>
              </span>
              <span
                className={clsx(
                  "line-clamp-2 h-[34px] text-[12.5px] leading-[17px] text-fg",
                  unread ? "font-semibold" : "font-medium",
                )}
              >
                {t.subject || "(no subject)"}
              </span>
            </button>
          );
        })}
        {hasMore && (
          <button
            type="button"
            onClick={() => setMailbox({ kind: "pins" })}
            className="flex w-[96px] shrink-0 snap-start flex-col items-center justify-center gap-0.5 rounded-xl border border-dashed border-pin-line text-[12px] font-semibold text-pin-fg hover:bg-pin-bg"
          >
            <ChevronRight className="size-4" />
            All in Pins
          </button>
        )}
      </div>
    </div>
  );
}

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
    else if (mailbox.kind === "sender") clearSenderFilter();
    setBeforeSearch(null);
    ref.current?.blur();
  };

  const sender = mailbox.kind === "sender" ? mailbox : null;
  // The typed text starts after the sender chip.
  const chipRef = useRef<HTMLSpanElement>(null);
  const [indent, setIndent] = useState<number | null>(null);
  const chipLabel = sender ? sender.name || sender.email : null;
  useLayoutEffect(() => {
    setIndent(chipLabel && chipRef.current ? 28 + chipRef.current.offsetWidth + 6 : null);
  }, [chipLabel]);

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
      {sender && (
        <span
          ref={chipRef}
          data-testid="sender-filter"
          title={sender.email}
          className="absolute left-7 top-1/2 flex h-6 max-w-[220px] -translate-y-1/2 items-center gap-1 rounded-md bg-selected pl-2 pr-0.5 text-[12px] font-semibold text-accent"
        >
          <span className="shrink-0 font-medium opacity-80">From</span>
          <span className="truncate">{sender.name || sender.email}</span>
          <button
            type="button"
            aria-label="Clear sender filter"
            onClick={clearSenderFilter}
            className="flex size-5 shrink-0 items-center justify-center rounded hover:bg-selected-strong"
          >
            <X className="size-3" />
          </button>
        </span>
      )}
      <input
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const q = value.trim();
            if (!q) return restore();
            if (mailbox.kind !== "search") useMail.getState().setBeforeSearch(mailbox);
            setMailbox({ kind: "search", query: q, accountId: null, scope: useMail.getState().searchScope });
          } else if (e.key === "Escape") {
            e.preventDefault();
            restore();
          } else if (e.key === "Backspace" && !value && sender) {
            clearSenderFilter();
          }
        }}
        placeholder={sender ? "" : "Search mail"}
        aria-label="Search mail"
        style={indent !== null ? { paddingLeft: indent } : undefined}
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
      <IconButton
        size="sm"
        label={allPinned ? "Unpin (D)" : "Pin (D)"}
        onClick={() => act(ids, { kind: allPinned ? "unpin" : "pin" })}
      >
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

const SCOPE_LABELS: [SearchScope, string][] = [
  ["sender", "Sender"],
  ["senderSubject", "Sender or subject"],
  ["all", "Everywhere"],
];

function SearchScopeBar({ mailbox }: { mailbox: SearchMailbox }) {
  const setMailbox = useUi((s) => s.setMailbox);
  const setScope = useMail((s) => s.setSearchScope);
  return (
    <div className="px-3 pb-2">
      <div role="tablist" aria-label="Search in" className="flex rounded-lg bg-hover p-0.5">
        {SCOPE_LABELS.map(([scope, label]) => {
          const on = mailbox.scope === scope;
          return (
            <button
              key={scope}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => {
                setScope(scope);
                if (!on) setMailbox({ ...mailbox, scope });
              }}
              className={clsx(
                "flex-1 rounded-md px-2 py-1 text-[12px] font-semibold transition-colors",
                on ? "bg-elevated text-fg shadow-sm" : "text-muted hover:text-fg",
              )}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type SearchMailbox = Extract<Mailbox, { kind: "search" }>;
type SenderMailbox = Extract<Mailbox, { kind: "sender" }>;

function SenderStatus({ mailbox, count, more }: { mailbox: SenderMailbox; count: number; more: boolean }) {
  return (
    <div
      className="flex items-center justify-between gap-2 px-4 pb-2 text-[12px] text-muted"
      data-testid="sender-status"
    >
      <span className="truncate">
        {more ? `${count}+` : count} {count === 1 && !more ? "conversation" : "conversations"} from{" "}
        <span className="selectable font-medium text-fg">{mailbox.email}</span>
      </span>
      <button
        type="button"
        onClick={clearSenderFilter}
        className="shrink-0 rounded px-1.5 py-0.5 font-medium text-accent hover:bg-accent-soft"
      >
        Show all
      </button>
    </div>
  );
}

function SearchStatus({ mailbox, count }: { mailbox: SearchMailbox; count: number }) {
  const qc = useQueryClient();
  const [state, setState] = useState<"idle" | "busy" | string>("idle");
  useEffect(() => setState("idle"), [mailbox.query, mailbox.scope]);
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
              const n = await api.mail.searchServer(mailbox.query, mailbox.accountId, mailbox.scope);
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
  const filter = useMail((s) => s.listFilter);
  const { data: folders } = useFolders();
  const accounts = useAccountMap();
  const query = useThreads(mailbox);
  const { act } = useMailActions();
  const [syncing, setSyncing] = useState(false);
  const qc = useQueryClient();

  const threads = useMemo(() => flattenThreads(query.data?.pages), [query.data]);
  const base = baseMailbox(mailbox);
  const lift = isInboxLike(mailbox);
  const { data: drafts } = useDrafts();
  // The Drafts mailbox also lists local drafts that are still being written.
  const localDrafts = useMemo(() => {
    const isDrafts = (mailbox.kind === "unified" || mailbox.kind === "accountRole") && mailbox.role === "drafts";
    if (!isDrafts || !drafts) return [];
    return mailbox.kind === "accountRole" ? drafts.filter((d) => d.message.accountId === mailbox.accountId) : drafts;
  }, [mailbox, drafts]);
  // The shelf shows the Pins mailbox, so pins older than the loaded part of the inbox show too.
  const pinsQuery = useThreads(PINS_MAILBOX, lift);
  const pinSource = useMemo(
    () => (lift ? shelfPins(mailbox, flattenThreads(pinsQuery.data?.pages)) : []),
    [lift, mailbox, pinsQuery.data],
  );
  const { pinned, rest } = useMemo(
    () => splitThreads(threads, lift, filter, selectedId, pinSource),
    [threads, lift, filter, selectedId, pinSource],
  );
  const rows = useMemo(() => [...draftRows(localDrafts), ...buildRows(rest)], [localDrafts, rest]);
  const ordered = useMemo(() => [...pinned, ...rest], [pinned, rest]);
  // Account rings and chips only where conversations from several accounts mix.
  const multiAccount = accounts.size > 1 && (base.kind === "unified" || base.kind === "pins" || base.kind === "search");
  const accountList = useMemo(() => [...accounts.values()].sort((a, b) => a.position - b.position), [accounts]);
  // The open conversation unfolds in place, unless several are checked.
  const expandedId = checked.length === 0 ? selectedId : null;

  // A filter belongs to the mailbox it was set in; narrowing to a sender keeps it.
  const mailboxKey = JSON.stringify(base);
  useEffect(() => {
    useMail.getState().setListFilter(NO_FILTER);
  }, [mailboxKey]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => {
      const row = rows[i];
      if (row?.type === "header") return HEADER_HEIGHT;
      if (row?.type === "draft") return DRAFT_ROW_HEIGHT;
      return row?.thread.id === expandedId ? EXPANDED_ROW_HEIGHT : ROW_HEIGHT;
    },
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: 8,
  });

  // Row heights change as the open conversation unfolds.
  useEffect(() => {
    virtualizer.measure();
  }, [expandedId, virtualizer]);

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
    if (mailbox.kind === "search" || mailbox.kind === "sender" || olderAsked.current.has(key) || rows.length === 0)
      return;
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
        const base =
          state.checked.length === 0 && selectedId !== null && selectedId !== thread.id ? [selectedId] : state.checked;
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
          state.setChecked(
            ordered.slice(lo, hi + 1).map((t) => t.id),
            anchor,
          );
          return;
        }
      }
      state.clearChecked();
      state.setChecked([], thread.id);
      selectThread(thread.id);
    },
    [ordered, selectedId, selectThread],
  );

  const onRowAction = useCallback(
    (thread: ThreadSummary, kind: RowAction) => {
      if (kind !== "reply") return act([thread.id], { kind });
      const id = latestCachedMessage(qc, thread.id);
      if (id !== null) openReply(id, "reply");
    },
    [act, qc],
  );

  const title = mailboxTitle(mailbox, folders);
  const accountLabel =
    base.kind === "accountRole"
      ? accounts.get(base.accountId)?.email
      : base.kind === "folder"
        ? accounts.get(folders?.find((f) => f.id === base.folderId)?.accountId ?? "")?.email
        : undefined;

  return (
    <section className="flex w-[420px] shrink-0 flex-col border-r border-line bg-bg" aria-label="Conversations">
      <DragBar className="gap-2 pl-5 pr-3">
        <div data-tauri-drag-region className="min-w-0 flex-1">
          <h1
            data-tauri-drag-region
            className="truncate text-[17px] font-semibold leading-tight"
            data-testid="mailbox-title"
          >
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

      <div className="px-3 pb-2">
        {checked.length > 0 ? <BulkBar ids={checked} threads={threads} /> : <SearchField />}
      </div>
      {mailbox.kind === "search" ? (
        <>
          <SearchScopeBar mailbox={mailbox} />
          {!query.isLoading && <SearchStatus mailbox={mailbox} count={threads.length} />}
        </>
      ) : (
        <>
          <ListFilterBar accounts={multiAccount ? accountList : []} />
          {mailbox.kind === "sender" && !query.isLoading && (
            <SenderStatus mailbox={mailbox} count={rest.length} more={!!query.hasNextPage} />
          )}
        </>
      )}
      {pinned.length > 0 && (
        <PinnedShelf
          threads={pinned}
          hasMore={!!pinsQuery.hasNextPage}
          accounts={accounts}
          showAccount={multiAccount}
          selectedId={selectedId}
          onOpen={onRowClick}
        />
      )}

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto pb-2"
        role="listbox"
        aria-label={title}
        aria-multiselectable
      >
        {query.isLoading ? (
          <div className="flex justify-center pt-10 text-faint">
            <Spinner />
          </div>
        ) : query.isError ? (
          <EmptyState title="Couldn't load conversations">{errorMessage(query.error)}</EmptyState>
        ) : rows.length === 0 ? (
          filter.unreadOnly ? (
            <EmptyState title="Nothing unread">You're caught up here.</EmptyState>
          ) : pinned.length === 0 ? (
            <MailboxEmpty mailbox={mailbox} />
          ) : null
        ) : (
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {items.map((vi) => {
              const row = rows[vi.index];
              return (
                <div
                  key={vi.key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    height: vi.size,
                    transform: `translateY(${vi.start}px)`,
                  }}
                >
                  {row.type === "header" ? (
                    <div
                      data-testid="section-header"
                      className="flex h-full items-end px-5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-faint"
                    >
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
                    <ThreadMenu thread={row.thread} threads={ordered}>
                      <div className="group/menu pb-0.5 h-full">
                        <ThreadRow
                          thread={row.thread}
                          account={accounts.get(row.thread.accountId)}
                          showAccount={multiAccount}
                          selected={row.thread.id === selectedId}
                          checked={checked.includes(row.thread.id)}
                          expanded={row.thread.id === expandedId}
                          onClick={(e) => onRowClick(row.thread, e)}
                          onAction={(kind) => onRowAction(row.thread, kind)}
                        />
                      </div>
                    </ThreadMenu>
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
  if (mailbox.kind === "search")
    return <EmptyState title="No results">Try other words, or search on the server.</EmptyState>;
  if (mailbox.kind === "sender")
    return <EmptyState title="Nothing from this sender">No conversations from {mailbox.email} here.</EmptyState>;
  if (mailbox.kind === "pins")
    return <EmptyState title="No pins">Press D on a conversation to pin it here.</EmptyState>;
  return <EmptyState title="Nothing here">No conversations in this mailbox.</EmptyState>;
}
